//! What can be set about a server. All of it is for its next start.
use anyhow::{Result, bail};
use serde_json::{Map, Value, json};

use crate::{
    WORDS,
    games::{
        Its,
        options::{Field, Kind, Page},
    },
};

/// The game's own rule.
const PASSWORD_LEAST: usize = 5;
const WORLD_LONGEST: usize = 40;
/// What isn't as a preset has it.
pub const NORMAL: &str = "default";

/// What changes a world, and what each can be.
pub const MODIFIERS: [(&str, &[&str]); 5] = [
    ("combat", &[NORMAL, "veryeasy", "easy", "hard", "veryhard"]),
    ("deathpenalty", &[NORMAL, "casual", "veryeasy", "easy", "hard", "hardcore"]),
    ("resources", &[NORMAL, "muchless", "less", "more", "muchmore", "most"]),
    ("raids", &[NORMAL, "none", "muchless", "less", "more", "muchmore"]),
    ("portals", &[NORMAL, "casual", "hard", "veryhard"]),
];
pub const KEYS: [&str; 4] = ["nobuildcost", "playerevents", "passivemobs", "nomap"];

pub fn fields() -> Vec<Field> {
    let of = |id, kind| Field { id, page: Page::Options, kind, section: "" };
    let of_world = |id, kind| Field { section: "modifiers", ..of(id, kind) };
    let advanced = |id, least, most, usual| Field { page: Page::Advanced, ..of(id, Kind::Number { least, most, usual }) };
    let mut all = vec![
        of("name", Kind::Text { usual: "Valheim", optional: false, longest: 64 }),
        of("world", Kind::Text { usual: "Dedicated", optional: false, longest: WORLD_LONGEST }),
        of("password", Kind::Secret { name: "valheim-join-password" }),
        of("port", Kind::Number { least: 1024, most: 65534, usual: super::PORT.into() }),
        of("public", Kind::Switch { usual: false }),
        of("crossplay", Kind::Switch { usual: false }),
        of_world("preset", Kind::Pick { of: &["normal", "casual", "easy", "hard", "hardcore", "immersive", "hammer"], usual: "normal" }),
    ];
    all.extend(MODIFIERS.map(|(id, values)| of_world(id, Kind::Pick { of: values, usual: NORMAL })));
    all.extend(KEYS.map(|id| of_world(id, Kind::Switch { usual: false })));
    all.extend([
        advanced("saveinterval", 1, 240, 30),
        advanced("backups", 0, 20, 4),
        advanced("backupshort", 5, 1440, 120),
        advanced("backuplong", 5, 10080, 720),
    ]);
    all
}

/// How one is set in these.
pub fn value(settings: &Map<String, Value>, id: &str) -> Value {
    fields().iter().find(|own| own.id == id).map(|own| own.value(settings)).unwrap_or_default()
}

/// Its name is that of a folder, on any system.
pub fn is_world(name: &str) -> bool {
    (1..=WORLD_LONGEST).contains(&name.len())
        && name.starts_with(|own: char| own.is_ascii_alphanumeric())
        && !name.ends_with(' ')
        && name.bytes().all(|own| own.is_ascii_alphanumeric() || b" _-".contains(&own))
}

/// Fails with what the server would refuse, or could be led astray by.
pub fn check(its: &Its, all: &Map<String, Value>) -> Result<()> {
    let text = |id: &str| all.get(id).and_then(Value::as_str).unwrap_or_default();
    let say = |words: &str| WORDS.get(its.lang, words, &[]);
    let (name, world) = (text("name").trim(), text("world"));
    if name.is_empty() || name.contains(|own: char| own.is_control() || own == '"') {
        bail!(say("valheim.nameRule"));
    }
    if !is_world(world) {
        bail!(say("valheim.worldRule"));
    }
    // A new one comes as it is, and else it's only said whether there's one
    let password = match all.get("password") {
        Some(Value::String(own)) => own,
        _ => its.secrets.get("password").map_or("", String::as_str),
    };
    if password.is_empty() {
        if all.get("public") == Some(&json!(true)) {
            bail!(say("valheim.publicNeedsPassword"));
        }
    } else if password.chars().count() < PASSWORD_LEAST {
        bail!(WORDS.get(its.lang, "valheim.passwordLeast", &[("min", &PASSWORD_LEAST)]));
    } else if world.contains(password) {
        bail!(say("valheim.passwordInWorld"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_world_has_a_name_that_leads_nowhere_else() {
        for own in ["Dedicated", "a", "My world-2_b"] {
            assert!(is_world(own), "{own}");
        }
        for own in ["", " a", "a ", "../a", "a/b", "-a", "é", "a\"b", &"a".repeat(41)] {
            assert!(!is_world(own), "{own}");
        }
    }
}
