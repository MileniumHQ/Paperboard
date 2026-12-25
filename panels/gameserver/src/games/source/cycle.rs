//! The maps that a server goes through, and those of them that players made.
//!
//! It reads the first from a file that `mapcyclefile` names, a line each, and again whenever that's different. Those that
//! players made are called `workshop/<item>` in it, and the server gets them when it's to play them.
use std::{collections::HashSet, fs, io, path::Path};

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::{Source, files, maps, options::MAP, people::Game};
use crate::{
    WORDS,
    games::{
        Cycles, Endpoints, Its, Pending,
        steam::workshop::{self, Item, Workshop},
    },
    list::Saved,
    server::HELD,
    words::{Cycle, Level, Live, Shop, Staging, Status},
};

/// The one with what someone chose here, and the one it reads when nothing else is said.
pub const FILE: &str = "paperboard_mapcycle.txt";
const USUAL: &str = "mapcycle.txt";
/// What it reads when that isn't there.
const LAST: &str = "cfg/mapcycle_default.txt";
const HEAD: &str = "// Written by Paperboard from the Maps tab. Edit the rotation there; this file is rewritten at each start.";
/// The settings that have them, as v0.5 calls them.
const CYCLE: &str = "mapCycle";
const SHARED: &str = "workshopMaps";
/// How one is played that players made, among the words for that.
pub const SHARED_MODE: &str = "workshop";

/// A map from the Workshop, as it's kept in the settings.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shared {
    pub id: String,
    pub title: String,
    #[serde(default)]
    preview_image_url: Option<String>,
    tags: Vec<String>,
    #[serde(default)]
    subscribers: Option<u64>,
    /// In seconds since 1970.
    #[serde(default)]
    updated: u64,
}

impl Shared {
    pub fn name(&self) -> String {
        format!("{}{}", maps::SHARED, self.id)
    }

    pub fn level(self) -> Level {
        Level {
            name: self.name(),
            title: self.title,
            mode: SHARED_MODE.into(),
            used: self.subscribers,
            shared: true,
            web: self.preview_image_url.unwrap_or_default(),
            ..Default::default()
        }
    }
}

impl From<Item> for Shared {
    fn from(own: Item) -> Self {
        let Item { id, title, preview_image_url, tags, subscriptions, time_updated, .. } = own;
        Self { id, title, preview_image_url, tags, subscribers: subscriptions, updated: time_updated }
    }
}

/// Those that this server has.
pub fn shared(saved: &Saved, lang: &str) -> Result<Vec<Shared>> {
    let Some(own) = saved.settings.get(SHARED) else { return Ok(Vec::new()) };
    let all: Option<Vec<Shared>> = serde_json::from_value(own.clone()).ok();
    all.filter(|all| all.iter().all(|own| workshop::is_id(&own.id))).with_context(|| WORDS.get(lang, "source.cycle.damaged", &[]))
}

fn chosen(settings: &Map<String, Value>) -> Option<Vec<String>> {
    Some(settings.get(CYCLE)?.as_array()?.iter().filter_map(|own| own.as_str().map(String::from)).collect())
}

fn maps_in(text: &str) -> Vec<String> {
    let lines = text.trim_start_matches('\u{feff}').lines().map(str::trim);
    lines.filter(|own| !own.is_empty() && !own.starts_with("//")).map(String::from).collect()
}

/// The file that these settings have it read. The last of them counts.
fn file_in(settings: &str) -> Option<String> {
    const NAME: &str = "mapcyclefile";
    settings.lines().rev().find_map(|line| {
        let (name, value) = line.trim_start().split_at_checked(NAME.len())?;
        let is_one = name.eq_ignore_ascii_case(NAME) && value.starts_with(char::is_whitespace);
        let value = value.trim_start();
        let file = match value.strip_prefix('"') {
            Some(value) => value.split_once('"')?.0,
            None => value.split(|own: char| own.is_whitespace() || own == ';' || own == '"').next().filter(|own| !own.is_empty())?,
        };
        is_one.then(|| file.into())
    })
}

/// The file that its owner's own settings have it read, whatever is chosen here.
fn overridden(folder: &Path) -> Result<Option<String>> {
    let path = folder.join("server.cfg");
    match fs::read(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        text => Ok(file_in(&String::from_utf8_lossy(&text.with_context(|| path.display().to_string())?))),
    }
}

