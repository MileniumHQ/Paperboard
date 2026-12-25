//! What a server prints, which is all that there is to know of one that runs.
//!
//! A connection says first whose account it's from, and then which character that plays. Nothing says both, so a new
//! character is that of the connection that has waited the longest. With crossplay, one that was lost can come back.
use std::net::IpAddr;

use paper::ConsoleLineType;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::{VERSION, players};
use crate::{
    games::{Run, Said},
    words::Live,
};

/// A connection, as `own` in how a run is going has it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Line {
    socket: String,
    /// Of the account, such as `Steam_76561198000000001`.
    id: String,
    /// The character's. Empty until it's there.
    name: String,
    /// What the game counts everything as that this player made, their character too.
    maker: String,
    lost: bool,
}

/// What's known of a run.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Own {
    /// It has to make its world first, and did.
    makes: bool,
    made: bool,
    /// It listens.
    listens: bool,
    lines: Vec<Line>,
    code: Option<String>,
    address: Option<String>,
}

fn own(live: &Live) -> Own {
    // One that was started by an older panel has less in it, and one with nothing is new
    serde_json::from_value(Value::Object(live.own.clone())).unwrap_or_default()
}

pub fn begins(is_made: bool) -> Map<String, Value> {
    Map::from_iter([("makes".into(), json!(!is_made))])
}

/// What players type to join, with crossplay.
pub fn code(live: &Live) -> Option<&str> {
    live.own.get("code")?.as_str()
}

/// And where they can join instead.
pub fn address(live: &Live) -> Option<&str> {
    live.own.get("address")?.as_str()
}

/// Without the time that it begins with, as in `12/24/2026 02:26:47: `.
fn message(line: &str) -> &str {
    let rest = line.trim_start_matches(|own: char| own.is_ascii_digit() || "/ :".contains(own));
    let stamp = &line[..line.len() - rest.len()];
    if stamp.ends_with(": ") && stamp.matches('/').count() == 2 { rest } else { line }
}

/// What's between these.
fn between<'a>(line: &'a str, start: &str, end: &str) -> Option<&'a str> {
    line.strip_prefix(start)?.strip_suffix(end).filter(|own| !own.is_empty())
}

fn number(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|own| own.is_ascii_digit())
}

pub fn hear(line: &str, run: &mut Run) -> Said {
    let line = message(line.trim());
    let mut now = own(run.live);
    let said = read(line, &mut now, run);
    if let Ok(Value::Object(now)) = serde_json::to_value(now) {
        run.live.own = now;
    }
    said
}

fn read(line: &str, now: &mut Own, run: &mut Run) -> Said {
    if let Some(id) = between(line, "Got connection SteamID ", "").filter(|id| id.len() == 17 && number(id)) {
        now.lines.push(Line { socket: id.into(), id: format!("Steam_{id}"), ..Default::default() });
    } else if let Some((socket, id)) = between(line, "PlayFab socket with remote ID ", "").and_then(|own| own.split_once(" received local Platform ID ")) {
        if players::is_id(id) {
            now.lines.push(Line { socket: socket.into(), id: id.into(), ..Default::default() });
        }
    } else if let Some((name, own)) = between(line, "Got character ZDOID from ", "").and_then(|own| own.rsplit_once(" : ")) {
        // Someone who died has none until they're back
        let Some((maker, _)) = own.split_once(':').filter(|_| own != "0:0") else { return Said::Nothing };
        if now.lines.iter().any(|own| own.maker == maker) {
            return Said::Nothing;
        }
        let Some(own) = now.lines.iter_mut().find(|own| own.name.is_empty()) else { return Said::Nothing };
        (own.name, own.maker) = (name.into(), maker.into());
        let who = own.clone();
        return joined(&who, now, run);
    } else if let Some(socket) = between(line, "Closing socket ", "") {
        let place = now.lines.iter().position(|own| own.socket == socket);
        return place.map_or(Said::Nothing, |place| {
            let who = now.lines.remove(place);
            left(&who, run)
        });
    } else if let Some(socket) = between(line, "Keep socket for ", ", try to reconnect before timeout") {
        let Some(own) = now.lines.iter_mut().find(|own| own.socket == socket && !own.lost) else { return Said::Nothing };
        own.lost = true;
        let who = own.clone();
        // One without a character starts anew
        now.lines.retain(|own| !own.name.is_empty() || !own.lost);
        return left(&who, run);
    } else if let Some(socket) = between(line, "Resume TX on ", "") {
        let Some(own) = now.lines.iter_mut().find(|own| own.socket == socket && own.lost) else { return Said::Nothing };
        own.lost = false;
        let who = own.clone();
        return joined(&who, now, run);
    } else if let Some(version) = line.strip_prefix("Valheim version: ") {
        let own = version.trim_start_matches(['l', '-']);
        let own = &own[..own.find(|own: char| !own.is_ascii_digit() && own != '.').unwrap_or(own.len())];
        if !own.is_empty() && own != run.its.saved.text(VERSION) {
            return Said::Settled(VERSION, own.into());
        }
    } else if line.starts_with("Session \"") {
        // Its name is between, and can be anything
        let after = |words: &str| line.rsplit_once(words).map(|(_, own)| own);
        if let Some(code) = after("\" registered with join code ").filter(|own| number(own)) {
            now.code = Some(code.into());
        } else if let Some((code, rest)) = after("\" with join code ").and_then(|own| own.split_once(" and IP ")).filter(|(own, _)| number(own)) {
            now.code = Some(code.into());
            // Before it knows its own, it says `IP` where that would be
            let address = rest.split(' ').next().filter(|own| own.rsplit_once(':').is_some_and(|(host, _)| host.parse::<IpAddr>().is_ok()));
            now.address = address.map(String::from).or(now.address.take());
        }
    } else if line.starts_with("World save (5/5) done.") {
        return Said::Saved;
    } else if line == "Game server connected" {
        now.listens = true;
        return ready(now);
    } else if line.starts_with("Loading: Done. Total seconds sin") {
        now.made = true;
        return ready(now);
    } else if line.starts_with("Error bad password:") {
        return Said::Crashed;
    }
    Said::Nothing
}

