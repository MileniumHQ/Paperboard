//! Moving Paperboard's folder, which someone chose in Settings. What they chose waits in v0.5's `location.json`, and
//! `papercrane move` makes it once nothing runs from the old folder anymore.
//!
//! The files are never in two halves. On one disk the folder is renamed. Otherwise all of it is copied into a folder of its
//! own in the new one, and goes in its place there once it's whole. `location.json` names the old folder until then, which
//! stays as it was, and only after that is it emptied. A copy that was cut off is made anew by the next one.
use std::{
    collections::HashMap,
    env,
    fs::{self, File, TryLockError},
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf, absolute},
    process::ExitCode,
    sync::LazyLock,
    time::{Duration, Instant},
};

use anyhow::Result;
use paper::{
    Moving,
    lang::Strings,
    place::{self, Location},
    problem::Problem,
    store, strings,
};
use tokio::{sync::mpsc, task::spawn_blocking, time::sleep};

use crate::{keep, older};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// Where a copy is until it's whole.
const PART: &str = ".paperboard-moving";
/// How often it's looked whether the old folder is free, and how often it's said how far a copy is.
const AGAIN: Duration = Duration::from_millis(300);
const SAYS: Duration = Duration::from_millis(100);
/// What a window writes to have it stay where it is.
const CANCEL: u8 = b'c';

fn wrong(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// Why a file wasn't read or written.
fn why(error: &io::Error, path: &Path) -> Problem {
    match error.kind() {
        ErrorKind::StorageFull => wrong("folder.full"),
        ErrorKind::PermissionDenied => wrong("folder.notWritable"),
        ErrorKind::ReadOnlyFilesystem => wrong("folder.readOnly"),
        ErrorKind::NotFound => wrong("folder.missing").with("path", path.display()),
        _ => wrong("folder.reason").with("reason", error),
    }
}

/// Where it leads as far as it's there, and the rest as it's written.
fn real(path: &Path) -> PathBuf {
    let there = path.ancestors().find_map(|up| Some((up, folders::real(up).ok()?)));
    there.map_or_else(|| path.into(), |(up, real)| path.strip_prefix(up).map_or_else(|_| path.into(), |rest| real.join(rest)))
}

/// Whether one is the other or in it, also where a disk ignores case.
fn contains(outer: &Path, inner: &Path) -> bool {
    let (outer, inner) = (real(outer), real(inner));
    inner.ancestors().any(|up| up == outer || same_file::is_same_file(up, &outer).unwrap_or(false))
}

fn overlap(from: &Path, to: &Path) -> Option<Problem> {
    match (contains(from, to), contains(to, from)) {
        (true, true) => Some(wrong("folder.same")),
        (true, false) => Some(wrong("folder.inside")),
        (false, true) => Some(wrong("folder.around")),
        (false, false) => None,
    }
}

/// What's in it, which is nothing when it isn't there.
fn inside(folder: &Path) -> io::Result<Vec<PathBuf>> {
    match fs::read_dir(folder) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        all => all?.map(|entry| Ok(entry?.path())).collect(),
    }
}

fn is_ours(folder: &Path) -> bool {
    ["local", "panels"].iter().any(|own| folder.join(own).is_dir())
}

pub fn not_here() -> Problem {
    wrong("folder.notHere")
}

/// Why Paperboard can't be in `to` from now on, with its files moved `along` or with what's there. `None` when it can.
/// `names` has what each panel is called.
pub async fn refusal(now: PathBuf, to: PathBuf, along: bool, names: HashMap<String, String>) -> Option<Problem> {
    let kept = now.join("keep");
    let why = spawn_blocking(move || refused(&now, &to, along)).await.expect("it doesn't end early");
    if why.is_some() {
        return why;
    }
    // A program that goes on without a window has its files open there
    match keep::running(&kept).await {
        Ok(all) if all.is_empty() => None,
        Ok(all) => {
            let owners: Vec<_> = all.iter().map(|id| names.get(id).unwrap_or(id).as_str()).collect();
            Some(wrong("folder.stopFirst").with("owners", owners.join(", ")))
        }
        Err(error) => Some(wrong("folder.reason").with("reason", format!("{error:#}"))),
    }
}

