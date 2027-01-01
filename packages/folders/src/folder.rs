//! A place's folder on this computer, and all that's done to what's in it. A path in it has its parts
//! apart by `/`, and comes from a window. Here it's checked before it touches the disk: nothing leads
//! out of the folder, by its name or through a link.
//!
//! What's on its way into a folder waits in a hidden one there, and gets its name once it's whole. What's
//! deleted waits in the place's trash. Both are v0.5's own.
use std::{
    collections::HashSet,
    fs::{self, File, Metadata},
    io,
    path::{MAIN_SEPARATOR, Path, PathBuf},
    sync::{LazyLock, Mutex, MutexGuard, PoisonError},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use paper::{FileKind, FileRow};
use serde::{Deserialize, Serialize};

use crate::{Problem, Result, problem};

pub const TRASH: &str = ".paperboard-trash";
/// In a folder that's the same on several computers: its ID. A disk's empty mount point has none, so what's on the disk
/// isn't taken for deleted.
pub(crate) const MARK: &str = ".paperboard-sync";
/// Around the 24 hex digits that name a hidden folder.
const PART: (&str, &str) = (".paperboard-upload-", ".part");
/// In such a folder: what was replaced, until what replaces it is there.
const REPLACED: &str = "replaced";
/// One that nothing was written to for this long was left behind. Another computer could be using it.
const LEFT: Duration = Duration::from_secs(10 * 60);
/// What a file's name can have, in bytes.
const NAME: usize = 255;
/// How many letters of a name fit a button.
const SHORT: usize = 32;
/// How long the trash keeps something.
const KEPT: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const NOTE: &str = "info.json";
const ITEM: &str = "item";

/// From seeing that a name is free until it's used, nothing else here may use one. The hidden
/// folders that are in use now are in it: two places can show the same folder.
static NAMING: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Mutex::default);

pub(crate) fn naming() -> MutexGuard<'static, HashSet<PathBuf>> {
    NAMING.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn milliseconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64)
}

pub fn modified(about: &Metadata) -> u64 {
    about.modified().map_or(0, milliseconds)
}

pub fn join(folder: &str, name: &str) -> String {
    if folder.is_empty() { name.into() } else { format!("{folder}/{name}") }
}

/// The folder something is in, and its name.
pub fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

/// A name for a place that has little room, without its middle if it's long.
pub fn short(name: &str) -> String {
    short_to(name, SHORT)
}

/// The same with at most this many letters.
pub fn short_to(name: &str, most: usize) -> String {
    let letters: Vec<char> = name.chars().collect();
    if letters.len() <= most { name.into() } else { [&letters[..most - 10], &['…'], &letters[letters.len() - 9..]].concat().into_iter().collect() }
}

/// Without those in another of them: what's done to a folder is done to what's in it.
pub fn outermost(paths: &[String]) -> Vec<&str> {
    let in_another = |path: &str| paths.iter().any(|other| path.strip_prefix(other.as_str()).is_some_and(|rest| rest.starts_with('/')));
    let mut seen = HashSet::new();
    paths.iter().map(String::as_str).filter(|path| !in_another(path) && seen.insert(*path)).collect()
}

