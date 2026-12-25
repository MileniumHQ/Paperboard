//! What a server prints. With its log on, each line of that begins with the time and names people as
//! `"Name<number><account><team>"`. The answer to `status` has a line for each of them, and none of those begin so.
use paper::ConsoleLineType;

use super::{
    Source, VERSION, files,
    people::{self, BOT, Did, Game, On},
    second,
};
use crate::{
    WORDS,
    games::{Run, Said},
};

/// What the game calls whoever types in its console.
const CONSOLE: &str = "Console";
/// The team of someone who has none yet.
const NO_TEAM: &str = "Unassigned";

/// Someone in a line of the log.
#[derive(Debug, PartialEq)]
struct One<'a> {
    name: &'a str,
    /// What the server knows them by for as long as they're on.
    number: &'a str,
    id: &'a str,
    team: &'a str,
}

/// The time and what a line of the log says, as in `L 12/24/2026 - 20:12:14: Log file closed.`
fn logged(line: &str) -> Option<(&str, &str)> {
    let (date, rest) = line.strip_prefix("L ")?.split_once(" - ")?;
    let (time, rest) = rest.split_at_checked(8)?;
    let is = |own: &str, shape: &str| {
        own.len() == shape.len() && own.bytes().zip(shape.bytes()).all(|(own, is)| if is == b'0' { own.is_ascii_digit() } else { own == is })
    };
    let rest = rest.strip_prefix(": ")?;
    (is(date, "00/00/0000") && is(time, "00:00:00")).then_some((time, rest))
}

/// Whom this begins with, and what comes after them. A name can have anything in it, so they end where the first of
/// what looks like the rest of them does.
fn one(text: &str) -> Option<(One<'_>, &str)> {
    let own = text.strip_prefix('"')?;
    own.match_indices('<').find_map(|(at, _)| {
        let (number, rest) = own[at + 1..].split_once("><")?;
        let (id, rest) = rest.split_once("><")?;
        let (team, rest) = rest.split_once(">\"")?;
        let is_number = !number.is_empty() && number.trim_start_matches('-').bytes().all(|own| own.is_ascii_digit());
        (is_number && !id.contains(['<', '>']) && !team.contains(['<', '>'])).then_some((One { name: &own[..at], number, id, team }, rest.trim_start()))
    })
}

/// What's between these in all of a text.
fn within<'a>(text: &'a str, before: &str, after: &str) -> Option<&'a str> {
    text.strip_prefix(before)?.strip_suffix(after)
}

/// How long someone has been on, as `status` has it: `01:02`, or `1:02:03`.
pub fn milliseconds(text: &str) -> Option<u64> {
    let all: Vec<u64> = text.split(':').map(|own| own.parse().ok()).collect::<Option<_>>()?;
    (2..=3).contains(&all.len()).then(|| all.iter().fold(0, |total: u64, own| total.saturating_mul(60).saturating_add(*own)).saturating_mul(1000))
}

/// It goes on without that, and it's tried again when the run is over, which says what's wrong.
fn try_to(what: anyhow::Result<()>) {
    if let Err(error) = what {
        eprintln!("a Source server's files: {error:#}");
    }
}

fn hide(source: &Source, run: &Run) {
    try_to(files::hide_password(&source.game(run.its.folder), &Game::of(run.live).log));
}

/// Writes down what everyone did.
fn keep(run: &mut Run) {
    let folder = run.its.folder;
    try_to(Game::with(run.live, |game| people::keep(folder, game)));
}

/// It has run what's in them by now.
pub fn take_away(source: &Source, run: &Run) {
    try_to(files::take_away(&source.game(run.its.folder)));
}

/// Whoever isn't listed next isn't on anymore.
pub fn ask_again(run: &mut Run) {
    if !run.past {
        keep(run);
        Game::with(run.live, |game| game.on.values_mut().for_each(|own| own.gone = true));
    }
    run.live.players.clear();
}

