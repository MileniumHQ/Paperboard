//! Puts new software in the place of what a server has, with the files of a modpack when it comes in one, all of it or
//! nothing of it.
//!
//! It's made in a folder beside the server's files, `.install-<time>-<number>/server`. A journal
//! there then says what's about to move, the old files go to `previous`, and the new ones take
//! their place. Until the server's settings name that folder, everything can go back. `settle` sees
//! to either, also after this program ended in the middle. The names and the journal are v0.5's, so
//! what that left behind is settled too.
use std::{
    collections::BTreeSet,
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::is_device;
use crate::world_files;

const FOLDER: &str = ".install-";
const TRASH: &str = ".trash-";
const JOURNAL: &str = "journal.json";
const NEW: &str = "server";
const OLD: &str = "previous";

/// What moves, by its path in the server's folder.
#[derive(Serialize, Deserialize)]
struct Journal {
    version: u32,
    /// Into the server's folder.
    staged: Vec<String>,
    /// Out of it.
    displaced: Vec<String>,
    /// Those of them that go for good. The others may be a person's.
    replaced: Vec<String>,
}

/// What has to go, by its path. Some of it may not be there.
#[derive(Default)]
pub struct Olds {
    /// What the old software brought, and goes with it.
    pub replaced: Vec<String>,
    /// What may be a person's, or that they changed.
    pub gone: Vec<String>,
}

fn is_there(path: &Path) -> io::Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

/// A path that can't lead elsewhere, and that every kind of computer can have.
pub fn is_plain(path: &str) -> bool {
    let is_part = |part: &str| {
        (1..=255).contains(&part.len())
            && !part.contains(|own: char| own.is_control() || "\\:*?\"<>|".contains(own))
            // Windows leaves these out, so it would be another one
            && !part.ends_with(['.', ' '])
            && !is_device(part)
    };
    path.len() <= 512 && path.split('/').all(is_part) && !path.starts_with(FOLDER) && !path.starts_with(TRASH)
}

/// Never over something that's there.
fn move_to(from: &Path, to: &Path) -> Result<()> {
    ensure!(!is_there(to)?, "{} is already there", to.display());
    fs::create_dir_all(to.parent().context("no folder")?)?;
    fs::rename(from, to).with_context(|| from.display().to_string())
}

/// The folder that software is made in. It goes when this does, unless it's `kept`.
pub struct Making(Option<PathBuf>);

impl Making {
    pub fn begin(folder: &Path) -> Result<Self> {
        let own = folder.join(format!("{FOLDER}{}-1", SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis()));
        fs::create_dir_all(own.join(NEW))?;
        Ok(Self(Some(own)))
    }

    /// For what's only needed to make it.
    pub fn beside(&self) -> &Path {
        self.0.as_deref().expect("it's still being made")
    }

    pub fn files(&self) -> PathBuf {
        self.beside().join(NEW)
    }

    /// The names of what's in it. None of them may be `not_ours`.
    pub fn names(&self, not_ours: &[&str]) -> Result<Vec<String>> {
        let mut names = Vec::new();
        for entry in fs::read_dir(self.files())? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            ensure!(is_plain(&name) && !name.starts_with('.') && !not_ours.contains(&&*name.to_lowercase()), "software can't bring {name:?}");
            names.push(name);
        }
        ensure!(!names.is_empty(), "nothing was made");
        names.sort();
        Ok(names)
    }

    /// Writes down what's to move. These are in the place of all that has their names, and what else was made goes
    /// among what's there. Returns its own name, for `swap`.
    pub fn keep(mut self, whole: &[String], olds: Olds) -> Result<String> {
        let own = self.beside().to_path_buf();
        let folder = own.parent().context("no folder")?;
        let mut staged = Vec::new();
        sort(&own.join(NEW), folder, "", whole, &mut staged)?;
        let mut out = BTreeSet::new();
        for path in olds.replaced.iter().chain(&olds.gone).chain(&staged) {
            ensure!(is_plain(path), "nothing can be called {path:?}");
            if is_there(&folder.join(path))? {
                out.insert(path.clone());
            }
        }
        // What's in a folder goes with it
        let all = out.clone();
        out.retain(|path| !path.match_indices('/').any(|(end, _)| all.contains(&path[..end])));
        let olds: BTreeSet<&String> = olds.replaced.iter().collect();
        let mut replaced = Vec::new();
        for path in &out {
            if olds.contains(path) || is_same(&folder.join(path), &own.join(NEW).join(path))? {
                replaced.push(path.clone());
            }
        }
        fs::create_dir_all(own.join(OLD))?;
        paper::store::save(&own.join(JOURNAL), &Journal { version: 1, staged, displaced: out.into_iter().collect(), replaced })?;
        self.0 = None;
        Ok(own.file_name().unwrap_or_default().to_string_lossy().into_owned())
    }
}

