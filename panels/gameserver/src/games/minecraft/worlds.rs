//! The worlds in a server's folder. Each is a folder with a `level.dat` in it. Before 26.1, Paper kept the
//! Nether and the End of one in two more beside it, named after it.
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};

use super::{
    launch::numbers,
    nbt::{self, Tag},
};
use crate::{
    WORDS,
    games::{Worlds, is_device},
    words::World,
};

const LEVEL: &str = "level.dat";
const PARTS: [&str; 3] = ["overworld", "nether", "end"];
const BESIDE: [&str; 2] = ["_nether", "_the_end"];
/// Where they are when they're in the world's own folder: before 26.1, and since.
const INSIDE: [[&str; 2]; 2] = [["DIM-1", "dimensions/minecraft/the_nether"], ["DIM1", "dimensions/minecraft/the_end"]];

/// Since this version Paper has all of a world in one folder too.
pub const TOGETHER: [u32; 3] = [26, 1, 0];
/// Paper writes both within a moment of each other, so whichever is this much older, in milliseconds, wasn't in use.
const SAME_RUN: i64 = 60 * 1000;

/// What it was last played in, among what only this game knows how to say.
const VERSION: &str = "version";

pub struct Minecraft;

fn called(part: &str, lang: &str) -> String {
    WORDS.get(lang, &format!("worlds.minecraft.{part}"), &[])
}

fn is_beside(name: &str) -> bool {
    BESIDE.iter().any(|end| name.to_ascii_lowercase().ends_with(end))
}

/// When a world was last played, in milliseconds since 1970.
fn played(world: &Path) -> Result<Option<i64>> {
    let level = nbt::load(&world.join(LEVEL))?;
    Ok(if let Some(Tag::Whole(at)) = level.as_ref().and_then(|own| own.get("Data")?.get("LastPlayed")) { Some(*at) } else { None })
}

/// Something that can't be looked at isn't taken for missing.
fn is_dir(path: &Path) -> io::Result<bool> {
    match path.metadata() {
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => Ok(false),
        own => Ok(own?.is_dir()),
    }
}

/// Has the Nether and the End of a world where the software that's about to run it looks for them, which is `beside`
/// it only for Paper. Paper brings over those of a world that it never had by itself, but nobody else does.
pub fn settle(folder: &Path, name: &str, beside: bool, lang: &str) -> Result<()> {
    let world = folder.join(name);
    for (end, [part, since]) in BESIDE.iter().zip(INSIDE) {
        let other = folder.join(format!("{name}{end}"));
        let (from, to) = if beside { (&world, &other) } else { (&other, &world) };
        let is_there = |own: &Path| is_dir(&own.join(part).join("region"));
        if !is_there(from)? || beside && !other.join(LEVEL).is_file() || is_dir(&world.join(since))? {
            continue;
        }
        // Both have one when each was run by itself. The one that was played last is the world's, and when nothing
        // says which one that is, they stay as they are
        if is_there(to)? {
            let is_others = played(&other)?.zip(played(&world)?).map(|(other, world)| other + SAME_RUN >= world);
            if is_others != Some(!beside) {
                continue;
            }
        }
        let (from, place) = (from.join(part), to.join(part));
        // What a link leads to can be another thing where it's moved to, or what it's to be swapped with
        let inside = fs::read_dir(&from)?.map(|own| Ok(own?.path())).collect::<io::Result<Vec<_>>>()?;
        if let Some(link) = [&other, &from, &place].into_iter().chain(&inside).find(|own| own.is_symlink()) {
            bail!(WORDS.get(lang, "launch.linkedDimension", &[("folder", &link.strip_prefix(folder).unwrap_or(link).display())]));
        }
        fs::create_dir_all(to)?;
        let mut aside = None;
        if place.exists() {
            let free = (1..).map(|own| to.join(format!("{part}.old{own}"))).find(|own| !own.exists()).context("no name is free")?;
            fs::rename(&place, &free).with_context(|| place.display().to_string())?;
            aside = Some(free);
        }
        if let Err(error) = fs::rename(&from, &place) {
            if let Some(free) = aside {
                fs::rename(&free, &place).with_context(|| free.display().to_string())?;
            }
            return Err(error).with_context(|| from.display().to_string());
        }
    }
    Ok(())
}