fn refused(now: &Path, to: &Path, along: bool) -> Option<Problem> {
    if !to.is_absolute() {
        return Some(wrong("folder.notFull"));
    }
    if let Some(overlaps) = overlap(now, to) {
        return Some(overlaps);
    }
    if to.metadata().is_ok_and(|about| !about.is_dir()) {
        return Some(wrong("folder.file"));
    }
    match inside(to) {
        Err(_) => return Some(wrong("folder.unreadable")),
        Ok(all) if along && !all.is_empty() => return Some(wrong("folder.notEmpty")),
        Ok(all) if !all.is_empty() && !is_ours(to) => return Some(wrong("folder.others")),
        Ok(_) => {}
    }
    // The nearest one that's there is where the new one is made
    let Some(up) = to.ancestors().find(|up| up.exists()) else {
        return Some(wrong("folder.missing").with("path", to.ancestors().last().unwrap_or(to).display()));
    };
    tempfile::tempfile_in(up).err().map(|_| wrong("folder.cannotWrite").with("path", up.display()))
}

/// Has the next `papercrane move` do it.
pub fn choose(now: &Path, to: &Path, along: bool) -> io::Result<()> {
    let to = Some(absolute(to)?);
    let (move_to, switch_to) = if along { (to, None) } else { (None, to) };
    settle(&Location { dir: now.into(), move_to, switch_to })
}

fn settle(location: &Location) -> io::Result<()> {
    let file = place::location_file()?;
    let usual = env::home_dir().map(|home| home.join(".paperboard"));
    if location.move_to.is_none() && location.switch_to.is_none() && Some(&location.dir) == usual.as_ref() {
        return match fs::remove_file(file) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    }
    fs::create_dir_all(file.parent().expect("it's in a folder"))?;
    store::save(&file, location)
}

fn stay(dir: &Path) -> io::Result<()> {
    settle(&Location { dir: dir.into(), move_to: None, switch_to: None })
}

fn say(moving: &Moving) {
    let mut out = io::stdout().lock();
    // quiet: the window has closed, and it goes on without one
    let _ = serde_json::to_writer(&mut out, moving).map_err(io::Error::from).and_then(|()| out.write_all(b"\n")).and_then(|()| out.flush());
}

/// Makes the move that waits, if one does.
pub async fn run() -> Result<ExitCode> {
    // One at a time, and the others find nothing left to do
    let file = place::location_file()?;
    let folder = file.parent().expect("it's in a folder");
    fs::create_dir_all(folder)?;
    let turn = File::options().create(true).truncate(false).write(true).open(folder.join("moving.lock"))?;
    let (cancel, mut cancelled) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        let mut own = [0];
        while io::stdin().read_exact(&mut own).is_ok() {
            // quiet: too late for that
            let _ = cancel.send(own[0]);
        }
    });
    let mut wait = async |turn: &dyn Fn() -> io::Result<bool>, home: Option<&Path>| -> Result<bool> {
        let mut waits = false;
        loop {
            let is_free = turn()?
                && match home {
                    Some(home) => !older::is_running(home).await,
                    None => true,
                };
            if is_free {
                return Ok(true);
            }
            if !std::mem::replace(&mut waits, true) {
                say(&Moving::Waits);
            }
            tokio::select! {
                Some(CANCEL) = cancelled.recv() => return Ok(false),
                () = sleep(AGAIN) => {}
            }
        }
    };
    if !wait(&|| taken(&turn), None).await? {
        return Ok(ExitCode::SUCCESS);
    }
    let Some(Location { dir: from, move_to, switch_to }) = place::location()? else { return Ok(ExitCode::SUCCESS) };
    let Some(to) = move_to.as_ref().or(switch_to.as_ref()) else { return Ok(ExitCode::SUCCESS) };
    if !wait(&|| is_free(&from), Some(&from)).await? {
        stay(&from)?;
        return Ok(ExitCode::SUCCESS);
    }
    let went = if move_to.is_some() { bring(&from, to) } else { switch(&from, to) };
    match went {
        Ok(None) => Ok(ExitCode::SUCCESS),
        Ok(Some(left)) => {
            say(&Moving::Left { why: (&left).into() });
            Ok(ExitCode::SUCCESS)
        }
        Err(problem) => {
            say(&Moving::Failed { why: (&problem).into() });
            Ok(ExitCode::FAILURE)
        }
    }
}

