//! What can be set about a server, and what of it a running one takes in.
use anyhow::{Result, bail};
use serde_json::{Map, Value};

use super::{FAMILY, PORT, Source, cycle, files, launch, maps, second};
use crate::{
    WORDS,
    games::{
        Its,
        options::{Field, Kind, Page, text},
    },
};

pub const MAP: &str = "map";
pub const PASSWORD: &str = "password";
pub const RCON: &str = "rconPassword";
pub const TOKEN: &str = "token";
/// Garry's Mod takes a command from RCON that's as long as a hello of TLS for one, and hangs up. So it does with this
/// password, which has as many letters.
const LIKE_TLS: usize = 12;

const fn of(id: &'static str, kind: Kind) -> Field {
    Field { id, page: Page::Options, kind, section: "" }
}

const fn number(least: i64, most: i64, usual: i64) -> Kind {
    Kind::Number { least, most, usual }
}

/// Those that every one of these games has, around its own.
fn all(name: &'static str, players: Kind, map: &'static str, secrets: [&'static str; 3], own: impl IntoIterator<Item = Field>) -> Vec<Field> {
    let advanced = |id, name| Field { page: Page::Advanced, ..of(id, Kind::Secret { name }) };
    let first = [
        of("hostname", Kind::Text { usual: name, optional: false, longest: 64 }),
        of(PASSWORD, Kind::Secret { name: secrets[0] }),
        of("maxplayers", players),
        of("port", number(1024, 65535, PORT as i64)),
        of("internet", Kind::Switch { usual: true }),
        Field { page: Page::Overview, ..of(MAP, Kind::Text { usual: map, optional: false, longest: 64 }) },
    ];
    first.into_iter().chain(own).chain([advanced(RCON, secrets[1]), advanced(TOKEN, secrets[2])]).collect()
}

pub fn garrys_mod() -> Vec<Field> {
    let sandbox = |id, kind| Field { section: "sandbox", ..of(id, kind) };
    let secrets = ["garrys-mod-join-password", "garrys-mod-rcon-password", "garrys-mod-login-token"];
    let own = [
        of("gamemode", Kind::Text { usual: "sandbox", optional: false, longest: 64 }),
        of(launch::COLLECTION, Kind::Text { usual: "", optional: true, longest: 200 }),
        sandbox("sbox_noclip", Kind::Switch { usual: true }),
        sandbox("sbox_godmode", Kind::Switch { usual: false }),
        sandbox("sbox_playershurtplayers", Kind::Switch { usual: true }),
        sandbox("sbox_weapons", Kind::Switch { usual: true }),
        sandbox("sbox_maxprops", number(0, 10000, 200)),
    ];
    all("Garry's Mod Server", number(2, 128, 16), "gm_construct", secrets, own)
}

pub fn team_fortress_2() -> Vec<Field> {
    let play = |id, kind| Field { section: "gameplay", ..of(id, kind) };
    let secrets = ["team-fortress-2-join-password", "team-fortress-2-rcon-password", "team-fortress-2-login-token"];
    let own = [
        play("mp_timelimit", number(0, 600, 0)),
        play("mp_winlimit", number(0, 100, 0)),
        play("tf_bot_quota", number(0, 31, 0)),
        play("mp_autoteambalance", Kind::Switch { usual: true }),
        play("tf_weapon_criticals", Kind::Switch { usual: true }),
        play("mp_friendlyfire", Kind::Switch { usual: false }),
        play("sv_alltalk", Kind::Switch { usual: false }),
    ];
    all("Team Fortress 2 Server", number(2, 32, 24), "ctf_2fort", secrets, own)
}

pub fn counter_strike_2() -> Vec<Field> {
    let play = |id, kind| Field { section: "gameplay", ..of(id, kind) };
    let secrets = ["counter-strike-2-join-password", "", "counter-strike-2-login-token"];
    let own = [
        of(second::MODE, Kind::Pick { of: second::MODES, usual: "competitive" }),
        play("bot_quota", number(0, 32, 0)),
        play("bot_difficulty", Kind::Pick { of: &["0", "1", "2", "3"], usual: "1" }),
        play("mp_autoteambalance", Kind::Switch { usual: true }),
    ];
    let mut all = all("Counter-Strike 2 Server", number(2, 64, 10), "de_dust2", secrets, own);
    // Its RCON runs what it's told and answers nothing
    all.retain(|own| own.id != RCON);
    all
}

/// Whether this can be in a line for the console: a quote ends what it's in, and a semicolon the command.
pub fn is_plain(text: &str) -> bool {
    !text.contains(['"', ';', '\r', '\n', '\0'])
}

/// How the console takes a value.
pub fn as_value(value: &Value) -> String {
    match value {
        Value::Bool(own) => u8::from(*own).to_string(),
        Value::String(own) => format!("\"{own}\""),
        other => text(other),
    }
}

/// Such as `Dark Rp` for `dark_rp`, which nobody gave another name.
pub fn as_words(id: &str) -> String {
    let word = |own: &str| own.chars().take(1).flat_map(char::to_uppercase).chain(own.chars().skip(1)).collect::<String>();
    id.split(['_', '-', ' ']).filter(|own| !own.is_empty()).map(word).collect::<Vec<_>>().join(" ")
}

impl Source {
    /// How all of it is set in these settings.
    pub fn set_in(&self, settings: &Map<String, Value>) -> Map<String, Value> {
        (self.fields)().iter().map(|own| (own.id.into(), own.value(settings))).collect()
    }
}

/// Fails with what could lead the server astray.
pub fn check(source: &Source, its: &Its, all: &Map<String, Value>) -> Result<()> {
    for field in (source.fields)() {
        // A secret comes as it is only when it's a new one
        let own = match (&field.kind, all.get(field.id)) {
            (Kind::Secret { .. }, Some(Value::Bool(_))) => its.secrets.get(field.id).map(String::as_str),
            (_, own) => own.and_then(Value::as_str),
        };
        let Some(own) = own else { continue };
        if !is_plain(own) {
            let name = WORDS.get(its.lang, &format!("options.{FAMILY}.{}.name", field.id), &[]);
            bail!(WORDS.get(its.lang, "source.noQuotes", &[("label", &name)]));
        }
        if field.id == RCON && own.len() == LIKE_TLS {
            bail!(WORDS.get(its.lang, "source.rconLength", &[("game", &source.app.name), ("length", &LIKE_TLS)]));
        }
    }
    launch::is_right(source, its, all)?;
    let map = all.get(MAP).and_then(Value::as_str).unwrap_or_default();
    // It may have gone since then, which is said at the next start
    if map != source.set_in(&its.saved.settings)[MAP] {
        can_play(source, its, map, "source.notInstalled")?;
    }
    Ok(())
}

/// Fails with these words when the server has no such map.
pub fn can_play(source: &Source, its: &Its, map: &str, words: &str) -> Result<()> {
    if !maps::is_name(map) {
        bail!(WORDS.get(its.lang, "source.mapName", &[]));
    }
    if !source.names(its)?.iter().any(|own| own == map) {
        bail!(WORDS.get(its.lang, words, &[("map", &map)]));
    }
    Ok(())
}

pub fn commands(source: &Source, id: &str, all: &Map<String, Value>) -> Vec<String> {
    match (id, all.get(id)) {
        (MAP, Some(Value::String(map))) => vec![format!("changelevel {map}")],
        (PASSWORD, own) => vec![format!("sv_password {}", as_value(&Value::from(own.and_then(Value::as_str).unwrap_or_default())))],
        (_, Some(own)) if source.variables.contains(&id) => vec![format!("{id} {}", as_value(own))],
        _ => Vec::new(),
    }
}

/// The lines that set what a running server takes, too.
pub fn lines(source: &Source, all: &Map<String, Value>) -> Vec<String> {
    source.variables.iter().filter_map(|id| Some(format!("{id} {}", as_value(all.get(*id)?)))).collect()
}

/// The lines of its `server.cfg`, which it runs whenever a map starts.
pub fn as_config(source: &Source, all: &Map<String, Value>, has_theirs: bool, cycles: bool) -> String {
    let mut lines: Vec<String> = [files::HEAD, "log on", "sv_logecho 1", "sv_logfile 1", "sv_rcon_log 0"].map(String::from).into();
    lines.extend(self::lines(source, all));
    lines.extend(cycles.then(|| format!("mapcyclefile {}", cycle::FILE)));
    lines.push("exec banned_user.cfg".into());
    // It has the last word
    lines.extend(has_theirs.then(|| format!("exec {}", files::THEIRS)));
    lines.join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_set_can_be_a_second_command() {
        for own in ["a\"; quit", "a;quit", "a\nquit", "a\r"] {
            assert!(!is_plain(own), "{own:?}");
        }
        assert!(is_plain("Pxl's caf\u{e9} // fun"));
        assert_eq!(as_words("dark_rp"), "Dark Rp");
    }
}
