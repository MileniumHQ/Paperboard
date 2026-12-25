//! What a server prints. Most that there is to know of it is only in its API.
use paper::ConsoleLineType;
use serde_json::json;

use super::VERSION;
use crate::games::Said;

/// `[2026-12-24 18:03:11] ` is before what's said in the game.
fn chat(line: &str) -> Option<&str> {
    let (at, own) = line.strip_prefix('[')?.split_once("] [CHAT] ")?;
    let is_time = at.len() == 19 && at.bytes().all(|own| own.is_ascii_digit() || b"-: ".contains(&own));
    is_time.then_some(own)
}

/// `on` are those who play, as a name can have anything in it.
pub fn hear(line: &str, on: &[String]) -> Said {
    // It writes down everything that it's asked, with nothing after it
    if line.contains("[LOG] REST accessed endpoint ") {
        return Said::Unsaid;
    }
    if let Some(own) = chat(line) {
        // One who shares a name is called by their account too
        let names = on.iter().flat_map(|own| [Some(own.as_str()), own.rsplit_once(" (").map(|(name, _)| name)]).flatten();
        let words = |name: &str| own.strip_prefix('<')?.strip_prefix(name)?.strip_prefix("> ").map(|words| (name.to_string(), words.to_string()));
        let said = names.filter_map(words).max_by_key(|(name, _)| name.len());
        let said = said.or_else(|| own.strip_prefix('<')?.split_once("> ").map(|(name, words)| (name.into(), words.into())));
        return said.map_or(Said::Nothing, |(who, words)| Said::Chat { who, words });
    }
    let version = line.strip_prefix("Game version is v").map(|own| own.split(|own: char| !own.is_ascii_digit() && own != '.').next().unwrap_or_default());
    version.filter(|own| !own.is_empty()).map_or(Said::Nothing, |own| Said::Settled(VERSION, json!(own)))
}

pub fn kind(line: &str) -> ConsoleLineType {
    let own = line.to_lowercase();
    let fails = || own.match_indices("fail").any(|(at, _)| !own[..at].ends_with(|own: char| own.is_alphanumeric() || own == '_'));
    let is_wrong = chat(line).is_none() && (own.contains("error") || own.contains("exception") || fails());
    if is_wrong { ConsoleLineType::Error } else { ConsoleLineType::Info }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_players_say_is_theirs() {
        let on = ["Eve".to_string(), "Eve> x".into(), "Bob (steam_1)".into()];
        let chat = |line: &str| match hear(&format!("[2026-12-24 18:03:11] [CHAT] {line}"), &on) {
            Said::Chat { who, words } => (who, words),
            other => panic!("{other:?}"),
        };
        for (line, who, words) in
            [("<Eve> hi", "Eve", "hi"), ("<Eve> x> hi", "Eve> x", "hi"), ("<Bob> <Eve> no", "Bob", "<Eve> no"), ("<New> a> b", "New", "a> b")]
        {
            assert_eq!(chat(line), (who.to_string(), words.to_string()));
        }
        assert_eq!(hear("Game version is v1.1.1.106792", &on), Said::Settled(VERSION, json!("1.1.1.106792")));
        assert_eq!(hear("[2026-12-24 18:03:11] [LOG] REST accessed endpoint /v1/api/info OK", &on), Said::Unsaid);
        assert_eq!(kind("[2026-12-24 18:03:11] [CHAT] <Eve> an error"), ConsoleLineType::Info);
        assert_eq!(kind("it Failed to load"), ConsoleLineType::Error);
    }
}
