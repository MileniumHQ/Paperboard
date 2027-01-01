//! Copies of a panel's files, kept somewhere safe. Each holds what changed since the one before, and can be
//! put back without looking for any other by hand.
//!
//! Computers share a place without a lock, by the order they do things in: whoever makes a backup puts its
//! list there first and then looks which backups there are, and whoever removes one removes its record first
//! and then looks for lists. One of the two always sees the other. v0.5 does the same.
mod archive;
mod format;
mod shelf;

use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex, PoisonError,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use paper::{
    BackupInfo,
    lang::Strings,
    problem::{Problem, Result},
    strings,
};
use serde_json::Value;

use archive::{Packed, at, digest, look, pack, unpack, unpack_old, wants};
use format::{Archive, LIST, NEEDS, RECORD, Seen, hex, is_id, is_target, paths_fit};
pub use format::{List, Maker, Record, is_in, is_path};
pub use shelf::{Arriving, Folder, Shelf, Slice};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// How many files are named that can't be in a backup.
const NAMED: usize = 3;

/// One of what goes wrong with backups, in people's words.
pub fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// Hears how many bytes are done. What it says ends the work.
pub type News<'a> = dyn FnMut(u64) -> Result<()> + 'a;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    /// Looking for what changed.
    Looking,
    Packing,
    /// Nothing more is read from the files that are backed up.
    Copied,
    Saving,
    Loading,
}

/// Hears a step, how far it is, and how far it goes.
pub type Steps<'a> = dyn FnMut(Step, u64, u64) -> Result<()> + 'a;

/// What to back up.
#[derive(Clone, Debug)]
pub struct Wanted {
    pub panel: String,
    pub version: Option<String>,
    pub target: Option<String>,
    /// What it is, for people.
    pub name: Option<String>,
    pub label: Option<String>,
    /// The folder that `paths` are in, and whether that isn't the panel's own.
    pub root: PathBuf,
    pub elsewhere: bool,
    /// An empty one is the whole folder.
    pub paths: Vec<String>,
    pub exclude: Vec<String>,
    /// Names to leave out wherever they are.
    pub skip: Vec<String>,
    /// It's all of that, or there's no backup.
    pub whole: bool,
    pub data: Value,
    pub computer: Maker,
}

/// Which of the backups at a place.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Which {
    /// `<panel>/<target>`.
    pub folder: String,
    pub id: String,
}

/// What's at a place.
#[derive(Default)]
pub struct All {
    /// The newest first.
    pub records: Vec<Record>,
    /// Those whose record can't be read.
    pub damaged: Vec<Which>,
    files: Vec<Named>,
}

struct Named {
    name: String,
    size: u64,
    which: Which,
    kind: Kind,
}

#[derive(PartialEq)]
enum Kind {
    Record,
    List,
    Archive,
}

/// A file that belongs to a backup, by its name.
fn named((name, size): (String, u64)) -> Option<Named> {
    let (folder, file) = name.rsplit_once('/')?;
    let (panel, target) = folder.split_once('/')?;
    let plain = |part: &str| !part.starts_with('.') && !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte));
    let (id, ending) = file.split_at_checked(22)?;
    let kind = match ending {
        ".json" => Kind::Record,
        ".pblist" => Kind::List,
        _ => {
            let number = ending.strip_suffix(".pbbackup")?;
            let fits = number.is_empty() || number.strip_prefix('.').is_some_and(|number| (1..=5).contains(&number.len()) && number.parse::<u32>().is_ok());
            fits.then_some(Kind::Archive)?
        }
    };
    let which = Which { folder: folder.into(), id: id.into() };
    (plain(panel) && plain(target) && is_id(id)).then_some(Named { name, size, which, kind })
}

/// Whether a file with this name could belong to a backup.
pub fn is_name(name: &str) -> bool {
    named((name.into(), 0)).is_some()
}

/// Where the backups of a panel are at a place, or of one thing of its own.
pub fn folder_of(panel: &str, target: Option<&str>) -> String {
    let panel: String = panel.chars().map(|own| if own.is_ascii_alphanumeric() || "_.-".contains(own) { own } else { '_' }).collect();
    // A target never begins like this
    format!("{panel}/{}", target.unwrap_or("_panel"))
}

impl Which {
    /// `None` when there can't be one like that.
    pub fn new(panel: &str, target: Option<&str>, id: &str) -> Option<Self> {
        (target.is_none_or(is_target) && is_id(id)).then(|| Self { folder: folder_of(panel, target), id: id.into() })
    }

