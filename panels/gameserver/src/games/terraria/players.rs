//! Whom a server knows. The game only writes down whom it banned, by the address they joined from, and reads that
//! again whenever someone joins. When everyone was on, and from where, is written down here.
use std::{
    collections::BTreeMap,
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use serde_json::{Map, Value};

use crate::{
    WORDS,
    games::{Endpoints, Its, Pending, Plain, Players, seen},
    words::{Naming, Order, Player, Who},
};

/// `//` and a name, then their address.
pub const BANNED: &str = "banlist.txt";
/// Whom the panel saw on it, as v0.5 has it.
const SEEN: &str = "players.json";
const ADDRESS: &str = "address";

pub struct Terraria;

pub fn is_name(name: &str) -> bool {
    (1..=20).contains(&name.chars().count()) && !name.trim().is_empty() && !name.contains(char::is_control)
}

/// The name and address in a line of whoever is on, such as `Alice (127.0.0.1:53208)`.
pub fn address(line: &str) -> Option<(&str, &str)> {
    let (name, address) = line.strip_suffix(')')?.rsplit_once(" (")?;
    let (host, port) = address.rsplit_once(':')?;
    let is_host = !host.is_empty() && host.chars().all(|own| own.is_ascii_hexdigit() || ".:[]".contains(own));
    (is_host && is_name(name) && !port.is_empty() && port.bytes().all(|own| own.is_ascii_digit())).then_some((name, address))
}

/// As the game bans it.
fn host(address: &str) -> &str {
    let own = address.rsplit_once(':').map_or(address, |(host, _)| host);
    own.strip_prefix('[').and_then(|own| own.strip_suffix(']')).unwrap_or(own)
}

/// Everyone who's banned, by name and address. Some have no name.
fn banned(folder: &Path) -> Result<Vec<(String, String)>> {
    let text = match fs::read_to_string(folder.join(BANNED)) {
        Err(error) if error.kind() == ErrorKind::NotFound => String::new(),
        text => text.context(BANNED)?,
    };
    let (mut all, mut name) = (Vec::new(), String::new());
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        match line.strip_prefix("//") {
            Some(own) => name = own.into(),
            None => all.push((std::mem::take(&mut name), line.into())),
        }
    }
    Ok(all)
}

fn ban(folder: &Path, all: &[(String, String)]) -> io::Result<()> {
    let line = |(name, address): &(String, String)| if name.is_empty() { format!("{address}\n") } else { format!("//{name}\n{address}\n") };
    let (own, new) = (folder.join(BANNED), folder.join("banlist.new"));
    fs::write(&new, all.iter().map(line).collect::<String>())?;
    fs::rename(new, own)
}

impl Players for Terraria {
    fn plain(&self) -> Option<Plain> {
        Some(Plain { gives: &[] })
    }

    fn is_name(&self, name: &str) -> bool {
        is_name(name)
    }

    fn is_account(&self, name: &str, _naming: Option<&Naming>) -> bool {
        is_name(name)
    }

