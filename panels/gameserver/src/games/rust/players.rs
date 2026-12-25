//! Whom a server knows. It keeps those it banned in mind, and writes them down when it's told to. So nobody is banned
//! but by a server that runs.
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};

use super::{IDENTITY, SERVER, rcon};
use crate::{
    WORDS,
    games::{Endpoints, Its, Pending, Plain, Players, accounts::Book, steam},
    words::{Naming, Order, Player, Who},
};

pub static BOOK: Book = Book { file: "rust-players.json", id: "steamId", shared: "players.shared" };

pub struct Rust;

/// An account on Steam, what it's called where it was banned, and why.
pub type Ban = (String, String, String);

pub fn is_id(text: &str) -> bool {
    text.len() == 17 && text.starts_with("7656119") && text.bytes().all(|own| own.is_ascii_digit())
}

/// Those in the lines that each have this before an account, as in `1 76561198000000001 "Name" "Why" -1`.
pub fn bans(text: &str, starts: impl Fn(&str) -> bool) -> Vec<Ban> {
    let one = |line: &str| {
        let (start, rest) = line.trim().trim_start_matches('\u{feff}').split_once(' ')?;
        let (id, rest) = rest.split_once(' ')?;
        let (name, rest) = rest.strip_prefix('"')?.split_once("\" \"")?;
        let (why, _) = rest.rsplit_once('"')?;
        (starts(start) && is_id(id)).then(|| (id.into(), name.into(), why.into()))
    };
    text.lines().filter_map(one).collect()
}

/// Those that it wrote down.
pub fn banned(folder: &Path) -> Result<Vec<Ban>> {
    let path = folder.join(SERVER).join(IDENTITY).join("cfg/bans.cfg");
    match fs::read_to_string(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        text => Ok(bans(&text.with_context(|| path.display().to_string())?, |own| own == "banid")),
    }
}

fn all(folder: &Path) -> Result<Vec<Player>> {
    BOOK.players(folder, banned(folder)?)
}

impl Players for Rust {
    fn plain(&self) -> Option<Plain> {
        Some(Plain { gives: &[] })
    }

    fn needs_server(&self) -> bool {
        true
    }

    fn is_name(&self, name: &str) -> bool {
        !name.is_empty() && !name.contains(char::is_control)
    }

    fn is_account(&self, name: &str, _naming: Option<&Naming>) -> bool {
        is_id(name)
    }

    fn read(&self, folder: &Path, _online: &[String], _naming: Option<&Naming>) -> Result<Vec<Player>> {
        all(folder)
    }

    fn find(&self, folder: PathBuf, name: String, _naming: Option<Naming>, _endpoints: Endpoints, lang: String) -> Pending<Who> {
        Box::pin(async move { Ok(Who { id: BOOK.account(&all(&folder)?, &name, &lang)?.unwrap_or_default(), name }) })
    }

    /// It's told their account, as names are nobody's own.
    fn command(&self, its: &Its, order: &Order, _naming: Option<&Naming>) -> Result<Option<String>> {
        let (Order::Kick { who, .. } | Order::Ban { who, .. } | Order::Pardon(who)) = order else { bail!("this game can't do that") };
        let id = if who.id.is_empty() { BOOK.account(&all(its.folder)?, &who.name, its.lang)? } else { Some(who.id.clone()) };
        let id = id.filter(|own| is_id(own)).with_context(|| WORDS.get(its.lang, "players.noneNamed", &[("name", &who.name)]))?;
        Ok(Some(match order {
            Order::Kick { why, .. } => format!("{} {id} {}", rcon::KICK, quoted(why)),
            Order::Ban { why, .. } => {
                // Without what tells them from others with their name
                let name = who.name.strip_suffix(&format!(" ({id})")).unwrap_or(&who.name);
                format!("{} {id} {} {}", rcon::BAN, quoted(name), quoted(why))
            }
            _ => format!("{} {id}", rcon::UNBAN),
        }))
    }

    fn answer(&self, _order: &Order, _line: &str) -> Option<Result<(), String>> {
        None
    }

    /// It says itself how that went.
    fn is_so(&self, _folder: &Path, _order: &Order) -> Result<bool> {
        Ok(false)
    }

    fn apply(&self, _folder: &Path, _order: &Order, lang: &str) -> Result<()> {
        bail!(WORDS.get(lang, "players.rust.needsServer", &[]))
    }

    fn face(&self, id: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        steam::face(id, endpoints)
    }
}

/// As one value. A player can have anything in their name.
fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace(['"', '\\'], "").replace(char::is_control, ""))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_cannot_be_more_than_a_name() {
        assert_eq!(quoted("Eve\" \"x\"\\\n; quit"), "\"Eve x; quit\"");
        let list = "1 76561198000000001 \"Eve \"E\" X\" \"for \"x\"\" -1\n2 76561198000000002 \"\" \"\" 1798173868\n3 1234 \"a\" \"b\" -1\n";
        let own = |id: &str, name: &str, why: &str| (id.to_string(), name.to_string(), why.to_string());
        let wanted = [own("76561198000000001", "Eve \"E\" X", "for \"x\""), own("76561198000000002", "", "")];
        assert_eq!(bans(list, |own| own.parse::<u32>().is_ok()), wanted);
        assert_eq!(bans("\u{feff}banid 76561198000000002 \"\" \"\" 1798173868\r\n", |own| own == "banid"), wanted[1..]);
        assert!(bans(list, |own| own == "banid").is_empty());
    }
}
