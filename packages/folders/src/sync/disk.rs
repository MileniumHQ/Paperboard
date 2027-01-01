//! A synced folder on this computer's disk: finding out what was changed in it, and making it what another computer has.
//!
//! Before something on the disk is replaced or removed, it's still what the list says of it. What someone changed
//! meanwhile is a change of its own, which is found first and then compared like any other.
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs::{self, File, Metadata},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use paper::files::Why;
use sha2::{Digest, Sha256};
use tokio::{
    sync::watch,
    task::{JoinSet, spawn_blocking},
};

use super::index::{Entries, Entry, Index, Stamp, Step, What, step};
use crate::{Folder, MARK, Problem, Result, check_name, is_taken, is_unfinished, join, modified, naming, numbered, problem, split};

/// How many files are on their way at once.
const AT_ONCE: usize = 8;
/// What systems put in folders for themselves.
const JUNK: [&str; 3] = [".DS_Store", "Thumbs.db", "desktop.ini"];

/// Isn't synced, and nobody is told so.
fn is_left_out(name: &str) -> bool {
    is_unfinished(name) || JUNK.contains(&name)
}

/// What couldn't be synced, and why.
pub type Troubles = BTreeMap<String, Problem>;

/// How looking for changes went, or getting them.
#[derive(Debug, Default)]
pub struct Went {
    /// How much was done.
    pub done: usize,
    /// Something is being changed right now, so there's more to do soon.
    pub again: bool,
    pub troubles: Troubles,
}

pub struct Synced {
    id: String,
    root: PathBuf,
    /// Paperboard's.
    home: PathBuf,
    /// What this computer is called.
    name: Mutex<String>,
    index: Mutex<Index>,
    changed: watch::Sender<u64>,
    /// Since when something isn't there: a program that saves a file can take it away for a moment.
    missing: Mutex<HashMap<String, Instant>>,
    pub(super) stop: AtomicBool,
}

enum Found {
    Folder,
    File(Stamp, u64),
}

#[derive(Default)]
struct Look {
    all: BTreeMap<String, Found>,
    /// Nobody knows what's here, or in it. So it stays as it was.
    unknown: BTreeSet<String>,
    troubles: Troubles,
}

/// How it is where something is to go.
enum Spot {
    /// As the list says.
    Known,
    /// It was changed since.
    Changed,
    Never(Problem),
}

fn unlocked<T>(own: &Mutex<T>) -> MutexGuard<'_, T> {
    own.lock().unwrap_or_else(PoisonError::into_inner)
}

/// It, or a folder it's in, is one of these.
fn is_in(path: &str, all: &BTreeSet<String>) -> bool {
    !all.is_empty() && (all.contains(path) || path.match_indices('/').any(|(end, _)| all.contains(&path[..end])))
}

