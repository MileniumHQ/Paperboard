//! Pumpkin, a server for Minecraft that isn't in Java. It's one program with its settings in `pumpkin.toml` and its lists
//! of players in a folder. The rest is where the others have it. All of this is from what 0.3.0 reads and writes.
use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use toml_edit::{DocumentMut, Item, Table, value};

use super::{
    at, nbt,
    options::{self, SEED},
    settings,
};
use crate::{
    games::{Endpoints, options::Field},
    words::Choice,
};

pub const ID: &str = "pumpkin";
/// Not only its name, as a world can have that.
pub const PROGRAM: &str = if cfg!(windows) { "pumpkin-server.exe" } else { "pumpkin-server" };
const FILE: &str = "pumpkin.toml";
const LISTS: &str = "data";
/// Each is the same there but for when a ban began and ends.
const CARRIED: [&str; 4] = ["whitelist.json", "ops.json", BANNED, "banned-ips.json"];
const BANNED: &str = "banned-players.json";
const WORLD: &str = "level-name";
/// Two of them can't have the same ports for players of Bedrock, so that's off until someone wants it. Its worlds are in
/// the format that others know, which the Map page reads. And nothing here is a terminal to it.
const NEW: &str = "[world.chunk]\ntype = \"anvil\"\n\n[world.chunk.compression]\nalgorithm = \"ZLib\"\nlevel = 6\n\n[networking.bedrock]\nenabled = false\n\n[commands]\nuse_tty = false\n";

/// Whether that's what a server in this folder has.
pub fn is_here(folder: &Path) -> bool {
    folder.join(PROGRAM).is_file()
}

/// Where a server has one of its lists.
pub fn list(folder: &Path, file: &str) -> PathBuf {
    if is_here(folder) { folder.join(LISTS).join(file) } else { folder.join(file) }
}

#[derive(Clone, Copy)]
enum How {
    Text,
    Switch,
    Number,
    /// `Survival` instead of `survival`.
    Name,
    /// After an address.
    Port,
    /// The game has JSON here.
    Prompt,
}

/// What `server.properties` calls it, and where it is here. Those after the first are for players of Bedrock.
const ALL: [(&str, How, &[&str]); 20] = [
    (options::MESSAGE, How::Text, &["networking.java.motd", "networking.bedrock.motd"]),
    ("server-port", How::Port, &["networking.java.address"]),
    ("difficulty", How::Name, &["default_difficulty"]),
    ("gamemode", How::Name, &["default_gamemode"]),
    ("max-players", How::Number, &["networking.java.max_players", "networking.bedrock.max_players"]),
    ("force-gamemode", How::Switch, &["force_gamemode"]),
    ("white-list", How::Switch, &["white_list"]),
    ("view-distance", How::Number, &["networking.java.view_distance", "networking.bedrock.view_distance"]),
    ("simulation-distance", How::Number, &["networking.java.simulation_distance", "networking.bedrock.simulation_distance"]),
    ("online-mode", How::Switch, &["networking.java.online_mode", "networking.bedrock.online_mode"]),
    ("allow-flight", How::Switch, &["allow_flight"]),
    ("op-permission-level", How::Number, &["op_permission_level"]),
    ("accepts-transfers", How::Switch, &["accepts_transfers"]),
    (WORLD, How::Text, &["default_level_name"]),
    (SEED, How::Text, &["seed"]),
    ("hardcore", How::Switch, &["hardcore"]),
    (options::PACK, How::Text, &["resource_pack.java.url"]),
    (options::PACK_SUM, How::Text, &["resource_pack.java.sha1"]),
    (options::PACK_REQUIRED, How::Switch, &["resource_pack.java.force"]),
    (options::PACK_PROMPT, How::Prompt, &["resource_pack.java.prompt_message"]),
];

/// Whether it has something like this option.
pub fn has(id: &str) -> bool {
    ALL.iter().any(|(own, ..)| *own == id)
}

pub struct Settings {
    path: PathBuf,
    all: DocumentMut,
}

impl Settings {
    pub fn load(folder: &Path) -> Result<Self> {
        let path = folder.join(FILE);
        let text = super::read(&path)?.map_or_else(|| Ok(NEW.into()), String::from_utf8).with_context(|| path.display().to_string())?;
        Ok(Self { all: text.parse().with_context(|| path.display().to_string())?, path })
    }

    fn item(&self, path: &str) -> Option<&Item> {
        path.split('.').try_fold(self.all.as_item(), |own, part| own.get(part))
    }

