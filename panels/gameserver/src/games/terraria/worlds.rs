//! A server's worlds, which are a file each. tModLoader has the mods' part of one in a file beside it.
use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::Path,
    time::UNIX_EPOCH,
};

use anyhow::{Context, Result, bail, ensure};
use paper::lang::{date, size};
use serde_json::{Map, Value, json};

use crate::{
    WORDS,
    games::{Opens, Worlds},
    list::Saved,
    words::World,
};

pub const OPTION: &str = "world";
/// The one that a server makes by itself.
pub const FIRST: &str = "World";
pub const FOLDER: &str = "worlds";
const ENDING: &str = ".wld";
/// "relogic", and that the file is a world.
const MAGIC: u64 = 0x0263_6967_6f6c_6572;
/// The first with a seed and a difficulty in it, of Terraria 1.4.
const OLDEST: i32 = 225;
/// So much of a file has all that's read of it.
const START: u64 = 64 * 1024;

pub struct Terraria;

/// In the server's folder.
pub fn file_of(name: &str) -> String {
    format!("{FOLDER}/{name}{ENDING}")
}

pub fn active(saved: &Saved) -> String {
    let own = saved.text(OPTION);
    if own.is_empty() { FIRST.into() } else { own.into() }
}

pub fn is_name(name: &str) -> bool {
    (1..=80).contains(&name.chars().count()) && name.chars().all(|own| own.is_alphanumeric() || " _-".contains(own))
}

/// Reads what .NET writes. Fails with the key of what's wrong.
struct Reader<'a>(&'a [u8], usize);

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8], &'static str> {
        let own = self.1.checked_add(count).and_then(|end| self.0.get(self.1..end)).ok_or("endsEarly")?;
        self.1 += count;
        Ok(own)
    }

    fn number<const SIZE: usize>(&mut self) -> Result<[u8; SIZE], &'static str> {
        Ok(self.take(SIZE)?.try_into().expect("it took so many"))
    }

    fn whole(&mut self) -> Result<i32, &'static str> {
        self.number().map(i32::from_le_bytes)
    }

    fn text(&mut self) -> Result<String, &'static str> {
        let mut length = 0;
        for shift in 0.. {
            let [byte] = self.number()?;
            length |= usize::from(byte & 0x7f) << (shift * 7);
            if byte < 0x80 {
                break;
            } else if shift == 4 {
                return Err("malformedText");
            }
        }
        String::from_utf8(self.take(length)?.into()).map_err(|_| "malformedText")
    }
}

/// What it's called, its seed, how wide and high it is, and how difficult.
fn header(start: &[u8]) -> Result<(String, String, [i32; 3]), &'static str> {
    let mut read = Reader(start, 0);
    let (version, magic) = (read.whole()?, u64::from_le_bytes(read.number()?));
    if magic != MAGIC {
        return Err("notWorld");
    } else if version < OLDEST {
        return Err("oldRelease");
    }
    // How often it was saved, and whether someone likes it
    read.take(4 + 8)?;
    if i16::from_le_bytes(read.number()?) < 1 {
        return Err("noSections");
    }
    read.1 = usize::try_from(read.whole()?).map_err(|_| "damagedHeader")?;
    let (name, seed) = (read.text()?, read.text()?);
    // What made it, its IDs, and where it ends
    read.take(8 + 16 + 4 + 16)?;
    let (high, wide, mode) = (read.whole()?, read.whole()?, read.whole()?);
    if wide <= 0 || high <= 0 || !(0..=3).contains(&mode) { Err("damagedHeader") } else { Ok((name, seed, [wide, high, mode])) }
}

/// The world that a file with this start is.
fn open(start: &[u8], lang: &str) -> Result<World> {
    let (title, seed, [wide, high, mode]) = header(start).map_err(|why| {
        let version = start.first_chunk().map_or(0, |own| i32::from_le_bytes(*own));
        anyhow::anyhow!(WORDS.get(lang, &format!("worlds.terraria.wrong.{why}"), &[("version", &version)]))
    })?;
    let own = json!({"seed": seed, "wide": wide, "high": high, "mode": mode});
    Ok(World { title, made: true, own: own.as_object().cloned().unwrap_or_default(), ..Default::default() })
}

