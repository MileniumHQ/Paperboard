//! The files of a server that the game wants where Steam puts its own.
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering::Relaxed},
};

use anyhow::{Context, Result, bail};
use serde_json::{Map, Value};

use super::{Source, cycle, options, players, second};
use crate::{
    WORDS,
    games::{Its, keep_private},
};

/// Its folder of these, in the server's own and in the game's.
pub const LOGS: &str = "logs";
/// What it runs once, before its first map.
pub const SECRETS: &str = "paperboard_secrets.cfg";
/// A copy of the `server.cfg` that someone put into the server's own folder.
pub const THEIRS: &str = "paperboard_user.cfg";
pub const HEAD: &str = "// Written by Paperboard at each start. Edit Options, or server.cfg in the server folder.";
/// It cuts a line that's typed after this many bytes, and drops all that isn't ASCII. It runs a file as it is.
const TYPED_MOST: usize = 250;
/// So many of those are kept, as it reads one a moment after it's told to.
const SAID: u32 = 8;

fn said(which: u32) -> String {
    format!("paperboard_say_{which}.cfg")
}

/// The line that has the server run this one.
pub fn pass(game: &Path, line: &str) -> Result<String> {
    static LAST: AtomicU32 = AtomicU32::new(0);
    let line = line.replace(char::is_control, " ");
    if line.is_ascii() && line.len() <= TYPED_MOST {
        return Ok(line);
    }
    let name = said(LAST.fetch_add(1, Relaxed) % SAID);
    keep_private(&game.join("cfg").join(&name), &(line + "\n"))?;
    Ok(format!("exec {name}"))
}

pub fn remove(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error).with_context(|| path.display().to_string()),
        _ => Ok(()),
    }
}

/// Nothing that's secret stays behind.
pub fn take_away(game: &Path) -> Result<()> {
    let cfg = game.join("cfg");
    (0..SAID).map(said).chain([SECRETS.into()]).try_for_each(|own| remove(&cfg.join(own)))
}

/// Writes what it runs whenever a map starts: how it's set, who is banned, and what its owner wrote.
pub fn write_settings(source: &Source, its: &Its, all: &Map<String, Value>) -> Result<()> {
    let folder = its.folder;
    let (cfg, own) = (source.game(folder).join("cfg"), folder.join("server.cfg"));
    fs::create_dir_all(&cfg)?;
    let (theirs, has_theirs) = (cfg.join(THEIRS), own.is_file());
    if has_theirs {
        fs::copy(&own, &theirs).map(drop)?
    } else {
        remove(&theirs)?
    }
    if source.second {
        return second::write_settings(source, &cfg, all, has_theirs);
    }
    let cycles = source.workshop.is_some() && cycle::write(&cfg, its.saved)?;
    fs::write(cfg.join("server.cfg"), options::as_config(source, all, has_theirs, cycles))?;
    write_bans(source, folder)
}

pub fn write_bans(source: &Source, folder: &Path) -> Result<()> {
    let cfg = source.game(folder).join("cfg");
    if source.second {
        return Ok(());
    }
    // One that isn't installed gets them at its first start
    if !cfg.is_dir() {
        return Ok(());
    }
    let lines: String = players::bans(folder)?.iter().map(|own| format!("banid 0 {}\n", own.steam_id)).collect();
    Ok(fs::write(cfg.join("banned_user.cfg"), lines)?)
}

/// Has the game find in its own folder what's kept in the server's.
pub fn link(source: &Source, folder: &Path, lang: &str) -> Result<()> {
    let game = source.game(folder);
    for name in source.folders.iter().chain([&LOGS]) {
        link_folder(&game.join(name), &folder.join(name), lang)?;
    }
    source.database.map_or(Ok(()), |name| link_file(&game.join(name), &folder.join(name), lang))
}

pub fn is_there(path: &Path) -> bool {
    path.symlink_metadata().is_ok()
}

