//! SourceMod, which has plugins do more in a game, and Metamod:Source, which has the game load that. Both are in the
//! server's own folder, where backups have them and updates of the game don't get to. The game finds them through links,
//! which are only there while SourceMod is on.
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use serde_json::Value;

use super::{Source, files, people::Game, steam};
use crate::{
    WORDS,
    games::{Its, Mods},
    words::{Facts, Live, Plugin},
};

const SETTING: &str = "sourcemod";
/// Whether that's on, among the facts.
const ON: &str = "mods";
const ADDONS: &str = "addons";
const CONFIGS: &str = "cfg/sourcemod";
const PLUGINS: &str = "addons/sourcemod/plugins";
/// Those in here stay as they are and aren't loaded.
const DISABLED: &str = "addons/sourcemod/plugins/disabled";
const ADMINS: &str = "addons/sourcemod/configs/admins_simple.ini";
/// What has the game load Metamod:Source. A server that runs with 64 bits would try the other one too, and say that it can't.
const LOADER: &str = "addons/metamod_x64.vdf";
const OTHER_LOADER: &str = "metamod.vdf";
/// What a compiled plugin starts with.
const COMPILED: [u8; 4] = *b"FFPS";
/// All that an admin can be allowed, above every other admin.
const EVERYTHING: &str = "99:z";
/// Those that SourceMod comes with, and what they're called. `mods.source.plugins` says what they do.
const BUNDLED: [(&str, &str); 24] = [
    ("admin-flatfile", "Admin File Reader"),
    ("adminhelp", "Admin Help"),
    ("adminmenu", "Admin Menu"),
    ("antiflood", "Anti-Flood"),
    ("basebans", "Basic Ban Commands"),
    ("basechat", "Basic Chat"),
    ("basecomm", "Basic Comm Control"),
    ("basecommands", "Basic Commands"),
    ("basetriggers", "Basic Info Triggers"),
    ("basevotes", "Basic Votes"),
    ("clientprefs", "Client Preferences"),
    ("funcommands", "Fun Commands"),
    ("funvotes", "Fun Votes"),
    ("nextmap", "Nextmap"),
    ("playercommands", "Player Commands"),
    ("reservedslots", "Reserved Slots"),
    ("sounds", "Sound Commands"),
    ("mapchooser", "Map Chooser"),
    ("nominations", "Map Nominations"),
    ("randomcycle", "Random Cycle"),
    ("rockthevote", "Rock the Vote"),
    ("admin-sql-prefetch", "Admin SQL Prefetch"),
    ("admin-sql-threaded", "Admin SQL Threaded"),
    ("sql-admin-manager", "SQL Admin Manager"),
];

fn say(lang: &str, words: &str, file: &str) -> String {
    WORDS.get(lang, &format!("mods.source.{words}"), &[("file", &file)])
}

fn stem(file: &str) -> &str {
    file.rsplit_once('.').map_or(file, |own| own.0)
}

fn bundled(file: &str) -> Option<&'static str> {
    BUNDLED.iter().find(|own| own.0 == stem(file)).map(|own| own.1)
}

/// Whether a plugin can be called this, which leads nowhere else and is safe in a command.
fn is_name(file: &str) -> bool {
    let is_plain = |own: u8| own.is_ascii_alphanumeric() || b"_.-".contains(&own);
    file.strip_suffix(".smx").is_some_and(|own| (1..=64).contains(&own.len()) && own.bytes().all(is_plain) && own.as_bytes()[0].is_ascii_alphanumeric())
}

/// Puts one there whole, or not at all.
fn put(from: &Path, to: &Path) -> Result<()> {
    let mut new = to.as_os_str().to_owned();
    new.push(".new");
    fs::copy(from, &new).and_then(|_| fs::rename(&new, to)).with_context(|| to.display().to_string())
}

/// What's there already stays: it's how someone set it, and their plugins.
fn copy(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    for own in fs::read_dir(from)? {
        let own = own?;
        let there = to.join(own.file_name());
        if own.file_type()?.is_dir() {
            copy(&own.path(), &there)?;
        } else if !files::is_there(&there) && own.file_name() != OTHER_LOADER {
            put(&own.path(), &there)?;
        }
    }
    Ok(())
}

fn names(folder: &Path) -> Result<Vec<String>> {
    if !folder.is_dir() {
        return Ok(Vec::new());
    }
    let all = fs::read_dir(folder)?.map(|own| Ok(own?.file_name().to_string_lossy().into_owned())).collect::<Result<Vec<_>>>()?;
    Ok(all.into_iter().filter(|own| own.to_lowercase().ends_with(".smx")).collect())
}