    /// All that's known of one whose record can't be read.
    pub fn info(&self) -> BackupInfo {
        let target = self.folder.split_once('/').map(|(_, target)| target).filter(|target| is_target(target));
        let time = jiff::civil::DateTime::strptime("%Y%m%d-%H%M%S", self.id.get(..15).unwrap_or_default());
        let made = time.ok().and_then(|time| time.to_zoned(jiff::tz::TimeZone::UTC).ok()).map_or(0, |time| time.timestamp().as_millisecond());
        BackupInfo { id: self.id.clone(), target: target.map(Into::into), made: made.max(0) as u64, damaged: true, ..Default::default() }
    }

    pub fn of(record: &Record) -> Self {
        Self { folder: folder_of(&record.panel_id, record.target.as_deref()), id: record.id.clone() }
    }

    fn file(&self, ending: &str) -> String {
        format!("{}/{}{ending}", self.folder, self.id)
    }

    fn part(&self, place: usize) -> String {
        if place == 0 { self.file(".pbbackup") } else { self.file(&format!(".{}.pbbackup", place + 1)) }
    }
}

/// What a backup that was cut off left there is nobody's by then.
const STRAY: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// A disk's clock may stand still for as long: a file changed again in one tick keeps its times.
const FRESH: f64 = 2500.;
const AT_ONCE: usize = 8;

fn now() -> SystemTime {
    SystemTime::now()
}

fn new_id() -> Result<String> {
    let mut random = [0; 3];
    getrandom::fill(&mut random).map_err(Problem::system)?;
    Ok(format!("{}-{}", first_id(now()), hex(random)))
}

/// What the IDs of backups made at this time begin with.
fn first_id(time: SystemTime) -> String {
    let time = jiff::Timestamp::try_from(time).unwrap_or(jiff::Timestamp::UNIX_EPOCH);
    time.strftime("%Y%m%d-%H%M%S").to_string()
}

/// The backups at one place.
pub struct Backups {
    shelf: Box<dyn Shelf>,
    /// For what's on its way, on the disk of what's backed up.
    work: PathBuf,
    /// Records never change.
    read: Mutex<HashMap<String, Record>>,
}

/// A file that's gone once nobody needs it.
struct Passing(PathBuf);

impl Drop for Passing {
    fn drop(&mut self) {
        // quiet: it may never have been made, and what's left is cleared at the next start
        let _ = fs::remove_file(&self.0);
    }
}

impl Backups {
    pub fn new(shelf: Box<dyn Shelf>, work: PathBuf) -> Self {
        Self { shelf, work, read: Mutex::default() }
    }

    /// How much is there, of all panels, and how much more fits when that's known.
    pub fn room(&self) -> Result<(u64, Option<u64>)> {
        Ok((self.shelf.list("")?.iter().map(|(_, size)| size).sum(), self.shelf.free()?))
    }

