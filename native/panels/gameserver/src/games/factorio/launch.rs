//! How a server is started, and what's cleared away after it.
use std::{
    fs,
    io::{self, Write},
    path::Path,
    process::Command,
};

use anyhow::{Context, Result, bail};
use paper::{ConsoleLineType, store};
use serde_json::{Value, json};

use super::{DATA, options, players::LISTS, worlds};
use crate::{
    WORDS,
    games::{Its, Launch},
    words::Facts,
};

/// How a run is set, with its secrets. It's only there while that runs.
pub const SETTINGS: &str = ".server-settings.json";
/// Where the game writes down what it last hosted, with the same secrets.
pub const PLAYER_DATA: &str = "player-data.json";
/// These say where its own files are, and where it writes.
pub const CONFIG: [&str; 2] = ["-c", "config.ini"];

/// Has what the program needs to run at all, in the folder it runs in.
pub fn prepare(folder: &Path, program: &Path) -> Result<()> {
    let data = folder.join(DATA);
    fs::create_dir_all(data.join(worlds::SAVES))?;
    // The program is in a folder of a folder of all that's in the release
    let own = program.ancestors().nth(3).context("it's nowhere")?.join("data");
    fs::write(data.join(CONFIG[1]), format!("[path]\nread-data={}\nwrite-data={}\n", own.display(), data.display()))?;
    Ok(())
}

/// One for a shell, that nothing in it can end.
fn line(program: &Path, words: &[&str]) -> Result<String> {
    let program = program.to_str().context("its folder has a name that can't be read")?;
    let quoted = [program].into_iter().chain(words.iter().copied()).map(|own| format!("'{}'", own.replace('\'', r"'\''")));
    Ok(quoted.collect::<Vec<_>>().join(" "))
}

/// Only this account can read it.
fn keep_private(path: &Path, text: &str) -> io::Result<()> {
    let mut how = fs::OpenOptions::new();
    how.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut how, 0o600);
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    how.open(path)?.write_all(text.as_bytes())
}

pub fn launch(its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
    let &Its { saved, folder, secrets, lang } = its;
    let set = |id: &str| options::value(&saved.settings, id);
    let program = super::program(folder, &facts.version)?;
    let has_account = secrets.contains_key("token") && !set("username").as_str().unwrap_or_default().trim().is_empty();
    if set("public") == true && !has_account {
        bail!(WORDS.get(lang, "factorio.needsAccount", &[]));
    }
    if facts.world.is_empty() {
        bail!(WORDS.get(lang, "factorio.chooseWorld", &[]));
    }
    prepare(folder, &program)?;
    let (data, save) = (folder.join(DATA), worlds::save_of(&facts.world));
    keep_private(&data.join(SETTINGS), &options::for_a_run(&saved.settings, secrets).to_string())?;

    let mut lines = Vec::new();
    if !data.join(&save).is_file() {
        let making = worlds::making(folder, &facts.world, &saved.settings, lang)?;
        lines.push(line(&program, &making.iter().map(String::as_str).collect::<Vec<_>>())?);
    }
    // Without the mods that a map has, it would lose all of theirs
    lines.push(line(&program, &[CONFIG[0], CONFIG[1], "--sync-mods", &save])?);
    let port = moved.unwrap_or(facts.port).to_string();
    let mut own = vec![CONFIG[0], CONFIG[1], "--start-server", &save, "--server-settings", SETTINGS, "--port", &port];
    own.extend(["--server-adminlist", LISTS[0], "--server-banlist", LISTS[1]]);
    if set("whitelist") == true {
        own.extend(["--use-server-whitelist", "--server-whitelist", LISTS[2]]);
    }
    lines.push(format!("exec {}", line(&program, &own)?));

    let mut command = Command::new("sh");
    command.current_dir(data).arg("-c").arg(lines.join(" && "));
    let starting = WORDS.get(lang, "factorio.starting", &[("version", &facts.version), ("world", &facts.world)]);
    Ok(Launch { command, says: vec![(ConsoleLineType::Info, starting)] })
}

/// Takes the secrets of a run off the disk.
pub fn forget(folder: &Path) -> Result<()> {
    let data = folder.join(DATA);
    match fs::remove_file(data.join(SETTINGS)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    let path = data.join(PLAYER_DATA);
    let Some(mut own) = store::load::<Value>(&path)? else { return Ok(()) };
    let mut had = false;
    for place in ["/service-token", "/last-played/host-settings/password-hash"] {
        if let Some(secret) = own.pointer_mut(place).filter(|own| **own != "") {
            (*secret, had) = (json!(""), true);
        }
    }
    if had {
        store::save(&path, &own)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_in_a_name_ends_its_words_in_the_shell() {
        assert_eq!(line(Path::new("/a b/c"), &["it's", "$(x)"]).unwrap(), r"'/a b/c' 'it'\''s' '$(x)'");
    }

    #[test]
    fn a_run_leaves_no_secret_behind() {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().join(DATA);
        fs::create_dir(&data).unwrap();
        forget(folder.path()).unwrap();
        keep_private(&data.join(SETTINGS), "{}").unwrap();
        let own = json!({"service-token": "t", "last-played": {"host-settings": {"password-hash": "p", "name": "n"}}, "other": 1});
        store::save(&data.join(PLAYER_DATA), &own).unwrap();
        forget(folder.path()).unwrap();
        assert!(!data.join(SETTINGS).exists());
        let left: Value = store::load(&data.join(PLAYER_DATA)).unwrap().unwrap();
        assert_eq!(left, json!({"service-token": "", "last-played": {"host-settings": {"password-hash": "", "name": "n"}}, "other": 1}));
    }
}
