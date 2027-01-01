//! What a computer knows of a folder that's the same on several: which version of each file it has, and of those
//! that are gone that they are.
use std::{
    cmp::Ordering,
    collections::BTreeMap,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, BufWriter, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use paper::store;
use serde::{Deserialize, Serialize};

use crate::{Problem, Result, random};

/// How often a file was changed by each computer. One version comes after another when it has all of its changes.
pub type Version = BTreeMap<String, u64>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    Gone,
    Folder,
    File {
        size: u64,
        /// The SHA-256 of what it holds, in hex.
        sum: String,
        /// Milliseconds since 1970.
        modified: u64,
        /// It can be run as a program. Windows doesn't say.
        runs: bool,
    },
}

impl What {
    /// Which of two is kept when neither comes after the other: what's there before what's gone, a folder before a
    /// file, and then the last one.
    fn rank(&self) -> (u8, u64, &str, bool) {
        match self {
            Self::Gone => (0, 0, "", false),
            Self::File { sum, modified, runs, .. } => (1, *modified, sum, *runs),
            Self::Folder => (2, 0, "", false),
        }
    }

    pub fn sum(&self) -> Option<&str> {
        if let Self::File { sum, .. } = self { Some(sum) } else { None }
    }

    /// The same but for when it was changed.
    pub fn is(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::File { sum, runs, .. }, Self::File { sum: other, runs: other_runs, .. }) => (sum, runs) == (other, other_runs),
            _ => self == other,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub version: Version,
    /// The name of the computer that changed it last.
    pub by: String,
    pub what: What,
}

/// By path.
pub type Entries = BTreeMap<String, Entry>;

/// `None` when each has a change that the other doesn't.
pub fn compare(a: &Version, b: &Version) -> Option<Ordering> {
    let has_all = |a: &Version, b: &Version| b.iter().all(|(by, count)| a.get(by).is_some_and(|own| own >= count));
    match (has_all(a, b), has_all(b, a)) {
        (true, true) => Some(Ordering::Equal),
        (true, false) => Some(Ordering::Greater),
        (false, true) => Some(Ordering::Less),
        (false, false) => None,
    }
}

fn joined(a: &Version, b: &Version) -> Version {
    let mut all = a.clone();
    for (by, count) in b {
        let own = all.entry(by.clone()).or_default();
        *own = (*own).max(*count);
    }
    all
}

/// What to do about a file when another computer has this of it.
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// Nothing on the disk: this is what's known of it now.
    Know(Entry),
    /// Make it this, which the other computer has. What's here stays too, by another name, when it's `aside`.
    Take {
        entry: Entry,
        aside: bool,
    },
    Remove(Entry),
}

/// Every computer comes to the same, whichever it hears first.
pub fn step(mine: Option<&Entry>, theirs: &Entry) -> Option<Step> {
    let take = |entry: Entry, aside| match entry.what {
        What::Gone => Step::Remove(entry),
        _ => Step::Take { entry, aside },
    };
    let Some(mine) = mine else {
        return Some(if theirs.what == What::Gone { Step::Know(theirs.clone()) } else { take(theirs.clone(), false) });
    };
    let same = mine.what.is(&theirs.what);
    match compare(&mine.version, &theirs.version) {
        Some(Ordering::Greater) => return None,
        Some(Ordering::Equal) if same => return None,
        Some(Ordering::Less) => return Some(if same { Step::Know(theirs.clone()) } else { take(theirs.clone(), false) }),
        _ => {}
    }
    let first = if (theirs.what.rank(), &theirs.by) > (mine.what.rank(), &mine.by) { theirs } else { mine };
    let entry = Entry { version: joined(&mine.version, &theirs.version), ..first.clone() };
    if same {
        return (entry != *mine).then_some(Step::Know(entry));
    }
    if first == mine {
        // Whoever has the other one keeps that too, by another name, and then says that this comes after it. If this
        // computer said so, the other one would be replaced like an old version.
        return None;
    }
    let aside = mine.what.sum().is_some_and(|sum| theirs.what.sum() != Some(sum));
    Some(take(entry, aside))
}

/// How a file is on the disk, for telling that it's another one now without reading it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stamp {
    size: u64,
    /// Seconds and nanoseconds since 1970.
    modified: (u64, u32),
    /// On Windows, that's when it was made.
    number: u64,
    runs: bool,
}

