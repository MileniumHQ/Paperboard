//! What can be set about a Minecraft server: what's in `server.properties`, and how much memory it gets.
use std::path::Path;

use anyhow::Result;
use serde_json::{Map, Value, json};

use super::{PORT, launch, pumpkin, settings::Settings};
use crate::{
    games::options::{Field, Kind, Page, text},
    list::Saved,
    words::Moved,
};

/// The one that isn't in `server.properties`.
const MEMORY: &str = "ramGB";
pub const PORT_OPTION: &str = "server-port";
const WHITELIST: &str = "white-list";
pub const SEED: &str = "level-seed";
pub(super) const SECURE: &str = "enforce-secure-profile";
pub const MESSAGE: &str = "motd";
/// What it is until someone writes another.
pub const USUAL_MESSAGE: &str = "A Minecraft Server";
/// Where players get their resource pack.
pub const PACK: &str = "resource-pack";
pub const PACK_SUM: &str = "resource-pack-sha1";
pub const PACK_ID: &str = "resource-pack-id";
pub const PACK_REQUIRED: &str = "require-resource-pack";
pub const PACK_PROMPT: &str = "resource-pack-prompt";
/// The first where a new server lets in only those on its whitelist.
pub const SHUT_SINCE: [u32; 3] = [26, 3, 0];
/// The first where players get a resource pack from a link.
pub const LINKS: [u32; 3] = [1, 7, 0];
/// Before this, choices were written as their place among them. Every version still reads that.
const NAMED_SINCE: [u32; 3] = [1, 14, 0];

const DIFFICULTIES: &[&str] = &["peaceful", "easy", "normal", "hard"];
const MODES: &[&str] = &["survival", "creative", "adventure", "spectator"];
/// The first version with each.
const MODES_SINCE: [[u32; 3]; 4] = [ALWAYS, ALWAYS, [1, 3, 0], [1, 8, 0]];

/// The first that has commands for both of these.
const COMMANDS: [u32; 3] = [1, 4, 2];

const ALWAYS: [u32; 3] = [0; 3];
const STILL: [u32; 3] = [u32::MAX; 3];
/// These became game rules.
const RULES: [u32; 3] = [1, 21, 9];

pub(super) const fn switch(usual: bool) -> Kind {
    Kind::Switch { usual }
}

pub(super) const fn number(least: i64, most: i64, usual: i64) -> Kind {
    Kind::Number { least, most, usual }
}

/// Of a text that the game has no limit for.
const LONGEST: usize = 4000;
const TEXT: Kind = Kind::Text { usual: "", optional: true, longest: LONGEST };
const CHUNKS: Kind = Kind::Slider { least: 2., most: 32., step: 1., marks: &[], usual: 10. };

/// Each with the first version that has it, and the first that doesn't anymore.
const PLAIN: [(&str, Kind, [u32; 3], [u32; 3]); 9] = [
    (MESSAGE, Kind::Message, ALWAYS, STILL),
    (PORT_OPTION, number(1, 65535, PORT as i64), ALWAYS, STILL),
    ("difficulty", Kind::Pick { of: DIFFICULTIES, usual: "easy" }, ALWAYS, STILL),
    ("gamemode", Kind::Pick { of: MODES, usual: "survival" }, ALWAYS, STILL),
    ("max-players", number(1, i32::MAX as i64, 20), ALWAYS, STILL),
    ("allow-nether", switch(true), ALWAYS, RULES),
    ("pvp", switch(true), ALWAYS, RULES),
    ("force-gamemode", switch(false), [1, 5, 0], STILL),
    (WHITELIST, switch(false), ALWAYS, STILL),
];

