//! The servers of Valve's Source games, which Steam has. What sets one game apart from the others is what a `Source` says.
//!
//! In the server's folder, `install` has what Steam got. The rest is the owner's, and is linked into there: the logs, and
//! what the game keeps of its own. `players.json` and `bans.json` are the panel's.
mod files;
mod launch;
mod maps;
mod options;
mod output;
mod people;
mod players;
mod vpk;

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use anyhow::Result;
use paper::ConsoleLineType;
use serde_json::{Map, Value};

use self::people::Game;
use super::{
    Hosts, Icon, Its, Job, Keep, Launch, Levels, Pending, Players, Run, Runs, Said, Software, Tile,
    options::Field,
    release::FOLDER,
    steam::{self, App, BUILD},
};
use crate::{
    WORDS,
    words::{Facts, Live, Moved},
};

/// The words that all of these have, among those of the players and of the options.
const FAMILY: &str = "source";
const PORT: u16 = 27015;
/// The setting that has the version it said it is.
const VERSION: &str = "version";
/// How wide and high the terminal is that one runs in. It would break lines that are longer.
const TERMINAL: (u16, u16) = (500, 40);

/// How a game writes someone's account.
#[derive(Clone, Copy, PartialEq)]
enum Ids {
    /// Such as `STEAM_0:1:7`.
    Second,
}

impl Ids {
    /// Whether this is someone's, and not what the game calls a bot or its own console.
    fn is(self, id: &str) -> bool {
        let is_number = |own: &str| (1..=10).contains(&own.len()) && own.bytes().all(|own| own.is_ascii_digit());
        match self {
            Self::Second => {
                let parts = id.strip_prefix("STEAM_").map(|own| own.split(':').collect::<Vec<_>>());
                matches!(parts.as_deref(), Some(["0" | "1" | "2" | "3" | "4" | "5", "0" | "1", own]) if is_number(own))
            }
        }
    }
}

/// Where a game has pictures of its maps, with `{map}` for the name of one.
struct Pictures {
    /// In this archive.
    archive: &'static str,
    path: &'static str,
    /// And beside it, for a map that someone added.
    loose: &'static str,
}

/// What sets the servers of one game apart.
pub struct Source {
    app: App,
    hosts: Hosts,
    /// The folder with the game itself, in what Steam gets.
    folder: &'static str,
    /// Where its libraries are.
    libraries: &'static [&'static str],
    ids: Ids,
    fields: fn() -> Vec<Field>,
    /// The options that a running server takes at once, and has in its `server.cfg`.
    variables: &'static [&'static str],
    /// What the game keeps in its folder that's the owner's: folders, and a database.
    folders: &'static [&'static str],
    database: Option<&'static str>,
    /// Where someone's own maps can be too, beside those of the game: in each folder of these.
    adds: &'static [&'static str],
    /// The setting that says how it's played.
    mode: &'static str,
    pictures: Option<&'static Pictures>,
    kept: &'static [Keep],
    /// What only this game is started with. Fails with why it can't start like that.
    starts: fn(&Its, &Path) -> Result<Vec<String>>,
}

pub static GARRYS_MOD: Source = Source {
    app: App { id: 4020, name: "Garry's Mod", branch: "x86-64", program: if cfg!(windows) { "srcds_win64.exe" } else { "bin/linux64/srcds" } },
    hosts: Hosts { server: "source.garrysMod", systems: &[("linux", "Linux"), ("windows", "Windows")], processors: &["x86_64"], processor: "hosts.processor" },
    folder: "garrysmod",
    libraries: &["bin/linux64", "linux64", ""],
    ids: Ids::Second,
    fields: options::garrys_mod,
    variables: &["hostname", "sbox_noclip", "sbox_godmode", "sbox_playershurtplayers", "sbox_weapons", "sbox_maxprops"],
    folders: &["addons", "data"],
    database: Some("sv.db"),
    adds: &["custom", "addons"],
    mode: "gamemode",
    pictures: Some(&Pictures { archive: "garrysmod_dir.vpk", path: "maps/thumb/{map}.png", loose: "maps/thumb/{map}.png" }),
    kept: &[("install/garrysmod/cfg/paperboard_secrets.cfg", true, "source.passwordsFile"), (FOLDER, false, "source.managed")],
    starts: launch::garrys_mod,
};

impl Source {
    /// The folder with the game itself.
    fn game(&self, folder: &Path) -> PathBuf {
        folder.join(FOLDER).join(self.folder)
    }
}

