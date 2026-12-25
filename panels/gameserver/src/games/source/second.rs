//! What Source 2 does its own way. Counter-Strike 2 runs on it.
use std::{borrow::Cow, fs, path::Path};

use anyhow::{Result, bail};
use serde_json::{Map, Value};

use super::{
    Source,
    files::{HEAD, THEIRS},
    options, output,
    people::{self, BOT, Game, On},
};
use crate::{
    WORDS,
    games::{Run, Said, options::text},
};

pub const MODE: &str = "gamemode";
pub const MODES: &[&str] = &["competitive", "casual", "wingman", "deathmatch", "armsrace"];
/// How the name of a compiled picture ends.
pub const COMPILED: &str = ".vtex_c";
/// What a compiled file of it begins with: how long that is, and which kind it is.
const HEADER: (usize, u16) = (8, 12);

/// Those that nobody plays: what's behind its menus, and its tools.
pub fn is_hidden(map: &str) -> bool {
    map.ends_with("_vanity") || map.starts_with("workshop_preview_") || ["lobby_mapveto", "graphics_settings"].contains(&map)
}

/// A line of its log as the games before it wrote that. It says where people are, not who's in no team, and less of who
/// types in the console.
pub fn as_before(line: &str) -> Cow<'_, str> {
    if let Some((time, said)) = line.split_once("\"Console<0>\" say \"").filter(|(time, _)| !time.contains('"')) {
        return format!("{time}\"Console<0><Console><Console>\" say \"{said}").into();
    }
    // Only in what's after the last name that someone gave themselves
    if let Some((who, teams)) = line.rsplit_once(">\" switched from team <")
        && let Some((was, is)) = teams.strip_suffix('>').and_then(|own| own.split_once("> to <"))
    {
        return format!("{who}><{was}>\" joined team \"{is}\"").into();
    }
    let is_number = |own: &str| own.strip_prefix('-').unwrap_or(own).bytes().all(|own| own.is_ascii_digit());
    let mut own = Cow::Borrowed(line);
    let mut from = 0;
    while let Some(start) = own[from..].find(">\" [").map(|at| from + at + 2) {
        from = start;
        let Some(end) = own[start..].find(']').map(|at| start + at) else { break };
        if own[start + 2..end].split(' ').filter(|own| is_number(own)).count() == 3 {
            own.to_mut().replace_range(start..=end, "");
        }
    }
    own
}

/// What a line says that isn't of its log. The answer to `status` is many of them, of which only those of people matter.
pub fn printed(source: &Source, line: &str, run: &mut Run) -> Said {
    let activated = line.strip_prefix("Host activate: ").and_then(|own| own.strip_suffix(')')?.split_once(" ("));
    if let Some((how, map)) = activated.filter(|(how, _)| ["Loading", "Changelevel"].contains(how)) {
        Game::with(run.live, |game| game.map = map.into());
        if how == "Loading" {
            output::take_away(source, run);
            return Said::Ready;
        }
        // Its bots have other numbers now, which nothing says
        return if run.past { Said::Nothing } else { Said::Others };
    }
    if line == "HostStateRequest::Start(HSR_QUIT)" {
        return Said::Stopping;
    }
    if line.starts_with("Server:  Running [") {
        return Said::Players { most: None, names: None };
    }
    if line == "---------players--------" {
        output::ask_again(run);
        return Said::More;
    }
    if let Some(own) = line.strip_prefix("version  : ") {
        return output::version(own, run);
    }
    if ANSWERS.iter().any(|own| line.starts_with(own)) {
        return Said::More;
    }
    row(line).map_or(Said::Nothing, |own| listed(own, run))
}

/// What the lines begin with that `status` has besides.
const ANSWERS: [&str; 14] = [
    "Client:  ",
    "----- Status -----",
    "@ Current  :",
    "source   :",
    "hostname :",
    "spawn    :",
    "steamid  :",
    "udp/ip   :",
    "os/type  :",
    "players  :",
    "---------spawngroups----",
    "loaded spawngroup(",
    "  id     time ping loss ",
    "#end",
];

