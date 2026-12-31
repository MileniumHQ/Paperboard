//! Who is in the group, as this computer has it. It decides and saves, and never waits: talking to
//! the others is `peers`' job.
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use paper::{Trouble, store};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::cloud::lines::Change;

use super::{
    admission::{CLOUD, COMPUTER, HOME, Handed, LOCATION, PANEL, RUNS, UPLOAD, VOUCH, Vouch, cert_of, is_panel_id, print_of},
    door::{Cert, Identity, Tokens, same},
    list::{Draft, Line, Lines, List},
    look::Version,
    pairing::Paired,
};

const HOSTS: usize = 8;
/// How many listed computers vouch for one: enough that a removal leaves some.
const VOUCHES: usize = 16;
/// How many removed computers are remembered as not having heard so.
const UNTOLD: usize = 200;

/// What this computer says of itself to the others.
#[derive(Clone, Debug)]
pub struct Here {
    /// Until someone names it.
    pub name: String,
    pub icon: String,
    /// Where others could reach it.
    pub hosts: Vec<String>,
}

/// Where a computer answered from here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    pub port: u16,
}

/// What runs of a panel, on this computer or as the newest anywhere.
#[derive(Clone, Debug, PartialEq)]
pub struct Runs {
    pub version: Version,
    /// Tells apart those that say the same version, for one that isn't the store's.
    pub build: Option<String>,
}

impl Runs {
    fn read(line: &Line) -> Option<Self> {
        Some(Self { version: Version::read(line.value["version"].as_str()?)?, build: line.value["build"].as_str().map(Into::into) })
    }

    /// Whether this is to take the place of the other.
    pub fn beats(&self, other: &Self) -> bool {
        self.version > other.version || self.version == other.version && self.build.is_some() && self.build != other.build
    }
}

/// A panel that someone uploaded, as all of them are to have it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Upload {
    pub version: String,
    /// Another one each time.
    pub build: String,
    /// The kind of computer it was uploaded on.
    pub system: String,
}

/// What only this computer has to know, in `local/peers.json`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Kept {
    reach: BTreeMap<String, Place>,
    /// Computers that were removed here and haven't heard it.
    untold: Vec<String>,
    /// Given before there was a line to say it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom_icon: Option<Value>,
}

/// Another computer of the group.
#[derive(Clone, Debug)]
pub struct Computer {
    pub cert: Cert,
    pub name: String,
    pub icon: String,
    /// Someone chose that icon.
    pub has_own_icon: bool,
    /// Where it may answer, best first.
    pub places: Vec<(String, u16)>,
}

impl Computer {
    /// What people and programs name it by. It's the same on every computer.
    pub fn id(&self) -> String {
        id_of(&self.cert.print)
    }
}

pub fn id_of(print: &str) -> String {
    format!("c-{}", &print[..16])
}

/// What a computer that joined gets back.
pub struct Answer {
    pub lines: Vec<Line>,
    /// It was removed here and hadn't heard, so it forgets its other computers first.
    pub fresh: bool,
}

pub struct Group {
    identity: Identity,
    here: Here,
    /// The port that others reach it at.
    port: u16,
    list: List,
    file: PathBuf,
    kept: Kept,
    /// What this computer's line says for Cloud, once that's known.
    cloud: Option<Value>,
    /// By print. Working one out takes a moment, and signing in asks for all of them.
    tokens: BTreeMap<String, Tokens>,
}

impl Group {
    /// `folder` is `local/` in Paperboard's own.
    pub fn load(folder: &Path, here: Here) -> Result<Self> {
        let identity = Identity::load(&folder.join("tls_identity.json"))?;
        let list = List::load(folder.join("shared.json"), identity.cert.print.clone())?;
        let file = folder.join("peers.json");
        let kept = store::load(&file).with_context(|| format!("can't read {}", file.display()))?.unwrap_or_default();
        let mut own = Self { identity, here, port: 0, list, file, kept, cloud: None, tokens: BTreeMap::new() };
        if own.is_removed() {
            // It was saved, and this program ended before it left
            own.leave()?;
        }
        own.settle();
        Ok(own)
    }

