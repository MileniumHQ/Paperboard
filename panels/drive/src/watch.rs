//! Watching a place for files that come, change or go, for scripts that wait for it.
//!
//! The system only says where to look: it can leave things out, or put many in one. So each folder it
//! names is read again once it's quiet there, and compared with what was in it. A file that's saved by
//! putting a new one in its place has changed, and a folder that's moved in brings each file in it.
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs, io,
    path::{MAIN_SEPARATOR_STR, Path, PathBuf},
    sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel},
    thread,
    time::{Duration, Instant, SystemTime},
};

use folders::{is_hidden, join, split};
use notify::{
    Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode},
};

/// A folder is read once nothing was said of it for `quiet`, or after `longest`. One that can't be watched
/// is tried `again`, and what happened until then is told then.
#[derive(Clone, Copy)]
struct Times {
    quiet: Duration,
    longest: Duration,
    again: Duration,
}

const TIMES: Times = Times { quiet: Duration::from_secs(1), longest: Duration::from_secs(10), again: Duration::from_secs(30) };

/// Names of files that aren't whole yet, and of what programs put beside a file that's open.
const UNFINISHED: ([&str; 9], [&str; 3]) = ([".part", ".partial", ".crdownload", ".download", ".tmp", ".temp", ".swp", ".swx", "~"], ["~$", ".~lock.", ".#"]);

/// Those that went are told first, so that a file is gone before another is there by its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Became {
    Removed,
    Changed,
    Added,
}

/// Goes on for as long as someone has it.
pub struct Watch(Sender<Said>);

impl Drop for Watch {
    fn drop(&mut self) {
        // quiet: it has ended already
        let _ = self.0.send(Said::Stop);
    }
}

/// What became of files, by their paths, or why that isn't known.
pub type Told = Result<Vec<(Became, String)>, String>;

enum Said {
    /// Something is different here, or somewhere.
    At(PathBuf),
    Anywhere,
    Failed(notify::Error),
    Stop,
}

impl Watch {
    /// `tell` hears what becomes of the files in `root`, and nothing of those in `not`. It also hears
    /// that they can't be watched for now, and nothing once they are.
    pub fn new(root: PathBuf, not: PathBuf, tell: impl FnMut(Told) + Send + 'static) -> Self {
        Self::with(root, not, TIMES, tell)
    }

    fn with(root: PathBuf, not: PathBuf, times: Times, tell: impl FnMut(Told) + Send + 'static) -> Self {
        let (say, heard) = channel();
        let sender = say.clone();
        thread::spawn(move || {
            // It isn't in the place when it isn't there
            let not = not.canonicalize().unwrap_or(not);
            let mut watching = Watching { root, not, times, known: HashMap::new(), begun: false, fails: false, tell };
            let mut last = String::new();
            while let Err(why) = watching.run(&say, &heard) {
                let why = why.to_string();
                if !watching.fails || why != last {
                    (watching.tell)(Err(why.clone()));
                }
                (watching.fails, last) = (true, why);
                let until = Instant::now() + times.again;
                loop {
                    match heard.recv_timeout(until.saturating_duration_since(Instant::now())) {
                        Ok(Said::Stop) => return,
                        Ok(_) => {}
                        Err(_) => break,
                    }
                }
            }
        });
        Self(sender)
    }
}

#[derive(Clone, PartialEq)]
enum Seen {
    Folder,
    File { size: u64, modified: Option<SystemTime>, number: u64 },
}

type Files = BTreeMap<String, Seen>;

struct Watching<T> {
    root: PathBuf,
    not: PathBuf,
    times: Times,
    /// What was in each folder when it was last read.
    known: HashMap<String, Files>,
    /// All of it was read once.
    begun: bool,
    /// The last try didn't work.
    fails: bool,
    tell: T,
}

fn is_unfinished(name: &str) -> bool {
    let lower = name.to_lowercase();
    is_hidden(name) || UNFINISHED.0.iter().any(|end| lower.ends_with(end)) || UNFINISHED.1.iter().any(|start| lower.starts_with(start))
}

fn gone(error: &io::Error) -> bool {
    use io::ErrorKind::{NotADirectory, NotFound, PermissionDenied};
    matches!(error.kind(), NotFound | NotADirectory | PermissionDenied)
}

/// Tells a file from another that has its name now. On Windows, that's when it was made.
fn number_of(about: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    return std::os::unix::fs::MetadataExt::ino(about);
    #[cfg(windows)]
    return std::os::windows::fs::MetadataExt::creation_time(about);
}