pub fn random(bytes: usize) -> Result<String> {
    let mut all = vec![0; bytes];
    getrandom::fill(&mut all).map_err(Problem::system)?;
    Ok(all.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn is_part(name: &str) -> bool {
    let id = name.strip_prefix(PART.0).and_then(|rest| rest.strip_suffix(PART.1));
    id.is_some_and(|id| id.len() == 24 && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

pub fn is_hidden(name: &str) -> bool {
    name == TRASH || name == MARK || is_part(name)
}

/// Names of files that aren't whole yet, and of what programs put beside a file that's open.
const UNFINISHED: ([&str; 9], [&str; 3]) = ([".part", ".partial", ".crdownload", ".download", ".tmp", ".temp", ".swp", ".swx", "~"], ["~$", ".~lock.", ".#"]);

pub fn is_unfinished(name: &str) -> bool {
    let lower = name.to_lowercase();
    is_hidden(name) || UNFINISHED.0.iter().any(|end| lower.ends_with(end)) || UNFINISHED.1.iter().any(|start| lower.starts_with(start))
}

pub fn check_name(name: &str) -> Result<()> {
    Err(problem(match name {
        _ if name.trim().is_empty() => "emptyName",
        "." | ".." | TRASH | MARK => return Err(problem("ownName").of(name)),
        _ if name.contains(['/', '\\']) || cfg!(windows) && name.contains(':') => "slashes",
        _ if name.chars().any(|own| own.is_ascii_control()) => "invisible",
        _ if name.len() > NAME => "longName",
        _ => return Ok(()),
    }))
}

fn parts(path: &str) -> Result<Vec<&str>> {
    if path.is_empty() {
        return Ok(Vec::new());
    }
    let parts: Vec<_> = path.split('/').collect();
    for part in &parts {
        check_name(part).map_err(|_| problem("notPath").of(path))?;
    }
    Ok(parts)
}

/// "photo.jpg", then "photo 2.jpg". What a name starts with a dot for isn't an ending.
pub fn numbered(name: &str, number: u32) -> String {
    match name.rfind('.') {
        _ if number < 2 => name.into(),
        Some(dot) if dot > 0 => format!("{} {number}{}", &name[..dot], &name[dot..]),
        _ => format!("{name} {number}"),
    }
}

/// A link that leads nowhere is there too.
pub(crate) fn is_taken(path: &Path) -> bool {
    path.symlink_metadata().is_ok()
}

pub(crate) fn free_name(folder: &Path, wanted: &str) -> Result<String> {
    let name = (1..).map(|number| numbered(wanted, number)).find(|name| !is_taken(&folder.join(name))).unwrap_or_default();
    if name.len() > NAME { Err(problem("longName")) } else { Ok(name) }
}

fn remove(path: &Path) -> io::Result<()> {
    if path.symlink_metadata()?.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }
}

/// Something in a folder, for a copy of it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Piece {
    /// From the folder that was asked for.
    pub path: String,
    pub kind: PieceKind,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub modified: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PieceKind {
    File,
    Folder,
    /// Where it leads.
    Link(String),
}

/// What to do when a name is taken where something goes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Taken {
    /// The new one gets a number.
    #[default]
    Both,
    /// The old one goes to the trash, if there is one.
    Replace,
}

/// Something in the trash.
#[derive(Debug)]
struct Trashed {
    /// Its folder there.
    folder: PathBuf,
    item: PathBuf,
    name: String,
    note: Note,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Note {
    /// Where it was.
    path: String,
    /// Milliseconds since 1970.
    deleted: u64,
}

/// Something in a folder that stays as it is, with all that's in it.
#[derive(Clone)]
pub struct Kept {
    /// Empty for the whole folder.
    pub path: &'static str,
    /// Nobody sees what it holds, either.
    pub hides: bool,
    pub why: Problem,
}

/// Says of a name whether it is left out.
type Apart = Box<dyn Fn(&str) -> bool + Send + Sync>;

pub struct Folder {
    root: PathBuf,
    real: PathBuf,
    /// Paperboard's own data, when that's in here. It's shown, and otherwise left alone.
    paperboard: Option<PathBuf>,
    has_trash: bool,
    /// What's at the top that isn't of this folder, by name.
    apart: Option<Apart>,
    kept: Vec<Kept>,
}

impl Folder {
    /// `home` is Paperboard's folder.
    pub fn open(root: &Path, home: &Path) -> Result<Self> {
        let real = root.canonicalize()?;
        if !real.is_dir() {
            return Err(problem("notFolder").of(root.display()));
        }
        // One in Paperboard's folder, which is Drive's own, isn't kept out of itself
        let paperboard = home.canonicalize().ok().filter(|home| home.starts_with(&real) && *home != real);
        Ok(Self { root: root.into(), real, paperboard, has_trash: true, apart: None, kept: Vec::new() })
    }

    /// What's deleted or replaced here is gone.
    pub fn without_trash(self) -> Self {
        Self { has_trash: false, ..self }
    }

    /// These at its top are something else's. They aren't there for anyone who looks here.
    pub fn without(self, apart: impl Fn(&str) -> bool + Send + Sync + 'static) -> Self {
        Self { apart: Some(Box::new(apart)), ..self }
    }

    pub fn keeping(self, kept: Vec<Kept>) -> Self {
        Self { kept, ..self }
    }

    /// What's really at this path is hidden, for this reason.
    fn hides(&self, real: &Path) -> Option<&Problem> {
        self.kept.iter().find(|own| own.hides && real.starts_with(self.real.join(own.path))).map(|own| &own.why)
    }

    /// Fails where nothing may come or go.
    fn may_enter(&self, folder: &Path) -> Result<()> {
        let real = folder.canonicalize()?;
        self.kept.iter().find(|own| real.starts_with(self.real.join(own.path))).map_or(Ok(()), |own| Err(own.why.clone()))
    }

    /// Fails for one that stays, or has something in it that does. A link counts as itself.
    fn may_change(&self, full: &Path) -> Result<()> {
        let real = full.parent().zip(full.file_name()).map(|(folder, name)| Ok::<_, io::Error>(folder.canonicalize()?.join(name))).transpose()?;
        let stays = |real: &PathBuf, own: &Path| real.starts_with(own) || own.starts_with(real);
        let kept = real.and_then(|real| self.kept.iter().find(|own| stays(&real, &self.real.join(own.path))));
        kept.map_or(Ok(()), |own| Err(own.why.clone()))
    }

    fn is_apart(&self, folder: &str, name: &str) -> bool {
        folder.is_empty() && self.apart.as_ref().is_some_and(|apart| apart(name))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Where this is on the disk. It's there, and it's one that may be used.
    pub fn at(&self, path: &str) -> Result<PathBuf> {
        let parts = parts(path)?;
        if parts.first().is_some_and(|name| self.is_apart("", name)) {
            return Err(Problem::gone().of(path));
        }
        let full = parts.into_iter().fold(self.root.clone(), |full, part| full.join(part));
        let real = full.canonicalize().map_err(|error| Problem::from(error).of(path))?;
        if !real.starts_with(&self.real) {
            return Err(problem("outside").of(path));
        }
        if self.paperboard.as_ref().is_some_and(|own| real.starts_with(own)) {
            return Err(problem("paperboard"));
        }
        self.hides(&real).map_or(Ok(full), |why| Err(why.clone()))
    }

    fn folder(&self, path: &str) -> Result<PathBuf> {
        let full = self.at(path)?;
        if full.is_dir() { Ok(full) } else { Err(problem("notFolder").of(path)) }
    }

    /// Something in it that can be changed, so not all of it.
    fn item(&self, path: &str) -> Result<PathBuf> {
        if path.is_empty() { Err(problem("whole")) } else { self.at(path) }
    }

    pub(crate) fn is_paperboard(&self, path: &Path) -> bool {
        self.paperboard.as_ref().is_some_and(|own| path.canonicalize().is_ok_and(|real| real == *own))
    }

    /// What's in this folder. What can't be opened from here, such as a link that leads out, isn't shown.
    pub fn list(&self, path: &str) -> Result<Vec<FileRow>> {
        let folder = self.folder(path)?;
        let mut rows = Vec::new();
        for entry in fs::read_dir(&folder).map_err(|error| Problem::from(error).of(path))? {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
            if is_part(&name) {
                sweep(&folder, &name, LEFT);
            }
            if is_hidden(&name) || check_name(&name).is_err() || self.is_apart(path, &name) {
                continue;
            }
            // It may be gone since, or not for this to see
            rows.extend(self.row_of(&entry.path(), join(path, &name)));
        }
        Ok(rows)
    }

    /// One of them. A link that leads out isn't.
    fn row_of(&self, full: &Path, path: String) -> Option<FileRow> {
        if full.is_symlink() && !full.canonicalize().is_ok_and(|real| real.starts_with(&self.real)) {
            return None;
        }
        let about = full.metadata().ok()?;
        let disabled = about.is_dir() && self.is_paperboard(full);
        let count = || fs::read_dir(full).ok().map(|all| all.flatten().filter(|one| !one.file_name().to_str().is_some_and(is_hidden)).count() as u32);
        Some(FileRow {
            path,
            kind: if about.is_dir() { FileKind::Folder } else { FileKind::File },
            size: about.is_file().then_some(about.len()),
            count: if about.is_dir() && !disabled { count() } else { None },
            modified: Some(modified(&about)),
            disabled,
            ..Default::default()
        })
    }

    /// One that's here, by its path.
    pub fn row(&self, path: &str) -> Result<FileRow> {
        self.row_of(&self.item(path)?, path.into()).ok_or_else(|| Problem::gone().of(path))
    }

    /// The paths of what's in a folder, and where those are that a search looks into. It skips what it can't
    /// read, and doesn't follow links.
    pub fn names(&self, path: &str) -> Vec<(String, Option<PathBuf>)> {
        let Some(all) = self.folder(path).ok().and_then(|folder| fs::read_dir(folder).ok()) else { return Vec::new() };
        let mut names: Vec<_> = all
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_str().filter(|name| !is_hidden(name) && check_name(name).is_ok())?.to_string();
                let inside = entry.file_type().is_ok_and(|kind| kind.is_dir()).then(|| entry.path().canonicalize().ok()).flatten();
                Some((join(path, &name), inside.filter(|full| self.paperboard.as_ref() != Some(full))))
            })
            .collect();
        names.sort();
        names
    }

    /// What goes by these is in the trash.
    pub fn in_trash(&self) -> Result<Vec<String>> {
        Ok(self.list_trash("")?.into_iter().map(|row| row.path).collect())
    }

    /// This, and all that's in it, each folder before what's in it. Paperboard's data isn't copied.
    pub fn pieces(&self, path: &str, see: &mut impl FnMut(Piece) -> Result<()>) -> Result<()> {
        let full = self.item(path)?;
        // What a link leads to is copied when it was chosen itself, but not from a folder
        self.walk(&full, split(path).1, &full.metadata()?, see)
    }

    fn walk(&self, full: &Path, path: &str, about: &Metadata, see: &mut impl FnMut(Piece) -> Result<()>) -> Result<()> {
        let kind = match about.file_type() {
            kind if kind.is_symlink() => PieceKind::Link(fs::read_link(full)?.to_string_lossy().into_owned()),
            kind if kind.is_dir() => PieceKind::Folder,
            kind if kind.is_file() => PieceKind::File,
            // A socket or a device can't be copied
            _ => return Ok(()),
        };
        if kind == PieceKind::Folder && self.is_paperboard(full) || full.canonicalize().is_ok_and(|real| self.hides(&real).is_some()) {
            return Ok(());
        }
        let size = if kind == PieceKind::File { about.len() } else { 0 };
        let is_folder = kind == PieceKind::Folder;
        see(Piece { path: path.into(), kind, size, modified: modified(about) })?;
        if is_folder {
            for entry in fs::read_dir(full).map_err(|error| Problem::from(error).of(path))? {
                let entry = entry?;
                // Without it, a move would lose it
                let name = entry.file_name().into_string().map_err(|name| problem("unreadableName").of(name.to_string_lossy()))?;
                if is_hidden(&name) {
                    continue;
                }
                self.walk(&entry.path(), &join(path, &name), &entry.metadata()?, see)?;
            }
        }
        Ok(())
    }

    /// Makes a folder there, by the first free name like this one. Returns its path.
    pub fn make(&self, path: &str, name: &str) -> Result<String> {
        check_name(name)?;
        let folder = self.folder(path)?;
        self.may_enter(&folder)?;
        let _naming = naming();
        let name = free_name(&folder, name)?;
        fs::create_dir(folder.join(&name))?;
        Ok(join(path, &name))
    }

    pub fn rename(&self, path: &str, name: &str) -> Result<String> {
        check_name(name)?;
        let full = self.item(path)?;
        let (folder, was) = split(path);
        if name != was {
            self.may_change(&full)?;
            self.leaves_paperboard(&full)?;
            let to = full.with_file_name(name);
            let _naming = naming();
            // Where capitals don't count, only those of its own name can change
            if is_taken(&to) && to.canonicalize()? != full.canonicalize()? {
                return Err(problem("taken").of(name));
            }
            fs::rename(full, to)?;
        }
        Ok(join(folder, name))
    }

    /// Puts these in the trash, or none of them. Returns what each goes by there.
    pub fn trash(&self, paths: &[String]) -> Result<Vec<String>> {
        let mut items = Vec::new();
        for path in outermost(paths) {
            let full = self.item(path)?;
            self.may_change(&full)?;
            self.leaves_paperboard(&full)?;
            self.holds_nothing_hidden(&full)?;
            items.push((path, full));
        }
        let mut done: Vec<(String, &Path)> = Vec::new();
        for (path, full) in &items {
            match self.put_in_trash(path, full) {
                Ok(id) => done.push((id, full)),
                Err(why) => {
                    for (id, full) in done {
                        let own = self.trashed(&id)?;
                        fs::rename(&own.item, full)?;
                        fs::remove_dir_all(&own.folder)?;
                    }
                    return Err(why);
                }
            }
        }
        Ok(done.into_iter().map(|(id, _)| id).collect())
    }

    fn put_in_trash(&self, path: &str, full: &Path) -> Result<String> {
        let cannot = |error: io::Error| match error.kind() {
            io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => problem("noTrash"),
            // Another disk is in there
            io::ErrorKind::CrossesDevices => problem("noTrashFor").of(split(path).1),
            _ => error.into(),
        };
        let trash = self.root.join(TRASH);
        // A link by that name could lead anywhere
        if trash.symlink_metadata().is_ok_and(|about| !about.is_dir()) {
            return Err(problem("noTrash"));
        }
        let id = random(8)?;
        let (folder, item) = (trash.join(&id), trash.join(&id).join(ITEM));
        fs::create_dir_all(&item).map_err(cannot)?;
        let note = Note { path: path.into(), deleted: milliseconds(SystemTime::now()) };
        let put = || {
            fs::write(folder.join(NOTE), serde_json::to_vec(&note)?)?;
            fs::rename(full, item.join(full.file_name().unwrap_or_default()))
        };
        put().map_err(|error| {
            // quiet: the reason that's told is why it couldn't go in
            let _ = fs::remove_dir_all(&folder);
            cannot(error)
        })?;
        Ok(id)
    }

    fn trashed(&self, id: &str) -> Result<Trashed> {
        let gone = || problem("notInTrash");
        if id.len() != 16 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(gone());
        }
        let folder = self.root.join(TRASH).join(id);
        let real = |path: &Path| path.symlink_metadata().is_ok_and(|about| about.is_dir());
        if ![&self.root.join(TRASH), &folder, &folder.join(ITEM)].into_iter().all(|path| real(path)) {
            return Err(gone());
        }
        let item = fs::read_dir(folder.join(ITEM))?.next().ok_or_else(gone)??;
        let name = item.file_name().to_string_lossy().into_owned();
        // Without its note it goes back to the top
        let note = fs::read(folder.join(NOTE)).ok().and_then(|note| serde_json::from_slice(&note).ok());
        let note = note.unwrap_or_else(|| Note { path: name.clone(), deleted: item.metadata().map_or(0, |about| modified(&about)) });
        Ok(Trashed { item: item.path(), folder, name, note })
    }

    /// What's in the trash. A row's path is what it goes by there. `title` is what the place is called.
    pub fn list_trash(&self, title: &str) -> Result<Vec<FileRow>> {
        let all = match fs::read_dir(self.root.join(TRASH)) {
            Ok(all) => all,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut rows = Vec::new();
        for entry in all.flatten() {
            let Some(own) = entry.file_name().to_str().and_then(|id| self.trashed(id).ok()) else { continue };
            let Ok(about) = own.item.symlink_metadata() else { continue };
            rows.push(FileRow {
                path: entry.file_name().to_string_lossy().into_owned(),
                name: Some(own.name),
                kind: if about.is_dir() { FileKind::Folder } else { FileKind::File },
                size: about.is_file().then_some(about.len()),
                modified: Some(own.note.deleted),
                place: [title, split(&own.note.path).0].join("/").trim_end_matches('/').into(),
                ..Default::default()
            });
        }
        Ok(rows)
    }

    /// Puts these back where they were, by a free name. Their folders are made again. Returns where they are.
    /// `back` hears of each.
    pub fn put_back(&self, ids: &[String], back: impl Fn(&str, &str)) -> Result<Vec<String>> {
        ids.iter()
            .map(|id| {
                let own = self.trashed(id)?;
                let path = parts(&own.note.path).map_or(own.name.as_str(), |_| own.note.path.as_str());
                let folder = split(path).0;
                self.make_all(folder)?;
                let into = self.folder(folder)?;
                let naming = naming();
                let name = free_name(&into, &own.name)?;
                fs::rename(&own.item, into.join(&name))?;
                drop(naming);
                let path = join(folder, &name);
                back(id, &path);
                self.throw_away(&own.folder)?;
                Ok(path)
            })
            .collect()
    }

    /// Deletes these out of the trash for good, or all that's in it.
    pub fn empty_trash(&self, ids: Option<&[String]>) -> Result<()> {
        let all: Vec<_> = match ids {
            Some(ids) => ids.into(),
            None => self.in_trash()?,
        };
        all.iter().try_for_each(|id| self.throw_away(&self.trashed(id)?.folder))
    }

    /// Lets go of what's been in the trash for too long.
    pub fn tidy_trash(&self) -> Result<()> {
        let before = milliseconds(SystemTime::now() - KEPT);
        let old: Vec<_> = self.list_trash("")?.into_iter().filter(|row| row.modified.is_some_and(|deleted| deleted < before)).map(|row| row.path).collect();
        self.empty_trash(Some(&old))
    }

    fn throw_away(&self, folder: &Path) -> Result<()> {
        fs::remove_dir_all(folder)?;
        // quiet: it stays while there's more in it
        let _ = fs::remove_dir(self.root.join(TRASH));
        Ok(())
    }

    /// Puts `now` in a file that has `was` in it. With something else in it by now, it stays as it is.
    pub fn write(&self, path: &str, now: &[u8], was: &[u8]) -> Result<()> {
        let of = |error: io::Error| Problem::from(error).of(split(path).1);
        let anew = self.anew(path)?;
        fs::write(&anew.new, now).map_err(of)?;
        if anew.full.metadata().map_err(of)?.len() != was.len() as u64 || fs::read(&anew.full).map_err(of)? != was {
            return Err(problem("changedSince"));
        }
        anew.land()
    }

    /// Makes room for what this file is to hold from now on.
    fn anew(&self, path: &str) -> Result<Anew> {
        let of = |error: io::Error| Problem::from(error).of(split(path).1);
        // Where a link leads there's the file
        let full = self.item(path)?.canonicalize().map_err(of)?;
        let inside = full.strip_prefix(&self.real).expect("it isn't outside").to_string_lossy().replace(MAIN_SEPARATOR, "/");
        if !full.metadata().map_err(of)?.is_file() {
            return Err(problem("notFile").of(split(path).1));
        }
        let arrival = self.receive(split(&inside).0)?;
        Ok(Anew { new: arrival.hidden.join("new"), full, _arrival: arrival })
    }

    /// The same for one that may not be there yet, nor the folders it's in.
    pub fn save(&self, path: &str) -> Result<Anew> {
        let (folder, name) = split(path);
        check_name(name)?;
        self.make_all(folder)?;
        let full = self.folder(folder)?.join(name);
        if is_taken(&full) {
            return self.anew(path);
        }
        let arrival = self.receive(folder)?;
        Ok(Anew { new: arrival.hidden.join("new"), full, _arrival: arrival })
    }

    /// Deletes these for good, for a place that has no trash.
    pub fn delete(&self, paths: &[String]) -> Result<()> {
        for path in outermost(paths) {
            let full = self.item(path)?;
            self.may_change(&full)?;
            self.leaves_paperboard(&full)?;
            self.holds_nothing_hidden(&full)?;
            remove(&full)?;
        }
        Ok(())
    }

    /// Makes a folder, with those it's in.
    pub fn make_all(&self, path: &str) -> Result<()> {
        let mut full = self.root.clone();
        let mut done = String::new();
        for part in parts(path)? {
            full.push(part);
            done = join(&done, part);
            if !is_taken(&full) {
                self.may_enter(full.parent().unwrap_or(&self.root))?;
                fs::create_dir(&full)?;
            }
            // Never through a link that leads out
            self.folder(&done)?;
        }
        Ok(())
    }

    /// Which of these names are taken there.
    pub fn taken(&self, path: &str, names: &[String]) -> Result<Vec<String>> {
        let folder = self.folder(path)?;
        Ok(names.iter().filter(|name| is_taken(&folder.join(name))).cloned().collect())
    }

    /// Fails for one that has to stay where it is.
    pub fn movable(&self, path: &str) -> Result<()> {
        let full = self.item(path)?;
        self.may_change(&full)?;
        self.leaves_paperboard(&full)
    }

    /// Paperboard would lose its data.
    fn leaves_paperboard(&self, full: &Path) -> Result<()> {
        let holds = self.paperboard.is_some()
            && !full.is_symlink()
            && full.canonicalize().is_ok_and(|real| self.paperboard.as_ref().is_some_and(|own| own.starts_with(real)));
        if holds { Err(problem("holdsPaperboard").of(full.file_name().unwrap_or_default().display())) } else { Ok(()) }
    }

    /// Another place's trash, or something on its way, can be in a folder. Neither is shown, so
    /// neither may go with it.
    fn holds_nothing_hidden(&self, full: &Path) -> Result<()> {
        if !full.symlink_metadata()?.is_dir() {
            return Ok(());
        }
        // Drive can't have put anything in one that it can't read
        let Ok(all) = fs::read_dir(full) else { return Ok(()) };
        for entry in all.flatten().filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir())) {
            let holds = |key| Err(problem(key).of(full.file_name().unwrap_or_default().display()));
            if entry.file_name() == TRASH {
                return holds("holdsTrash");
            }
            if entry.path().canonicalize().is_ok_and(|real| naming().contains(&real)) {
                return holds("holdsArriving");
            }
            self.holds_nothing_hidden(&entry.path())?;
        }
        Ok(())
    }

    /// Makes a hidden folder here for what's on its way.
    pub fn receive(&self, path: &str) -> Result<Arrival> {
        let into = self.folder(path)?;
        self.may_enter(&into)?;
        let hidden = into.join(format!("{}{}{}", PART.0, random(12)?, PART.1));
        fs::create_dir(&hidden)?;
        let real = hidden.canonicalize()?;
        naming().insert(real.clone());
        Ok(Arrival { path: path.into(), into, hidden, real, replaced: 0, landed: HashSet::new() })
    }

    /// Whether so much more fits on its disk.
    pub fn has_room(&self, bytes: u64) -> Result<bool> {
        Ok(fs4::available_space(&self.root)? >= bytes)
    }
}