/// Whether one is made right now.
pub fn is_going() -> io::Result<bool> {
    match File::options().write(true).open(place::location_file()?.with_file_name("moving.lock")) {
        Ok(turn) => Ok(!taken(&turn)?),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn taken(lock: &File) -> io::Result<bool> {
    match lock.try_lock() {
        Ok(()) => Ok(true),
        Err(TryLockError::WouldBlock) => Ok(false),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

/// Whether no daemon has it open.
fn is_free(home: &Path) -> io::Result<bool> {
    match File::options().write(true).open(home.join(crate::LOCK)) {
        Ok(lock) => taken(&lock),
        Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => Ok(true),
        Err(error) => Err(error),
    }
}

/// It's where it was, whatever else went wrong.
fn stayed(from: &Path, because: Problem) -> Problem {
    match stay(from) {
        Ok(()) => wrong("folder.stayed").because("reason", because),
        Err(error) => why(&error, from),
    }
}

/// Paperboard is in another folder from now on, with what's there.
fn switch(from: &Path, to: &Path) -> Result<Option<Problem>, Problem> {
    match inside(to) {
        Err(error) => Err(stayed(from, why(&error, to))),
        Ok(all) if !all.is_empty() && !is_ours(to) => Err(stayed(from, wrong("folder.othersNow").with("path", to.display()))),
        Ok(_) => stay(to).map(|()| None).map_err(|error| why(&error, to)),
    }
}

/// Moves everything. Returns why some of it is left in the old folder too, if that's so.
fn bring(from: &Path, to: &Path) -> Result<Option<Problem>, Problem> {
    let made = |to: &Path| stay(to).map_err(|error| why(&error, to));
    if !from.exists() {
        // Its name was changed, and then the last one was cut off. Or it's on a disk that isn't plugged in
        return if is_ours(to) { made(to).map(|()| None) } else { Err(stayed(from, wrong("folder.missing").with("path", from.display()))) };
    }
    // Either may have changed since it was chosen
    if let Some(overlaps) = overlap(from, to) {
        return Err(stayed(from, overlaps));
    }
    let part = to.join(PART);
    // quiet: it's from when all of this came here, and usually long gone
    let _ = fs::remove_dir(from.join(PART));
    let begun = || -> io::Result<bool> {
        // All that's there came from one that was cut off
        if part.exists() {
            empty(to)?;
        }
        Ok(inside(to)?.is_empty())
    };
    match begun() {
        Ok(true) => {}
        Ok(false) => return Err(stayed(from, wrong("folder.notEmptyNow").with("path", to.display()))),
        Err(error) => return Err(stayed(from, why(&error, to))),
    }
    let was_there = to.exists();
    let renamed = || -> io::Result<()> {
        fs::create_dir_all(to.parent().unwrap_or(to))?;
        // Windows doesn't put one in the place of another
        if cfg!(windows) && was_there {
            fs::remove_dir(to)?;
        }
        fs::rename(from, to)
    };
    if renamed().is_ok() {
        return made(to).map(|()| None);
    }
    // It's another disk, or the folder is a disk's own
    if let Err((error, at)) = copy_all(from, &part, to) {
        let because = why(&error, &at);
        let cleared = empty(to).and_then(|()| if was_there { Ok(()) } else { fs::remove_dir(to) });
        return Err(match cleared {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                let left = wrong("folder.copyLeft").because("reason", because).with("path", to.display()).because("cleanup", why(&error, to));
                stay(from).map_or_else(|error| why(&error, from), |()| left)
            }
            _ => stayed(from, because),
        });
    }
    made(to)?;
    // quiet: it's empty, and while it was there a move that was cut off would have been made again
    let _ = fs::remove_dir(part);
    if let Err(error) = empty(from) {
        return Ok(Some(wrong("folder.left").with("path", from.display()).because("reason", why(&error, from))));
    }
    // quiet: one that's empty can stay, such as a disk's own
    let _ = fs::remove_dir(from);
    Ok(None)
}

fn empty(folder: &Path) -> io::Result<()> {
    inside(folder)?.into_iter().try_for_each(|own| match own.symlink_metadata()?.is_dir() {
        true => fs::remove_dir_all(own),
        // Windows has a link to a folder as a folder
        false => fs::remove_file(&own).or_else(|error| if cfg!(windows) { fs::remove_dir(&own) } else { Err(error) }),
    })
}

/// Fails with where it did.
fn copy_all(from: &Path, part: &Path, to: &Path) -> Result<(), (io::Error, PathBuf)> {
    let at = |path: &Path| {
        let path = path.to_path_buf();
        move |error| (error, path)
    };
    say(&Moving::Moves { done: 0, total: None });
    let mut total = 0;
    each(from, &mut |_, _| {
        total += 1;
        Ok(())
    })?;
    // Nobody else gets to read what was only for this account
    fs::create_dir_all(part).and_then(|()| fs::set_permissions(part, from.metadata()?.permissions())).map_err(at(part))?;
    let (mut done, mut said) = (0, Instant::now());
    let mut made = Vec::new();
    each(from, &mut |own, about| {
        let into = part.join(own.strip_prefix(from).expect("it's in there"));
        let kind = about.file_type();
        if kind.is_dir() {
            fs::create_dir(&into)?;
            made.push((into, about.permissions()));
        } else if kind.is_symlink() {
            folders::link(&into, &fs::read_link(own)?)?;
        } else {
            fs::copy(own, &into)?;
            // Windows copies that itself
            #[cfg(unix)]
            File::open(&into)?.set_modified(about.modified()?)?;
        }
        done += 1;
        if said.elapsed() > SAYS {
            said = Instant::now();
            say(&Moving::Moves { done, total: Some(total) });
        }
        Ok(())
    })?;
    // Nothing can be put in some of them after that, so the innermost are first
    made.into_iter().rev().try_for_each(|(folder, may)| fs::set_permissions(&folder, may).map_err(at(&folder)))?;
    for own in inside(part).map_err(at(part))? {
        let into = to.join(own.file_name().expect("it's in there"));
        fs::rename(&own, &into).map_err(at(&into))?;
    }
    Ok(())
}

/// Everything in there, a folder before what's in it. Sockets and such are of programs that ran, and are left out.
fn each(folder: &Path, see: &mut impl FnMut(&Path, &fs::Metadata) -> io::Result<()>) -> Result<(), (io::Error, PathBuf)> {
    let at = |path: &Path| {
        let path = path.to_path_buf();
        move |error| (error, path)
    };
    for own in inside(folder).map_err(at(folder))? {
        let about = own.symlink_metadata().map_err(at(&own))?;
        if !about.is_dir() && !about.is_file() && !about.is_symlink() {
            continue;
        }
        see(&own, &about).map_err(at(&own))?;
        if about.is_dir() {
            each(&own, see)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(from: &Path, to: &Path) -> [Option<String>; 2] {
        [true, false].map(|along| refused(from, to, along).map(|why| format!("{why:?}").split(':').next().unwrap().into()))
    }

    #[test]
    fn a_folder_that_others_use_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let [now, empty, ours, others] = ["now", "empty", "ours", "others"].map(|name| dir.path().join(name));
        for folder in [&now, &empty, &ours.join("local"), &others.join("photos")] {
            fs::create_dir_all(folder).unwrap();
        }
        fs::write(now.join("note"), "").unwrap();
        let both = |key: &str| [Some(format!("folder.{key}")), Some(format!("folder.{key}"))];
        assert_eq!(keys(&now, &empty), [None, None]);
        assert_eq!(keys(&now, &dir.path().join("new/one")), [None, None]);
        assert_eq!(keys(&now, &ours), [Some("folder.notEmpty".into()), None]);
        assert_eq!(keys(&now, &others), [Some("folder.notEmpty".into()), Some("folder.others".into())]);
        assert_eq!(keys(&now, &now.join("../now")), both("same"));
        assert_eq!(keys(&now, &now.join("local/new")), both("inside"));
        assert_eq!(keys(&now, dir.path()), both("around"));
        assert_eq!(keys(&now, &now.join("note")), both("inside"));
        assert_eq!(keys(&empty, &now.join("note")), both("file"));
        assert_eq!(keys(&now, Path::new("somewhere")), both("notFull"));
        #[cfg(unix)]
        {
            folders::link(&dir.path().join("link"), &now).unwrap();
            assert_eq!(keys(&now, &dir.path().join("link/new")), both("inside"));
        }
        assert!(!dir.path().join("new").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_is_the_same() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let [from, to] = ["from", "to"].map(|name| dir.path().join(name));
        fs::create_dir_all(from.join("files/closed")).unwrap();
        fs::write(from.join("files/closed/world"), "blocks").unwrap();
        fs::write(from.join("key"), "secret").unwrap();
        File::options().write(true).open(from.join("key")).unwrap().set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_000_000_000)).unwrap();
        folders::link(&from.join("lost"), Path::new("nowhere")).unwrap();
        let _socket = std::os::unix::net::UnixListener::bind(from.join("socket")).unwrap();
        for (path, mode) in [("key", 0o400), ("files/closed", 0o500), ("", 0o700)] {
            fs::set_permissions(from.join(path), fs::Permissions::from_mode(mode)).unwrap();
        }
        copy_all(&from, &to.join(PART), &to).unwrap();
        assert_eq!(fs::read(to.join("files/closed/world")).unwrap(), b"blocks");
        assert_eq!(fs::read_link(to.join("lost")).unwrap(), Path::new("nowhere"));
        for path in ["key", "files/closed", "files"] {
            let [was, is] = [&from, &to].map(|folder| folder.join(path).metadata().unwrap());
            assert_eq!(was.mode(), is.mode(), "{path}");
            assert!(was.is_dir() || was.mtime() == is.mtime(), "{path}");
        }
        assert!(!to.join("socket").exists());
        for folder in [from, to] {
            fs::set_permissions(folder.join("files/closed"), fs::Permissions::from_mode(0o700)).unwrap();
        }
    }
}
