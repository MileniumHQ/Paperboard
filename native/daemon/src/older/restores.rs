//! Restores of backups that v0.5 was in the middle of when it ended. A panel's files were moved away for those of the
//! backup, so they're put back before the panel starts.
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    thread,
};

use anyhow::{Context, Result, ensure};
use serde::Deserialize;

const JOURNAL: &str = "journal.json";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journal {
    panel_id: String,
    units: Vec<Unit>,
    /// What the backup didn't have, which went back to the panel's files at once.
    exclude: Vec<String>,
}

/// A path in the panel's folder that was replaced as a whole.
#[derive(Deserialize)]
struct Unit {
    path: String,
    existed: bool,
}

fn is_there(path: &Path) -> io::Result<bool> {
    path.symlink_metadata().map(|_| true).or_else(|error| if error.kind() == io::ErrorKind::NotFound { Ok(false) } else { Err(error) })
}

fn move_to(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to.parent().context("no folder")?)?;
    fs::rename(from, to).with_context(|| format!("can't move {}", from.display()))
}

/// Removes what nothing needs. It can be large, and nobody has to wait.
fn remove(folder: PathBuf) {
    thread::spawn(move || {
        let gone = if folder.is_dir() { fs::remove_dir_all(&folder) } else { fs::remove_file(&folder) };
        if let Err(error) = gone {
            eprintln!("papercrane: can't remove {}: {error}", folder.display());
        }
    });
}

fn entries(work: &Path) -> io::Result<Vec<PathBuf>> {
    match fs::read_dir(work) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        entries => entries?.map(|entry| Ok(entry?.path())).collect(),
    }
}

/// Clears away what v0.5 left in `work`, except for `own` and restores that aren't undone yet.
pub fn clear(work: &Path, own: &Path) -> io::Result<()> {
    for left in entries(work)? {
        if left != own && !is_there(&left.join(JOURNAL))? {
            remove(left);
        }
    }
    Ok(())
}

/// Puts the files of a panel back as they were before each restore that didn't end.
pub fn undo(work: &Path, panel: &str, files: &Path) -> Result<()> {
    for folder in entries(work)? {
        let journal = folder.join(JOURNAL);
        if !is_there(&journal)? {
            continue;
        }
        let own: Journal = serde_json::from_slice(&fs::read(&journal)?).with_context(|| format!("{} is damaged", journal.display()))?;
        if own.panel_id == panel {
            put_back(&folder, files, &own).with_context(|| format!("a restore didn't end, and what was there before is in {}", folder.display()))?;
            // From here on it isn't done again
            fs::remove_file(journal)?;
            remove(folder);
        }
    }
    Ok(())
}

fn put_back(folder: &Path, files: &Path, own: &Journal) -> Result<()> {
    let is_within = |path: &str| !path.is_empty() && Path::new(path).components().all(|part| matches!(part, Component::Normal(_)));
    ensure!(own.units.iter().map(|unit| &unit.path).chain(&own.exclude).all(|path| is_within(path)), "it names files elsewhere");
    let parked = folder.join("parked");
    for (index, Unit { path, existed }) in own.units.iter().enumerate().rev() {
        let (now, before) = (files.join(path), parked.join(path));
        // It wasn't moved away yet, or it's back already
        if *existed && !is_there(&before)? {
            continue;
        }
        for left_out in own.exclude.iter().filter(|own| Path::new(own).starts_with(path)) {
            if is_there(&files.join(left_out))? && !is_there(&parked.join(left_out))? {
                move_to(&files.join(left_out), &parked.join(left_out))?;
            }
        }
        if is_there(&now)? {
            move_to(&now, &folder.join("replaced").join(index.to_string()))?;
        }
        if *existed {
            move_to(&before, &now)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_restore_that_v0_5_did_not_finish_is_undone_and_others_wait_for_their_panel() {
        let home = tempfile::tempdir().unwrap();
        let (work, files) = (home.path().join(".work"), home.path().join("files"));
        let write = |path: PathBuf, text: &str| {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        let own = work.join("restore-1");
        let units = r#"[{"path": "worlds/one", "existed": true}, {"path": "new", "existed": false}, {"path": "later", "existed": true}]"#;
        write(own.join(JOURNAL), &format!(r#"{{"panelId": "a.b", "units": {units}, "exclude": ["worlds/one/cache"]}}"#));
        write(own.join("parked/worlds/one/level"), "mine");
        write(files.join("worlds/one/level"), "of the backup");
        write(files.join("worlds/one/cache/big"), "mine too");
        write(files.join("new"), "of the backup");
        write(files.join("later"), "not reached");
        write(work.join("restore-2").join(JOURNAL), r#"{"panelId": "a.c", "units": [{"path": "../x", "existed": false}], "exclude": []}"#);
        write(work.join("restore-3/parked/old"), "done");
        write(work.join("v06/kept"), "");

        undo(&work, "a.b", &files).unwrap();
        let read = |path: &str| fs::read_to_string(files.join(path)).ok();
        assert_eq!(read("worlds/one/level").as_deref(), Some("mine"));
        assert_eq!(read("worlds/one/cache/big").as_deref(), Some("mine too"));
        assert_eq!((read("new"), read("later").as_deref()), (None, Some("not reached")));
        assert!(!own.join(JOURNAL).exists());
        // Done once
        write(files.join("new"), "made since");
        undo(&work, "a.b", &files).unwrap();
        assert!(read("new").is_some());

        assert!(undo(&work, "a.c", &files).is_err());
        clear(&work, &work.join("v06")).unwrap();
        while work.join("restore-3").exists() {
            thread::yield_now();
        }
        assert!(work.join("restore-2").exists() && work.join("v06/kept").exists());
    }
}
