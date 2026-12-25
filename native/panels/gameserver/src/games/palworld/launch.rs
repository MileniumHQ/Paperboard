//! How a server is started.
use std::{fs, path::Path, process::Command};

use anyhow::{Context, Result, bail};
use paper::{ConsoleLineType, panel::Panel};
use serde_json::{Value, json};

use super::{ADMIN, APP, PASSWORD, REST, REST_PORT, SAVED, ini::Kind, options};
use crate::{
    WORDS,
    games::{Its, Lacks, Launch, release::FOLDER, steam},
    words::{Facts, Runtime},
};

pub const PROFILE: &str = "profile";
/// What Windows needs for it, which it doesn't bring: Visual C++ of 2015 and later.
const RUNTIME: [&str; 3] = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"];

fn lacks_runtime() -> bool {
    let has = |root: std::ffi::OsString| RUNTIME.iter().all(|own| Path::new(&root).join("System32").join(own).is_file());
    cfg!(windows) && !std::env::var_os("SystemRoot").is_some_and(has)
}

pub fn launch(its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
    let &Its { saved, folder, secrets, lang } = its;
    let install = folder.join(FOLDER);
    let program = install.join(APP.program);
    if steam::installed(&APP, folder)?.is_none_or(|own| !own.whole) || !program.is_file() {
        bail!(Lacks::Software);
    }
    if lacks_runtime() {
        let own = Panel::package(&Runtime::VisualCpp.package()).ok_or(Lacks::Runtime(Runtime::VisualCpp))?;
        let within = program.parent().context("it's nowhere")?;
        for file in fs::read_dir(own.join("bin"))? {
            let file = file?;
            fs::copy(file.path(), within.join(file.file_name()))?;
        }
    }
    steam::lead(&install.join("Pal/Saved"), &folder.join(SAVED), lang)?;

    let mut ini = options::ini(folder, lang)?.with_context(|| WORDS.get(lang, "palworld.installFirst", &[]))?;
    let secret = |id: &str| json!(secrets.get(id).map_or("", String::as_str));
    let own: [(&str, Kind, Value); 6] = [
        ("AdminPassword", Kind::Text, secret(ADMIN)),
        ("ServerPassword", Kind::Text, secret(PASSWORD)),
        ("RESTAPIEnabled", Kind::Switch, true.into()),
        ("RESTAPIPort", Kind::Whole, facts.own.get(REST).cloned().unwrap_or(REST_PORT.into())),
        ("RCONEnabled", Kind::Switch, false.into()),
        ("LogFormatType", Kind::Name, "Text".into()),
    ];
    for (key, kind, value) in own {
        ini.set(key, kind, &value)?;
    }
    ini.save()?;

    let mut command = Command::new(program);
    command.current_dir(&install);
    if cfg!(unix) {
        // Its own files would be in the home folder
        let home = folder.join(PROFILE);
        fs::create_dir_all(&home)?;
        command.env("HOME", &home).env("XDG_DATA_HOME", home).env("LD_LIBRARY_PATH", install.join("linux64"));
    }
    command.arg("Pal").arg(format!("-port={}", moved.unwrap_or(facts.port)));
    if options::value(&saved.settings, options::COMMUNITY) == json!(true) {
        command.arg("-publiclobby");
    }
    let words = if facts.version.is_empty() { "palworld.starting" } else { "palworld.startingVersion" };
    Ok(Launch { command, says: vec![(ConsoleLineType::Info, WORDS.get(lang, words, &[("version", &facts.version)]))] })
}

/// Takes the passwords out of its settings again. They aren't in there but while it starts, so neither its backups
/// nor whoever looks through its files has them.
pub fn forget(folder: &Path) -> Result<()> {
    let Some(mut ini) = options::own_ini(folder, "en")? else { return Ok(()) };
    let keys = ["AdminPassword", "ServerPassword"];
    if keys.iter().any(|key| ini.raw(key).is_some_and(|own| !["", "\"\""].contains(&own))) {
        keys.iter().for_each(|key| ini.put(key, "\"\"".into()));
        ini.save()?;
    }
    Ok(())
}