    fn read(&self, folder: &Path, online: &[String], _naming: Option<&Naming>) -> Result<Vec<Player>> {
        let mut all: BTreeMap<String, Player> = BTreeMap::new();
        fn of<'a>(all: &'a mut BTreeMap<String, Player>, name: &str) -> &'a mut Player {
            let id = name.to_lowercase();
            all.entry(id.clone()).or_insert_with(|| Player { who: Who { id, name: name.into() }, ..Default::default() })
        }
        for own in seen::read(&folder.join(SEEN))? {
            let player = of(&mut all, &own.name);
            player.seen = Some(own.last_seen as u64);
            player.address = own.rest.get(ADDRESS).and_then(Value::as_str).unwrap_or_default().into();
        }
        for name in online {
            of(&mut all, name).who.name.clone_from(name);
        }
        for (name, address) in banned(folder)?.into_iter().filter(|(name, _)| !name.is_empty()) {
            let player = of(&mut all, &name);
            player.banned = Some(String::new());
            if player.address.is_empty() {
                player.address = address;
            }
        }
        Ok(all.into_values().collect())
    }

    fn see(&self, folder: &Path, name: &str, line: &str) -> Result<()> {
        let more = address(line).map(|(_, address)| (ADDRESS.to_string(), address.into()));
        seen::note(&folder.join(SEEN), name, more.into_iter().collect::<Map<_, _>>())
    }

    /// That someone joined comes without where from.
    fn asks_at_join(&self) -> bool {
        true
    }

    fn finds_only_those_on(&self) -> bool {
        true
    }

    fn find(&self, _folder: PathBuf, name: String, _naming: Option<Naming>, _endpoints: Endpoints, _lang: String) -> Pending<Who> {
        Box::pin(async move { Ok(Who { id: name.to_lowercase(), name }) })
    }

    fn command(&self, _its: &Its, order: &Order, _naming: Option<&Naming>) -> Result<Option<String>> {
        Ok(match order {
            Order::Kick { who, .. } => Some(format!("kick {}", who.name)),
            Order::Ban { who, .. } => Some(format!("ban {}", who.name)),
            Order::Pardon(_) => None,
            _ => bail!("this game can't do that"),
        })
    }

    fn answer(&self, order: &Order, line: &str) -> Option<Result<(), String>> {
        let Order::Kick { who, .. } = order else { return None };
        line.trim_end().strip_suffix(" has left.").is_some_and(|name| who.is(name)).then_some(Ok(()))
    }

    fn is_so(&self, folder: &Path, order: &Order) -> Result<bool> {
        let Order::Ban { who, .. } = order else { return Ok(false) };
        Ok(banned(folder)?.iter().any(|(name, _)| who.is(name)))
    }

    fn apply(&self, folder: &Path, order: &Order, lang: &str) -> Result<()> {
        let say = |words: &str, name: &str| WORDS.get(lang, &format!("players.terraria.{words}"), &[("name", &name)]);
        let mut all = banned(folder)?;
        match order {
            Order::Ban { who, .. } => {
                let known = seen::read(&folder.join(SEEN))?.into_iter().find(|own| who.is(&own.name));
                let known = known.with_context(|| say("neverJoined", &who.name))?;
                let address = known.rest.get(ADDRESS).and_then(Value::as_str).with_context(|| say("noAddress", &known.name))?;
                if all.iter().any(|own| own.1 == host(address)) {
                    bail!(say("alreadyBanned", &known.name));
                }
                all.push((known.name, host(address).into()));
            }
            Order::Pardon(who) => {
                let before = all.len();
                all.retain(|(name, _)| !who.is(name));
                if all.len() == before {
                    bail!(say("notBanned", &who.name));
                }
            }
            _ => bail!("this game can't do that"),
        }
        Ok(ban(folder, &all)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn someone_who_left_is_banned_by_where_they_joined_from() {
        let own = tempfile::tempdir().unwrap();
        let folder = own.path();
        let who = |name: &str| Who { id: name.to_lowercase(), name: name.into() };
        let ban = |name: &str| Terraria.apply(folder, &Order::Ban { who: who(name), why: String::new() }, "en").map_err(|error| error.to_string());
        fs::write(folder.join(BANNED), "//Eve\n10.0.0.9\n10.0.0.8\n").unwrap();
        assert!(ban("Bob").unwrap_err().contains("never joined"));
        Terraria.see(folder, "Bob", "Bob has left.").unwrap();
        assert!(ban("Bob").unwrap_err().contains("no address"));
        Terraria.see(folder, "Bob", "Bob ([::1]:53208)").unwrap();
        // Leaving doesn't take that away
        Terraria.see(folder, "Bob", "Bob has left.").unwrap();
        ban("bob").unwrap();
        assert!(ban("Bob").unwrap_err().contains("already banned"));
        assert_eq!(fs::read_to_string(folder.join(BANNED)).unwrap(), "//Eve\n10.0.0.9\n10.0.0.8\n//Bob\n::1\n");

        let all = Terraria.read(folder, &["Alice".into()], None).unwrap();
        let own: Vec<_> = all.iter().map(|own| (own.who.name.as_str(), own.address.as_str(), own.banned.is_some(), own.seen.is_some())).collect();
        assert_eq!(own, [("Alice", "", false, false), ("Bob", "[::1]:53208", true, true), ("Eve", "10.0.0.9", true, false)]);
        Terraria.apply(folder, &Order::Pardon(who("EVE")), "en").unwrap();
        assert_eq!(fs::read_to_string(folder.join(BANNED)).unwrap(), "10.0.0.8\n//Bob\n::1\n");
        assert!(Terraria.apply(folder, &Order::Pardon(who("Eve")), "en").is_err());
    }
}
