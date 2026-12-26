//! How a server is started.
use std::{fs, path::Path, process::Command};

use anyhow::{Result, bail};
use paper::ConsoleLineType;
use serde_json::{Map, Value, json};

use super::{APP, PROFILE, SAVE, options, steam};
use crate::{
    WORDS,
    games::{Its, Lacks, Launch, options::text, release::FOLDER},
    words::Facts,
};

/// What it's to Steam once it runs: the game that people play.
const GAME: &str = "892970";

/// Whether it has this world. Or else it makes it when it starts.
pub fn is_made(folder: &Path, world: &str) -> bool {
    let all = folder.join(SAVE).join("worlds_local");
    // Those from before 1.0 are files
    all.join(world).exists() || all.join(format!("{world}.fwl")).exists()
}

pub fn launch(its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
    let &Its { saved, folder, secrets, lang } = its;
    let (install, save, home) = (folder.join(FOLDER), folder.join(SAVE), folder.join(PROFILE));
    let program = install.join(APP.program);
    if steam::installed(&APP, folder)?.is_none_or(|own| !own.whole) || !program.is_file() {
        bail!(Lacks::Software);
    }
    let all: Map<String, Value> = options::fields().iter().map(|own| (own.id.into(), own.value(&saved.settings))).collect();
    options::check(its, &all)?;
    fs::create_dir_all(&save)?;
    fs::create_dir_all(&home)?;

    let mut command = Command::new(program);
    command.current_dir(&install).env("SteamAppId", GAME);
    if cfg!(unix) {
        // As the script that comes with it does: with its own libraries
        command.env("LD_LIBRARY_PATH", install.join("linux64")).env("HOME", &home).env("XDG_CONFIG_HOME", home.join(".config"));
    }
    let set = |id: &str| text(&all[id]);
    let seconds = |id: &str| (all[id].as_u64().unwrap_or_default() * 60).to_string();
    command.args(["-nographics", "-batchmode", "-name", &set("name"), "-port", &moved.unwrap_or(facts.port).to_string()]);
    command.args(["-world", &facts.world, "-savedir"]).arg(&save);
    command.args(["-public", if all["public"] == true { "1" } else { "0" }]);
    command.args(["-saveinterval", &seconds("saveinterval"), "-backups", &set("backups")]);
    command.args(["-backupshort", &seconds("backupshort"), "-backuplong", &seconds("backuplong")]);
    // It takes away what the world had before, so what follows is all that it has
    command.args(["-preset", &set("preset")]);
    if let Some(password) = secrets.get("password").filter(|own| !own.is_empty()) {
        command.args(["-password", password]);
    }
    if all["crossplay"] == true {
        command.arg("-crossplay");
    }
    for (id, _) in options::MODIFIERS.iter().filter(|(id, _)| all[*id] != json!(options::NORMAL)) {
        command.args(["-modifier", id, &set(id)]);
    }
    for id in options::KEYS.iter().filter(|id| all[**id] == true) {
        command.args(["-setkey", id]);
    }
    let words = if facts.version.is_empty() { "valheim.startingFirst" } else { "valheim.starting" };
    let starting = WORDS.get(lang, words, &[("version", &facts.version), ("world", &facts.world)]);
    Ok(Launch { command, says: vec![(ConsoleLineType::Info, starting)] })
}
