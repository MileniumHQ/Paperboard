//! Files on their way into a folder here: from another place, another computer, a window or a backup.
//! All of it is made in a hidden folder where it goes, and each thing gets its name once it's whole. One
//! that fails or is stopped leaves nothing behind.
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, Read},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
    time::{Duration, UNIX_EPOCH},
};

use paper::{
    BackupAt, BackupNews, FilesOffered,
    backups::Backups,
    everywhere::{key, offered},
    files::{Fetcher, Why},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    io::AsyncWriteExt,
    task::{JoinSet, spawn_blocking},
};

use crate::{Arrival, Folder, Piece, PieceKind, Problem, Result, Taken, WORDS, join, modified, outermost, problem, split};

/// How many files are on their way at once from elsewhere. Small ones wait mostly for an answer.
const AT_ONCE: usize = 8;
/// How much of a file is copied before looking whether it should stop.
const STEP: u64 = 64 * 1024 * 1024;

pub enum From {
    Here {
        place: Arc<Folder>,
        paths: Vec<String>,
    },
    /// `trees` and `files` are what the pieces of something in that folder and the bytes of a file there are got
    /// by, before their paths.
    There {
        computer: String,
        trees: String,
        files: String,
        paths: Vec<String>,
    },
    Window {
        computer: String,
        view: u64,
        offered: FilesOffered,
    },
    /// Out of a backup, which the daemon does.
    Was {
        backups: Backups,
        at: BackupAt,
        paths: Vec<String>,
    },
}

impl From {
    /// What it's called where it goes.
    pub fn names(&self) -> Vec<String> {
        match self {
            Self::Here { paths, .. } | Self::There { paths, .. } | Self::Was { paths, .. } => {
                outermost(paths).into_iter().map(|path| split(path).1.into()).collect()
            }
            Self::Window { offered, .. } => {
                let whole = whole(offered);
                let folders = whole.folders.iter().map(|(_, path)| *path);
                folders.chain(offered.files.iter().map(|file| file.path.as_str())).filter(|path| !path.contains('/')).map(String::from).collect()
            }
        }
    }
}

/// What a window has, by which of the things that were chosen each is of: a folder with all in it is
/// one of them, and so is each file that's in none.
struct Whole<'a> {
    folders: Vec<(usize, &'a str)>,
    files: Vec<usize>,
}

fn whole(offered: &FilesOffered) -> Whole<'_> {
    let mut all = Whole { folders: Vec::new(), files: Vec::new() };
    let (mut tops, mut known, mut count) = (HashMap::new(), HashSet::new(), 0);
    // The folders it's in come first, also those that weren't named
    let mut enter = |path| {
        let of = *tops.entry(top(path)).or_insert_with(|| {
            count += 1;
            count - 1
        });
        for (end, _) in path.match_indices('/').chain([(path.len(), "")]) {
            if known.insert(&path[..end]) {
                all.folders.push((of, &path[..end]));
            }
        }
        of
    };
    for path in &offered.folders {
        enter(path);
    }
    let inside: Vec<_> = offered.files.iter().map(|file| file.path.rsplit_once('/').map(|(folder, _)| enter(folder))).collect();
    all.files = inside
        .into_iter()
        .map(|of| {
            of.unwrap_or_else(|| {
                count += 1;
                count - 1
            })
        })
        .collect();
    all
}

fn top(path: &str) -> &str {
    path.split('/').next().unwrap_or_default()
}

/// How bringing something went.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Brought {
    /// These names are, and nobody said what to do then. Nothing was brought.
    Taken(Vec<String>),
    /// Where they are now, and what they were when they came from another computer that is to `leave` them.
    Here { paths: Vec<String>, was: Option<String> },
    /// It failed or was stopped, which whoever shows it says.
    Not,
}

pub struct Bring {
    pub from: From,
    /// Whether the originals stay.
    pub keep: bool,
    pub into: Arc<Folder>,
    pub folder: String,
    pub taken: Taken,
    pub lang: String,
    pub fetcher: Fetcher,
    pub going: Arc<Going>,
    /// Hears where each went that moved.
    pub moved: Moved,
}

