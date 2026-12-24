//! What a folder holds, for windows that show it: all of it at first, and then what changes, for as
//! long as they do.
use std::{collections::HashMap, path::PathBuf, sync::Arc, time::Duration};

use notify::{
    EventKind, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode},
};
use paper::{
    FileInfo, FileRow, FileRows,
    files::{Source, Why},
};
use tokio::{
    io::{AsyncWriteExt, DuplexStream},
    sync::{mpsc, watch},
    task::spawn_blocking,
    time::{Instant, sleep, timeout},
};

use crate::problem::Result;

/// Changes come in crowds, so a folder is read again only this long after the first.
const CROWD: Duration = Duration::from_millis(100);
/// How often it's read anyway: a disk on the network says nothing of what others change.
pub const AGAIN: Duration = Duration::from_secs(5);
/// How many go into one line.
const LINE: usize = 500;

type List = Arc<dyn Fn() -> Result<Vec<FileRow>> + Send + Sync>;

/// `list` reads what's in the folder at `path`. `changed` says that Drive did something itself.
pub fn listing(path: Option<PathBuf>, changed: watch::Receiver<()>, lang: String, list: List) -> Source {
    let info = FileInfo { live: true, ..Default::default() };
    Source::made(info, |out| Follow { path, changed, lang, known: None, going: None, again: AGAIN }.run(out, list))
}

pub fn line_of(rows: &FileRows) -> Result<Vec<u8>, Why> {
    let mut line = serde_json::to_vec(rows).map_err(|error| error.to_string())?;
    line.push(b'\n');
    Ok(line)
}

pub struct Follow {
    /// The folder that the system can say is different, if it's one.
    pub path: Option<PathBuf>,
    pub changed: watch::Receiver<()>,
    pub lang: String,
    /// What has been told already.
    pub known: Option<HashMap<String, FileRow>>,
    /// What's said while more is still looked for. Empty once it isn't.
    pub going: Option<Arc<dyn Fn() -> String + Send + Sync>>,
    /// How often it's read anyway.
    pub again: Duration,
}

impl Follow {
    pub async fn run(self, mut out: DuplexStream, list: List) -> Result<(), Why> {
        let Self { path, mut changed, lang, known, going, again } = self;
        let (tell, mut heard) = mpsc::channel(1);
        let on_event = move |event: notify::Result<notify::Event>| {
            // Reading it is an event too
            let read = event.is_ok_and(|event| matches!(event.kind, EventKind::Access(kind) if kind != AccessKind::Close(AccessMode::Write)));
            if !read {
                // quiet: one that's waiting already says the same
                let _ = tell.try_send(());
            }
        };
        let _watcher = path.map(|path| {
            let watcher = notify::recommended_watcher(on_event).and_then(|mut own| own.watch(&path, RecursiveMode::NonRecursive).map(|()| own));
            watcher.inspect_err(|error| eprintln!("{} is only read again now and then: {error}", path.display()))
        });
        let mut first = known.is_none();
        let (mut known, mut said) = (known.unwrap_or_default(), String::new());
        loop {
            changed.mark_unchanged();
            let (since, list) = (Instant::now(), list.clone());
            let rows = spawn_blocking(move || list()).await.map_err(|error| error.to_string())?.map_err(|why| why.say(&lang))?;
            let (took, note) = (since.elapsed(), going.as_ref().map(|say| say()).unwrap_or_default());
            let mut now: HashMap<_, _> = rows.into_iter().map(|row| (row.path.clone(), row)).collect();
            let gone: Vec<_> = known.keys().filter(|path| !now.contains_key(*path)).cloned().collect();
            let mut put: Vec<_> = now.values().filter(|row| known.get(&row.path) != Some(*row)).cloned().collect();
            if first || !gone.is_empty() || !put.is_empty() || note != said {
                let mut gone = Some(gone);
                loop {
                    let rest = put.split_off(put.len().min(LINE));
                    let is_last = rest.is_empty();
                    let line = FileRows {
                        put,
                        gone: gone.take().unwrap_or_default(),
                        whole: is_last && note.is_empty(),
                        note: (is_last && note != said).then(|| note.clone()),
                    };
                    out.write_all(&line_of(&line)?).await.map_err(|error| error.to_string())?;
                    put = rest;
                    if put.is_empty() {
                        break;
                    }
                }
            }
            (known, first, said) = (std::mem::take(&mut now), false, note);
            let wait = async {
                tokio::select! { Some(()) = heard.recv() => {}, _ = changed.changed() => {} }
            };
            // quiet: it's read again either way
            let _ = timeout(again.max(took * 50), wait).await;
            // One that takes long to read doesn't keep the computer busy
            sleep(CROWD.max(took * 3)).await;
            let _ = heard.try_recv();
        }
    }
}
