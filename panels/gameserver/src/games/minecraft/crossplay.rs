//! Geyser, which lets players of Bedrock in, and Floodgate, which does so without a Java account.
//!
//! Where their settings are, and how those are at first, is from what Geyser 2.12.1 and Floodgate 2.2.5 write on
//! Paper, Fabric and NeoForge. Both fill in what isn't in their files.
use std::{collections::HashSet, path::Path};

use anyhow::{Context, Result, bail, ensure};
use fetch::Check;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{
    addons, at,
    loader::setting,
    modrinth,
    options::{SECURE, number, switch},
};
use crate::{
    WORDS,
    games::{
        self, Addons, Comes, Download, Endpoints, Listens, Pending,
        config::{File, Format, Setting},
        options::Kind,
    },
    words::{Choice, Naming, Wanted},
};

const PORT: &str = "geyser.port";
const OTHER_PORT: &str = "geyser.webrtc-port";
const PREFIX: &str = "floodgate.username-prefix";
const SPACES: &str = "floodgate.replace-spaces";
/// What Modrinth calls them.
const GEYSER: &str = "wKkoqHrH";
const FLOODGATE: &str = "bWrNNfkb";

pub struct Crossplay {
    software: &'static str,
    /// The oldest that runs Geyser. Elsewhere than on Paper there's an older one for an older game.
    java: u32,
    /// Geyser's own name there, and Floodgate's.
    parts: [&'static str; 2],
    files: [File; 2],
    /// Geyser's again, for what's never shown.
    hidden: File,
}

static ALL: [Crossplay; 3] = [
    of("paper", 21, "Geyser-Spigot", &["plugins/Geyser-Spigot/config.yml"], &["plugins/floodgate/config.yml"]),
    of("fabric", 17, "geyser-fabric", &["config/Geyser-Fabric/config.yml"], &["config/floodgate/config.yml"]),
    of("neoforge", 17, "geyser_neoforge", &["config/Geyser-NeoForge/config.yml"], &["config/floodgate/config.yml"]),
];

const fn of(software: &'static str, java: u32, geyser: &'static str, place: &'static [&'static str], other: &'static [&'static str]) -> Crossplay {
    Crossplay {
        software,
        java,
        parts: [geyser, "floodgate"],
        files: [file("Geyser", "geyser", place, OF_GEYSER), file("Floodgate", "floodgate", other, OF_FLOODGATE)],
        hidden: file("Geyser", "geyser", place, HIDDEN),
    }
}

const fn file(name: &'static str, id: &'static str, places: &'static [&'static str], settings: &'static [Setting]) -> File {
    File { name, id, format: Format::Yaml, places, partial: true, settings }
}

const fn text(usual: &'static str, longest: usize) -> Kind {
    Kind::Text { usual, optional: true, longest }
}

const BEDROCK: Setting = setting(PORT, "geyser.port", &["bedrock", "port"], number(1, 65535, 19132), "");
/// At 0 it's the same as the other, which can't be with both ways to connect.
const NETHERNET: Setting = setting(OTHER_PORT, "geyser.webrtcPort", &["bedrock", "webrtc-port"], number(1, 65535, 0), "");
const TRANSPORT: Setting =
    setting("geyser.transport", "", &["bedrock", "transport"], Kind::Pick { of: &["both", "nethernet", "raknet"], usual: "nethernet" }, "");
const LOGIN: Setting = setting("geyser.auth-type", "", &["java", "auth-type"], text("online", 32), "");

const HIDDEN: &[Setting] = &[BEDROCK, NETHERNET, TRANSPORT];

const OF_GEYSER: &[Setting] = &[
    BEDROCK,
    NETHERNET,
    setting("geyser.server-name", "geyser.serverName", &["gameplay", "server-name"], text("Geyser", 32), ""),
    setting("geyser.passthrough-motd", "geyser.passthroughMotd", &["motd", "passthrough-motd"], switch(true), ""),
    setting("geyser.show-coordinates", "geyser.showCoordinates", &["gameplay", "show-coordinates"], switch(true), ""),
    setting(
        "geyser.cooldown-type",
        "geyser.cooldownType",
        &["gameplay", "cooldown-type"],
        Kind::Pick { of: &["crosshair", "hotbar", "disabled"], usual: "crosshair" },
        "",
    ),
    setting("geyser.emotes", "geyser.emotes", &["gameplay", "emotes-enabled"], switch(true), ""),
    setting("geyser.command-suggestions", "geyser.commandSuggestions", &["gameplay", "command-suggestions"], switch(true), ""),
    setting("geyser.xbox-achievements", "geyser.xboxAchievements", &["gameplay", "xbox-achievements-enabled"], switch(false), ""),
];

