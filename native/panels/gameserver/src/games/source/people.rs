//! Who is on a server, and what they did there. It says so in its log.
use std::{
    collections::BTreeMap,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::Result;
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::words::Live;

/// Everyone who was ever on it, in v0.5's own file.
const PLAYERS: &str = "players.json";
/// What someone did is written down after so many milliseconds.
const KEPT: u64 = 15_000;
/// What the game calls the account of a bot.
pub const BOT: &str = "BOT";

/// What someone did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Did {
    pub kills: u64,
    pub deaths: u64,
    pub assists: u64,
    pub dominations: u64,
}

impl Did {
    pub fn plus(self, own: Self) -> Self {
        Self {
            kills: self.kills + own.kills,
            deaths: self.deaths + own.deaths,
            assists: self.assists + own.assists,
            dominations: self.dominations + own.dominations,
        }
    }
}

/// Someone who's on, or a bot.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct On {
    pub id: String,
    pub name: String,
    /// What tells them from others with the same name.
    pub label: String,
    pub team: String,
    pub role: String,
    /// In milliseconds since 1970, as is up to when it's written down that they played.
    pub since: u64,
    pub counted: u64,
    /// What isn't written down yet. A bot's is all it did.
    pub did: Did,
    /// The server didn't list them the last time.
    pub gone: bool,
}

impl On {
    pub fn is_bot(&self) -> bool {
        self.id == BOT
    }

    /// Someone whose account is known, so that it can be written down what they did.
    fn is_known(&self) -> bool {
        !self.is_bot() && !self.id.is_empty()
    }
}

/// What the panel keeps in mind of a run.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Game {
    pub map: String,
    /// By the number that they have on the server.
    pub on: BTreeMap<String, On>,
    /// The file that it writes down its run in.
    pub log: String,
    /// When it was last written down what they did.
    pub kept: u64,
    /// SourceMod was on when it started.
    pub mods: bool,
}

impl Game {
    pub fn of(live: &Live) -> Self {
        serde_json::from_value(Value::Object(live.own.clone())).unwrap_or_default()
    }

    /// Everyone who's on, and the bots.
    pub fn here(&self) -> impl Iterator<Item = &On> {
        self.on.values().filter(|own| !own.gone)
    }

    /// Changes it. Returns what `how` does.
    pub fn with<T>(live: &mut Live, how: impl FnOnce(&mut Self) -> T) -> T {
        let mut own = Self::of(live);
        let went = how(&mut own);
        if let Ok(Value::Object(own)) = serde_json::to_value(own) {
            live.own = own;
        }
        went
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Person {
    pub steam_id: String,
    pub name: String,
    /// These are in milliseconds, the first since 1970.
    pub last_seen: f64,
    pub playtime: f64,
    #[serde(flatten)]
    pub did: Did,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |now| now.as_millis() as u64)
}

pub fn everyone(folder: &Path) -> Result<Vec<Person>> {
    use anyhow::Context;
    let path = folder.join(PLAYERS);
    Ok(store::load(&path).with_context(|| path.display().to_string())?.unwrap_or_default())
}

fn label_in(all: &[Person], name: &str, id: &str) -> String {
    let shared = all.iter().any(|own| own.steam_id != id && own.name.eq_ignore_ascii_case(name));
    if shared { format!("{name} ({id})") } else { name.into() }
}

pub fn label_of(all: &[Person], own: &Person) -> String {
    label_in(all, &own.name, &own.steam_id)
}

/// What tells someone from others, which is more than their name when others have the same.
pub fn label(folder: &Path, name: &str, id: &str) -> String {
    // quiet: the page with the players says why they can't be read
    label_in(&everyone(folder).unwrap_or_default(), name, id)
}

/// Whether it's time to write down what they did.
pub fn is_due(game: &Game) -> bool {
    now().saturating_sub(game.kept) >= KEPT && game.on.values().any(|own| own.is_known())
}

/// Writes down who is on and what they did since the last time.
pub fn keep(folder: &Path, game: &mut Game) -> Result<()> {
    let now = now();
    if game.on.values().any(|own| own.is_known()) {
        let mut all = everyone(folder)?;
        for own in game.on.values().filter(|own| own.is_known()) {
            let place = all.iter().position(|known| known.steam_id == own.id).unwrap_or_else(|| {
                all.push(Person { steam_id: own.id.clone(), ..Default::default() });
                all.len() - 1
            });
            let known = &mut all[place];
            known.name.clone_from(&own.name);
            known.did = known.did.plus(own.did);
            if !own.gone {
                known.last_seen = now as f64;
                known.playtime += now.saturating_sub(own.counted) as f64;
            }
        }
        store::save(&folder.join(PLAYERS), &all)?;
    }
    // Only once that's written
    game.on.retain(|_, own| !own.gone);
    for own in game.on.values_mut().filter(|own| own.is_known()) {
        (own.did, own.counted) = (Did::default(), now);
    }
    game.kept = now;
    Ok(())
}

/// The run is over, which nobody has to say.
pub fn everyone_left(folder: &Path, live: &mut Live) -> Result<()> {
    Game::with(live, |game| {
        keep(folder, game)?;
        game.on.clear();
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_someone_did_adds_up_and_the_rest_of_their_entry_stays() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path();
        let was = r#"[{"steamId":"STEAM_0:1:7","name":"Ash","lastSeen":5,"kills":2,"deaths":1,"assists":0,"dominations":0,"playtime":1000,"later":true}]"#;
        std::fs::write(folder.join(PLAYERS), was).unwrap();
        let did = Did { kills: 3, ..Default::default() };
        let mut game = Game::default();
        game.on.insert("2".into(), On { id: "STEAM_0:1:7".into(), name: "Ash B".into(), did, since: now(), counted: now(), ..Default::default() });
        game.on.insert("3".into(), On { id: BOT.into(), name: "Bot".into(), did, ..Default::default() });
        for _ in 0..2 {
            keep(folder, &mut game).unwrap();
            let all = everyone(folder).unwrap();
            assert_eq!((all.len(), &*all[0].name, all[0].did.kills, all[0].did.deaths, &all[0].rest["later"]), (1, "Ash B", 5, 1, &Value::Bool(true)));
        }
        assert_eq!(game.on["3"].did, did);
        // One that can't be read is never written over
        std::fs::write(folder.join(PLAYERS), "[{").unwrap();
        assert!(keep(folder, &mut game).is_err());
        assert_eq!(std::fs::read_to_string(folder.join(PLAYERS)).unwrap(), "[{");
    }
}
