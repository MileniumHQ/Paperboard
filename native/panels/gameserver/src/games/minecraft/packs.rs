//! Modpacks: a zip (`.mrpack`) that names the mods in it and the software they're for, and has the settings of those.
//! What each looks like: https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{BufReader, ErrorKind},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
};

use anyhow::{Context, Result, ensure};
use fetch::Check;
use serde::Deserialize;
use serde_json::{Map, Value};
use tokio::task::{JoinSet, spawn_blocking};
use zip::ZipArchive;

use super::{modrinth, needs, properties::Properties, software};
use crate::{
    WORDS,
    games::{
        Endpoints, Job, PackRelease, Packs, Pending, Software, share,
        swap::{Making, Olds, is_plain},
    },
    list::{PACK, Saved},
    words::{Offer, Setup, Step},
    world_files,
};

/// What a server has from its pack, in its folder.
const LIST: &str = ".modpack";
const INDEX: &str = "modrinth.index.json";
/// The first is for everyone. What's in the second is there instead on a server.
const LAYERS: [&str; 2] = ["overrides/", "server-overrides/"];
const PROPERTIES: &str = "server.properties";
/// What no pack may bring, as it's the software's, or says who may do what.
const NOT_ITS: [&str; 14] = [
    "eula.txt",
    "ops.json",
    "whitelist.json",
    "banned-players.json",
    "banned-ips.json",
    "usercache.json",
    "logs",
    "crash-reports",
    "libraries",
    "versions",
    "server.jar",
    "run.sh",
    "run.bat",
    "user_jvm_args.txt",
];
/// Only a player's game has any use for these, and they're large.
const FOR_PLAYERS: [&str; 5] = ["shaderpacks", "resourcepacks", "screenshots", "saves", "options.txt"];
/// What a pack may say about a new server. The rest decides who gets in, or where.
const PROPER: [&str; 14] = [
    "level-name",
    "level-seed",
    "level-type",
    "generator-settings",
    "generate-structures",
    "difficulty",
    "gamemode",
    "hardcore",
    "allow-flight",
    "allow-nether",
    "enable-command-block",
    "max-tick-time",
    "view-distance",
    "simulation-distance",
];
/// Where else than from Modrinth its mods can be, as Modrinth itself has it.
const ELSEWHERE: [&str; 3] = ["https://github.com/", "https://raw.githubusercontent.com/", "https://gitlab.com/"];
/// The names of the software that packs are for. The first are those of the ones that can be had here.
const LOADERS: [(&str, &str); 4] = [("fabric-loader", "fabric"), ("neoforge", "neoforge"), ("forge", "forge"), ("quilt-loader", "Quilt")];
const LARGEST_INDEX: u64 = 32 << 20;
/// How many of its files are on their way at once.
const AT_ONCE: usize = 8;

pub struct Minecraft;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    format_version: u32,
    game: String,
    dependencies: BTreeMap<String, String>,
    files: Vec<Named>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Named {
    path: String,
    hashes: Hashes,
    env: Option<Env>,
    downloads: Vec<String>,
    file_size: u64,
}

#[derive(Clone, Deserialize)]
struct Hashes {
    sha512: String,
}

#[derive(Clone, Deserialize)]
struct Env {
    server: Option<String>,
}

/// One that's here, and what it's for.
pub struct Pack {
    pub software: &'static Software,
    pub version: String,
    pub build: String,
    /// What the server's settings say of it.
    pub record: Value,
    zip: PathBuf,
    /// Those that are elsewhere, with where they are.
    away: Vec<(Named, String)>,
    /// Mods that are elsewhere too, and only for players, as the pack has it.
    for_players: Vec<(Named, String)>,
    /// Those in the zip, by their place in it.
    inside: Vec<(usize, String)>,
    /// How many bytes all of it takes.
    size: u64,
    /// Where the zip has what it says about a server.
    proper: Option<usize>,
}