    /// Of some other kind than what it is here, it's the text that's there.
    pub fn get(&self, key: &str) -> Option<String> {
        let (_, how, paths) = ALL.iter().find(|(own, ..)| *own == key)?;
        let own = self.item(paths[0])?;
        let text = match own.as_str() {
            Some(own) => own.to_string(),
            None => own.as_value()?.clone().decorated("", "").to_string(),
        };
        Some(match how {
            How::Name => text.to_lowercase(),
            How::Port => text.rsplit(':').next()?.into(),
            How::Prompt if !text.is_empty() => json!(text).to_string(),
            _ => text,
        })
    }

    pub fn set(&mut self, key: &str, text: &str) {
        let Some((_, how, paths)) = ALL.iter().find(|(own, ..)| *own == key) else { return };
        for path in *paths {
            let own = match how {
                // It makes one up when there's none
                How::Text if key == SEED && text.is_empty() => {
                    self.all.remove(path);
                    continue;
                }
                How::Text => value(text),
                How::Switch => value(text.trim().eq_ignore_ascii_case("true")),
                How::Number => match text.trim().parse::<i64>() {
                    Ok(own) => value(own),
                    Err(_) => value(text),
                },
                How::Name => {
                    let mut letters = text.chars();
                    value(letters.next().map(|first| first.to_uppercase().chain(letters).collect::<String>()).unwrap_or_default())
                }
                How::Port => {
                    let host = self.item(path).and_then(Item::as_str).and_then(|own| own.rsplit_once(':')).map_or("0.0.0.0", |own| own.0);
                    value(format!("{host}:{}", text.trim()))
                }
                How::Prompt => value(serde_json::from_str::<String>(text).unwrap_or_else(|_| text.into())),
            };
            self.put(path, own);
        }
        if key == options::PACK {
            self.put("resource_pack.java.enabled", value(!text.is_empty()));
        }
    }

    fn put(&mut self, path: &str, own: Item) {
        let mut parts: Vec<&str> = path.split('.').collect();
        let last = parts.pop().unwrap_or_default();
        let mut table = self.all.as_table_mut();
        for part in parts {
            let next = table.entry(part).or_insert_with(|| {
                let mut new = Table::new();
                new.set_implicit(true);
                new.into()
            });
            if !next.is_table() {
                *next = Table::new().into();
            }
            table = next.as_table_mut().expect("it's a table by now");
        }
        table.insert(last, own);
    }

    pub fn save(&self) -> Result<()> {
        let new = self.path.with_extension("new");
        fs::write(&new, self.all.to_string()).and_then(|()| fs::rename(&new, &self.path)).with_context(|| self.path.display().to_string())
    }
}

/// `2026-12-25 20:16:22 +0000` has a colon in the end and no space before it here. It doesn't say so when it can't read
/// one of them, and then lets in everyone who was banned.
pub fn date_bans(all: &mut [Map<String, Value>], here: bool) {
    for own in all {
        for (key, usual) in [("created", "1970-01-01 00:00:00 +0000"), ("expires", "forever")] {
            let text = own.get(key).and_then(Value::as_str).filter(|text| is_date(text) || key == "expires" && *text == "forever").unwrap_or(usual);
            let date = if text == "forever" { text.into() } else { [text[..19].trim_end(), &zone(&text[19..], here)].concat() };
            own.insert(key.into(), date.into());
        }
        for (key, usual) in [("source", "Server"), ("reason", "Banned by an operator.")] {
            own.entry(key).or_insert_with(|| usual.into());
        }
    }
}

fn zone(own: &str, here: bool) -> String {
    let own = own.trim().replace(':', "");
    if here { format!("{}:{}", &own[..3], &own[3..]) } else { format!(" {own}") }
}

fn is_date(text: &str) -> bool {
    let alike = |own: &str, like: &str| {
        own.len() == like.len() && own.bytes().zip(like.bytes()).all(|(own, like)| if like == b'0' { own.is_ascii_digit() } else { own == like })
    };
    let zone = text.get(19..).unwrap_or_default().trim().replace(':', "");
    text.get(..19).is_some_and(|own| alike(own, "0000-00-00 00:00:00")) && zone.starts_with(['+', '-']) && alike(&zone[1..], "0000")
}

/// Whether it made this world, or something else did. `None` when there's no such world yet. The others write down what
/// they're called.
fn made(folder: &Path, world: &str) -> Result<Option<bool>> {
    let Some(level) = nbt::load(&folder.join(world).join("level.dat"))? else { return Ok(None) };
    // The second is since 1.21.9, so before that nothing else has it
    Ok(level.get("Data").map(|own| own.get("ServerBrands").is_none() && matches!(own.get("spawn"), Some(nbt::Tag::Group(_)))))
}