pub fn read(source: &Source, its: &Its) -> Result<Cycle> {
    let overridden = overridden(its.folder)?;
    if let Some(maps) = chosen(&its.saved.settings) {
        return Ok(Cycle { maps, custom: true, file: format!("cfg/{FILE}"), overridden });
    }
    let game = source.game(its.folder);
    let mut folders = files::folders_in(&game.join("custom"))?;
    folders.push(game.clone());
    let wanted = overridden.as_deref().unwrap_or(USUAL);
    let all = [format!("cfg/{wanted}"), wanted.into(), LAST.into()];
    let mut all = all.iter().flat_map(|name| folders.iter().map(move |own| own.join(name)));
    let Some(path) = all.find(|own| own.is_file()) else { return Ok(Cycle { overridden, ..Default::default() }) };
    let text = fs::read(&path).with_context(|| path.display().to_string())?;
    let file = path.strip_prefix(&game).unwrap_or(&path).iter().map(|own| own.to_string_lossy()).collect::<Vec<_>>().join("/");
    Ok(Cycle { maps: maps_in(&String::from_utf8_lossy(&text)), custom: false, file, overridden })
}

/// Writes down those that someone chose here. Returns whether anyone did.
pub fn write(cfg: &Path, saved: &Saved) -> Result<bool> {
    let path = cfg.join(FILE);
    let Some(maps) = chosen(&saved.settings) else {
        files::remove(&path)?;
        return Ok(false);
    };
    fs::write(&path, format!("{HEAD}\n{}\n", maps.join("\n")))?;
    Ok(true)
}

/// Why this one has to stay, if it does.
fn held(its: &Its, live: &Live, name: &str) -> Option<&'static str> {
    let own = |settings: &Map<String, Value>| settings.get(MAP).and_then(Value::as_str) == Some(name);
    if own(&its.saved.settings) || its.saved.settings.get(HELD).and_then(Value::as_object).is_some_and(own) {
        Some("levels.heldStart")
    } else if chosen(&its.saved.settings).is_some_and(|all| all.iter().any(|own| own == name)) {
        Some("levels.heldCycle")
    } else {
        (live.status != Status::Offline && maps::plain(&Game::of(live).map) == name).then_some("levels.heldPlaying")
    }
}

impl Source {
    /// Whether players made this one, by what the Workshop says of it: only a map has a way to be played.
    fn is_map(&self, item: &Item) -> bool {
        let modes: HashSet<String> = self.modes.iter().map(|(_, own)| WORDS.get("en", &format!("levels.source.modes.{own}"), &[]).to_lowercase()).collect();
        item.tags.iter().any(|own| modes.contains(&own.to_lowercase()))
    }

    fn workshop(&self, endpoints: &Endpoints) -> Result<Workshop> {
        Workshop::of(self.workshop.context("this game has none")?, endpoints)
    }
}

