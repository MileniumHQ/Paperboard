//! Puts what a backup held in the place of a server's files, all of it or nothing of it.
//!
//! It's brought to a folder beside the servers, `.restoring/<server>/new`. A journal there then says what's about
//! to move: the server's files go to `old`, and those of the backup take their place. From then on it's done at the
//! panel's next start if it ended in the middle.
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use paper::{panel::Panel, store};
use serde::{Deserialize, Serialize};

use crate::list::Saved;

const FOLDER: &str = ".restoring";
const JOURNAL: &str = "journal.json";
/// What v0.5 kept beside the servers.
const STEAM: &str = ".steam";

#[derive(Debug, Serialize, Deserialize)]
pub struct Journal {
    /// It ran, and is to again.
    #[serde(default)]
    pub starts: bool,
    /// The server as it is from then on.
    pub saved: Saved,
    /// Where its files are in what was brought.
    brought: String,
    /// What moves, by its path in the server's folder. An empty one is that folder itself.
    moves: BTreeMap<String, Moves>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Moves {
    out: bool,
    into: bool,
}

/// One restore's folder.
pub struct Restoring {
    own: PathBuf,
    data: PathBuf,
}

/// What's in the panel's folder that isn't of the one server which has no folder of its own.
pub fn not_its_own(servers: &str) -> Vec<String> {
    [servers, FOLDER, crate::world_files::FOLDER, STEAM].into_iter().filter(|name| !name.is_empty()).map(Into::into).collect()
}

fn is_there(path: &Path) -> io::Result<bool> {
    path.symlink_metadata().map(|_| true).or_else(|error| if error.kind() == io::ErrorKind::NotFound { Ok(false) } else { Err(error) })
}

fn move_to(from: &Path, to: &Path) -> Result<()> {
    ensure!(!is_there(to)?, "{} is already there", to.display());
    fs::create_dir_all(to.parent().context("no folder")?)?;
    fs::rename(from, to).with_context(|| from.display().to_string())
}

fn names(folder: &Path) -> Result<Vec<String>> {
    let entries = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    entries.map(|entry| entry?.file_name().into_string().map_err(|name| anyhow::anyhow!("{} has a name that can't be moved", name.display()))).collect()
}

fn joined(folder: &Path, path: &str) -> PathBuf {
    if path.is_empty() { folder.into() } else { folder.join(path) }
}

impl Restoring {
    pub fn of(server: &str) -> Self {
        Self::within(Panel::data(), server)
    }

    fn within(data: PathBuf, server: &str) -> Self {
        Self { own: data.join(FOLDER).join(server), data }
    }

    /// The folder to bring it to, which isn't there yet.
    pub fn begin(&self) -> Result<PathBuf> {
        self.clear()?;
        fs::create_dir_all(&self.own)?;
        Ok(self.own.join("new"))
    }

    /// Moves what was brought in. `brought` is what the backup says it's of, and what `stays` isn't touched. When
    /// this fails, all is as it was.
    pub fn put(&self, saved: Saved, brought: &str, stays: &[String], starts: bool) -> Result<Journal> {
        let new = joined(&self.own.join("new"), brought);
        ensure!(new.is_dir(), "the backup has no server in it");
        let own = joined(&self.data, &saved.directory);
        let moves = if saved.directory.is_empty() || !stays.is_empty() {
            let (old, new) = (names(&own)?, names(&new)?);
            let all: BTreeSet<_> = old.iter().chain(&new).filter(|name| !stays.contains(name)).cloned().collect();
            all.into_iter().map(|name| (name.clone(), Moves { out: old.contains(&name), into: new.contains(&name) })).collect()
        } else {
            BTreeMap::from([(String::new(), Moves { out: is_there(&own)?, into: true })])
        };
        let journal = Journal { starts, saved, brought: brought.into(), moves };
        store::save(&self.own.join(JOURNAL), &journal)?;
        self.go_on(&journal).or_else(|error| {
            self.undo(&journal).with_context(|| format!("{error:#}"))?;
            Err(error)
        })?;
        Ok(journal)
    }

    /// Where something is, was, and comes from.
    fn places(&self, journal: &Journal, path: &str) -> (PathBuf, PathBuf, PathBuf) {
        let live = joined(&joined(&self.data, &journal.saved.directory), path);
        (live, joined(&self.own.join("old"), path), joined(&joined(&self.own.join("new"), &journal.brought), path))
    }

    /// Every step can be done again, wherever the last time ended.
    fn go_on(&self, journal: &Journal) -> Result<()> {
        for (path, moves) in &journal.moves {
            let (live, old, new) = self.places(journal, path);
            // With the new one gone, what's here is that
            if moves.out && !is_there(&old)? && is_there(&live)? && (!moves.into || is_there(&new)?) {
                move_to(&live, &old)?;
            }
            if moves.into && is_there(&new)? {
                move_to(&new, &live)?;
            }
        }
        Ok(())
    }

    fn undo(&self, journal: &Journal) -> Result<()> {
        for (path, moves) in &journal.moves {
            let (live, old, new) = self.places(journal, path);
            if moves.into && !is_there(&new)? && is_there(&live)? {
                move_to(&live, &new)?;
            }
            if moves.out && is_there(&old)? {
                move_to(&old, &live)?;
            }
        }
        Ok(fs::remove_file(self.own.join(JOURNAL))?)
    }