/// Where a file of a pack goes, or that a server that `has` a world already does without it.
fn place(path: &str, has: Option<&str>, unsafe_: &str) -> Result<Option<String>> {
    ensure!(is_plain(path), "{unsafe_} ({path})");
    let top = path.split('/').next().unwrap_or_default().to_lowercase();
    let is_kept = has
        .map(str::to_lowercase)
        .is_some_and(|world| top == "server-icon.png" || top.strip_prefix(&world).is_some_and(|rest| ["", "_nether", "_the_end"].contains(&rest)));
    let is_ours = top.starts_with('.') || NOT_ITS.contains(&&*top) || FOR_PLAYERS.contains(&&*top) || top == PROPERTIES;
    Ok((!is_kept && !is_ours).then(|| path.into()))
}

fn read(zip: PathBuf, record: Value, has: Option<&str>, files: &str, lang: &str) -> Result<Pack> {
    let say = |words: &str, name: &str| WORDS.get(lang, words, &[("name", &name)]);
    let damaged = || say("packs.damaged", "");
    let mut all = ZipArchive::new(BufReader::new(File::open(&zip)?)).with_context(damaged)?;
    let at = all.index_for_name(INDEX).with_context(damaged)?;
    let index: Index = serde_json::from_reader(std::io::Read::take(all.by_index(at)?, LARGEST_INDEX)).with_context(damaged)?;
    ensure!(index.format_version == 1 && index.game == "minecraft", "a modpack of format {} for {}", index.format_version, index.game);
    let (loader, build) = LOADERS.iter().find_map(|(name, own)| Some((*own, index.dependencies.get(*name)?))).with_context(damaged)?;
    let software = software::ALL.iter().find(|own| own.id == loader).with_context(|| say("packs.otherSoftware", loader))?;
    let version = index.dependencies.get("minecraft").with_context(damaged)?.clone();

    // By a name that's the same where big and small letters are
    let mut inside: BTreeMap<String, (usize, String)> = BTreeMap::new();
    let (mut size, mut proper) = (0_u64, None);
    let not_safe = say("worlds.unsafe", "");
    for layer in LAYERS {
        for own in 0..all.len() {
            let file = all.by_index_raw(own)?;
            // Some programs on Windows write these the wrong way around. A link could lead anywhere
            let name = file.name()?.replace('\\', "/");
            let Some(path) = name.strip_prefix(layer).filter(|_| file.is_file()) else { continue };
            if path == PROPERTIES {
                // Those of a server that was set up stay as they are
                proper = has.is_none().then_some(own);
            } else if let Some(path) = place(path, has, &not_safe)? {
                size = size.saturating_add(file.size());
                inside.insert(path.to_lowercase(), (own, path));
            }
        }
    }
    let (mut away, mut for_players): (BTreeMap<String, (Named, String)>, _) = (BTreeMap::new(), Vec::new());
    for own in index.files {
        let is_for_players = own.env.as_ref().and_then(|env| env.server.as_deref()) == Some("unsupported");
        if is_for_players && !own.path.starts_with("mods/") {
            continue;
        }
        let Some(path) = place(&own.path, has, &not_safe)?.filter(|path| !inside.contains_key(&path.to_lowercase())) else { continue };
        let may = |url: &&String| url.strip_prefix(files).is_some_and(|rest| rest.starts_with('/')) || ELSEWHERE.iter().any(|from| url.starts_with(from));
        let url = own.downloads.iter().find(may).cloned();
        if is_for_players {
            for_players.extend(url.map(|url| (own, url)));
            continue;
        }
        let url = url.with_context(|| say("packs.elsewhere", &own.path))?;
        ensure!(own.hashes.sha512.len() == 128, "{path} can't be checked");
        size = size.saturating_add(own.file_size);
        away.insert(path.to_lowercase(), (own, url));
    }
    let (away, inside) = (away.into_values().collect(), inside.into_values().collect());
    Ok(Pack { software, version, build: build.clone(), record, zip, away, for_players, inside, size, proper: proper.filter(|_| has.is_none()) })
}