/// What a file is to hold, which is written to `new` first. The file has what it had until it lands.
pub struct Anew {
    pub new: PathBuf,
    full: PathBuf,
    _arrival: Arrival,
}

impl Anew {
    pub fn land(self) -> Result<()> {
        let of = |error: io::Error| Problem::from(error).of(self.full.file_name().unwrap_or_default().display());
        let file = File::options().write(true).open(&self.new).map_err(of)?;
        if let Ok(about) = self.full.metadata() {
            file.set_permissions(about.permissions()).map_err(of)?;
        }
        file.sync_all().map_err(of)?;
        fs::rename(&self.new, &self.full).map_err(of)
    }
}

/// Where something is on its way. All that didn't arrive goes when this does.
pub struct Arrival {
    path: String,
    into: PathBuf,
    pub hidden: PathBuf,
    real: PathBuf,
    replaced: u32,
    /// By their names without capitals, which some disks don't tell apart.
    landed: HashSet<String>,
}

impl Arrival {
    /// What was made at `from` gets its name. Returns its path in the place.
    pub fn land(&mut self, place: &Folder, from: &Path, wanted: &str, taken: Taken) -> Result<String> {
        check_name(wanted)?;
        let mut to = self.into.join(wanted);
        // What just came is never replaced by what comes with it
        let replaces = taken == Taken::Replace && is_taken(&to) && !self.landed.contains(&wanted.to_lowercase());
        if replaces {
            place.may_change(&to)?;
            place.leaves_paperboard(&to)?;
            place.holds_nothing_hidden(&to)?;
        }
        let naming = naming();
        let aside = if replaces {
            self.replaced += 1;
            let aside = self.hidden.join(REPLACED).join(self.replaced.to_string());
            fs::create_dir_all(&aside)?;
            fs::rename(&to, aside.join(wanted))?;
            Some(aside.join(wanted))
        } else {
            to = self.into.join(free_name(&self.into, wanted)?);
            None
        };
        if let Err(error) = fs::rename(from, &to) {
            if let Some(aside) = &aside {
                fs::rename(aside, &to)?;
            }
            return Err(error.into());
        }
        drop(naming);
        let name = to.file_name().unwrap_or_default().to_string_lossy().into_owned();
        self.landed.insert(name.to_lowercase());
        if let Some(aside) = aside.as_ref().filter(|_| !place.has_trash) {
            remove(aside)?;
            return Ok(join(&self.path, &name));
        }
        // Nothing is lost by replacing it
        if let Some(aside) = aside
            && place.put_in_trash(&join(&self.path, wanted), &aside).is_err()
        {
            fs::rename(&aside, self.into.join(free_name(&self.into, wanted)?))?;
        }
        Ok(join(&self.path, &name))
    }
}

