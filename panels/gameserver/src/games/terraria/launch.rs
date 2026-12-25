//! How a server is started, and what's cleared away after it.
use std::{fs, io::ErrorKind, path::Path, process::Command};

use anyhow::{Context, Result};
use paper::{ConsoleLineType, panel::Panel};
use serde_json::{Map, Value, json};

use super::{
    options::{self, PASSWORD},
    players::BANNED,
    releases::{self, MODDED, lacks_xna},
    worlds,
};
use crate::{
    WORDS,
    games::{Its, Lacks, Launch, keep_private},
    words::{Facts, Runtime},
};

/// How a run is set, with its password. That's only there while it runs.
pub const CONFIG: &str = "serverconfig.txt";
/// Where tModLoader has its mods and their settings.
const MODS: &str = "tModLoader";

/// What the game reads. Whatever else someone wrote there stays.
fn config(folder: &Path, settings: &Map<String, Value>, password: &str, port: u16, was: &str) -> Result<String> {
    let at = |own: &str| folder.join(own).to_str().map(String::from).context("its folder has a name that can't be read");
    let own = options::fields().into_iter().map(|field| (field.id, options::line(&field.value(settings))));
    let world = options::line(&options::value(settings, worlds::OPTION));
    // The world comes first: until 1.4.5, naming it puts the difficulty of a new one back to Classic
    let mut all = vec![("world", at(&worlds::file_of(&world))?)];
    all.extend(own.filter(|(id, _)| ![worlds::OPTION, PASSWORD, "port"].contains(id)));
    all.extend([
        ("port", port.to_string()),
        ("worldpath", at(worlds::FOLDER)?),
        ("worldname", world),
        (PASSWORD, options::line(&json!(password))),
        ("upnp", "0".into()),
        // What it says is read here
        ("language", "en-US".into()),
        ("banlist", at(BANNED)?),
    ]);
    let is_own = |line: &str| line.split_once('=').is_some_and(|(id, _)| all.iter().any(|own| own.0 == id.trim().to_lowercase()));
    let kept = was.lines().filter(|line| !line.trim().is_empty() && !is_own(line)).map(String::from);
    Ok(kept.chain(all.iter().map(|(id, value)| format!("{id}={value}"))).map(|line| line + "\n").collect())
}

/// Nothing when there's none yet.
fn config_of(folder: &Path) -> Result<String> {
    match fs::read_to_string(folder.join(CONFIG)) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(String::new()),
        own => own.context(CONFIG),
    }
}

pub fn launch(its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
    let &Its { saved, folder, secrets, lang } = its;
    let is_modded = saved.choice().software == MODDED;
    let program = releases::program(folder, &saved.choice().software, &facts.version)?.ok_or(Lacks::Software)?;
    let within = program.parent().context("it's nowhere")?;
    let package = |own: Runtime| Panel::package(&own.package()).ok_or(Lacks::Runtime(own));
    worlds::prepare(folder, &facts.world, lang)?;

    let mut command;
    if is_modded {
        let runtime = package(Runtime::Dotnet(8))?.join("bin");
        let own = folder.join(MODS);
        fs::create_dir_all(own.join("Mods"))?;
        command = Command::new(runtime.join(if cfg!(windows) { "dotnet.exe" } else { "dotnet" }));
        command.arg(&program).args(["-server", "-nosteam", "-tmlsavedirectory"]).arg(own);
        // Never one that's installed on this computer
        command.env("DOTNET_ROOT", runtime).env("DOTNET_MULTILEVEL_LOOKUP", "0").env("DOTNET_CLI_TELEMETRY_OPTOUT", "1");
    } else {
        command = Command::new(&program);
        if lacks_xna() {
            for file in fs::read_dir(package(Runtime::Xna)?.join("bin"))? {
                let file = file?;
                fs::copy(file.path(), within.join(file.file_name()))?;
            }
        }
        if cfg!(unix) {
            command.env("LD_LIBRARY_PATH", within.join("lib64")).env("MONO_CONFIG", within.join("monoconfig"));
        }
    }
    // It has its own files in the home folder there, and in the documents on Windows
    if cfg!(unix) {
        let home = folder.join("profile");
        fs::create_dir_all(&home)?;
        command.env("HOME", &home).env("XDG_DATA_HOME", home);
    }
    let path = folder.join(CONFIG);
    let password = secrets.get(PASSWORD).map_or("", |own| own);
    keep_private(&path, &config(folder, &saved.settings, password, moved.unwrap_or(facts.port), &config_of(folder)?)?)?;
    command.arg("-config").arg(path).arg("-noupnp").current_dir(within);
    let starting = if is_modded { "terraria.startingModded" } else { "terraria.starting" };
    Ok(Launch { command, says: vec![(ConsoleLineType::Info, WORDS.get(lang, starting, &[("version", &facts.version)]))] })
}

/// Takes the password of a run off the disk.
pub fn forget(folder: &Path) -> Result<()> {
    let was = config_of(folder)?;
    let has_password = |line: &str| line.strip_prefix("password=").is_some_and(|own| !own.is_empty());
    if !was.lines().any(has_password) {
        return Ok(());
    }
    let lines = was.lines().map(|line| if has_password(line) { "password=\n".into() } else { format!("{line}\n") });
    Ok(keep_private(&folder.join(CONFIG), &lines.collect::<String>())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_is_set_with_all_that_was_there_and_leaves_no_password_behind() {
        let own = tempfile::tempdir().unwrap();
        let folder = own.path();
        let settings = Map::from_iter([("maxplayers".into(), json!(20)), ("secure".into(), json!(false)), ("seed".into(), json!("a\nport=1"))]);
        let was = "# ours\nMaxPlayers=3\nnpcstream=60\n";
        let text = config(folder, &settings, "secret", 7780, was).unwrap();
        let has = |line: &str| text.lines().filter(|own| *own == line).count() == 1;
        assert!(text.starts_with("# ours\nnpcstream=60\n"));
        assert!(
            ["maxplayers=20", "secure=0", "seed=a port=1", "port=7780", "password=secret", "journeypermission_godmode=2", "difficulty=0"].into_iter().all(has)
        );
        assert!(has(&format!("world={}", folder.join("worlds/World.wld").display())));
        assert!(!text.contains("MaxPlayers"));
        assert!(text.find("\nworld=") < text.find("\ndifficulty="), "or it's not heeded: {text}");

        forget(folder).unwrap();
        fs::write(folder.join(CONFIG), &text).unwrap();
        forget(folder).unwrap();
        assert_eq!(fs::read_to_string(folder.join(CONFIG)).unwrap(), text.replace("password=secret", "password="));
    }
}
