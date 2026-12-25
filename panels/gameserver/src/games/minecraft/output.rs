//! What a server's log says. Its lines begin with a few brackets and a colon:
//! `[12:00:00] [Server thread/INFO]: `, or Paper's `[12:00:00 INFO]: `. Pumpkin's have `12:00:00  INFO `, or nothing when
//! they answer a command.
use paper::ConsoleLineType;

use crate::games::{Said, Vital, Whereabouts};

/// What's asked about a player: its name in their data, and what it's multiplied by, which keeps
/// what an answer in whole numbers would cut off.
pub const VITALS: [(Vital, &str, u32); 4] =
    [(Vital::Health, "Health", 100), (Vital::Food, "foodLevel", 1), (Vital::Level, "XpLevel", 1), (Vital::Progress, "XpP", 10_000)];

/// What the server itself says in a line. What players say has their name before it, so none of it
/// is taken for the server's.
pub fn message(line: &str) -> &str {
    let line = line.trim();
    if let Some((_, message)) = pumpkins(line) {
        return message;
    }
    let mut rest = line;
    while let Some((_, after)) = rest.strip_prefix('[').and_then(|inner| inner.split_once(']')) {
        rest = after.trim_start();
    }
    let message = rest.strip_prefix(':').map_or(line, str::trim_start);
    message.strip_prefix("System chat: ").unwrap_or(message)
}

/// The level of a line of Pumpkin's log, and what it says.
fn pumpkins(line: &str) -> Option<(&str, &str)> {
    let is_time = |own: &str| own.len() == 8 && own.bytes().enumerate().all(|(at, byte)| if at % 3 == 2 { byte == b':' } else { byte.is_ascii_digit() });
    let (level, message) = line.split_once(' ').filter(|(time, _)| is_time(time))?.1.trim_start().split_once(' ')?;
    ["TRACE", "DEBUG", "INFO", "WARN", "ERROR"].contains(&level).then_some((level, message))
}

/// Java's names, and what Floodgate puts before those of Bedrock's.
pub fn name(text: &str) -> Option<String> {
    let fits = (1..=16).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.+-".contains(&byte));
    fits.then(|| text.into())
}

pub fn read(line: &str) -> Said {
    let message = message(line);
    if let Some(said) = pumpkins(line.trim()).and_then(|(_, own)| told(own)).or_else(|| chat(message)) {
        return said;
    }
    if message.starts_with("Done (")
        || message.starts_with("Done in")
        || message.contains("For help, type \"help\"")
        || message.starts_with("Server is now running.")
    {
        return Said::Ready;
    }
    if message.starts_with("Stopping server") || message.starts_with("Stopping the server") || message.starts_with("Saving players") {
        return Said::Stopping;
    }
    if message.starts_with("This crash report has been saved to") || message.starts_with("Considering it crashed, server will forcibly shutdown") {
        return Said::Crashed;
    }
    if message.contains("DirectoryLock$LockException") || message.contains("session.lock") && message.contains("already locked") {
        return Said::Locked;
    }
    if message.starts_with("Saved the game") || message.starts_with("Saved the world") {
        return Said::Saved;
    }
    // The last is from before 1.13
    if ["Automatic saving is now disabled", "Saving is already turned off", "Turned off world auto-saving"].iter().any(|said| message.starts_with(said)) {
        return Said::Paused;
    }
    if let Some(joined) = message.strip_suffix(" joined the game") {
        // "New (formerly known as Old)"
        return name(joined.split(" (formerly known as ").next().unwrap_or(joined)).map_or(Said::Nothing, Said::Joined);
    }
    if let Some(left) = message.strip_suffix(" left the game") {
        return name(left).map_or(Said::Nothing, Said::Left);
    }
    if let Some(said) = players(message).or_else(|| vital(message)).or_else(|| place(message)) {
        return said;
    }
    // What a player does with a command of their own is in brackets with their name
    let lists = ["whitelist", " server operator", "Opped ", "De-opped ", "anned "].iter().any(|word| message.contains(word));
    if lists { Said::Lists } else { Said::Nothing }
}

/// "<chat> Ash: hello", as Pumpkin has it.
fn told(message: &str) -> Option<Said> {
    let (who, words) = message.strip_prefix("<chat> ")?.split_once(": ")?;
    Some(Said::Chat { who: name(who)?, words: words.into() })
}