    pub fn identity(&self) -> &Identity {
        &self.identity
    }

    pub fn name(&self) -> String {
        let line = self.list.get(&self.own_key());
        let of = |line: Option<&Line>| line.and_then(|line| line.value["name"].as_str()).map(String::from);
        // One that was removed may have been named again since
        of(line.filter(|line| !line.gone)).or_else(|| self.kept.name.clone()).or_else(|| of(line)).unwrap_or_else(|| self.here.name.clone())
    }

    /// It isn't just what the system calls it.
    pub fn has_own_name(&self) -> bool {
        self.name() != self.here.name
    }

    pub fn id(&self) -> String {
        id_of(&self.identity.cert.print)
    }

    pub fn icon(&self) -> String {
        self.own_icon().unwrap_or(&self.here.icon).into()
    }

    /// The one that someone chose for this computer.
    pub fn own_icon(&self) -> Option<&str> {
        match self.list.present(&self.own_key()) {
            Some(line) => line.value["customIcon"].as_str(),
            None => self.kept.custom_icon.as_ref().and_then(Value::as_str),
        }
    }

    pub fn lines(&self) -> &Lines {
        self.list.lines()
    }

    /// Every other computer.
    pub fn others(&self) -> Vec<Computer> {
        others(self.list.lines(), &self.identity.cert.print).filter_map(|line| self.computer(line)).collect()
    }

    fn computer(&self, line: &Line) -> Option<Computer> {
        let cert = cert_of(line)?;
        let value = &line.value;
        let port = value["port"].as_u64()? as u16;
        let mut places = Vec::new();
        if let Some(Place { host, address, port }) = self.kept.reach.get(&cert.print) {
            places.extend([Some(host), address.as_ref()].into_iter().flatten().map(|host| (host.clone(), *port)));
        }
        for host in value["hosts"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if !places.iter().any(|(known, at)| known == host && *at == port) {
                places.push((host.into(), port));
            }
        }
        let icon = [&value["customIcon"], &value["icon"]].into_iter().find_map(Value::as_str).unwrap_or("devices_other").into();
        Some(Computer { name: value["name"].as_str()?.into(), icon, has_own_icon: value["customIcon"].is_string(), places, cert })
    }

    /// Computers that were taken off the list and haven't been told, with their line.
    pub fn untold(&self) -> Vec<(Computer, Line)> {
        let gone = self.kept.untold.iter().filter_map(|print| self.list.get(&key_of(print)));
        gone.filter(|line| line.gone).filter_map(|line| Some((self.computer(line)?, line.clone()))).collect()
    }

    /// It was told, or doesn't know this computer anymore.
    pub fn told(&mut self, print: &str) -> Result<()> {
        self.keep(|kept| kept.untold.retain(|untold| untold != print))
    }

    /// The computer that signs in with this token.
    pub fn who(&self, token: &str) -> Option<String> {
        // Each is compared, so that the time it takes doesn't say which
        let matching = self.tokens.iter().fold(None, |found, (print, tokens)| if same(&tokens.ours, token) { Some(print) } else { found })?;
        self.list.present(&key_of(matching)).map(|_| matching.clone())
    }

    /// What this computer signs in at another one with.
    pub fn token_for(&self, other: &Cert) -> String {
        self.identity.tokens_with(other).theirs
    }

    /// What a computer that was removed hears when it signs in: its own line, gone.
    pub fn removed(&self, token: &str) -> Option<Line> {
        let mut gone = self.list.lines().values().filter(|line| line.gone && print_of(line).is_some());
        gone.rfind(|line| cert_of(line).is_some_and(|cert| same(&self.identity.tokens_with(&cert).ours, token))).cloned()
    }

    // Changing it