/// Whether a server can have this world. Whatever Pumpkin saved is empty to the others, and some of its versions write over
/// worlds that aren't its own.
pub fn fits(folder: &Path, world: &str, here: bool) -> Result<bool> {
    Ok(made(folder, world)?.is_none_or(|own| own == here))
}

/// The world that a server has once it gets this software, or no longer has it. Its last one there, if there's one.
pub fn next_world(folder: &Path, here: bool) -> Result<String> {
    let [own, other] = [here, !here].map(|here| if here { settings::Settings::pumpkin(folder) } else { settings::Settings::java(folder) });
    let named = [own?, other?].into_iter().filter_map(|own| own.get(WORLD)).map(|name| name.trim().to_string()).filter(|name| !name.is_empty());
    let usual = if here { "pumpkin" } else { "world" };
    let more = (2..).map(|number| format!("{usual}-{number}"));
    for name in named.chain([usual.to_string()]).chain(more) {
        if fits(folder, &name, here)? {
            return Ok(name);
        }
    }
    unreachable!("there's always another number")
}

/// Whether getting this software is one of the two.
pub fn turns(folder: &Path, choice: &str) -> Option<bool> {
    let here = choice == ID;
    (is_here(folder) != here).then_some(here)
}

/// Puts what was set, and who may join, among what's `made` for a server that gets this software, or gets another in its
/// place.
pub fn carry(folder: &Path, made: &Path, here: bool, fields: &[Field]) -> Result<()> {
    let from = settings::Settings::load(folder)?;
    let mut to = if here { settings::Settings::pumpkin(folder)? } else { settings::Settings::java(folder)? };
    for field in fields.iter().filter(|field| has(field.id)) {
        // Whatever one of them doesn't say is as the others have it, and the port of a new one isn't chosen yet
        if from.get(field.id).is_some() {
            options::put(&mut to, field, &options::value(&from, field), true);
        } else if here && field.id == options::MESSAGE {
            to.set(field.id, options::USUAL_MESSAGE);
        } else if here && field.id != options::PORT_OPTION {
            options::put(&mut to, field, &field.kind.usual(), true);
        }
    }
    to.set(WORLD, &next_world(folder, here)?);
    match &mut to {
        settings::Settings::Java(own) => own.move_to(made),
        settings::Settings::Pumpkin(own) => own.path = made.join(FILE),
    }
    to.save()?;
    for file in CARRIED {
        let Some(own) = super::read(&list(folder, file))? else { continue };
        let mut all: Vec<Map<String, Value>> = serde_json::from_slice(&own).with_context(|| file.to_string())?;
        if file.starts_with("banned") {
            date_bans(&mut all, here);
        }
        let place = if here { made.join(LISTS) } else { made.into() };
        fs::create_dir_all(&place)?;
        fs::write(place.join(file), serde_json::to_vec_pretty(&all)?)?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    digest: Option<String>,
}

/// One of its releases.
pub struct Published {
    pub tag: String,
    pub build: String,
    /// The version of Minecraft that it's for.
    pub game: String,
    /// The checksum of the file for this computer, when there's one.
    pub sum: Option<String>,
}

/// The file for a computer like this one.
pub fn file() -> Option<&'static str> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => "pumpkin-X64-Linux",
        ("linux", "aarch64") => "pumpkin-ARM64-Linux",
        ("macos", "aarch64") => "pumpkin-ARM64-macOS",
        ("windows", "x86_64") => "pumpkin-X64-Windows.exe",
        ("windows", "aarch64") => "pumpkin-ARM64-Windows.exe",
        _ => return None,
    })
}

/// The newest first.
pub async fn releases(endpoints: &Endpoints) -> Result<Vec<Published>> {
    let all: Vec<Release> = fetch::json(&format!("{}/repos/Pumpkin-MC/Pumpkin/releases?per_page=100", at(endpoints, "github-api")?)).await?;
    let read = |own: Release| {
        // `0.3.0+26.4-26.70`: the last is the version of Bedrock
        let (build, games) = own.tag_name.split_once('+').filter(|_| !own.draft && !own.prerelease)?;
        let (game, _) = games.rsplit_once('-')?;
        let sum = own.assets.iter().find(|own| Some(&*own.name) == file()).and_then(|own| own.digest.as_deref()?.strip_prefix("sha256:"));
        Some(Published { build: build.into(), game: game.into(), sum: sum.map(String::from), tag: own.tag_name.clone() })
    };
    Ok(all.into_iter().filter_map(read).collect())
}

/// Where that release's file for this computer is.
pub fn address(endpoints: &Endpoints, tag: &str, file: &str) -> Result<String> {
    Ok(format!("{}/Pumpkin-MC/Pumpkin/releases/download/{}/{file}", at(endpoints, "github")?, tag.replace('+', "%2B")))
}