/// The paths of what's new. A folder that isn't there yet moves as one.
fn sort(new: &Path, folder: &Path, path: &str, whole: &[String], all: &mut Vec<String>) -> Result<()> {
    let is_folder = |path: &Path| path.symlink_metadata().is_ok_and(|own| own.is_dir());
    for entry in fs::read_dir(new.join(path))? {
        let name = entry?.file_name();
        let name = name.to_str().with_context(|| format!("{} has a name that can't be read", name.display()))?;
        let own = if path.is_empty() { name.to_string() } else { format!("{path}/{name}") };
        if !whole.contains(&own) && is_folder(&new.join(&own)) && is_folder(&folder.join(&own)) {
            sort(new, folder, &own, whole, all)?;
        } else {
            all.push(own);
        }
    }
    all.sort();
    Ok(())
}

/// Whether both are the same file, so nobody has to keep one of them.
fn is_same(a: &Path, b: &Path) -> Result<bool> {
    let [Ok(of_a), Ok(of_b)] = [a, b].map(|own| own.symlink_metadata()) else { return Ok(false) };
    Ok(of_a.is_file() && of_b.is_file() && of_a.len() == of_b.len() && fs::read(a)? == fs::read(b)?)
}

impl Drop for Making {
    fn drop(&mut self) {
        let Some(own) = &self.0 else { return };
        match fs::remove_dir_all(own) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => eprintln!("{} is left over: {error}", own.display()),
            _ => {}
        }
        if let Some(folder) = own.parent() {
            // quiet: one that has any files stays
            let _ = fs::remove_dir(folder);
        }
    }
}

/// Reads what's to move. `None` until that's written down.
fn journal(own: &Path) -> Result<Option<Journal>> {
    let journal: Option<Journal> = paper::store::load(&own.join(JOURNAL))?;
    let sound = |own: &Journal| own.version == 1 && [&own.staged, &own.displaced, &own.replaced].into_iter().flatten().all(|path| is_plain(path));
    ensure!(journal.as_ref().is_none_or(sound), "{} is damaged", own.join(JOURNAL).display());
    Ok(journal)
}

/// The folder that what a server has was made in, as its settings say. Empty for one from before that was written down.
pub fn staging(settings: &Map<String, Value>) -> &str {
    settings.get("install").and_then(|own| own["staging"].as_str()).unwrap_or_default()
}

/// Puts what was made in `own` in its place.
pub fn swap(folder: &Path, own: &str) -> Result<()> {
    ensure!(own.starts_with(FOLDER) && is_plain(&own[1..]) && !own.contains('/'), "{own:?} isn't where software is made");
    let own = folder.join(own);
    let journal = journal(&own)?.context("nothing was made")?;
    let moved = || -> Result<()> {
        // All of the old go first, which `undo` counts on
        journal.displaced.iter().try_for_each(|path| move_to(&folder.join(path), &own.join(OLD).join(path)))?;
        journal.staged.iter().try_for_each(|path| move_to(&own.join(NEW).join(path), &folder.join(path)))
    };
    moved().or_else(|error| {
        undo(folder, &own, &journal).with_context(|| format!("{error:#}"))?;
        Err(error)
    })
}

/// Every step can be done again, wherever the last time ended.
fn undo(folder: &Path, own: &Path, journal: &Journal) -> Result<()> {
    for name in journal.staged.iter().rev() {
        let (made, here) = (own.join(NEW).join(name), folder.join(name));
        // One that hasn't moved is still there, so what's here is the old one
        if !is_there(&made)? && is_there(&here)? {
            move_to(&here, &made)?;
        }
    }
    for name in journal.displaced.iter().rev() {
        let old = own.join(OLD).join(name);
        if is_there(&old)? {
            move_to(&old, &folder.join(name))?;
        }
    }
    clear(own)
}

/// Takes the folder away once nothing in it is needed.
fn clear(own: &Path) -> Result<()> {
    // The journal goes first. With only some of the new files gone, it would tell `undo` that the
    // old ones, which are back, are new
    let gone = fs::remove_file(own.join(JOURNAL)).and_then(|()| fs::remove_dir_all(own));
    gone.with_context(|| own.display().to_string())
}

fn finish(folder: &Path, own: &Path, journal: &Journal) -> Result<()> {
    let trash = world_files::new_trash(folder);
    for name in &journal.displaced {
        let old = own.join(OLD).join(name);
        if !journal.replaced.contains(name) && is_there(&old)? {
            move_to(&old, &trash.join(name))?;
        }
    }
    clear(own)
}