pub type Moved = Arc<dyn Fn(&str, &str) + Send + Sync>;

/// How far it is, for whoever shows it.
#[derive(Default)]
pub struct Going {
    pub done: AtomicU64,
    /// 0 until it's known.
    pub total: AtomicU64,
    pub stop: AtomicBool,
}

/// One thing to copy, and which of the things that were chosen it's of.
struct Planned {
    of: usize,
    piece: Piece,
    /// What to fetch it by.
    file: String,
}

impl Bring {
    /// Returns where all of it is, and what it was if it's to go from another computer now.
    pub async fn run(self) -> Result<Brought, Why> {
        let say = |why: Problem| why.say(&self.lang);
        let (into, folder) = (self.into.clone(), self.folder.clone());
        let mut arrival = blocking(move || into.receive(&folder)).await.map_err(say)?;
        if let From::Was { backups, at, paths } = &self.from {
            let came = arrival.hidden.join("was");
            let news = |news| {
                if let BackupNews::Going { done, of, .. } = news {
                    self.going.total.store(of, Relaxed);
                    self.going.done.store(done, Relaxed);
                }
            };
            backups.bring(at.clone(), paths.clone(), came.to_string_lossy().into_owned(), &self.lang, news).await.map_err(|no| no.why)?;
            let (paths, into, taken) = (paths.clone(), self.into.clone(), self.taken);
            let landed = blocking(move || outermost(&paths).into_iter().map(|path| arrival.land(&into, &came.join(path), split(path).1, taken)).collect());
            return Ok(Brought::Here { paths: landed.await.map_err(say)?, was: None });
        }
        if let (From::Here { place, paths }, false) = (&self.from, self.keep) {
            let (place, paths, into, taken) = (place.clone(), paths.clone(), self.into.clone(), self.taken);
            let moved = self.moved.clone();
            let went = blocking(move || rename(&place, &paths, &into, &mut arrival, taken, &moved).map(|went| (went, arrival))).await.map_err(say)?;
            match went {
                (Some(paths), _) => return Ok(Brought::Here { paths, was: None }),
                (None, back) => arrival = back,
            }
        }
        let plan = self.plan().await?;
        if let Some(own) = plan.iter().find(|own| cfg!(not(unix)) && !self.keep && matches!(own.piece.kind, PieceKind::Link(_))) {
            return Err(say(problem("noLinks").of(split(&own.piece.path).1)));
        }
        let total = plan.iter().map(|own| own.piece.size).sum();
        self.going.total.store(total, Relaxed);
        if !self.into.has_room(total).map_err(say)? {
            return Err(say(problem("noRoom")));
        }
        self.copy(&plan, &arrival.hidden).await?;
        let from = match (&self.from, self.keep) {
            (From::Here { place, .. }, false) => Some(place.clone()),
            _ => None,
        };
        let (into, taken, lang, moved) = (self.into.clone(), self.taken, self.lang.clone(), self.moved.clone());
        let paths = match &self.from {
            From::Here { paths, .. } => paths.clone(),
            _ => Vec::new(),
        };
        let from_there = !self.keep && matches!(self.from, From::There { .. });
        blocking(move || {
            let tops = plan.iter().filter(|own| !own.piece.path.contains('/'));
            let landed = tops.map(|own| arrival.land(&into, &arrival.hidden.join(own.of.to_string()).join(&own.piece.path), &own.piece.path, taken));
            let landed = landed.collect::<Result<Vec<_>>>()?;
            let was = known_by(plan.into_iter().map(|own| (own.of, own.piece)).collect());
            if let Some(from) = from {
                leave(&from, &paths, &was)?;
                outermost(&paths).into_iter().zip(&landed).for_each(|(was, to)| moved(was, to));
            }
            Ok(Brought::Here { paths: landed, was: from_there.then_some(was) })
        })
        .await
        .map_err(|why| why.say(&lang))
    }

