//! Modrinth, the library that Minecraft's add-ons come from.
//!
//! What's here isn't written down anywhere: Modrinth knows a file by its checksum, says what it is, and which of all
//! of them have something newer.
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fmt::Display,
};

use anyhow::{Context, Result, bail, ensure};
use fetch::Check;
use jiff::Timestamp;
use paper::lang::{compact, day_of};
use pulldown_cmark::{Event, Parser, Tag};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::task::JoinSet;

use super::{addons, at, launch::numbers, software};
use crate::{
    WORDS,
    addons::capitalized,
    games::{AddonKind, Addons, Comes, Download, Endpoints, PackRelease},
    words::{Choice, Known, Offer, Offers, Pack, Part, Plan, Project, Release, Used, Wanted},
};

/// How many it's asked about at once.
const AT_ONCE: usize = 100;
/// So many that one needs, and something's wrong with them.
const MOST: usize = 100;
/// How many versions of one there are to choose from.
const SOME_RELEASES: usize = 50;

#[derive(Clone, Debug, Deserialize)]
struct Version {
    id: String,
    project_id: String,
    version_number: String,
    version_type: String,
    loaders: Vec<String>,
    game_versions: Vec<String>,
    date_published: Timestamp,
    files: Vec<Published>,
    #[serde(default)]
    dependencies: Vec<Dependency>,
}

#[derive(Clone, Debug, Deserialize)]
struct Published {
    url: String,
    filename: String,
    #[serde(default)]
    primary: bool,
    hashes: Hashes,
}

#[derive(Clone, Debug, Deserialize)]
struct Hashes {
    sha512: String,
    /// All that the game itself takes.
    #[serde(default)]
    sha1: String,
}

#[derive(Clone, Debug, Deserialize)]
struct Dependency {
    project_id: Option<String>,
    file_name: Option<String>,
    dependency_type: String,
}

#[derive(Clone, Debug, Deserialize)]
struct Own {
    id: String,
    slug: String,
    title: String,
    description: String,
    #[serde(default)]
    body: String,
    icon_url: Option<String>,
    downloads: u64,
    #[serde(default)]
    followers: u64,
    #[serde(default)]
    updated: Timestamp,
    project_type: String,
    #[serde(default)]
    loaders: Vec<String>,
    license: Option<License>,
}

#[derive(Clone, Debug, Deserialize)]
struct License {
    id: String,
    name: String,
}

/// Where it is, and which add-ons are for this server.
#[derive(Clone)]
struct Library {
    api: String,
    files: String,
    choice: Choice,
    lang: String,
}

/// Where everything that Modrinth has is.
pub fn files(endpoints: &Endpoints) -> Result<&str> {
    at(endpoints, "modrinth-files")
}

/// The names that Modrinth has for software that takes them.
fn loaders(kind: &AddonKind, software: &str) -> Vec<String> {
    let all: &[&str] = match (kind.id, software) {
        ("datapack", _) => &["datapack"],
        // Paper runs those that were made for what it's built on
        ("plugin", _) => &["paper", "spigot", "bukkit"],
        ("resourcepack", _) => &["minecraft"],
        _ => &[software],
    };
    all.iter().map(|own| own.to_string()).collect()
}

/// An ID or the name in its page's address. It becomes part of an address.
fn check(id: &str) -> Result<&str> {
    ensure!((1..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)), "no such ID: {id}");
    Ok(id)
}

fn list(all: &[impl serde::Serialize]) -> String {
    serde_json::to_string(all).expect("it's always JSON")
}

/// The newest, but one that's ready before one that isn't.
fn newest(all: &[Version]) -> Option<&Version> {
    all.iter().max_by_key(|own| (own.version_type == "release", own.date_published))
}

impl Own {
    fn offer(&self) -> Offer {
        Offer {
            project: self.id.clone(),
            name: self.title.clone(),
            about: self.description.clone(),
            icon: self.icon_url.clone().unwrap_or_default(),
            used: Used::Downloads(self.downloads),
        }
    }
}

