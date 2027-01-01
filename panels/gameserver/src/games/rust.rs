//! Rust's servers, which Steam has. They read nothing that's typed, but take commands on a line of their own beside the
//! players' port, for whoever has its password.
//!
//! In the server's folder, `install` has what Steam got, `server` its worlds, saves and lists, which the game looks for
//! in `install`, and `profile` what it would otherwise put in the home folder.
mod launch;
mod options;
mod output;
mod players;
mod rcon;
mod terrain;

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    pin::Pin,
};

use anyhow::Result;
use paper::{ConsoleLineType, PaperRole, lang::grouped};
use serde_json::{Map, Value};

use super::{
    Beside, Hosts, Icon, Its, Job, Keep, Launch, Pending, Players, Runs, Said, Software, Steps, Terrain, Tile,
    options::Field,
    release::FOLDER,
    steam::{self, App, BUILD, PUBLIC},
    talks::{Measures, Talk, of_player},
};
use crate::{
    WORDS,
    window::lasted,
    words::{Facts, Live, Moved, Player},
};

const PORT: u16 = 28015;
/// The settings that say where else it listens: for its commands, its line in the game's list, and the app for phones.
const RCON: &str = "rconPort";
const QUERY: &str = "queryPort";
const APP_PORT: &str = "appPort";
const PASSWORD: &str = "rconPassword";
/// What the game calls it too, and the folder in there that it keeps this server's things in.
const SERVER: &str = "server";
const IDENTITY: &str = "paperboard";
/// The setting that has the version it said it is.
const VERSION: &str = "version";
/// What it's measured by, as blocks have them.
const FPS: &str = "server-fps";
const ENTITIES: &str = "entities";

const BESIDE: [Beside; 3] = [
    Beside { id: RCON, usual: 28016, udp: false, private: true, label: "rust.ports.rcon" },
    Beside { id: QUERY, usual: 28017, udp: true, private: false, label: "rust.ports.query" },
    Beside { id: APP_PORT, usual: 28082, udp: false, private: false, label: "rust.ports.app" },
];

pub static APP: App = App { id: 258_550, name: "Rust", branch: PUBLIC, program: if cfg!(windows) { "RustDedicated.exe" } else { "RustDedicated" } };

pub struct Rust;