    /// Says where this computer is, once it's on the list. Only pairing puts it there.
    pub fn announce(&mut self, here: Here, port: u16) -> Result<bool> {
        (self.here, self.port) = (here, port);
        let own = self.own_line();
        self.edit(|list| {
            if list.present(&own.key).is_some() {
                own.put(list, 0);
            }
            Ok(())
        })
    }

    /// The same with what Cloud needs of it.
    pub fn say_for_cloud(&mut self, facts: Value) -> Result<bool> {
        self.cloud = Some(facts);
        let own = self.own_key();
        let Some(mut value) = self.list.present(&own).map(|line| line.value.clone()) else { return Ok(false) };
        value["cloud"] = self.cloud.clone().into();
        self.edit(|list| {
            list.set(&own, value);
            Ok(())
        })
    }

    /// Changes what the group says of Cloud. Each line that's started outlives whatever was said of it
    /// meanwhile where nobody has heard of this yet.
    pub fn change_cloud(&mut self, changes: Vec<Change>) -> Result<bool> {
        self.edit(|list| {
            for change in changes {
                match change {
                    Change::Start(key, value) => {
                        let past = list.get(&key).map_or(0, |line| line.life);
                        list.start(&key, value, past);
                    }
                    Change::End(key) => list.end(&key, None),
                }
            }
            Ok(())
        })
    }

    /// Vouches for every other computer, unless enough do already. True when that's news.
    pub fn vouch(&mut self) -> Result<bool> {
        let own = self.identity.cert.print.clone();
        let mut owed = Vec::new();
        let present = |print: &str| self.list.present(&key_of(print)).is_some();
        let words: Vec<Vouch> = self.list.lines().values().filter_map(Vouch::read).collect();
        for line in others(self.list.lines(), &own) {
            let Some(print) = print_of(line) else { continue };
            let standing: Vec<&Vouch> = words.iter().filter(|word| word.about == print && word.life == line.life && present(word.by)).collect();
            if standing.len() < VOUCHES && !standing.iter().any(|word| word.by == own) {
                owed.push((print.to_string(), line.life, self.identity.vouch(print, line.life)));
            }
        }
        self.edit(|list| {
            for (print, life, signature) in owed {
                list.start(&format!("{VOUCH}{print}/{own}"), json!({ "sig": signature }), life - 1);
            }
            Ok(())
        })
    }

    /// Takes what a listed computer knows. True when something is news here.
    pub fn hear(&mut self, from: &str, handed: Handed) -> Result<bool> {
        ensure!(self.list.present(&key_of(from)).is_some(), Trouble::Interrupted);
        let had_others = !self.others().is_empty();
        let changed = self.edit(|list| {
            let admitted = handed.admit(list.lines(), from);
            list.take(admitted);
            Ok(())
        })?;
        if changed && self.is_removed() && had_others {
            self.leave()?;
        }
        Ok(changed)
    }

    /// What this computer brings to one it's about to join.
    pub fn invite(&mut self) -> Result<Vec<Line>> {
        self.come_back()?;
        Ok(self.list.lines().values().cloned().collect())
    }