    /// The server is saved as it is now, so nothing of this has to be done again. What's left can go.
    pub fn end(self) -> Result<()> {
        fs::remove_file(self.own.join(JOURNAL))?;
        // It can be large
        std::thread::spawn(move || {
            if let Err(error) = self.clear() {
                eprintln!("{} is left over: {error:#}", self.own.display());
            }
        });
        Ok(())
    }

    fn clear(&self) -> Result<()> {
        match fs::remove_dir_all(&self.own) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error).with_context(|| self.own.display().to_string()),
            _ => Ok(()),
        }
    }
}

/// Finishes what was being restored when this panel ended, and clears away what had only been brought. Returns
/// those that are to be saved, and then ended.
pub fn unfinished() -> Result<Vec<(Restoring, Journal)>> {
    unfinished_in(&Panel::data())
}

fn unfinished_in(data: &Path) -> Result<Vec<(Restoring, Journal)>> {
    let mut found = Vec::new();
    for name in names(&data.join(FOLDER))? {
        let own = Restoring::within(data.into(), &name);
        match store::load::<Journal>(&own.own.join(JOURNAL))? {
            Some(journal) => {
                own.go_on(&journal)?;
                found.push((own, journal));
            }
            None => own.clear()?,
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const SERVERS: &str = "servers-0123456789ab";

    fn write(path: PathBuf, words: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, words).unwrap();
    }

    /// Every file outside of what restoring needs, and what's in it.
    fn all(folder: &Path, at: &str) -> Vec<String> {
        let mut found: Vec<_> = names(&folder.join(at))
            .unwrap()
            .into_iter()
            .filter(|name| name != FOLDER)
            .flat_map(|name| {
                let path = if at.is_empty() { name } else { format!("{at}/{name}") };
                let full = folder.join(&path);
                if full.is_dir() { all(folder, &path) } else { vec![format!("{path} {}", fs::read_to_string(full).unwrap())] }
            })
            .collect();
        found.sort();
        found
    }

    /// A server with this folder beside another, and what was brought for it.
    fn server(directory: &str) -> (tempfile::TempDir, Restoring, Saved, Vec<String>, Vec<String>) {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        let within = |name: &str| if directory.is_empty() { name.to_string() } else { format!("{directory}/{name}") };
        for (path, words) in [(within("world/a"), "old"), (within("only"), "old"), (format!("{SERVERS}/two/world"), "other")] {
            write(root.join(path), words);
        }
        let own = Restoring::within(root.into(), "one");
        let new = own.begin().unwrap().join("there");
        write(new.join("world/b"), "new");
        write(new.join("more"), "new");
        let saved = serde_json::from_value(json!({"id": "one", "name": "One", "game": "minecraft", "directory": directory, "settings": {}})).unwrap();
        let other = format!("{SERVERS}/two/world other");
        let mut before = vec![format!("{} old", within("only")), other.clone(), format!("{} old", within("world/a"))];
        let mut after = vec![format!("{} new", within("more")), other, format!("{} new", within("world/b"))];
        before.sort();
        after.sort();
        (folder, own, saved, before, after)
    }

    #[test]
    fn a_server_is_as_its_backup_was_and_others_are_left_alone() {
        for directory in ["", &format!("{SERVERS}/one")] {
            let (folder, own, saved, _, after) = server(directory);
            own.put(saved, "there", &not_its_own(SERVERS), true).unwrap();
            assert_eq!(all(folder.path(), ""), after);
            fs::remove_file(own.own.join(JOURNAL)).unwrap();
            assert!(unfinished_in(folder.path()).unwrap().is_empty() && !own.own.exists());
            assert_eq!(all(folder.path(), ""), after);
        }
    }

    /// Ends after each move there is, as a computer that loses its power would.
    #[test]
    fn one_that_ended_anywhere_is_finished_or_undone() {
        for directory in ["", &format!("{SERVERS}/one")] {
            for (ended, undoes) in (0..=4).flat_map(|ended| [(ended, false), (ended, true)]) {
                let (folder, own, saved, before, after) = server(directory);
                let journal = own.put(saved, "there", &not_its_own(SERVERS), true).unwrap();
                // Back to after so many moves
                let mut steps = Vec::new();
                for (path, moves) in &journal.moves {
                    let (live, old, new) = own.places(&journal, path);
                    steps.extend(moves.out.then(|| (live.clone(), old)));
                    steps.extend(moves.into.then_some((new, live)));
                }
                for (from, to) in steps.iter().skip(ended).rev() {
                    move_to(to, from).unwrap();
                }
                if undoes {
                    own.undo(&journal).unwrap();
                    assert_eq!(all(folder.path(), ""), before, "{directory} after {ended}");
                } else {
                    assert_eq!(unfinished_in(folder.path()).unwrap()[0].1.saved.name, "One");
                    assert_eq!(all(folder.path(), ""), after, "{directory} after {ended}");
                }
            }
        }
    }
}
