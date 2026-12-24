//! What the Game Servers of all computers know of each other's, and ask of each other.
use paper::everywhere;
use serde::{Deserialize, Serialize};

/// One computer's servers.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    pub servers: Vec<Server>,
    /// Why they couldn't be read.
    pub unreadable: Option<String>,
    /// Where others on its network reach it.
    pub address: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Offline,
    Starting,
    Online,
    Stopping,
    Restarting,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Server {
    pub id: String,
    pub name: String,
    pub game: String,
    pub is_set_up: bool,
    pub choice: Choice,
    /// What it's getting before it can run, or why that didn't work.
    pub setup: Option<Setup>,
    pub live: Live,
    pub facts: Facts,
    /// What's wrong with its files.
    pub trouble: Option<String>,
    /// It's writing its world to the disk because someone asked.
    pub saving: bool,
}

/// What runs it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Choice {
    /// Such as `paper`.
    pub software: String,
    /// Of the game.
    pub version: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Setup {
    Going {
        step: Step,
        /// Out of 100, when that's known.
        share: Option<u8>,
    },
    /// In the language of whoever wanted it.
    Failed { why: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Step {
    /// Which file it needs.
    Looking,
    Software,
    Java {
        version: u32,
    },
    /// The software's own installer runs.
    Installing,
}

/// How a run is going. Its keeper holds this for the panel's next start.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Live {
    pub status: Status,
    /// When it went online, in milliseconds since 1970.
    pub since: Option<u64>,
    pub players: Vec<String>,
    pub max_players: Option<u32>,
    /// Its port was taken, so this run uses another.
    pub moved: Option<Moved>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Moved {
    pub from: u16,
    pub to: u16,
}

/// A server as its files say.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Facts {
    /// Such as "Paper".
    pub software: String,
    pub version: String,
    pub port: u16,
    /// What it says in the game's own list of servers.
    pub message: String,
    pub world: String,
    /// The most it may use, in gigabytes.
    pub memory: f64,
    /// A picture's name.
    pub icon: String,
    /// The agreement its maker requires has been accepted.
    pub agreed: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub server: String,
    pub to: To,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum To {
    /// Makes this server, which is on no computer yet, and sets it up.
    Create {
        name: String,
        game: String,
        choice: Choice,
    },
    /// Sets up one that isn't, or tries again.
    SetUp(Choice),
    /// `agree` accepts the agreement first.
    Start {
        agree: bool,
    },
    /// Or stops getting what it needs.
    Stop,
    Restart,
    Save,
    Command(String),
    Rename(String),
    /// Takes it off the list. Its files stay.
    Remove,
}

impl Server {
    /// The one players join on.
    pub fn port(&self) -> u16 {
        self.live.moved.map_or(self.facts.port, |moved| moved.to)
    }
}

impl everywhere::State for State {
    fn streams(&self) -> impl Iterator<Item = &str> {
        self.servers.iter().map(|server| server.id.as_str())
    }
}