    /// The computer that typed this one's code joins, with the others it has.
    pub fn join(&mut self, from: &Cert, handed: Handed, seen: Option<String>, paired: &Paired) -> Result<Answer> {
        ensure!(from.print != self.identity.cert.print, Trouble::Itself);
        self.come_back()?;
        let own = self.own_line();
        let (own_key, key) = (own.key.clone(), key_of(&from.print));
        let mut fresh = false;
        self.list.edit(|list| {
            let itself = handed.find(&key).filter(|line| !line.gone).cloned().context("That computer didn't say who it is.")?;
            // This computer was removed there and hadn't heard: its own others are over
            if let Some(removed) = handed.find(&own_key).filter(|line| line.gone && line.value["stopped"] != true)
                && list.get(&own_key).is_some_and(|line| removed.life >= line.life)
            {
                forget(list, &own_key);
                own.put(list, removed.life);
            }
            let known = list.get(&key).cloned();
            let together = known.as_ref().is_some_and(|line| !line.gone);
            fresh = known.is_some_and(|line| line.gone && line.value["stopped"] != true && line.life >= itself.life);
            if together {
                list.take(handed.paired(paired));
                return Ok(());
            }
            let theirs: Vec<Line> = handed.iter().cloned().collect();
            let brought: Vec<&Line> = theirs.iter().filter(|line| !fresh || line.key == key).collect();
            // Home and the Cloud link stay this group's, where it has them
            let linked = list.get("cloud/link").is_some();
            let ours: Vec<Line> =
                list.lines().values().filter(|line| line.key.starts_with(HOME) && !line.gone || line.key.starts_with(CLOUD) && linked).cloned().collect();
            // A computer, panel or place that either side still has stays, whatever the other once removed
            let stays: BTreeSet<String> =
                theirs.iter().filter(|line| line.gone && joins(line) && list.present(&line.key).is_some()).map(|line| line.key.clone()).collect();
            let brings = |line: &Line| !stays.contains(&line.key) && (!fresh || line.key == key);
            list.take(handed.only(brings).paired(paired));
            for line in brought.iter().filter(|line| joins(line) && !line.gone) {
                if list.get(&line.key).is_some_and(|known| known.gone) {
                    list.start(&line.key, line.value.clone(), 0);
                }
            }
            for line in theirs.iter().filter(|line| stays.contains(&line.key)) {
                if let Some(mine) = list.present(&line.key).filter(|mine| mine.life <= line.life).cloned() {
                    list.start(&line.key, mine.value, line.life);
                }
            }
            for line in ours {
                let came = theirs.iter().find(|came| came.key == line.key).map_or(0, |came| came.life);
                list.start(&line.key, line.value, line.life.max(came));
                if line.gone {
                    list.end(&line.key, None);
                }
            }
            Ok(())
        })?;
        self.keep(|kept| kept.untold.retain(|print| *print != from.print))?;
        self.settle();
        self.seen(&from.print, seen)?;
        Ok(Answer { lines: self.list.lines().values().cloned().collect(), fresh })
    }

    /// The computer whose code was typed here took this one in, and answered with its list.
    pub fn joined(&mut self, other: &Cert, handed: Handed, fresh: bool, at: Place, paired: &Paired) -> Result<()> {
        let (own_key, key) = (self.own_key(), key_of(&other.print));
        ensure!(handed.find(&key).is_some_and(|line| !line.gone), Trouble::Interrupted);
        self.edit(|list| {
            if fresh {
                forget(list, &own_key);
            }
            list.take(handed.paired(paired));
            ensure!(list.present(&own_key).is_some() && list.present(&key).is_some(), Trouble::Interrupted);
            Ok(())
        })?;
        let seen = at.address.clone().unwrap_or_else(|| at.host.clone());
        self.keep(|kept| {
            kept.untold.retain(|print| *print != other.print);
            kept.reach.insert(other.print.clone(), at);
        })?;
        self.seen(&other.print, Some(seen))
    }

    /// Takes a computer off the list, for all of them.
    pub fn remove(&mut self, print: &str) -> Result<bool> {
        self.keep(|kept| {
            kept.untold.push(print.into());
            let over = kept.untold.len().saturating_sub(UNTOLD);
            kept.untold.drain(..over);
        })?;
        self.edit(|list| {
            list.end(&key_of(print), None);
            Ok(())
        })
    }

    /// A computer asked to be forgotten because its pairing stopped half way. It isn't removed: it
    /// may pair again as if it never had.
    pub fn stopped(&mut self, print: &str) -> Result<bool> {
        self.edit(|list| {
            if let Some(line) = list.present(&key_of(print)) {
                let mut value = line.value.clone();
                value["stopped"] = true.into();
                list.end(&key_of(print), Some(value));
            }
            Ok(())
        })
    }

    /// Names a computer, or this one, for all of them.
    pub fn rename(&mut self, print: Option<&str>, name: &str) -> Result<bool> {
        self.describe(print, "name", name.into(), |kept| kept.name = Some(name.into()))
    }

