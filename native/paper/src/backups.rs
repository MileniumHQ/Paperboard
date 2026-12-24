//! A panel's backups, which the daemon makes and keeps where someone wants them.
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU32, Ordering::Relaxed},
    },
};

use serde_json::Value;
use tokio::sync::mpsc;

use crate::{BackupAt, BackupFile, BackupInfo, BackupNews, BackupWant, Control, Frame, FrameKind, NewPlace, link::Sender};

/// It can be sent wherever it's needed. The panel has to read its events meanwhile.
#[derive(Clone)]
pub struct Backups {
    sender: Sender,
    next: Arc<AtomicU32>,
    asked: Asked,
}

type Asked = Arc<Mutex<HashMap<u32, mpsc::UnboundedSender<BackupNews>>>>;

/// Why something with a backup didn't work.
#[derive(Clone, Debug, PartialEq)]
pub struct NoBackup {
    /// In the language that was asked for.
    pub why: String,
    /// Where it's kept isn't here right now.
    pub away: bool,
}

/// The backups at one place, or why they can't be read.
pub type Listed = (String, Result<Vec<BackupInfo>, String>);

/// What `Done` brings.
#[derive(Default)]
struct Brought {
    backup: Option<Box<BackupInfo>>,
    left_out: Vec<String>,
    files: Vec<BackupFile>,
    data: Value,
}

impl Backups {
    pub(crate) fn new(sender: Sender) -> Self {
        Self { sender, next: Arc::default(), asked: Asked::default() }
    }

    pub(crate) fn hear(&self, ask: u32, news: BackupNews) {
        let mut asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
        let is_over = matches!(news, BackupNews::Done { .. } | BackupNews::Failed { .. });
        if let Some(to) = asked.get(&ask) {
            // quiet: whoever asked doesn't want it anymore, and the daemon hears so
            let _ = to.send(news);
        }
        if is_over {
            asked.remove(&ask);
        }
    }

    /// Asks, and hears all of it. Dropping what's returned stops it.
    async fn ask(&self, want: BackupWant, lang: &str, mut news: impl FnMut(BackupNews)) -> Result<Brought, NoBackup> {
        let ask = self.next.fetch_add(1, Relaxed);
        let (to, mut heard) = mpsc::unbounded_channel();
        self.asked.lock().unwrap_or_else(PoisonError::into_inner).insert(ask, to);
        let _asking = Asking { own: self, ask };
        self.sender.send(Frame::json(FrameKind::Control, 0, &Control::AskBackup { ask, want: Box::new(want), lang: lang.into() }));
        loop {
            match heard.recv().await {
                Some(BackupNews::Done { backup, left_out, files, data }) => return Ok(Brought { backup, left_out, files, data }),
                Some(BackupNews::Failed { why, away }) => return Err(NoBackup { why, away }),
                Some(other) => news(other),
                None => return Err(NoBackup { why: "Paperboard stopped".into(), away: false }),
            }
        }
    }

    /// Makes one, and returns it with what couldn't be read. `want` is a `BackupWant::Make`. `news`
    /// hears `Going` and `Copied`.
    pub async fn make(&self, want: BackupWant, lang: &str, news: impl FnMut(BackupNews)) -> Result<(BackupInfo, Vec<String>), NoBackup> {
        let brought = self.ask(want, lang, news).await?;
        Ok((*brought.backup.unwrap_or_default(), brought.left_out))
    }

    /// Those of a target at every place, or of all of them. `news` hears each place as it's read.
    pub async fn list(&self, target: Option<String>, lang: &str, mut news: impl FnMut(Listed)) -> Result<(), NoBackup> {
        let hear = |own| {
            if let BackupNews::Listed { place, backups, why } = own {
                news((place, why.map_or(Ok(backups), Err)));
            }
        };
        self.ask(BackupWant::List { target }, lang, hear).await.map(drop)
    }

    /// What's in a folder of one. An empty one is the top.
    pub async fn look(&self, at: BackupAt, folder: String, lang: &str) -> Result<Vec<BackupFile>, NoBackup> {
        Ok(self.ask(BackupWant::Look { at, folder }, lang, drop).await?.files)
    }

    /// Writes files of one into a new folder: these and what's in them, or all when there are none.
    /// Returns what the panel had given to it.
    pub async fn bring(&self, at: BackupAt, paths: Vec<String>, into: String, lang: &str, news: impl FnMut(BackupNews)) -> Result<Value, NoBackup> {
        Ok(self.ask(BackupWant::Bring { at, paths, into }, lang, news).await?.data)
    }

    pub async fn remove(&self, at: BackupAt, lang: &str) -> Result<(), NoBackup> {
        self.ask(BackupWant::Remove { at }, lang, drop).await.map(drop)
    }

    /// How much is at a place, and how much more fits when that's known.
    pub async fn room(&self, place: String, lang: &str) -> Result<(u64, Option<u64>), NoBackup> {
        let mut room = (0, None);
        let hear = |own| {
            if let BackupNews::Room { used, free } = own {
                room = (used, free);
            }
        };
        self.ask(BackupWant::Room { place }, lang, hear).await.map(|_| room)
    }

    /// For Settings: adds a place online for all computers. `browse` hears the address where someone has to
    /// sign in, with a browser on this computer.
    pub async fn add(&self, place: NewPlace, lang: &str, mut browse: impl FnMut(String)) -> Result<(), NoBackup> {
        let hear = |own| {
            if let BackupNews::SignIn { address } = own {
                browse(address);
            }
        };
        self.ask(BackupWant::Add { place }, lang, hear).await.map(drop)
    }

    /// For Settings: takes a place away from all computers. What's there stays.
    pub async fn forget(&self, place: String, lang: &str) -> Result<(), NoBackup> {
        self.ask(BackupWant::Forget { place }, lang, drop).await.map(drop)
    }

    /// Keeps the next ones of a target at a place, or of all that have none of their own.
    pub async fn keep_at(&self, target: Option<String>, place: String, lang: &str) -> Result<(), NoBackup> {
        self.ask(BackupWant::Keep { target, place }, lang, drop).await.map(drop)
    }
}

struct Asking<'a> {
    own: &'a Backups,
    ask: u32,
}

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        if self.own.asked.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.ask).is_some() {
            self.own.sender.send(Frame::json(FrameKind::Control, 0, &Control::StopBackup { ask: self.ask }));
        }
    }
}
