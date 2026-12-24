//! The places online. Every computer of a group knows of them, and what it takes to use one is passed on
//! between the computers, never through anyone else.
use std::{collections::HashSet, path::Path};

use ::backups::problem;
use ::online::{Bucket, Client, Hosts, Place as At, Secrets, Service, Tab, sign_in};
use anyhow::ensure;
use paper::{
    BackupNews, NewPlace,
    problem::{Problem, Result},
};
use serde_json::{Map, Value, json};

use super::{Choices, Job, Known, Line, Shop, label, locked, random, say};
use crate::{endpoints, group::Far, vault::Vault};

/// Whose the secrets are.
const OWNER: &str = "shell-backups";
/// The most places that people add. v0.5 has as many.
const MOST: usize = 16;

/// Where a line is, when that's online. `None` when it isn't, or in a way that only another version knows.
pub fn at(line: &Line) -> Option<At> {
    serde_json::from_value(serde_json::to_value(line).ok()?).ok()
}

/// Those that someone can sign in to with this build.
pub fn services() -> Vec<String> {
    Service::ALL.into_iter().filter(|service| Client::of(*service).is_some()).map(|service| service.kind().into()).collect()
}

/// A place that was just added, or signed in to again.
pub struct Added {
    pub line: Line,
    secrets: Secrets,
    /// Waits for how it went.
    tab: Option<(Service, Tab)>,
}

impl Added {
    pub fn tell(self, went: &Result<()>, lang: &str) {
        if let Some((service, tab)) = self.tab {
            tab.say(service, went.as_ref().err(), lang);
        }
    }
}

fn hosts(home: &Path) -> Result<Hosts> {
    endpoints::of(home, endpoints::PAPERBOARD, &::online::hosts()).map_err(|error| Problem::system(format!("{error:#}")))
}

/// What it takes to use a place, for another computer of the group.
pub fn lend(home: &Path, lines: Vec<Value>, id: &str) -> anyhow::Result<Value> {
    let said = |problem: Problem| anyhow::Error::msg(problem.say("en"));
    let line = lines.into_iter().filter_map(|line| serde_json::from_value::<Line>(line).ok()).find(|line| line.id == id);
    let (line, held) = (line.as_ref(), Choices::new(&home.join("backups")).now().map_err(said)?.held);
    let place = line.and_then(at);
    ensure!(line.is_some_and(|line| held.get(id) == Some(&line.rev)), "This computer can't use that place either.");
    let secrets = place.map(|place| read(&Vault::new(home), id, &place)).transpose().map_err(said)?;
    Ok(json!({ "rev": held[id], "secrets": secrets.unwrap_or_default() }))
}

fn read(vault: &Vault, id: &str, place: &At) -> Result<Secrets> {
    let one = |name: &&str| Ok((name.to_string(), vault.get(OWNER, &format!("{id}.{name}"))?.ok_or_else(|| Problem::system("a secret is missing"))?));
    place.needs().iter().map(one).collect()
}

impl Shop {
    pub fn secrets(&self, id: &str, place: &At) -> Result<Secrets> {
        read(&self.vault, id, place)
    }

    pub fn open_online(&self, id: &str, name: &str, place: &At) -> Result<Box<dyn ::backups::Shelf>> {
        place.open(name, &self.secrets(id, place)?, &hosts(&self.home)?)
    }

    /// Keeps what it takes to use a place.
    pub fn hold(&self, Added { line, secrets, .. }: &Added) -> Result<()> {
        self.vault.set(OWNER, secrets.iter().map(|(name, value)| (format!("{}.{name}", line.id), Some(value.as_str()))))?;
        self.choices.change(|chosen| drop(chosen.held.insert(line.id.clone(), line.rev.clone())))
    }

    /// Forgets what it took to use places that are gone.
    pub fn forget_gone(&self, lines: &[Line]) -> Result<()> {
        let mut gone = self.choices.now()?.held;
        gone.retain(|id, _| !lines.iter().any(|line| line.id == *id));
        if gone.is_empty() {
            return Ok(());
        }
        let names = ["secret-key", "client-secret", "refresh-token"];
        self.vault.set(OWNER, gone.keys().flat_map(|id| names.map(|name| (format!("{id}.{name}"), None))))?;
        self.choices.change(|chosen| chosen.held.retain(|id, _| !gone.contains_key(id)))
    }