    /// Gives a computer this icon for all of them, or that of what it is.
    pub fn choose_icon(&mut self, print: Option<&str>, icon: Option<&str>) -> Result<bool> {
        self.describe(print, "customIcon", icon.into(), |kept| kept.custom_icon = icon.map(Into::into))
    }

    /// `keep` is for this computer while it has no line.
    fn describe(&mut self, print: Option<&str>, field: &str, to: Value, keep: impl FnOnce(&mut Kept)) -> Result<bool> {
        let key = key_of(print.unwrap_or(&self.identity.cert.print));
        if self.list.present(&key).is_none() {
            ensure!(print.is_none(), Trouble::Interrupted);
            self.keep(keep)?;
            return Ok(true);
        }
        self.edit(|list| {
            if let Some(line) = list.present(&key) {
                let mut value = line.value.clone();
                value[field] = to;
                list.set(&key, value);
            }
            Ok(())
        })
    }

    /// Adds a place for backups, or changes it, for all of them.
    pub fn put_location(&mut self, location: Value) -> Result<bool> {
        let key = format!("{LOCATION}{}", location["id"].as_str().context("a place for backups has an ID")?);
        self.edit(|list| {
            list.start(&key, location, 0);
            Ok(())
        })
    }

    /// Has all of them have this panel, also after it was removed if that's `again`. v0.5 fills in which version.
    pub fn name_panel(&mut self, id: &str, again: bool) -> Result<bool> {
        ensure!(is_panel_id(id), "{id:?} isn't a panel's ID");
        let key = format!("{PANEL}{id}");
        self.edit(|list| {
            if list.get(&key).is_none_or(|line| line.gone && again) {
                list.start(&key, true.into(), 0);
            }
            Ok(())
        })
    }

    pub fn end_panel(&mut self, id: &str) -> Result<bool> {
        self.edit(|list| {
            // One that was never there would come with the next computer that has it
            if list.get(&format!("{PANEL}{id}")).is_none() {
                list.start(&format!("{PANEL}{id}"), true.into(), 0);
            }
            list.end(&format!("{PANEL}{id}"), None);
            list.end(&format!("{RUNS}{id}"), None);
            Ok(())
        })
    }

    /// This one of a panel runs here, which is news when none runs a newer one. With `is_new_build` it's also news when
    /// they run another build of the same version.
    pub fn raise(&mut self, id: &str, runs: &Runs, is_new_build: bool) -> Result<bool> {
        let key = format!("{RUNS}{id}");
        self.edit(|list| {
            if list.present(&key).and_then(Runs::read).is_none_or(|known| runs.version > known.version || is_new_build && runs.beats(&known)) {
                let mut value = json!({ "version": runs.version.to_string() });
                if let Some(build) = &runs.build {
                    value["build"] = build.as_str().into();
                }
                list.start(&key, value, 0);
            }
            Ok(())
        })
    }

    /// Has all of them have what someone uploaded. When it isn't `new`, only if they never heard of one.
    pub fn put_upload(&mut self, id: &str, upload: &Upload, new: bool) -> Result<bool> {
        ensure!(is_panel_id(id), "{id:?} isn't a panel's ID");
        let (key, value) = (format!("{UPLOAD}{id}"), serde_json::to_value(upload)?);
        self.edit(|list| {
            if new || list.get(&key).is_none() {
                list.start(&key, value, 0);
            }
            Ok(())
        })
    }

    pub fn end_upload(&mut self, id: &str) -> Result<bool> {
        self.edit(|list| {
            list.end(&format!("{UPLOAD}{id}"), None);
            Ok(())
        })
    }

    /// The newest of each panel that runs anywhere.
    pub fn runs(&self) -> BTreeMap<String, Runs> {
        self.lines().values().filter(|line| !line.gone).filter_map(|line| Some((line.key.strip_prefix(RUNS)?.into(), Runs::read(line)?))).collect()
    }