impl<T: FnMut(Told)> Watching<T> {
    fn run(&mut self, say: &Sender<Said>, heard: &Receiver<Said>) -> Result<(), notify::Error> {
        let (root, say) = (self.root.canonicalize()?, say.clone());
        let hear = move |event: notify::Result<notify::Event>| {
            let said = match event {
                Err(error) => vec![Said::Failed(error)],
                Ok(event) if event.need_rescan() || event.paths.is_empty() => vec![Said::Anywhere],
                // Reading it is an event too
                Ok(event) if matches!(event.kind, EventKind::Access(kind) if kind != AccessKind::Close(AccessMode::Write)) => Vec::new(),
                Ok(event) => event.paths.into_iter().map(Said::At).collect(),
            };
            // quiet: nobody wants to know anymore
            said.into_iter().for_each(|own| drop(say.send(own)));
        };
        let mut watcher = RecommendedWatcher::new(hear, Config::default().with_follow_symlinks(false))?;
        watcher.watch(&root, RecursiveMode::Recursive)?;
        // Some systems begin a moment after they're asked to, so all of it is read again a while later
        let mut again = Some(Instant::now() + self.times.longest);
        let (mut dirty, mut all, mut since, mut last) = (BTreeSet::new(), self.begun, None, Instant::now());
        if self.begun {
            since = Some(last);
        } else {
            self.known.clear();
            self.read("", &mut Vec::new())?;
            self.begun = true;
        }
        if std::mem::take(&mut self.fails) {
            (self.tell)(Ok(Vec::new()));
        }
        loop {
            let due = since.map(|since: Instant| (last + self.times.quiet).min(since + self.times.longest));
            let said = match due.into_iter().chain(again).min() {
                Some(until) => heard.recv_timeout(until.saturating_duration_since(Instant::now())),
                None => heard.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match said {
                Ok(Said::Stop) | Err(RecvTimeoutError::Disconnected) => return Ok(()),
                Ok(Said::Failed(why)) => return Err(why),
                Ok(Said::Anywhere) => all = true,
                Ok(Said::At(path)) => {
                    let path = path.strip_prefix(&root).unwrap_or(Path::new("")).to_string_lossy().replace(MAIN_SEPARATOR_STR, "/");
                    if path.split('/').any(is_unfinished) {
                        continue;
                    }
                    // The folder it's in, and itself if that's a folder
                    dirty.insert(split(&path).0.to_string());
                    dirty.insert(path);
                }
                Err(RecvTimeoutError::Timeout) => {
                    if again.take_if(|again| *again <= Instant::now()).is_some() {
                        all = true;
                    }
                    self.look(&std::mem::take(&mut dirty), std::mem::take(&mut all))?;
                    since = None;
                    continue;
                }
            }
            last = Instant::now();
            since.get_or_insert(last);
        }
    }

    fn look(&mut self, dirty: &BTreeSet<String>, all: bool) -> io::Result<()> {
        // A disk that was pulled out lost no files
        if !self.root.is_dir() {
            return Ok(());
        }
        let nearest = |path: &String| {
            let mut path = path.as_str();
            // One that's new is read with the folder it's in
            while !path.is_empty() && !self.known.contains_key(path) {
                path = split(path).0;
            }
            path.to_string()
        };
        let folders: BTreeSet<String> = if all { self.known.keys().cloned().collect() } else { dirty.iter().map(nearest).collect() };
        let mut became = Vec::new();
        // Each comes after the folder it's in, and is gone by then if that is
        for folder in folders {
            if self.known.contains_key(&folder) {
                self.read(&folder, &mut became)?;
            }
        }
        became.sort();
        if !became.is_empty() {
            (self.tell)(Ok(became));
        }
        Ok(())
    }

    /// Compares a folder with what it was. A new one is read with all that's in it.
    fn read(&mut self, folder: &str, became: &mut Vec<(Became, String)>) -> io::Result<()> {
        let Some(now) = self.list(folder)? else {
            // The folder that it was in tells
            return if folder.is_empty() { Err(io::ErrorKind::NotFound.into()) } else { Ok(()) };
        };
        let was = self.known.insert(folder.into(), now.clone()).unwrap_or_default();
        for (name, was) in &was {
            let path = join(folder, name);
            match (was, now.get(name)) {
                (Seen::Folder, Some(Seen::Folder)) => {}
                (Seen::Folder, _) => self.lose(&path, became),
                (Seen::File { .. }, None | Some(Seen::Folder)) => became.push((Became::Removed, path)),
                (Seen::File { .. }, Some(now)) if now != was => became.push((Became::Changed, path)),
                (Seen::File { .. }, Some(_)) => {}
            }
        }
        for (name, now) in now {
            let path = join(folder, &name);
            match (now, was.get(&name)) {
                (Seen::Folder, Some(Seen::Folder)) => {}
                (Seen::Folder, _) => self.read(&path, became)?,
                (Seen::File { .. }, None | Some(Seen::Folder)) => became.push((Became::Added, path)),
                (Seen::File { .. }, Some(_)) => {}
            }
        }
        Ok(())
    }

    fn lose(&mut self, folder: &str, became: &mut Vec<(Became, String)>) {
        for (name, was) in self.known.remove(folder).unwrap_or_default() {
            let path = join(folder, &name);
            if was == Seen::Folder { self.lose(&path, became) } else { became.push((Became::Removed, path)) }
        }
    }

    /// What's in a folder, or `None` when it isn't there. Links lead to what's here already, or out.
    fn list(&self, folder: &str) -> io::Result<Option<Files>> {
        let full = self.root.join(folder);
        let all = match fs::read_dir(&full) {
            Ok(all) => all,
            Err(error) if gone(&error) => return Ok(None),
            Err(error) => return Err(error),
        };
        let mut files = Files::new();
        for entry in all {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().filter(|name| !is_unfinished(name)).map(String::from) else { continue };
            let about = match entry.metadata() {
                Ok(about) => about,
                Err(error) if gone(&error) => continue,
                Err(error) => return Err(error),
            };
            if about.is_dir() {
                let is_not = self.not.file_name() == Some(&entry.file_name()) && entry.path().canonicalize().is_ok_and(|full| full == self.not);
                if !is_not {
                    files.insert(name, Seen::Folder);
                }
            } else if about.is_file() {
                files.insert(name, Seen::File { size: about.len(), modified: about.modified().ok(), number: number_of(&about) });
            }
        }
        Ok(Some(files))
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::mpsc, time::Duration};

    use super::{Became::*, Times, Watch};

    #[test]
    fn files_that_come_change_and_go_are_told() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("root")).unwrap();
        let root = dir.path().join("root").canonicalize().unwrap();
        let away = dir.path().join("away");
        for (path, text) in [("a.txt", "a"), ("Old/one", "1"), ("Old/Deep/two", "2"), ("own/hidden", "x")] {
            fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
            fs::write(root.join(path), text).unwrap();
        }
        let (tell, told) = mpsc::channel();
        let times = Times { quiet: Duration::from_millis(100), longest: Duration::from_millis(400), again: Duration::from_millis(100) };
        let watch = Watch::with(root.clone(), root.join("own"), times, move |told| tell.send(told.unwrap()).unwrap());
        let hears = |count: usize| {
            let mut all = Vec::new();
            while all.len() < count {
                all.extend(told.recv_timeout(Duration::from_secs(20)).expect("something becomes of a file"));
            }
            all
        };
        let own = |became, path: &str| (became, path.to_string());
        // Once it's begun it says so, and what was there isn't new
        let mut number = 0;
        while told.recv_timeout(Duration::from_millis(300)).is_err() {
            number += 1;
            fs::write(root.join("begun"), number.to_string()).unwrap();
        }
        while told.recv_timeout(Duration::from_millis(500)).is_ok() {}

        // One that takes another's place, and one that isn't whole
        fs::write(root.join("a.txt.tmp"), "b").unwrap();
        fs::rename(root.join("a.txt.tmp"), root.join("a.txt")).unwrap();
        fs::write(root.join("film.mkv.part"), "b").unwrap();
        fs::write(root.join("own/hidden"), "y").unwrap();
        assert_eq!(hears(1), [own(Changed, "a.txt")]);
        // All that's in a folder comes and goes with it
        fs::rename(root.join("Old"), &away).unwrap();
        assert_eq!(hears(2), [own(Removed, "Old/Deep/two"), own(Removed, "Old/one")]);
        fs::rename(&away, root.join("New")).unwrap();
        assert_eq!(hears(2), [own(Added, "New/Deep/two"), own(Added, "New/one")]);
        fs::write(root.join("New/Deep/three"), "3").unwrap();
        assert_eq!(hears(1), [own(Added, "New/Deep/three")]);
        // The place itself went, as a disk does
        fs::rename(&root, dir.path().join("gone")).unwrap();
        assert!(told.recv_timeout(Duration::from_secs(1)).is_err());
        drop(watch);
    }
}