    /// Asks the other computers for what this one doesn't have yet. True when it got some of it.
    pub fn catch_up(&self, known: &Known) -> Result<bool> {
        // The next one sees what this one got
        let _one = locked(&self.catching_up);
        let held = self.choices.now()?.held;
        let mut got = false;
        for (line, place) in known.lines.iter().filter_map(|line| Some((line, at(line)?))) {
            if held.get(&line.id) == Some(&line.rev) {
                continue;
            }
            for (other, way) in known.others.iter().filter_map(|(other, way)| Some((other, way.clone()?))) {
                let answer = match Far::new(way, other.name.clone(), self.runtime.clone()).ask("backup:location-secrets", json!({ "locationId": line.id })) {
                    Ok(answer) => answer,
                    Err(why) => {
                        // Yet another may have it
                        eprintln!("papercrane: {} doesn't say how to use “{}”: {why}", other.name, line.label);
                        continue;
                    }
                };
                let secrets: Secrets = serde_json::from_value(answer["secrets"].clone()).unwrap_or_default();
                if answer["rev"] == *line.rev && place.needs().iter().all(|name| secrets.get(*name).is_some_and(|secret| !secret.is_empty())) {
                    self.hold(&Added { line: line.clone(), secrets, tab: None })?;
                    got = true;
                    break;
                }
            }
        }
        Ok(got)
    }
}

/// A name that no other place has.
fn free_name(name: &str, lines: &[Line]) -> String {
    let name = label(name.trim().into());
    let taken: HashSet<&str> = lines.iter().map(|line| line.label.as_str()).collect();
    if !taken.contains(name.as_str()) {
        return name;
    }
    (2..).map(|number| format!("{} {number}", label(name.chars().take(50).collect()))).find(|name| !taken.contains(name.as_str())).unwrap_or_default()
}

impl Job {
    /// Finds out whether a new place can be used, or one that's signed in to again.
    pub fn add(&self, new: NewPlace) -> Result<Added> {
        let hosts = hosts(&self.shop.home)?;
        let is_full = self.known.lines.len() >= MOST;
        let (again, service) = match &new {
            NewPlace::Again { place } => {
                let line = self.known.lines.iter().find(|line| line.id == *place).ok_or_else(Problem::gone)?;
                let was = at(line).ok_or_else(Problem::gone)?;
                let service = was.service().ok_or_else(Problem::gone)?;
                (Some((line.clone(), was)), Some(service))
            }
            _ if is_full => return Err(problem("tooManyPlaces").with("most", MOST)),
            NewPlace::Service { service } => (None, Service::ALL.into_iter().find(|own| own.kind() == service)),
            NewPlace::Bucket { .. } => (None, None),
        };
        let line = |name: &str, place: &At| -> Result<Line> {
            // What was added before is what's added again, with its new secrets
            let same = || self.known.lines.iter().find(|line| at(line).is_some_and(|was| was.is_same(place)));
            let known = again.as_ref().map(|(line, _)| line).or_else(same);
            let mut said = serde_json::to_value(place).map_err(Problem::system)?;
            let kind = said["kind"].as_str().unwrap_or_default().to_string();
            let mut rest = said.as_object_mut().map(std::mem::take).unwrap_or_else(Map::new);
            rest.remove("kind");
            let rev = random::<8>()?;
            Ok(match known {
                Some(line) => Line { rev, rest, ..line.clone() },
                None => Line { id: format!("d-{}", random::<6>()?), label: free_name(name, &self.known.lines), rev, kind, device: None, rest },
            })
        };
        if let NewPlace::Bucket { address, bucket, folder, region, key_id, secret, name } = new {
            let name = if name.trim().is_empty() { bucket.clone() } else { name };
            let bucket = Bucket { endpoint: address, region, bucket, prefix: folder, access_key_id: key_id, path_style: false };
            let (place, secrets) = At::bucket(&name, bucket, secret)?;
            return Ok(Added { line: line(&name, &place)?, secrets, tab: None });
        }
        let service = service.ok_or_else(Problem::gone)?;
        let client = Client::of(service).ok_or_else(Problem::gone)?;
        let browse = |address| say(&self.by.sender, self.ask, BackupNews::SignIn { address });
        let (to, tab) = sign_in(service, client, &hosts, &self.lang, browse, || self.go_on())?;
        let name = again.as_ref().map_or(service.name(), |(line, _)| &line.label);
        let added = At::signed_in(name, to, again.as_ref().map(|(_, was)| was), &hosts).and_then(|(place, secrets)| Ok((line(name, &place)?, secrets)));
        match added {
            Ok((line, secrets)) => Ok(Added { line, secrets, tab: Some((service, tab)) }),
            Err(problem) => {
                tab.say(service, Some(&problem), &self.lang);
                Err(problem)
            }
        }
    }
}
