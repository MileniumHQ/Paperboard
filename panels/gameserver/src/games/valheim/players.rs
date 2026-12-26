//! Whom a server knows. Its lists are files with someone in each line, which it reads again every few seconds.
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail};
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::task::spawn_blocking;

use super::SAVE;
use crate::{
    WORDS,
    games::{Endpoints, Gift, Its, Pending, Plain, Players, steam},
    words::{Naming, Order, Player, Who},
};

/// The admins, those who are banned, and who may join once there's anyone in it. With what the game writes first.
const LISTS: [(&str, &str); 3] = [
    ("adminlist.txt", "// List admin players ID  ONE per line"),
    ("bannedlist.txt", "// List banned players ID  ONE per line"),
    ("permittedlist.txt", "// List permitted players ID ONE per line"),
];
const BANNED: usize = 1;
/// Whom the panel saw on it, in v0.5's own file.
pub const SEEN: &str = "valheim-players.json";
/// The longest line that someone is, in bytes.
const LONGEST: usize = 80;
const STEAM: &str = "Steam_";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub name: String,
    pub id: String,
    /// In milliseconds since 1970.
    last_seen: f64,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

pub struct Valheim;

/// Whether this is an account: where it's from and which one it is there, as in `Steam_76561198000000001`.
pub fn is_id(text: &str) -> bool {
    text.split_once('_').is_some_and(|(place, own)| {
        let named = (2..=16).contains(&place.len()) && place.bytes().all(|own| own.is_ascii_alphabetic());
        named && (1..=64).contains(&own.len()) && own.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'-')
    })
}

/// The account that a line in a list is. One of Steam's can be only its number.
fn id_of(line: &str) -> Option<String> {
    let bare = line.len() == 17 && line.bytes().all(|own| own.is_ascii_digit());
    if bare { Some(format!("{STEAM}{line}")) } else { is_id(line).then(|| line.into()) }
}

pub fn seen(folder: &Path) -> Result<Vec<Seen>> {
    Ok(store::load(&folder.join(SEEN))?.unwrap_or_default())
}

/// This one is on, or was before anyone listened when it's `past`.
pub fn note(folder: &Path, name: &str, id: &str, past: bool) -> Result<()> {
    let mut all = seen(folder)?;
    let was = all.iter().position(|own| own.id == id);
    if past && was.is_some() {
        return Ok(());
    }
    let rest = was.map(|place| all.remove(place).rest).unwrap_or_default();
    let last_seen = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as f64;
    all.push(Seen { name: name.into(), id: id.into(), last_seen, rest });
    Ok(store::save(&folder.join(SEEN), &all)?)
}

fn label_in(all: &[Seen], name: &str, id: &str) -> String {
    let shared = all.iter().any(|own| own.id != id && own.name.eq_ignore_ascii_case(name));
    if shared { format!("{name} ({id})") } else { name.into() }
}

/// What tells someone from others, which is more than their name when others have the same.
pub fn label(folder: &Path, name: &str, id: &str) -> String {
    // quiet: the page with the players says why they can't be read
    label_in(&seen(folder).unwrap_or_default(), name, id)
}

fn text_of(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        text => text.map(Some).with_context(|| path.display().to_string()),
    }
}

/// Those in a list.
fn list(folder: &Path, list: usize) -> Result<Vec<String>> {
    let text = text_of(&folder.join(SAVE).join(LISTS[list].0))?.unwrap_or_default();
    Ok(text.lines().map(str::trim).filter(|own| !own.is_empty() && !own.starts_with("//")).map(String::from).collect())
}

/// Whether the server takes a line for this one. It also goes by names when it's about who's banned.
fn is(line: &str, list: usize, id: &str, name: &str) -> bool {
    id_of(line).is_some_and(|own| own == id) || list == BANNED && !name.is_empty() && line == name
}

/// What an order does to a list: whose, to whom, and whether they're on it then.
fn change(order: &Order) -> Option<(usize, &Who, bool)> {
    Some(match order {
        Order::Operator { who, on } => (0, who, *on),
        Order::Ban { who, .. } => (BANNED, who, true),
        Order::Pardon(who) => (BANNED, who, false),
        Order::Allow { who, on } => (2, who, *on),
        Order::Whitelist(_) | Order::Kick { .. } | Order::Kill(_) | Order::Forget(_) => return None,
    })
}

/// The name of someone whom others can have it from, too.
fn name_of<'a>(all: &'a [Seen], who: &'a Who) -> &'a str {
    all.iter().find(|own| own.id == who.id).map_or(&who.name, |own| &own.name)
}