impl Stamp {
    pub fn of(about: &Metadata) -> Self {
        let modified = about.modified().ok().and_then(|own| own.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
        #[cfg(unix)]
        let (number, runs) = {
            use std::os::unix::fs::MetadataExt;
            (about.ino(), about.mode() & 0o100 != 0)
        };
        #[cfg(windows)]
        let (number, runs) = (std::os::windows::fs::MetadataExt::creation_time(about), false);
        Self { size: about.len(), modified: (modified.as_secs(), modified.subsec_nanos()), number, runs }
    }

    pub fn runs(&self) -> bool {
        self.runs
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Own {
    #[serde(flatten)]
    pub entry: Entry,
    /// Of a file that's there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stamp: Option<Stamp>,
    /// When it was last different, among all changes since this was read.
    #[serde(skip)]
    pub turn: u64,
}

#[derive(Serialize, Deserialize)]
struct Head {
    /// What this computer's changes are counted by. Another list never has the same one.
    own: String,
}

#[derive(Serialize, Deserialize)]
struct Line {
    path: String,
    #[serde(flatten)]
    own: Own,
}

/// It's kept in a file that each change is added to, by lines. Losing some of them, or all, is no harm: what's on the
/// disk then is a change that the other computers have already, or one that both keep. It never deletes anything.
pub struct Index {
    file: PathBuf,
    log: BufWriter<File>,
    /// How many lines are in it.
    lines: usize,
    own: String,
    all: BTreeMap<String, Own>,
    turn: u64,
}

impl Index {
    pub fn open(file: &Path) -> Result<Self> {
        let of = |error: io::Error| Problem::from(error).of(file.display());
        let text = match fs::read_to_string(file) {
            Ok(text) => text,
            Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::InvalidData) => String::new(),
            Err(error) => return Err(of(error)),
        };
        let (own, all) = Self::read(&text).map_or_else(|| Ok::<_, Problem>((random(8)?, BTreeMap::new())), Ok)?;
        let log = Self::write(file, &own, &all).map_err(of)?;
        Ok(Self { file: file.into(), log, lines: all.len(), own, all, turn: 0 })
    }

    /// The last line can be cut off. Another one that makes no sense means that none of them can be trusted.
    fn read(text: &str) -> Option<(String, BTreeMap<String, Own>)> {
        let mut lines = text.split_inclusive('\n');
        let head: Head = serde_json::from_str(lines.next()?).ok()?;
        let mut all = BTreeMap::new();
        for line in lines {
            match serde_json::from_str::<Line>(line) {
                Ok(line) => drop(all.insert(line.path, line.own)),
                Err(_) if !line.ends_with('\n') => {}
                Err(error) => {
                    eprintln!("what's known of a synced folder makes no sense, so all of it is compared anew: {error}");
                    return None;
                }
            }
        }
        Some((head.own, all))
    }

    /// Writes all of it anew, without what was changed since.
    fn write(file: &Path, own: &str, all: &BTreeMap<String, Own>) -> io::Result<BufWriter<File>> {
        store::write(file, |out| {
            let mut add = |line: String| out.write_all((line + "\n").as_bytes()).map_err(serde_json::Error::io);
            add(serde_json::to_string(&Head { own: own.into() })?)?;
            all.iter().try_for_each(|(path, own)| add(serde_json::to_string(&Line { path: path.clone(), own: own.clone() })?))
        })?;
        Ok(BufWriter::new(OpenOptions::new().append(true).open(file)?))
    }

    pub fn all(&self) -> &BTreeMap<String, Own> {
        &self.all
    }

    pub fn entry(&self, path: &str) -> Option<&Entry> {
        self.all.get(path).map(|own| &own.entry)
    }

    /// The last change. Each has a higher number than those before.
    pub fn turn(&self) -> u64 {
        self.turn
    }

    /// This is what's here of it now.
    pub fn know(&mut self, path: &str, entry: Entry, stamp: Option<Stamp>) -> Result<()> {
        let is_other = self.entry(path) != Some(&entry);
        if is_other {
            self.turn += 1;
        }
        let turn = if is_other { self.turn } else { self.all[path].turn };
        let line = Line { path: path.into(), own: Own { entry, stamp, turn } };
        let text = serde_json::to_string(&line).map_err(Problem::system)? + "\n";
        self.all.insert(line.path, line.own);
        self.lines += 1;
        Ok(self.log.write_all(text.as_bytes())?)
    }

    /// Something was done to it here.
    pub fn change(&mut self, path: &str, by: &str, what: What, stamp: Option<Stamp>) -> Result<()> {
        let mut version = self.entry(path).map(|own| own.version.clone()).unwrap_or_default();
        let count = version.entry(self.own.clone()).or_default();
        // An older list that was put back from a backup doesn't count the same changes again
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos() as u64);
        *count = (*count + 1).max(now);
        self.know(path, Entry { version, by: by.into(), what }, stamp)
    }

    /// Saves what was changed.
    pub fn flush(&mut self) -> Result<()> {
        self.log.flush()?;
        if self.lines > self.all.len() * 2 + 1000 {
            self.log = Self::write(&self.file, &self.own, &self.all)?;
            self.lines = self.all.len();
        }
        Ok(())
    }
}
