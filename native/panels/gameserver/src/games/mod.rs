//! The games, and what a server of each needs.
mod minecraft;

use std::{path::Path, process::Command};

use anyhow::Result;
use paper::ConsoleLineType;

use crate::{
    list::Saved,
    words::{Facts, Moved},
};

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
    fn agreement(&self) -> Option<Agreement>;
    fn agree(&self, folder: &Path) -> Result<()>;
    /// The icon comes as the picture itself.
    fn facts(&self, saved: &Saved, folder: &Path, lang: &str) -> Result<(Facts, Option<Vec<u8>>)>;
    /// `moved` is the port to use when its own is taken.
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