    async fn plan(&self) -> Result<Vec<Planned>, Why> {
        let mut plan = Vec::new();
        match &self.from {
            From::Here { place, paths } => {
                let (place, paths) = (place.clone(), paths.clone());
                let found = blocking(move || pieces(&place, &paths)).await.map_err(|why| why.say(&self.lang))?;
                plan.extend(found.into_iter().map(|(of, piece)| Planned { of, piece, file: String::new() }));
            }
            From::There { computer, trees, files, paths } => {
                for (of, path) in outermost(paths).into_iter().enumerate() {
                    let mut tree = self.fetcher.get(key(computer, &format!("{trees}/{path}")), &self.lang).await?;
                    let mut text = Vec::new();
                    while let Some(bytes) = tree.next().await? {
                        text.extend(bytes);
                    }
                    for line in text.split(|byte| *byte == b'\n').filter(|line| !line.is_empty()) {
                        let piece: Piece = serde_json::from_slice(line).map_err(|error| error.to_string())?;
                        let file = key(computer, &format!("{files}/{}", join(split(path).0, &piece.path)));
                        plan.push(Planned { of, piece, file });
                    }
                }
            }
            // The daemon has done it
            From::Was { .. } => {}
            From::Window { computer, view, offered: all } => {
                let whole = whole(all);
                let piece = |path: &str, kind| Piece { path: path.into(), kind, size: 0, modified: 0 };
                for (of, path) in &whole.folders {
                    plan.push(Planned { of: *of, piece: piece(path, PieceKind::Folder), file: String::new() });
                }
                for (of, own) in whole.files.iter().zip(&all.files) {
                    let piece = Piece { size: own.size, modified: own.modified, ..piece(&own.path, PieceKind::File) };
                    plan.push(Planned { of: *of, piece, file: offered(computer, *view, &own.file) });
                }
            }
        }
        // Another computer, or a window, says what these are called
        for own in &plan {
            own.piece.path.split('/').try_for_each(crate::check_name).map_err(|why| why.say(&self.lang))?;
        }
        Ok(plan)
    }

    async fn copy(&self, plan: &[Planned], hidden: &Path) -> Result<(), Why> {
        let say = |why: Problem| why.say(&self.lang);
        let mut going = JoinSet::new();
        for own in plan {
            let to = hidden.join(own.of.to_string()).join(&own.piece.path);
            let made = match &own.piece.kind {
                PieceKind::Folder => fs::create_dir_all(&to),
                PieceKind::Link(leads) => to.parent().map_or(Ok(()), fs::create_dir_all).and_then(|()| link(leads, &to)),
                PieceKind::File => to.parent().map_or(Ok(()), fs::create_dir_all),
            };
            made.map_err(|error| say(error.into()))?;
            if own.piece.kind != PieceKind::File {
                continue;
            }
            if going.len() >= AT_ONCE {
                joined(going.join_next().await)?;
            }
            let (piece, state, lang) = (own.piece.clone(), self.going.clone(), self.lang.clone());
            if let From::Here { place, paths } = &self.from {
                let from = place.at(&join(split(outermost(paths)[own.of]).0, &piece.path)).map_err(say)?;
                let copied = blocking(move || copy_here(&from, &to, &piece, &state)).await;
                copied.map_err(say)?;
            } else {
                let (fetcher, file) = (self.fetcher.clone(), own.file.clone());
                going.spawn(async move { fetch(&fetcher, file, &to, &piece, &state, &lang).await });
            }
        }
        while let Some(done) = going.join_next().await {
            joined(Some(done))?;
        }
        Ok(())
    }
}

fn joined(done: Option<Result<Result<(), Why>, tokio::task::JoinError>>) -> Result<(), Why> {
    done.map_or(Ok(()), |done| done.map_err(|error| error.to_string())?)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    spawn_blocking(work).await.unwrap_or_else(|error| Err(Problem::system(error)))
}

/// All that these are, by which of them each is of.
fn pieces(place: &Folder, paths: &[String]) -> Result<Vec<(usize, Piece)>> {
    let mut found = Vec::new();
    for (of, path) in outermost(paths).into_iter().enumerate() {
        place.pieces(path, &mut |piece| {
            found.push((of, piece));
            Ok(())
        })?;
    }
    Ok(found)
}

