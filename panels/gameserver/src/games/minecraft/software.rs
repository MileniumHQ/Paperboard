//! Where each software for Minecraft's servers comes from, and which versions it has.
use std::{cmp::Reverse, collections::BTreeMap};

use anyhow::{Context, Result, bail};
use fetch::Check;
use serde::Deserialize;
use serde_json::Value;

use super::{
    at,
    launch::{OLDEST, numbers, place},
    pumpkin,
};
use crate::{
    WORDS,
    games::{Endpoints, Icon, Software, Steps, Version},
};

macro_rules! logo {
    ($name:literal) => {
        include_bytes!(concat!("../../../art/software/", $name, ".png"))
    };
}

/// v0.5 has the same IDs in a server's settings.
pub static ALL: [Software; 6] = [
    Software { id: "vanilla", name: "Vanilla", icon: Icon::Symbol("deployed_code"), recommended: false, steps: Steps::Java },
    Software { id: "paper", name: "Paper", icon: Icon::Picture(logo!("paper")), recommended: true, steps: Steps::Java },
    Software { id: pumpkin::ID, name: "Pumpkin", icon: Icon::Picture(logo!("pumpkin")), recommended: false, steps: Steps::Program },
    Software { id: "fabric", name: "Fabric", icon: Icon::Picture(logo!("fabric")), recommended: false, steps: Steps::Java },
    Software { id: "neoforge", name: "NeoForge", icon: Icon::Picture(logo!("neoforge")), recommended: false, steps: Steps::Installer },
    Software { id: "forge", name: "Forge", icon: Icon::Shape(logo!("forge")), recommended: false, steps: Steps::Installer },
];

/// Fabric's own installer, which its server's jar is made with.
const FABRIC_INSTALLER: &str = "1.1.2";

/// What an install needs.
#[derive(Debug, PartialEq)]
pub struct Build {
    /// Its number, for software that has several for one version of the game.
    pub id: Option<String>,
    pub url: String,
    pub check: Check,
    pub kind: Kind,
}

#[derive(Debug, PartialEq)]
pub enum Kind {
    /// The server itself.
    Jar,
    /// The same, but it runs by itself.
    Program,
    /// A program that makes the server. It leaves files of arguments in `arguments` to start it
    /// with, or else one of these jars.
    Installer { arguments: String, jars: Vec<String> },
}

/// Those that are known and safe to have in an address, the newest first.
fn tidy(all: impl IntoIterator<Item = Version>) -> Vec<Version> {
    let plain = |id: &str| id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-_ ".contains(&byte));
    let mut own: Vec<_> = all.into_iter().filter(|own| plain(&own.id) && numbers(&own.id).is_some_and(|own| own >= OLDEST)).collect();
    own.sort_by_cached_key(|own| Reverse(place(&own.id)));
    own.dedup_by(|a, b| a.id == b.id);
    own
}