impl Runs for Source {
    fn family(&self) -> Option<&'static str> {
        Some(FAMILY)
    }

    fn software(&self) -> &'static [Software] {
        &[Software { id: "steam", name: "Steam", icon: Icon::Symbol("sports_esports"), recommended: false, installer: false }]
    }

    fn steam(&self) -> Option<&'static App> {
        ALL.iter().find(|own| own.app.id == self.app.id).map(|own| &own.app)
    }

    fn hosts(&self) -> Option<Hosts> {
        let Hosts { server, systems, processors, processor } = self.hosts;
        Some(Hosts { server, systems, processors, processor })
    }

    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        steam::install(self.steam().expect("it's one of them"), job)
    }

    fn managed(&self) -> &'static [&'static str] {
        &[FOLDER]
    }

    fn first(&self, _folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        let port = (PORT..).find(|port| !taken.contains(port)).unwrap_or(PORT);
        Ok(Map::from_iter([("port".into(), port.into())]))
    }

    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let all = self.set_in(&its.saved.settings);
        let text = |id: &str| all[id].as_str().unwrap_or_default().to_string();
        let facts = Facts {
            software: "Steam".into(),
            version: its.saved.text(VERSION).into(),
            build: steam::installed(&self.app, its.folder)?.map_or_else(|| its.saved.text(BUILD).into(), |own| own.build),
            port: all["port"].as_u64().and_then(|port| u16::try_from(port).ok()).unwrap_or(PORT),
            world: text("map"),
            agreed: true,
            most: all["maxplayers"].as_u64().and_then(|most| u32::try_from(most).ok()),
            own: Map::from_iter([("mode".into(), text(self.mode).into())]),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn tiles(&self, facts: &Facts, lang: &str) -> [Tile; 2] {
        self.tiles_now(facts, &Live::default(), lang)
    }

    fn tiles_now(&self, facts: &Facts, live: &Live, lang: &str) -> [Tile; 2] {
        let bots = Game::of(live).here().filter(|own| own.is_bot()).count();
        let mode = facts.own.get("mode").and_then(Value::as_str).unwrap_or_default();
        [
            Tile { icon: "smart_toy", label: WORDS.get(lang, "source.bots", &[]), value: bots.to_string() },
            Tile { icon: "sports_esports", label: WORDS.get(lang, "source.gameMode", &[]), value: options::as_words(mode) },
        ]
    }

    fn is_udp(&self) -> bool {
        true
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(self, its, facts, moved)
    }

    fn terminal(&self) -> Option<(u16, u16)> {
        Some(TERMINAL)
    }

    fn over(&self, folder: &Path, _moved: Option<Moved>) -> Result<()> {
        files::take_away(&self.game(folder))
    }

    fn ends(&self, its: &Its, live: &mut Live) -> Result<()> {
        let game = Game::of(live);
        files::hide_password(&self.game(its.folder), &game.log)?;
        people::everyone_left(its.folder, live)
    }

    fn program(&self) -> &'static str {
        self.app.program
    }

    fn read(&self, _line: &str) -> Said {
        Said::Nothing
    }

    fn hear(&self, line: &str, run: &mut Run) -> Said {
        output::hear(self, line, run)
    }

    fn shown(&self, line: &str) -> Option<String> {
        output::shown(line)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    fn pass(&self, folder: &Path, line: &str) -> Result<String> {
        files::pass(&self.game(folder), line)
    }

    fn stopping(&self) -> u32 {
        30
    }

    fn stop(&self) -> &'static str {
        "quit"
    }

    fn who(&self) -> &'static str {
        "status"
    }

    fn tell(&self, words: &str) -> Result<String, &'static str> {
        if options::is_plain(words) { Ok(format!("say {words}")) } else { Err("source.chatNoQuotes") }
    }

    fn placeholder(&self) -> &'static str {
        "server.command"
    }

    fn rewrites(&self, its: &Its) -> Vec<PathBuf> {
        files::changing(self, its.folder)
    }

    fn logs(&self) -> Option<(&'static str, &'static str)> {
        Some((files::LOGS, ""))
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        &[]
    }

    fn kept(&self, _runs: bool) -> Vec<Keep> {
        self.kept.to_vec()
    }

    fn players(&self) -> &'static dyn Players {
        ALL.into_iter().find(|own| own.app.id == self.app.id).expect("it's one of them")
    }

    fn levels(&self) -> Option<&'static dyn Levels> {
        ALL.into_iter().find(|own| own.app.id == self.app.id).map(|own| own as &dyn Levels)
    }

    fn fields(&self, _version: &str) -> Vec<Field> {
        (self.fields)()
    }

    fn check(&self, its: &Its, all: &Map<String, Value>) -> Result<()> {
        options::check(self, its, all)
    }

    fn commands(&self, id: &str, all: &Map<String, Value>) -> Vec<String> {
        options::commands(self, id, all)
    }

    fn rewrite(&self, its: &Its, all: &Map<String, Value>) -> Result<()> {
        files::write_settings(self, its.folder, all)
    }
}

static ALL: [&Source; 1] = [&GARRYS_MOD];