/// The way from the folder that a link is in.
fn way(link: &Path, to: &Path) -> PathBuf {
    let from: Vec<_> = link.parent().into_iter().flat_map(Path::components).collect();
    let to: Vec<_> = to.components().collect();
    let same = from.iter().zip(&to).take_while(|(one, other)| one == other).count();
    (same..from.len()).map(|_| Path::new("..").as_os_str()).chain(to[same..].iter().map(|own| own.as_os_str())).collect()
}

fn name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into()
}

/// What the game came with there goes along.
pub fn link_folder(link: &Path, to: &Path, lang: &str) -> Result<()> {
    fs::create_dir_all(to)?;
    if link.is_symlink() {
        if link.canonicalize().ok() == to.canonicalize().ok() {
            return Ok(());
        }
        remove_link(link)?;
    } else if link.is_dir() {
        for own in fs::read_dir(link)? {
            let own = own?;
            let there = to.join(own.file_name());
            if is_there(&there) {
                bail!(WORDS.get(lang, "source.links.inBoth", &[("entry", &name(&there)), ("link", &name(link)), ("target", &name(to))]));
            }
            fs::rename(own.path(), there)?;
        }
        fs::remove_dir(link)?;
    } else if is_there(link) {
        bail!(WORDS.get(lang, "source.links.isFile", &[("link", &name(link))]));
    }
    make_link(link, to)
}

#[cfg(not(windows))]
pub fn remove_link(link: &Path) -> io::Result<()> {
    fs::remove_file(link)
}

#[cfg(windows)]
pub fn remove_link(link: &Path) -> io::Result<()> {
    fs::remove_dir(link)
}

#[cfg(not(windows))]
fn make_link(link: &Path, to: &Path) -> Result<()> {
    Ok(std::os::unix::fs::symlink(way(link, to), link)?)
}

/// Anyone may make a junction there, while only some may make a link.
#[cfg(windows)]
fn make_link(link: &Path, to: &Path) -> Result<()> {
    let made = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(link).arg(to).output()?;
    anyhow::ensure!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr).trim());
    Ok(())
}

fn link_file(link: &Path, to: &Path, lang: &str) -> Result<()> {
    if link.is_dir() {
        bail!(WORDS.get(lang, "source.links.isFolder", &[("link", &name(link))]));
    }
    if cfg!(windows) {
        // Two names of one file, as a link isn't for everyone there
        if to.is_file() {
            remove(link)?;
        } else if link.is_file() {
            fs::rename(link, to)?;
        } else {
            fs::File::create_new(to)?;
        }
        return Ok(fs::hard_link(to, link)?);
    }
    if link.is_symlink() {
        remove(link)?;
    } else if link.is_file() {
        if is_there(to) {
            bail!(WORDS.get(lang, "source.links.inBothFolders", &[("link", &name(link))]));
        }
        fs::rename(link, to)?;
    }
    make_link(link, to)
}

/// The folders in this one, which may not be there.
pub fn folders_in(folder: &Path) -> Result<Vec<PathBuf>> {
    let all = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        all => all.with_context(|| folder.display().to_string())?,
    };
    let all: Vec<_> = all.collect::<io::Result<_>>()?;
    let mut all: Vec<PathBuf> = all.into_iter().map(|own| own.path()).filter(|own| own.is_dir()).collect();
    all.sort();
    Ok(all)
}

/// What a copy would only have half of when the game writes it meanwhile: its database, and what its add-ons keep.
pub fn changing(source: &Source, folder: &Path) -> Vec<PathBuf> {
    fn walk(folder: &Path, all: &mut Vec<PathBuf>) {
        for own in fs::read_dir(folder).into_iter().flatten().flatten() {
            if own.file_type().is_ok_and(|own| own.is_dir()) { walk(&own.path(), all) } else { all.push(own.path()) }
        }
    }
    let mut all = Vec::new();
    if let Some(name) = source.database {
        all.extend([name.to_string(), format!("{name}-journal")].map(|own| folder.join(own)));
        walk(&folder.join("data"), &mut all);
    }
    all
}