impl Worlds for Minecraft {
    fn option(&self) -> &'static str {
        "level-name"
    }

    fn names(&self, folder: &Path) -> Result<Vec<String>> {
        let mut names = Vec::new();
        for entry in fs::read_dir(folder).with_context(|| folder.display().to_string())? {
            let entry = entry?;
            // One with another kind of name couldn't be chosen
            let Ok(name) = entry.file_name().into_string() else { continue };
            if !name.starts_with('.') && entry.path().join(LEVEL).is_file() {
                names.push(name);
            }
        }
        let of = |name: &String| BESIDE.iter().find_map(|end| name.strip_suffix(end)).map(String::from);
        let all = names.clone();
        names.retain(|name| of(name).is_none_or(|own| !all.contains(&own)));
        Ok(names)
    }

    fn about(&self, folder: &Path, name: &str) -> Result<Option<World>> {
        let world = folder.join(name);
        let Some(level) = nbt::load(&world.join(LEVEL))? else { return Ok(None) };
        let own = level.get("Data").context("it isn't a world of this game")?;
        let has = |own: usize| {
            let inside = INSIDE[own].iter().any(|place| world.join(place).join("region").is_dir());
            inside || folder.join(format!("{name}{}", BESIDE[own])).join(LEVEL).is_file()
        };
        let version = if let Some(Tag::Text(name)) = own.get("Version").and_then(|own| own.get("Name")) { Some(name.clone()) } else { None };
        Ok(Some(World {
            name: name.into(),
            made: true,
            own: version.map(|name| (VERSION.into(), name.into())).into_iter().collect(),
            parts: PARTS.iter().zip([None, Some(0), Some(1)]).filter(|(_, own)| own.is_none_or(has)).map(|(part, _)| part.to_string()).collect(),
            played: if let Some(Tag::Whole(at)) = own.get("LastPlayed") { u64::try_from(*at).ok().filter(|at| *at > 0) } else { None },
            ..Default::default()
        }))
    }

    /// What there is of it by now, such as "Overworld · Nether".
    fn summary(&self, world: &World, lang: &str) -> String {
        world.parts.iter().map(|part| called(part, lang)).collect::<Vec<_>>().join(" · ")
    }

    fn rows(&self, world: &World, lang: &str) -> Vec<(String, String, bool)> {
        let is = |part: &str| if world.parts.iter().any(|own| own == part) { "worlds.made" } else { "worlds.unmade" };
        PARTS.iter().map(|part| (called(part, lang), WORDS.get(lang, is(part), &[]), false)).collect()
    }

    fn doubt(&self, world: &World, version: &str, lang: &str) -> Option<[String; 2]> {
        let own = world.own.get(VERSION)?.as_str()?;
        let words = || [WORDS.get(lang, "worlds.newerTitle", &[]), WORDS.get(lang, "worlds.newer", &[("world", &own), ("server", &version)])];
        (numbers(own)? > numbers(version)?).then(words)
    }

    fn delete_note(&self, world: &World, lang: &str) -> String {
        let leaves = match PARTS.map(|part| world.parts.iter().any(|own| own == part)) {
            [_, true, true] => "all",
            [_, true, _] => "overworldNether",
            [_, _, true] => "overworldEnd",
            _ => "overworld",
        };
        let words = WORDS.get(lang, &format!("worlds.minecraft.deleteNote.{leaves}"), &[("name", &world.name)]);
        if world.active { format!("{words} {}", WORDS.get(lang, "worlds.deleteActive", &[])) } else { words }
    }

    fn places(&self, name: &str) -> Vec<String> {
        ["", BESIDE[0], BESIDE[1]].map(|end| format!("{name}{end}")).into()
    }

    /// Java can't open a folder with other letters on every computer.
    fn is_name(&self, name: &str) -> bool {
        let fits = |byte: u8| byte.is_ascii_alphanumeric() || b" _-.()'".contains(&byte);
        (1..=64).contains(&name.len())
            && name.bytes().all(fits)
            && name.starts_with(|first: char| first.is_ascii_alphanumeric())
            && !name.ends_with(['.', ' '])
            && !is_beside(name)
            && !is_device(name)
    }

    fn sort(&self, files: &[String], name: &str) -> Result<Vec<Option<PathBuf>>, &'static str> {
        let folders = files.iter().filter_map(|file| file.strip_suffix(LEVEL)).filter(|own| own.is_empty() || own.ends_with('/'));
        let mut worlds: Vec<&str> = folders.filter(|own| !is_beside(own.trim_end_matches('/'))).collect();
        // One can have others in it, such as in a datapack
        worlds.sort_by_key(|own| own.matches('/').count());
        let own = *worlds.first().ok_or("worlds.notOne")?;
        if worlds.get(1).is_some_and(|next| next.matches('/').count() == own.matches('/').count()) {
            return Err("worlds.several");
        }
        let mut from = vec![(own.to_string(), name.to_string())];
        if let Some(own) = own.strip_suffix('/') {
            from.extend(BESIDE.map(|end| (format!("{own}{end}/"), format!("{name}{end}"))));
        }
        let to = |file: &String| {
            let (rest, into) = from.iter().find_map(|(from, into)| Some((file.strip_prefix(from.as_str())?, into)))?;
            let last = rest.rsplit('/').next().unwrap_or_default();
            // The last is what a Mac adds to a zip
            let nothing = last.is_empty() || ["session.lock", ".DS_Store"].contains(&last) || rest.starts_with("__MACOSX/");
            (!nothing).then(|| Path::new(into).join(rest))
        };
        Ok(files.iter().map(to).collect())
    }

    fn is_left_out(&self, file: &str) -> bool {
        file == "session.lock"
    }
}