const ADVANCED: [(&str, Kind, [u32; 3], [u32; 3]); 17] = [
    (MEMORY, Kind::Slider { least: 0.5, most: 16., step: 0.1, marks: &[0.5, 4., 8., 12., 16.], usual: launch::MEMORY }, ALWAYS, STILL),
    ("view-distance", CHUNKS, ALWAYS, STILL),
    ("simulation-distance", CHUNKS, [1, 18, 0], STILL),
    ("online-mode", switch(true), ALWAYS, STILL),
    ("enable-command-block", switch(false), [1, 4, 2], RULES),
    ("function-permission-level", number(1, 4, 2), [1, 14, 4], STILL),
    (SECURE, switch(true), [1, 19, 0], STILL),
    ("allow-flight", switch(false), ALWAYS, STILL),
    ("op-permission-level", number(0, 4, 4), [1, 7, 0], STILL),
    ("sync-chunk-writes", switch(true), [1, 16, 0], STILL),
    ("entity-broadcast-range-percentage", number(10, 500, 100), [1, 16, 0], STILL),
    ("network-compression-threshold", number(-1, 1024, 256), [1, 8, 0], STILL),
    ("rate-limit", number(0, i32::MAX as i64, 0), [1, 16, 2], STILL),
    ("enable-status", switch(true), [1, 16, 0], STILL),
    ("hide-online-players", switch(false), [1, 18, 0], STILL),
    ("accepts-transfers", switch(false), [1, 20, 5], STILL),
    ("log-ips", switch(true), [1, 20, 2], STILL),
];

const PRESETS: &[&str] = &["normal", "flat", "large_biomes", "amplified"];
const TYPES: &[&str] = &["default", "flat", "largeBiomes", "amplified"];
const TYPES_SINCE: [[u32; 3]; 4] = [ALWAYS, ALWAYS, [1, 3, 0], [1, 7, 0]];
/// How the terrain is made has other names since then.
const PRESETS_SINCE: [u32; 3] = [1, 19, 0];

const NEW_WORLD: [(&str, Kind, [u32; 3], [u32; 3]); 7] = [
    ("level-name", Kind::Text { usual: "world", optional: false, longest: LONGEST }, ALWAYS, STILL),
    (SEED, TEXT, ALWAYS, STILL),
    ("level-type", Kind::Pick { of: PRESETS, usual: "normal" }, PRESETS_SINCE, STILL),
    ("level-type", Kind::Pick { of: TYPES, usual: "default" }, ALWAYS, PRESETS_SINCE),
    ("generate-structures", switch(true), ALWAYS, STILL),
    ("hardcore", switch(false), [1, 3, 0], STILL),
    ("max-world-size", Kind::Number { least: 1, most: 29_999_984, usual: 29_999_984 }, [1, 8, 0], STILL),
];

const LINKED: [(&str, Kind, [u32; 3], [u32; 3]); 5] = [
    (PACK, TEXT, LINKS, STILL),
    (PACK_SUM, TEXT, [1, 9, 0], STILL),
    (PACK_REQUIRED, switch(false), [1, 17, 0], STILL),
    (PACK_PROMPT, TEXT, [1, 17, 0], STILL),
    (PACK_ID, TEXT, [1, 20, 3], STILL),
];

/// Those that this software has with a version.
pub fn fields(software: &str, version: &str) -> Vec<Field> {
    let version = launch::numbers(version);
    let of = |all: &'static [(&str, Kind, [u32; 3], [u32; 3])], page| {
        let has = move |since, until| version.is_none_or(|version| (since..until).contains(&version));
        all.iter().filter(move |(_, _, since, until)| has(*since, *until)).map(move |(id, kind, ..)| Field { id, page, kind: *kind, section: "" })
    };
    let mut all: Vec<Field> =
        of(&PLAIN, Page::Options).chain(of(&ADVANCED, Page::Advanced)).chain(of(&NEW_WORLD, Page::NewWorld)).chain(of(&LINKED, Page::Addons)).collect();
    if version.is_some_and(|version| version >= SHUT_SINCE) {
        all.iter_mut().filter(|field| field.id == WHITELIST).for_each(|field| field.kind = switch(true));
    }
    for field in &mut all {
        let since = match field.id {
            "gamemode" => MODES_SINCE,
            "level-type" => TYPES_SINCE,
            _ => continue,
        };
        // The newest of them come last
        if let (Kind::Pick { of, .. }, Some(version)) = (&mut field.kind, version) {
            *of = &of[..since.iter().filter(|since| **since <= version).count()];
        }
    }
    all.retain(|field| software != pumpkin::ID || pumpkin::has(field.id));
    all
}