/// Finishes the swap that made the software in `recorded`, and undoes any other. Nothing may be
/// being made. Returns why something of the old software is still there, which does no harm.
pub fn settle(folder: &Path, recorded: &str) -> Result<Option<String>> {
    let mut all = Vec::new();
    let entries = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        entries => entries?,
    };
    // Before anything moves, all of them have to be readable
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(FOLDER) {
            let journal = journal(&entry.path())?;
            all.push((entry.path(), name, journal));
        }
    }
    let mut left = None;
    for (own, name, journal) in all {
        match journal {
            // Nothing of it moved yet
            None => left = fs::remove_dir_all(&own).err().map(|error| format!("{}: {error}", own.display())).or(left),
            Some(journal) if name == recorded => left = finish(folder, &own, &journal).err().map(|error| format!("{error:#}")).or(left),
            Some(journal) => undo(folder, &own, &journal)?,
        }
    }
    Ok(left)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: PathBuf, words: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, words).unwrap();
    }

    /// The files of a server and what's in them.
    fn all(folder: &Path) -> Vec<(String, String)> {
        let mut found = Vec::new();
        for entry in fs::read_dir(folder).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().into_string().unwrap();
            if entry.path().is_dir() {
                // Its name has the time in it
                let name = if name.starts_with(".trash-") { "trash".into() } else { name };
                found.extend(all(&entry.path()).into_iter().map(|(own, words)| (format!("{name}/{own}"), words)));
            } else {
                found.push((name, fs::read_to_string(entry.path()).unwrap()));
            }
        }
        found.sort();
        found
    }

    fn is(files: &[(&str, &str)]) -> Vec<(String, String)> {
        files.iter().map(|(name, words)| (name.to_string(), words.to_string())).collect()
    }

    /// A server with old software, and new software that was made for it.
    fn server() -> (tempfile::TempDir, String) {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        for (name, words) in BEFORE {
            write(root.join(name), words);
        }
        let making = Making::begin(root).unwrap();
        for name in ["libraries/b", "run.sh", "server.jar"] {
            write(making.files().join(name), "new");
        }
        let names = making.names(&["world"]).unwrap();
        // And what a modpack brings
        for (name, words) in [("config/a", "new"), ("config/same", "same"), ("config/deep/b", "new"), ("mods/new.jar", "new")] {
            write(making.files().join(name), words);
        }
        let olds = |all: &[&str]| all.iter().map(|path| path.to_string()).collect();
        let own = making.keep(&names, Olds { replaced: olds(&["old.jar", "libraries", "mods/old.jar"]), gone: olds(&["config/old", "config/none"]) }).unwrap();
        (folder, own)
    }

    const BEFORE: [(&str, &str); 9] = [
        ("config/a", "changed"),
        ("config/mine", "mine"),
        ("config/old", "old"),
        ("config/same", "same"),
        ("libraries/a", "old"),
        ("mods/old.jar", "old"),
        ("old.jar", "old"),
        ("run.sh", "a person's"),
        ("world/level.dat", "mine"),
    ];
    const AFTER: [(&str, &str); 12] = [
        ("config/a", "new"),
        ("config/deep/b", "new"),
        ("config/mine", "mine"),
        ("config/same", "same"),
        ("libraries/b", "new"),
        ("mods/new.jar", "new"),
        ("run.sh", "new"),
        ("server.jar", "new"),
        ("trash/config/a", "changed"),
        ("trash/config/old", "old"),
        ("trash/run.sh", "a person's"),
        ("world/level.dat", "mine"),
    ];

    #[test]
    fn software_is_swapped_once_the_settings_know_and_goes_back_when_they_do_not() {
        let (folder, own) = server();
        swap(folder.path(), &own).unwrap();
        assert_eq!(settle(folder.path(), &own).unwrap(), None);
        assert_eq!(all(folder.path()), is(&AFTER));

        let (folder, own) = server();
        swap(folder.path(), &own).unwrap();
        settle(folder.path(), "").unwrap();
        assert_eq!(all(folder.path()), is(&BEFORE));

        // One that was only made
        let (folder, _) = server();
        settle(folder.path(), "").unwrap();
        assert_eq!(all(folder.path()), is(&BEFORE));
    }

    /// Ends after each move there is, as a computer that loses its power would.
    #[test]
    fn a_swap_that_ended_anywhere_goes_back() {
        for moves in 0.. {
            let (folder, own) = server();
            let root = folder.path();
            let made = root.join(&own);
            let own = journal(&made).unwrap().unwrap();
            let olds = own.displaced.iter().map(|path| (root.join(path), made.join(OLD).join(path)));
            let news = own.staged.iter().map(|path| (made.join(NEW).join(path), root.join(path)));
            let all_moves: Vec<_> = olds.chain(news).collect();
            all_moves.iter().take(moves).for_each(|(from, to)| move_to(from, to).unwrap());
            settle(root, "").unwrap();
            assert_eq!(all(root), is(&BEFORE), "after {moves}");
            if moves == all_moves.len() {
                assert_eq!(moves, 14);
                return;
            }
        }
    }

    #[test]
    fn a_damaged_journal_moves_nothing_and_names_cannot_lead_elsewhere() {
        let (folder, own) = server();
        write(folder.path().join(&own).join(JOURNAL), r#"{"version": 1, "staged": ["mods/../../x"], "displaced": [], "replaced": []}"#);
        assert!(settle(folder.path(), "").is_err() && swap(folder.path(), &own).is_err());
        assert!(swap(folder.path(), "../x").is_err());
        let making = Making::begin(folder.path()).unwrap();
        write(making.files().join("World/level.dat"), "not its own");
        assert!(making.names(&["world"]).is_err());
        assert!(["mods/a (1).jar", "config/Björk's/[a]", ".modpack"].into_iter().all(is_plain));
        assert!(!["", "/a", "a//b", "../a", "a/..", "a\\b", "c:/a", "a.", "a/con.txt", ".trash-1/a", "a\nb"].into_iter().any(is_plain));
    }
}