pub fn is_on(facts: &Facts) -> bool {
    facts.own.get(ON) == Some(&true.into())
}

impl Source {
    /// What says that among the facts, for a game that SourceMod is for.
    pub fn mods_in(&self, its: &Its) -> Option<(String, Value)> {
        self.sourcemod.then(|| (ON.into(), (its.saved.settings.get(SETTING) == Some(&true.into())).into()))
    }
}

impl Mods for Source {
    fn setting(&self) -> &'static str {
        SETTING
    }

    fn name(&self) -> &'static str {
        "SourceMod"
    }

    fn is_on(&self, facts: &Facts) -> bool {
        is_on(facts)
    }

    fn runs(&self, live: &Live) -> bool {
        Game::of(live).mods
    }

    fn packages(&self) -> &'static [&'static str] {
        &["sourcemod", "metamod-source"]
    }

    fn is_here(&self, folder: &Path) -> bool {
        folder.join(LOADER).is_file() && folder.join("addons/sourcemod/bin").is_dir()
    }

    fn install(&self, folder: &Path, packages: &[PathBuf], lang: &str) -> Result<()> {
        for own in packages {
            let own = own.join("bin");
            ensure!(own.join(ADDONS).is_dir(), WORDS.get(lang, "mods.source.noFolder", &[("folder", &ADDONS)]));
            for part in [CONFIGS, ADDONS].iter().filter(|part| own.join(part).is_dir()) {
                copy(&own.join(part), &folder.join(part))?;
            }
        }
        ensure!(self.is_here(folder), say(lang, "incomplete", ""));
        Ok(())
    }

    fn place(&self, its: &Its) -> Result<()> {
        let (game, folder) = (self.game(its.folder), its.folder);
        let links = [ADDONS, CONFIGS].map(|own| (game.join(own), folder.join(own)));
        // One that isn't installed gets them at its first start
        if !game.join("cfg").is_dir() {
            return Ok(());
        }
        if self.mods_in(its).is_none_or(|(_, on)| on == false) {
            return links.iter().filter(|(link, _)| link.is_symlink()).try_for_each(|(link, _)| Ok(files::remove_link(link)?));
        }
        ensure!(self.is_here(folder), say(its.lang, "missing", ""));
        links.iter().try_for_each(|(link, to)| steam::lead(link, to, its.lang))
    }

    fn plugins(&self, folder: &Path) -> Result<Vec<Plugin>> {
        let (on, off) = (names(&folder.join(PLUGINS))?, names(&folder.join(DISABLED))?);
        let one = |(file, on): (String, bool)| {
            let known = bundled(&file);
            Plugin { title: known.unwrap_or(stem(&file)).into(), on, own: known.is_none(), file }
        };
        let mut all: Vec<Plugin> = on.into_iter().map(|own| (own, true)).chain(off.into_iter().map(|own| (own, false))).map(one).collect();
        all.sort_by_cached_key(|own| (!own.own, own.title.to_lowercase()));
        Ok(all)
    }

    fn turn(&self, folder: &Path, file: &str, on: bool, lang: &str) -> Result<bool> {
        ensure!(is_name(file), say(lang, "choosePlugin", ""));
        let [was, will] = if on { [DISABLED, PLUGINS] } else { [PLUGINS, DISABLED] }.map(|own| folder.join(own));
        if will.join(file).is_file() {
            return Ok(false);
        }
        ensure!(was.join(file).is_file(), say(lang, "notInstalled", file));
        fs::create_dir_all(&will)?;
        fs::rename(was.join(file), will.join(file))?;
        Ok(true)
    }

    fn remove(&self, folder: &Path, file: &str, lang: &str) -> Result<()> {
        ensure!(is_name(file), say(lang, "choosePlugin", ""));
        ensure!(bundled(file).is_none(), say(lang, "comesWith", file));
        let all: Vec<PathBuf> = [PLUGINS, DISABLED].map(|own| folder.join(own).join(file)).into_iter().filter(|own| own.is_file()).collect();
        ensure!(!all.is_empty(), say(lang, "notInstalled", file));
        all.iter().try_for_each(|own| files::remove(own))
    }

    fn accepts(&self, file: &str, lang: &str) -> Result<()> {
        ensure!(is_name(file), say(lang, "notPlugin", file));
        ensure!(bundled(file).is_none(), say(lang, "bundledName", file));
        Ok(())
    }

    fn add(&self, folder: &Path, new: &BTreeMap<String, PathBuf>, lang: &str) -> Result<()> {
        for (file, at) in new {
            let mut start = Vec::new();
            fs::File::open(at)?.take(COMPILED.len() as u64).read_to_end(&mut start)?;
            ensure!(start == COMPILED, say(lang, "notCompiled", file));
        }
        fs::create_dir_all(folder.join(PLUGINS))?;
        for (file, at) in new {
            // One that's off stays that
            let off = folder.join(DISABLED).join(file);
            put(at, &if off.is_file() { off } else { folder.join(PLUGINS).join(file) })?;
        }
        Ok(())
    }

    fn command(&self, file: &str, on: bool) -> String {
        format!("sm plugins {} {file}", if on { "load" } else { "unload" })
    }

    fn admins(&self, folder: &Path) -> Result<Vec<String>> {
        admins(folder)
    }

    fn answer(&self, file: &str, line: &str) -> Option<Result<(), String>> {
        let said = line.strip_prefix("[SM] ")?;
        if said == format!("Loaded plugin {file} successfully.") || said == format!("Plugin {file} is already loaded.") {
            return Some(Ok(()));
        }
        said.starts_with(&format!("Plugin {file} failed to load")).then(|| Err(said.into()))
    }
}