impl Cycles for Source {
    fn plan(&self, its: &Its, live: &Live, staging: &Staging, found: Option<&Value>) -> Result<Map<String, Value>> {
        let word = |key: &str, values: &[(&str, &dyn std::fmt::Display)]| WORDS.get(its.lang, key, values);
        let refuse_overridden = || match overridden(its.folder)? {
            Some(file) => Err(anyhow!(word("levels.overriddenBody", &[("file", &file)]))),
            None => Ok(()),
        };
        let before = chosen(&its.saved.settings);
        Ok(match staging {
            Staging::Cycle { maps, from } => {
                refuse_overridden()?;
                ensure!(from.as_ref().is_none_or(|from| *from == before.unwrap_or_default()), word("source.cycle.changedElsewhere", &[]));
                if let Some(maps) = maps {
                    ensure!(!maps.is_empty(), word("source.cycle.chooseOne", &[]));
                    let (has, mut seen) = (self.names(its)?, HashSet::new());
                    for map in maps {
                        ensure!(has.contains(map), word("source.notInstalled", &[("map", map)]));
                        ensure!(seen.insert(map), word("source.cycle.twice", &[("map", map)]));
                    }
                }
                Map::from_iter([(CYCLE.into(), json!(maps))])
            }
            Staging::Play { mode, map } => {
                let has = self.names(its)?;
                ensure!(has.contains(map), word("source.notInstalled", &[("map", map)]));
                let mut maps = None;
                if let Some(mode) = mode {
                    refuse_overridden()?;
                    let is_one = |own: &str| self.mode_of(own) == Some(mode.as_str());
                    ensure!(is_one(map), word("source.cycle.notModeMap", &[("map", map), ("mode", &word(&format!("levels.source.modes.{mode}"), &[]))]));
                    maps = Some([map].into_iter().chain(has.iter().filter(|own| *own != map && is_one(own))).collect::<Vec<_>>());
                }
                Map::from_iter([(CYCLE.into(), json!(maps)), (MAP.into(), map.as_str().into())])
            }
            Staging::Add { item, joins } => {
                let mut all = shared(its.saved, its.lang)?;
                all.retain(|own| own.id != *item);
                all.push(serde_json::from_value(found.context("it wasn't looked up")?.clone())?);
                let mut new = Map::from_iter([(SHARED.into(), json!(all))]);
                if let (true, Some(mut maps), name) = (joins, before, format!("{}{item}", maps::SHARED)) {
                    refuse_overridden()?;
                    ensure!(!maps.contains(&name), word("levels.inRotationAlready", &[]));
                    maps.push(name);
                    new.insert(CYCLE.into(), json!(maps));
                }
                new
            }
            Staging::Remove(item) => {
                let mut all = shared(its.saved, its.lang)?;
                let Some(at) = all.iter().position(|own| own.id == *item) else {
                    bail!(word("source.cycle.noWorkshopMap", &[("game", &self.app.name), ("id", item)]));
                };
                let own = all.remove(at);
                if let Some(why) = held(its, live, &own.name()) {
                    bail!(word("source.cycle.notRemoved", &[("title", &own.title), ("reason", &word(why, &[]))]));
                }
                Map::from_iter([(SHARED.into(), json!(all))])
            }
        })
    }

    fn tells(&self, saved: &Saved) -> String {
        format!("mapcyclefile {}", if chosen(&saved.settings).is_some() { FILE } else { USUAL })
    }

    fn look_up(&self, item: String, endpoints: &Endpoints, lang: &str) -> Pending<Value> {
        let (own, workshop, lang) = (self.whole(), self.workshop(endpoints), lang.to_string());
        Box::pin(async move {
            let found = workshop?.items(std::slice::from_ref(&item)).await?.remove(&item);
            let found = found.with_context(|| WORDS.get(&lang, "source.cycle.noItem", &[("id", &item)]))?;
            if !own.is_map(&found) {
                let key = if found.tags.is_empty() { "source.cycle.notAMap" } else { "source.cycle.notAMapTagged" };
                bail!(WORDS.get(&lang, key, &[("title", &found.title), ("tags", &found.tags.join(", ")), ("game", &own.app.name)]));
            }
            Ok(serde_json::to_value(Shared::from(found))?)
        })
    }

    fn find(&self, typed: String, endpoints: &Endpoints) -> Pending<Shop> {
        let (own, workshop) = (self.whole(), self.workshop(endpoints));
        Box::pin(async move {
            let (found, terms) = workshop?.search(&typed).await?;
            let all = found.len();
            let maps: Vec<Level> = found.into_iter().filter(|item| own.is_map(item)).map(|item| Shared::from(item).level()).collect();
            Ok(Shop { others: all - maps.len(), all: maps, terms })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_has_a_map_on_each_line() {
        assert_eq!(maps_in("\u{feff}// first\r\ncp_dustbowl\r\n\n  ctf_2fort \n//pl_upward\n"), ["cp_dustbowl", "ctf_2fort"]);
        assert_eq!(file_in("mapcyclefile a.txt\n MapCycleFile \"my maps.txt\" // mine\nmapcyclefiles x\nmapcyclefile\n").as_deref(), Some("my maps.txt"));
        assert_eq!(file_in("mapcyclefile a.txt; exec b").as_deref(), Some("a.txt"));
        assert_eq!(file_in("// mapcyclefile a.txt"), None);
    }
}
