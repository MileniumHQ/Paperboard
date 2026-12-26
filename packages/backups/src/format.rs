//! What makes up a backup where it's kept, as v0.5 has it:
//!
//! ```text
//! <panel>/<target>/<id>.json         the record, written last and removed first
//! <panel>/<target>/<id>.pblist       the list of its files, and which archive has each
//! <panel>/<target>/<id>.pbbackup     the first part of its archive, then <id>.2.pbbackup, …
//! ```
//!
//! An archive has only the files that no earlier backup of the target has, so it's there for as long
//! as any backup needs it. One from before v0.5 (`format` 2) is a record and one archive of everything.
use std::{collections::BTreeSet, io::Read, path::Path};

use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use paper::{BackupFile, BackupInfo, problem::Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::problem;

/// The most earlier archives that one backup leans on.
pub const NEEDS: usize = 50;
pub const RECORD: u64 = 1 << 20;
pub const LIST: u64 = 64 << 20;
const LIST_TEXT: u64 = 256 << 20;
pub const FILES: usize = 500_000;
/// Of the panel's own JSON.
const DATA: usize = 16 << 20;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub format: u32,
    pub id: String,
    pub panel_id: String,
    pub target: Option<String>,
    pub created_at: String,
    /// All of its files. Of a `format` 2, its archive.
    pub size: u64,
    /// The list's, or that archive's.
    pub sha256: String,
    pub panel_version: Option<String>,
    pub label: Option<String>,
    /// The folder on its computer that `paths` are in, unless that's the panel's own.
    #[serde(default)]
    pub root: Option<String>,
    pub paths: Vec<String>,
    pub exclude: Vec<String>,
    /// What was packed for this one.
    #[serde(default)]
    pub added: u64,
    #[serde(default)]
    pub needs: Vec<String>,
    #[serde(default)]
    pub computer: Option<Maker>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Maker {
    pub id: String,
    pub name: String,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct List {
    format: u32,
    /// When its files were looked at, in milliseconds as v0.5 has all times.
    pub scanned_at: f64,
    pub data: Value,
    pub archives: Vec<Archive>,
    pub folders: Vec<String>,
    pub files: Vec<Listed>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Archive {
    /// The backup it was made for.
    pub id: String,
    /// Of the files in it.
    pub bytes: u64,
    pub parts: Vec<Part>,
    /// Where each of its sections begins, which can be unpacked alone.
    pub sections: Vec<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Part {
    pub size: u64,
    pub sha256: String,
}

/// A file as it's on the disk.
#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub path: String,
    pub size: u64,
    pub modified: f64,
    pub changed: f64,
    pub mode: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(from = "Row", into = "Row")]
pub struct Listed {
    pub seen: Seen,
    pub sha256: String,
    /// Which of the list's archives it's in, and which of that one's sections.
    pub archive: usize,
    pub section: usize,
}

#[derive(Serialize, Deserialize)]
struct Row(String, u64, f64, f64, u32, String, usize, usize);

impl From<Row> for Listed {
    fn from(Row(path, size, modified, changed, mode, sha256, archive, section): Row) -> Self {
        Self { seen: Seen { path, size, modified, changed, mode: mode & 0o777 }, sha256, archive, section }
    }
}

impl From<Listed> for Row {
    fn from(Listed { seen, sha256, archive, section }: Listed) -> Self {
        Self(seen.path, seen.size, seen.modified, seen.changed, seen.mode, sha256, archive, section)
    }
}

pub fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_sha(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// `YYYYMMDD-HHMMSS-<6 hex>`, in UTC.
pub fn is_id(id: &str) -> bool {
    id.len() == 22
        && id.bytes().enumerate().all(|(at, byte)| match at {
            8 | 15 => byte == b'-',
            0..15 => byte.is_ascii_digit(),
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

/// What a panel calls something of its own, such as a server.
pub fn is_target(target: &str) -> bool {
    target.len() <= 64
        && target.starts_with(|first: char| first.is_ascii_alphanumeric())
        && target.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
}

/// Whether it stays inside wherever it's put.
pub fn is_path(path: &str) -> bool {
    let elsewhere = cfg!(windows) && path.contains(['\\', ':']);
    !elsewhere && path.len() <= 4096 && !path.contains('\0') && path.split('/').all(|name| !matches!(name, "" | "." | ".."))
}

/// Whether `path` is this folder or in it. An empty one is all there is.
pub fn is_in(path: &str, folder: &str) -> bool {
    folder.is_empty() || path.strip_prefix(folder).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Whether a restore can put each of these paths back whole, and leave out the others.
pub fn paths_fit(paths: &[String], exclude: &[String]) -> bool {
    let apart = |all: &[String]| all.iter().enumerate().all(|(at, own)| all.iter().enumerate().all(|(other, folder)| at == other || !is_in(own, folder)));
    let own = |path: &String| path.len() <= 1024 && (path.is_empty() || is_path(path) && !path.contains('\\') && !path.contains(char::is_control));
    paths.len().max(exclude.len()) <= 64
        && paths.iter().chain(exclude).all(own)
        && apart(paths)
        && apart(exclude)
        && exclude.iter().all(|out| !out.is_empty() && paths.iter().any(|path| out != path && is_in(out, path)))
}

impl Record {
    /// `None` when it isn't one.
    pub fn read(text: &[u8]) -> Option<Self> {
        let own: Self = serde_json::from_slice(text).ok()?;
        let old = own.format == 2;
        let fits = (old || own.format == 3 && own.computer.is_some())
            && is_id(&own.id)
            && own.target.as_deref().is_none_or(is_target)
            && own.made().is_some()
            && is_sha(&own.sha256)
            && paths_fit(&own.paths, &own.exclude)
            && own.needs.len() <= NEEDS
            && own.needs.iter().all(|id| is_id(id));
        fits.then(|| if old { Self { added: own.size, root: None, needs: Vec::new(), ..own } } else { own })
    }

    /// When it was made, in milliseconds since 1970.
    pub fn made(&self) -> Option<u64> {
        self.created_at.parse::<jiff::Timestamp>().ok()?.as_millisecond().try_into().ok()
    }
}

impl From<&Record> for BackupInfo {
    fn from(own: &Record) -> Self {
        Self {
            id: own.id.clone(),
            target: own.target.clone(),
            name: own.name.clone(),
            label: own.label.clone(),
            made: own.made().unwrap_or_default(),
            size: own.size,
            added: own.added,
            version: own.panel_version.clone(),
            computer: own.computer.as_ref().map(|by| by.name.clone()),
            paths: own.paths.clone(),
            damaged: false,
        }
    }
}

impl List {
    /// What's in one of its folders, which are first. `None` when it has no such folder.
    pub fn folder(&self, folder: &str) -> Option<Vec<BackupFile>> {
        let inside = |path: &'_ str| -> Option<String> {
            let rest = path.strip_prefix(folder)?;
            let rest = if folder.is_empty() { rest } else { rest.strip_prefix('/')? };
            Some(rest.into())
        };
        // One from before v0.5 doesn't always name its folders
        let files = self.files.iter().filter_map(|file| Some((inside(&file.seen.path)?, file)));
        let (deeper, here): (Vec<_>, Vec<_>) = files.partition(|(path, _)| path.contains('/'));
        let named = self.folders.iter().filter_map(|path| inside(path)).chain(deeper.into_iter().map(|(path, _)| path));
        let folders: BTreeSet<String> = named.map(|path| path.split('/').next().unwrap_or_default().to_string()).collect();
        if folder.is_empty() || !folders.is_empty() || !here.is_empty() || self.folders.iter().any(|own| own == folder) {
            let folders = folders.into_iter().map(|name| BackupFile { name, folder: true, ..Default::default() });
            let files =
                here.into_iter().map(|(name, file)| BackupFile { name, folder: false, size: file.seen.size, modified: file.seen.modified.max(0.) as u64 });
            return Some(folders.chain(files).collect());
        }
        None
    }

    pub fn new(scanned_at: f64, data: Value, archives: Vec<Archive>, folders: Vec<String>, files: Vec<Listed>) -> Self {
        Self { format: 3, scanned_at, data, archives, folders, files }
    }

    /// Reads one that has to be what its record says. With no word on that, it has to make sense at least.
    pub fn read(file: &Path, sha256: Option<&str>) -> Result<Self> {
        let bytes = std::fs::read(file)?;
        let damaged = || problem("damaged");
        if sha256.is_some_and(|sha256| hex(Sha256::digest(&bytes)) != sha256) {
            return Err(damaged());
        }
        let list: Self = serde_json::from_reader(std::io::BufReader::new(GzDecoder::new(&*bytes).take(LIST_TEXT))).map_err(|_| damaged())?;
        let sound = |archive: &Archive| {
            let size: u64 = archive.parts.iter().map(|part| part.size).sum();
            is_id(&archive.id)
                && archive.parts.iter().all(|part| is_sha(&part.sha256))
                && archive.sections.first() == Some(&0)
                && archive.sections.is_sorted_by(|a, b| a < b)
                && archive.sections.iter().all(|start| *start < size)
        };
        let has = |file: &Listed| {
            is_path(&file.seen.path) && is_sha(&file.sha256) && list.archives.get(file.archive).is_some_and(|archive| file.section < archive.sections.len())
        };
        let fits = list.format == 3
            && list.archives.len() <= NEEDS + 1
            && list.archives.iter().all(sound)
            && list.files.len() <= FILES
            && list.folders.iter().all(|folder| is_path(folder))
            && list.files.iter().all(has);
        if fits { Ok(list) } else { Err(damaged()) }
    }

    /// Returns its digest.
    pub fn write(&self, file: &Path) -> Result<String> {
        if serde_json::to_vec(&self.data).map_or(0, |data| data.len()) > DATA {
            return Err(problem("tooLarge"));
        }
        let mut packed = GzEncoder::new(Vec::new(), Compression::default());
        serde_json::to_writer(&mut packed, self).map_err(std::io::Error::from)?;
        let packed = packed.finish()?;
        if packed.len() as u64 > LIST {
            return Err(problem("tooLarge"));
        }
        std::fs::write(file, &packed)?;
        Ok(hex(Sha256::digest(&packed)))
    }
}
