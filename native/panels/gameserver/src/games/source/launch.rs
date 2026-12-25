//! How a server is started.
use std::{env, fs, path::Path, process::Command};

use anyhow::{Result, bail};
use paper::ConsoleLineType;
use serde_json::{Map, Value};

use super::{
    Source, files,
    options::{self, MAP, PASSWORD, RCON, TOKEN},
    steam,
};
use crate::{
    WORDS,
    games::{Its, Lacks, Launch, keep_private, options::text, release::FOLDER},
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
    let own = (source.starts)(its, &source.game(folder))?;
    files::link(source, folder, lang)?;
    files::write_settings(source, folder, &all)?;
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
        let libraries = env::join_paths(source.libraries.iter().map(|own| install.join(own)))?;
        command.env("LD_LIBRARY_PATH", libraries).env("HOME", &home).env("XDG_DATA_HOME", &home).env("TERM", "xterm-256color");
    }
    let port = moved.unwrap_or(facts.port).to_string();
    command.args(["-game", source.folder, "-console", "-ip", "0.0.0.0", "-port", &port, "-nohltv", "+maxplayers", &text(&all["maxplayers"])]);
    command.args(["+sv_lan", if all["internet"] == false { "1" } else { "0" }, "+exec", files::SECRETS]);
    command.args(own).args(["+map", &text(&all[MAP])]);
    let words = if facts.build.is_empty() { "source.starting" } else { "source.startingBuild" };
    let starting = WORDS.get(lang, words, &[("game", &source.app.name), ("build", &facts.build)]);
    Ok(Launch { command, says: vec![(ConsoleLineType::Info, starting)] })
}

/// The collection that a link or a number is.
fn collection(typed: &str) -> Option<&str> {
    let typed = typed.trim();
    let own = match typed.split_once("://") {
        Some(("http" | "https", address)) => {
            let (page, asked) = address.split_once('#').map_or(address, |(own, _)| own).split_once('?')?;
            let page = page.strip_suffix('/').unwrap_or(page);
            if !matches!(page, "steamcommunity.com/sharedfiles/filedetails" | "steamcommunity.com/workshop/filedetails") {
                return None;
            }
            asked.split('&').find_map(|own| own.strip_prefix("id="))?
        }
        _ => typed,
    };
    ((1..=20).contains(&own.len()) && own.bytes().all(|own| own.is_ascii_digit()) && !own.starts_with('0')).then_some(own)
}

/// Fails with what only one of these games refuses.
pub fn is_right(source: &Source, its: &Its, all: &Map<String, Value>) -> Result<()> {
    let own = |id: &str| all.get(id).and_then(Value::as_str).unwrap_or_default().trim();
    let is_mode = |mode: &str| !mode.is_empty() && mode.bytes().all(|own| own.is_ascii_lowercase() || own.is_ascii_digit() || b"_-".contains(&own));
    if source.app.id == super::GARRYS_MOD.app.id && !is_mode(own("gamemode")) {
        bail!(WORDS.get(its.lang, "source.gameModeInvalid", &[]));
    }
    if !own(COLLECTION).is_empty() && collection(own(COLLECTION)).is_none() {
        bail!(WORDS.get(its.lang, "source.collectionInvalid", &[]));
    }
    Ok(())
}

pub fn garrys_mod(its: &Its, game: &Path) -> Result<Vec<String>> {
    let all = super::GARRYS_MOD.set_in(&its.saved.settings);
    let (mode, typed) = (text(&all["gamemode"]), text(&all[COLLECTION]));
    let wanted = collection(&typed);
    // One of the collection's is there once the server got that
    let adds = files::folders_in(&game.join("addons"))?;
    if wanted.is_none() && !adds.iter().map(|own| own.as_path()).chain([game]).any(|own| own.join("gamemodes").join(&mode).is_dir()) {
        bail!(WORDS.get(its.lang, "source.noGameMode", &[("mode", &mode)]));
    }
    let wanted = wanted.map(|own| ["+host_workshop_collection".into(), own.into()]);
    Ok(["+gamemode".into(), mode].into_iter().chain(wanted.into_iter().flatten()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_collection_is_a_link_or_its_number() {
        for own in [
            "2852434201",
            "https://steamcommunity.com/sharedfiles/filedetails/?id=2852434201",
            "http://steamcommunity.com/workshop/filedetails/?l=en&id=2852434201&x=1#x",
        ] {
            assert_eq!(collection(own), Some("2852434201"), "{own}");
        }
        for own in ["", "0", "abc", "https://example.com/?id=5", "https://steamcommunity.com/id/someone", "5; quit"] {
            assert_eq!(collection(own), None, "{own}");
        }
    }
}