impl Library {
    fn new(choice: Choice, endpoints: &Endpoints, lang: &str) -> Result<Self> {
        Ok(Self { api: at(endpoints, "modrinth")?.into(), files: files(endpoints)?.into(), choice, lang: lang.into() })
    }

    fn say(&self, words: &str, name: &str) -> String {
        let software = software::ALL.iter().find(|own| own.id == self.choice.software).map_or("Minecraft", |own| own.name);
        WORDS.get(&self.lang, words, &[("name", &name), ("software", &software), ("version", &self.choice.version)])
    }

    fn kind(&self, id: &str) -> Result<&'static AddonKind> {
        addons::Minecraft.kinds(&self.choice.software, &self.choice.version).into_iter().find(|own| own.id == id).with_context(|| format!("it takes no {id}"))
    }

    fn fits(&self, kind: &AddonKind, own: &Version) -> bool {
        loaders(kind, &self.choice.software).iter().any(|loader| own.loaders.contains(loader))
    }

    /// Those of a project that fit.
    async fn versions(&self, kind: &AddonKind, project: &str) -> Result<Vec<Version>> {
        let own = format!("{}/project/{}/version", self.api, check(project)?);
        let values = [("loaders", list(&loaders(kind, &self.choice.software))), ("game_versions", list(&[&self.choice.version]))];
        let values = values.each_ref().map(|(name, value)| (*name, value.as_str()));
        Ok(fetch::json(&fetch::with(&own, &[&values[..], &[("include_changelog", "false")]].concat())?).await?)
    }

    async fn best(&self, kind: &AddonKind, project: &str) -> Result<Option<Version>> {
        Ok(newest(&self.versions(kind, project).await?).cloned())
    }

    /// What's wanted, or the best one there is of it.
    async fn release(&self, wanted: &Wanted) -> Result<Option<Version>> {
        let kind = self.kind(&wanted.kind)?;
        if wanted.release.is_empty() {
            return self.best(kind, &wanted.project).await;
        }
        let own: Version = fetch::json(&format!("{}/version/{}", self.api, check(&wanted.release)?)).await?;
        ensure!(own.project_id == wanted.project && self.fits(kind, &own), "{} isn't for this", own.id);
        Ok(Some(own))
    }

    /// What Modrinth says about these. Some may be gone.
    async fn projects(&self, all: impl Iterator<Item = &String>) -> Result<HashMap<String, Own>> {
        let all = all.map(|id| check(id)).collect::<Result<Vec<_>>>()?;
        let mut found = HashMap::new();
        for some in all.chunks(AT_ONCE) {
            let own: Vec<Own> = fetch::json(&fetch::with(&format!("{}/projects", self.api), &[("ids", &list(some))])?).await?;
            found.extend(own.into_iter().map(|own| (own.id.clone(), own)));
        }
        Ok(found)
    }

    /// These, and then all they need that isn't among what the server `has`, each once.
    async fn whole(&self, wanted: Vec<Wanted>, has: &HashSet<String>) -> Result<Vec<(&'static AddonKind, Version)>> {
        let mut taken: HashSet<String> = has.iter().cloned().chain(wanted.iter().map(|own| own.project.clone())).collect();
        let (mut all, mut next) = (Vec::new(), wanted);
        while !next.is_empty() {
            ensure!(all.len() + next.len() <= MOST, "it needs too much");
            let mut going = JoinSet::new();
            for (place, wanted) in std::mem::take(&mut next).into_iter().enumerate() {
                let own = self.clone();
                going.spawn(async move { (place, own.release(&wanted).await, wanted) });
            }
            let mut found = going.join_all().await;
            found.sort_by_key(|(place, ..)| *place);
            for (_, own, wanted) in found {
                let kind = self.kind(&wanted.kind)?;
                let Some(own) = own? else {
                    let names = self.projects([&wanted.project].into_iter()).await?;
                    bail!(self.say("addons.noFit", names.get(&wanted.project).map_or(&wanted.project, |own| &own.title)));
                };
                // There's only one of what's linked, so nothing comes with it
                for needs in own.dependencies.iter().filter(|own| !kind.linked && own.dependency_type == "required") {
                    let Some(project) = &needs.project_id else {
                        bail!(self.say("addons.elsewhere", needs.file_name.as_deref().unwrap_or("?")));
                    };
                    if taken.insert(project.clone()) {
                        next.push(Wanted { kind: wanted.kind.clone(), project: project.clone(), release: String::new() });
                    }
                }
                all.push((kind, own));
            }
        }
        Ok(all)
    }

    /// It's where Modrinth has its files, and can be checked.
    fn may_have(&self, url: &str, hashes: &Hashes) -> Result<()> {
        ensure!(url.strip_prefix(&self.files).is_some_and(|rest| rest.starts_with('/')), "a file at {url}");
        ensure!(hashes.sha512.len() == 128, "a file that can't be checked");
        Ok(())
    }

    /// The file that is this version of it.
    fn file(&self, kind: &'static AddonKind, own: Version) -> Result<Download> {
        let file = own.files.iter().find(|file| file.primary).or(own.files.first()).with_context(|| format!("{} has no file", own.id))?;
        // Whoever made it said what it's called
        let name = &file.filename;
        let is_plain = !name.starts_with('.') && !name.contains(|own: char| own.is_control() || "/\\:*?\"<>|".contains(own));
        ensure!(is_plain && name.to_lowercase().ends_with(&format!(".{}", kind.ending)), "a file called {name}");
        self.may_have(&file.url, &file.hashes)?;
        ensure!(!kind.linked || file.hashes.sha1.len() == 40, "a file that the game can't check");
        let check = if kind.linked { Check::Sha1(file.hashes.sha1.clone()) } else { Check::Sha512(file.hashes.sha512.clone()) };
        Ok(Download { kind, project: own.project_id, file: name.clone(), from: Comes::Web { url: file.url.clone(), check }, record: None })
    }
}