impl Drop for Arrival {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.hidden) {
            eprintln!("{} can't be removed: {error}", self.hidden.display());
        }
        naming().remove(&self.real);
    }
}

/// The last time something was written in there.
fn last_write(path: &Path) -> SystemTime {
    let about = path.symlink_metadata();
    let own = about.as_ref().ok().and_then(|about| about.modified().ok()).unwrap_or(UNIX_EPOCH);
    let inside = about.is_ok_and(|about| about.is_dir()).then(|| fs::read_dir(path).ok()).flatten();
    inside.into_iter().flatten().flatten().map(|entry| last_write(&entry.path())).fold(own, SystemTime::max)
}

/// Removes a hidden folder that nobody uses anymore. What was replaced by nothing goes back.
fn sweep(folder: &Path, name: &str, left: Duration) {
    let hidden = folder.join(name);
    let used = hidden.canonicalize().is_ok_and(|real| naming().contains(&real));
    if used || last_write(&hidden).elapsed().is_ok_and(|since| since < left) {
        return;
    }
    let sweep = || -> Result<()> {
        for aside in fs::read_dir(hidden.join(REPLACED)).into_iter().flatten().flatten() {
            for was in fs::read_dir(aside.path())?.flatten() {
                let _naming = naming();
                fs::rename(was.path(), folder.join(free_name(folder, &was.file_name().to_string_lossy())?))?;
            }
        }
        Ok(remove(&hidden)?)
    };
    if let Err(why) = sweep() {
        eprintln!("{} was left behind and can't be removed: {}", hidden.display(), why.say("en"));
    }
}

