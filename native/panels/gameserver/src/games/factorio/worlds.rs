//! A server's worlds: its saves, which are a zip each. The game puts its autosaves beside them, with a `_` before
//! their names.
use std::{
    fs::{self, File},
    io::{BufReader, ErrorKind},
    path::Path,
    process::Stdio,
    time::{Duration, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail, ensure};
use paper::{
    lang::{date, date_only, size},
    store,
};
use serde_json::{Map, Value, json};
use tokio::{process::Command, time::timeout};
use zip::ZipArchive;

use super::{DATA, RELEASES, launch, options};
use crate::{
    WORDS,
    games::{Its, Lacks, Pending, Worlds, release},
    words::World,
};

pub const OPTION: &str = "save";
pub const SAVES: &str = "saves";
/// The one that a server makes by itself.
const FIRST: &str = "World";
const ENDING: &str = ".zip";
/// What Space Age is made of, all of which it needs.
const EXPANSION: [&str; 4] = ["elevated-rails", "quality", "recycler", "space-age"];
/// How long a new one may take.
const MAKING: Duration = Duration::from_secs(300);

pub struct Factorio;

/// Where one is, from where the server runs.
pub fn save_of(name: &str) -> String {
    format!("{SAVES}/{name}{ENDING}")
}

fn names(folder: &Path) -> Result<Vec<String>> {
    let mut names = Vec::new();
    let entries = match fs::read_dir(folder.join(DATA).join(SAVES)) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(names),
        entries => entries?,
    };
    for entry in entries {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if let Some(name) = name.strip_suffix(ENDING).filter(|own| !own.starts_with(['_', '.']) && entry.path().is_file()) {
            names.push(name.into());
        }
    }
    names.sort();
    Ok(names)
}

/// The one that a start plays. Empty when someone has to choose.
pub fn active(folder: &Path, chosen: &str) -> Result<String> {
    let mut all = names(folder)?;
    Ok(if all.iter().any(|own| own == chosen) {
        chosen.into()
    } else if all.len() > 1 {
        String::new()
    } else {
        all.pop().unwrap_or_else(|| FIRST.into())
    })
}

fn mods(folder: &Path) -> Result<Option<Value>> {
    let path = folder.join(DATA).join("mods/mod-list.json");
    store::load(&path).with_context(|| path.display().to_string())
}

/// Whether the expansion is on, which after a start is as in its world. `None` before there was one.
pub fn has_space_age(folder: &Path) -> Result<Option<bool>> {
    let Some(own) = mods(folder)? else { return Ok(None) };
    let is_on = |own: &Value| own["name"] == EXPANSION[3] && own["enabled"] == true;
    Ok(Some(own["mods"].as_array().is_some_and(|all| all.iter().any(is_on))))
}

/// A new map gets the mods that are on. Those that a person added stay as they are.
fn turn(folder: &Path, space_age: bool) -> Result<()> {
    let was = mods(folder)?.unwrap_or_default();
    let others =
        was["mods"].as_array().into_iter().flatten().filter(|own| own["name"].as_str().is_some_and(|name| name != "base" && !EXPANSION.contains(&name)));
    let own = [json!({"name": "base", "enabled": true})].into_iter().chain(EXPANSION.map(|name| json!({"name": name, "enabled": space_age})));
    let all: Vec<Value> = own.chain(others.cloned()).collect();
    let place = folder.join(DATA).join("mods");
    fs::create_dir_all(&place)?;
    Ok(store::save(&place.join("mod-list.json"), &json!({"mods": all}))?)
}

/// Has the program make this one, as these settings say. Returns what it's told for that.
pub fn making(folder: &Path, name: &str, settings: &Map<String, Value>, lang: &str) -> Result<Vec<String>> {
    let set = |id: &str| options::value(settings, id);
    let (preset, seed) = (set("preset"), set("seed"));
    let seed = seed.as_str().unwrap_or_default().trim();
    ensure!(seed.is_empty() || seed.parse::<u32>().is_ok(), WORDS.get(lang, "factorio.seedRule", &[]));
    turn(folder, set("spaceAge") == true)?;
    let mut words = vec!["--create".into(), save_of(name), "--preset".into(), preset.as_str().unwrap_or_default().into()];
    if !seed.is_empty() {
        words.extend(["--map-gen-seed".into(), seed.into()]);
    }
    Ok(launch::CONFIG.map(String::from).into_iter().chain(words).collect())
}