    /// Those that someone uploaded, with nothing for one that was removed.
    pub fn uploads(&self) -> BTreeMap<String, Option<Upload>> {
        let one = |line: &Line| {
            let id = line.key.strip_prefix(UPLOAD)?;
            let upload = if line.gone { None } else { Some(serde_json::from_value(line.value.clone()).ok()?) };
            Some((id.into(), upload))
        };
        self.lines().values().filter_map(one).collect()
    }

    pub fn put_home(&mut self, layout: &str, value: Value) -> Result<bool> {
        ensure!(["window", "phone"].contains(&layout) && value.is_object(), "that isn't how Home is arranged");
        self.edit(|list| {
            list.start(&format!("{HOME}{layout}"), value, 0);
            Ok(())
        })
    }

    /// Takes one away from all of them.
    pub fn forget_location(&mut self, id: &str) -> Result<bool> {
        self.edit(|list| {
            list.end(&format!("{LOCATION}{id}"), None);
            Ok(())
        })
    }

    /// A computer answered here, or called from there.
    pub fn reached(&mut self, print: &str, host: &str, port: u16) -> Result<()> {
        let known = self.kept.reach.get(print);
        if !known.is_some_and(|at| at.port == port && (at.host == host || at.address.as_deref() == Some(host))) {
            // A name keeps finding it when its address changes
            let name = known.filter(|at| at.port == port && at.host.to_lowercase().ends_with(".local")).map(|at| at.host.clone());
            let address = name.is_some().then(|| host.to_string());
            let place = Place { host: name.unwrap_or_else(|| host.into()), address, port };
            self.keep(|kept| drop(kept.reach.insert(print.into(), place)))?;
        }
        self.seen(print, Some(host.into()))
    }

    /// Where a computer is best called from now on.
    pub fn found_at(&mut self, print: &str, place: Place) -> Result<()> {
        let seen = place.host.clone();
        self.keep(|kept| drop(kept.reach.insert(print.into(), place)))?;
        self.seen(print, Some(seen))
    }

    /// Where a computer was seen, which the others could reach it at too.
    pub fn seen(&mut self, print: &str, host: Option<String>) -> Result<()> {
        let key = key_of(print);
        self.edit(|list| {
            if let Some(line) = list.present(&key) {
                let mut value = line.value.clone();
                value["hosts"] = with_hosts(&value["hosts"], host);
                list.set(&key, value);
            }
            Ok(())
        })?;
        Ok(())
    }

    fn come_back(&mut self) -> Result<()> {
        let own = self.own_line();
        self.edit(|list| {
            own.put(list, 0);
            Ok(())
        })?;
        Ok(())
    }

    fn is_removed(&self) -> bool {
        self.list.get(&self.own_key()).is_some_and(|line| line.gone)
    }

    /// This computer was removed, so the others are over for it.
    fn leave(&mut self) -> Result<()> {
        let key = self.own_key();
        let of_line = |field: &str| self.list.get(&key).map(|line| line.value[field].clone()).filter(|value| !value.is_null());
        let (name, icon) = (of_line("name"), of_line("customIcon"));
        self.keep(|kept| (kept.name, kept.custom_icon) = (name.and_then(|name| name.as_str().map(Into::into)), icon))?;
        self.edit(|list| {
            forget(list, &key);
            Ok(())
        })?;
        Ok(())
    }

    fn own_key(&self) -> String {
        key_of(&self.identity.cert.print)
    }

    fn own_line(&self) -> OwnLine {
        OwnLine {
            key: self.own_key(),
            cert: self.identity.cert.pem.clone(),
            here: self.here.clone(),
            port: self.port,
            name: self.kept.name.clone(),
            icon: self.kept.custom_icon.clone().unwrap_or_default(),
            cloud: self.cloud.clone(),
        }
    }

    fn edit(&mut self, change: impl FnOnce(&mut Draft) -> Result<()>) -> Result<bool> {
        let ((), changed) = self.list.edit(change)?;
        if changed {
            self.settle();
        }
        Ok(changed)
    }