fn start_of(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut start = Vec::new();
    File::open(path)?.take(START).read_to_end(&mut start)?;
    Ok(start)
}

fn whole(own: &Map<String, Value>, what: &str) -> i64 {
    own.get(what).and_then(Value::as_i64).unwrap_or_default()
}

fn how_large(world: &World, lang: &str) -> String {
    match whole(&world.own, "wide") {
        4200 => WORDS.get(lang, "options.terraria.autocreate.1", &[]),
        6400 => WORDS.get(lang, "options.terraria.autocreate.2", &[]),
        8400 => WORDS.get(lang, "options.terraria.autocreate.3", &[]),
        wide => WORDS.get(lang, "worlds.terraria.wide", &[("width", &wide)]),
    }
}

fn how_difficult(world: &World, lang: &str) -> String {
    WORDS.get(lang, &format!("options.terraria.difficulty.{}", whole(&world.own, "mode")), &[])
}

impl Worlds for Terraria {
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
        let entries = match fs::read_dir(folder.join(FOLDER)) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            entries => entries?,
        };
        let mut names = Vec::new();
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name().into_string().ok().and_then(|own| own.strip_suffix(ENDING).map(String::from));
            names.extend(name.filter(|_| entry.path().is_file()));
        }
        Ok(names)
    }

    fn about(&self, folder: &Path, name: &str) -> Result<Option<World>> {
        let path = folder.join(file_of(name));
        let about = match path.metadata() {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            about => about?,
        };
        // Whatever it is, there's a file
        let read = start_of(&path).map_err(anyhow::Error::from).and_then(|start| open(&start, ""));
        let mut world = read.unwrap_or_else(|error| World { made: true, trouble: Some(format!("{error:#}")), ..Default::default() });
        world.played = Some(about.modified()?.duration_since(UNIX_EPOCH)?.as_millis() as u64);
        world.own.insert("bytes".into(), about.len().into());
        Ok(Some(world))
    }

    fn summary(&self, world: &World, lang: &str) -> String {
        format!("{} · {}", how_large(world, lang), how_difficult(world, lang))
    }

    fn rows(&self, world: &World, lang: &str) -> Vec<(String, String, bool)> {
        let say = |words: &str| WORDS.get(lang, &format!("worlds.terraria.{words}"), &[]);
        if !world.made {
            return vec![(say("world"), say("nextStart"), false)];
        }
        let mut rows = Vec::new();
        if world.trouble.is_none() {
            let [wide, high] = ["wide", "high"].map(|own| whole(&world.own, own));
            let tiles = WORDS.get(lang, "worlds.terraria.tiles", &[("size", &how_large(world, lang)), ("width", &wide), ("height", &high)]);
            rows.extend([(say("size"), tiles, false), (say("difficulty"), how_difficult(world, lang), false)]);
            // What's special about it comes before the number, as in `pumpkinseason|345702611`
            let seed = world.own.get("seed").and_then(Value::as_str).unwrap_or_default();
            let mut parts: Vec<&str> = seed.split('|').collect();
            rows.push((say("seed"), parts.pop().unwrap_or_default().into(), true));
            parts.retain(|own| !own.is_empty());
            if !parts.is_empty() {
                rows.push((say("specialSeeds"), parts.join(", "), false));
            }
        }
        let bytes = u64::try_from(whole(&world.own, "bytes")).unwrap_or_default();
        let file = WORDS.get(lang, "worlds.terraria.fileAndSize", &[("file", &format!("{}{ENDING}", world.name)), ("size", &size(lang, bytes))]);
        rows.extend([(say("file"), file, false), (say("lastSaved"), date(world.played.unwrap_or_default()), false)]);
        rows
    }

    fn shows_unmade(&self) -> bool {
        true
    }

    fn opens(&self) -> Option<Opens> {
        Some(open)
    }

    fn delete_note(&self, world: &World, lang: &str) -> String {
        WORDS.get(lang, if world.active { "worlds.terraria.deleteNoteActive" } else { "worlds.terraria.deleteNote" }, &[("name", &world.name)])
    }

    fn rule(&self) -> &'static str {
        "worlds.terraria.nameHint"
    }

    fn notes(&self) -> [Option<&'static str>; 2] {
        [None, Some("worlds.terraria.generatedNext")]
    }

    /// With the mods' part, and the copies that the game makes of both before it saves.
    fn places(&self, name: &str) -> Vec<String> {
        [ENDING, ".twld", ".wld.bak", ".wld.bak2", ".twld.bak", ".twld.bak2"].map(|end| format!("{FOLDER}/{name}{end}")).into()
    }

    fn is_name(&self, name: &str) -> bool {
        is_name(name) && !name.starts_with(' ') && !name.ends_with(' ') && !crate::games::is_device(name)
    }

    fn check(&self, file: &Path, lang: &str) -> Result<()> {
        open(&start_of(file)?, lang).map(|_| ())
    }
}