/// Removes what was left behind when this computer stopped. Only for a folder that no other uses.
pub fn sweep_all(root: &Path) {
    let mut waiting = vec![root.to_path_buf()];
    while let Some(folder) = waiting.pop() {
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let name = entry.file_name();
            match name.to_str() {
                Some(name) if is_part(name) => sweep(&folder, name, Duration::ZERO),
                Some(TRASH) => {}
                _ if entry.file_type().is_ok_and(|kind| kind.is_dir()) => waiting.push(entry.path()),
                _ => {}
            }
        }
    }
}

/// How a folder is told to a person.
pub fn shown(path: &Path) -> String {
    let text = path.display().to_string();
    if path.parent().is_some() { text.trim_end_matches(MAIN_SEPARATOR).into() } else { text }
}

/// Makes a link that leads there. On Windows anyone can make one to a folder, but not to a file, and only by a full path.
pub fn link(link: &Path, target: &Path) -> io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::symlink(target, link);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if !target.is_dir() {
            return std::os::windows::fs::symlink_file(target, link);
        }
        // Quoted by hand: its `&` would begin another command, and nothing quotes that without a space beside it
        let mut make = std::process::Command::new("cmd");
        make.args(["/D", "/C", "mklink", "/J"]).raw_arg(format!("\"{}\" \"{}\"", link.display(), target.display()));
        let made = make.output()?;
        if made.status.success() { Ok(()) } else { Err(io::Error::other(String::from_utf8_lossy(&made.stderr).trim().to_string())) }
    }
}

