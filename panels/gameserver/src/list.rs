//! The servers of this computer, as v0.5 keeps them in the panel's settings. What this version
//! doesn't know there stays as it is.
use std::{
    collections::HashSet,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail, ensure};
use jiff::Timestamp;
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{
    WORDS,
    server::HELD,
    words::{Automation, Choice, Pack},
};

const VERSION: u64 = 2;
pub const NAME_MAX: usize = 100;
/// The setting that says which modpack a server has.
pub const PACK: &str = "modpack";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub id: String,
    pub name: String,
    pub game: String,
    /// Under the panel's data. Empty for the one server from when there was only one.
    pub directory: String,
    pub settings: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup_schedule: Option<Schedule>,
    /// Places that backups of it were kept at. v0.5 didn't write them down.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub backed_up_to: Vec<String>,
    /// It's only off for now, until what's done to it is over.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub comes_back: bool,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// How a server is backed up by itself.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub every_hours: u32,
    pub keep: u32,
    #[serde(rename = "nextRunAt")]
    pub next: Timestamp,
    pub last: Option<Last>,
    /// Why the one that's due waits: where it goes isn't here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting: Option<String>,
    /// Of whoever set it.
    #[serde(default)]
    pub lang: String,
}

/// How the last one went.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Last {
    pub at: Timestamp,
    pub ok: bool,
    pub message: Option<String>,
}

impl Saved {
    pub fn text(&self, setting: &str) -> &str {
        self.settings.get(setting).and_then(Value::as_str).unwrap_or_default()
    }

    pub fn is_set_up(&self) -> bool {
        self.settings.get("configured") == Some(&Value::Bool(true))
    }

    /// The software it has, or is to have.
    pub fn choice(&self) -> Choice {
        let pack = self.settings.get(PACK).filter(|own| own.is_object()).map(|own| {
            let text = |name: &str| own[name].as_str().unwrap_or_default().to_string();
            Pack {
                project: text("projectId"),
                release: text("versionId"),
                name: text("title"),
                version: text("versionNumber"),
                kept: serde_json::from_value(own["kept"].clone()).unwrap_or_default(),
            }
        });
        // v0.5 didn't always write it down, and a new one of some games has nothing to choose
        let runs = crate::games::find(&self.game).and_then(|game| game.runs);
        let unsaid = || runs.filter(|runs| self.is_set_up() || runs.software().len() == 1).map(|runs| runs.unsaid());
        let software = Some(self.text("software")).filter(|own| !own.is_empty()).or_else(unsaid).unwrap_or_default();
        Choice { software: software.into(), version: self.text("version").into(), pack }
    }

    /// What an option is to be once the server has stopped.
    pub fn held(&self, option: &str) -> Option<&Value> {
        self.settings.get(HELD)?.get(option)
    }

    pub fn automation(&self) -> Automation {
        let own = |setting: &str| self.settings.get("automation").and_then(|own| own.get(setting));
        Automation {
            restart_after_crash: own("restartAfterCrash") != Some(&Value::Bool(false)),
            daily_restart: own("dailyRestart").and_then(Value::as_str).and_then(|time| time.strip_suffix(":00")?.parse().ok()).filter(|hour| *hour < 24),
            auto_update: own("autoUpdate") != Some(&Value::Bool(false)),
        }
    }