pub fn hear(source: &Source, line: &str, run: &mut Run) -> Said {
    let line = if source.second { &*second::as_before(line) } else { line };
    let Some((_, own)) = logged(line) else {
        return if source.second { second::printed(source, line, run) } else { printed(source, line, run) };
    };
    if let Some(rest) = own.strip_prefix("Started map \"") {
        let map = rest.split('"').next().unwrap_or_default().to_string();
        Game::with(run.live, |game| game.map = map);
        hide(source, run);
        // Bots are gone by now, which nothing says
        return if run.past { Said::Nothing } else { Said::Others };
    }
    if own == "Log file closed." || own == "server cvars end" {
        hide(source, run);
        return Said::Nothing;
    }
    if own.starts_with("server_message: \"quit\"") {
        return Said::Stopping;
    }
    let Some((who, rest)) = one(own) else { return Said::Nothing };
    let said = about(source, &who, rest, run);
    // What was said before this panel listened is counted already, or can't be told from what is
    if !run.past && said == Said::Nothing && people::is_due(&Game::of(run.live)) {
        keep(run);
        return Said::Lists;
    }
    said
}

/// What a line of the log says that's about someone.
fn about(source: &Source, who: &One, rest: &str, run: &mut Run) -> Said {
    let (folder, past) = (run.its.folder, run.past);
    let is_person = source.ids.is(who.id);
    let text = |before: &str| within(rest, before, "\"").map(String::from);
    if let Some(words) = text("say \"").or_else(|| text("say_team \"")) {
        return match who.id {
            CONSOLE => Said::Server(words),
            BOT => Said::Nothing,
            _ => {
                let to_team = rest.starts_with("say_team ");
                let words = if to_team { WORDS.get(run.its.lang, "source.teamSays", &[("text", &words)]) } else { words };
                Said::Chat { who: people::label(folder, who.name, who.id), words }
            }
        };
    }
    if rest.starts_with("connected, address \"") {
        let label = if is_person { people::label(folder, who.name, who.id) } else { who.name.into() };
        if past {
            return if is_person { Said::Joined(label) } else { Said::Nothing };
        }
        let now = people::now();
        let on = On { id: who.id.into(), name: who.name.into(), label: label.clone(), since: now, counted: now, ..Default::default() };
        Game::with(run.live, |game| game.on.insert(who.number.into(), on));
        if !is_person {
            return Said::Lists;
        }
        keep(run);
        return Said::Joined(label);
    }
    if rest.starts_with("disconnected (reason \"") {
        let known = Game::of(run.live).on.get(who.number).map(|own| own.label.clone());
        let label = known.unwrap_or_else(|| people::label(folder, who.name, who.id));
        if !past {
            keep(run);
            Game::with(run.live, |game| game.on.remove(who.number));
        }
        return if is_person { Said::Left(label) } else { Said::Lists };
    }
    if past {
        return Said::Nothing;
    }
    let renamed = text("changed name to \"").map(|name| (people::label(folder, &name, who.id), name));
    let was = Game::with(run.live, |game| {
        let other = |before: &str| rest.strip_prefix(before).and_then(one).map(|(other, _)| other.number.to_string());
        if let Some(whom) = other("killed ") {
            // The world and someone's own sentry kill in the name of whom they kill
            if whom != who.number {
                did(game, who.number, |did| did.kills += 1);
            }
            did(game, &whom, |did| did.deaths += 1);
        } else if rest.starts_with("committed suicide with \"") {
            did(game, who.number, |did| did.deaths += 1);
        } else if other("triggered \"kill assist\" against ").is_some() {
            did(game, who.number, |did| did.assists += 1);
        } else if other("triggered \"domination\" against ").is_some() {
            did(game, who.number, |did| did.dominations += 1);
        }
        let on = game.on.get_mut(who.number)?;
        if !who.team.is_empty() && who.team != NO_TEAM {
            on.team = who.team.into();
        }
        if let Some(team) = text("joined team \"") {
            on.team = if team == NO_TEAM { String::new() } else { team };
        } else if let Some(role) = text("changed role to \"") {
            on.role = role;
        }
        let (label, name) = renamed.clone()?;
        on.name = name;
        Some(std::mem::replace(&mut on.label, label))
    });
    if let (Some(was), Some((label, _))) = (was, renamed) {
        if is_person {
            run.live.players.iter_mut().filter(|own| **own == was).for_each(|own| own.clone_from(&label));
            keep(run);
        }
        return Said::Lists;
    }
    Said::Nothing
}