fn sum_of(path: &Path, stop: &AtomicBool) -> io::Result<String> {
    let (mut file, mut sum, mut piece) = (File::open(path)?, Sha256::new(), vec![0; 1 << 20]);
    loop {
        if stop.load(Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        match file.read(&mut piece) {
            Ok(0) => return Ok(sum.finalize().iter().map(|byte| format!("{byte:02x}")).collect()),
            Ok(got) => sum.update(&piece[..got]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
}

/// A program has it open, and lets nobody else read or replace it. Only Windows does that.
fn is_in_use(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33))
}

fn is_one(a: &Path, b: &Path) -> bool {
    let stamp = |path: &Path| fs::symlink_metadata(path).ok().map(|about| Stamp::of(&about));
    stamp(a).is_some_and(|own| Some(own) == stamp(b))
}

/// "notes (Laptop).txt"
fn aside_name(name: &str, by: &str) -> String {
    let by: String = by.chars().map(|own| if own.is_control() || r#"/\:*?"<>|"#.contains(own) { '_' } else { own }).take(40).collect();
    match name.rfind('.') {
        Some(dot) if dot > 0 => format!("{} ({by}){}", &name[..dot], &name[dot..]),
        _ => format!("{name} ({by})"),
    }
}

/// Another computer says what these are called.
fn check(path: &str) -> Result<()> {
    for name in path.split('/') {
        check_name(name)?;
        // Windows takes these, and makes something else of them
        let base = name.split('.').next().unwrap_or_default().trim_end().to_uppercase();
        let numbered = |start: &str| base.strip_prefix(start).is_some_and(|rest| rest.len() == 1 && rest.chars().all(|own| own.is_ascii_digit()));
        let is_device = ["CON", "PRN", "AUX", "NUL"].contains(&base.as_str()) || numbered("COM") || numbered("LPT");
        if is_left_out(name) || cfg!(windows) && (is_device || name.ends_with(['.', ' ']) || name.contains(['<', '>', '"', '|', '?', '*'])) {
            return Err(problem("notNameHere").of(name));
        }
    }
    Ok(())
}

/// Gives what came its time, and has it on the disk for good: a file that's empty after a power cut would be a change.
fn finish(path: &Path, what: &What, before: Option<Metadata>) -> io::Result<()> {
    let What::File { modified, runs, .. } = what else { return Ok(()) };
    let file = File::options().write(true).open(path)?;
    if let Some(before) = before {
        file.set_permissions(before.permissions())?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = file.metadata()?.permissions().mode();
        file.set_permissions(fs::Permissions::from_mode(if *runs { mode | 0o100 | (mode & 0o444) >> 2 } else { mode & !0o111 }))?;
    }
    #[cfg(windows)]
    let _ = runs;
    // quiet: some disks can't hold one, and the file is whole without it
    let _ = file.set_modified(UNIX_EPOCH + Duration::from_millis(*modified));
    file.sync_all()
}

impl Synced {
    /// `list` is the file where it's kept what's known of it. The folder has to be there when it's `new`.
    pub fn open(id: &str, root: &Path, home: &Path, list: &Path, name: &str, new: bool) -> Result<Self> {
        if new {
            fs::write(root.join(MARK), id)?;
        }
        Ok(Self {
            id: id.into(),
            root: root.into(),
            home: home.into(),
            name: Mutex::new(name.into()),
            index: Mutex::new(Index::open(list)?),
            changed: watch::channel(0).0,
            missing: Mutex::default(),
            stop: AtomicBool::new(false),
        })
    }

    /// The folder isn't synced anymore.
    pub fn forget(root: &Path, list: &Path) {
        for file in [&root.join(MARK), list] {
            match fs::remove_file(file) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => eprintln!("{} can't be removed: {error}", file.display()),
                _ => {}
            }
        }
    }

    pub fn call(&self, name: &str) {
        *unlocked(&self.name) = name.into();
    }

    pub(super) fn id(&self) -> &str {
        &self.id
    }

    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    pub(super) fn index(&self) -> MutexGuard<'_, Index> {
        unlocked(&self.index)
    }

    /// Says when something in the list is different.
    pub(super) fn news(&self) -> watch::Receiver<u64> {
        self.changed.subscribe()
    }

    fn save(&self) -> Result<()> {
        let mut index = self.index();
        index.flush()?;
        let turn = index.turn();
        self.changed.send_if_modified(|own| std::mem::replace(own, turn) != turn);
        Ok(())
    }

    /// Fails when it's another one, such as where its disk would be.
    pub(super) fn folder(&self) -> Result<Folder> {
        match fs::read_to_string(self.root.join(MARK)) {
            Ok(id) if id.trim() == self.id => Folder::open(&self.root, &self.home),
            Ok(_) => Err(problem("notSynced")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Err(problem("notSynced")),
            Err(error) => Err(error.into()),
        }
    }

    // What was changed here

    fn walk(&self, folder: &Folder, full: &Path, path: &str, look: &mut Look) {
        let entries = match fs::read_dir(full).and_then(Iterator::collect::<io::Result<Vec<_>>>) {
            Ok(entries) => entries,
            // It went meanwhile, which the next look is about
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    look.troubles.insert(path.into(), Problem::from(error).of(split(path).1));
                }
                look.unknown.insert(path.into());
                return;
            }
        };
        for entry in entries {
            let name = match entry.file_name().into_string() {
                Ok(name) => name,
                Err(name) => {
                    let name = name.to_string_lossy();
                    look.troubles.insert(join(path, &name), problem("unreadableSynced").of(&name));
                    continue;
                }
            };
            if is_left_out(&name) {
                continue;
            }
            let (full, path) = (entry.path(), join(path, &name));
            let about = match fs::symlink_metadata(&full) {
                Ok(about) => about,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => {
                    look.troubles.insert(path.clone(), Problem::from(error).of(&name));
                    look.unknown.insert(path);
                    continue;
                }
            };
            if let Err(why) = check_name(&name) {
                look.troubles.insert(path.clone(), why);
                look.unknown.insert(path);
            } else if about.is_dir() {
                if folder.is_paperboard(&full) {
                    look.unknown.insert(path);
                    continue;
                }
                look.all.insert(path.clone(), Found::Folder);
                self.walk(folder, &full, &path, look);
            } else if about.is_file() {
                look.all.insert(path, Found::File(Stamp::of(&about), modified(&about)));
            } else {
                // A link, a socket or a device
                look.unknown.insert(path);
            }
        }
    }

    /// Finds what was changed here. A file that was written to less than `quiet` ago may not be whole.
    pub fn scan(&self, quiet: Duration) -> Result<Went> {
        let folder = self.folder()?;
        let (mut look, mut went, by) = (Look::default(), Went::default(), unlocked(&self.name).clone());
        self.walk(&folder, &self.root, "", &mut look);
        if look.unknown.contains("") {
            return Err(problem("notSynced"));
        }
        let now = SystemTime::now();
        for (path, found) in &look.all {
            let known = self.index().all().get(path).cloned();
            let (stamp, modified) = match found {
                Found::Folder => {
                    if known.is_none_or(|own| own.entry.what != What::Folder) {
                        self.index().change(path, &by, What::Folder, None)?;
                        went.done += 1;
                    }
                    continue;
                }
                Found::File(stamp, modified) => (stamp, *modified),
            };
            if known.as_ref().is_some_and(|own| own.stamp.as_ref() == Some(stamp)) {
                continue;
            }
            let full = self.root.join(path);
            let is_fresh = now.duration_since(UNIX_EPOCH + Duration::from_millis(modified)).is_ok_and(|since| since < quiet);
            let is_same = || fs::symlink_metadata(&full).is_ok_and(|about| Stamp::of(&about) == *stamp);
            let sum = if is_fresh { None } else { Some(sum_of(&full, &self.stop)) };
            let sum = match sum {
                Some(Ok(sum)) if is_same() => sum,
                Some(Err(error)) if self.stop.load(Relaxed) => return Err(error.into()),
                Some(Err(error)) if error.kind() != io::ErrorKind::NotFound && !is_in_use(&error) => {
                    look.troubles.insert(path.clone(), Problem::from(error).of(split(path).1));
                    continue;
                }
                _ => {
                    went.again = true;
                    continue;
                }
            };
            let runs = match known.as_ref().map(|own| &own.entry.what) {
                Some(What::File { runs, .. }) if cfg!(windows) => *runs,
                _ => stamp.runs(),
            };
            let size = fs::metadata(&full).map_or(0, |about| about.len());
            let what = What::File { size, sum, modified, runs };
            match known.filter(|own| own.entry.what.is(&what)) {
                Some(own) => self.index().know(path, own.entry, Some(stamp.clone()))?,
                None => {
                    self.index().change(path, &by, what, Some(stamp.clone()))?;
                    went.done += 1;
                }
            }
        }
        self.lose(&look, quiet, &by, &mut went)?;
        self.save()?;
        went.troubles = look.troubles;
        Ok(went)
    }

    /// What isn't there anymore was deleted here.
    fn lose(&self, look: &Look, quiet: Duration, by: &str, went: &mut Went) -> Result<()> {
        let is_gone = |path: &String| !look.all.contains_key(path) && !is_in(path, &look.unknown);
        let here = |own: &&String| self.index().entry(own).is_some_and(|own| own.what != What::Gone);
        let paths: Vec<String> = self.index().all().keys().cloned().collect();
        let gone: Vec<_> = paths.iter().filter(|path| is_gone(path)).filter(here).cloned().collect();
        let mut missing = unlocked(&self.missing);
        missing.retain(|path, _| gone.binary_search(path).is_ok());
        // Its disk could have been pulled out while this looked
        self.folder()?;
        for path in gone {
            if missing.entry(path.clone()).or_insert_with(Instant::now).elapsed() < quiet {
                went.again = true;
            } else if !is_taken(&self.root.join(&path)) || self.is_other_case(&path) {
                missing.remove(&path);
                self.index().change(&path, by, What::Gone, None)?;
                went.done += 1;
            } else {
                went.again = true;
            }
        }
        Ok(())
    }

    /// Something has this name here, but with other capitals: this disk takes them for the same.
    fn is_other_case(&self, path: &str) -> bool {
        let (folder, name) = split(path);
        // quiet: then it's not known that it's another one
        let Ok(mut all) = fs::read_dir(self.root.join(folder)) else { return false };
        is_taken(&self.root.join(path)) && !all.any(|own| own.is_ok_and(|own| own.file_name() == name))
    }

    // What was changed elsewhere

    /// Whether it's as the list says where this is or is to go.
    fn spot(&self, path: &str) -> Spot {
        let full = self.root.join(path);
        let known = self.index().all().get(path).cloned().filter(|own| own.entry.what != What::Gone);
        let about = match fs::symlink_metadata(&full) {
            Ok(about) => about,
            Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => {
                return if known.is_none() { Spot::Known } else { Spot::Changed };
            }
            Err(error) => return Spot::Never(Problem::from(error).of(split(path).1)),
        };
        if !about.is_dir() && !about.is_file() {
            return Spot::Never(problem("linkHere").of(split(path).1));
        }
        match known {
            Some(own) if about.is_dir() && own.entry.what == What::Folder => Spot::Known,
            Some(own) if about.is_file() && own.stamp == Some(Stamp::of(&about)) => Spot::Known,
            None if self.is_other_case(path) => Spot::Never(problem("otherCapitals").of(split(path).1)),
            _ => Spot::Changed,
        }
    }

    /// The folder that it goes in, which is made when it isn't there.
    fn parent(&self, folder: &Folder, path: &str) -> Result<PathBuf> {
        let (parent, name) = split(path);
        folder.make_all(parent)?;
        Ok(folder.at(parent)?.join(name))
    }

    /// Gives what's here another name, for what's to come. It's found there like anything new.
    fn set_aside(&self, path: &str, full: &Path) -> Result<()> {
        let Some(own) = self.index().entry(path).cloned() else { return Ok(()) };
        let (folder, name) = split(path);
        let wanted = aside_name(name, &own.by);
        let into = full.parent().expect("it's in the folder");
        for number in 1.. {
            let name = numbered(&wanted, number);
            check_name(&name)?;
            let to = into.join(&name);
            if !is_taken(&to) {
                return Ok(fs::rename(full, to)?);
            }
            // Another computer that had the same has put it aside already
            let known = self.index().all().get(&join(folder, &name)).and_then(|own| Some((own.stamp.clone()?, own.entry.what.sum()?.to_string())));
            let is_same =
                known.is_some_and(|(stamp, sum)| Some(sum.as_str()) == own.what.sum() && fs::symlink_metadata(&to).is_ok_and(|now| Stamp::of(&now) == stamp));
            if is_same {
                return Ok(());
            }
        }
        Ok(())
    }

    /// Puts what came at `from` where it goes. Returns false when it can't be now.
    fn land(&self, folder: &Folder, from: &Path, path: &str, entry: &Entry, aside: bool) -> Result<bool> {
        let full = self.parent(folder, path)?;
        let before = fs::symlink_metadata(&full).ok().filter(Metadata::is_file);
        finish(from, &entry.what, before)?;
        let _naming = naming();
        match self.spot(path) {
            Spot::Known => {}
            Spot::Changed => return Ok(false),
            // Only its capitals are others
            Spot::Never(_) if is_one(from, &full) => {}
            Spot::Never(why) => return Err(why),
        }
        if aside {
            self.set_aside(path, &full)?;
        }
        match fs::rename(from, &full) {
            Err(error) if is_in_use(&error) => return Ok(false),
            went => went?,
        }
        let stamp = Stamp::of(&fs::symlink_metadata(&full)?);
        self.index().know(path, entry.clone(), Some(stamp))?;
        Ok(true)
    }

    fn make(&self, folder: &Folder, path: &str, entry: &Entry, aside: bool) -> Result<bool> {
        let full = self.parent(folder, path)?;
        match self.spot(path) {
            Spot::Known => {}
            Spot::Changed if full.is_dir() => {}
            Spot::Changed => return Ok(false),
            Spot::Never(why) => return Err(why),
        }
        if !full.is_dir() {
            if is_taken(&full) {
                if aside {
                    let _naming = naming();
                    self.set_aside(path, &full)?;
                }
                if is_taken(&full) {
                    folder.trash(&[path.into()])?;
                }
            }
            fs::create_dir(&full)?;
        }
        self.index().know(path, entry.clone(), None)?;
        Ok(true)
    }

    /// What's here with everything in it is to go, and nothing in it is anything else.
    fn goes(&self, path: &str, gone: &BTreeMap<String, Entry>) -> bool {
        if !gone.contains_key(path) || !matches!(self.spot(path), Spot::Known) {
            return false;
        }
        let full = self.root.join(path);
        if !full.is_dir() {
            return true;
        }
        let Ok(mut all) = fs::read_dir(&full) else { return false };
        all.all(|own| {
            let Ok(own) = own else { return false };
            let name = own.file_name();
            name.to_str().is_some_and(|name| is_left_out(name) || self.goes(&join(path, name), gone))
        })
    }

    /// Something in this folder stays: that's new here, or the other computer doesn't have it.
    fn holds_more(&self, path: &str, gone: &BTreeMap<String, Entry>) -> bool {
        let Ok(mut all) = fs::read_dir(self.root.join(path)) else { return false };
        all.any(|own| {
            let Ok(own) = own else { return false };
            let name = own.file_name();
            let Some(name) = name.to_str() else { return true };
            let (path, is_folder) = (join(path, name), own.file_type().is_ok_and(|kind| kind.is_dir()));
            !is_left_out(name) && (!gone.contains_key(&path) || is_folder && self.holds_more(&path, gone))
        })
    }

    /// A folder is there on every computer again, whatever it became elsewhere.
    fn stay(&self, path: &str) -> Result<()> {
        self.index().change(path, &unlocked(&self.name), What::Folder, None)
    }

    /// It's a file elsewhere now, which comes once the folder isn't here.
    fn clear(&self, folder: &Folder, path: &str, went: &mut Went) -> Result<()> {
        if !matches!(self.spot(path), Spot::Known) {
        } else if self.holds_more(path, &BTreeMap::new()) {
            self.stay(path)?;
        } else if let Err(why) = folder.trash(&[path.into()]) {
            went.troubles.insert(path.into(), why);
            return Ok(());
        } else {
            self.index().change(path, &unlocked(&self.name), What::Gone, None)?;
        }
        went.again = true;
        Ok(())
    }

    /// Puts what's gone elsewhere in the trash, a folder as one.
    fn remove(&self, folder: &Folder, gone: &BTreeMap<String, Entry>, went: &mut Went) -> Result<()> {
        let mut done: BTreeSet<String> = BTreeSet::new();
        let trash = |path: &String, went: &mut Went| -> Result<bool> {
            if !self.goes(path, gone) {
                return Ok(false);
            }
            if let Err(why) = folder.trash(std::slice::from_ref(path)) {
                went.troubles.insert(path.clone(), why);
                return Ok(true);
            }
            let inside = format!("{path}/");
            for (own, entry) in gone.iter().filter(|(own, _)| *own == path || own.starts_with(&inside)) {
                self.index().know(own, entry.clone(), None)?;
                went.done += 1;
            }
            Ok(true)
        };
        let mut left = Vec::new();
        for path in gone.keys() {
            if is_in(path, &done) {
                continue;
            }
            if trash(path, went)? {
                done.insert(path.clone());
            } else {
                left.push(path);
            }
        }
        // A folder's own follows what was in it
        for path in left.into_iter().rev() {
            if trash(path, went)? {
                continue;
            }
            if self.root.join(path).is_dir() && self.holds_more(path, gone) {
                self.stay(path)?;
                went.done += 1;
            } else if let Spot::Never(why) = self.spot(path) {
                went.troubles.insert(path.clone(), why);
            } else {
                went.again = true;
            }
        }
        Ok(())
    }

    /// Makes this folder what another computer has, as far as that's newer. `get` brings a file of it, by its path, to
    /// where it's told. It begins no more of them after `until`.
    pub async fn pull<G, F>(self: &Arc<Self>, theirs: &Entries, get: G, until: Instant) -> Result<Went>
    where
        G: Fn(String, PathBuf) -> F,
        F: Future<Output = Result<(), Why>> + Send + 'static,
    {
        let folder = Arc::new(self.folder()?);
        let (mut went, mut gone, mut files, mut made, mut turned) = (Went::default(), BTreeMap::new(), Vec::new(), Vec::new(), Vec::new());
        {
            let mut index = self.index();
            for (path, theirs) in theirs {
                match step(index.entry(path), theirs) {
                    None => {}
                    Some(Step::Know(entry)) => {
                        let stamp = index.all().get(path).and_then(|own| own.stamp.clone());
                        index.know(path, entry, stamp)?;
                        went.done += 1;
                    }
                    Some(Step::Remove(entry)) => drop(gone.insert(path.clone(), entry)),
                    Some(Step::Take { entry, aside }) => match check(path) {
                        Ok(()) if entry.what == What::Folder => made.push((path.clone(), entry, aside)),
                        Ok(()) if index.entry(path).is_some_and(|own| own.what == What::Folder) => turned.push(path),
                        Ok(()) => files.push((path.clone(), entry, aside)),
                        Err(why) => drop(went.troubles.insert(path.clone(), why)),
                    },
                }
            }
        }
        let fate = |path: &str, did: Result<bool>, went: &mut Went| match did {
            Ok(true) => went.done += 1,
            Ok(false) => went.again = true,
            Err(why) => drop(went.troubles.insert(path.into(), why)),
        };
        for (path, entry, aside) in made {
            fate(&path, self.make(&folder, &path, &entry, aside), &mut went);
        }
        if !files.is_empty() {
            self.bring(&folder, files, &mut gone, get, until, &fate, &mut went).await?;
        }
        self.remove(&folder, &gone, &mut went)?;
        for path in turned {
            self.clear(&folder, path, &mut went)?;
        }
        self.save()?;
        Ok(went)
    }

    #[expect(clippy::too_many_arguments, reason = "it's the middle of `pull`")]
    async fn bring<G, F>(
        self: &Arc<Self>,
        folder: &Arc<Folder>,
        files: Vec<(String, Entry, bool)>,
        gone: &mut BTreeMap<String, Entry>,
        get: G,
        until: Instant,
        fate: &impl Fn(&str, Result<bool>, &mut Went),
        went: &mut Went,
    ) -> Result<()>
    where
        G: Fn(String, PathBuf) -> F,
        F: Future<Output = Result<(), Why>> + Send + 'static,
    {
        // What's here already, by what it holds
        let wanted: HashSet<String> = files.iter().filter_map(|(_, entry, _)| entry.what.sum().map(String::from)).collect();
        let mut here: HashMap<String, Vec<String>> = HashMap::new();
        for (path, own) in self.index().all() {
            if let Some(sum) = own.entry.what.sum().filter(|sum| wanted.contains(*sum)) {
                here.entry(sum.into()).or_default().push(path.clone());
            }
        }
        let arrival = folder.receive("")?;
        let mut going = JoinSet::new();
        for (number, (path, entry, aside)) in files.into_iter().enumerate() {
            let What::File { size, sum, .. } = &entry.what else { continue };
            let (size, sum) = (*size, sum.clone());
            let same: Vec<_> = here.get(&sum).into_iter().flatten().filter(|own| matches!(self.spot(own), Spot::Known)).cloned().collect();
            // It was only moved. One that can't be written to can't be given its time either, so that's copied.
            let can_move = |own: &&String| gone.contains_key(*own) && fs::metadata(self.root.join(own)).is_ok_and(|about| !about.permissions().readonly());
            if let Some(from) = same.iter().find(can_move) {
                let did = self.land(folder, &self.root.join(from), &path, &entry, aside);
                if let Ok(true) = did
                    && let Some(own) = gone.remove(from)
                {
                    self.index().know(from, own, None)?;
                }
                fate(&path, did, went);
                continue;
            }
            if going.len() >= AT_ONCE {
                self.landed(folder, going.join_next().await, fate, went);
            }
            if Instant::now() >= until || self.stop.load(Relaxed) {
                went.again = true;
                break;
            }
            if !folder.has_room(size)? {
                fate(&path, Err(problem("noRoom")), went);
                continue;
            }
            let to = arrival.hidden.join(number.to_string());
            let copied = same.first().map(|own| self.root.join(own));
            let (own, fetched) = (self.clone(), copied.is_none().then(|| get(path.clone(), to.clone())));
            going.spawn(async move {
                if let Some(fetched) = fetched
                    && let Err(why) = fetched.await
                {
                    // It's gone or different there, which that computer says soon, or the computer is away
                    eprintln!("{path} didn't come: {why}");
                    return (path, entry, aside, to, Ok(false));
                }
                let from = to.clone();
                let read = spawn_blocking(move || {
                    if let Some(copied) = copied {
                        io::copy(&mut File::open(copied)?, &mut File::create_new(&from)?)?;
                    }
                    sum_of(&from, &own.stop)
                });
                let got = read.await.map_err(Problem::system).and_then(|got| got.map_err(Problem::from));
                (path, entry, aside, to, got.map(|got| got == sum))
            });
        }
        while let Some(done) = going.join_next().await {
            self.landed(folder, Some(done), fate, went);
        }
        Ok(())
    }

    #[expect(clippy::type_complexity, reason = "it's what comes out of `bring`")]
    fn landed(
        &self,
        folder: &Folder,
        done: Option<Result<(String, Entry, bool, PathBuf, Result<bool>), tokio::task::JoinError>>,
        fate: &impl Fn(&str, Result<bool>, &mut Went),
        went: &mut Went,
    ) {
        match done {
            None => {}
            Some(Ok((path, _, _, _, Err(why)))) => drop(went.troubles.insert(path, why)),
            Some(Ok((_, _, _, _, Ok(false)))) => went.again = true,
            Some(Ok((path, entry, aside, from, Ok(true)))) => fate(&path, self.land(folder, &from, &path, &entry, aside), went),
            Some(Err(error)) => eprintln!("a file on its way was lost: {error}"),
        }
    }

    /// How many files this computer has yet to get from another, and that one from this.
    pub fn apart(&self, theirs: &Entries) -> (usize, usize) {
        let index = self.index();
        let is_work = |step: Option<Step>| matches!(step, Some(Step::Take { .. } | Step::Remove(_)));
        let get = theirs.iter().filter(|(path, entry)| is_work(step(index.entry(path), entry))).count();
        let give = index.all().iter().filter(|(path, own)| is_work(step(theirs.get(*path), &own.entry))).count();
        (get, give)
    }
}