pub async fn versions(software: &str, endpoints: &Endpoints) -> Result<Vec<Version>> {
    Ok(tidy(match software {
        "vanilla" => {
            let found: Manifest = fetch::json(&manifest(endpoints)?).await?;
            found.versions.into_iter().map(|own| Version { early: own.r#type != "release", id: own.id }).collect::<Vec<_>>()
        }
        "paper" => {
            #[derive(Deserialize)]
            struct Project {
                versions: BTreeMap<String, Vec<String>>,
            }
            let found: Project = fetch::json(&format!("{}/projects/paper", at(endpoints, "papermc")?)).await?;
            let found = found.versions.into_values().flatten().filter(|id| !PAPER_LOST.contains(&id.as_str()));
            let mut all = tidy(found.map(|id| Version { early: id.contains('-'), id }));
            // The newest ones are listed long before any build of them is ready
            for own in all.iter_mut().filter(|own| !own.early) {
                own.early = !paper(&own.id, endpoints).await?.iter().any(Paper::is_ready);
                if !own.early {
                    break;
                }
            }
            all
        }
        // One that isn't for every computer is refused where it's installed
        pumpkin::ID => pumpkin::releases(endpoints).await?.into_iter().map(|own| Version { early: own.build.contains('-'), id: own.game }).collect(),
        "fabric" => {
            #[derive(Deserialize)]
            struct Own {
                version: String,
                stable: bool,
            }
            let found: Vec<Own> = fetch::json(&format!("{}/versions/game", at(endpoints, "fabric")?)).await?;
            // Its server gets what it needs from an address with the version in it as it is
            let found = found.into_iter().filter(|own| !own.version.contains(' '));
            found.map(|own| Version { id: own.version, early: !own.stable }).collect()
        }
        "neoforge" => {
            let builds = neoforge(endpoints).await?;
            // One with only betas is as good as a pre-release
            let ready = |game: &str| builds.iter().any(|own| own.game == game && own.ready);
            builds.iter().map(|own| Version { id: own.game.clone(), early: !ready(&own.game) }).collect()
        }
        "forge" => forge(endpoints).await?.into_iter().filter(|(_, builds)| !builds.is_empty()).map(|(id, _)| Version { id, early: false }).collect(),
        other => bail!("no software {other}"),
    }))
}

/// The build of a version to install: this one, or else the best.
pub async fn build(software: &'static Software, version: &str, wanted: Option<&str>, endpoints: &Endpoints, lang: &str) -> Result<Build> {
    let none = || WORDS.get(lang, "setup.noBuild", &[("software", &software.name), ("version", &version)]);
    // Whoever publishes a checksum has one for every build
    let unchecked = || WORDS.get(lang, "setup.unchecked", &[("software", &software.name), ("version", &version)]);
    let text = |own: &Value| own.as_str().filter(|own| !own.is_empty()).map(String::from);
    // It becomes part of an address
    let [version] = &tidy([Version { id: version.into(), early: false }])[..] else { bail!(none()) };
    let version = &version.id;
    Ok(match software.id {
        "vanilla" => {
            let found: Manifest = fetch::json(&manifest(endpoints)?).await?;
            let own = found.versions.into_iter().find(|own| own.id == *version).with_context(none)?;
            let own: Value = fetch::json(&own.url).await?;
            let own = &own["downloads"]["server"];
            Build { id: None, url: text(&own["url"]).with_context(none)?, check: Check::Sha1(text(&own["sha1"]).with_context(unchecked)?), kind: Kind::Jar }
        }
        "paper" => {
            let own = paper(version, endpoints).await?.into_iter().max_by_key(|own| (own.is_ready(), own.id)).with_context(none)?;
            let file = &own.downloads["server:default"];
            let check = Check::Sha256(text(&file["checksums"]["sha256"]).with_context(unchecked)?);
            Build { id: Some(own.id.to_string()), url: text(&file["url"]).with_context(none)?, check, kind: Kind::Jar }
        }
        pumpkin::ID => {
            let mut all = pumpkin::releases(endpoints).await?;
            let own = all.iter().position(|own| own.game == *version).map(|at| all.swap_remove(at)).with_context(none)?;
            let elsewhere = || WORDS.get(lang, "setup.notHere", &[("software", &software.name), ("version", &version)]);
            let file = pumpkin::file().with_context(elsewhere)?;
            Build {
                url: pumpkin::address(endpoints, &own.tag, file)?,
                check: Check::Sha256(own.sum.with_context(elsewhere)?),
                id: Some(own.build),
                kind: Kind::Program,
            }
        }
        "fabric" => {
            let own = format!("{}/versions/loader/{version}", at(endpoints, "fabric")?);
            let found: Vec<Value> = fetch::json(&own).await?;
            let mut all = found.iter().filter_map(|own| text(&own["loader"]["version"]));
            let id = all.find(|id| wanted.is_none_or(|wanted| id == wanted)).with_context(none)?;
            // Fabric publishes nothing to check it with, so what vouches for it is the connection
            Build { url: format!("{own}/{id}/{FABRIC_INSTALLER}/server/jar"), id: Some(id), check: Check::Nothing, kind: Kind::Jar }
        }
        "neoforge" => {
            let builds = neoforge(endpoints).await?;
            let mut own = builds.into_iter().filter(|own| own.game == *version).collect::<Vec<_>>();
            own.retain(|own| wanted.is_none_or(|wanted| own.id == wanted));
            own.sort_by_key(|own| Reverse((own.ready, own.order)));
            let id = own.into_iter().next().with_context(none)?.id;
            let url = format!("{}/releases/net/neoforged/neoforge/{id}/neoforge-{id}-installer.jar", at(endpoints, "neoforge")?);
            let kind = Kind::Installer { arguments: format!("libraries/net/neoforged/neoforge/{id}"), jars: Vec::new() };
            Build { check: beside(&url).await?.with_context(unchecked)?, id: Some(id), url, kind }
        }
        "forge" => {
            #[derive(Deserialize)]
            struct Promotions {
                promos: BTreeMap<String, String>,
            }
            let builds = forge(endpoints).await?.remove(version).with_context(none)?;
            let found: Promotions = fetch::json(&format!("{}/promotions_slim.json", forge_files(endpoints)?)).await?;
            // A modpack can want one that doesn't start. Its mods run on the others of that version too
            let id = match wanted.filter(|id| forge_starts(version, id)) {
                Some(id) => builds.contains(&format!("{version}-{id}")).then(|| id.to_string()),
                None => pick_forge(version, &builds, &found.promos),
            };
            let id = id.with_context(none)?;
            let own = format!("{version}-{id}");
            let url = format!("{}/net/minecraftforge/forge/{own}/forge-{own}-installer.jar", at(endpoints, "forge-maven")?);
            // Before 1.17 it left a jar
            let jars = vec![format!("forge-{own}.jar"), format!("forge-{own}-universal.jar"), format!("minecraftforge-universal-{own}.jar")];
            let kind = Kind::Installer { arguments: format!("libraries/net/minecraftforge/forge/{own}"), jars };
            Build { check: beside(&url).await?.with_context(unchecked)?, id: Some(id), url, kind }
        }
        other => bail!("no software {other}"),
    })
}

/// Mojang's list of versions.
#[derive(Deserialize)]
struct Manifest {
    versions: Vec<Listed>,
}

#[derive(Deserialize)]
struct Listed {
    id: String,
    r#type: String,
    url: String,
}

fn manifest(endpoints: &Endpoints) -> Result<String> {
    Ok(format!("{}/mc/game/version_manifest_v2.json", at(endpoints, "minecraft-versions")?))
}

/// One of Paper's builds.
#[derive(Deserialize)]
struct Paper {
    id: u32,
    channel: String,
    downloads: Value,
}

impl Paper {
    /// Others are `ALPHA` and `BETA`, which can still break a world.
    fn is_ready(&self) -> bool {
        ["STABLE", "RECOMMENDED"].contains(&self.channel.as_str())
    }
}

async fn paper(version: &str, endpoints: &Endpoints) -> Result<Vec<Paper>> {
    Ok(fetch::json(&format!("{}/projects/paper/versions/{version}/builds", at(endpoints, "papermc")?)).await?)
}

/// The checksum beside a file, in one of its own.
async fn beside(url: &str) -> Result<Option<Check>> {
    let found = fetch::text(&format!("{url}.sha256")).await?;
    let sum = found.split_whitespace().next().unwrap_or_default();
    Ok((sum.len() == 64 && sum.bytes().all(|byte| byte.is_ascii_hexdigit())).then(|| Check::Sha256(sum.into())))
}

#[derive(Debug, PartialEq)]
struct NeoForge {
    id: String,
    /// The version of Minecraft it's for.
    game: String,
    ready: bool,
    order: [u32; 4],
}

async fn neoforge(endpoints: &Endpoints) -> Result<Vec<NeoForge>> {
    #[derive(Deserialize)]
    struct Versions {
        versions: Vec<String>,
    }
    let found: Versions = fetch::json(&format!("{}/api/maven/versions/releases/net/neoforged/neoforge", at(endpoints, "neoforge")?)).await?;
    Ok(found.versions.iter().filter_map(|id| read_neoforge(id)).collect())
}

/// `21.1.256` is for 1.21.1 and `21.0.167` for 1.21, but `26.1.2.114` is for 26.1.2 and `26.2.0.88`
/// for 26.2. The rest are for versions that aren't Minecraft's releases.
fn read_neoforge(id: &str) -> Option<NeoForge> {
    let (own, ready) = id.strip_suffix("-beta").map_or((id, true), |own| (own, false));
    let parts = own.split('.').map(|part| part.parse().ok()).collect::<Option<Vec<u32>>>()?;
    let (game, order) = match parts[..] {
        [major @ 20..26, minor, build] => ([1, major, minor], [major, minor, 0, build]),
        [year, drop, fix, build] if year >= 26 => ([year, drop, fix], [year, drop, fix, build]),
        _ => return None,
    };
    let game = if game[2] == 0 { format!("{}.{}", game[0], game[1]) } else { format!("{}.{}.{}", game[0], game[1], game[2]) };
    Some(NeoForge { id: id.into(), game, ready, order })
}

fn forge_files(endpoints: &Endpoints) -> Result<String> {
    Ok(format!("{}/net/minecraftforge/forge", at(endpoints, "forge-files")?))
}

/// These get Mojang's server from where it no longer is.
const PAPER_LOST: [&str; 2] = ["1.12", "1.12.1"];
/// Before this, Forge has none that can be installed.
const FORGE_FIRST: [u32; 3] = [1, 6, 1];
/// Those of its builds that start, the first and the one after the last of them, where others of a version don't: they want
/// something of Java that's gone since 8u321 and 17.0.2, or never were for Java 8. Some versions have none.
const FORGE_STARTS: [(&str, [u32; 3], [u32; 3]); 6] = [
    ("1.6.3", [0; 3], [0; 3]),
    ("1.7.2", [0; 3], [0; 3]),
    ("1.16.3", [34, 0, 0], [34, 1, 27]),
    ("1.16.4", [0; 3], [0; 3]),
    ("1.16.5", [36, 2, 26], [37, 0, 0]),
    ("1.17.1", [37, 0, 75], [38, 0, 0]),
];

fn forge_starts(version: &str, id: &str) -> bool {
    let own = numbers(id);
    FORGE_STARTS.iter().filter(|(game, ..)| *game == version).all(|(_, first, end)| own.is_some_and(|own| (*first..*end).contains(&own)))
}

/// Its builds for each version of Minecraft that start, the oldest first, as `1.21.1-52.1.0`.
async fn forge(endpoints: &Endpoints) -> Result<BTreeMap<String, Vec<String>>> {
    let mut all: BTreeMap<String, Vec<String>> = fetch::json(&format!("{}/maven-metadata.json", forge_files(endpoints)?)).await?;
    all.retain(|version, _| numbers(version).is_some_and(|own| own >= FORGE_FIRST));
    for (version, builds) in &mut all {
        builds.retain(|own| own.strip_prefix(version.as_str()).and_then(|own| own.strip_prefix('-')).is_some_and(|id| forge_starts(version, id)));
    }
    Ok(all)
}

/// The one its makers recommend, or else the latest.
fn pick_forge(version: &str, builds: &[String], promotions: &BTreeMap<String, String>) -> Option<String> {
    let promoted = ["recommended", "latest"].iter().filter_map(|kind| promotions.get(&format!("{version}-{kind}")));
    let mut listed = promoted.filter(|id| builds.contains(&format!("{version}-{id}")));
    let last = builds.last().and_then(|own| own.strip_prefix(version)?.strip_prefix('-'));
    listed.next().cloned().or(last.map(String::from))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_those_that_can_be_installed_the_newest_first() {
        let all = [
            "1.21.9-pre4",
            "1.8.8",
            "24w14a",
            "1.21.9",
            "1.21.10",
            "26.1",
            "1.21.9-rc1",
            "1.21.9-pre12",
            "1.12.2",
            "1.16_combat-3",
            "1.2.4",
            "1.2.5",
            "b1.8",
            "../1.21",
            "1.21.9",
        ];
        let own = tidy(all.map(|id| Version { id: id.into(), early: false }));
        let own: Vec<&str> = own.iter().map(|own| own.id.as_str()).collect();
        assert_eq!(own, ["26.1", "1.21.10", "1.21.9", "1.21.9-rc1", "1.21.9-pre12", "1.21.9-pre4", "24w14a", "1.12.2", "1.8.8", "1.2.5"]);
    }

    #[test]
    fn a_version_comes_after_those_that_led_to_it() {
        let is_older = |version, than| place(version) < place(than);
        assert!(is_older("1.21.9-rc1", "1.21.9") && is_older("1.21.9-pre4", "1.21.9-rc1") && is_older("1.21.8", "1.21.9-pre4"));
        assert!(!is_older("1.21.10", "1.21.9") && !is_older("1.21.4", "1.21.4"));
    }

    #[test]
    fn neoforge_and_forge_builds_are_for_the_right_version() {
        let game = |id| read_neoforge(id).map(|own| (own.game, own.ready));
        let is = |game: &str, ready| Some((game.to_string(), ready));
        assert_eq!(game("21.1.256"), is("1.21.1", true));
        assert_eq!(game("21.0.167"), is("1.21", true));
        assert_eq!(game("26.1.2.114"), is("26.1.2", true));
        assert_eq!(game("26.2.0.88-beta"), is("26.2", false));
        assert_eq!(["26.1.0.0-alpha.1+snapshot-1", "0.25w14craftmine.3-beta", "26.1.2", "19.1.2"].map(game), [None, None, None, None]);

        let builds = ["1.21.1-52.0.1", "1.21.1-52.1.0", "1.21.1-52.1.2"].map(String::from);
        let promotions = |all: &[(&str, &str)]| all.iter().map(|(name, id)| (name.to_string(), id.to_string())).collect();
        let pick = |all| pick_forge("1.21.1", &builds, &promotions(all));
        assert_eq!(pick(&[("1.21.1-latest", "52.1.2"), ("1.21.1-recommended", "52.1.0")]).as_deref(), Some("52.1.0"));
        // One that isn't there can't be got
        assert_eq!(pick(&[("1.21.1-recommended", "53.0.0")]).as_deref(), Some("52.1.2"));
        assert_eq!(pick_forge("1.21.1", &[], &promotions(&[])), None);
    }

    #[test]
    fn forge_builds_that_cannot_start_are_left_out() {
        let starts = [("1.16.2", "33.0.61"), ("1.16.3", "34.1.0"), ("1.16.5", "36.2.26"), ("1.17.1", "37.0.75"), ("1.7.10", "10.13.4.1614-1.7.10")];
        let fail = [("1.7.2", "10.12.2.1161-mc172"), ("1.16.3", "34.1.42"), ("1.16.4", "35.1.4"), ("1.16.5", "36.2.20"), ("1.17.1", "37.0.70")];
        assert_eq!((starts.map(|(version, id)| forge_starts(version, id)), fail.map(|(version, id)| forge_starts(version, id))), ([true; 5], [false; 5]));
    }
}
