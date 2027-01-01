//! Palworld's servers, which Steam has. They read nothing that's typed, but have an API that listens on a port beside
//! the players' one, for whoever has the admin password.
//!
//! In the server's folder, `install` has what Steam got, `saved` its worlds and its settings, which the game looks for
//! in `install`, and `profile` what it would otherwise put in the home folder.
mod ini;
mod launch;
mod options;
mod output;
mod players;
mod rest;

use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    pin::Pin,
};

use anyhow::{Context, Result};
use paper::{ConsoleLineType, PaperRole};
use serde_json::{Map, Value};

use super::{
    Beside, Hosts, Icon, Its, Job, Keep, Launch, Listing, Pending, Players, Run, Runs, Said, Software, Steps, Tile,
    options::Field,
    release::FOLDER,
    steam::{self, App, BUILD, PUBLIC},
    talks::{Measures, Talk, of_player},
};
use crate::{
    WORDS,
    words::{Facts, Live, Moved, Player},
};

const PORT: u16 = 8211;
/// The setting that says where its API listens.
const REST: &str = "restPort";
const REST_PORT: u16 = 8212;
const PASSWORD: &str = "password";
const ADMIN: &str = "adminPassword";
/// What the game calls `Saved`.
const SAVED: &str = "saved";
/// The setting that has the version it said it is.
const VERSION: &str = "version";
/// The longest description.
const LONGEST: u32 = 256;
/// What it's measured by, as blocks have them.
const FPS: &str = "server-fps";
const DAYS: &str = "in-game-days";

pub static APP: App = App {
    id: 2_394_010,
    name: "Palworld",
    branch: PUBLIC,
    // What else there is to start it with only does that, and couldn't be stopped
    program: if cfg!(windows) { "Pal/Binaries/Win64/PalServer-Win64-Shipping-Cmd.exe" } else { "Pal/Binaries/Linux/PalServer-Linux-Shipping" },
};

/// The file of the world that it runs, which its own settings name. `None` before it has one.
fn level(folder: &Path) -> Result<Option<PathBuf>> {
    let saved = folder.join(SAVED);
    let path = saved.join(options::CONFIG).join("GameUserSettings.ini");
    let text = match fs::read_to_string(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        text => text.with_context(|| path.display().to_string())?,
    };
    let name = text.lines().find_map(|own| own.strip_prefix("DedicatedServerName=")).map(str::trim);
    let name = name.filter(|own| !own.is_empty() && own.bytes().all(|own| own.is_ascii_hexdigit()));
    Ok(name.map(|own| saved.join("SaveGames/0").join(own).join("Level.sav")).filter(|own| own.is_file()))
}

pub struct Palworld;