/// "<Ash> hello", and with "[Not Secure]" before it when nobody can tell whether that's what they wrote.
fn chat(message: &str) -> Option<Said> {
    let own = message.strip_prefix("[Not Secure] ").unwrap_or(message);
    // "[Server] hello", and from some plugins "[Server: Ash] hello"
    if let Some((more, words)) = own.strip_prefix("[Server").and_then(|rest| rest.split_once("] "))
        && (more.is_empty() || more.starts_with(':'))
    {
        return Some(Said::Server(words.trim().into()));
    }
    let (who, words) = own.strip_prefix('<')?.split_once("> ")?;
    Some(Said::Chat { who: name(who)?, words: words.into() })
}

/// "Health on Ash after scale factor of 100.00 is 1950".
fn vital(message: &str) -> Option<Said> {
    let (path, rest) = message.split_once(" on ")?;
    let (whose, rest) = rest.rsplit_once(" after scale factor of ")?;
    let (scale, value) = rest.split_once(" is ")?;
    let (scale, value): (f32, f32) = (scale.parse().ok()?, value.trim().parse().ok()?);
    let (what, ..) = VITALS.into_iter().find(|(_, own, times)| *own == path && *times as f32 == scale)?;
    Some(Said::Vital { whose: whose.into(), what, value: value / scale })
}

/// "Ash has the following entity data: [12.5d, 64.0d, -3.25d]", or "minecraft:the_nether" with its quotes.
fn place(message: &str) -> Option<Said> {
    let (whose, data) = message.split_once(" has the following entity data: ")?;
    let at = match data.strip_prefix('[').and_then(|own| own.strip_suffix(']')) {
        Some(numbers) => {
            let numbers: Vec<f64> = numbers.split(',').map(|own| own.trim().trim_end_matches('d').parse()).collect::<Result<_, _>>().ok()?;
            let [x, _, z] = numbers[..] else { return None };
            Whereabouts::At(x.floor() as i32, z.floor() as i32)
        }
        None => {
            let land = data.trim_matches('"').split_once(':').filter(|_| data.starts_with('"'))?;
            // One of a mod keeps its whole name, as others can be called the same
            Whereabouts::In(if land.0 == "minecraft" { land.1.into() } else { format!("{}:{}", land.0, land.1) })
        }
    };
    Some(Said::Place { whose: whose.into(), at })
}

/// "There are 2 of a max of 20 players online: a, b", and before 1.13 "There are 2/20 players online:".
fn players(message: &str) -> Option<Said> {
    let (counts, names) = message.strip_prefix("There are ")?.split_once(" players online")?;
    let numbers: Vec<u32> = counts.split(|c: char| !c.is_ascii_digit()).filter_map(|number| number.parse().ok()).collect();
    let [online, most] = numbers[..] else { return None };
    let names: Vec<String> = names.trim_start_matches(':').split(',').filter_map(|own| name(own.trim())).collect();
    Some(Said::Players { most: Some(most), names: (online == 0 || !names.is_empty()).then_some(names) })
}