impl Players for Valheim {
    fn plain(&self) -> Option<Plain> {
        Some(Plain { gives: &[Gift::Operator, Gift::Allow] })
    }

    fn kicks(&self) -> bool {
        false
    }

    fn is_name(&self, name: &str) -> bool {
        (1..=LONGEST).contains(&name.len()) && !name.contains(char::is_control) && !name.starts_with("//")
    }

    fn is_account(&self, name: &str, _naming: Option<&Naming>) -> bool {
        self.is_name(name)
    }

    fn read(&self, folder: &Path, _online: &[String], _naming: Option<&Naming>) -> Result<Vec<Player>> {
        let known = seen(folder)?;
        let mut all: BTreeMap<String, Player> = BTreeMap::new();
        for own in &known {
            let who = Who { id: own.id.clone(), name: label_in(&known, &own.name, &own.id) };
            all.insert(own.id.clone(), Player { who, seen: Some(own.last_seen as u64), ..Default::default() });
        }
        for place in 0..LISTS.len() {
            for line in list(folder, place)? {
                let theirs = known.iter().filter(|own| is(&line, place, &own.id, &own.name)).map(|own| own.id.clone());
                let mut keys: Vec<String> = theirs.collect();
                if keys.is_empty() {
                    let id = id_of(&line);
                    let key = id.clone().unwrap_or_else(|| format!("name:{line}"));
                    let who = Who { id: id.unwrap_or_default(), name: line };
                    all.entry(key.clone()).or_insert_with(|| Player { who, ..Default::default() });
                    keys.push(key);
                }
                for own in keys {
                    let Some(own) = all.get_mut(&own) else { continue };
                    match place {
                        0 => own.operator = true,
                        BANNED => own.banned = Some(String::new()),
                        _ => own.whitelisted = true,
                    }
                }
            }
        }
        Ok(all.into_values().collect())
    }

    fn find(&self, folder: PathBuf, name: String, _naming: Option<Naming>, _endpoints: Endpoints, lang: String) -> Pending<Who> {
        Box::pin(async move {
            let known = spawn_blocking(move || seen(&folder)).await??;
            if let Some(own) = known.iter().find(|own| label_in(&known, &own.name, &own.id) == name) {
                return Ok(Who { id: own.id.clone(), name });
            }
            let shared = known.iter().filter(|own| own.name == name).count();
            if shared > 1 {
                bail!(WORDS.get(&lang, "valheim.nameShared", &[("count", &shared), ("name", &name)]));
            }
            // One that only a list of banned names has is known by that
            Ok(Who { id: id_of(&name).unwrap_or_else(|| name.clone()), name })
        })
    }

    fn refuses(&self, order: &Order) -> Option<&'static str> {
        change(order).filter(|(place, who, on)| *on && *place != BANNED && !is_id(&who.id)).map(|_| "players.valheim.noAccount")
    }

    fn command(&self, _its: &Its, _order: &Order, _naming: Option<&Naming>) -> Result<Option<String>> {
        Ok(None)
    }

    fn answer(&self, _order: &Order, _line: &str) -> Option<Result<(), String>> {
        None
    }

    fn is_so(&self, folder: &Path, order: &Order) -> Result<bool> {
        let Some((place, who, on)) = change(order) else { return Ok(false) };
        let known = seen(folder)?;
        Ok(list(folder, place)?.iter().any(|line| is(line, place, &who.id, name_of(&known, who))) == on)
    }

    /// The rest of a list stays as someone wrote it.
    fn apply(&self, folder: &Path, order: &Order, _lang: &str) -> Result<()> {
        let (place, who, on) = change(order).context("this game can't do that")?;
        let known = seen(folder)?;
        let name = name_of(&known, who);
        let (file, about) = LISTS[place];
        let path = folder.join(SAVE).join(file);
        let text = text_of(&path)?.unwrap_or_else(|| about.into());
        let stays = |own: &&str| !own.trim().is_empty() && (own.trim().starts_with("//") || !is(own.trim(), place, &who.id, name));
        let mut lines: Vec<&str> = text.lines().filter(stays).collect();
        if on {
            lines.push(&who.id);
        }
        fs::create_dir_all(folder.join(SAVE))?;
        let new = path.with_extension("new");
        fs::write(&new, format!("{}\n", lines.join("\n")))?;
        Ok(fs::rename(&new, &path)?)
    }

    fn face(&self, id: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        steam::face(id, endpoints)
    }
}