/// One of those who are on: their number, for how long, and their name. A bot is on for `BOT`.
fn row(line: &str) -> Option<(&str, &str, &str)> {
    let (about, name) = line.trim().strip_suffix('\'')?.split_once('\'')?;
    let about: Vec<_> = about.split_whitespace().collect();
    (about.len() >= 6 && about[0].bytes().all(|own| own.is_ascii_digit())).then(|| (about[0], about[1], name))
}

/// It doesn't say whose account that is, which only the log did as they joined.
fn listed((number, time, name): (&str, &str, &str), run: &mut Run) -> Said {
    let (is_bot, now, folder) = (time == BOT, people::now(), run.its.folder);
    // Someone who isn't on yet, or was just sent away
    if !is_bot && output::milliseconds(time).is_none() {
        return Said::More;
    }
    let since = now.saturating_sub(output::milliseconds(time).unwrap_or(0));
    let label = |id: &str| if is_bot || id.is_empty() { name.to_string() } else { people::label(folder, name, id) };
    if run.past {
        return if is_bot { Said::More } else { Said::Player(label("")) };
    }
    let label = Game::with(run.live, |game| {
        let on = game.on.entry(number.into()).or_default();
        if on.name.is_empty() || on.is_bot() != is_bot {
            *on = On { id: if is_bot { BOT.into() } else { String::new() }, since, counted: since, ..Default::default() };
        }
        (on.name, on.label, on.gone) = (name.into(), label(&on.id), false);
        on.label.clone()
    });
    if is_bot { Said::More } else { Said::Player(label) }
}

/// How that's called which this option says.
pub fn mode(id: &str, lang: &str) -> Option<String> {
    WORDS.find(lang, &format!("options.counter-strike-2.{MODE}.{id}"), &[])
}

/// The game's own numbers for that, and what it calls the settings for it.
fn played(all: &Map<String, Value>) -> Result<([u8; 2], &'static str)> {
    Ok(match &*text(&all[MODE]) {
        "competitive" => ([0, 1], "competitive"),
        "casual" => ([0, 0], "casual"),
        "wingman" => ([0, 2], "competitive2v2"),
        "deathmatch" => ([1, 2], "deathmatch"),
        "armsrace" => ([1, 0], "armsrace"),
        own => bail!("no such game mode: {own}"),
    })
}

pub fn starts(all: &Map<String, Value>) -> Result<Vec<String>> {
    let ([kind, mode], _) = played(all)?;
    Ok(["+game_type", &kind.to_string(), "+game_mode", &mode.to_string()].map(String::from).into())
}

/// Writes how it's set. Each way to play has settings of its own, which it runs after `server.cfg`, and then what the
/// server's owner has for that.
pub fn write_settings(source: &Source, cfg: &Path, all: &Map<String, Value>, has_theirs: bool) -> Result<()> {
    fs::write(cfg.join("server.cfg"), format!("{HEAD}\nlog on\nsv_logecho 1\n"))?;
    let own = options::lines(source, all).into_iter().chain(has_theirs.then(|| format!("exec {THEIRS}")));
    let text: String = [HEAD.to_string()].into_iter().chain(own).map(|own| own + "\n").collect();
    Ok(fs::write(cfg.join(format!("gamemode_{}_server.cfg", played(all)?.1)), text)?)
}

