//! What can be set about a server. All of it is in the panel's settings, and what the game calls `convars`.
use anyhow::{Result, bail};
use serde_json::{Map, Value};

use super::{PASSWORD, PORT};
use crate::{
    WORDS,
    games::{
        Its,
        options::{Field, Kind, Page, text},
    },
};

pub const SIZE: &str = "worldsize";
pub const SEED: &str = "seed";
pub const DESCRIPTION: &str = "description";
/// One that's shorter turns off what the server is told everything by.
const SECRET: std::ops::RangeInclusive<usize> = 8..=64;

/// Those with a name in the game, and whether a running server takes them at once.
const CONVARS: [(&str, &str, bool); 8] = [
    ("hostname", "server.hostname", true),
    (DESCRIPTION, "server.description", true),
    ("maxplayers", "server.maxplayers", true),
    ("gamemode", "server.gamemode", false),
    ("pve", "server.pve", true),
    (SIZE, "server.worldsize", false),
    (SEED, "server.seed", false),
    ("saveinterval", "server.saveinterval", true),
];

pub fn fields() -> Vec<Field> {
    let of = |id, kind| Field { id, page: Page::Options, kind, section: "" };
    let map = |id, kind| Field { section: "map", ..of(id, kind) };
    let advanced = |id, kind| Field { page: Page::Advanced, ..of(id, kind) };
    vec![
        of("hostname", Kind::Text { usual: "Rust Server", optional: true, longest: 64 }),
        of(DESCRIPTION, Kind::Text { usual: "", optional: true, longest: 512 }),
        of("maxplayers", Kind::Number { least: 1, most: 500, usual: 50 }),
        of("port", Kind::Number { least: 1, most: 65535, usual: PORT.into() }),
        of("gamemode", Kind::Pick { of: &["vanilla", "softcore", "hardcore"], usual: "vanilla" }),
        of("pve", Kind::Switch { usual: false }),
        map(SIZE, Kind::Slider { least: 1000., most: 6000., step: 500., marks: &[1000., 3000., 4500., 6000.], usual: 3000. }),
        map(SEED, Kind::Number { least: 0, most: i32::MAX.into(), usual: 1337 }),
        advanced("saveinterval", Kind::Number { least: 60, most: 3600, usual: 600 }),
        advanced(PASSWORD, Kind::Secret { name: "rust-rcon-password" }),
    ]
}

/// How one is set.
pub fn value(settings: &Map<String, Value>, id: &str) -> Value {
    fields().iter().find(|own| own.id == id).map(|own| own.value(settings)).unwrap_or_default()
}

/// What starts a server with these. One that's empty is as the game has it.
pub fn arguments(settings: &Map<String, Value>) -> Vec<String> {
    let all = CONVARS.iter().map(|(id, name, _)| (format!("+{name}"), text(&value(settings, id))));
    all.filter(|(_, own)| !own.is_empty()).flat_map(|(name, own)| [name, own]).collect()
}

/// What makes this one so in a running server.
pub fn command(id: &str, all: &Map<String, Value>) -> Option<String> {
    let (_, name, _) = CONVARS.iter().find(|(own, _, at_once)| *own == id && *at_once)?;
    Some(match value(all, id) {
        Value::String(own) => format!("{name} \"{own}\""),
        own => format!("{name} {}", text(&own)),
    })
}

/// The game ends a value at a quote, takes a backslash before one for a quote in it, and takes one that begins with a
/// sign for the name of the next.
pub fn check(its: &Its, all: &Map<String, Value>) -> Result<()> {
    for own in fields() {
        let Some(value) = all.get(own.id).and_then(Value::as_str).filter(|value| !value.is_empty()) else { continue };
        let name = WORDS.get(its.lang, &format!("options.rust.{}.name", own.id), &[]);
        let say = |words: &str| WORDS.get(its.lang, &format!("rust.{words}"), &[("label", &name)]);
        let is_secret = matches!(own.kind, Kind::Secret { .. });
        if is_secret && !(SECRET.contains(&value.len()) && value.bytes().all(|own| own.is_ascii_alphanumeric() || b"-_".contains(&own))) {
            bail!(say("passwordRule"));
        }
        if value.contains('"') {
            bail!(say("noQuotes"));
        }
        if value.trim_start().starts_with(['+', '-']) {
            bail!(say("noSign"));
        }
        if value.ends_with('\\') {
            bail!(say("noBackslash"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn what_the_game_would_read_as_something_else_cannot_be_set() {
        let folder = std::path::Path::new("");
        let saved = serde_json::from_value(json!({"id": "one", "name": "", "game": "rust", "directory": "", "settings": {}})).unwrap();
        let its = Its { saved: &saved, folder, secrets: &Default::default(), lang: "en" };
        let is_fine = |id: &str, value: &str| check(&its, &Map::from_iter([(id.to_string(), json!(value))])).is_ok();
        for bad in ["a \"b", " +rcon.password x", "-batchmode", "C:\\"] {
            assert!(!is_fine("hostname", bad) && !is_fine(DESCRIPTION, bad), "{bad}");
        }
        assert!(["", "It's +1; quit", "a\\b"].iter().all(|own| is_fine(DESCRIPTION, own)));
        for bad in ["short", "has space", "-abcdefgh", "caf\u{e9}cafe"] {
            assert!(!is_fine(PASSWORD, bad), "{bad}");
        }
        assert!(is_fine(PASSWORD, "ab-CD_12") && is_fine(PASSWORD, ""));
    }
}