/// How one is set. If it can't be what it is, that's the text.
pub fn value(own: &Settings, field: &Field) -> Value {
    let Some(mut found) = own.get(field.id) else { return field.kind.usual() };
    if let Kind::Pick { of, .. } = field.kind
        && let Some(name) = found.trim().parse().ok().and_then(|place: usize| of.get(place))
    {
        found = name.to_string();
    }
    if field.id == PACK_PROMPT {
        found = prompt_text(&found);
    }
    let found = json!(found);
    field.kind.fit(&found).unwrap_or(found)
}

/// How they're set.
pub fn read(saved: &Saved, folder: &Path, moved: Option<Moved>) -> Result<Map<String, Value>> {
    let own = Settings::load(folder)?;
    let of = |field: Field| {
        let value = match saved.settings.get(MEMORY).filter(|_| field.id == MEMORY) {
            Some(memory) => field.kind.fit(memory).unwrap_or_else(|| memory.clone()),
            None => value(&own, &field),
        };
        // Some software writes down the port that only this run uses
        match moved.filter(|moved| field.id == PORT_OPTION && value == moved.to) {
            Some(moved) => json!(moved.from),
            None => value,
        }
    };
    Ok(fields(saved.text("software"), &launch::version(saved)).into_iter().map(|field| (field.id.into(), of(field))).collect())
}

/// Sets those of a server that doesn't run.
pub fn write(saved: &mut Saved, folder: &Path, changes: &Map<String, Value>) -> Result<()> {
    let version = launch::version(saved);
    let named = launch::numbers(&version).is_none_or(|version| version >= NAMED_SINCE);
    let fields = fields(saved.text("software"), &version);
    let mut own = Settings::load(folder)?;
    let mut memory = None;
    for (id, value) in changes {
        let Some((field, value)) = fields.iter().find(|field| field.id == id).and_then(|field| Some((field, field.kind.fit(value)?))) else { continue };
        if id == MEMORY { memory = Some(value) } else { put(&mut own, field, &value, named) }
    }
    if memory.is_none() || changes.len() > 1 {
        own.save()?;
    }
    saved.settings.extend(memory.map(|memory| (MEMORY.into(), memory)));
    Ok(())
}

/// Has choices the way that this version reads them. Newer ones read them either way.
pub fn settle(own: &mut Settings, version: [u32; 3]) -> bool {
    let places = ["difficulty", "gamemode"].into_iter().zip([DIFFICULTIES, MODES]).filter(|_| version < NAMED_SINCE);
    let mut new: Vec<(&str, String)> =
        places.filter_map(|(id, of)| Some((id, of.iter().position(|name| own.get(id).as_deref() == Some(name))?.to_string()))).collect();
    if let Some(kind) = own.get("level-type").filter(|_| version < PRESETS_SINCE) {
        let kind = kind.trim_start_matches("minecraft:");
        new.extend(PRESETS.iter().zip(TYPES).find(|(name, old)| **name == kind && name != old).map(|(_, old)| ("level-type", old.to_string())));
    }
    new.iter().for_each(|(id, value)| own.set(id, value));
    !new.is_empty()
}

/// Sets one. Choices are `named`, or else written as their place among them.
pub fn put(own: &mut Settings, field: &Field, value: &Value, named: bool) {
    let text = match field.kind {
        Kind::Pick { of, .. } if !named && field.page != Page::NewWorld => of.iter().position(|name| value == name).unwrap_or_default().to_string(),
        _ if field.id == PACK_PROMPT => prompt(&text(value)),
        _ => text(value),
    };
    own.set(field.id, &text);
}

/// The game wants JSON here. Whoever writes that themselves can.
fn prompt(typed: &str) -> String {
    let is_json = typed.starts_with(['{', '[', '"']) && serde_json::from_str::<Value>(typed).is_ok();
    if is_json || typed.is_empty() { typed.into() } else { json!(typed).to_string() }
}

/// As it was typed.
fn prompt_text(own: &str) -> String {
    match serde_json::from_str(own) {
        Ok(Value::String(text)) if prompt(&text) == own => text,
        _ => own.into(),
    }
}