fn did(game: &mut Game, number: &str, how: impl FnOnce(&mut Did)) {
    if let Some(own) = game.on.get_mut(number) {
        how(&mut own.did);
    }
}

/// Its version, as in `2026.04.29/24 10261 secure`.
pub fn version(own: &str, run: &Run) -> Said {
    let own = own.split(['/', ' ']).next().unwrap_or_default();
    if run.its.saved.text(VERSION) == own { Said::More } else { Said::Settled(VERSION, own.into()) }
}

/// What a line says that isn't of the log.
fn printed(source: &Source, line: &str, run: &mut Run) -> Said {
    if ["VAC secure mode is activated.", "VAC secure mode disabled."].contains(&line) {
        take_away(source, run);
        return Said::Ready;
    }
    if let Some(log) = line.strip_prefix("Server logging data to file ") {
        Game::with(run.live, |game| game.log = log.into());
        return Said::Nothing;
    }
    if line.starts_with("hostname: ") {
        return Said::Players { most: None, names: None };
    }
    if let Some(row) = line.strip_prefix('#') {
        return listed(source, row, run);
    }
    let Some((name, own)) = line.split_once(':').map(|(name, own)| (name.trim_end(), own.trim())) else { return Said::Nothing };
    match name {
        "version" if line.contains(" secure") || line.contains(" insecure") => version(own, run),
        "map" => {
            if let Some(map) = own.split(' ').next().filter(|own| !own.is_empty()) {
                Game::with(run.live, |game| game.map = map.into());
            }
            Said::More
        }
        "version" | "udp/ip" | "steamid" | "account" | "tags" | "uptime" | "players" | "edicts" => Said::More,
        _ => Said::Nothing,
    }
}

/// One line of those that `status` has of whoever is on, without its `#`: `4 "Ash"  STEAM_0:1:7  01:02  48  0  active  …`.
fn listed(source: &Source, row: &str, run: &mut Run) -> Said {
    let row = row.trim();
    if row.starts_with("userid ") {
        ask_again(run);
        return Said::More;
    }
    let Some((number, rest)) = row.split_once(char::is_whitespace).filter(|(own, _)| own.bytes().all(|own| own.is_ascii_digit())) else { return Said::Nothing };
    let Some((name, rest)) = rest.split_once('"').and_then(|(_, rest)| rest.rsplit_once('"')) else { return Said::Nothing };
    let mut rest = rest.split_whitespace();
    let (Some(id), time) = (rest.next(), rest.next()) else { return Said::Nothing };
    let is_person = source.ids.is(id);
    let label = if is_person { people::label(run.its.folder, name, id) } else { name.into() };
    if !run.past {
        let now = people::now();
        let since = now.saturating_sub(time.and_then(milliseconds).unwrap_or(0));
        Game::with(run.live, |game| {
            let on = game.on.entry(number.into()).or_default();
            if on.id != id {
                // Until now nobody counted how long they've been here
                *on = On { id: id.into(), since, counted: since, ..Default::default() };
            }
            (on.name, on.label, on.gone) = (name.into(), label.clone(), false);
        });
    }
    if is_person { Said::Player(label) } else { Said::More }
}

/// How the console shows a line. Nothing for one that it doesn't show.
pub fn shown(line: &str) -> Option<String> {
    // It looks for two dozen libraries that only draw, and says so for each of them twice
    let is_noise = line.starts_with("#Failed to load ") && line.contains("shader") && line.ends_with(".so: (null)");
    if is_noise || line == "status" || line.starts_with("execing paperboard_") {
        return Some(String::new());
    }
    logged(line).map(|(time, rest)| format!("[{time}] {rest}"))
}