/// It writes how all of it is set into its log at each map, with the password to join. That's written over there, letter
/// for letter, as the game goes on writing where it was.
pub fn hide_password(game: &Path, log: &str) -> Result<()> {
    use io::{Seek, SeekFrom, Write};

    let path = game.join(log);
    // Its name is from what it printed
    if !log.starts_with("logs/") || log.contains("..") || !path.is_file() {
        return Ok(());
    }
    let text = fs::read(&path)?;
    let mut file = fs::File::options().write(true).open(&path)?;
    let mut at = 0;
    for line in text.split_inclusive(|own| *own == b'\n') {
        if let Some(value) = password_in(line) {
            file.seek(SeekFrom::Start((at + value.start) as u64))?;
            file.write_all(&vec![b'*'; value.len()])?;
        }
        at += line.len();
    }
    Ok(())
}

/// Where the password is in a line that says what it's set to.
fn password_in(line: &[u8]) -> Option<std::ops::Range<usize>> {
    let find = |own: &[u8]| line.windows(own.len()).position(|at| at == own).map(|at| at + own.len());
    let start = find(b": \"sv_password\" = \"").or_else(|| find(b"server_cvar: \"sv_password\" \""))?;
    let end = line.iter().rposition(|own| *own == b'"')?;
    (start < end).then_some(start..end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_has_no_password_in_it() {
        let game = tempfile::tempdir().unwrap();
        let game = game.path();
        fs::create_dir(game.join("logs")).unwrap();
        let log = |password: &str| {
            format!(
                "L 1: \"sv_password\" = \"{password}\"\nL 1: \"A<2><x><>\" say \"\"sv_password\" is let me in\"\nL 1: server_cvar: \"sv_password\" \"{password}\"\n"
            )
        };
        fs::write(game.join("logs/a.log"), log("let me in")).unwrap();
        hide_password(game, "logs/a.log").unwrap();
        assert_eq!(fs::read_to_string(game.join("logs/a.log")).unwrap(), log("*********"));
        for own in ["", "logs/gone.log", "logs/../../x"] {
            hide_password(game, own).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn what_a_game_keeps_is_in_the_folder_of_the_server() {
        let folder = tempfile::tempdir().unwrap();
        let (game, own) = (folder.path().join("install/game"), folder.path().join("data"));
        let link = game.join("data");
        fs::create_dir_all(&link).unwrap();
        fs::create_dir_all(&own).unwrap();
        for (path, text) in [(link.join("new"), "new"), (own.join("a"), "mine")] {
            fs::write(path, text).unwrap();
        }
        for _ in 0..2 {
            link_folder(&link, &own, "en").unwrap();
            assert_eq!(fs::read_link(&link).unwrap(), Path::new("../../data"));
            assert_eq!((fs::read_to_string(own.join("new")).unwrap(), fs::read_to_string(own.join("a")).unwrap()), ("new".into(), "mine".into()));
        }
        fs::remove_file(&link).unwrap();
        fs::create_dir(&link).unwrap();
        fs::write(link.join("a"), "theirs").unwrap();
        assert!(link_folder(&link, &own, "en").is_err());
        assert_eq!((fs::read_to_string(link.join("a")).unwrap(), fs::read_to_string(own.join("a")).unwrap()), ("theirs".into(), "mine".into()));
        let (link, own) = (game.join("sv.db"), folder.path().join("sv.db"));
        link_file(&link, &own, "en").unwrap();
        fs::write(&link, "made by the game").unwrap();
        link_file(&link, &own, "en").unwrap();
        assert_eq!(fs::read_to_string(&own).unwrap(), "made by the game");
        fs::remove_file(&link).unwrap();
        fs::write(&link, "another").unwrap();
        assert!(link_file(&link, &own, "en").is_err(), "neither is lost");
    }
}
