//! The lists of players of a server before 1.7.6. They're text with a name in each line, and nothing that says which
//! account that is. The game itself brings them over to what it has since then, but never back.
use std::{fs, path::Path};

use anyhow::{Context, Result};
use serde_json::{Map, Value};

use super::{
    launch::{numbers, week},
    pumpkin,
};

type Entry = Map<String, Value>;

/// What each is called since then, and was before. Those of bans come last.
const FILES: [(&str, &str); 4] =
    [("whitelist.json", "white-list.txt"), ("ops.json", "ops.txt"), ("banned-players.json", "banned-players.txt"), ("banned-ips.json", "banned-ips.txt")];
/// What the files of bans begin with since 1.3. Before that, all of a line is the name.
const HEAD: &str = "# victim name | ban date | banned by | banned until | reason\n\n";
/// The snapshots of this week were the first without them.
const LAST_WEEK: u32 = 1410;

/// Whether a server of this version has them.
fn has(version: &str) -> bool {
    week(version).map_or_else(|| numbers(version).is_some_and(|own| own < [1, 7, 6]), |(week, _)| week < LAST_WEEK)
}

/// What one is called here, when a server in this folder has them. `settle` makes all of them for one that does.
pub fn old(folder: &Path, file: &str) -> Option<&'static str> {
    FILES.iter().find(|(new, _)| *new == file).map(|(_, old)| *old).filter(|old| folder.join(old).is_file())
}

/// Whom a line is about: the name, then when, by whom and until when they were banned, and why.
pub fn read(text: &str) -> Vec<Entry> {
    let lines = text.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#'));
    let read = |line: &str| {
        let mut parts = line.splitn(5, '|').map(str::trim);
        ["name", "created", "source", "expires", "reason"].into_iter().filter_map(|key| Some((key.into(), parts.next()?.into()))).collect()
    };
    lines.map(read).collect()
}

fn write(file: &str, all: &[Entry], with_why: bool) -> String {
    let is_ban = file.starts_with("banned");
    let line = |own: &Entry| {
        let text = |key: &str, usual: &str| own.get(key).and_then(Value::as_str).unwrap_or(usual).replace(['|', '\n', '\r'], " ");
        let name = if own.contains_key("ip") { text("ip", "") } else { text("name", "") };
        if !is_ban || !with_why {
            return name + "\n";
        }
        let until = text("expires", "forever");
        let until = if until == "forever" { "Forever" } else { &until };
        // One with no date in it is as good as one from now
        let [created, source, why] = [("created", ""), ("source", "Server"), ("reason", "Banned by an operator.")].map(|(key, usual)| text(key, usual));
        format!("{name}|{created}|{source}|{until}|{why}\n")
    };
    let head = if is_ban && with_why { HEAD } else { "" };
    all.iter().map(line).fold(head.to_string(), |all, own| all + &own)
}

/// Sets one of them, which is `old`.
pub fn save(folder: &Path, old: &str, all: &[Entry]) -> Result<()> {
    let path = folder.join(old);
    let with_why = super::read(&path)?.is_some_and(|own| own.starts_with(b"#"));
    let new = path.with_extension("new");
    fs::write(&new, write(old, all, with_why)).and_then(|()| fs::rename(&new, &path)).with_context(|| old.to_string())
}

/// Has the lists of a server the way that this version reads them, in the folder where it's `made`. Returns those that
/// it has no use for anymore.
pub fn settle(folder: &Path, made: &Path, version: &str) -> Result<Vec<String>> {
    if !has(version) {
        return Ok(Vec::new());
    }
    let with_why = numbers(version).is_some_and(|own| own >= [1, 3, 0]);
    let mut gone = Vec::new();
    for (new, old) in FILES {
        let newer = super::read(&pumpkin::list(folder, new))?;
        gone.extend(newer.is_some().then(|| new.to_string()));
        let all = match super::read(&folder.join(old))? {
            Some(own) => {
                // Those of one before 1.3 would have all that's in a line for a name
                let has_why = own.starts_with(b"#");
                if !old.starts_with("banned") || has_why == with_why {
                    continue;
                }
                read(&String::from_utf8_lossy(&own))
            }
            None => newer.map(|own| serde_json::from_slice(&own)).transpose().with_context(|| new.to_string())?.unwrap_or_default(),
        };
        fs::write(made.join(old), write(old, &all, with_why)).with_context(|| old.to_string())?;
    }
    Ok(gone)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_go_along_to_a_version_that_has_them_as_text() {
        let folder = tempfile::tempdir().unwrap();
        let (folder, text) = (folder.path(), |file: &str| fs::read_to_string(folder.path().join(file)).unwrap());
        fs::write(folder.join("ops.json"), r#"[{"uuid": "a", "name": "Ash", "level": 4}]"#).unwrap();
        let ban = r#"[{"name": "Bee", "created": "2026-12-31 15:56:55 -0800", "source": "Ash", "expires": "forever", "reason": "Rude | loud"}]"#;
        fs::write(folder.join("banned-players.json"), ban).unwrap();
        fs::write(folder.join("banned-ips.json"), r#"[{"ip": "10.0.0.1"}]"#).unwrap();
        assert_eq!(settle(folder, folder, "1.7.6").unwrap(), [""; 0]);
        assert_eq!(old(folder, "ops.json"), None);

        assert_eq!(settle(folder, folder, "14w08a").unwrap(), ["ops.json", "banned-players.json", "banned-ips.json"]);
        assert_eq!((old(folder, "ops.json"), old(folder, "whitelist.json")), (Some("ops.txt"), Some("white-list.txt")));
        assert_eq!((text("ops.txt").as_str(), text("white-list.txt").as_str()), ("Ash\n", ""));
        let all = text("banned-players.txt");
        assert_eq!(all, format!("{HEAD}Bee|2026-12-31 15:56:55 -0800|Ash|Forever|Rude   loud\n"));
        assert_eq!((read(&all)[0]["name"].as_str(), read(&all)[0]["reason"].as_str()), (Some("Bee"), Some("Rude   loud")));
        assert!(text("banned-ips.txt").contains("10.0.0.1|"));

        // What someone changed since then stays
        fs::write(folder.join("ops.txt"), "cam\n").unwrap();
        settle(folder, folder, "1.2.5").unwrap();
        assert_eq!((text("ops.txt").as_str(), text("banned-players.txt").as_str()), ("cam\n", "Bee\n"));
        save(folder, "banned-players.txt", &read("Bee\nDan")).unwrap();
        assert_eq!(text("banned-players.txt"), "Bee\nDan\n");
    }
}
