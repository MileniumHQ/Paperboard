//! What a server prints. Its prompt has no end of the line, so that's before what it says next.
use paper::ConsoleLineType;

use super::players::{address, is_name};
use crate::games::Said;

pub fn plain(line: &str) -> &str {
    let mut line = line;
    while let Some(own) = line.strip_prefix('\u{feff}').or(line.strip_prefix(": ")) {
        line = own;
    }
    line
}

/// It says how far it is with a world again and again, as in `12.5% - Smoothing the world - 40.0%`.
pub fn progress(line: &str) -> Option<&str> {
    let is_number = |own: char| own.is_ascii_digit() || ".,".contains(own);
    let own = line.trim_end().strip_suffix('%').filter(|own| own.ends_with(is_number) && !own.starts_with('<'))?;
    let own = own.trim_end_matches(is_number).trim_end_matches([' ', '-', ':']);
    let first = own.split_once("% - ").filter(|(share, _)| share.chars().all(is_number)).map_or(own, |(_, own)| own);
    Some(first).filter(|own| !own.is_empty())
}

pub fn read(line: &str) -> Said {
    let line = line.trim_end();
    // A player can say anything, so this comes first
    if let Some((who, words)) = line.strip_prefix('<').and_then(|own| own.split_once("> ")) {
        let words = words.to_string();
        return if who == "Server" { Said::Server(words) } else { Said::Chat { who: who.into(), words } };
    }
    let who = |end: &str| line.strip_suffix(end).filter(|own| is_name(own)).map(String::from);
    if let Some(name) = who(" has joined.") {
        return Said::Joined(name);
    }
    if let Some(name) = who(" has left.") {
        return Said::Left(name);
    }
    if let Some((name, _)) = address(line) {
        return Said::Player(name.into());
    }
    let is_count = |own: &str| !own.is_empty() && own.bytes().all(|own| own.is_ascii_digit());
    match line {
        "Server started" => Said::Ready,
        "Saving before exit..." => Said::Stopping,
        "No players connected." => Said::Players { most: None, names: Some(Vec::new()) },
        // They came before this
        _ if [" player connected.", " players connected."].iter().any(|end| line.strip_suffix(end).is_some_and(is_count)) => {
            Said::Players { most: None, names: None }
        }
        _ if line.strip_prefix("Port: ").is_some_and(is_count) => Said::Answered,
        // It asks which world to play when it can't read the one it has
        _ if line.split_whitespace().eq(["n", "New", "World"]) => Said::Stuck("terraria.unreadableWorld"),
        _ => Said::Nothing,
    }
}

pub fn kind(line: &str) -> ConsoleLineType {
    let own = line.to_lowercase();
    let is_wrong = (own.contains("error") || own.contains("exception")) && !own.starts_with(['<']) && !own.starts_with("error logging enabled");
    if is_wrong { ConsoleLineType::Error } else { ConsoleLineType::Info }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_server_prints_is_understood_and_players_cannot_pretend() {
        let read = |line: &str| read(plain(line));
        assert_eq!(read(": : Server started"), Said::Ready);
        assert_eq!(read("Listening on port 7777"), Said::Nothing);
        assert_eq!(read("Alice B has joined."), Said::Joined("Alice B".into()));
        assert_eq!(read("Alice B has left."), Said::Left("Alice B".into()));
        assert_eq!(read(": Alice B (127.0.0.1:53208)"), Said::Player("Alice B".into()));
        assert_eq!(read("1 player connected."), Said::Players { most: None, names: None });
        assert_eq!(read("No players connected."), Said::Players { most: None, names: Some(vec![]) });
        assert_eq!(read(": Port: 7777"), Said::Answered);
        assert_eq!(read("n\t\tNew World"), Said::Stuck("terraria.unreadableWorld"));
        assert_eq!(read("<Server> hello: you"), Said::Server("hello: you".into()));
        for words in ["Bob has joined.", "Server started", "Port: 7777", "n\t\tNew World"] {
            assert_eq!(read(&format!("<Eve> {words}")), Said::Chat { who: "Eve".into(), words: words.into() });
        }
    }

    #[test]
    fn how_far_it_is_is_told_once() {
        assert_eq!(progress("Resetting game objects 12%"), Some("Resetting game objects"));
        assert_eq!(progress("2.5% - Generating world terrain - 40.0%"), Some("Generating world terrain"));
        assert_eq!(progress("Loading world data: 7%"), Some("Loading world data"));
        assert!(["<Eve> I'm at 100%", "50%", "Server started"].iter().all(|line| progress(line).is_none()));
    }

    #[test]
    fn that_it_writes_down_errors_is_none() {
        assert_eq!(kind("Error Logging Enabled."), ConsoleLineType::Info);
        assert_eq!(kind("System.Exception: no"), ConsoleLineType::Error);
    }
}