/// A small one, as before 26.1.
#[cfg(test)]
pub fn make(folder: &Path, name: &str) -> std::io::Result<()> {
    make_at(folder, name, 1000)
}

/// The same, last played at this time.
#[cfg(test)]
fn make_at(folder: &Path, name: &str, played: i64) -> std::io::Result<()> {
    fs::create_dir_all(folder.join(name))?;
    // Data { LastPlayed, Version { Name: "1.21.4" } }
    let text = |own: &str| [&(own.len() as u16).to_be_bytes()[..], own.as_bytes()].concat();
    let long = |own: &str, value: i64| [vec![4], text(own), value.to_be_bytes().to_vec()].concat();
    let group = |own: &str, inside: Vec<u8>| [vec![10], text(own), inside, vec![0]].concat();
    let version = group("Version", [vec![8], text("Name"), text("1.21.4")].concat());
    fs::write(folder.join(name).join(LEVEL), group("", group("Data", [long("LastPlayed", played), version].concat())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_world_is_one_with_its_dimensions_beside_it() {
        let folder = tempfile::tempdir().unwrap();
        for name in ["world", "world_nether", "world_the_end", "My World", "lone_nether"] {
            make(folder.path(), name).unwrap();
        }
        fs::create_dir(folder.path().join("plugins")).unwrap();
        let mut names = Minecraft.names(folder.path()).unwrap();
        names.sort();
        assert_eq!(names, ["My World", "lone_nether", "world"]);
        let own = Minecraft.about(folder.path(), "world").unwrap().unwrap();
        let doubts = |version: &str| Minecraft.doubt(&own, version, "en").is_some();
        assert_eq!(["1.21.3", "1.21.4", "26.1", "24w10a"].map(doubts), [true, false, false, false]);
        assert_eq!((own.played, own.parts), (Some(1000), PARTS.map(String::from).into()));
        fs::create_dir_all(folder.path().join("My World/dimensions/minecraft/the_nether/region")).unwrap();
        let own = Minecraft.about(folder.path(), "My World").unwrap().unwrap();
        assert_eq!((Minecraft.summary(&own, "en"), own.parts), ("Overworld · Nether".into(), vec!["overworld".into(), "nether".into()]));
        assert_eq!(Minecraft.about(folder.path(), "plugins").unwrap(), None);
        // One of another edition
        fs::write(folder.path().join("plugins").join(LEVEL), [10, 0, 0, 0, 1]).unwrap();
        assert!(Minecraft.about(folder.path(), "plugins").is_err());
    }

    #[test]
    fn the_nether_goes_along_to_other_software_and_back() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        let nether = |world: &str, words: &str| {
            fs::create_dir_all(root.join(world).join("DIM-1/region")).unwrap();
            fs::write(root.join(world).join("DIM-1/region/r.0.0.mca"), words).unwrap();
        };
        let read = |path: &str| fs::read_to_string(root.join(path).join("region/r.0.0.mca")).unwrap_or_default();
        ["world", "world_nether"].iter().for_each(|name| make(root, name).unwrap());
        nether("world_nether", "Paper's");
        // It's where Paper has it already
        settle(root, "world", true, "en").unwrap();
        assert_eq!(read("world_nether/DIM-1"), "Paper's");
        settle(root, "world", false, "en").unwrap();
        assert_eq!((read("world/DIM-1").as_str(), read("world_nether/DIM-1").as_str()), ("Paper's", ""));
        settle(root, "world", true, "en").unwrap();
        assert_eq!((read("world/DIM-1").as_str(), read("world_nether/DIM-1").as_str()), ("", "Paper's"));

        // Another began one of its own before this was looked after. Neither is lost
        nether("world", "Another's");
        settle(root, "world", false, "en").unwrap();
        assert_eq!((read("world/DIM-1").as_str(), read("world/DIM-1.old1").as_str()), ("Paper's", "Another's"));
        // And that one was played last
        nether("world_nether", "old");
        make_at(root, "world", 1000 + SAME_RUN + 1).unwrap();
        make_at(root, "world_nether", 1000).unwrap();
        settle(root, "world", false, "en").unwrap();
        assert_eq!((read("world/DIM-1").as_str(), read("world_nether/DIM-1").as_str()), ("Paper's", "old"));
        settle(root, "world", true, "en").unwrap();
        assert_eq!((read("world_nether/DIM-1").as_str(), read("world_nether/DIM-1.old1").as_str()), ("Paper's", "old"));

        // Paper moves those by itself that it never had
        make(root, "new").unwrap();
        nether("new", "new");
        settle(root, "new", true, "en").unwrap();
        assert_eq!(read("new/DIM-1"), "new");

        // Nothing says which of these is the world's
        fs::remove_file(root.join("world/level.dat")).unwrap();
        nether("world", "unsure");
        settle(root, "world", false, "en").unwrap();
        assert_eq!((read("world/DIM-1").as_str(), read("world_nether/DIM-1").as_str()), ("unsure", "Paper's"));
    }

    #[cfg(unix)]
    #[test]
    fn a_nether_that_cannot_be_moved_stays_where_it_is() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        for name in ["world", "world_nether"] {
            make(root, name).unwrap();
            fs::create_dir_all(root.join(name).join("DIM-1/region")).unwrap();
            fs::write(root.join(name).join("DIM-1/region/r.0.0.mca"), name).unwrap();
        }
        let is_as_it_was = || ["world", "world_nether"].iter().all(|name| fs::read_to_string(root.join(name).join("DIM-1/region/r.0.0.mca")).unwrap() == *name);
        let may = |path: &str, mode| fs::set_permissions(root.join(path), fs::Permissions::from_mode(mode)).unwrap();
        may("world_nether", 0o555);
        assert!(settle(root, "world", false, "en").is_err());
        may("world_nether", 0o755);
        assert!(is_as_it_was());
        // One that can't be looked at isn't missing
        may("world_nether/DIM-1", 0o000);
        assert!(settle(root, "world", false, "en").is_err());
        may("world_nether/DIM-1", 0o755);
        assert!(is_as_it_was());

        fs::rename(root.join("world_nether/DIM-1/region"), root.join("world_nether/region")).unwrap();
        symlink("../region", root.join("world_nether/DIM-1/region")).unwrap();
        assert!(settle(root, "world", false, "en").is_err());
        assert!(is_as_it_was());
        fs::rename(root.join("world_nether"), root.join("elsewhere")).unwrap();
        symlink("elsewhere", root.join("world_nether")).unwrap();
        assert!(settle(root, "world", false, "en").unwrap_err().to_string().starts_with("\"world_nether\" is a link"));
        assert!(is_as_it_was());
    }

    #[test]
    fn an_upload_is_sorted_wherever_its_world_is() {
        let sorted = |files: &[&str]| {
            let files: Vec<String> = files.iter().map(ToString::to_string).collect();
            Minecraft.sort(&files, "new")
        };
        let to = |own: &str| Some(PathBuf::from(own));
        assert_eq!(sorted(&["level.dat", "region/r.0.0.mca", "session.lock"]), Ok(vec![to("new/level.dat"), to("new/region/r.0.0.mca"), None]));
        let whole = ["saves/w/", "saves/w/level.dat", "saves/w_nether/level.dat", "saves/w_the_end/DIM1/a", "saves/w/datapacks/x/level.dat", "saves/read me"];
        let there = vec![None, to("new/level.dat"), to("new_nether/level.dat"), to("new_the_end/DIM1/a"), to("new/datapacks/x/level.dat"), None];
        assert_eq!(sorted(&whole), Ok(there));
        assert_eq!((sorted(&["a/level.dat", "b/level.dat"]), sorted(&["a/notlevel.dat"])), (Err("worlds.several"), Err("worlds.notOne")));
    }

    #[test]
    fn names_work_on_every_computer() {
        assert!(["world", "My World (2)", "José's".replace('é', "e").as_str(), "a.b"].iter().all(|name| Minecraft.is_name(name)));
        assert!(!["", " a", "a ", "../a", "a/b", "José", "con", "NUL.txt", "a_nether", ".a", "a.", "a\nb"].iter().any(|name| Minecraft.is_name(name)));
    }
}
