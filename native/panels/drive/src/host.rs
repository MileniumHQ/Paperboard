//! The folders of the whole computer, for choosing which to link. A path has its parts apart by `/`, and the
//! top is empty. On Windows, the drive letters are there.
use std::{
    fs,
    path::{Path, PathBuf},
};

use paper::{FileKind, FileRow};

use crate::{
    folder::{join, shown},
    problem::{Problem, Result},
};

pub fn at(path: &str) -> PathBuf {
    if cfg!(windows) { format!("{path}/").into() } else { Path::new("/").join(path) }
}

/// What it's called here.
pub fn path_of(full: &Path) -> String {
    full.to_string_lossy().replace('\\', "/").trim_matches('/').into()
}

fn folder(path: String, name: Option<String>) -> FileRow {
    FileRow { path, name, kind: FileKind::Folder, ..Default::default() }
}

/// The folders in one. Hidden ones aren't shown, nor are links that lead nowhere.
pub fn list(path: &str) -> Result<Vec<FileRow>> {
    if cfg!(windows) && path.is_empty() {
        let letters = ('A'..='Z').map(|letter| format!("{letter}:")).filter(|letter| at(letter).is_dir());
        return Ok(letters.map(|letter| folder(letter, None)).collect());
    }
    let mut rows = Vec::new();
    for entry in fs::read_dir(at(path)).map_err(|error| Problem::from(error).of(path))? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        if !name.starts_with('.') && entry.path().is_dir() {
            rows.push(folder(join(path, &name), None));
        }
    }
    Ok(rows)
}

/// Where a folder really is, if it can be linked. `home` is Paperboard's, and `own` has Drive's own files.
pub fn linkable(path: &str, home: &Path, own: &Path) -> Result<PathBuf> {
    let full = at(path);
    let name = shown(&full);
    let real = full.canonicalize().map_err(|error| Problem::from(error).of(&name))?;
    if !real.is_dir() {
        return Err(Problem::new("notFolder").of(name));
    }
    let is_in = |folder: &Path| folder.canonicalize().is_ok_and(|folder| real.starts_with(folder));
    if is_in(own) || is_in(home) {
        return Err(Problem::new(if is_in(own) { "inDrive" } else { "inData" }).of(name));
    }
    fs::read_dir(&real).map_err(|error| Problem::from(error).of(name))?;
    Ok(real)
}