impl Runs for Palworld {
    fn software(&self) -> &'static [Software] {
        &[Software { id: "steam", name: "Steam", icon: Icon::Symbol("pets"), recommended: false, steps: Steps::Program }]
    }

    fn steam(&self) -> Option<&'static App> {
        Some(&APP)
    }

    fn hosts(&self) -> Option<Hosts> {
        let systems = &[("linux", "Linux"), ("windows", "Windows")];
        Some(Hosts { server: "palworld.server", systems, processors: &["x86_64"], processor: "hosts.processor", on_a_mac: true })
    }

    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        steam::install(&APP, job)
    }

    fn managed(&self) -> &'static [&'static str] {
        &[FOLDER]
    }

    fn first(&self, _folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        let port = (PORT..).step_by(2).find(|port| !taken.contains(port) && !taken.contains(&(port + 1))).unwrap_or(PORT);
        Ok(Map::from_iter([("port".into(), port.into()), (REST.into(), (port + 1).into())]))
    }

    fn beside(&self) -> &'static [Beside] {
        &[Beside { id: REST, usual: REST_PORT, udp: false, private: true, label: "palworld.restPort" }]
    }

    fn makes_up(&self) -> &'static [&'static str] {
        &[ADMIN]
    }

    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let all = options::read(its.saved, its.folder)?;
        let whole = |id: &str| all[id].as_u64();
        let description = its.saved.held(options::DESCRIPTION).unwrap_or(&all[options::DESCRIPTION]);
        let facts = Facts {
            software: "Steam".into(),
            version: its.saved.text(VERSION).into(),
            build: steam::installed(&APP, its.folder)?.map_or_else(|| its.saved.text(BUILD).into(), |own| own.build),
            port: whole("port").and_then(|port| u16::try_from(port).ok()).unwrap_or(PORT),
            message: description.as_str().unwrap_or_default().into(),
            agreed: true,
            most: whole("ServerPlayerMaxNum").and_then(|own| u32::try_from(own).ok()),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn listing(&self) -> Option<Listing> {
        let (option, words) = (options::DESCRIPTION, "palworld.description");
        Some(Listing { option, words, lines: 1, longest: LONGEST, formats: &[], colors: Vec::new(), default_color: String::new(), icon: None })
    }

    fn is_udp(&self) -> bool {
        true
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(its, facts, moved)
    }

    /// It only reads its settings when it starts, and writes them with the passwords when it ends.
    fn ready(&self, folder: &Path) -> Result<()> {
        launch::forget(folder)
    }

    fn over(&self, folder: &Path, _moved: Option<Moved>) -> Result<()> {
        launch::forget(folder)
    }

    fn talks(&self, its: &Its, live: &Live, talk: Talk) -> Option<Pin<Box<dyn Future<Output = ()> + Send>>> {
        let at = rest::At {
            port: live.own.get(REST).and_then(Value::as_u64).and_then(|own| u16::try_from(own).ok()).unwrap_or(REST_PORT),
            password: its.secrets.get(ADMIN).cloned().unwrap_or_default(),
            folder: its.folder.into(),
            lang: its.lang.into(),
        };
        Some(Box::pin(rest::talk(at, talk)))
    }

    fn measures(&self) -> Option<&'static dyn Measures> {
        Some(&Palworld)
    }

    fn program(&self) -> &'static str {
        APP.program
    }

    fn read(&self, line: &str) -> Said {
        output::hear(line, &[])
    }

    fn hear(&self, line: &str, run: &mut Run) -> Said {
        output::hear(line, &run.live.players)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    fn stopping(&self) -> u32 {
        120
    }

    fn stop(&self) -> &'static str {
        rest::STOP
    }

    fn save(&self) -> &'static str {
        rest::SAVE
    }

    fn tell(&self, words: &str) -> Result<String, &'static str> {
        Ok(format!("{} {words}", rest::ANNOUNCE))
    }

    fn typed(&self, _typed: &str) -> Result<String, &'static str> {
        Err("palworld.noConsole")
    }

    fn broadcasts(&self) -> bool {
        true
    }

    fn placeholder(&self) -> &'static str {
        "server.message"
    }

    /// What it writes takes the place of the old file at once, and it goes on saving by itself.
    fn pause(&self) -> &'static [&'static str] {
        &[rest::SAVE]
    }

    fn rewrites(&self, its: &Its) -> Vec<PathBuf> {
        level(its.folder).ok().flatten().into_iter().collect()
    }

    fn logs(&self, _version: &str) -> Option<(&'static str, &'static str)> {
        Some(("logs", ""))
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        &[]
    }

    fn kept(&self, runs: bool) -> Vec<Keep> {
        let mut all = vec![(FOLDER, false, "palworld.managed")];
        if runs {
            all.push((options::FILE, true, "palworld.secretFile"));
            all.extend([SAVED, launch::PROFILE, players::BOOK.file].map(|own| (own, false, "palworld.stopFirst")));
        }
        all
    }

    fn players(&self) -> &'static dyn Players {
        &players::Palworld
    }

    fn fields(&self, _software: &str, _version: &str) -> Vec<Field> {
        options::fields()
    }

    fn check(&self, its: &Its, all: &Map<String, Value>) -> Result<()> {
        options::check(its, all)
    }

    fn options(&self, saved: &crate::list::Saved, folder: &Path, _moved: Option<Moved>) -> Result<Map<String, Value>> {
        options::read(saved, folder)
    }

    fn set(&self, saved: &mut crate::list::Saved, folder: &Path, changes: &Map<String, Value>) -> Result<()> {
        options::set(saved, folder, changes)
    }
}

impl Measures for Palworld {
    fn tiles(&self, now: &Value, lang: &str) -> [(Tile, Option<PaperRole>); 2] {
        let of = |id: &str| now.get(id).and_then(Value::as_f64).unwrap_or_default();
        // It aims for 60, and players notice when it's less than half of that
        let fps = of(FPS);
        let role = if fps >= 50. {
            PaperRole::Success
        } else if fps >= 30. {
            PaperRole::Warning
        } else {
            PaperRole::Danger
        };
        let tile = |icon, words: &str, value: f64| Tile { icon, label: WORDS.get(lang, words, &[]), value: value.round().to_string() };
        [(tile("speed", "palworld.serverFps", fps), Some(role)), (tile("wb_sunny", "palworld.inGameDays", of(DAYS)), None)]
    }

    fn playing(&self, player: &Player, now: &Value, lang: &str) -> String {
        let level = level_of(player, now).unwrap_or_default();
        WORDS.get(lang, "players.palworld.playing", &[("level", &level)])
    }

    fn rows(&self, player: &Player, now: &Value, lang: &str) -> Vec<[String; 2]> {
        let say = |words: &str| WORDS.get(lang, &format!("players.palworld.{words}"), &[]);
        let ping = of_player(player, now).and_then(|own| own.get("ping")?.as_f64());
        let level = level_of(player, now).map(|own| [say("level"), own.to_string()]);
        level.into_iter().chain(ping.map(|own| [say("ping"), format!("{} ms", own.round())])).collect()
    }
}

/// Theirs now, or when they were last on.
fn level_of(player: &Player, now: &Value) -> Option<f64> {
    of_player(player, now).and_then(|own| own.get("level")).or(player.own.get("level")).and_then(Value::as_f64)
}
