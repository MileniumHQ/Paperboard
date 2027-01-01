//! The folders of the whole computer, for choosing which to link. A path has its parts apart by `/`, and the
//! top is empty. On Windows, the drive letters are there.
use std::{
    fs,
    path::{Path, PathBuf},
};

use folders::{check_name, join, real, shown};
use paper::{FileKind, FileRow};

use crate::problem::{Problem, Result, problem};

pub fn at(path: &str) -> PathBuf {
    if cfg!(windows) { format!("{path}/").replace('/', "\\").into() } else { Path::new("/").join(path) }
}

/// What it's called here.
pub fn path_of(full: &Path) -> String {
    full.to_string_lossy().replace('\\', "/").trim_matches('/').into()
}

/// The folders on the way to one, and itself.
pub fn parts(path: &str) -> impl Iterator<Item = &str> {
    path.split('/').filter(|part| !part.is_empty())
}

fn folder(path: String, name: Option<String>) -> FileRow {
    FileRow { path, name, kind: FileKind::Folder, ..Default::default() }
}

/// The computers to choose from, which the window names itself: JSON of the ID, name and icon of each.
pub fn computers(all: &str) -> Result<Vec<FileRow>> {
    let all: Vec<(String, String, String)> = serde_json::from_str(all).map_err(Problem::system)?;
    Ok(all.into_iter().map(|(id, name, icon)| FileRow { icon, ..folder(id, Some(name)) }).collect())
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
    if cfg!(windows) && path.is_empty() {
        return Err(problem("pickOnDisk"));
    }
    let full = at(path);
    let name = shown(&full);
    let real = real(&full).map_err(|error| Problem::from(error).of(&name))?;
    if !real.is_dir() {
        return Err(folders::problem("notFolder").of(name));
    }
    let is_in = |folder: &Path| folders::real(folder).is_ok_and(|folder| real.starts_with(folder));
    if is_in(own) || is_in(home) {
        return Err(problem(if is_in(own) { "inDrive" } else { "inData" }).of(name));
    }
    fs::read_dir(&real).map_err(|error| Problem::from(error).of(name))?;
    Ok(real)
}

/// Makes a folder in one that's anywhere, and returns its path.
pub fn make(path: &str, name: &str, home: &Path, own: &Path) -> Result<String> {
    check_name(name)?;
    let full = linkable(path, home, own)?.join(name);
    fs::create_dir(&full).map_err(|error| match error.kind() {
        std::io::ErrorKind::AlreadyExists => folders::problem("taken").of(name),
        _ => error.into(),
    })?;
    Ok(join(path, name))
}