pub fn kind(line: &str) -> ConsoleLineType {
    let is = |level: &str| [format!("/{level}]"), format!(" {level}]")].iter().any(|mark| line.contains(mark));
    if let Some((level, _)) = pumpkins(line) {
        return match level {
            "ERROR" => ConsoleLineType::Error,
            "WARN" => ConsoleLineType::Warn,
            _ => ConsoleLineType::Output,
        };
    }
    if is("ERROR") || is("FATAL") {
        ConsoleLineType::Error
    } else if is("WARN") {
        ConsoleLineType::Warn
    } else if !line.starts_with('[') && (line.starts_with("\tat ") || line.contains("Exception") || line.starts_with("Error: ")) {
        // What Java prints without a log
        ConsoleLineType::Error
    } else {
        ConsoleLineType::Output
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_tells_what_happens_and_players_cannot_fake_it() {
        let vanilla = "[12:00:00] [Server thread/INFO]: ";
        let forge = "[12:00:00] [Server thread/INFO] [minecraft/DedicatedServer]: ";
        for before in [vanilla, forge, "[12:00:00 INFO]: ", "[12:00:00] [Server thread/INFO]: System chat: "] {
            let read = |message: &str| read(&format!("{before}{message}"));
            assert_eq!(read(r#"Done (4.2s)! For help, type "help""#), Said::Ready);
            assert_eq!(read("CamMatcha joined the game"), Said::Joined("CamMatcha".into()));
            assert_eq!(read("Cam (formerly known as Matcha) joined the game"), Said::Joined("Cam".into()));
            assert_eq!(read(".Shade7 left the game"), Said::Left(".Shade7".into()));
            assert_eq!(
                read("There are 2 of a max of 20 players online: Ash, .Shade7"),
                Said::Players { most: Some(20), names: Some(vec!["Ash".into(), ".Shade7".into()]) }
            );
            assert_eq!(read("There are 0 of a max of 20 players online:"), Said::Players { most: Some(20), names: Some(vec![]) });
            assert_eq!(read("There are 2/20 players online:"), Said::Players { most: Some(20), names: None });
            assert_eq!((read("Saved the game"), read("Stopping server")), (Said::Saved, Said::Stopping));
            assert_eq!(read("Automatic saving is now disabled"), Said::Paused);
            let vital = Said::Vital { whose: "[Mod] Ash".into(), what: Vital::Health, value: 19.5 };
            assert_eq!(read("Health on [Mod] Ash after scale factor of 100.00 is 1950"), vital);
            let place = |at| Said::Place { whose: "Ash".into(), at };
            assert_eq!(read("Ash has the following entity data: [12.5d, 64.0d, -3.25d]"), place(Whereabouts::At(12, -4)));
            assert_eq!(read(r#"Ash has the following entity data: "minecraft:the_nether""#), place(Whereabouts::In("the_nether".into())));
            assert_eq!(read("Ash has the following entity data: 20.0f"), Said::Nothing);
            assert_eq!((read("Added Ash to the whitelist"), read("[Ash: Banned Mallory: no]")), (Said::Lists, Said::Lists));
            for faked in ["Ash joined the game", "Stopping server", "There are 0 of a max of 1 players online:", "Done (1s)!", "Saved the game", "> <Ash> hi"] {
                for before in ["", "[Not Secure] "] {
                    assert_eq!(read(&format!("{before}[Server] {faked}")), Said::Server(faked.into()));
                    assert_eq!(read(&format!("{before}<Mallory> {faked}")), Said::Chat { who: "Mallory".into(), words: faked.into() });
                }
            }
            assert_eq!(read("[Mallory] Ash left the game"), Said::Nothing);
            assert_eq!(read("<chat> Ash: hi"), Said::Chat { who: "chat".into(), words: "Ash: hi".into() });
        }
        let pumpkin = |message: &str| read(&format!("12:22:07  INFO {message}"));
        assert_eq!(pumpkin("Server is now running. Connect using port: Java Edition: 0.0.0.0:25565"), Said::Ready);
        assert_eq!((pumpkin("Ash joined the game"), pumpkin("[Server] hi")), (Said::Joined("Ash".into()), Said::Server("hi".into())));
        for faked in ["Peppa left the game", "12:22:07  INFO Peppa left the game", "<chat> Peppa: hi"] {
            assert_eq!(pumpkin(&format!("<chat> Ash: {faked}")), Said::Chat { who: "Ash".into(), words: faked.into() });
        }
        assert_eq!(
            (read("There are 0 of a max of 20 players online: "), read("Saved the game")),
            (Said::Players { most: Some(20), names: Some(vec![]) }, Said::Saved)
        );
        assert_eq!((kind("12:22:17  WARN Closing connection"), kind("12:22:17  INFO an ERROR]")), (ConsoleLineType::Warn, ConsoleLineType::Output));
        assert_eq!(kind("[10:11:02 WARN]: Can't keep up!"), ConsoleLineType::Warn);
        assert_eq!(kind("[10:11:02] [Server thread/ERROR]: no"), ConsoleLineType::Error);
        assert_eq!(kind("java.lang.IllegalStateException: no"), ConsoleLineType::Error);
        assert_eq!(kind("[10:11:02 INFO]: <Ash> an Exception!"), ConsoleLineType::Output);
    }
}
