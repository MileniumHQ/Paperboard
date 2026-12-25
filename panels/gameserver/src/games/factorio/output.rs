//! What a server prints. Most of it begins with the seconds since it started, and what happens in the game with the
//! date and time.
use paper::ConsoleLineType;

use super::players::is_name;
use crate::games::Said;

/// Without the numbers and dates that it begins with.
fn message(line: &str) -> &str {
    line.trim_start().trim_start_matches(|own: char| own.is_ascii_digit() || " -:.".contains(own))
}

/// And without the part of the program that says it, as in `Info AppManager.cpp:424: `.
fn told(line: &str) -> &str {
    let own = message(line);
    own.strip_prefix("Info ").and_then(|own| own.split_once(": ")).filter(|(part, _)| part.contains(".cpp:")).map_or(own, |(_, told)| told)
}

pub fn read(line: &str) -> Said {
    let line = line.trim_end();
    // A player can say anything, so this comes first
    if let Some((_, said)) = line.split_once(" [CHAT] ").filter(|(before, _)| message(before).is_empty()) {
        return match said.split_once(": ") {
            Some(("<server>", words)) => Said::Server(words.into()),
            Some((who, words)) => Said::Chat { who: who.into(), words: words.into() },
            None => Said::Nothing,
        };
    }
    if let Some(name) = line.strip_prefix("  ").and_then(|own| own.strip_suffix(" (online)")).filter(|own| is_name(own)) {
        return Said::Player(name.into());
    }
    if line.starts_with("Online players (") {
        return Said::Players { most: None, names: Some(Vec::new()) };
    }
    let own = told(line);
    let who = |start: &str, end: &str| own.strip_prefix(start)?.strip_suffix(end).filter(|own| is_name(own)).map(String::from);
    if let Some(name) = who("[JOIN] ", " joined the game") {
        return Said::Joined(name);
    }
    if let Some(name) = who("[LEAVE] ", " left the game") {
        return Said::Left(name);
    }
    if own.contains("changing state from(CreatingGame) to(InGame)") {
        return Said::Ready;
    }
    match own {
        _ if own.starts_with("Quitting: ") => Said::Stopping,
        "Saving the map" => Said::Paused,
        "Saving finished" => Said::Saved,
        _ if own.starts_with("[PROMOTE] ") || own.starts_with("[DEMOTE] ") || own.starts_with("[BAN] ") || own.starts_with("[UNBANNED] ") => Said::Lists,
        _ if own.ends_with(" to the whitelist.") || own.ends_with(" from the whitelist.") => Said::Lists,
        _ => Said::Nothing,
    }
}

pub fn kind(line: &str) -> ConsoleLineType {
    let own = message(line);
    if own.starts_with("Error ") {
        ConsoleLineType::Error
    } else if own.starts_with("Warning ") {
        ConsoleLineType::Warn
    } else {
        ConsoleLineType::Info
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_server_prints_is_understood_and_players_cannot_pretend() {
        let state = "   0.615 Info ServerMultiplayerManager.cpp:809: updateTick(0) changing state from(CreatingGame) to(InGame)";
        assert_eq!(read(state), Said::Ready);
        assert_eq!(read("   4.993 Quitting: remote-quit."), Said::Stopping);
        assert_eq!(read("  46.826 Info AppManagerStates.cpp:2131: Saving finished"), Said::Saved);
        assert_eq!(read("Added alice to the whitelist."), Said::Lists);
        assert_eq!(read("Online players (1):"), Said::Players { most: None, names: Some(vec![]) });
        assert_eq!(read("  alice (online)"), Said::Player("alice".into()));
        assert_eq!(read("2026-12-24 03:08:39 [JOIN] alice joined the game"), Said::Joined("alice".into()));
        assert_eq!(read("2026-12-24 03:08:39 [LEAVE] alice left the game"), Said::Left("alice".into()));
        assert_eq!(read("2026-12-24 03:08:39 [CHAT] <server>: hello: you"), Said::Server("hello: you".into()));
        for words in ["[JOIN] bob joined the game", "changing state from(CreatingGame) to(InGame)", "Saving finished"] {
            assert_eq!(read(&format!("2026-12-24 03:08:39 [CHAT] eve: {words}")), Said::Chat { who: "eve".into(), words: words.into() });
        }
        assert_eq!(kind("   2.993 Error InterruptibleStdioStream.cpp:72: Got EOF on stdin; closing"), ConsoleLineType::Error);
    }
}
