//! How a server is started.
use std::{fs, process::Command};

use anyhow::{Context, Result, bail};
use paper::ConsoleLineType;
use serde_json::Value;

use super::{APP, APP_PORT, IDENTITY, PASSWORD, QUERY, RCON, SERVER, options};
use crate::{
    WORDS,
    games::{Its, Lacks, Launch, release::FOLDER, steam},
    words::Facts,
};

pub const PROFILE: &str = "profile";

pub fn launch(its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
    let &Its { saved, folder, secrets, lang } = its;
    let install = folder.join(FOLDER);
    let program = install.join(APP.program);
    if steam::installed(&APP, folder)?.is_none_or(|own| !own.whole) || !program.is_file() {
        bail!(Lacks::Software);
    }
    steam::lead(&install.join("server"), &folder.join(SERVER), lang)?;
    let password = secrets.get(PASSWORD).context("it has no password")?;
    let port = |id: &str| facts.own.get(id).and_then(Value::as_u64).map(|own| own.to_string()).with_context(|| format!("no {id}"));

    let mut command = Command::new(program);
    command.current_dir(&install);
    if cfg!(unix) {
        // Its own files would be in the home folder
        let home = folder.join(PROFILE);
        fs::create_dir_all(&home)?;
        let plugins = install.join("RustDedicated_Data/Plugins");
        let libraries = std::env::join_paths([plugins.clone(), plugins.join("x86_64")])?;
        command.env("HOME", &home).env("XDG_CONFIG_HOME", home.join(".config")).env("XDG_DATA_HOME", home).env("LD_LIBRARY_PATH", libraries);
    }
    command.args(["-batchmode", "-nographics", "-logfile", "-"]);
    command.args(["+server.ip", "0.0.0.0", "+server.port", &moved.unwrap_or(facts.port).to_string(), "+server.queryport", &port(QUERY)?]);
    // Only this computer can tell it something: the small Linux of a Mac passes that port on from there alone.
    // It reads the password nowhere but here
    let hears = if cfg!(target_os = "macos") { "0.0.0.0" } else { "127.0.0.1" };
    command.args(["+rcon.ip", hears, "+rcon.port", &port(RCON)?, "+rcon.web", "1", "+rcon.password", password]);
    command.args(["+app.port", &port(APP_PORT)?, "+server.identity", IDENTITY, "+server.level", "Procedural Map"]);
    command.args(options::arguments(&saved.settings));
    let words = if facts.version.is_empty() { "rust.starting" } else { "rust.startingVersion" };
    Ok(Launch { command, says: vec![(ConsoleLineType::Info, WORDS.get(lang, words, &[("version", &facts.version)]))] })
}