    fn passing(&self) -> Result<Passing> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        fs::create_dir_all(&self.work)?;
        Ok(Passing(self.work.join(format!("{}-{}", std::process::id(), NEXT.fetch_add(1, Relaxed)))))
    }

    /// A small file from there.
    fn get(&self, name: &str, most: u64) -> Result<Passing> {
        let file = self.passing()?;
        self.shelf.get(name, &file.0, most, &mut |_| Ok(()))?;
        Ok(file)
    }

    fn is_there(&self, name: &str) -> Result<bool> {
        Ok(self.shelf.list(name)?.iter().any(|(own, _)| own == name))
    }

    // What there is

    /// Everything whose name begins with this: a panel's folder and a slash, `folder_of` and a slash, or
    /// nothing for all there is.
    pub fn all(&self, start: &str) -> Result<All> {
        let files: Vec<Named> = self.shelf.list(start)?.into_iter().filter_map(named).collect();
        let whole: HashSet<&Which> = files.iter().filter(|file| file.kind != Kind::Record).map(|file| &file.which).collect();
        // One without its files never finished, or is half removed
        let waiting = Mutex::new(files.iter().filter(|file| file.kind == Kind::Record && whole.contains(&file.which)));
        let found = Mutex::new((Vec::new(), Vec::new()));
        let read = || -> Result<()> {
            loop {
                let Some(file) = waiting.lock().unwrap_or_else(PoisonError::into_inner).next() else { return Ok(()) };
                let record = match self.record(&file.name) {
                    Err(_) if !self.is_there(&file.name)? => continue,
                    record => record?,
                };
                let mut found = found.lock().unwrap_or_else(PoisonError::into_inner);
                match record.filter(|record| Which::of(record) == file.which) {
                    Some(record) => found.0.push(record),
                    None => found.1.push(file.which.clone()),
                }
            }
        };
        thread::scope(|scope| {
            let readers: Vec<_> = (0..AT_ONCE).map(|_| scope.spawn(read)).collect();
            readers.into_iter().try_for_each(|reader| reader.join().unwrap_or_else(|_| Err(problem("damaged"))))
        })?;
        let (mut records, damaged) = found.into_inner().unwrap_or_else(PoisonError::into_inner);
        records.sort_by(|a, b| (b.made(), &b.id).cmp(&(a.made(), &a.id)));
        Ok(All { records, damaged, files })
    }

    /// `None` when it can't be read as one.
    fn record(&self, name: &str) -> Result<Option<Record>> {
        let known = || self.read.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(record) = known().get(name) {
            return Ok(Some(record.clone()));
        }
        let record = Record::read(&fs::read(&self.get(name, RECORD)?.0)?);
        if let Some(record) = &record {
            known().insert(name.into(), record.clone());
        }
        Ok(record)
    }

    pub fn find(&self, which: &Which) -> Result<Record> {
        let name = which.file(".json");
        match self.record(&name) {
            Ok(record) => record.ok_or_else(|| problem("damaged")),
            Err(_) if !self.is_there(&name)? => Err(Problem::gone()),
            Err(error) => Err(error),
        }
    }

    /// What's in a backup.
    pub fn list(&self, record: &Record, news: &mut Steps<'_>) -> Result<List> {
        if record.format == 2 {
            return unpack_old(&self.old(record, news)?.0, None, |_| false);
        }
        List::read(&self.get(&Which::of(record).file(".pblist"), LIST)?.0, Some(&record.sha256))
    }

    /// The archive of one from before v0.5.
    fn old(&self, record: &Record, news: &mut Steps<'_>) -> Result<Passing> {
        let file = self.passing()?;
        self.shelf.get(&Which::of(record).file(".pbbackup"), &file.0, record.size, &mut |done| news(Step::Loading, done, record.size))?;
        if digest(&file.0, &mut |_| Ok(()))? != record.sha256 {
            return Err(problem("damaged"));
        }
        Ok(file)
    }

    // Making one

    /// Returns it, and what couldn't be read.
    pub fn make(&self, wanted: &Wanted, news: &mut Steps<'_>) -> Result<(Record, Vec<String>)> {
        let named = |name: &Option<String>| name.as_ref().is_none_or(|name| name.encode_utf16().count() <= 200);
        if !paths_fit(&wanted.paths, &wanted.exclude) || !wanted.target.as_deref().is_none_or(is_target) || !named(&wanted.name) || !named(&wanted.label) {
            return Err(problem("cannotBe"));
        }
        news(Step::Looking, 0, 0)?;
        let own = Which { folder: folder_of(&wanted.panel, wanted.target.as_deref()), id: new_id()? };
        let mut all = self.all(&format!("{}/", own.folder))?;
        let strays: HashSet<String> = {
            let (before, kept) =
                (first_id(now() - STRAY), all.files.iter().filter(|file| file.kind == Kind::Record).map(|file| &file.which.id).collect::<HashSet<_>>());
            all.files.iter().map(|file| &file.which.id).filter(|id| **id < before && !kept.contains(id)).cloned().collect()
        };
        if !strays.is_empty() {
            self.clear(&own.folder, strays)?;
            all = self.all(&format!("{}/", own.folder))?;
        }
        let before = self.before(&all, wanted);
        let scanned_at = now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as f64;
        let mut found = look(&wanted.root, &wanted.paths, &wanted.exclude, &wanted.skip)?;
        let (mut archives, mut files) = match before {
            Some(before) => self.unchanged(&wanted.root, before, &all, &own.folder, &found.files, news)?,
            None => Default::default(),
        };
        let known: HashSet<&str> = files.iter().map(|file| file.seen.path.as_str()).collect();
        let fresh: Vec<Seen> = found.files.iter().filter(|file| !known.contains(file.path.as_str())).cloned().collect();
        let total: u64 = fresh.iter().map(|file| file.size).sum();
        news(Step::Packing, 0, total)?;
        let archive = self.passing()?;
        let Packed { files: packed, parts, sections, left_out } =
            pack(&wanted.root, &fresh, &archive.0, archives.len(), &mut |done| news(Step::Packing, done.min(total), total))?;
        news(Step::Copied, 0, 0)?;

        let added = packed.iter().map(|file| file.seen.size).sum();
        if !packed.is_empty() {
            archives.push(Archive { id: own.id.clone(), bytes: added, parts: parts.clone(), sections });
        }
        files.extend(packed);
        files.sort_by(|a, b| a.seen.path.cmp(&b.seen.path));
        found.left_out.extend(left_out);
        if wanted.whole && !found.left_out.is_empty() {
            return Err(problem("notWhole").with("files", found.left_out.iter().take(NAMED).map(String::as_str).collect::<Vec<_>>().join(", ")));
        }
        let list = List::new(scanned_at, wanted.data.clone(), archives, found.folders, files);
        let record = Record {
            format: 3,
            id: own.id.clone(),
            panel_id: wanted.panel.clone(),
            target: wanted.target.clone(),
            created_at: jiff::Timestamp::now().strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
            size: list.files.iter().map(|file| file.seen.size).sum(),
            sha256: String::new(),
            panel_version: wanted.version.clone(),
            label: wanted.label.clone(),
            root: wanted.elsewhere.then(|| wanted.root.display().to_string()),
            paths: wanted.paths.clone(),
            exclude: wanted.exclude.clone(),
            added,
            needs: list.archives.iter().map(|archive| archive.id.clone()).filter(|id| *id != own.id).collect(),
            computer: Some(wanted.computer.clone()),
            name: wanted.name.clone(),
        };
        let mut put = Vec::new();
        self.keep(&own, record, &list, &archive.0, &mut put, news).map(|record| (record, found.left_out)).inspect_err(|_| {
            for name in put.iter().rev() {
                if let Err(error) = self.shelf.remove(name) {
                    eprintln!("{name} belongs to no backup and goes with a later one: {error}");
                }
            }
        })
    }

    /// Puts it there. `put` is what was, also when it fails.
    fn keep(&self, own: &Which, mut record: Record, list: &List, archive: &Path, put: &mut Vec<String>, news: &mut Steps<'_>) -> Result<Record> {
        let (listed, recorded) = (self.passing()?, self.passing()?);
        record.sha256 = list.write(&listed.0)?;
        let list_file = Slice::all(&listed.0)?;
        let parts = list.archives.last().filter(|archive| archive.id == own.id).map_or(&[][..], |archive| &archive.parts);
        let total = list_file.size + parts.iter().map(|part| part.size).sum::<u64>();
        let mut sent = 0;
        let mut send = |name: String, from: &Slice| {
            put.push(name.clone());
            self.shelf.put(&name, from, &mut |done| news(Step::Saving, (sent + done).min(total), total))?;
            sent += from.size;
            Ok::<_, Problem>(())
        };
        for (place, part) in parts.iter().enumerate() {
            send(own.part(place), &Slice { file: archive.into(), start: place as u64 * archive::PART, size: part.size })?;
        }
        send(own.file(".pblist"), &list_file)?;
        // What it leans on may have been removed meanwhile
        let all = self.all(&format!("{}/", own.folder))?;
        let held: HashSet<&str> =
            all.records.iter().flat_map(|other| [&other.id].into_iter().chain(&other.needs)).chain([&own.id]).map(String::as_str).collect();
        if list.archives.iter().any(|archive| !held.contains(archive.id.as_str()) || !all.has(&own.folder, archive)) {
            return Err(problem("meanwhile"));
        }
        let text = serde_json::to_vec(&record).map_err(io::Error::from)?;
        // One that can't be read back would be no backup
        if text.len() as u64 > RECORD || Record::read(&text).is_none() {
            return Err(problem("cannotBe"));
        }
        fs::write(&recorded.0, text)?;
        send(own.file(".json"), &Slice::all(&recorded.0)?)?;
        Ok(record)
    }

    /// The newest that the next one can lean on. Without it, the next one holds everything itself.
    fn before(&self, all: &All, wanted: &Wanted) -> Option<List> {
        let newest = all.records.iter().find(|record| record.format == 3 && record.computer.as_ref().is_some_and(|by| by.id == wanted.computer.id))?;
        self.list(newest, &mut |_, _, _| Ok(()))
            .inspect_err(|error| eprintln!("the list of {} can't be read, so the next backup starts over: {error}", newest.id))
            .ok()
    }

    /// Which files are in a backup already, with the archives they're in. An archive that's hardly used
    /// anymore isn't leaned on, so that it can go one day.
    fn unchanged(
        &self,
        root: &Path,
        before: List,
        all: &All,
        folder: &str,
        files: &[Seen],
        news: &mut Steps<'_>,
    ) -> Result<(Vec<Archive>, Vec<format::Listed>)> {
        let there: Vec<bool> = before.archives.iter().map(|archive| all.has(folder, archive)).collect();
        let known: HashMap<&str, &format::Listed> =
            before.files.iter().filter(|file| there[file.archive]).map(|file| (file.seen.path.as_str(), file)).collect();
        let near = |a: f64, b: f64| (a - b).abs() < 0.001;
        let mut same = Vec::new();
        for file in files {
            let Some(was) = known.get(file.path.as_str()).filter(|was| was.seen.size == file.size) else { continue };
            let untouched = near(was.seen.modified, file.modified)
                && near(was.seen.changed, file.changed)
                && was.seen.modified.max(was.seen.changed) < before.scanned_at - FRESH;
            let is_same = untouched
                || match digest(&at(root, &file.path), &mut |_| news(Step::Looking, 0, 0)) {
                    Ok(sha256) => sha256 == was.sha256,
                    Err(stopped) if stopped.key == "stopped" => return Err(stopped),
                    // Packing it finds out why
                    Err(_) => false,
                };
            if is_same {
                same.push(format::Listed { seen: file.clone(), ..(*was).clone() });
            }
        }
        let mut used = vec![0; before.archives.len()];
        same.iter().for_each(|file| used[file.archive] += file.seen.size);
        let mut worth: Vec<usize> =
            (0..used.len()).filter(|at| same.iter().any(|file| file.archive == *at) && used[*at] * 2 >= before.archives[*at].bytes).collect();
        worth.sort_by_key(|at| std::cmp::Reverse(used[*at]));
        worth.truncate(NEEDS);
        worth.sort_unstable();
        same.retain_mut(|file| match worth.iter().position(|at| *at == file.archive) {
            Some(place) => {
                file.archive = place;
                true
            }
            None => false,
        });
        Ok((worth.into_iter().map(|at| before.archives[at].clone()).collect(), same))
    }

    // Removing

    /// Removes a backup, and what no other needs of it.
    pub fn remove(&self, which: &Which) -> Result<()> {
        let record = self.find(which).ok();
        // Its record goes first, so that a half removed one isn't there
        let name = which.file(".json");
        self.shelf.remove(&name)?;
        self.read.lock().unwrap_or_else(PoisonError::into_inner).remove(&name);
        self.shelf.remove(&which.file(".pblist"))?;
        self.clear(&which.folder, record.map(|record| record.needs).into_iter().flatten().chain([which.id.clone()]).collect())
    }

    /// Removes the files with these IDs that nobody needs.
    fn clear(&self, folder: &str, ids: HashSet<String>) -> Result<()> {
        for id in ids {
            // Looked at anew before each: another computer may be making one that leans on it
            let all = self.all(&format!("{folder}/"))?;
            let Some(needed) = self.needed(&all)? else { return Ok(()) };
            if needed.contains(&id) {
                continue;
            }
            for file in all.files.iter().filter(|file| file.which.id == id && file.kind != Kind::Record) {
                self.shelf.remove(&file.name)?;
            }
        }
        Ok(())
    }

    /// Which archives any backup needs, also one that's being made: that has its list there, and no record
    /// yet. `None` when one of them can't be read, so any may be needed.
    fn needed(&self, all: &All) -> Result<Option<HashSet<String>>> {
        if !all.damaged.is_empty() {
            return Ok(None);
        }
        let mut needed: HashSet<String> = all.records.iter().flat_map(|record| record.needs.iter().chain([&record.id])).cloned().collect();
        let done: HashSet<&Which> = all.files.iter().filter(|file| file.kind == Kind::Record).map(|file| &file.which).collect();
        let since = first_id(now() - STRAY);
        for file in all.files.iter().filter(|file| file.kind == Kind::List && file.which.id >= since && !done.contains(&file.which)) {
            match self.get(&file.name, LIST).and_then(|list| List::read(&list.0, None)) {
                Ok(list) => needed.extend(list.archives.into_iter().map(|archive| archive.id).chain([file.which.id.clone()])),
                // It failed meanwhile, and took its list with it
                Err(_) if !self.is_there(&file.name)? => {}
                Err(_) => return Ok(None),
            }
        }
        Ok(Some(needed))
    }

    // Getting it back

    /// Writes a backup's files into a new folder: all of them, or those in these paths. Returns the panel's
    /// own data.
    pub fn bring(&self, record: &Record, only: Option<&[String]>, into: &Path, news: &mut Steps<'_>) -> Result<Value> {
        let wanted = wants(only);
        if record.format == 2 {
            let list = unpack_old(&self.old(record, news)?.0, Some(into), wanted)?;
            return Ok(list.data);
        }
        let list = self.list(record, news)?;
        let has = |path: &String| path.is_empty() || list.files.iter().map(|file| &file.seen.path).chain(&list.folders).any(|own| is_in(own, path));
        if !only.is_none_or(|only| only.iter().all(has)) {
            return Err(Problem::gone());
        }
        for folder in list.folders.iter().filter(|folder| wanted(folder)) {
            fs::create_dir_all(at(into, folder))?;
        }
        let mut by_archive: HashMap<usize, Vec<&format::Listed>> = HashMap::new();
        list.files.iter().filter(|file| wanted(&file.seen.path)).for_each(|file| by_archive.entry(file.archive).or_default().push(file));
        let runs: Vec<_> = by_archive.iter().flat_map(|(at, files)| list.archives[*at].runs(files)).collect();
        let total = runs.iter().map(|run| run.end - run.start).sum();
        let mut came = 0;
        for run in runs {
            let which = Which { folder: folder_of(&record.panel_id, record.target.as_deref()), id: run.archive.id.clone() };
            let (mut files, mut from) = (Vec::new(), Vec::new());
            let mut start = 0;
            for (place, part) in run.archive.parts.iter().enumerate() {
                let end = start + part.size;
                let (own_start, own_end) = (run.start.max(start), run.end.min(end));
                if own_start < own_end {
                    let file = self.passing()?;
                    // Of what's asked for, as only whole parts can be had
                    let share = |done: u64| came + done * (own_end - own_start) / part.size;
                    self.shelf.get(&which.part(place), &file.0, part.size, &mut |done| news(Step::Loading, share(done).min(total), total))?;
                    if digest(&file.0, &mut |_| Ok(()))? != part.sha256 {
                        return Err(problem("damaged"));
                    }
                    from.push(Slice { file: file.0.clone(), start: own_start - start, size: own_end - own_start });
                    files.push(file);
                    came += own_end - own_start;
                }
                start = end;
            }
            unpack(&from, &run.files, into)?;
        }
        Ok(list.data)
    }
}