/// What a running server is told, so that it's so at once. A world keeps these to itself too, so
/// not every software reads them from the file again.
pub fn commands(version: &str, id: &str, all: &Map<String, Value>) -> Vec<String> {
    let Some(value) = all.get(id).map(text) else { return Vec::new() };
    let version = launch::numbers(version).unwrap_or(STILL);
    match id {
        "difficulty" | "gamemode" if version < COMMANDS => Vec::new(),
        "difficulty" if DIFFICULTIES.contains(&&*value) => vec![format!("difficulty {value}")],
        "gamemode" if MODES.contains(&&*value) => {
            let everyone = (all.get("force-gamemode") == Some(&Value::Bool(true))).then(|| format!("gamemode {value} @a"));
            [format!("defaultgamemode {value}")].into_iter().chain(everyone).collect()
        }
        _ => Vec::new(),
    }
}

/// Whether only those on the whitelist may join, when that's what's set.
pub fn whitelist(id: &str, value: &Value) -> Option<bool> {
    value.as_bool().filter(|_| id == WHITELIST)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::list::List;

    #[test]
    fn options_are_those_of_the_version_and_written_the_way_it_reads_them() {
        let ids = |version: &str| fields("paper", version).iter().map(|field| field.id).collect::<Vec<_>>();
        let (old, new) = (ids("1.12.2"), ids("26.3"));
        let first = fields("vanilla", "1.2.5");
        let modes = first.iter().find(|field| field.id == "gamemode").map(|field| field.kind);
        assert!(matches!(modes, Some(Kind::Pick { of: ["survival", "creative"], .. })));
        assert!(!first.iter().any(|field| ["hardcore", PACK, "force-gamemode"].contains(&field.id)));
        assert!(old.contains(&"pvp") && !old.contains(&"log-ips") && !new.contains(&"pvp") && new.contains(&"log-ips"));

        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("server.properties");
        fs::write(&file, "difficulty=3\ngamemode=0\nserver-port=25570\npvp=yes\nmax-players=0\n").unwrap();
        let mut list = List::default();
        let settings = Map::from_iter([("version".into(), json!("1.12.2")), ("ramGB".into(), json!(2))]);
        let mut saved = list.make(&folder.path().join("list.json"), ("one", "One", "minecraft"), settings).unwrap();
        let all = read(&saved, folder.path(), Some(Moved { from: 25565, to: 25570 })).unwrap();
        assert_eq!((&all["difficulty"], &all["gamemode"], &all["server-port"]), (&json!("hard"), &json!("survival"), &json!(25565)));
        assert_eq!((&all["ramGB"], &all["pvp"], &all["max-players"], &all["online-mode"]), (&json!(2.), &json!("yes"), &json!("0"), &json!(true)));

        let changes = Map::from_iter([("difficulty".into(), json!("easy")), ("ramGB".into(), json!(4.5)), ("max-players".into(), json!("many"))]);
        write(&mut saved, folder.path(), &changes).unwrap();
        assert_eq!(saved.settings["ramGB"], 4.5);
        assert_eq!(fs::read_to_string(&file).unwrap(), "difficulty=1\ngamemode=0\nserver-port=25570\npvp=yes\nmax-players=0\n");
        saved.settings.insert("version".into(), json!("1.21.10"));
        write(&mut saved, folder.path(), &Map::from_iter([("view-distance".into(), json!(12.)), ("difficulty".into(), json!("hard"))])).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert_eq!([prompt("Hi \"all\""), prompt("{\"text\": 1}"), prompt("")], ["\"Hi \\\"all\\\"\"", "{\"text\": 1}", ""]);
        assert_eq!([prompt_text("\"Hi\""), prompt_text("{\"text\": 1}"), prompt_text("Hi")], ["Hi", "{\"text\": 1}", "Hi"]);
        assert!(text.contains("difficulty=hard") && text.contains("view-distance=12\n"), "{text}");
    }

    #[test]
    fn choices_go_along_to_a_version_that_counts_them() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("server.properties");
        fs::write(&file, "difficulty=hard\ngamemode=creative\nlevel-type=minecraft\\:large_biomes\n").unwrap();
        let mut own = Settings::load(folder.path()).unwrap();
        assert!(!settle(&mut own, [1, 19, 0]) && settle(&mut own, [1, 18, 2]));
        assert_eq!(["difficulty", "level-type"].map(|id| own.get(id).unwrap()), ["hard", "largeBiomes"]);
        assert!(settle(&mut own, [1, 13, 2]) && !settle(&mut own, [1, 13, 2]));
        assert_eq!(["difficulty", "gamemode"].map(|id| own.get(id).unwrap()), ["3", "1"]);
    }
}
