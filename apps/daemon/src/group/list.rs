//! The facts every computer of the group holds the same copy of, in `local/shared.json`: one line
//! for each name, and of two the newest stands. It knows nothing about computers; what may get in
//! from another one is `admission`'s to say.
//!
//! "Newest" is counted, never timed, so a wrong clock decides nothing. A line taken out stays, as
//! gone, so that a computer that missed it can't bring it back. Only `start` can, which begins its
//! next life.
use std::{collections::BTreeMap, path::PathBuf};

use anyhow::{Context, Result};
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::admission::Admitted;

const LINES: usize = 2000;
/// The most a line's value may hold as JSON, in UTF-16 units: v0.5 counts them so.
pub const VALUE: usize = 16 * 1024;
/// Far past any real count, and far below where v0.5 can't count by one anymore.
const COUNT: u64 = 1 << 48;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Line {
    pub key: String,
    pub value: Value,
    /// The print of the computer that wrote it.
    pub by: String,
    pub count: u64,
    pub life: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gone: bool,
}

impl Line {
    /// Whether it's within the limits every computer keeps to.
    pub fn fits(&self) -> bool {
        let units = |text: &str| text.encode_utf16().count();
        (1..=256).contains(&units(&self.key))
            && units(&self.by) <= 128
            && (1..COUNT).contains(&self.count)
            && (1..COUNT).contains(&self.life)
            && units(&self.value.to_string()) <= VALUE
    }

    /// Whether it's what stands when both are known.
    pub fn wins(&self, other: &Self) -> bool {
        (self.life, self.gone, self.count, &self.by) > (other.life, other.gone, other.count, &other.by)
    }
}

pub type Lines = BTreeMap<String, Line>;

pub struct List {
    file: PathBuf,
    /// This computer's print, which it writes lines by.
    own: String,
    /// What the file says.
    lines: Lines,
}

#[derive(Serialize, Deserialize)]
struct File<L> {
    lines: L,
}

impl List {
    pub fn load(file: PathBuf, own: String) -> Result<Self> {
        let kept: Option<File<Vec<Line>>> = store::load(&file).with_context(|| format!("can't read {}", file.display()))?;
        let lines = kept.map_or_else(Vec::new, |kept| kept.lines);
        Ok(Self { file, own, lines: lines.into_iter().map(|line| (line.key.clone(), line)).collect() })
    }

    pub fn lines(&self) -> &Lines {
        &self.lines
    }

    pub fn get(&self, key: &str) -> Option<&Line> {
        self.lines.get(key)
    }

    /// The line, unless it's gone.
    pub fn present(&self, key: &str) -> Option<&Line> {
        self.get(key).filter(|line| !line.gone)
    }

    /// Makes several changes as one: they're saved together once all are made, and none is kept
    /// when `change` fails. Says whether anything changed.
    pub fn edit<T>(&mut self, change: impl FnOnce(&mut Draft) -> Result<T>) -> Result<(T, bool)> {
        let mut draft = Draft { lines: self.lines.clone(), own: self.own.clone() };
        let done = change(&mut draft)?;
        let changed = draft.lines != self.lines;
        if changed {
            store::save(&self.file, &File { lines: draft.lines.values().collect::<Vec<_>>() })
                .with_context(|| format!("can't write {}", self.file.display()))?;
            self.lines = draft.lines;
        }
        Ok((done, changed))
    }
}

/// The list while it's being changed.
pub struct Draft {
    lines: Lines,
    own: String,
}

impl Draft {
    pub fn lines(&self) -> &Lines {
        &self.lines
    }

    pub fn get(&self, key: &str) -> Option<&Line> {
        self.lines.get(key)
    }

    pub fn present(&self, key: &str) -> Option<&Line> {
        self.get(key).filter(|line| !line.gone)
    }

    /// Changes a line that's there, or adds one that never was. One that's gone stays so.
    pub fn set(&mut self, key: &str, value: Value) {
        let life = match self.get(key) {
            Some(line) if line.gone || line.value == value => return,
            Some(line) => line.life,
            None => 1,
        };
        self.put(key, value, life, false);
    }

    /// Adds a line, or brings back a gone one. `past` is a life it must outlive.
    pub fn start(&mut self, key: &str, value: Value, past: u64) {
        let life = self.get(key).map_or(1, |line| line.life + u64::from(line.gone));
        self.put(key, value, life.max(past + 1), false);
    }

    /// Takes a line out for good. `value` is what it says last, when that's something else.
    pub fn end(&mut self, key: &str, value: Option<Value>) {
        if let Some(line) = self.present(key).cloned() {
            self.put(key, value.unwrap_or(line.value), line.life, true);
        }
    }

    /// Another computer's lines: those that are newer stand. One too many is left out alone, so a
    /// full list still hears of changes and removals.
    pub fn take(&mut self, lines: Admitted) {
        for line in lines.into_lines() {
            match self.get(&line.key) {
                Some(known) if !line.wins(known) => {}
                None if self.lines.len() >= LINES => eprintln!("papercrane: the shared list is full, without {}", line.key),
                _ => drop(self.lines.insert(line.key.clone(), line)),
            }
        }
    }

    /// Forgets every other line, without saying that it's gone.
    pub fn keep(&mut self, which: impl Fn(&Line) -> bool) {
        self.lines.retain(|_, line| which(line));
    }

    fn put(&mut self, key: &str, value: Value, life: u64, gone: bool) {
        let count = self.lines.values().map(|line| line.count).max().unwrap_or(0) + 1;
        self.lines.insert(key.into(), Line { key: key.into(), value, by: self.own.clone(), count, life, gone });
    }
}