/// Where a path really leads, as a person writes it. Windows puts `\\?\` before what it tells.
pub fn real(path: &Path) -> io::Result<PathBuf> {
    let real = path.canonicalize()?;
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(prefix)) = real.components().next() {
        use std::path::Prefix::{VerbatimDisk, VerbatimUNC};
        let rest = || real.components().skip(1);
        return Ok(match prefix.kind() {
            VerbatimDisk(letter) => PathBuf::from(format!("{}:", letter as char)).components().chain(rest()).collect(),
            VerbatimUNC(server, share) => PathBuf::from(format!(r"\\{}\{}", server.display(), share.display())).components().chain(rest()).collect(),
            _ => real,
        });
    }
    Ok(real)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place() -> (tempfile::TempDir, Folder) {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["drive/a/b", "home"] {
            fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        fs::write(dir.path().join("secret"), "s").unwrap();
        fs::write(dir.path().join("drive/a/one.txt"), "1").unwrap();
        let place = Folder::open(&dir.path().join("drive"), &dir.path().join("home")).unwrap();
        (dir, place)
    }

    fn names(place: &Folder, path: &str) -> Vec<String> {
        let mut names: Vec<_> = place.list(path).unwrap().iter().map(|row| row.path.clone()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_file_is_only_written_over_what_was_read() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("run.sh"), "one").unwrap();
        let place = Folder::open(dir.path(), dir.path()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            fs::set_permissions(dir.path().join("run.sh"), fs::Permissions::from_mode(0o750)).unwrap();
            symlink("run.sh", dir.path().join("link")).unwrap();
            place.write("link", b"one", b"one").unwrap();
            assert!(dir.path().join("link").is_symlink());
        }
        place.write("run.sh", b"two", b"one").unwrap();
        assert_eq!(place.write("run.sh", b"three", b"one").unwrap_err().key, "changedSince");
        assert_eq!(fs::read(dir.path().join("run.sh")).unwrap(), b"two");
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&dir.path().join("run.sh").metadata().unwrap().permissions()) & 0o777, 0o750);
        // Nothing is left of what was on its way
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), if cfg!(unix) { 2 } else { 1 });
    }

    #[test]
    fn nothing_outside_is_reached() {
        let (dir, place) = place();
        fs::write(dir.path().join("secret"), "").unwrap();
        for path in ["..", "../secret", "a/../../secret", "/etc", "a//one.txt", ".", "a/.", "a\\one.txt", "a/\0"] {
            assert!(place.at(path).is_err(), "{path:?}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path(), dir.path().join("drive/out")).unwrap();
            std::os::unix::fs::symlink("a", dir.path().join("drive/in")).unwrap();
            assert_eq!(place.at("out/secret").unwrap_err().key, "outside");
            assert_eq!(place.make("out", "x").unwrap_err().key, "outside");
            assert_eq!(place.make_all("out/x").unwrap_err().key, "outside");
            assert_eq!(names(&place, ""), ["a", "in"]);
            assert_eq!(names(&place, "in"), ["in/b", "in/one.txt"]);
        }
    }

    #[test]
    fn what_is_deleted_goes_back_where_it_was() {
        let (dir, place) = place();
        let ids = place.trash(&["a".into(), "a/one.txt".into()]).unwrap();
        assert_eq!((ids.len(), names(&place, "").len()), (1, 0));
        // Another one took its name meanwhile
        fs::create_dir(dir.path().join("drive/a")).unwrap();
        assert_eq!(place.put_back(&ids, |_, _| {}).unwrap(), ["a 2"]);
        assert_eq!(names(&place, "a 2"), ["a 2/b", "a 2/one.txt"]);
        assert!(!dir.path().join("drive").join(TRASH).exists());
        assert!(place.put_back(&["../../home".into()], |_, _| {}).is_err());
    }

    #[test]
    fn what_arrives_replaces_only_what_was_there_and_keeps_that() {
        let (_dir, place) = place();
        let mut arrival = place.receive("a").unwrap();
        for name in ["1", "2"] {
            fs::write(arrival.hidden.join(name), name).unwrap();
        }
        assert_eq!(names(&place, "a"), ["a/b", "a/one.txt"]);
        // Its folder can't go to the trash with this in it
        assert_eq!(place.trash(&["a".into()]).unwrap_err().key, "holdsArriving");
        assert_eq!(arrival.land(&place, &arrival.hidden.join("1"), "one.txt", Taken::Replace).unwrap(), "a/one.txt");
        assert_eq!(arrival.land(&place, &arrival.hidden.join("2"), "one.txt", Taken::Replace).unwrap(), "a/one 2.txt");
        drop(arrival);
        assert_eq!(fs::read_to_string(place.at("a/one.txt").unwrap()).unwrap(), "1");
        let trash = place.list_trash("Drive").unwrap();
        assert_eq!((trash[0].name(), trash[0].place.as_str()), ("one.txt", "Drive/a"));
        assert_eq!(place.list("a").unwrap().len(), 3);
    }

    #[test]
    fn what_a_stop_left_behind_goes_and_what_it_had_replaced_comes_back() {
        let (dir, place) = place();
        let hidden = dir.path().join("drive/a").join(format!("{}{}{}", PART.0, "0".repeat(24), PART.1));
        fs::create_dir_all(hidden.join(REPLACED).join("1")).unwrap();
        fs::write(hidden.join(REPLACED).join("1/old.txt"), "old").unwrap();
        fs::write(hidden.join("half"), "ha").unwrap();
        // It could be another computer's
        assert_eq!(names(&place, "a"), ["a/b", "a/one.txt"]);
        assert!(hidden.exists());
        sweep_all(place.root());
        assert_eq!(names(&place, "a"), ["a/b", "a/old.txt", "a/one.txt"]);
        assert!(!hidden.exists());
    }

    #[test]
    fn what_stays_is_not_changed_and_a_hidden_file_is_not_read() {
        let (dir, place) = place();
        let kept = |path, hides| Kept { path, hides, why: problem("notFile") };
        fs::write(dir.path().join("drive/a/b/two.txt"), "2").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("a/one.txt", dir.path().join("drive/link")).unwrap();
        let place = place.keeping(vec![kept("a/one.txt", true), kept("a/b", false)]);
        for path in ["a/one.txt", if cfg!(unix) { "link" } else { "a/one.txt" }] {
            assert_eq!(place.at(path).unwrap_err().key, "notFile");
        }
        let mut seen = Vec::new();
        let mut see = |own: Piece| {
            seen.push(own.path);
            Ok(())
        };
        place.pieces("a", &mut see).unwrap();
        seen.sort();
        assert_eq!(seen, ["a", "a/b", "a/b/two.txt"]);
        // Nor what they're in
        for path in ["a/one.txt", "a/b", "a/b/two.txt", "a"] {
            assert!(place.delete(&[path.into()]).is_err() && place.rename(path, "c").is_err() && place.movable(path).is_err(), "{path}");
        }
        assert!(place.make("a/b", "c").is_err() && place.save("a/b/three.txt").is_err() && place.write("a/b/two.txt", b"3", b"2").is_err());
        place.make("a", "c").unwrap();
        place.rename("a/c", "d").unwrap();
        let place = place.keeping(vec![kept("", false)]);
        assert!(place.make("", "c").is_err() && place.delete(&["a/d".into()]).is_err());
        assert!(place.at("a/one.txt").is_ok());
    }

    #[test]
    fn paperboard_keeps_its_data() {
        let (dir, _) = place();
        let place = Folder::open(dir.path(), &dir.path().join("home")).unwrap();
        assert!(place.list("").unwrap().iter().any(|row| row.path == "home" && row.disabled));
        assert_eq!(place.at("home").unwrap_err().key, "paperboard");
        assert_eq!(place.trash(&["home".into()]).unwrap_err().key, "paperboard");
        fs::create_dir(dir.path().join("up")).unwrap();
        fs::rename(dir.path().join("home"), dir.path().join("up/home")).unwrap();
        let place = Folder::open(dir.path(), &dir.path().join("up/home")).unwrap();
        assert_eq!(place.rename("up", "down").unwrap_err().key, "holdsPaperboard");
        assert_eq!(place.trash(&["up".into()]).unwrap_err().key, "holdsPaperboard");
    }
}
