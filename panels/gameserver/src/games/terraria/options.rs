//! What can be set about a server, which the panel keeps in its own settings. The game reads it from a file with the
//! same names.
use serde_json::{Map, Value};

use super::{PORT, worlds};
use crate::games::options::{Field, Kind, Page, text};

pub const MESSAGE: &str = "motd";
pub const PASSWORD: &str = "password";
/// Who may use each power in a Journey world.
const POWERS: [&str; 15] = [
    "journeypermission_time_setfrozen",
    "journeypermission_time_setdawn",
    "journeypermission_time_setnoon",
    "journeypermission_time_setdusk",
    "journeypermission_time_setmidnight",
    "journeypermission_time_setspeed",
    "journeypermission_godmode",
    "journeypermission_increaseplacementrange",
    "journeypermission_setdifficulty",
    "journeypermission_setspawnrate",
    "journeypermission_biomespread_setfrozen",
    "journeypermission_rain_setstrength",
    "journeypermission_rain_setfrozen",
    "journeypermission_wind_setstrength",
    "journeypermission_wind_setfrozen",
];

pub fn fields() -> Vec<Field> {
    let own = |id, page, kind| Field { id, page, kind, section: "" };
    let words = |usual: &'static str, longest| Kind::Text { usual, optional: usual.is_empty(), longest };
    let all = [
        own("maxplayers", Page::Options, Kind::Number { least: 1, most: 255, usual: 8 }),
        own(PASSWORD, Page::Options, Kind::Secret { name: "terraria-join-password" }),
        own("port", Page::Options, Kind::Number { least: 1, most: 65535, usual: PORT.into() }),
        own(worlds::OPTION, Page::NewWorld, words(worlds::FIRST, 80)),
        own("autocreate", Page::NewWorld, Kind::Pick { of: &["1", "2", "3"], usual: "1" }),
        own("difficulty", Page::NewWorld, Kind::Pick { of: &["0", "1", "2", "3"], usual: "0" }),
        own("seed", Page::NewWorld, words("", 100)),
        own(MESSAGE, Page::Options, Kind::Message),
        own("secure", Page::Options, Kind::Switch { usual: true }),
    ];
    let power = |id| Field { id, page: Page::Options, kind: Kind::Pick { of: &["2", "1", "0"], usual: "2" }, section: "journey" };
    all.into_iter().chain(POWERS.map(power)).collect()
}

/// How one is set.
pub fn value(settings: &Map<String, Value>, id: &str) -> Value {
    fields().iter().find(|field| field.id == id).map(|field| field.value(settings)).unwrap_or_default()
}

/// As it's written down in one line, or said to the game.
pub fn line(value: &Value) -> String {
    match value {
        Value::Bool(own) => u8::from(*own).to_string(),
        other => text(other).replace(char::is_control, " ").trim().into(),
    }
}