impl Runs for Rust {
    fn software(&self) -> &'static [Software] {
        &[Software { id: "steam", name: "Steam", icon: Icon::Symbol("forest"), recommended: false, steps: Steps::Program }]
    }

    fn steam(&self) -> Option<&'static App> {
        Some(&APP)
    }

    fn hosts(&self) -> Option<Hosts> {
        let systems = &[("linux", "Linux"), ("windows", "Windows")];
        Some(Hosts { server: "rust.server", systems, processors: &["x86_64"], processor: "hosts.processor", on_a_mac: true })
    }

    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        steam::install(&APP, job)
    }

    fn managed(&self) -> &'static [&'static str] {
        &[FOLDER]
    }

    fn first(&self, _folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        let all = [("port", PORT)].into_iter().chain(BESIDE.map(|own| (own.id, own.usual)));
        // All of them as many further on
        let is_free = |by: &u16| all.clone().all(|(_, usual)| !taken.contains(&(usual + by)));
        let by = (0..1000).step_by(3).find(is_free).unwrap_or_default();
        Ok(all.clone().map(|(id, usual)| (id.into(), (usual + by).into())).chain([(options::SEED.into(), terrain::seed()?)]).collect())
    }

    fn beside(&self) -> &'static [Beside] {
        &BESIDE
    }

    fn makes_up(&self) -> &'static [&'static str] {
        &[PASSWORD]
    }

    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let of = |id: &str| options::value(&its.saved.settings, id);
        // A running one says this at once
        let held = its.saved.held(options::DESCRIPTION).cloned();
        let facts = Facts {
            software: "Steam".into(),
            version: its.saved.text(VERSION).into(),
            build: steam::installed(&APP, its.folder)?.map_or_else(|| its.saved.text(BUILD).into(), |own| own.build),
            port: of("port").as_u64().and_then(|own| u16::try_from(own).ok()).unwrap_or(PORT),
            message: held.unwrap_or_else(|| of(options::DESCRIPTION)).as_str().unwrap_or_default().into(),
            agreed: true,
            most: of("maxplayers").as_u64().and_then(|own| u32::try_from(own).ok()),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn no_message(&self) -> Option<&'static str> {
        Some("rust.noDescription")
    }

    fn is_udp(&self) -> bool {
        true
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(its, facts, moved)
    }

    fn over(&self, _folder: &Path, _moved: Option<Moved>) -> Result<()> {
        Ok(())
    }

    fn talks(&self, its: &Its, live: &Live, talk: Talk) -> Option<Pin<Box<dyn Future<Output = ()> + Send>>> {
        let at = rcon::At {
            port: live.own.get(RCON).and_then(Value::as_u64).and_then(|own| u16::try_from(own).ok()).unwrap_or(BESIDE[0].usual),
            password: its.secrets.get(PASSWORD).cloned().unwrap_or_default(),
            folder: its.folder.into(),
            lang: its.lang.into(),
            version: its.saved.text(VERSION).into(),
        };
        Some(Box::pin(rcon::talk(at, talk)))
    }

    fn measures(&self) -> Option<&'static dyn Measures> {
        Some(&Rust)
    }

    fn program(&self) -> &'static str {
        APP.program
    }

    fn read(&self, line: &str) -> Said {
        output::hear(line)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    fn stopping(&self) -> u32 {
        120
    }

    fn stop(&self) -> &'static str {
        rcon::STOP
    }

    fn save(&self) -> &'static str {
        rcon::SAVE
    }

    fn tell(&self, words: &str) -> Result<String, &'static str> {
        Ok(format!("{} {words}", rcon::SAY))
    }

    fn typed(&self, typed: &str) -> Result<String, &'static str> {
        // Someone may write it as in other games
        let typed = typed.strip_prefix(rcon::TYPED).unwrap_or(typed);
        let first = typed.split_whitespace().next().unwrap_or_default().to_lowercase();
        let own = first.strip_prefix("global.").unwrap_or(&first);
        if [rcon::STOP, "restart", "rcon.password"].contains(&own) {
            return Err("rust.reservedCommand");
        }
        Ok(format!("{}{typed}", rcon::TYPED))
    }

    fn placeholder(&self) -> &'static str {
        "server.command"
    }

    /// It writes its world over the old one, and something of its players at any time.
    fn pause(&self) -> &'static [&'static str] {
        &[rcon::SAVE]
    }

    fn rewrites(&self, its: &Its) -> Vec<PathBuf> {
        let all = fs::read_dir(its.folder.join(SERVER).join(IDENTITY)).into_iter().flatten().flatten().map(|own| own.path());
        let written =
            |own: &PathBuf| own.file_name().and_then(|own| own.to_str()).is_some_and(|own| [".db", ".sav", ".navmesh"].iter().any(|kind| own.contains(kind)));
        let mut all: Vec<PathBuf> = all.filter(written).collect();
        all.sort();
        all
    }

    fn logs(&self, _version: &str) -> Option<(&'static str, &'static str)> {
        Some(("logs", ""))
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        &[]
    }

    fn kept(&self, runs: bool) -> Vec<Keep> {
        let mut all = vec![(FOLDER, false, "rust.managed")];
        if runs {
            all.extend([SERVER, launch::PROFILE, players::BOOK.file].map(|own| (own, false, "rust.stopFirst")));
        }
        all
    }

    fn players(&self) -> &'static dyn Players {
        &players::Rust
    }

    fn terrain(&self) -> Option<&'static dyn Terrain> {
        Some(&terrain::Rust)
    }

    fn fields(&self, _software: &str, _version: &str) -> Vec<Field> {
        options::fields()
    }

    fn check(&self, its: &Its, all: &Map<String, Value>) -> Result<()> {
        options::check(its, all)
    }

    fn commands(&self, _version: &str, id: &str, all: &Map<String, Value>) -> Vec<String> {
        options::command(id, all).into_iter().collect()
    }
}

impl Measures for Rust {
    fn tiles(&self, now: &Value, lang: &str) -> [(Tile, Option<PaperRole>); 2] {
        let fps = now.get(FPS).and_then(Value::as_f64).unwrap_or_default();
        let role = if fps >= 30. {
            PaperRole::Success
        } else if fps >= 15. {
            PaperRole::Warning
        } else {
            PaperRole::Danger
        };
        let tile = |icon, words: &str, value| Tile { icon, label: WORDS.get(lang, words, &[]), value };
        let entities = now.get(ENTITIES).and_then(Value::as_u64).unwrap_or_default();
        [(tile("speed", "rust.serverFps", fps.round().to_string()), Some(role)), (tile("deployed_code", "rust.entities", grouped(lang, entities)), None)]
    }

    fn playing(&self, player: &Player, now: &Value, lang: &str) -> String {
        match of_player(player, now).and_then(|own| own.get("connected")?.as_f64()) {
            Some(own) => WORDS.get(lang, "players.rust.playingFor", &[("time", &lasted(lang, own as u64))]),
            None => WORDS.get(lang, "players.playing", &[]),
        }
    }

    fn rows(&self, player: &Player, now: &Value, lang: &str) -> Vec<[String; 2]> {
        let ping = of_player(player, now).and_then(|own| own.get("ping")?.as_f64());
        ping.map(|own| [WORDS.get(lang, "players.rust.ping", &[]), format!("{} ms", own.round())]).into_iter().collect()
    }
}