impl All {
    /// Whether every part of an archive is there.
    fn has(&self, folder: &str, archive: &Archive) -> bool {
        let which = Which { folder: folder.into(), id: archive.id.clone() };
        archive.parts.iter().enumerate().all(|(place, part)| {
            let name = which.part(place);
            self.files.iter().any(|file| file.name == name && file.size == part.size)
        })
    }
}

/// Sections of an archive that are beside each other, and what's wanted of them.
struct Run<'a> {
    archive: &'a Archive,
    start: u64,
    end: u64,
    files: Vec<&'a format::Listed>,
}

impl Archive {
    fn runs<'a>(&'a self, files: &[&'a format::Listed]) -> Vec<Run<'a>> {
        let size = self.parts.iter().map(|part| part.size).sum();
        let mut files = files.to_vec();
        files.sort_by_key(|file| file.section);
        let mut runs: Vec<Run> = Vec::new();
        for file in files {
            let (start, end) = (self.sections[file.section], self.sections.get(file.section + 1).copied().unwrap_or(size));
            match runs.last_mut().filter(|run| run.end >= start) {
                Some(run) => {
                    run.end = end;
                    run.files.push(file);
                }
                None => runs.push(Run { archive: self, start, end, files: vec![file] }),
            }
        }
        runs
    }
}

/// Clears away what a program that ended was still working on.
pub fn clear(work: &Path) -> io::Result<()> {
    match fs::remove_dir_all(work) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests;
