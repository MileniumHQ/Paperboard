//! Players whom a server knows by an account, as far as the panel saw them on it. Their names are nobody's own, so two
//! can have the same.
use std::path::Path;

use anyhow::{Result, bail};
use paper::store;
use serde_json::{Map, Value};

use super::seen;
use crate::{
    WORDS,
    words::{Player, Who},
};

/// How long it can be since someone who's on was written down, in milliseconds.
const NOTED: f64 = 60_000.;

/// v0.5's own file of them, which each game has under another name.
pub struct Book {
    pub file: &'static str,
    /// What it calls their account.
    pub id: &'static str,
    /// The key of what's said when several have the name that someone typed.
    pub shared: &'static str,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub id: String,
    pub name: String,
    /// In milliseconds since 1970.
    pub last: f64,
    /// What else is known of them, which each game has its own of.
    pub rest: Map<String, Value>,
}

/// Everyone who's written down.
pub struct Names(Vec<Seen>);

impl Names {
    /// What tells someone from others, which is more than their name when others have the same.
    pub fn of(&self, name: &str, id: &str) -> String {
        let shared = self.0.iter().any(|own| own.id != id && own.name.eq_ignore_ascii_case(name));
        if shared { format!("{name} ({id})") } else { name.into() }
    }
}

impl Book {
    pub fn read(&self, folder: &Path) -> Result<Names> {
        let all = seen::read(&folder.join(self.file))?.into_iter();
        let one = |own: seen::Seen| {
            let mut rest = own.rest;
            let id = rest.remove(self.id)?.as_str()?.to_string();
            Some(Seen { id, name: own.name, last: own.last_seen, rest })
        };
        Ok(Names(all.filter_map(one).collect()))
    }

    /// Those in `now` are on, and those in `gone` just left.
    pub fn note(&self, folder: &Path, now: &[Seen], gone: &[String]) -> Result<Names> {
        let Names(mut all) = self.read(folder)?;
        let at = seen::now()?;
        let mut news = false;
        for own in now {
            let was = all.iter().position(|was| was.id == own.id).map(|place| all.remove(place));
            let mut rest = was.as_ref().map(|was| was.rest.clone()).unwrap_or_default();
            rest.extend(own.rest.clone());
            let new = was.as_ref().is_none_or(|was| was.name != own.name || was.rest != rest || at - was.last > NOTED);
            let last = was.filter(|_| !new).map_or(at, |was| was.last);
            all.push(Seen { id: own.id.clone(), name: own.name.clone(), last, rest });
            news |= new;
        }
        for own in all.iter_mut().filter(|own| gone.contains(&own.id)) {
            (own.last, news) = (at, true);
        }
        if news {
            let one = |own: &Seen| {
                let mut rest = own.rest.clone();
                rest.insert(self.id.into(), own.id.clone().into());
                seen::Seen { name: own.name.clone(), last_seen: own.last, rest }
            };
            store::save(&folder.join(self.file), &all.iter().map(one).collect::<Vec<_>>())?;
        }
        Ok(Names(all))
    }

    /// Everyone who's written down, and those who are banned: their account, what they're called there, and why.
    pub fn players(&self, folder: &Path, banned: Vec<(String, String, String)>) -> Result<Vec<Player>> {
        let names = self.read(folder)?;
        let known = |own: &Seen| {
            let who = Who { id: own.id.clone(), name: names.of(&own.name, &own.id) };
            Player { who, seen: Some(own.last as u64), own: own.rest.clone(), ..Default::default() }
        };
        let mut all: Vec<Player> = names.0.iter().map(known).collect();
        for (id, name, why) in banned {
            if let Some(own) = all.iter_mut().find(|own| own.who.id == id) {
                own.banned = Some(why);
                continue;
            }
            let name = if name.is_empty() { id.clone() } else { names.of(&name, &id) };
            all.push(Player { who: Who { id, name }, banned: Some(why), ..Default::default() });
        }
        Ok(all)
    }

    /// The account of whoever goes by this name among `all`. Fails when several do.
    pub fn account(&self, all: &[Player], name: &str, lang: &str) -> Result<Option<String>> {
        if let Some(own) = all.iter().find(|own| own.who.is(name) || own.who.id == name) {
            return Ok(Some(own.who.id.clone()));
        }
        let shared =
            all.iter().filter(|own| own.who.name.strip_suffix(&format!(" ({})", own.who.id)).is_some_and(|own| own.eq_ignore_ascii_case(name))).count();
        if shared > 1 {
            bail!(WORDS.get(lang, self.shared, &[("count", &shared), ("name", &name)]));
        }
        Ok(None)
    }
}