impl Pack {
    /// Gets the one that's wanted. `making` is where the server's software is made.
    pub async fn get(job: &Job, making: &Making) -> Result<Option<Self>> {
        let Some(wanted) = &job.choice.pack else { return Ok(None) };
        let own = modrinth::pack(wanted, &job.endpoints, &job.lang).await?;
        let zip = making.beside().join("pack.mrpack");
        let going = |now: fetch::Progress| (job.news)(Setup::Going { step: Step::Pack, share: share(now.bytes, now.of), of: now.of });
        fetch::file(&own.url, &zip, &own.check, going).await?;
        // A server that was set up has its own world, and is as someone wants it
        let has = job.was.is_set_up().then(|| Properties::load(&job.folder.join(PROPERTIES))).transpose()?;
        let has = has.map(|own| own.get("level-name").filter(|name| !name.trim().is_empty()).unwrap_or_else(|| "world".into()));
        let (files, lang) = (modrinth::files(&job.endpoints)?.to_string(), job.lang.clone());
        let mut pack = spawn_blocking(move || read(zip, own.record, has.as_deref().map(str::trim), &files, &lang)).await??;
        pack.record["mcVersion"] = pack.version.clone().into();
        pack.record["loaderVersion"] = pack.build.clone().into();
        Ok(Some(pack))
    }

    /// Puts its files among what's made, with a list of them.
    pub async fn lay(self, job: &Job, files: &Path) -> Result<()> {
        world_files::has_room(files, self.size, &job.lang)?;
        let total = self.away.iter().map(|(own, _)| own.file_size).sum::<u64>();
        let news = |done| (job.news)(Setup::Going { step: Step::Addons, share: share(done, Some(total)), of: Some(total) });
        let mut paths: Vec<String> = self.inside.iter().map(|(_, path)| path.clone()).chain(self.away.iter().map(|(own, _)| own.path.clone())).collect();
        get(self.away, files, news).await?;
        let (zip, inside, to) = (self.zip.clone(), self.inside, files.to_path_buf());
        spawn_blocking(move || {
            let mut all = ZipArchive::new(BufReader::new(File::open(zip)?))?;
            inside.iter().try_for_each(|(own, path)| world_files::take_out(&mut all, *own, &to.join(path)))
        })
        .await??;
        paths.extend(add_needed(self.for_players, files, self.software.id).await?);
        paths.sort();
        let (files, folder) = (files.to_path_buf(), job.folder.clone());
        spawn_blocking(move || {
            fs::write(files.join(LIST), serde_json::to_vec(&paths)?)?;
            let Some(proper) = self.proper else { return Ok(()) };
            let own = self.zip.with_file_name(PROPERTIES);
            world_files::take_out(&mut ZipArchive::new(BufReader::new(File::open(&self.zip)?))?, proper, &own)?;
            let (own, mut new) = (Properties::load(&own)?, Properties::load(&folder.join(PROPERTIES))?);
            for (key, value) in PROPER.iter().filter_map(|key| Some((key, own.get(key)?))) {
                // It's where the world goes
                if *key != "level-name" || is_plain(&value) && !value.contains('/') && !value.starts_with('.') {
                    new.set(key, &value);
                }
            }
            new.save()
        })
        .await?
    }
}

/// Gets files that are elsewhere, and says how many bytes of them are here.
async fn get(all: Vec<(Named, String)>, files: &Path, news: impl Fn(u64)) -> Result<()> {
    news(0);
    let done = Arc::new(AtomicU64::new(0));
    let mut going = JoinSet::new();
    for (own, url) in all {
        if going.len() >= AT_ONCE {
            going.join_next().await.context("nothing is on its way")???;
            news(done.load(Relaxed));
        }
        let (to, done) = (files.join(&own.path), done.clone());
        fs::create_dir_all(to.parent().context("no folder")?)?;
        going.spawn(async move {
            let mut before = 0;
            let progress = |now: fetch::Progress| {
                done.fetch_add(now.bytes - before, Relaxed);
                before = now.bytes;
            };
            fetch::file(&url, &to, &Check::Sha512(own.hashes.sha512), progress).await.with_context(|| own.path)
        });
    }
    while let Some(went) = going.join_next().await {
        went??;
        news(done.load(Relaxed));
    }
    Ok(())
}