/// The picture in a compiled one, which has it as a PNG.
pub fn picture(compiled: &[u8]) -> Option<&[u8]> {
    let (start, _) = compiled.split_at_checked(HEADER.0)?;
    let (long, kind) = (u32::from_le_bytes(start[..4].try_into().ok()?), u16::from_le_bytes(start[4..6].try_into().ok()?));
    (kind == HEADER.1).then(|| compiled.get(long as usize..))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        games::{Its, Secrets, source::COUNTER_STRIKE_2},
        list::Saved,
        words::Live,
    };

    fn hear_all(live: &mut Live, folder: &Path, past: bool, lines: &[&str]) -> Vec<Said> {
        let nobody = serde_json::json!({"id": "", "name": "", "game": "", "directory": "", "settings": {}});
        let (saved, secrets): (Saved, _) = (serde_json::from_value(nobody).unwrap(), Secrets::new());
        let one = |line: &&str| {
            let line = if line.starts_with('"') { format!("L 12/24/2026 - 20:12:14: {line}") } else { line.to_string() };
            output::hear(&COUNTER_STRIKE_2, &line, &mut Run { its: Its { saved: &saved, folder, secrets: &secrets, lang: "en" }, live, past })
        };
        lines.iter().map(one).filter(|said| *said != Said::Nothing).collect()
    }

    #[test]
    fn its_log_is_read_as_the_others_are() {
        let folder = tempfile::tempdir().unwrap();
        let (mut live, folder) = (Live::default(), folder.path());
        let lines = [
            r#""Ash<2><[U:1:15]><>" connected, address "192.0.2.4:27005""#,
            r#""Orin<0><BOT><>" connected, address "(unknown)""#,
            r#""Orin<0><BOT>" switched from team <Unassigned> to <TERRORIST>"#,
            r#""Ash<2><[U:1:15]>" switched from team <Unassigned> to <CT>"#,
            r#""Ash<2><[U:1:15]><CT>" [-12 5 300] killed "Orin<0><BOT><TERRORIST>" [1 -2 3] with "ak47""#,
            r#""Console<0>" say "hi "all"""#,
            r#""Ash<2><[U:1:15]><CT>" say "a "Console<0>" say "b""#,
        ];
        let chat = Said::Chat { who: "Ash".into(), words: "a \"Console<0>\" say \"b".into() };
        assert_eq!(hear_all(&mut live, folder, false, &lines), [Said::Joined("Ash".into()), Said::Lists, Said::Server("hi \"all\"".into()), chat]);
        let game = Game::of(&live);
        assert_eq!((&*game.on["2"].team, game.on["2"].did.kills, &*game.on["0"].team, game.on["0"].did.deaths), ("CT", 1, "TERRORIST", 1));

        // Its bots have other numbers on the next map, and it says no accounts
        let status = [
            "Host activate: Changelevel (de_inferno)",
            "Server:  Running [0.0.0.0:27015]",
            "version  : 1.42.0.2/14202 10955 secure  public",
            "---------players--------",
            "  id     time ping loss      state   rate adr name",
            "   2    01:02   45    0     active 786432 192.0.2.4:27005 'Ash'",
            "65535 [NoChan]    0    0 challenging      0unknown ''",
            "   4      BOT    0    0     active      0 'Hau 'x''",
            "   5 01:00:02   45    0     active 786432 192.0.2.5:27005 'Liv'",
            "#end",
        ];
        let said = hear_all(&mut live, folder, false, &status);
        assert_eq!(said.len(), status.len());
        assert_eq!(said[..2], [Said::Others, Said::Players { most: None, names: None }]);
        assert_eq!(said.iter().filter(|own| matches!(own, Said::Player(_))).collect::<Vec<_>>(), [&Said::Player("Ash".into()), &Said::Player("Liv".into())]);
        assert!(
            said[2..].iter().all(|own| matches!(own, Said::More | Said::Player(_) | Said::Settled(..))),
            "a line that isn't of it would end that it's hidden: {said:?}"
        );
        let game = Game::of(&live);
        assert_eq!(game.here().map(|own| (&*own.name, &*own.id)).collect::<Vec<_>>(), [("Ash", "[U:1:15]"), ("Hau 'x'", BOT), ("Liv", "")]);
        assert_eq!(game.map, "de_inferno");
        // Nobody knows whose what Liv did is
        people::everyone_left(folder, &mut live).unwrap();
        assert_eq!(people::everyone(folder).unwrap().iter().map(|own| (&*own.steam_id, own.did.kills)).collect::<Vec<_>>(), [("[U:1:15]", 1)]);
    }

    #[test]
    fn a_compiled_picture_has_a_png_behind_what_it_says_of_itself() {
        let made = |kind: u16| [&12u32.to_le_bytes()[..], &kind.to_le_bytes(), &[0; 6], b"png"].concat();
        assert_eq!(picture(&made(12)), Some(&b"png"[..]));
        assert!([&made(11)[..], &made(12)[..11], b"short", b""].iter().all(|own| picture(own).is_none()));
    }
}
