//! Whom a server knows. Its lists have names in small letters, which it writes at once while it runs, and which are
//! changed by hand when it doesn't.
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use paper::store;
use serde_json::{Map, Value, json};

use super::{DATA, options};
use crate::{
    games::{Endpoints, Gift, Its, Pending, Plain, Players, seen},
    words::{Naming, Order, Player, Who},
};

/// The admins, those who are banned, and who may join while that's only these.
pub const LISTS: [&str; 3] = ["server-adminlist.json", "server-banlist.json", "server-whitelist.json"];
/// Whom the panel saw on it.
const SEEN: &str = "factorio-players.json";

pub struct Factorio;

pub fn is_name(name: &str) -> bool {
    (1..=60).contains(&name.len()) && name.bytes().all(|own| own.is_ascii_alphanumeric() || b"_.-".contains(&own))
}

/// Everyone on a list, with why they are.
fn list(folder: &Path, file: &str) -> Result<Vec<(String, String)>> {
    let all: Vec<Value> = store::load(&folder.join(DATA).join(file)).with_context(|| file.to_string())?.unwrap_or_default();
    let who = |own: &Value| {
        let text = |own: &Value| own.as_str().unwrap_or_default().to_string();
        let name = if own.is_string() { text(own) } else { text(&own["username"]) };
        (!name.is_empty()).then(|| (name, text(&own["reason"]))).with_context(|| format!("{file} has something in it that isn't a player"))
    };
    all.iter().map(who).collect()
}

fn is_on(folder: &Path, file: &str, who: &Who) -> Result<bool> {
    Ok(list(folder, file)?.iter().any(|(name, _)| who.is(name)))
}

/// What an order does to a list: whose, to whom, and whether they're on it then.
fn change(order: &Order) -> Option<(&'static str, &Who, bool)> {
    Some(match order {
        Order::Operator { who, on } => (LISTS[0], who, *on),
        Order::Ban { who, .. } => (LISTS[1], who, true),
        Order::Pardon(who) => (LISTS[1], who, false),
        Order::Allow { who, on } => (LISTS[2], who, *on),
        Order::Whitelist(_) | Order::Kick { .. } | Order::Kill(_) | Order::Forget(_) => return None,
    })
}

impl Players for Factorio {
    fn plain(&self) -> Option<Plain> {
        Some(Plain { gives: &[Gift::Operator, Gift::Allow] })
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
        // They come first, as only they have the names as their owners write them
        for own in seen::read(&folder.join(SEEN))? {
            of(&mut all, &own.name).seen = Some(own.last_seen as u64);
        }
        for name in online {
            of(&mut all, name).who.name.clone_from(name);
        }
        for (name, _) in list(folder, LISTS[0])? {
            of(&mut all, &name).operator = true;
        }
        for (name, why) in list(folder, LISTS[1])? {
            of(&mut all, &name).banned = Some(why);
        }
        for (name, _) in list(folder, LISTS[2])? {
            of(&mut all, &name).whitelisted = true;
        }
        Ok(all.into_values().collect())
    }

    fn see(&self, folder: &Path, name: &str, _line: &str) -> Result<()> {
        seen::note(&folder.join(SEEN), name, Map::new())
    }

    fn find(&self, _folder: PathBuf, name: String, _naming: Option<Naming>, _endpoints: Endpoints, _lang: String) -> Pending<Who> {
        Box::pin(async move { Ok(Who { id: name.to_lowercase(), name }) })
    }

    fn command(&self, its: &Its, order: &Order, _naming: Option<&Naming>) -> Result<Option<String>> {
        Ok(Some(match order {
            // It only has that list in mind while it goes by it
            Order::Allow { .. } if options::value(&its.saved.settings, "whitelist") != true => return Ok(None),
            Order::Allow { who, on } => format!("/whitelist {} {}", if *on { "add" } else { "remove" }, who.name),
            Order::Operator { who, on } => format!("/{} {}", if *on { "promote" } else { "demote" }, who.name),
            Order::Kick { who, why } => format!("/kick {} {why}", who.name).trim_end().into(),
            Order::Ban { who, why } => format!("/ban {} {why}", who.name).trim_end().into(),
            Order::Pardon(who) => format!("/unban {}", who.name),
            Order::Whitelist(_) | Order::Kill(_) | Order::Forget(_) => bail!("this game can't do that"),
        }))
    }

