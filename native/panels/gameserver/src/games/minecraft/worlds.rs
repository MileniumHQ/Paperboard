//! The worlds in a server's folder. Each is a folder with a `level.dat` in it. Before 26.1, Paper kept the
//! Nether and the End of one in two more beside it, named after it.
use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};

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

/// What it was last played in, among what only this game knows how to say.
const VERSION: &str = "version";

pub struct Minecraft;

fn called(part: &str, lang: &str) -> String {
    WORDS.get(lang, &format!("worlds.minecraft.{part}"), &[])
}

fn is_beside(name: &str) -> bool {
    BESIDE.iter().any(|end| name.to_ascii_lowercase().ends_with(end))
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
    fs::create_dir_all(folder.join(name))?;
    // Data { LastPlayed: 1000, Version { Name: "1.21.4" } }
    let text = |own: &str| [&(own.len() as u16).to_be_bytes()[..], own.as_bytes()].concat();
    let long = |own: &str, value: i64| [vec![4], text(own), value.to_be_bytes().to_vec()].concat();
    let group = |own: &str, inside: Vec<u8>| [vec![10], text(own), inside, vec![0]].concat();
    let version = group("Version", [vec![8], text("Name"), text("1.21.4")].concat());
    fs::write(folder.join(name).join(LEVEL), group("", group("Data", [long("LastPlayed", 1000), version].concat())))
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
    fn an_upload_is_sorted_wherever_its_world_is() {
        let sorted = |files: &[&str]| {
            let files: Vec<String> = files.iter().map(ToString::to_string).collect();
            Minecraft.sort(&files, "new").map(|all| all.into_iter().map(|to| to.map(|to| to.to_string_lossy().into_owned())).collect::<Vec<_>>())
        };
        let to = |own: &str| Some(own.to_string());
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