/// Has the folder for them, and fails when the one that's next can't be named as the game wants.
pub fn prepare(folder: &Path, name: &str, lang: &str) -> Result<()> {
    ensure!(is_name(name), WORDS.get(lang, "worlds.terraria.badName", &[]));
    let path = folder.join(FOLDER);
    match fs::create_dir_all(&path) {
        Err(error) => bail!(error),
        Ok(()) => path.is_dir().then_some(()).context("it's no folder"),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// The start of a world.
    pub fn world(name: &str, seed: &str, [wide, high, mode]: [i32; 3]) -> Vec<u8> {
        let text = |own: &str| [&[u8::try_from(own.len()).unwrap()], own.as_bytes()].concat();
        let mut out = [&319_i32.to_le_bytes()[..], &MAGIC.to_le_bytes(), &[0; 12], &1_i16.to_le_bytes(), &40_i32.to_le_bytes()].concat();
        out.resize(40, 0);
        out.extend([text(name), text(seed), vec![0; 44]].concat());
        [high, wide, mode].iter().for_each(|own| out.extend(own.to_le_bytes()));
        out
    }

    #[test]
    fn a_file_says_what_world_it_is_or_why_it_is_none() {
        let own = world("Journey's End", "pumpkinseason|345702611", [4200, 1200, 3]);
        let found = World { name: "a".into(), ..open(&own, "en").unwrap() };
        assert_eq!((found.title(), &*Terraria.summary(&found, "en")), ("Journey's End", "Small · Journey"));
        let rows = Terraria.rows(&found, "en");
        assert_eq!(rows[0].1, "Small (4200 × 1200 tiles)");
        assert_eq!((&rows[2], &*rows[3].1), (&("Seed".into(), "345702611".into(), true), "pumpkinseason"));

        let wrong = |start: &[u8]| header(start).unwrap_err();
        assert_eq!(wrong(b"PK\x03\x04 and more of a zip file"), "notWorld");
        assert_eq!((wrong(&own[..60]), wrong(&[])), ("endsEarly", "endsEarly"));
        let old = [&194_i32.to_le_bytes()[..], &own[4..]].concat();
        assert_eq!(wrong(&old), "oldRelease");
        assert_eq!(wrong(&world("a", "1", [4200, 1200, 9])), "damagedHeader");
        // Its header is said to be past its end
        let far = [&own[..26], &i32::MAX.to_le_bytes(), &own[30..]].concat();
        assert_eq!(wrong(&far), "endsEarly");
    }

    #[test]
    fn a_name_can_have_the_letters_of_any_language() {
        assert!(["World", "Île du nord 2", "世界_-"].iter().all(|own| Terraria.is_name(own)));
        assert!(!["", " a", "a/b", "a.b", "con", &"a".repeat(81)].iter().any(|own| Terraria.is_name(own)));
    }
}