/// Whether choosing this for a server that has the other means another world.
pub fn parts(was: &Choice, choice: &Choice) -> bool {
    !was.software.is_empty() && (was.software == ID) != (choice.software == ID)
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use flate2::{Compression, write::GzEncoder};

    use super::*;

    /// What a server has of a world: its `level.dat`, with these in it, each of which is empty.
    fn world(folder: &Path, name: &str, groups: &[&str]) {
        let named = |kind: u8, own: &str| [&[kind][..], &(own.len() as u16).to_be_bytes(), own.as_bytes()].concat();
        let inside = groups.iter().flat_map(|own| [named(10, own), vec![0]].concat()).collect::<Vec<u8>>();
        let mut file = GzEncoder::new(Vec::new(), Compression::fast());
        file.write_all(&[named(10, ""), named(10, "Data"), inside, vec![0, 0]].concat()).unwrap();
        fs::create_dir_all(folder.join(name)).unwrap();
        fs::write(folder.join(name).join("level.dat"), file.finish().unwrap()).unwrap();
    }

    #[test]
    fn what_was_set_and_who_was_banned_goes_along_and_worlds_do_not() {
        let folder = tempfile::tempdir().unwrap();
        let (own, there) = (folder.path(), folder.path().join("there"));
        fs::create_dir(&there).unwrap();
        fs::write(
            own.join("server.properties"),
            "server-port=25570\nmotd=Hi\\nthere\nmax-players=7\nlevel-seed=5\nwhite-list=false\nresource-pack=https://a/b.zip\n",
        )
        .unwrap();
        world(own, "world", &["ServerBrands", "spawn"]);
        let ban =
            json!([{"uuid": "a", "name": "Ash", "created": "2026-12-25 20:16:22 +0000", "expires": "2027-01-02 03:04:05 -0830"}, {"uuid": "b", "name": "Cam"}]);
        fs::write(own.join(BANNED), ban.to_string()).unwrap();

        let fields = options::fields(ID, "26.4");
        assert!(fields.iter().all(|own| has(own.id)) && fields.iter().any(|own| own.id == "difficulty"));
        carry(own, &there, true, &fields).unwrap();
        fs::write(there.join(PROGRAM), "").unwrap();
        let mut new = settings::Settings::load(&there).unwrap();
        let is =
            |own: &settings::Settings, all: &[(&str, &str)]| all.iter().for_each(|(key, value)| assert_eq!(own.get(key).as_deref(), Some(*value), "{key}"));
        is(&new, &[("server-port", "25570"), ("motd", "Hi\nthere"), ("max-players", "7"), ("level-seed", "5"), ("white-list", "false")]);
        // What wasn't said is as the game has it, and not as Pumpkin does
        is(&new, &[("difficulty", "easy"), ("view-distance", "10"), (WORLD, "pumpkin")]);
        let text = fs::read_to_string(there.join(FILE)).unwrap();
        assert!(
            text.contains("address = \"0.0.0.0:25570\"") && text.contains("default_difficulty = \"Easy\"") && text.contains("url = \"https://a/b.zip\""),
            "{text}"
        );
        let bans: Value = serde_json::from_slice(&fs::read(there.join(LISTS).join(BANNED)).unwrap()).unwrap();
        assert_eq!((&bans[0]["created"], &bans[0]["expires"]), (&json!("2026-12-25 20:16:22+00:00"), &json!("2027-01-02 03:04:05-08:30")));
        assert_eq!((&bans[1]["created"], &bans[1]["expires"], &bans[1]["source"]), (&json!("1970-01-01 00:00:00+00:00"), &json!("forever"), &json!("Server")));

        // And back, where the world of before is still the one
        new.set("max-players", "9");
        new.save().unwrap();
        world(&there, "pumpkin", &["spawn"]);
        world(&there, "world", &["ServerBrands"]);
        fs::write(there.join("server.properties"), "level-name=world\nmax-players=7\nlog-ips=false\n").unwrap();
        assert_eq!(
            (fits(&there, "pumpkin", true).unwrap(), fits(&there, "pumpkin", false).unwrap(), fits(&there, "world", true).unwrap()),
            (true, false, false)
        );
        let back = folder.path().join("back");
        fs::create_dir(&back).unwrap();
        carry(&there, &back, false, &fields).unwrap();
        is(&settings::Settings::load(&back).unwrap(), &[("max-players", "9"), (WORLD, "world"), ("log-ips", "false"), ("server-port", "25570")]);
        let bans: Value = serde_json::from_slice(&fs::read(back.join(BANNED)).unwrap()).unwrap();
        assert_eq!(bans[0]["expires"], "2027-01-02 03:04:05 -0830");
    }
}