    /// Exactly the computers on the list are let in.
    fn settle(&mut self) {
        let mut before = std::mem::take(&mut self.tokens);
        for line in others(self.list.lines(), &self.identity.cert.print) {
            if let Some(cert) = cert_of(line) {
                let tokens = before.remove(&cert.print).unwrap_or_else(|| self.identity.tokens_with(&cert));
                self.tokens.insert(cert.print, tokens);
            }
        }
    }

    fn keep(&mut self, change: impl FnOnce(&mut Kept)) -> Result<()> {
        let mut kept = self.kept.clone();
        change(&mut kept);
        if kept != self.kept {
            store::save(&self.file, &kept).with_context(|| format!("can't write {}", self.file.display()))?;
            self.kept = kept;
        }
        Ok(())
    }
}

fn key_of(print: &str) -> String {
    format!("{COMPUTER}{print}")
}

fn others<'a>(lines: &'a Lines, own: &str) -> impl Iterator<Item = &'a Line> {
    lines.values().filter(move |line| !line.gone && print_of(line).is_some_and(|print| print != own))
}

/// What two groups say together once they pair, whatever one of them removed before.
fn joins(line: &Line) -> bool {
    [COMPUTER, PANEL, UPLOAD, LOCATION].iter().any(|kind| line.key.starts_with(kind))
}

/// What this computer says of itself.
struct OwnLine {
    key: String,
    cert: String,
    here: Here,
    port: u16,
    /// What was chosen while it was on its own.
    name: Option<String>,
    icon: Value,
    cloud: Option<Value>,
}

impl OwnLine {
    /// `past` is a life that it must outlive.
    fn put(&self, list: &mut Draft, past: u64) {
        let line = list.get(&self.key).cloned();
        let mut value = line.as_ref().map_or_else(|| json!({}), |line| line.value.clone());
        if let Some(value) = value.as_object_mut() {
            value.remove("stopped");
            if line.as_ref().is_some_and(|line| line.gone) {
                value.insert("customIcon".into(), self.icon.clone());
                if let Some(name) = &self.name {
                    value.insert("name".into(), name.clone().into());
                }
            }
            value.entry("name").or_insert_with(|| self.name.clone().unwrap_or_else(|| self.here.name.clone()).into());
            value.entry("customIcon").or_insert_with(|| self.icon.clone());
            value.insert("cert".into(), self.cert.clone().into());
            value.insert("port".into(), self.port.into());
            value.insert("icon".into(), self.here.icon.clone().into());
            if let Some(cloud) = &self.cloud {
                value.insert("cloud".into(), cloud.clone());
            }
        }
        value["hosts"] = with_hosts(&value["hosts"], self.here.hosts.iter().cloned());
        match line {
            Some(line) if !line.gone => list.set(&self.key, value),
            _ => list.start(&self.key, value, past),
        }
    }
}

/// Only this computer's own line stays, so that it comes back as more than was removed, and what
/// it needs without the others: where its backups go, and its Home.
fn forget(list: &mut Draft, own: &str) {
    list.end(own, None);
    list.keep(|line| line.key == own || line.key.starts_with(LOCATION) || line.key.starts_with(HOME));
}

/// These hosts, with the new ones first. Past the most there may be, the oldest go.
fn with_hosts(hosts: &Value, seen: impl IntoIterator<Item = String>) -> Value {
    let known: Vec<String> = hosts.as_array().into_iter().flatten().filter_map(Value::as_str).map(Into::into).collect();
    let mut all: Vec<String> = seen.into_iter().filter(|host| is_address(host) && !known.contains(host)).collect();
    all.extend(known);
    all.truncate(HOSTS);
    all.into()
}

/// Whether another computer could use this address too.
fn is_address(host: &str) -> bool {
    let local = host.parse::<std::net::IpAddr>().is_ok_and(|address| address.to_canonical().is_loopback());
    // A zone (fe80::1%eth0) is the computer's own
    !host.is_empty() && !local && host != "localhost" && !host.contains('%')
}
