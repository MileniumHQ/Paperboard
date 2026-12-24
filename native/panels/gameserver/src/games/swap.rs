//! Puts new software in the place of what a server has, all of it or nothing of it.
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

use crate::list::new_name;

const FOLDER: &str = ".install-";
const JOURNAL: &str = "journal.json";
const NEW: &str = "server";
const OLD: &str = "previous";

/// What moves.
#[derive(Serialize, Deserialize)]
struct Journal {
    version: u32,
    /// Into the server's folder.
    staged: Vec<String>,
    /// Out of it.
    displaced: Vec<String>,
    /// Those of them that the old software brought, which go with it. The others may be a person's.
    replaced: Vec<String>,
}

fn is_there(path: &Path) -> io::Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

/// A name that can't lead elsewhere.
fn is_plain(name: &str) -> bool {
    let fits = |byte: u8| byte.is_ascii_alphanumeric() || b"._ ()+-".contains(&byte);
    name.starts_with(|first: char| first.is_ascii_alphanumeric()) && name.bytes().all(fits) && !name.contains("..")
}

/// Never over something that's there.
fn move_to(from: &Path, to: &Path) -> Result<()> {
    ensure!(!is_there(to)?, "{} is already there", to.display());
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

    /// Returns its name, and those of what's in it. None of them may be `not_ours`.
    pub fn keep(mut self, not_ours: &[&str]) -> Result<(String, Vec<String>)> {
        let mut names = Vec::new();
        for entry in fs::read_dir(self.files())? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            ensure!(is_plain(&name) && !not_ours.contains(&&*name.to_lowercase()), "software can't bring {name:?}");
            names.push(name);
        }
        ensure!(!names.is_empty(), "nothing was made");
        names.sort();
        let own = self.0.take().expect("it's still being made");
        Ok((own.file_name().unwrap_or_default().to_string_lossy().into_owned(), names))
    }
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

/// Puts what was made in `own` in its place. `replaced` is what the old software brought.
pub fn swap(folder: &Path, own: &str, staged: &[String], replaced: &[String]) -> Result<()> {
    ensure!(own.starts_with(FOLDER) && is_plain(&own[1..]), "{own:?} isn't where software is made");
    ensure!(staged.iter().chain(replaced).all(|name| is_plain(name)), "software can't have such names");
    let own = folder.join(own);
    let there = |name: &&String| is_there(&folder.join(name));
    let mut old = BTreeSet::new();
    for name in replaced {
        if there(&name)? {
            old.insert(name.clone());
        }
    }
    let mut out = old.clone();
    for name in staged {
        if there(&name)? {
            out.insert(name.clone());
        }
    }
    let journal = Journal { version: 1, staged: staged.into(), displaced: out.into_iter().collect(), replaced: old.into_iter().collect() };
    fs::create_dir_all(own.join(OLD))?;
    paper::store::save(&own.join(JOURNAL), &journal)?;
    let moved = || -> Result<()> {
        // All of the old go first, which `undo` counts on
        journal.displaced.iter().try_for_each(|name| move_to(&folder.join(name), &own.join(OLD).join(name)))?;
        journal.staged.iter().try_for_each(|name| move_to(&own.join(NEW).join(name), &folder.join(name)))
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
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let trash = folder.join(format!(".trash-{now}-{}", new_name()));
    for name in &journal.displaced {
        let old = own.join(OLD).join(name);
        if !journal.replaced.contains(name) && is_there(&old)? {
            fs::create_dir_all(&trash)?;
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
            let journal: Option<Journal> = paper::store::load(&entry.path().join(JOURNAL))?;
            let sound = |own: &Journal| own.version == 1 && [&own.staged, &own.displaced, &own.replaced].into_iter().flatten().all(|name| is_plain(name));
            ensure!(journal.as_ref().is_none_or(sound), "{name}/{JOURNAL} is damaged");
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
    fn server() -> (tempfile::TempDir, String, Vec<String>) {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        for (name, words) in [("old.jar", "old"), ("run.sh", "a person's"), ("libraries/a", "old"), ("world/level.dat", "mine")] {
            write(root.join(name), words);
        }
        let making = Making::begin(root).unwrap();
        for name in ["libraries/b", "run.sh", "server.jar"] {
            write(making.files().join(name), "new");
        }
        let (own, names) = making.keep(&["world"]).unwrap();
        (folder, own, names)
    }

    const BEFORE: [(&str, &str); 4] = [("libraries/a", "old"), ("old.jar", "old"), ("run.sh", "a person's"), ("world/level.dat", "mine")];
    const AFTER: [(&str, &str); 5] =
        [("libraries/b", "new"), ("run.sh", "new"), ("server.jar", "new"), ("trash/run.sh", "a person's"), ("world/level.dat", "mine")];

    #[test]
    fn software_is_swapped_once_the_settings_know_and_goes_back_when_they_do_not() {
        let old = ["old.jar", "libraries"].map(String::from);
        let (folder, own, names) = server();
        swap(folder.path(), &own, &names, &old).unwrap();
        assert_eq!(settle(folder.path(), &own).unwrap(), None);
        assert_eq!(all(folder.path()), is(&AFTER));

        let (folder, own, names) = server();
        swap(folder.path(), &own, &names, &old).unwrap();
        settle(folder.path(), "").unwrap();
        assert_eq!(all(folder.path()), is(&BEFORE));

        // One that was only made
        let (folder, own, _) = server();
        settle(folder.path(), &own).unwrap();
        assert_eq!(all(folder.path()), is(&BEFORE));
    }

    /// Ends after each move there is, as a computer that loses its power would.
    #[test]
    fn a_swap_that_ended_anywhere_goes_back() {
        for moves in 0..=6 {
            let (folder, own, names) = server();
            let root = folder.path();
            let made = root.join(&own);
            let out = ["libraries", "old.jar", "run.sh"].map(String::from);
            let journal = Journal { version: 1, staged: names.clone(), displaced: out.to_vec(), replaced: out[..2].to_vec() };
            paper::store::save(&made.join(JOURNAL), &journal).unwrap();
            fs::create_dir(made.join(OLD)).unwrap();
            let olds = out.iter().map(|name| (root.join(name), made.join(OLD).join(name)));
            let news = names.iter().map(|name| (made.join(NEW).join(name), root.join(name)));
            olds.chain(news).take(moves).for_each(|(from, to)| fs::rename(from, to).unwrap());
            settle(root, "").unwrap();
            assert_eq!(all(root), is(&BEFORE), "after {moves}");
        }
    }

    #[test]
    fn a_damaged_journal_moves_nothing_and_names_cannot_lead_elsewhere() {
        let (folder, own, names) = server();
        write(folder.path().join(&own).join(JOURNAL), r#"{"version": 1, "staged": ["../x"], "displaced": [], "replaced": []}"#);
        assert!(settle(folder.path(), "").is_err());
        assert!(swap(folder.path(), "../x", &names, &[]).is_err());
        assert!(swap(folder.path(), &own, &names, &["../x".into()]).is_err());
        let making = Making::begin(folder.path()).unwrap();
        write(making.files().join("World/level.dat"), "not its own");
        assert!(making.keep(&["world"]).is_err());
    }
}
