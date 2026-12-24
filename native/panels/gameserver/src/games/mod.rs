//! The games, and what a server of each needs.
mod minecraft;

use std::{
    collections::{BTreeMap, HashSet},
    fmt,
    path::{Path, PathBuf},
    pin::Pin,
    process::Command,
};

use anyhow::{Result, anyhow};
use paper::{ConsoleLineType, PackageState, panel::Packages};
use serde_json::{Map, Value};

use crate::{
    WORDS,
    list::Saved,
    words::{Choice, Facts, Moved, Setup, Step},
};

pub type Pending<T> = Pin<Box<dyn Future<Output = Result<T>> + Send>>;
/// Where the services in the manifest are, by name.
pub type Endpoints = BTreeMap<String, String>;

pub struct Game {
    pub id: &'static str,
    pub name: &'static str,
    /// A Material Symbol.
    pub symbol: &'static str,
    pub banner: &'static [u8],
    pub icon: &'static [u8],
    /// `None` for one that this version only lists.
    pub runs: Option<&'static dyn Runs>,
}

/// What its maker requires before a server runs.
pub struct Agreement {
    pub name: &'static str,
    pub holder: &'static str,
    pub url: &'static str,
}

/// What can run a game's servers. `setup.about.<id>` says what it's like.
pub struct Software {
    pub id: &'static str,
    pub name: &'static str,
    pub icon: Icon,
    pub recommended: bool,
}

pub enum Icon {
    /// A Material Symbol.
    Symbol(&'static str),
    Picture(&'static [u8]),
    /// A picture in one color, which is that of the text around it.
    Shape(&'static [u8]),
}

/// Of a game, as its software names them.
#[derive(Clone, Debug, PartialEq)]
pub struct Version {
    pub id: String,
    /// It isn't quite ready.
    pub early: bool,
}

/// Setting a server up.
pub struct Job {
    pub choice: Choice,
    /// The server's own.
    pub folder: PathBuf,
    pub endpoints: Endpoints,
    pub packages: Packages,
    pub lang: String,
    pub news: Told,
}

/// Hears how something goes.
pub type Told = Box<dyn Fn(Setup) + Send + Sync>;

/// Java, once it's here.
pub async fn get_java(packages: &Packages, name: &str, version: u32, lang: &str, news: &(dyn Fn(Setup) + Send + Sync)) -> Result<PathBuf> {
    let going = |state| {
        let share = if let PackageState::Getting { bytes, of } = state { share(bytes, of) } else { None };
        news(Setup::Going { step: Step::Java { version }, share });
    };
    packages.get(name, lang, going).await.map_err(|why| anyhow!(WORDS.get(lang, "launch.noJava", &[("version", &version), ("error", &why)])))
}

/// Out of 100.
pub fn share(bytes: u64, of: Option<u64>) -> Option<u8> {
    of.filter(|of| *of > 0).map(|of| (bytes.saturating_mul(100) / of).min(100) as u8)
}

/// Why a server can't start yet: something it runs on isn't here.
#[derive(Debug)]
pub struct Lacks {
    pub package: String,
    pub java: u32,
}

impl fmt::Display for Lacks {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} isn't here", self.package)
    }
}

impl std::error::Error for Lacks {}

/// How to start a server.
pub struct Launch {
    pub command: Command,
    /// What the console says about it, a warning first if there's one.
    pub says: Vec<(ConsoleLineType, String)>,
}

/// What a line of a server's output means.
#[derive(Debug, PartialEq)]
pub enum Said {
    Nothing,
    /// Players can join.
    Ready,
    Stopping,
    Joined(String),
    Left(String),
    /// The answer to `Runs::WHO`. The names only when the line has them.
    Players {
        most: u32,
        names: Option<Vec<String>>,
    },
    Saved,
    Crashed,
}

/// What's particular to one game's servers. `folder` is the server's own.
pub trait Runs: Sync {
    /// The first is what most people want.
    fn software(&self) -> &'static [Software];
    /// Those that can be installed, the newest first.
    fn versions(&self, software: &str, endpoints: &Endpoints) -> Pending<Vec<Version>>;
    /// Returns what's different in its settings.
    fn install(&self, job: Job) -> Pending<Map<String, Value>>;
    /// Gives one that was just installed for the first time a port that isn't one of these, and
    /// returns settings that fit this computer.
    fn settle(&self, folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>>;
    fn agreement(&self) -> Option<Agreement>;
    fn agree(&self, folder: &Path) -> Result<()>;
    /// The icon comes as the picture itself.
    fn facts(&self, saved: &Saved, folder: &Path, lang: &str) -> Result<(Facts, Option<Vec<u8>>)>;
    /// `moved` is the port to use when its own is taken. Fails with `Lacks` until that's here.
    fn launch(&self, saved: &Saved, facts: &Facts, folder: &Path, moved: Option<u16>, lang: &str) -> Result<Launch>;
    /// The run is over. It may have written down the port it moved to.
    fn over(&self, folder: &Path, moved: Moved) -> Result<()>;
    fn read(&self, line: &str) -> Said;
    fn kind(&self, line: &str) -> ConsoleLineType;
    /// The commands that stop it, save its world, and ask who's on.
    fn stop(&self) -> &'static str;
    fn save(&self) -> &'static str;
    fn who(&self) -> &'static str;
}

macro_rules! game {
    ($id:literal, $name:literal, $symbol:literal, $runs:expr) => {
        Game {
            id: $id,
            name: $name,
            symbol: $symbol,
            banner: include_bytes!(concat!("../../art/", $id, "/banner.webp")),
            icon: include_bytes!(concat!("../../art/", $id, "/icon.webp")),
            runs: $runs,
        }
    };
}

static GAMES: [Game; 9] = [
    game!("minecraft", "Minecraft", "grass", Some(&minecraft::Minecraft)),
    game!("terraria", "Terraria", "landscape", None),
    game!("valheim", "Valheim", "forest", None),
    game!("factorio", "Factorio", "factory", None),
    game!("palworld", "Palworld", "pets", None),
    game!("rust", "Rust", "forest", None),
    game!("counter-strike-2", "Counter-Strike 2", "sports_esports", None),
    game!("team-fortress-2", "Team Fortress 2", "sports_esports", None),
    game!("garrys-mod", "Garry's Mod", "construction", None),
];

pub fn all() -> &'static [Game] {
    &GAMES
}

pub fn find(id: &str) -> Option<&'static Game> {
    GAMES.iter().find(|game| game.id == id)
}
