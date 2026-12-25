//! What each panel shares with itself on the other computers: `sync/<panel id>.json`.
//!
//! A change carries who made it and a number past every number known there. `seen` says how much of
//! each one's changes were heard. So a line that a computer doesn't hold, though it heard that
//! change, was taken out there, and nothing has to be kept of what's gone. That holds only when all
//! of a list is heard together: one with a line that makes no sense is refused whole.
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs, io,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, ensure};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Far more than a panel may share: the lists of several computers that met.
const LINES: usize = 2000;
/// What one panel may share: small things, not a database.
const VALUES: usize = 200;
const TOTAL: usize = 256 * 1024;
const VALUE: usize = 16 * 1024;
const KEY: usize = 256;
/// Far past any real count, and far below where v0.5 can't count by one anymore.
const COUNT: u64 = 1 << 48;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Line {
    key: String,
    value: Value,
    by: String,
    count: u64,
}

impl Line {
    fn fits(&self) -> bool {
        is_key(&self.key) && !self.value.is_null() && size(&self.value) <= VALUE
    }

    fn is(&self, other: &Self) -> bool {
        (self.count, &self.by) == (other.count, &other.by)
    }
}

#[derive(Serialize, Deserialize)]
struct Written {
    #[serde(rename = "self")]
    own: String,
    lines: Vec<Line>,
    seen: BTreeMap<String, u64>,
}

/// One panel's values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "Written", into = "Written")]
pub struct Values {
    /// What this file's changes are made as. A lost file's changes are never taken for its next one's.
    own: String,
    lines: BTreeMap<String, Line>,
    seen: BTreeMap<String, u64>,
}

impl TryFrom<Written> for Values {
    type Error = anyhow::Error;

    fn try_from(Written { own, lines, seen }: Written) -> Result<Self> {
        let is_writer = |by: &str| by.len() == 16 && by.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        let sound = is_writer(&own)
            && seen.iter().all(|(by, count)| is_writer(by) && (1..COUNT).contains(count))
            && lines.iter().all(|line| line.fits() && line.count > 0 && seen.get(&line.by).is_some_and(|seen| *seen >= line.count));
        ensure!(sound, "a list of shared values makes no sense, so none of it is taken");
        Ok(Self { own, lines: lines.into_iter().map(|line| (line.key.clone(), line)).collect(), seen })
    }
}

impl From<Values> for Written {
    fn from(Values { own, lines, seen }: Values) -> Self {
        Self { own, lines: lines.into_values().collect(), seen }
    }
}

impl Values {
    fn new() -> Result<Self> {
        Ok(Self { own: writer()?, lines: BTreeMap::new(), seen: BTreeMap::new() })
    }

    fn seen(&self, by: &str) -> u64 {
        self.seen.get(by).copied().unwrap_or_default()
    }

    fn set(&mut self, key: &str, value: Value) {
        let count = self.seen.values().max().unwrap_or(&0) + 1;
        self.lines.insert(key.into(), Line { key: key.into(), value, by: self.own.clone(), count });
        self.seen.insert(self.own.clone(), count);
    }

    /// Takes over what another computer changed.
    fn take(&mut self, theirs: &Self) -> Result<()> {
        // It forgot changes of its own: it hears them first, and makes what it changed since anew
        if self.seen(&theirs.own) > theirs.seen(&theirs.own) {
            return Ok(());
        }
        if theirs.seen(&self.own) > self.seen(&self.own) {
            self.remember(theirs)?;
        }
        let mut lines = BTreeMap::new();
        for key in self.lines.keys().chain(theirs.lines.keys()).collect::<BTreeSet<_>>() {
            let (own, other) = (self.lines.get(key), theirs.lines.get(key));
            let stands = match (own, other) {
                (Some(own), Some(other)) if own.is(other) => Some(own),
                // One that the other side heard and no longer holds was changed or taken out there
                _ => {
                    let own = own.filter(|line| theirs.seen(&line.by) < line.count);
                    let other = other.filter(|line| self.seen(&line.by) < line.count);
                    own.into_iter().chain(other).max_by_key(|line| (line.count, &line.by))
                }
            };
            lines.extend(stands.map(|line| (key.clone(), line.clone())));
        }
        ensure!(lines.len() <= LINES, "the computers share more than {LINES} values of one panel");
        self.lines = lines;
        for (by, count) in &theirs.seen {
            let seen = self.seen.entry(by.clone()).or_default();
            *seen = (*seen).max(*count);
        }
        Ok(())
    }

    /// Another computer heard changes that this one doesn't remember making: the file is an older
    /// copy, put back. What was changed here since then is made anew, or it would be taken for
    /// something long taken out. Nothing of the forgotten changes counts as heard here.
    /// v0.5 can't tell either when this one has since made as many changes as it forgot.
    fn remember(&mut self, theirs: &Self) -> Result<()> {
        let was = std::mem::replace(&mut self.own, writer()?);
        let mut count = self.seen.values().chain(theirs.seen.values()).max().copied().unwrap_or_default();
        self.seen.remove(&was);
        for line in self.lines.values_mut().filter(|line| line.by == was) {
            let known = theirs.lines.get(&line.key).is_some_and(|other| other.count > line.count || other == line);
            if !known {
                count += 1;
                (line.by, line.count) = (self.own.clone(), count);
                self.seen.insert(self.own.clone(), count);
            }
        }
        Ok(())
    }

    /// The same on every computer that holds the same. `None` when nothing was ever shared.
    fn fingerprint(&self) -> Option<String> {
        if self.seen.is_empty() {
            return None;
        }
        let lines = self.lines.values().map(|line| json!([line.key, line.by, line.count]).to_string());
        let mut said: Vec<String> = lines.chain(self.seen.iter().map(|(by, count)| json!([by, count]).to_string())).collect();
        // As JavaScript does, which v0.5 is written in
        said.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        Some(BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(said.join("\n"))))
    }
}