/// Something that's only the same for all of these, as they are.
fn known_by(mut all: Vec<(usize, Piece)>) -> String {
    all.sort_by(|a, b| (a.0, &a.1.path).cmp(&(b.0, &b.1.path)));
    let hash = Sha256::digest(serde_json::to_vec(&all).expect("a piece is JSON"));
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Deletes the originals of a copy. If one changed meanwhile, they all stay where they are.
pub fn leave(place: &Folder, paths: &[String], was: &str) -> Result<()> {
    if known_by(pieces(place, paths)?) != was {
        return Err(problem("changed"));
    }
    place.delete(paths)
}

/// Moves by name alone, which is at once. `None` when they're on another disk.
fn rename(place: &Folder, paths: &[String], into: &Folder, arrival: &mut Arrival, taken: Taken, moved: &Moved) -> Result<Option<Vec<String>>> {
    let mut landed = Vec::new();
    for (of, path) in outermost(paths).into_iter().enumerate() {
        let (full, name) = (place.at(path)?, split(path).1);
        place.movable(path)?;
        if arrival.hidden.canonicalize()?.starts_with(full.canonicalize()?) {
            return Err(problem("inItself").of(name));
        }
        let aside = arrival.hidden.join(format!("moved-{of}"));
        match fs::rename(&full, &aside) {
            Ok(()) => {}
            // Those before it went, so this disk is another one than theirs
            Err(error) if error.kind() == io::ErrorKind::CrossesDevices && landed.is_empty() => return Ok(None),
            Err(error) => return Err(Problem::from(error).of(name)),
        }
        match arrival.land(into, &aside, name, taken) {
            Ok(to) => {
                moved(path, &to);
                landed.push(to);
            }
            Err(why) => {
                fs::rename(&aside, &full)?;
                return Err(why);
            }
        }
    }
    Ok(Some(landed))
}

#[cfg(unix)]
fn link(leads: &str, at: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(leads, at)
}

/// Windows lets only some people make one, and what it leads to there may be nothing.
#[cfg(not(unix))]
fn link(_: &str, _: &Path) -> io::Result<()> {
    Ok(())
}

fn keep_time(file: &File, milliseconds: u64) {
    // quiet: some disks can't hold one, and the file is whole without it
    let _ = file.set_modified(UNIX_EPOCH + Duration::from_millis(milliseconds));
}

fn copy_here(from: &Path, to: &Path, piece: &Piece, going: &Going) -> Result<()> {
    let of = |error: io::Error| Problem::from(error).of(&piece.path);
    let (mut source, mut copy) = (File::open(from).map_err(of)?, File::create_new(to).map_err(of)?);
    loop {
        if going.stop.load(Relaxed) {
            return Err(problem("stopped"));
        }
        let copied = io::copy(&mut source.by_ref().take(STEP), &mut copy).map_err(of)?;
        if copied == 0 {
            break;
        }
        going.done.fetch_add(copied, Relaxed);
    }
    let about = source.metadata()?;
    if (about.len(), modified(&about)) != (piece.size, piece.modified) {
        return Err(problem("changed"));
    }
    copy.set_permissions(about.permissions()).map_err(of)?;
    keep_time(&copy, piece.modified);
    Ok(())
}

async fn fetch(fetcher: &Fetcher, file: String, to: &Path, piece: &Piece, going: &Going, lang: &str) -> Result<(), Why> {
    // Which of them it was
    let of = |why: Why| WORDS.get(lang, "errors.ofFile", &[("name", &split(&piece.path).1), ("why", &why)]);
    let mut incoming = fetcher.get(file, lang).await.map_err(of)?;
    let write = |error: io::Error| of(Problem::from(error).say(lang));
    let mut copy = tokio::fs::File::create_new(to).await.map_err(write)?;
    let mut length = 0;
    while let Some(bytes) = incoming.next().await.map_err(of)? {
        copy.write_all(&bytes).await.map_err(write)?;
        length += bytes.len() as u64;
        going.done.fetch_add(bytes.len() as u64, Relaxed);
    }
    copy.flush().await.map_err(write)?;
    if length != piece.size {
        return Err(of(problem("changed").say(lang)));
    }
    if piece.modified > 0 {
        keep_time(&copy.into_std().await, piece.modified);
    }
    Ok(())
}
