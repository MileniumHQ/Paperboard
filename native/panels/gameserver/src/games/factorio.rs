//! Factorio's servers: the headless one, whose maps are its saves.
//!
//! In the server's folder, `install` has the release and `data` all that it writes. It takes commands where it runs,
//! and answers there.
mod launch;
mod options;
mod output;
mod players;
mod worlds;

use std::{collections::HashSet, path::Path};

use anyhow::Result;
use paper::ConsoleLineType;
use serde_json::{Map, Value, json};

use super::{
    Hosts, Icon, Its, Job, Keep, Launch, Pending, Players, Runs, Said, Software, Tile, Worlds,
    options::Field,
    release::{self, Release, Releases},
};
use crate::{
    WORDS,
    words::{Facts, Moved},
};

const PORT: u16 = 34197;
/// All that a server writes.
const DATA: &str = "data";

pub static RELEASES: Releases = Releases {
    software: "factorio",
    name: "Factorio",
    service: "factorio",
    all: &[Release {
        version: "2.1.25",
        path: "/get-download/2.1.25/headless/linux64",
        // As it's at factorio.com/download/sha256sums
        sha256: "78da2f5aa99e9e0af7586d6bf82c04aae91165d53036720dabb26e855688f3ae",
    }],
    root: "factorio",
    program: "bin/x64/factorio",
};

pub struct Factorio;

impl Runs for Factorio {
    fn software(&self) -> &'static [Software] {
        &[Software { id: "factorio", name: "Factorio", icon: Icon::Symbol("factory"), recommended: false, installer: false }]
    }

    fn releases(&self) -> Option<&'static Releases> {
        Some(&RELEASES)
    }

    fn hosts(&self) -> Option<Hosts> {
        Some(Hosts { server: "factorio.server", systems: &[("linux", "Linux")], processors: &["x86_64"], processor: "factorio.notArm" })
    }

    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        Box::pin(RELEASES.install(job))
    }

    fn managed(&self) -> &'static [&'static str] {
        &[release::FOLDER]
    }

    fn first(&self, _folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        let port = (PORT..).find(|port| !taken.contains(port)).unwrap_or(PORT);
        Ok(Map::from_iter([("port".into(), port.into())]))
    }

    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let set = |id: &str| options::value(&its.saved.settings, id);
        let whole = |id: &str| set(id).as_u64().unwrap_or_default();
        let facts = Facts {
            software: RELEASES.name.into(),
            version: its.saved.text("version").into(),
            port: u16::try_from(whole("port")).unwrap_or(PORT),
            message: set("name").as_str().unwrap_or_default().into(),
            world: worlds::active(its.folder, its.saved.text(worlds::OPTION))?,
            agreed: true,
            most: u32::try_from(whole("maxPlayers")).ok().filter(|most| *most > 0),
            own: Map::from_iter([
                ("password".into(), its.secrets.contains_key("password").into()),
                ("spaceAge".into(), worlds::has_space_age(its.folder)?.unwrap_or(set("spaceAge") == true).into()),
                ("whitelist".into(), set("whitelist")),
            ]),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn badge(&self, facts: &Facts) -> Option<&'static str> {
        Some(if facts.own.get("spaceAge") == Some(&json!(true)) { "factorio.spaceAge" } else { "factorio.baseGame" })
    }

    fn tiles(&self, facts: &Facts, lang: &str) -> [Tile; 2] {
        let say = |words: &str| WORDS.get(lang, words, &[]);
        let is_shut = facts.own.get("password") == Some(&json!(true));
        let world = if facts.world.is_empty() { "…".into() } else { facts.world.clone() };
        [
            Tile { icon: "public", label: say("server.world"), value: world },
            Tile {
                icon: if is_shut { "lock" } else { "lock_open" },
                label: say("factorio.password"),
                value: say(if is_shut { "factorio.on" } else { "factorio.off" }),
            },
        ]
    }

    fn is_udp(&self) -> bool {
        true
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(its, facts, moved)
    }

    fn over(&self, folder: &Path, _moved: Option<Moved>) -> Result<()> {
        launch::forget(folder)
    }

    fn program(&self) -> &'static str {
        "factorio"
    }

    fn read(&self, line: &str) -> Said {
        output::read(line)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    /// It saves its map first.
    fn stop(&self) -> &'static str {
        "/quit"
    }

    fn save(&self) -> &'static str {
        "/server-save"
    }

    fn who(&self) -> &'static str {
        "/players online"
    }

    fn logs(&self) -> Option<(&'static str, &'static str)> {
        Some((DATA, "factorio-current.log"))
    }

    fn tell(&self, words: &str) -> Result<String, &'static str> {
        if words.starts_with('/') { Err("factorio.noSlash") } else { Ok(words.into()) }
    }

    fn typed(&self, typed: &str) -> Result<String, &'static str> {
        // The one in the options is what the next start goes by
        let sets_password = typed.split_whitespace().take(3).eq(["/config", "set", "password"]);
        if sets_password { Err("factorio.reserved") } else { Ok(typed.into()) }
    }

    fn placeholder(&self) -> &'static str {
        "factorio.command"
    }

    /// A save takes the place of the one before all at once, so there's nothing to hold back.
    fn pause(&self) -> &'static [&'static str] {
        &["/server-save"]
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        // The game makes that anew
        &[launch::SETTINGS, launch::PLAYER_DATA]
    }

    fn kept(&self, runs: bool) -> Vec<Keep> {
        let mut all = vec![("data/.server-settings.json", true, "factorio.secretFile"), (release::FOLDER, false, "factorio.managed")];
        if runs {
            all.extend([("data/player-data.json", true, "factorio.secretWhileRunning"), ("", false, "factorio.stopFirst")]);
        }
        all
    }

    fn players(&self) -> &'static dyn Players {
        &players::Factorio
    }

    fn worlds(&self) -> Option<&'static dyn Worlds> {
        Some(&worlds::Factorio)
    }

    fn fields(&self, _version: &str) -> Vec<Field> {
        options::fields()
    }

    fn sets_while_running(&self) -> bool {
        false
    }
}