/// A new world isn't there yet when it begins to listen.
fn ready(now: &Own) -> Said {
    if now.listens && (now.made || !now.makes) { Said::Ready } else { Said::Nothing }
}

fn joined(who: &Line, now: &Own, run: &mut Run) -> Said {
    if let Err(error) = players::note(run.its.folder, &who.name, &who.id, run.past) {
        eprintln!("that {} was on {} isn't written down: {error:#}", who.id, run.its.saved.id);
    }
    // Two can have the same name, which only shows once the second is here
    let all = now.lines.iter().filter(|own| !own.name.is_empty() && !own.lost && own.id != who.id);
    run.live.players = all.map(|own| players::label(run.its.folder, &own.name, &own.id)).collect();
    Said::Joined(players::label(run.its.folder, &who.name, &who.id))
}

fn left(who: &Line, run: &Run) -> Said {
    if who.name.is_empty() || !is_on(who, run) { Said::Nothing } else { Said::Left(players::label(run.its.folder, &who.name, &who.id)) }
}

/// One that was lost is gone already.
fn is_on(who: &Line, run: &Run) -> bool {
    let own = players::label(run.its.folder, &who.name, &who.id);
    run.live.players.contains(&own)
}

pub fn kind(line: &str) -> ConsoleLineType {
    let own = message(line.trim_start());
    let is_error = ["error", "could not parse"].iter().any(|start| {
        let begins = own.get(..start.len()).is_some_and(|own| own.eq_ignore_ascii_case(start));
        begins && !own[start.len()..].starts_with(|next: char| next.is_ascii_alphanumeric() || next == '_')
    });
    if is_error || line.to_ascii_lowercase().contains("exception") { ConsoleLineType::Error } else { ConsoleLineType::Output }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{games::Its, list::Saved};

    /// What these lines mean, one after the other, and who's on then.
    fn hear_all(live: &mut Live, folder: &std::path::Path, lines: &[&str]) -> (Vec<Said>, Vec<String>) {
        let saved: Saved = serde_json::from_value(json!({"id": "v", "name": "V", "game": "valheim", "directory": "", "settings": {}})).unwrap();
        let secrets = Default::default();
        let mut all = Vec::new();
        for line in lines {
            let its = Its { saved: &saved, folder, secrets: &secrets, lang: "en" };
            let said = hear(&format!("12/24/2026 02:26:47: {line}"), &mut Run { its, live, past: false });
            match &said {
                Said::Joined(name) => live.players.push(name.clone()),
                Said::Left(name) => live.players.retain(|own| own != name),
                _ => {}
            }
            all.extend((said != Said::Nothing).then_some(said));
        }
        (all, live.players.clone())
    }

    fn ids(count: usize) -> Vec<String> {
        (1..=count).map(|own| format!("7656119800000000{own}")).collect()
    }

    #[test]
    fn a_new_world_is_ready_once_it_is_made_and_an_old_one_as_soon_as_it_listens() {
        let folder = tempfile::tempdir().unwrap();
        let mut live = Live { own: begins(true), ..Default::default() };
        let done = "Loading: Done. Total seconds sinze ZNet start: 16.2";
        assert_eq!(hear_all(&mut live, folder.path(), &["Game server connected"]).0, [Said::Ready]);
        let mut live = Live { own: begins(false), ..Default::default() };
        let lines = ["Loading: Done, Total time: -4.2", "Game server connected", "Loading: Generating locations", done];
        assert_eq!(hear_all(&mut live, folder.path(), &lines[..3]).0, []);
        assert_eq!(hear_all(&mut live, folder.path(), &lines[3..]).0, [Said::Ready]);
        assert_eq!(hear_all(&mut live, folder.path(), &["Valheim version: l-1.0.32 (network version 36)"]).0, [Said::Settled(VERSION, "1.0.32".into())]);
    }

    #[test]
    fn two_players_with_one_name_keep_their_own_accounts() {
        let folder = tempfile::tempdir().unwrap();
        let (mut live, ids) = (Live::default(), ids(3));
        let connect = |own: usize| format!("Got connection SteamID {}", ids[own]);
        let label = |name: &str, own: usize| format!("{name} (Steam_{})", ids[own]);
        let (said, _) = hear_all(&mut live, folder.path(), &[&connect(0), "Got character ZDOID from Bjorn : -31:1", "Got character ZDOID from Bjorn : 0:0"]);
        assert_eq!(said, [Said::Joined("Bjorn".into())]);
        // They're back after they died, which nobody has to hear
        assert_eq!(hear_all(&mut live, folder.path(), &["Got character ZDOID from Bjorn : -31:7"]).0, []);
        let (said, on) = hear_all(&mut live, folder.path(), &[&connect(1), "Got character ZDOID from Bjorn : 45:1"]);
        assert_eq!(said, [Said::Joined(label("Bjorn", 1))]);
        assert_eq!(on, [label("Bjorn", 0), label("Bjorn", 1)]);
        let (said, _) = hear_all(&mut live, folder.path(), &[&connect(2), "Got character ZDOID from Liv : 9:1", &format!("Closing socket {}", ids[0])]);
        assert_eq!(said, [Said::Joined("Liv".into()), Said::Left(label("Bjorn", 0))]);
        let noted = players::seen(folder.path()).unwrap();
        assert_eq!(noted.iter().map(|own| own.id.as_str()).collect::<Vec<_>>(), ids.iter().map(|id| format!("Steam_{id}")).collect::<Vec<_>>());
    }

    #[test]
    fn with_crossplay_someone_who_was_lost_can_come_back() {
        let folder = tempfile::tempdir().unwrap();
        let mut live = Live::default();
        let lines = [
            "PlayFab socket with remote ID A1 received local Platform ID Xbox_2535",
            "Got character ZDOID from Liv : 9:1",
            "Keep socket for A1, try to reconnect before timeout",
            "Resume TX on A1",
            "Keep socket for A1, try to reconnect before timeout",
            "Closing socket A1",
        ];
        let (said, on) = hear_all(&mut live, folder.path(), &lines);
        let (joined, left) = (|| Said::Joined("Liv".into()), || Said::Left("Liv".into()));
        assert_eq!((said, on.len()), (vec![joined(), left(), joined(), left()], 0));
    }

    #[test]
    fn the_code_to_join_with_is_known_and_no_address_that_is_none() {
        let folder = tempfile::tempdir().unwrap();
        let mut live = Live::default();
        hear_all(&mut live, folder.path(), &["Session \"a \" with join code 1\" registered with join code 335037"]);
        assert_eq!((code(&live), address(&live)), (Some("335037"), None));
        hear_all(&mut live, folder.path(), &["Session \"V\" with join code 335037 and IP IP:24580 is active with 0 player(s)"]);
        assert_eq!(address(&live), None);
        hear_all(&mut live, folder.path(), &["Session \"V\" with join code 335037 and IP 203.0.113.7:2456 is active with 0 player(s)"]);
        assert_eq!((code(&live), address(&live)), (Some("335037"), Some("203.0.113.7:2456")));
        assert_eq!(kind("12/24/2026 02:26:47: Error bad password: too short"), ConsoleLineType::Error);
        assert_eq!(kind("Errors were made"), ConsoleLineType::Output);
    }
}
