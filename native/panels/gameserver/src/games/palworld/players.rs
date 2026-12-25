//! Whom a server knows. It keeps those it banned in a file of its own, with something in each line that only it can
//! make. So nobody is banned but by a server that runs.
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};

use super::{SAVED, rest};
use crate::{
    WORDS,
    games::{Endpoints, Its, Pending, Plain, Players, accounts::Book, steam},
    words::{Naming, Order, Player, Who},
};

pub static BOOK: Book = Book { file: "palworld-players.json", id: "userId", shared: "players.shared" };

pub struct Palworld;

/// Whether this is an account, such as `steam_76561198000000001`.
pub fn is_id(text: &str) -> bool {
    (1..=64).contains(&text.len()) && text.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'_' || own == b'-')
}

fn banned(folder: &Path) -> Result<Vec<String>> {
    let path = folder.join(SAVED).join("SaveGames/banlist.txt");
    let text = match fs::read_to_string(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        text => text.with_context(|| path.display().to_string())?,
    };
    Ok(text.lines().filter_map(|own| own.split(',').next()).map(str::trim).filter(|own| !own.is_empty()).map(String::from).collect())
}

fn all(folder: &Path) -> Result<Vec<Player>> {
    BOOK.players(folder, banned(folder)?.into_iter().map(|id| (id, String::new(), String::new())).collect())
}

impl Players for Palworld {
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
        let (what, who) = match order {
            Order::Kick { who, .. } => (rest::KICK, who),
            Order::Ban { who, .. } => (rest::BAN, who),
            Order::Pardon(who) => (rest::UNBAN, who),
            _ => bail!("this game can't do that"),
        };
        let id = if who.id.is_empty() { BOOK.account(&all(its.folder)?, &who.name, its.lang)? } else { Some(who.id.clone()) };
        let id = id.filter(|own| is_id(own)).with_context(|| WORDS.get(its.lang, "players.noneNamed", &[("name", &who.name)]))?;
        Ok(Some(format!("{what} {id}")))
    }

    fn answer(&self, _order: &Order, _line: &str) -> Option<Result<(), String>> {
        None
    }

    /// It says itself how that went.
    fn is_so(&self, _folder: &Path, _order: &Order) -> Result<bool> {
        Ok(false)
    }

    fn apply(&self, _folder: &Path, _order: &Order, lang: &str) -> Result<()> {
        bail!(WORDS.get(lang, "players.palworld.needsServer", &[]))
    }

    fn face(&self, id: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        steam::face(id, endpoints)
    }
}