const OF_FLOODGATE: &[Setting] = &[
    setting(PREFIX, "floodgate.usernamePrefix", &["username-prefix"], text(".", 16), ""),
    setting(SPACES, "floodgate.replaceSpaces", &["replace-spaces"], switch(true), ""),
    setting("floodgate.global-linking", "floodgate.globalLinking", &["player-link", "enable-global-linking"], switch(true), ""),
    setting("floodgate.require-link", "floodgate.requireLink", &["player-link", "require-link"], switch(false), ""),
];

/// For a server that runs on this Java.
pub fn on(software: &str, java: u32) -> Option<&'static dyn games::Crossplay> {
    Some(ALL.iter().find(|own| own.software == software && own.java <= java)?)
}

/// How players of Bedrock connect.
struct Ways {
    transport: String,
    port: u16,
    /// 0 when it's the same.
    other: u16,
}

impl Crossplay {
    fn ways(&self, folder: &Path, lang: &str) -> Result<Ways> {
        let own = self.hidden.read(folder, "");
        if let Some(why) = own.trouble {
            bail!(WORDS.get(lang, "crossplay.unreadableTransport", &[("path", &own.path), ("error", &why)]));
        }
        let port = |id: &str| {
            let value = &own.all[id];
            let port = value.as_u64().or_else(|| value.as_str()?.trim().parse().ok()).and_then(|port| port.try_into().ok());
            port.with_context(|| WORDS.get(lang, "crossplay.notAPort", &[("path", &own.path), ("value", value), ("setting", &id)]))
        };
        Ok(Ways { transport: own.all[TRANSPORT.id].as_str().unwrap_or_default().into(), port: port(PORT)?, other: port(OTHER_PORT)? })
    }

    /// Lets every version of Bedrock in. By itself, Geyser turns away those that connect as they did before, with
    /// RakNet. Whoever chose only that, or a port for the other way, keeps it.
    fn settle(&self, folder: &Path, lang: &str) -> Result<Ways> {
        let mut ways = self.ways(folder, lang)?;
        if ways.transport == "nethernet" && ways.other == 0 {
            ways.transport = "both".into();
            self.hidden.set(folder, "", &TRANSPORT, &json!(ways.transport))?;
        }
        if ways.transport == "both" && [0, ways.port].contains(&ways.other) {
            ways.other = if ways.port == u16::MAX { ways.port - 1 } else { ways.port + 1 };
            self.hidden.set(folder, "", &NETHERNET, &json!(ways.other))?;
        }
        Ok(ways)
    }
}

impl games::Crossplay for Crossplay {
    fn parts(&self) -> &[&'static str] {
        &self.parts
    }

    fn files(&self) -> &[File] {
        &self.files
    }

    fn port(&self) -> &'static str {
        PORT
    }

    fn get(&self, choice: Choice, lacks: Vec<&'static str>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Pending<Vec<Download>> {
        let [geyser, floodgate] = self.parts.map(|own| lacks.contains(&own));
        Box::pin(async move {
            let kind = addons::Minecraft.kinds(&choice.software, &choice.version)[0];
            // Modrinth has it for all but Paper
            let elsewhere = floodgate && choice.software == "paper";
            let wanted = [(geyser, GEYSER), (floodgate && !elsewhere, FLOODGATE)].into_iter().filter(|(lacks, _)| *lacks);
            let wanted = wanted.map(|(_, own)| Wanted { kind: kind.id.into(), project: own.into(), release: String::new() }).collect();
            let mut all = modrinth::get(choice, wanted, has, endpoints.clone(), lang.clone()).await?;
            if elsewhere {
                let (url, check) = latest(&endpoints, &lang).await?;
                all.push(Download { kind, project: String::new(), file: "floodgate-spigot.jar".into(), from: Comes::Web { url, check }, record: None });
            }
            Ok(all)
        })
    }

    fn prepare(&self, folder: &Path, lang: &str) -> Result<Map<String, Value>> {
        self.hidden.set(folder, "", &LOGIN, &json!("floodgate"))?;
        self.settle(folder, lang)?;
        // They have no key of Mojang's to sign what they say with, so nobody would see it
        Ok(Map::from_iter([(SECURE.into(), json!(false))]))
    }

    fn check(&self, folder: &Path, java: u16, id: &str, value: &Value, lang: &str) -> Result<()> {
        if ![PORT, OTHER_PORT].contains(&id) {
            return Ok(());
        }
        let refused = |words: &str| Err(anyhow::Error::msg(WORDS.get(lang, words, &[("port", value)])));
        if id == PORT && *value == java {
            return refused("crossplay.javaPort");
        }
        let ways = self.ways(folder, lang)?;
        if *value == if id == PORT { ways.other } else { ways.port } { refused("crossplay.otherBedrockPort") } else { Ok(()) }
    }

    fn naming(&self, folder: &Path) -> Result<Naming> {
        let own = self.files[1].read(folder, "");
        if let Some(why) = own.trouble {
            bail!("{}: {why}", own.path);
        }
        Ok(Naming { prefix: own.all[PREFIX].as_str().unwrap_or_default().into(), replaces_spaces: own.all[SPACES] == true })
    }

    fn listens(&self, folder: &Path, lang: &str) -> Result<Vec<Listens>> {
        let ways = self.settle(folder, lang)?;
        let mut all = vec![Listens { name: "Minecraft Bedrock", port: ways.port, tcp: true }];
        if ways.transport != "raknet" && ways.other != 0 {
            all.push(Listens { name: "Minecraft Bedrock NetherNet", port: ways.other, tcp: false });
        }
        Ok(all)
    }
}

