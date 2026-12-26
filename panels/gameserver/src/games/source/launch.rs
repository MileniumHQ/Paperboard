//! How a server is started.
use std::{env, fs, path::Path, process::Command};

use anyhow::{Context, Result, bail, ensure};
use paper::ConsoleLineType;
use serde_json::{Map, Value};

use super::{
    Source, files, libraries,
    options::{self, MAP, PASSWORD, RCON, TOKEN},
    steam,
};
use crate::{
    WORDS,
    games::{Its, Lacks, Launch, Mods, keep_private, options::text, release::FOLDER, steam::workshop::pasted},
    words::Facts,
};

pub const COLLECTION: &str = "workshopCollection";
/// What a server writes that isn't the game's: where this account's settings would be.
const PROFILE: &str = "profile";

pub fn launch(source: &Source, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
    let &Its { saved, folder, secrets, lang } = its;
    let (install, home) = (folder.join(FOLDER), folder.join(PROFILE));
    let program = install.join(source.app.program);
    if steam::installed(&source.app, folder)?.is_none_or(|own| !own.whole) || !program.is_file() {
        bail!(Lacks::Software);
    }
    let all = source.set_in(&saved.settings);
    options::check(source, its, &all)?;
    options::can_play(source, its, &text(&all[MAP]), "source.mapNotInstalled")?;
    let own = (source.starts)(its, &all, &source.game(folder))?;
    let libraries = libraries::folders(source, &install, lang)?;
    if source.client {
        // Windows looks beside the program
        let to = if cfg!(windows) { program.parent().context("it's nowhere")?.to_path_buf() } else { home.join(".steam/sdk64") };
        fs::create_dir_all(&to)?;
        for own in steam::client() {
            // They come with its software
            ensure!(own.is_file(), Lacks::Software);
            fs::copy(&own, to.join(own.file_name().context("it has no name")?)).with_context(|| own.display().to_string())?;
        }
    }
    files::link(source, folder, lang)?;
    if source.sourcemod {
        source.place(its)?;
    }
    files::write_settings(source, its, &all)?;
    // It runs these once before its first map, and they're gone when it's ready
    let secret = |id: &str| secrets.get(id).map(String::as_str).unwrap_or_default();
    let mut lines = vec![format!("sv_password \"{}\"", secret(PASSWORD))];
    lines.extend([("rcon_password", RCON), ("sv_setsteamaccount", TOKEN)].iter().filter_map(|(command, id)| {
        let own = secret(id);
        (!own.is_empty()).then(|| format!("{command} \"{own}\""))
    }));
    keep_private(&source.game(folder).join("cfg").join(files::SECRETS), &(lines.join("\n") + "\n"))?;

    let mut command = Command::new(program);
    command.current_dir(&install);
    if !cfg!(windows) {
        fs::create_dir_all(&home)?;
        command.env("LD_LIBRARY_PATH", env::join_paths(libraries)?).env("HOME", &home).env("XDG_DATA_HOME", &home).env("TERM", "xterm-256color");
    }
    let port = moved.unwrap_or(facts.port).to_string();
    let (first, most) = if source.second { (vec!["-dedicated"], vec!["-maxplayers"]) } else { (vec!["-game", source.folder], vec!["-nohltv", "+maxplayers"]) };
    command.args(first).args(["-console", "-ip", "0.0.0.0", "-port", &port]).args(most).arg(text(&all["maxplayers"]));
    command.args(["+sv_lan", if all["internet"] == false { "1" } else { "0" }, "+exec", files::SECRETS]);
    command.args(own).args(["+map", &text(&all[MAP])]);
    let words = if facts.build.is_empty() { "source.starting" } else { "source.startingBuild" };
    let starting = WORDS.get(lang, words, &[("game", &source.app.name), ("build", &facts.build)]);
    Ok(Launch { command, says: vec![(ConsoleLineType::Info, starting)] })
}

/// Fails with what only one of these games refuses.
pub fn is_right(source: &Source, its: &Its, all: &Map<String, Value>) -> Result<()> {
    let own = |id: &str| all.get(id).and_then(Value::as_str).unwrap_or_default().trim();
    let is_mode = |mode: &str| !mode.is_empty() && mode.bytes().all(|own| own.is_ascii_lowercase() || own.is_ascii_digit() || b"_-".contains(&own));
    if source.app.id == super::GARRYS_MOD.app.id && !is_mode(own("gamemode")) {
        bail!(WORDS.get(its.lang, "source.gameModeInvalid", &[]));
    }
    if !own(COLLECTION).is_empty() && pasted(own(COLLECTION)).is_none() {
        bail!(WORDS.get(its.lang, "source.collectionInvalid", &[]));
    }
    Ok(())
}

pub fn garrys_mod(its: &Its, all: &Map<String, Value>, game: &Path) -> Result<Vec<String>> {
    let (mode, typed) = (text(&all["gamemode"]), text(&all[COLLECTION]));
    let wanted = pasted(&typed);
    // One of the collection's is there once the server got that
    let adds = files::folders_in(&game.join("addons"))?;
    if wanted.is_none() && !adds.iter().map(|own| own.as_path()).chain([game]).any(|own| own.join("gamemodes").join(&mode).is_dir()) {
        bail!(WORDS.get(its.lang, "source.noGameMode", &[("mode", &mode)]));
    }
    let wanted = wanted.map(|own| ["+host_workshop_collection".into(), own.into()]);
    Ok(["+gamemode".into(), mode].into_iter().chain(wanted.into_iter().flatten()).collect())
}
