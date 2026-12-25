//! Where people chose to keep backups, in `backups/destinations.json` as v0.5 has it.
use std::{
    collections::BTreeMap,
    io,
    path::{Path, PathBuf},
    sync::Mutex,
};

use ::backups::problem;
use paper::{problem::Result, store};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::locked;

#[derive(Serialize, Deserialize)]
pub struct Chosen {
    version: u32,
    /// A place's ID, by panel.
    panels: BTreeMap<String, String>,
    /// For those with their own: by panel and target.
    #[serde(default)]
    targets: BTreeMap<String, BTreeMap<String, String>>,
    /// The places online that this computer can use: the `rev` of what it has for that, by place.
    #[serde(default)]
    pub held: BTreeMap<String, String>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

impl Chosen {
    /// Where a panel's are, by target. The one for whatever isn't here has no name.
    pub fn of(&self, panel: &str) -> BTreeMap<String, String> {
        let own = self.panels.get(panel).map(|place| (String::new(), place.clone()));
        self.targets.get(panel).into_iter().flatten().map(|(target, place)| (target.clone(), place.clone())).chain(own).collect()
    }
}

/// One change at a time is made to it.
pub struct Choices(Mutex<PathBuf>);

impl Choices {
    /// `folder` is that of backups.
    pub fn new(folder: &Path) -> Self {
        Self(Mutex::new(folder.join("destinations.json")))
    }

    pub fn now(&self) -> Result<Chosen> {
        read(&locked(&self.0))
    }

    /// It holds every panel's, so one that can't be read is never replaced.
    pub fn change(&self, change: impl FnOnce(&mut Chosen)) -> Result<()> {
        let file = locked(&self.0);
        let mut chosen = read(&file)?;
        change(&mut chosen);
        Ok(store::save(&file, &chosen)?)
    }

    pub fn choose(&self, panel: &str, target: Option<String>, place: String) -> Result<()> {
        self.change(|chosen| match target {
            Some(target) => {
                // The first one is where the panel's others begin
                chosen.panels.entry(panel.into()).or_insert_with(|| place.clone());
                chosen.targets.entry(panel.into()).or_default().insert(target, place);
            }
            None => drop(chosen.panels.insert(panel.into(), place)),
        })
    }
}

fn read(file: &Path) -> Result<Chosen> {
    let none = || Chosen {
        version: 1,
        panels: BTreeMap::new(),
        targets: BTreeMap::new(),
        held: BTreeMap::new(),
        rest: Map::from_iter([("destinations".into(), json!([]))]),
    };
    let read = store::load(file).and_then(|chosen: Option<Chosen>| match chosen {
        Some(Chosen { version, .. }) if version != 1 => Err(io::Error::other("it's from another version of Paperboard")),
        chosen => Ok(chosen.unwrap_or_else(none)),
    });
    read.map_err(|error| problem("placesUnreadable").with("error", error))
}