    /// Sets how it does one thing by itself, such as `dailyRestart`.
    pub fn automate(&mut self, setting: &str, value: Value) {
        let all = self.settings.entry("automation").or_insert_with(|| Value::Object(Map::new()));
        if !all.is_object() {
            *all = Value::Object(Map::new());
        }
        all[setting] = value;
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct List {
    version: u64,
    pub servers_directory: String,
    pub servers: Vec<Saved>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

impl List {
    pub fn load(path: &Path, lang: &str) -> Result<Self> {
        let say = |key: &str| WORDS.get(lang, key, &[]);
        let Some(found) = store::load::<Value>(path).with_context(|| say("errors.damaged"))? else { return Ok(Self::default()) };
        if found.get("servers").is_none() {
            if found.as_object().is_some_and(Map::is_empty) {
                return Ok(Self::default());
            }
            bail!(say("errors.tooOld"));
        }
        if found["version"] != VERSION {
            bail!(say("errors.tooNew"));
        }
        let list: Self = serde_json::from_value(found).with_context(|| say("errors.damaged"))?;
        if !list.is_sound() {
            bail!(say("errors.damaged"));
        }
        Ok(list)
    }

    /// A server that isn't in the list yet.
    pub fn make(&mut self, path: &Path, (id, name, game): (&str, &str, &str), settings: Map<String, Value>) -> Result<Saved> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
        if self.servers_directory.is_empty() {
            self.change(path, |list| (list.version, list.servers_directory) = (VERSION, format!("servers-{}", new_name())))?;
        }
        Ok(Saved {
            id: id.into(),
            name: name.into(),
            game: game.into(),
            directory: format!("{}/{id}", self.servers_directory),
            settings,
            backup_schedule: None,
            backed_up_to: Vec::new(),
            comes_back: false,
            rest: Map::from_iter([("createdAt".into(), now.into())]),
        })
    }

    /// Puts one in the list, or in the place of what it was there.
    pub fn put(&mut self, path: &Path, saved: &Saved) -> Result<()> {
        self.change(path, |list| match list.servers.iter_mut().find(|own| own.id == saved.id) {
            Some(own) => own.clone_from(saved),
            None => list.servers.push(saved.clone()),
        })
    }

    /// Its folders are where servers write, so none may lead elsewhere.
    fn is_sound(&self) -> bool {
        let own = self.servers_directory.strip_prefix("servers-");
        let (mut ids, mut folders) = (HashSet::new(), HashSet::new());
        own.is_some_and(|own| own.len() == 12 && own.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))
            && self.servers.iter().all(|server| {
                let id = server.id.as_bytes();
                let plain = |byte: &u8| byte.is_ascii_alphanumeric() || b"._-".contains(byte);
                let named = (1..=64).contains(&id.len()) && id[0].is_ascii_alphanumeric() && id.iter().all(plain);
                let placed = server.directory.is_empty() || server.directory == format!("{}/{}", self.servers_directory, server.id);
                named && placed && ids.insert(&server.id) && folders.insert(&server.directory)
            })
    }

    pub fn edit(&mut self, path: &Path, id: &str, change: impl Fn(&mut Saved)) -> Result<()> {
        self.change(path, |list| list.servers.iter_mut().filter(|own| own.id == id).for_each(change))
    }

    /// Changes it here once it's changed in the file.
    pub fn change(&mut self, path: &Path, change: impl FnOnce(&mut Self)) -> Result<()> {
        let mut next = self.clone();
        change(&mut next);
        if next.rest.get("legacyServer").is_some_and(|id| next.servers.iter().all(|server| id != &server.id)) {
            next.rest.remove("legacyServer");
        }
        // It couldn't be read again
        ensure!(next.is_sound(), "not a list of servers");
        store::save(path, &next)?;
        *self = next;
        Ok(())
    }
}

/// What a server's settings say of what it's to have.
pub fn settings_of(Choice { software, version, pack }: Choice) -> Map<String, Value> {
    let pack = pack.map(|own| json!({"projectId": own.project, "versionId": own.release, "title": own.name, "versionNumber": own.version}));
    let pack = pack.map(|own| (PACK.to_string(), own));
    let own = [("software", software), ("version", version)].into_iter().filter(|(_, own)| !own.is_empty());
    own.map(|(name, own)| (name.into(), own.into())).chain(pack).collect()
}

/// Six random bytes, for the name of something new.
pub fn new_name() -> String {
    let mut own = [0; 6];
    getrandom::fill(&mut own).expect("random bytes");
    own.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_minecraft_server_that_does_not_say_what_it_runs_on_runs_on_paper() {
        let settings = Map::from_iter([("configured".into(), true.into())]);
        let saved = json!({"id": "one", "name": "One", "game": "minecraft", "directory": "", "settings": settings});
        assert_eq!(serde_json::from_value::<Saved>(saved).unwrap().choice().software, "paper");
    }

    #[test]
    fn servers_from_v0_5_keep_what_is_not_known_and_a_damaged_list_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("servers.json");
        let server = |id: &str, directory: &str| json!({"id": id, "name": id, "game": "minecraft", "directory": directory, "createdAt": 5, "settings": {"ramGB": 2}, "backupSchedule": {"everyHours": 6, "keep": 7, "nextRunAt": "2026-12-24T10:00:00.5Z", "last": null, "lang": ""}});
        let own = "servers-0123456789ab";
        let good = json!({"version": 2, "serversDirectory": own, "servers": [server("one", ""), server("s-2", &format!("{own}/s-2"))], "legacyServer": "one", "later": true});
        store::save(&path, &good).unwrap();
        let mut list = List::load(&path, "en").unwrap();
        list.change(&path, |list| list.servers[1].name = "Two".into()).unwrap();
        let mut wanted = good.clone();
        wanted["servers"][1]["name"] = "Two".into();
        assert_eq!(store::load::<Value>(&path).unwrap().unwrap(), wanted);
        list.change(&path, |list| drop(list.servers.remove(0))).unwrap();
        assert!(store::load::<Value>(&path).unwrap().unwrap().get("legacyServer").is_none());

        assert!(List::load(&folder.path().join("none.json"), "en").unwrap().servers.is_empty());
        for bad in [
            json!({"version": 2, "serversDirectory": own, "servers": [server("s-2", "../elsewhere")]}),
            json!({"version": 2, "serversDirectory": own, "servers": [server("..", &format!("{own}/.."))]}),
            json!({"version": 2, "serversDirectory": "/etc", "servers": [server("a", "/etc/a")]}),
            json!({"version": 2, "serversDirectory": own, "servers": [server("a", ""), server("a", &format!("{own}/a"))]}),
            json!({"version": 3, "serversDirectory": own, "servers": []}),
            json!({"port": 25565}),
        ] {
            store::save(&path, &bad).unwrap();
            assert!(List::load(&path, "en").is_err(), "{bad}");
        }
    }
}
