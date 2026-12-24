//! The worlds in a server's folder. Each is a folder with a `level.dat` in it. Before 26.1, Paper kept the
//! Nether and the End of one in two more beside it, named after it.
use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};

use super::nbt::{self, Tag};
use crate::{games::Worlds, words::World};

const LEVEL: &str = "level.dat";
/// Where the seed is since 26.1, and where Paper has it. Before that it was in the `level.dat`.
const MAKING: [&str; 2] = ["data/minecraft/world_gen_settings.dat", "dimensions/minecraft/overworld/data/minecraft/world_gen_settings.dat"];
const BESIDE: [&str; 2] = ["_nether", "_the_end"];
/// What Windows keeps for itself, whatever comes after a dot.
const RESERVED: [&str; 4] = ["con", "prn", "aux", "nul"];

pub struct Minecraft;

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
        let elsewhere = MAKING.iter().find_map(|file| nbt::load(&world.join(file)).transpose()).transpose()?;
        let seed = elsewhere.as_ref().and_then(|own| own.get("data")?.get("seed"));
        let seed = seed.or_else(|| own.get("WorldGenSettings")?.get("seed")).or_else(|| own.get("RandomSeed"));
        let is_on = |tag: Option<&Tag>| matches!(tag, Some(Tag::Byte(on)) if *on != 0);
        Ok(Some(World {
            name: name.into(),
            made: true,
            played: if let Some(Tag::Whole(at)) = own.get("LastPlayed") { u64::try_from(*at).ok().filter(|at| *at > 0) } else { None },
            version: if let Some(Tag::Text(name)) = own.get("Version").and_then(|own| own.get("Name")) { name.clone() } else { String::new() },
            seed: if let Some(Tag::Whole(seed)) = seed { seed.to_string() } else { String::new() },
            hardcore: is_on(own.get("hardcore")) || is_on(own.get("difficulty_settings").and_then(|own| own.get("hardcore"))),
            ..Default::default()
        }))
    }

    fn places(&self, name: &str) -> Vec<String> {
        ["", BESIDE[0], BESIDE[1]].map(|end| format!("{name}{end}")).into()
    }

    /// Java can't open a folder with other letters on every computer.
    fn is_name(&self, name: &str) -> bool {
        let fits = |byte: u8| byte.is_ascii_alphanumeric() || b" _-.()'".contains(&byte);
        let first = name.split('.').next().unwrap_or_default().to_ascii_lowercase();
        (1..=64).contains(&name.len())
            && name.bytes().all(fits)
            && name.starts_with(|first: char| first.is_ascii_alphanumeric())
            && !name.ends_with(['.', ' '])
            && !is_beside(name)
            && !RESERVED.contains(&&*first)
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
    // Data { LastPlayed: 1000, Version { Name: "1.21.4" }, WorldGenSettings { seed: -5 } }
    let text = |own: &str| [&(own.len() as u16).to_be_bytes()[..], own.as_bytes()].concat();
    let long = |own: &str, value: i64| [vec![4], text(own), value.to_be_bytes().to_vec()].concat();
    let group = |own: &str, inside: Vec<u8>| [vec![10], text(own), inside, vec![0]].concat();
    let version = group("Version", [vec![8], text("Name"), text("1.21.4")].concat());
    let data = [long("LastPlayed", 1000), version, group("WorldGenSettings", long("seed", -5))].concat();
    fs::write(folder.join(name).join(LEVEL), group("", group("Data", data)))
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
        assert_eq!((own.played, &*own.version, &*own.seed, own.hardcore), (Some(1000), "1.21.4", "-5", false));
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