pub fn kind(source: &Source, line: &str) -> ConsoleLineType {
    let line = line.trim().to_lowercase();
    let begins = |own: &str| line.strip_prefix(own).is_some_and(|rest| !rest.starts_with(|own: char| own.is_alphanumeric() || own == '_'));
    let failed = ["host_error", "fatal", "error", "failed", "could not", "couldn't", "unable to"].into_iter().any(begins);
    let unknown = source.second && line.starts_with("unknown command");
    let workshop = line.strip_prefix('[').and_then(|own| own.split_once(']')).filter(|(name, _)| name.ends_with("workshop")).map(|(_, rest)| rest);
    let wrong = ["invalid", "fail", "error", "will not", "must be", "no filename", "unable", "could not", "couldn't", "cannot", "can't"];
    let refused = workshop.is_some_and(|own| wrong.iter().any(|word| own.contains(word)));
    let no_map = line.starts_with("cmodelloader::map_isvalid:") && line.contains("no such map") || line.starts_with("changelevel failed:");
    if failed || refused || no_map || unknown { ConsoleLineType::Error } else { ConsoleLineType::Output }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::{
        games::{Its, Secrets, source::GARRYS_MOD},
        list::Saved,
        words::Live,
    };

    /// What these lines mean, each with the time that the log begins them with.
    fn hear_all(live: &mut Live, folder: &Path, past: bool, lines: &[&str]) -> Vec<Said> {
        let nobody = serde_json::json!({"id": "", "name": "", "game": "", "directory": "", "settings": {}});
        let (saved, secrets): (Saved, _) = (serde_json::from_value(nobody).unwrap(), Secrets::new());
        let one = |line: &&str| {
            let line = if line.starts_with('"') { format!("L 12/24/2026 - 20:12:14: {line}") } else { line.to_string() };
            let its = Its { saved: &saved, folder, secrets: &secrets, lang: "en" };
            let said = hear(&GARRYS_MOD, &line, &mut Run { its, live, past });
            if let Said::Joined(name) | Said::Player(name) = &said {
                live.players.push(name.clone());
            }
            said
        };
        lines.iter().map(one).filter(|said| *said != Said::Nothing).collect()
    }

    #[test]
    fn people_are_told_from_bots_and_from_others_with_their_name() {
        let folder = tempfile::tempdir().unwrap();
        let (mut live, folder) = (Live::default(), folder.path());
        let lines = [
            r#""Ash<2><STEAM_0:1:7><>" connected, address "192.0.2.4:27005""#,
            r#""Bot01<3><BOT><>" connected, address "none""#,
            r#""Ash<4><STEAM_0:0:9><>" connected, address "192.0.2.5:27005""#,
            r#""Ash<2><STEAM_0:1:7><Red>" say "hi "there"""#,
            r#""Ash<2><STEAM_0:1:7><Red>" killed "Bot01<3><BOT><Blue>" with "smg1" (attacker_position "1 2 3")"#,
            r#""Ash<2><STEAM_0:1:7><Red>" killed "Ash<2><STEAM_0:1:7><Red>" with "world""#,
            r#""Console<0><Console><Console>" say "welcome""#,
        ];
        let second = || "Ash (STEAM_0:0:9)".to_string();
        let first = "Ash (STEAM_0:1:7)".to_string();
        let chat = Said::Chat { who: first, words: "hi \"there\"".into() };
        let joined = [Said::Joined("Ash".into()), Said::Lists, Said::Joined(second())];
        assert_eq!(hear_all(&mut live, folder, false, &lines), joined.into_iter().chain([chat, Said::Server("welcome".into())]).collect::<Vec<_>>());
        let game = Game::of(&live);
        let ash = &game.on["2"];
        assert_eq!((ash.did, &*ash.team, game.on["3"].did.deaths), (Did { kills: 1, deaths: 1, ..Default::default() }, "Red", 1));
        let lines = [r#""Ash<2><STEAM_0:1:7><Red>" changed name to "Bo""#, r#""Bo<2><STEAM_0:1:7><Red>" disconnected (reason "Client left game")"#];
        assert_eq!(hear_all(&mut live, folder, false, &lines), [Said::Lists, Said::Left("Bo".into())]);
        let all = people::everyone(folder).unwrap();
        assert_eq!(all.iter().map(|own| (&*own.name, own.did.kills)).collect::<Vec<_>>(), [("Bo", 1), ("Ash", 0)]);
        assert_eq!(Game::of(&live).on.keys().collect::<Vec<_>>(), ["3", "4"]);
    }

    #[test]
    fn a_status_says_who_is_on_and_nothing_counts_twice() {
        let folder = tempfile::tempdir().unwrap();
        let (mut live, folder) = (Live::default(), folder.path());
        let killed = r#""Ash<2><STEAM_0:1:7><>" killed "Bot01<3><BOT><>" with "smg1""#;
        hear_all(&mut live, folder, false, &[r#""Ash<2><STEAM_0:1:7><>" connected, address "a""#, r#""Bot01<3><BOT><>" connected, address "none""#, killed]);
        assert_eq!(hear_all(&mut live, folder, true, &[killed]), []);
        let status = [
            "hostname: Sandbox",
            "version : 2026.04.29/24 10261 secure",
            "map     : gm_flatgrass at: 0 x, 0 y, 0 z",
            "players : 1 humans, 1 bots (4 max)",
            "# userid name                uniqueid            connected ping loss state  adr",
            r##"#      2 "Ash"               STEAM_0:1:7         01:02       48    0 active 192.0.2.4:27005"##,
            r##"#      5 "Liv "x""           STEAM_0:0:9         1:00:02     48    0 active 192.0.2.5:27005"##,
            r##"#      6 "Bot03"             BOT                                     active"##,
            "#Game.so loaded for \"Garry's Mod\"",
        ];
        let said = hear_all(&mut live, folder, false, &status);
        let version = Said::Settled(VERSION, "2026.04.29".into());
        let head = [Said::Players { most: None, names: None }, version, Said::More, Said::More, Said::More];
        assert_eq!(said, head.into_iter().chain([Said::Player("Ash".into()), Said::Player("Liv \"x\"".into()), Said::More]).collect::<Vec<_>>());
        let game = Game::of(&live);
        let here: Vec<_> = game.here().map(|own| (&*own.name, own.did.kills)).collect();
        assert_eq!((here, &*game.map), (vec![("Ash", 0), ("Liv \"x\"", 0), ("Bot03", 0)], "gm_flatgrass"));
        people::everyone_left(folder, &mut live).unwrap();
        let all = people::everyone(folder).unwrap();
        assert_eq!(
            all.iter().map(|own| (&*own.name, own.did.kills, own.playtime > 3_600_000.)).collect::<Vec<_>>(),
            [("Ash", 1, false), ("Liv \"x\"", 0, true)]
        );
    }

    #[test]
    fn the_console_shows_what_matters() {
        assert_eq!(shown("L 12/24/2026 - 20:12:14: Log file closed.").as_deref(), Some("[20:12:14] Log file closed."));
        assert_eq!(shown("#Failed to load bin/linux64/shaderapivk.so: (null)").as_deref(), Some(""));
        assert_eq!(shown("L 12/24 - x"), None);
        for own in ["Error: no map", "Failed to load x", "[GMOD Workshop] Item 5 will not load", "changelevel failed: nope not found"] {
            assert_eq!(kind(&GARRYS_MOD, own), ConsoleLineType::Error, "{own}");
        }
        for own in ["Errors: 0", "[GMOD Workshop] Loaded", "0 errors"] {
            assert_eq!(kind(&GARRYS_MOD, own), ConsoleLineType::Output, "{own}");
        }
    }
}