/// What it's told about files of this kind.
fn sums<'a>(kind: &AddonKind, sums: impl Iterator<Item = &'a String>) -> Value {
    json!({"hashes": sums.collect::<Vec<_>>(), "algorithm": if kind.linked { "sha1" } else { "sha512" }})
}

pub async fn known(choice: Choice, files: Vec<(&'static AddonKind, String)>, endpoints: Endpoints) -> Result<BTreeMap<String, Known>> {
    let library = Library::new(choice, &endpoints, "en")?;
    let (mut found, mut newer): (BTreeMap<String, Version>, BTreeMap<String, Version>) = Default::default();
    for kind in addons::Minecraft.kinds(&library.choice.software, &library.choice.version) {
        let of = || files.iter().filter(|(of, _)| *of == kind).map(|(_, sum)| sum);
        if of().next().is_none() {
            continue;
        }
        let own: BTreeMap<String, Version> = fetch::answer(&format!("{}/version_files", library.api), &sums(kind, of())).await?;
        // Whoever has one that's ready isn't given one that isn't
        for ready in [true, false] {
            let mut asks = sums(kind, of().filter(|sum| own.get(*sum).is_some_and(|own| (own.version_type == "release") == ready)));
            if asks["hashes"] == json!([]) {
                continue;
            }
            asks["loaders"] = json!(loaders(kind, &library.choice.software));
            asks["game_versions"] = json!([&library.choice.version]);
            if ready {
                asks["version_types"] = json!(["release"]);
            }
            newer.extend(fetch::answer::<BTreeMap<String, Version>>(&format!("{}/version_files/update", library.api), &asks).await?);
        }
        found.extend(own);
    }
    // Whatever there is of those that nothing fits
    let fits = |own: &Version| own.game_versions.contains(&library.choice.version);
    let mut last: BTreeMap<String, Version> = BTreeMap::new();
    for kind in addons::Minecraft.kinds(&library.choice.software, &library.choice.version) {
        let lost = files.iter().filter(|(of, sum)| *of == kind && !newer.contains_key(sum) && found.get(sum).is_some_and(|own| !fits(own)));
        let mut asks = sums(kind, lost.map(|(_, sum)| sum));
        if asks["hashes"] != json!([]) {
            asks["loaders"] = json!(loaders(kind, &library.choice.software));
            last.extend(fetch::answer::<BTreeMap<String, Version>>(&format!("{}/version_files/update", library.api), &asks).await?);
        }
    }
    let projects = library.projects(found.values().map(|own| &own.project_id).collect::<HashSet<_>>().into_iter()).await?;
    let known = |(sum, own): (String, Version)| {
        // One that doesn't fit is worse than an older one that does
        let update = newer.get(&sum).filter(|new| new.id != own.id && (!fits(&own) || new.date_published > own.date_published)).map(|own| own.id.clone());
        let stranded = (!fits(&own) && !newer.contains_key(&sum)).then(|| last.remove(&sum).map(|own| own.game_versions).unwrap_or_default());
        let offer = projects.get(&own.project_id).map(Own::offer).unwrap_or(Offer { project: own.project_id, ..Default::default() });
        (sum, Known { offer, version: own.version_number, update, stranded })
    };
    Ok(found.into_iter().map(known).collect())
}

pub async fn find(choice: Choice, kind: &'static AddonKind, typed: String, many: u32, endpoints: Endpoints) -> Result<Offers> {
    let mut facets =
        vec![any("project_type", &[kind.id]), any("categories", &loaders(kind, &choice.software)), any("versions", std::slice::from_ref(&choice.version))];
    if kind.id == "mod" {
        facets.push(any("server_side", &FOR_SERVERS));
    }
    search(typed, facets, many, &endpoints).await
}

/// The others are only for players.
const FOR_SERVERS: [&str; 2] = ["required", "optional"];

/// Those that are any of these.
fn any(name: &str, all: &[impl Display]) -> Vec<String> {
    all.iter().map(|own| format!("{name}:{own}")).collect()
}

/// Those that go by these words and are of all `facets`, or the ones used most.
async fn search(typed: String, facets: Vec<Vec<String>>, many: u32, endpoints: &Endpoints) -> Result<Offers> {
    #[derive(Deserialize)]
    struct Found {
        hits: Vec<Value>,
        total_hits: usize,
    }
    let order = if typed.is_empty() { "downloads" } else { "relevance" };
    let values = [("query", typed.as_str()), ("facets", &list(&facets)), ("index", order), ("limit", &many.to_string())];
    let found: Found = fetch::json(&fetch::with(&format!("{}/search", at(endpoints, "modrinth")?), &values)?).await?;
    let offer = |own: &Value| {
        let text = |name: &str| own[name].as_str().unwrap_or_default().to_string();
        Offer {
            project: text("project_id"),
            name: text("title"),
            about: text("description"),
            icon: text("icon_url"),
            used: Used::Downloads(own["downloads"].as_u64().unwrap_or_default()),
        }
    };
    // It has some that say otherwise by themselves. Nothing that's for players is for servers
    let fits = |own: &&Value| own["server_side"] != "unsupported" || own["project_type"] == "resourcepack";
    Ok(Offers { more: found.total_hits > found.hits.len(), all: found.hits.iter().filter(fits).map(offer).collect() })
}

pub async fn about(choice: Choice, kind: &'static AddonKind, project: String, endpoints: Endpoints, lang: String) -> Result<Project> {
    let library = Library::new(choice, &endpoints, &lang)?;
    let own = library.projects([&project].into_iter()).await?.into_values().next().with_context(|| library.say("addons.gone", ""))?;
    let mut all = library.versions(kind, &project).await?;
    let best = newest(&all).map(|own| own.id.clone());
    all.sort_by_key(|own| (Some(&own.id) != best.as_ref(), std::cmp::Reverse(own.date_published)));
    let license = own.license.as_ref().map(|own| match own.name.as_str() {
        "" => own.id.trim_start_matches("LicenseRef-").replace('-', " "),
        name => name.into(),
    });
    let loaders = own.loaders.iter().map(|own| capitalized(own)).collect::<Vec<_>>().join(", ");
    let facts = [
        ("downloads", compact(&lang, own.downloads)),
        ("follows", compact(&lang, own.followers)),
        ("lastUpdated", day_of(own.updated.as_millisecond().max(0) as u64)),
        ("license", license.unwrap_or_default()),
        ("loaders", if loaders.is_empty() { WORDS.get(&lang, "addons.unknown", &[]) } else { loaders }),
    ];
    Ok(Project {
        offer: own.offer(),
        facts: facts.map(|(words, value)| (WORDS.get(&lang, &format!("addons.detail.{words}"), &[]), value)).into(),
        link: format!("https://modrinth.com/{}/{}", own.project_type, own.slug),
        pictures: pictures_in(&own.body).into_iter().map(|address| (address, String::new())).collect(),
        body: own.body,
        releases: all.into_iter().take(SOME_RELEASES).map(|own| Release { id: own.id, version: own.version_number }).collect(),
    })
}

pub async fn plan(choice: Choice, wanted: Vec<Wanted>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Result<Plan> {
    let library = Library::new(choice, &endpoints, &lang)?;
    let first = wanted.first().context("nothing is wanted")?;
    let kind = library.kind(&first.kind)?;
    let own = library.release(first).await?.with_context(|| library.say("addons.noFit", ""))?;
    // There's only one of what's linked, so nothing comes with it
    let of = |kind: &str| own.dependencies.iter().filter(|own| own.dependency_type == kind).filter_map(|own| own.project_id.clone()).collect::<Vec<_>>();
    let (needs, likes, clashes) = if kind.linked { Default::default() } else { (of("required"), of("optional"), of("incompatible")) };
    let chosen: HashSet<String> = wanted.iter().map(|own| own.project.clone()).collect();
    let mut plan = Plan::default();
    let all = match library.whole(wanted, &has).await {
        Ok(all) => all,
        Err(error) if error.is::<fetch::Trouble>() => return Err(error),
        Err(error) => {
            plan.trouble = Some(format!("{error:#}"));
            Vec::new()
        }
    };
    let mut others: HashMap<String, Version> = all.into_iter().map(|(_, own)| (own.project_id.clone(), own)).filter(|(id, _)| *id != own.project_id).collect();
    for id in likes.iter().filter(|id| !has.contains(*id)) {
        if !others.contains_key(id)
            && let Some(own) = library.best(kind, id).await?
        {
            others.insert(id.clone(), own);
        }
    }
    let names = library.projects(others.keys().chain(&likes).chain(&clashes).collect::<HashSet<_>>().into_iter()).await?;
    let name = |id: &String| names.get(id).map(|own| own.title.clone());
    let part = |id: &String| {
        let own = others.get(id);
        Some(Part {
            project: id.clone(),
            name: name(id)?,
            version: own.map(|own| own.version_number.clone()),
            games: own.map(|own| own.game_versions.clone()).unwrap_or_default(),
        })
    };
    plan.needs = needs.iter().filter(|id| others.contains_key(*id) && !likes.contains(id)).filter_map(part).collect();
    plan.likes = likes.iter().filter(|id| !has.contains(*id)).filter_map(part).collect();
    let is_said = |id: &&String| needs.contains(id) || likes.contains(id) || chosen.contains(*id);
    plan.brings = others.keys().filter(|id| !is_said(id)).filter_map(name).collect();
    plan.brings.sort();
    plan.clashes = clashes.iter().filter_map(name).collect();
    Ok(plan)
}

/// Where the pictures in what a page says are.
fn pictures_in(text: &str) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    for event in Parser::new(text) {
        match event {
            Event::Start(Tag::Image { dest_url, .. }) => drop(found.insert(dest_url.to_string())),
            Event::Html(own) | Event::InlineHtml(own) => {
                let sources = own.split("<img").skip(1).filter_map(|tag| {
                    let (_, value) = tag.split('>').next()?.split_once("src=")?;
                    let quote = value.chars().next().filter(|quote| "\"'".contains(*quote))?;
                    value[1..].split(quote).next()
                });
                found.extend(sources.map(|own| own.replace("&amp;", "&")));
            }
            _ => {}
        }
    }
    found.retain(|own| own.starts_with("https://") || own.starts_with("http://"));
    found
}

pub async fn get(choice: Choice, wanted: Vec<Wanted>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Result<Vec<Download>> {
    let library = Library::new(choice, &endpoints, &lang)?;
    library.whole(wanted, &has).await?.into_iter().map(|(kind, own)| library.file(kind, own)).collect()
}

pub async fn find_packs(software: String, typed: String, many: u32, endpoints: Endpoints) -> Result<Offers> {
    let facets = vec![any("project_type", &["modpack"]), any("categories", &[software]), any("server_side", &FOR_SERVERS)];
    search(typed, facets, many, &endpoints).await
}

/// The software that modpacks can be for, by the names that both Modrinth and a server's settings have.
pub const PACKED: [&str; 3] = ["fabric", "neoforge", "forge"];

/// The file that's a version of a modpack.
fn mrpack(own: &Version) -> Option<&Published> {
    own.files.iter().find(|file| file.primary).or(own.files.first()).filter(|file| file.filename.to_lowercase().ends_with(".mrpack"))
}

/// A modpack, and all of it that a server can have, the newest first.
pub async fn releases(project: String, endpoints: Endpoints, lang: String) -> Result<(Offer, Vec<PackRelease>)> {
    let library = Library::new(Choice::default(), &endpoints, &lang)?;
    let own = library.projects([&project].into_iter()).await?.into_values().next().with_context(|| WORDS.get(&lang, "packs.gone", &[]))?;
    let all = format!("{}/project/{}/version", library.api, check(&own.id)?);
    let all: Vec<Version> = fetch::json(&fetch::with(&all, &[("include_changelog", "false")])?).await?;
    let release = |release: &Version| {
        mrpack(release)?;
        let software = PACKED.iter().find(|name| release.loaders.iter().any(|own| own == *name))?;
        let version = release.game_versions.iter().max_by_key(|own| numbers(own))?;
        let pack = Pack {
            project: own.id.clone(),
            release: release.id.clone(),
            name: own.title.clone(),
            version: release.version_number.clone(),
            ..Default::default()
        };
        Some(PackRelease {
            games: release.game_versions.clone(),
            choice: Choice { software: software.to_string(), version: version.clone(), pack: Some(pack) },
        })
    };
    Ok((own.offer(), all.iter().filter_map(release).collect()))
}

/// Where a modpack is, and what a server's settings say of it, as v0.5 has it.
pub struct Mrpack {
    pub url: String,
    pub check: Check,
    pub record: Value,
}

pub async fn pack(wanted: &Pack, endpoints: &Endpoints, lang: &str) -> Result<Mrpack> {
    let library = Library::new(Choice::default(), endpoints, lang)?;
    let gone = || WORDS.get(lang, "packs.gone", &[]);
    let release: Version = fetch::json(&format!("{}/version/{}", library.api, check(&wanted.release).with_context(gone)?)).await?;
    ensure!(release.project_id == wanted.project, "{} isn't of {}", release.id, wanted.project);
    let own = library.projects([&wanted.project].into_iter()).await?.remove(&wanted.project).with_context(gone)?;
    let file = mrpack(&release).with_context(gone)?;
    library.may_have(&file.url, &file.hashes)?;
    let record = json!({
        "projectId": own.id, "versionId": release.id, "slug": own.slug, "title": own.title, "versionNumber": release.version_number, "files": [],
    });
    Ok(Mrpack { url: file.url.clone(), check: Check::Sha512(file.hashes.sha512.clone()), record })
}