    fn answer(&self, order: &Order, line: &str) -> Option<Result<(), String>> {
        // The lists say how the others went
        let Order::Kick { who, .. } = order else { return None };
        let line = line.trim();
        if line.eq_ignore_ascii_case(&format!("Player {} doesn't exist.", who.name)) {
            return Some(Err(line.into()));
        }
        let gone = line.split_once("[KICK] ").or(line.split_once("[LEAVE] ")).and_then(|(_, own)| own.split(' ').next());
        gone.is_some_and(|name| who.is(name)).then_some(Ok(()))
    }

    fn is_so(&self, folder: &Path, order: &Order) -> Result<bool> {
        change(order).map_or(Ok(false), |(file, who, on)| Ok(is_on(folder, file, who)? == on))
    }

    fn apply(&self, folder: &Path, order: &Order, _lang: &str) -> Result<()> {
        let Some((file, who, on)) = change(order) else { bail!("this game can't do that") };
        let path = folder.join(DATA).join(file);
        let mut all: Vec<Value> = store::load(&path)?.unwrap_or_default();
        all.retain(|own| !own.as_str().or(own["username"].as_str()).is_some_and(|name| who.is(name)));
        let name = who.name.to_lowercase();
        all.extend(on.then(|| if let Order::Ban { why, .. } = order { json!({"username": name, "reason": why}) } else { json!(name) }));
        std::fs::create_dir_all(folder.join(DATA))?;
        Ok(store::save(&path, &all)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_are_changed_whatever_the_letters_and_names_are_as_players_write_them() {
        let own = tempfile::tempdir().unwrap();
        let folder = own.path();
        let who = |name: &str| Who { id: name.to_lowercase(), name: name.into() };
        Factorio.apply(folder, &Order::Operator { who: who("Alice"), on: true }, "en").unwrap();
        Factorio.apply(folder, &Order::Ban { who: who("Bob"), why: "Rude".into() }, "en").unwrap();
        Factorio.apply(folder, &Order::Ban { who: who("bob"), why: "Rude again".into() }, "en").unwrap();
        assert_eq!(store::load::<Value>(&folder.join(DATA).join(LISTS[1])).unwrap().unwrap(), json!([{"username": "bob", "reason": "Rude again"}]));
        assert!(Factorio.is_so(folder, &Order::Operator { who: who("ALICE"), on: true }).unwrap());

        Factorio.see(folder, "Bob", "").unwrap();
        let all = Factorio.read(folder, &["Alice".into()], None).unwrap();
        let own: Vec<_> = all.iter().map(|own| (own.who.name.as_str(), own.operator, own.banned.as_deref(), own.seen.is_some())).collect();
        assert_eq!(own, [("Alice", true, None, false), ("Bob", false, Some("Rude again"), true)]);
        Factorio.apply(folder, &Order::Pardon(who("Bob")), "en").unwrap();
        assert!(list(folder, LISTS[1]).unwrap().is_empty());
    }

    #[test]
    fn only_the_server_says_that_someone_was_kicked() {
        let order = Order::Kick { who: Who { id: "eve".into(), name: "Eve".into() }, why: String::new() };
        assert_eq!(Factorio.answer(&order, "Player Eve doesn't exist."), Some(Err("Player Eve doesn't exist.".into())));
        assert_eq!(Factorio.answer(&order, "2026-12-24 03:08:39 [KICK] Eve was kicked by <server>."), Some(Ok(())));
        assert_eq!(Factorio.answer(&order, "2026-12-24 03:08:39 [KICK] Evelyn was kicked by <server>."), None);
    }
}