/// Why it failed, out of all that it printed.
fn reason(printed: &str) -> String {
    let errors: Vec<&str> = printed.lines().filter_map(|line| Some(line.split_once(" Error ")?.1.split_once(": ")?.1)).collect();
    if !errors.is_empty() {
        return errors.join(" ");
    }
    let said: Vec<&str> = printed.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    said[said.len().saturating_sub(3)..].join(" ")
}

impl Worlds for Factorio {
    fn option(&self) -> &'static str {
        OPTION
    }

    fn ending(&self) -> Option<&'static str> {
        Some(ENDING)
    }

    fn remembers(&self) -> bool {
        true
    }

    fn names(&self, folder: &Path) -> Result<Vec<String>> {
        names(folder)
    }

    fn about(&self, folder: &Path, name: &str) -> Result<Option<World>> {
        let about = match folder.join(DATA).join(save_of(name)).metadata() {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            about => about?,
        };
        let played = about.modified()?.duration_since(UNIX_EPOCH)?.as_millis() as u64;
        Ok(Some(World { name: name.into(), made: true, played: Some(played), ..Default::default() }))
    }

    fn summary(&self, world: &World, lang: &str) -> String {
        WORDS.get(lang, "worlds.factorio.summary", &[("size", &size(lang, world.size)), ("date", &date_only(world.played.unwrap_or_default()))])
    }

    fn rows(&self, world: &World, lang: &str) -> Vec<[String; 2]> {
        let say = |words: &str| WORDS.get(lang, words, &[]);
        let file = WORDS.get(lang, "worlds.factorio.fileAndSize", &[("file", &format!("{}{ENDING}", world.name)), ("size", &size(lang, world.size))]);
        vec![[say("worlds.factorio.file"), file], [say("worlds.factorio.lastSaved"), date(world.played.unwrap_or_default())]]
    }

    fn delete_note(&self, world: &World, lang: &str) -> String {
        WORDS.get(lang, if world.active { "worlds.factorio.deleteNoteActive" } else { "worlds.factorio.deleteNote" }, &[("name", &world.name)])
    }

    fn rule(&self) -> &'static str {
        "worlds.factorio.nameHint"
    }

    fn notes(&self) -> [Option<&'static str>; 2] {
        [Some("worlds.factorio.uploadNote"), Some("worlds.factorio.generatedNow")]
    }

    fn places(&self, name: &str) -> Vec<String> {
        vec![format!("{DATA}/{}", save_of(name))]
    }

    fn is_name(&self, name: &str) -> bool {
        (1..=60).contains(&name.len())
            && name.starts_with(|own: char| own.is_ascii_alphanumeric())
            && name.bytes().all(|own| own.is_ascii_alphanumeric() || b" _.-".contains(&own))
            && !name.ends_with(' ')
            && !name.to_lowercase().ends_with(ENDING)
    }

    /// One has a single folder, with its map in it.
    fn check(&self, file: &Path, lang: &str) -> Result<()> {
        let say = |words: &str| WORDS.get(lang, words, &[]);
        let zip = ZipArchive::new(BufReader::new(File::open(file)?)).with_context(|| say("factorio.notASave"))?;
        let names = zip.file_names().collect::<Result<Vec<_>, _>>().with_context(|| say("factorio.notASave"))?;
        let top = names.first().and_then(|own| own.split_once('/')).with_context(|| say("factorio.notASave"))?.0;
        let inside: Option<Vec<&str>> = names.iter().map(|own| own.strip_prefix(top)?.strip_prefix('/')).collect();
        let is_map = |own: &&str| *own == "level-init.dat" || own.strip_prefix("level.dat").is_some_and(|own| own.bytes().all(|own| own.is_ascii_digit()));
        ensure!(inside.with_context(|| say("factorio.notASave"))?.iter().any(is_map), say("factorio.noMap"));
        Ok(())
    }

    /// It's made now, as the game's own generator does it.
    fn make(&self, its: &Its, name: &str, how: &Map<String, Value>) -> Option<Pending<()>> {
        let (folder, name, how, lang) = (its.folder.to_path_buf(), name.to_string(), how.clone(), its.lang.to_string());
        Some(Box::pin(async move {
            if release::installed(&folder)?.is_none() {
                bail!(Lacks::Software);
            }
            launch::prepare(&folder)?;
            let mut command = Command::new(RELEASES.program(&folder));
            command.args(making(&folder, &name, &how, &lang)?).current_dir(folder.join(DATA)).stdin(Stdio::null()).kill_on_drop(true);
            let went = timeout(MAKING, command.output()).await.context("it takes too long")??;
            let printed = String::from_utf8_lossy(&went.stdout) + String::from_utf8_lossy(&went.stderr);
            let made = went.status.success() && folder.join(DATA).join(save_of(&name)).is_file();
            ensure!(made, WORDS.get(&lang, "factorio.notMade", &[("name", &name), ("error", &reason(&printed))]));
            Ok(())
        }))
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use zip::{ZipWriter, write::SimpleFileOptions};

    use super::*;

    #[test]
    fn a_start_plays_the_one_that_was_chosen_or_the_only_one_and_nothing_else() {
        let own = tempfile::tempdir().unwrap();
        let folder = own.path();
        assert_eq!(active(folder, "").unwrap(), "World");
        let saves = folder.join(DATA).join(SAVES);
        fs::create_dir_all(&saves).unwrap();
        for (name, played) in [("Old.zip", "Old"), ("_autosave1.zip", "Old"), ("New.zip", "")] {
            fs::write(saves.join(name), "").unwrap();
            assert_eq!(active(folder, "Gone").unwrap(), played);
        }
        assert_eq!(active(folder, "New").unwrap(), "New");
    }

    #[test]
    fn a_new_map_has_the_expansion_or_not_and_the_mods_that_someone_added() {
        let own = tempfile::tempdir().unwrap();
        assert_eq!(has_space_age(own.path()).unwrap(), None);
        turn(own.path(), true).unwrap();
        let path = own.path().join(DATA).join("mods/mod-list.json");
        let mut list: Value = store::load(&path).unwrap().unwrap();
        list["mods"].as_array_mut().unwrap().push(json!({"name": "trains", "enabled": true}));
        store::save(&path, &list).unwrap();
        turn(own.path(), false).unwrap();
        assert_eq!(has_space_age(own.path()).unwrap(), Some(false));
        let list: Value = store::load(&path).unwrap().unwrap();
        assert_eq!(list["mods"].as_array().unwrap().last(), Some(&json!({"name": "trains", "enabled": true})));
        let settings = Map::from_iter([("seed".into(), json!("4294967296"))]);
        assert!(making(own.path(), "A", &settings, "en").is_err());
    }

    #[test]
    fn only_a_save_is_taken_for_one() {
        let own = tempfile::tempdir().unwrap();
        let path = own.path().join("a.zip");
        let is_one = |files: &[&str]| {
            let mut zip = ZipWriter::new(File::create(&path).unwrap());
            for file in files {
                zip.start_file(*file, SimpleFileOptions::default()).unwrap();
                zip.write_all(b"a").unwrap();
            }
            zip.finish().unwrap();
            Factorio.check(&path, "en").is_ok()
        };
        assert!(is_one(&["Ours/control.lua", "Ours/level.dat0"]) && is_one(&["Ours/level-init.dat"]));
        assert!(!is_one(&["Ours/control.lua"]) && !is_one(&["level.dat0"]) && !is_one(&["Ours/level.dat0", "Theirs/a"]) && !is_one(&[]));
    }
}
