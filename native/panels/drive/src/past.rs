//! What a folder held in one of its backups, as files to look at and to download.
use std::{
    collections::{HashMap, VecDeque},
    fs, io,
    path::PathBuf,
    sync::Arc,
};

use paper::{BackupAt, BackupFile, FileBadge, FileKind, FileRow, PaperRole, backups::Backups, files::Why};
use tokio::{sync::Mutex, task::spawn_blocking};

use crate::{
    WORDS,
    folder::{Folder, is_hidden, join, random},
};

/// How many times files were brought here are kept, for whoever looks at them again.
const KEPT: usize = 8;
/// Two disks can round differently when a file changed, in milliseconds.
const SAME: u64 = 2000;

/// The backup that this names, and the path in it.
pub fn named(text: &str) -> Option<(BackupAt, String)> {
    let mut parts = text.splitn(4, '/').map(String::from);
    let (target, place, id) = (parts.next(), parts.next()?, parts.next()?);
    Some((BackupAt { place, target, id }, parts.next().unwrap_or_default().trim_matches('/').into()))
}

/// What was in this folder of a backup, and how each is different now. `now` is `None` when that isn't known.
pub fn rows(folder: &str, was: &[BackupFile], now: Option<Vec<FileRow>>, lang: &str) -> Vec<FileRow> {
    let now: Option<HashMap<_, _>> = now.map(|now| now.into_iter().map(|row| (row.name().to_string(), row)).collect());
    let badge = |own: &BackupFile| {
        let (key, icon, tone) = match now.as_ref()?.get(&own.name) {
            Some(row) if (row.kind == FileKind::Folder) != own.folder => ("versions.deleted", "delete", PaperRole::Danger),
            Some(_) if own.folder => return None,
            Some(row) if row.size == Some(own.size) && row.modified.is_some_and(|modified| modified.abs_diff(own.modified) <= SAME) => return None,
            Some(_) => ("versions.changed", "edit", PaperRole::Warning),
            None => ("versions.deleted", "delete", PaperRole::Danger),
        };
        Some(FileBadge { icon: icon.into(), label: WORDS.get(lang, key, &[]), tone: Some(tone) })
    };
    let row = |own: &BackupFile| FileRow {
        path: join(folder, &own.name),
        kind: if own.folder { FileKind::Folder } else { FileKind::File },
        size: (!own.folder).then_some(own.size),
        modified: (own.modified > 0).then_some(own.modified),
        badge: badge(own),
        ..Default::default()
    };
    was.iter().filter(|own| !is_hidden(&own.name)).map(row).collect()
}

/// These files of a backup, and the folder they were brought to.
type Brought = ((BackupAt, Vec<String>), PathBuf);

/// Files of backups that were brought here, in a folder of Drive's data.
#[derive(Clone)]
pub struct Past {
    folder: PathBuf,
    pub backups: Backups,
    brought: Arc<Mutex<VecDeque<Brought>>>,
}

impl Past {
    pub fn new(folder: PathBuf, backups: Backups) -> io::Result<Self> {
        match fs::remove_dir_all(&folder) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => fs::create_dir_all(&folder)?,
        }
        Ok(Self { folder, backups, brought: Arc::default() })
    }

    /// A folder with these files of a backup, in the folders they were in.
    pub async fn bring(&self, at: BackupAt, paths: Vec<String>, lang: &str) -> Result<PathBuf, Why> {
        let mut brought = self.brought.lock().await;
        let key = (at, paths);
        if let Some(found) = brought.iter().position(|(own, _)| *own == key) {
            let found = brought.remove(found).expect("it was just found");
            brought.push_back(found.clone());
            return Ok(found.1);
        }
        let into = self.folder.join(random(8).map_err(|why| why.say(lang))?);
        self.backups.bring(key.0.clone(), key.1.clone(), into.to_string_lossy().into_owned(), lang, drop).await.map_err(|no| no.why)?;
        brought.push_back((key, into.clone()));
        if brought.len() > KEPT
            && let Some((_, old)) = brought.pop_front()
        {
            spawn_blocking(move || {
                if let Err(error) = fs::remove_dir_all(&old) {
                    eprintln!("{} isn't needed anymore and can't be removed: {error}", old.display());
                }
            });
        }
        Ok(into)
    }

    /// The same, as a place that these files are in.
    pub async fn place(&self, at: BackupAt, paths: Vec<String>, lang: &str) -> Result<Folder, Why> {
        let root = self.bring(at, paths, lang).await?;
        Folder::open(&root, &root).map_err(|why| why.say(lang))
    }

    /// What's in a folder of a backup.
    pub async fn names(&self, at: BackupAt, folder: String, lang: &str) -> Result<Vec<String>, Why> {
        let files = self.backups.look(at, folder.clone(), lang).await.map_err(|no| no.why)?;
        Ok(files.into_iter().filter(|own| !is_hidden(&own.name)).map(|own| join(&folder, &own.name)).collect())
    }
}