/// Where Floodgate for Paper is. Only GeyserMC itself has it.
async fn latest(endpoints: &Endpoints, lang: &str) -> Result<(String, Check)> {
    #[derive(Deserialize)]
    struct Build {
        version: String,
        build: u32,
        downloads: std::collections::HashMap<String, File>,
    }
    #[derive(Deserialize)]
    struct File {
        sha256: String,
    }
    const PLATFORM: &str = "spigot";
    let own = format!("{}/projects/floodgate/versions", at(endpoints, "geysermc-downloads")?);
    let last: Build = fetch::json(&format!("{own}/latest/builds/latest")).await?;
    let is_plain = last.version.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte)) && !last.version.contains("..");
    let file = last.downloads.get(PLATFORM).filter(|file| is_plain && file.sha256.len() == 64);
    let file = file.with_context(|| WORDS.get(lang, "crossplay.noDownload", &[("project", &"Floodgate"), ("platform", &PLATFORM)]))?;
    ensure!(!last.version.is_empty(), "a build of no version");
    Ok((format!("{own}/{}/builds/{}/downloads/{PLATFORM}", last.version, last.build), Check::Sha256(file.sha256.clone())))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn paper() -> &'static dyn games::Crossplay {
        on("paper", 21).unwrap()
    }

    #[test]
    fn a_server_whose_java_is_too_old_for_it_has_none() {
        let has = |(software, java)| on(software, java).is_some();
        assert_eq!([("paper", 21), ("paper", 17), ("fabric", 17), ("fabric", 8), ("vanilla", 25)].map(has), [true, false, true, false, false]);
    }

    #[test]
    fn every_bedrock_client_is_let_in_unless_someone_chose_otherwise() {
        let folder = tempfile::tempdir().unwrap();
        let (folder, at) = (folder.path(), folder.path().join("plugins/Geyser-Spigot/config.yml"));
        let ports = || paper().listens(folder, "en").unwrap().iter().map(|own| (own.port, own.tcp)).collect::<Vec<_>>();
        assert_eq!(paper().prepare(folder, "en").unwrap(), Map::from_iter([(SECURE.into(), json!(false))]));
        let made = fs::read_to_string(&at).unwrap();
        assert!(["auth-type: floodgate", "transport: both", "webrtc-port: 19133"].iter().all(|own| made.contains(own)), "{made}");
        assert_eq!((ports(), fs::read_to_string(&at).unwrap()), (vec![(19132, true), (19133, false)], made));
        for (own, wanted) in [
            ("port: 65535", vec![(65535, true), (65534, false)]),
            ("port: 5\n  transport: both\n  webrtc-port: 5", vec![(5, true), (6, false)]),
            ("transport: raknet", vec![(19132, true)]),
            ("transport: nethernet\n  webrtc-port: 7", vec![(19132, true), (7, false)]),
        ] {
            fs::write(&at, format!("bedrock:\n  {own}\n")).unwrap();
            assert_eq!(ports(), wanted, "{own}");
        }
        fs::write(&at, "bedrock:\n  port: many\n").unwrap();
        assert!(paper().listens(folder, "en").is_err_and(|error| error.to_string().contains("not a port")));
    }

    #[test]
    fn a_port_that_is_in_use_by_the_same_server_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        let check = |id: &str, port: u16| paper().check(folder.path(), 25565, id, &json!(port), "en").is_ok();
        paper().prepare(folder.path(), "en").unwrap();
        assert_eq!([check(PORT, 25565), check(PORT, 19133), check(PORT, 19132), check(PORT, 1)], [false, false, true, true]);
        // Only one of them is TCP, as Java's is
        assert_eq!([check(OTHER_PORT, 25565), check(OTHER_PORT, 19132), check(OTHER_PORT, 1)], [true, false, true]);
    }
}
