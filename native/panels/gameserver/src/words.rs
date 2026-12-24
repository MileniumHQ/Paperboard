//! What the Game Servers of all computers know of each other's, and ask of each other.
use paper::everywhere;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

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
    /// What it has, or is getting.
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

/// What runs a server.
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
    Failed {
        /// Or else it couldn't start.
        installing: bool,
        /// In the language of whoever wanted it.
        why: String,
    },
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
    /// Of that version, when its makers number them.
    pub build: String,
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
    /// Those it lets in have to be on a list, and nobody is.
    pub shut: Option<Shut>,
}

/// Whom a server with an empty list of who may join turns away.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shut {
    Everyone,
    /// It has operators, who may always join.
    AllButOperators,
}

/// Someone a server knows.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Player {
    pub who: Who,
    /// Their face, by a picture's name.
    pub face: String,
    pub operator: bool,
    pub whitelisted: bool,
    /// Why, which can be nothing.
    pub banned: Option<String>,
    /// `None` for one who hasn't played in this world.
    pub record: Option<Record>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Who {
    /// What the game knows them by for good. Empty when that's not known yet.
    pub id: String,
    pub name: String,
}

impl Who {
    /// What tells them from others.
    pub fn key(&self) -> String {
        if self.id.is_empty() { self.name.to_lowercase() } else { self.id.clone() }
    }

    pub fn is(&self, name: &str) -> bool {
        self.name.eq_ignore_ascii_case(name)
    }
}

/// What someone has done in a world.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Record {
    /// In seconds.
    pub played: u64,
    pub deaths: u64,
    pub mobs: u64,
    /// Other players they killed.
    pub players: u64,
    pub mined: u64,
    /// In meters.
    pub distance: u64,
}

/// How someone who's playing is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Vitals {
    /// Of 20.
    pub health: Option<f32>,
    /// Of 20.
    pub food: Option<f32>,
    pub level: Option<f32>,
    /// To the next level, of 1.
    pub progress: Option<f32>,
}

/// What windows look at more closely. `server` is its ID.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Look {
    Players {
        server: String,
    },
    /// One who's playing, by name.
    Player {
        server: String,
        name: String,
    },
    /// How it's set.
    Options {
        server: String,
    },
}

impl Look {
    pub fn server(&self) -> &str {
        match self {
            Self::Players { server } | Self::Player { server, .. } | Self::Options { server } => server,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Seen {
    Players {
        all: Vec<Player>,
        /// Why they couldn't be read. Those that were read before are still there.
        trouble: Option<String>,
    },
    Player(Vitals),
    Options {
        /// By their ID. One that can't be what it is comes as the text that's there.
        all: Map<String, Value>,
        /// Why they couldn't be read.
        trouble: Option<String>,
    },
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
    /// Gives a stopped one other software, or the same anew.
    Change(Choice),
    /// `agree` accepts the agreement first.
    Start {
        agree: bool,
    },
    /// Or stops getting what it needs.
    Stop,
    Restart,
    Save,
    Command(String),
    Order(Order),
    Set {
        option: String,
        value: Value,
    },
    Rename(String),
    /// Takes it off the list. Its files stay.
    Remove,
}

/// What's done about players.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Order {
    /// Whether only those on the whitelist may join.
    Whitelist(bool),
    Allow {
        who: Who,
        on: bool,
    },
    Operator {
        who: Who,
        on: bool,
    },
    Kick {
        who: Who,
        why: String,
    },
    Ban {
        who: Who,
        why: String,
    },
    Pardon(Who),
    Kill(Who),
    /// What they have and did in this world goes into the server's trash.
    Forget(Who),
}

impl Order {
    pub fn who(&mut self) -> Option<&mut Who> {
        match self {
            Self::Whitelist(_) => None,
            Self::Allow { who, .. }
            | Self::Operator { who, .. }
            | Self::Kick { who, .. }
            | Self::Ban { who, .. }
            | Self::Pardon(who)
            | Self::Kill(who)
            | Self::Forget(who) => Some(who),
        }
    }
}

impl Server {
    /// The one players join on.
    pub fn port(&self) -> u16 {
        self.live.moved.map_or(self.facts.port, |moved| moved.to)
    }
}

impl everywhere::State for State {
    type Look = Look;
    type Seen = Seen;

    fn streams(&self) -> impl Iterator<Item = &str> {
        self.servers.iter().map(|server| server.id.as_str())
    }
}