/// Whom a line of the file with the admins is about, and whether they can do everything.
fn admin_in(line: &str) -> Option<(&str, bool)> {
    let (id, rest) = line.trim_start().strip_prefix('"')?.split_once('"')?;
    let rights = rest.trim_start().strip_prefix('"')?.split_once('"')?.0;
    (!id.is_empty() && rest.starts_with(char::is_whitespace)).then(|| (id, rights.rsplit(':').next().is_some_and(|own| own.contains('z'))))
}

fn admins_file(folder: &Path) -> Result<String> {
    let path = folder.join(ADMINS);
    if !path.is_file() {
        return Ok(String::new());
    }
    Ok(fs::read_to_string(&path).with_context(|| path.display().to_string())?.replace("\r\n", "\n"))
}

pub fn admins(folder: &Path) -> Result<Vec<String>> {
    Ok(admins_file(folder)?.lines().filter_map(admin_in).filter(|own| own.1).map(|own| own.0.into()).collect())
}

/// Lets someone do everything, or takes away all that the file lets them. The rest of it stays.
pub fn set_admin(folder: &Path, id: &str, on: bool) -> Result<()> {
    let text = admins_file(folder)?;
    let path = folder.join(ADMINS);
    let is_theirs = |line: &&str| admin_in(line).is_some_and(|own| own.0 == id);
    if !on && !text.lines().any(|own| is_theirs(&own)) {
        return Ok(());
    }
    let mut lines: Vec<String> = text.trim_end_matches('\n').lines().filter(|own| !is_theirs(own)).map(String::from).collect();
    lines.extend(on.then(|| format!("\"{id}\" \"{EVERYTHING}\"")));
    fs::create_dir_all(path.parent().context("no folder")?)?;
    Ok(fs::write(&path, lines.join("\n") + "\n")?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_admin_comes_and_goes_and_the_rest_of_the_file_stays() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path();
        let file = folder.join(ADMINS);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "// Mine\r\n\"STEAM_0:1:7\" \"bce\" // Ash\n\"[U:1:15]\"\t\"@Full\"\n  \"!127.0.0.1\" \"5:abz\"\n\n\n").unwrap();
        assert_eq!(admins(folder).unwrap(), ["!127.0.0.1"]);
        for _ in 0..2 {
            set_admin(folder, "[U:1:15]", true).unwrap();
            let now = "// Mine\n\"STEAM_0:1:7\" \"bce\" // Ash\n  \"!127.0.0.1\" \"5:abz\"\n\"[U:1:15]\" \"99:z\"\n";
            assert_eq!(fs::read_to_string(&file).unwrap().replace("\n\n", "\n").replace("\n\n", "\n"), now);
        }
        assert_eq!(admins(folder).unwrap(), ["!127.0.0.1", "[U:1:15]"]);
        set_admin(folder, "[U:1:15]", false).unwrap();
        assert_eq!(admins(folder).unwrap(), ["!127.0.0.1"]);
    }

    #[test]
    fn a_name_of_a_plugin_is_nothing_else() {
        assert!(["a.smx", "rock_the-vote.1.smx"].iter().all(|own| is_name(own)));
        assert!(![".smx", "-a.smx", "../a.smx", "a b.smx", "a;quit.smx", "a.SMX", "a.sp", "a.smx\n"].iter().any(|own| is_name(own)));
    }
}