pub struct Shared {
    folder: PathBuf,
    /// Those read so far, by panel.
    panels: HashMap<String, Values>,
}

impl Shared {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder, panels: HashMap::new() }
    }

    /// What a panel shares, by name: `<field>/<name>`.
    pub fn values(&mut self, panel: &str) -> Result<BTreeMap<String, Value>> {
        Ok(self.of(panel)?.lines.iter().map(|(key, line)| (key.clone(), line.value.clone())).collect())
    }

    /// Changes one value, or takes it out when it's `null`. False when it already was so.
    pub fn set(&mut self, panel: &str, key: &str, value: Value) -> Result<bool> {
        ensure!(is_key(key), "a shared value is named <field>/<name>, in at most {KEY} characters");
        let mut next = self.of(panel)?.clone();
        if next.lines.get(key).map_or(&Value::Null, |line| &line.value) == &value {
            return Ok(false);
        }
        let new = size(&value);
        ensure!(new <= VALUE, "a shared value holds at most {} KB", VALUE / 1024);
        next.lines.remove(key);
        if !value.is_null() {
            ensure!(next.lines.len() < VALUES, "a panel shares at most {VALUES} values");
            ensure!(next.lines.values().map(|line| size(&line.value)).sum::<usize>() + new <= TOTAL, "a panel shares at most {} KB", TOTAL / 1024);
            next.set(key, value);
        }
        self.save(panel, next)?;
        Ok(true)
    }

    pub fn forget(&mut self, panel: &str) -> Result<()> {
        ensure!(is_panel(panel), "{panel:?} isn't a panel's ID");
        match fs::remove_file(self.file(panel)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
        self.panels.remove(panel);
        Ok(())
    }

    /// Another computer's values of a panel. Says whether any is something else here now.
    pub fn take(&mut self, panel: &str, theirs: &Values) -> Result<bool> {
        let was = self.of(panel)?;
        let mut next = was.clone();
        next.take(theirs)?;
        if next == *was {
            return Ok(false);
        }
        let news = next.lines != was.lines;
        self.save(panel, next)?;
        Ok(news)
    }

    /// What another computer takes.
    pub fn list(&mut self, panel: &str) -> Result<Values> {
        Ok(self.of(panel)?.clone())
    }

    pub fn fingerprints(&mut self) -> Result<BTreeMap<String, String>> {
        let mut prints = BTreeMap::new();
        for panel in self.known()? {
            let print = self.of(&panel)?.fingerprint();
            prints.extend(print.map(|print| (panel, print)));
        }
        Ok(prints)
    }

    /// The panels that another computer doesn't hold the same of.
    pub fn differing(&mut self, theirs: &BTreeMap<String, String>) -> Result<Vec<String>> {
        let own = self.fingerprints()?;
        let panels: BTreeSet<&String> = own.keys().chain(theirs.keys().filter(|panel| is_panel(panel))).collect();
        Ok(panels.into_iter().filter(|panel| own.get(*panel) != theirs.get(*panel)).cloned().collect())
    }

    fn known(&self) -> Result<Vec<String>> {
        let files = match fs::read_dir(&self.folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            files => files.with_context(|| format!("can't read {}", self.folder.display()))?,
        };
        let names = files.filter_map(|file| Some(file.ok()?.file_name().to_str()?.strip_suffix(".json")?.to_string()));
        Ok(names.filter(|name| is_panel(name)).collect())
    }

    fn of(&mut self, panel: &str) -> Result<&mut Values> {
        // It names a file, whoever says it
        ensure!(is_panel(panel), "{panel:?} isn't a panel's ID");
        if !self.panels.contains_key(panel) {
            let file = self.file(panel);
            let kept = match store::load(&file) {
                Err(error) if error.kind() == io::ErrorKind::InvalidData || error.kind() == io::ErrorKind::UnexpectedEof => {
                    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
                    let aside = file.with_extension(format!("json.corrupt-{now}"));
                    fs::rename(&file, &aside)?;
                    // What the other computers hold of it comes back from them
                    eprintln!("papercrane: {} can't be read, and is kept as {}: {error}", file.display(), aside.display());
                    None
                }
                kept => kept.with_context(|| format!("can't read {}", file.display()))?,
            };
            self.panels.insert(panel.into(), kept.map_or_else(Values::new, Ok)?);
        }
        self.panels.get_mut(panel).context("it was just read")
    }

    fn save(&mut self, panel: &str, next: Values) -> Result<()> {
        let file = self.file(panel);
        store::save(&file, &next).with_context(|| format!("can't write {}", file.display()))?;
        self.panels.insert(panel.into(), next);
        Ok(())
    }

    fn file(&self, panel: &str) -> PathBuf {
        self.folder.join(format!("{panel}.json"))
    }
}

/// As v0.5 counts it: the JSON in UTF-16 units.
fn size(value: &Value) -> usize {
    value.to_string().encode_utf16().count()
}

fn is_key(key: &str) -> bool {
    key.encode_utf16().count() <= KEY && key.matches('/').count() == 1
}

/// Whether it's a panel's ID, which is also safe as a file's name.
fn is_panel(id: &str) -> bool {
    let fits = |part: &str| {
        part.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
            && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    };
    id.len() <= 128 && id.split('.').all(fits)
}

fn writer() -> Result<String> {
    let mut random = [0; 8];
    getrandom::fill(&mut random)?;
    Ok(format!("{:016x}", u64::from_be_bytes(random)))
}