/// Adds those of a player's mods that the server's need. What's added can need others.
async fn add_needed(mut for_players: Vec<(Named, String)>, files: &Path, software: &'static str) -> Result<Vec<String>> {
    let (mods, mut added) = (files.join("mods"), Vec::new());
    loop {
        let mods = mods.clone();
        let missing = spawn_blocking(move || needs::missing(&mods, software)).await??;
        let (could_be, others): (Vec<_>, _) = for_players.into_iter().partition(|(own, _)| missing.iter().any(|id| needs::could_be(&own.path, id)));
        if could_be.is_empty() {
            return Ok(added);
        }
        for_players = others;
        let paths: Vec<_> = could_be.iter().map(|(own, _)| own.path.clone()).collect();
        get(could_be, files, |_| ()).await?;
        for path in paths {
            if needs::is_one(&files.join(&path), software, &missing) {
                added.push(path);
            } else {
                fs::remove_file(files.join(&path))?;
            }
        }
    }
}

/// What a server has from its pack, and which one that is.
fn old(was: &Saved, folder: &Path) -> Result<(Option<String>, Vec<String>)> {
    let Some(pack) = was.settings.get(PACK).filter(|own| own.is_object() && was.is_set_up()) else { return Ok((None, Vec::new())) };
    let files = match fs::read(folder.join(LIST)) {
        Ok(list) => serde_json::from_slice(&list).with_context(|| format!("{LIST} is damaged"))?,
        // v0.5 has them in the settings
        Err(error) if error.kind() == ErrorKind::NotFound => serde_json::from_value(pack["files"].clone()).unwrap_or_default(),
        Err(error) => return Err(error).context(LIST),
    };
    Ok((Some(pack["projectId"].as_str().unwrap_or_default().into()), files))
}

/// What goes when a server gets this pack, or none. The mods of the last version of the same pack aren't kept in the
/// trash, and mods that aren't from a pack only go when another one comes.
pub fn olds(was: &Saved, folder: &Path, new: Option<&str>, software: Vec<String>) -> Result<Olds> {
    let (had, files) = old(was, folder)?;
    let updates = new.is_some() && had.as_deref() == new;
    let (mods, mut gone): (Vec<_>, Vec<_>) = files.into_iter().partition(|path| updates && path.starts_with("mods/"));
    if new.is_some() && !updates {
        let own = match fs::read_dir(folder.join("mods")) {
            Err(error) if error.kind() == ErrorKind::NotFound => Vec::new(),
            entries => entries?.collect::<Result<Vec<_>, _>>()?,
        };
        let names = own.iter().filter_map(|own| own.file_name().into_string().ok());
        let jars = names.filter(|name| name.to_lowercase().ends_with(".jar")).map(|name| format!("mods/{name}"));
        gone.extend(jars.filter(|path| !gone.contains(path)).collect::<Vec<_>>());
    }
    let list = had.map(|_| LIST.to_string());
    Ok(Olds { replaced: software.into_iter().chain(mods).chain(list).collect(), gone })
}

/// What a server's settings say now that it has this pack, or none anymore.
pub fn record(was: &Saved, new: Option<Value>) -> Map<String, Value> {
    let gone = was.settings.contains_key(PACK).then_some(Value::Null);
    new.or(gone).map(|own| (PACK.to_string(), own)).into_iter().collect()
}

impl Packs for Minecraft {
    fn fits(&self, software: &str) -> bool {
        modrinth::PACKED.contains(&software)
    }

    fn library(&self) -> (&'static str, &'static str) {
        ("Modrinth", "https://modrinth.com/modpacks")
    }

    fn find(&self, software: &str, typed: String, many: u32, endpoints: Endpoints) -> Pending<Vec<Offer>> {
        Box::pin(modrinth::find_packs(software.into(), typed, many, endpoints))
    }

    fn releases(&self, project: String, endpoints: Endpoints, lang: String) -> Pending<(Offer, Vec<PackRelease>)> {
        Box::pin(modrinth::releases(project, endpoints, lang))
    }

    fn brought(&self, saved: &Saved, folder: &Path) -> Result<HashSet<String>> {
        Ok(old(saved, folder)?.1.into_iter().collect())
    }
}
