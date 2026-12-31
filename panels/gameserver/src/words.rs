//! What the Game Servers of all computers know of each other's, and ask of each other.
use std::collections::BTreeMap;

use folders::Taken;
use paper::{BackupAt, BackupPlace, FileOffered, FilesOffered, backups::Versions, blocks::BlockFile, everywhere};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::list::Schedule;

/// One computer's servers.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    pub servers: Vec<Server>,
    /// Why they couldn't be read.
    pub unreadable: Option<String>,
    /// Where others on its network reach it.
    pub address: String,
    /// Such as `America/Los_Angeles`.
    pub time_zone: String,
    /// As Rust names what it is.
    pub system: String,
    pub processor: String,
    /// Where backups can be kept, and where they are: a place's ID, by that of the server.
    pub keeps: Vec<BackupPlace>,
    pub kept_at: BTreeMap<String, String>,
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
    /// What it has, or is to have once it's set up.
    pub choice: Choice,
    /// What it's getting instead.
    pub wanted: Option<Choice>,
    /// What it's getting before it can run, or why that didn't work.
    pub setup: Option<Setup>,
    pub live: Live,
    pub facts: Facts,
    /// What's wrong with its files.
    pub trouble: Option<String>,
    /// It's writing its world to the disk because someone asked.
    pub saving: bool,
    pub schedule: Option<Schedule>,
    pub automation: Automation,
    /// A backup of it is made, or put back, or one of its worlds comes or goes.
    pub backing: Option<Backing>,
    /// It's made from a backup, and isn't in the list until that's done.
    pub arriving: bool,
    pub lock: Lock,
}

/// Whether it couldn't start because something else runs its world.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Lock {
    #[default]
    Free,
    Held,
    /// That's being ended.
    Ending,
}

/// What it does by itself.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub restart_after_crash: bool,
    /// The hour, on its computer's clock.
    pub daily_restart: Option<u8>,
    /// It gets the newest of its software, if its game can.
    pub auto_update: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backing {
    pub step: BackingStep,
    /// Of this step, when that's known.
    pub percent: Option<u8>,
    /// It's only about this one. Empty for a backup, and for files.
    pub world: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackingStep {
    /// Until it has started or stopped.
    Waiting,
    /// It writes its world to the disk.
    Pausing,
    /// It does that only by stopping. Then it starts again.
    Halting,
    Copying,
    Saving,
    /// Out of a backup.
    Loading,
    /// It has to stop first.
    Stopping,
    Replacing,
    /// A world, or what goes into a folder, is on its way.
    Uploading,
    Unpacking,
    /// The game makes a new world.
    Making,
}

impl BackingStep {
    pub fn restores(self) -> bool {
        matches!(self, Self::Loading | Self::Stopping | Self::Replacing)
    }
}

/// What a server's software runs on, which is a package of its own. It's named by its version.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Runtime {
    Java(u32),
    Dotnet(u32),
    /// Microsoft's, for games on Windows.
    Xna,
    VisualCpp,
    /// A library of Debian's, for games on other Linux.
    CurlGnutls,
    /// All of one, for games that only run there, on a Mac. It's no package.
    Linux,
}

impl Runtime {
    pub fn package(self) -> String {
        match self {
            Self::Java(version) => format!("java-{version}"),
            Self::Dotnet(version) => format!("dotnet-{version}"),
            Self::Xna => "xna-framework".into(),
            Self::VisualCpp => "vc-runtime".into(),
            Self::CurlGnutls => "libcurl-gnutls".into(),
            Self::Linux => "linux".into(),
        }
    }
}

impl std::fmt::Display for Runtime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Java(version) => write!(f, "Java {version}"),
            Self::Dotnet(version) => write!(f, ".NET {version}"),
            Self::Xna => write!(f, "XNA Framework"),
            Self::VisualCpp => write!(f, "Visual C++"),
            Self::CurlGnutls => write!(f, "libcurl-gnutls"),
            Self::Linux => write!(f, "Linux"),
        }
    }
}

/// What runs a server.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Choice {
    /// Such as `paper`.
    pub software: String,
    /// Of the game.
    pub version: String,
    /// What both of them come in.
    pub pack: Option<Pack>,
}

/// A set of add-ons that go together.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Pack {
    /// Its ID in the library, and that of this version of it. Empty for one that isn't from there.
    pub project: String,
    pub release: String,
    pub name: String,
    pub version: String,
    /// What it has too that the server kept its own of, such as its world.
    pub kept: Vec<String>,
}

/// The pack that a server gets.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NewPack {
    /// Out of the library.
    Of(Choice),
    File(Given),
    /// Whatever it has goes.
    Remove,
}

impl Choice {
    /// Whether both are the same software, or pack.
    pub fn is(&self, other: &Self) -> bool {
        match (&self.pack, &other.pack) {
            (Some(own), Some(other)) => !own.project.is_empty() && (&own.project, &own.release) == (&other.project, &other.release),
            (None, None) => self == other,
            _ => false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Setup {
    Going {
        step: Step,
        /// Out of 100, when that's known.
        share: Option<u8>,
        /// How many bytes all of a download has.
        of: Option<u64>,
    },
    Failed {
        /// Or else it couldn't start.
        installing: bool,
        /// How far it got.
        step: Step,
        /// In the language of whoever wanted it.
        why: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Step {
    /// It's on its way to be off.
    Stopping,
    /// Its files are being copied, as they were.
    BackingUp,
    /// Which file it needs.
    Looking,
    /// The file that says all of what's in a modpack.
    Pack,
    Software,
    Runtime {
        own: Runtime,
        /// All of it is, and it's being unpacked.
        here: bool,
    },
    /// All that came is what it should be.
    Checking,
    /// The software's own installer runs.
    Installing,
    /// What's in a modpack.
    Addons,
    /// It starts once its files were copied for a backup.
    BackedUp,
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
    /// What it listens on for players of another edition.
    pub also: Vec<u16>,
    /// It was told not to write its world to the disk by itself.
    pub paused: bool,
    /// What only its game knows how to say.
    pub own: Map<String, Value>,
}

/// What Steam has of a server.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Newest {
    pub build: String,
    /// Of all of it, in bytes.
    pub size: u64,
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
    /// What it says in the game's own list of servers, with its looks (`paper::styled`).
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
    /// How many players it takes, when it doesn't say so itself.
    pub most: Option<u32>,
    /// What only its game knows how to say.
    pub own: Map<String, Value>,
}

/// Whom a server with an empty list of who may join turns away.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shut {
    Everyone,
    /// It has operators, who may always join.
    AllButOperators,
}

/// A part of a server's world that there's a map of.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Land {
    pub id: String,
    /// Which pictures there are of it, and when what each shows was last different.
    pub tiles: Vec<(i32, i32, u64)>,
    /// Where there's something: its left, top, right and bottom.
    pub whole: [i32; 4],
}

/// The map of a server that makes it from a few numbers.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ground {
    /// How wide it is, in meters.
    pub size: u32,
    pub seed: String,
    /// Or else the server makes it at its next start.
    pub made: bool,
    /// The file in its folder with the map from above, once it drew that.
    pub picture: Option<String>,
}

/// Where someone is on a map.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Spot {
    pub name: String,
    /// The part of the world, by its ID.
    pub land: String,
    pub x: i32,
    pub y: i32,
}

/// Something in a game's chat.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Talk {
    pub id: u64,
    /// Nobody, when the server itself said it.
    pub who: String,
    pub what: Spoken,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Spoken {
    Joined,
    Left,
    Words(String),
}

/// Someone a server knows.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Player {
    pub who: Who,
    /// Their face, by a picture's name.
    pub face: String,
    /// Why that couldn't be looked up.
    pub faceless: Option<String>,
    pub operator: bool,
    pub whitelisted: bool,
    /// Why, which can be nothing.
    pub banned: Option<String>,
    /// They're of another edition of the game.
    pub crosses: bool,
    /// Where they joined from, in a game that goes by that.
    pub address: String,
    /// `None` for one who hasn't played in this world.
    pub record: Option<Record>,
    /// When they were last on, in milliseconds since 1970, where only the panel knows that.
    pub seen: Option<u64>,
    /// Nobody plays this one.
    pub bot: bool,
    /// What only its game knows how to say.
    pub own: Map<String, Value>,
}

/// A map that a server can play.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Level {
    /// What the server calls it.
    pub name: String,
    /// What people do. Empty when nobody said, and so is the way it's played, which is by its name among the words.
    pub title: String,
    pub mode: String,
    /// How many have it, where that's counted.
    pub used: Option<u64>,
    /// Players made it, so what the server calls it says nothing.
    pub shared: bool,
    /// Where its picture is, for one that isn't the game's.
    #[serde(skip)]
    pub web: String,
    /// Its picture, by its name.
    pub picture: String,
    /// It's still being looked up, or why it couldn't be.
    pub waits: bool,
    pub lost: Option<String>,
}

/// The maps that a server goes through, one after the other.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Cycle {
    pub maps: Vec<String>,
    /// Someone chose these here. Otherwise a file of the game's or its owner's has them.
    pub custom: bool,
    /// That file, when there is one.
    pub file: String,
    /// Its owner's own settings have it read this file instead, whatever is chosen here.
    pub overridden: Option<String>,
}

/// Maps that players made, as they're found.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Shop {
    pub all: Vec<Level>,
    /// How many were found that aren't maps.
    pub others: usize,
    pub terms: Terms,
}

/// Which of a server's maps someone sees the pictures of.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum Pictured {
    #[default]
    Nothing,
    /// Those it goes through, and those that players made.
    Cycle,
    All,
}

/// What's done about the maps that a server plays.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Staging {
    /// Goes through these, or what the game has for that again. Fails when it isn't `from` anymore, if that's known.
    Cycle {
        maps: Option<Vec<String>>,
        from: Option<Vec<String>>,
    },
    /// Starts on this map, and goes through the others that are played this way, or what the game has for that.
    Play {
        mode: Option<String>,
        map: String,
    },
    /// Gets one that players made, and it `joins` those that it goes through.
    Add {
        item: String,
        joins: bool,
    },
    Remove(String),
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

/// How a server names players of another edition of the game, who could otherwise have the name of one of its own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Naming {
    pub prefix: String,
    pub replaces_spaces: bool,
}

impl Naming {
    /// The longest name.
    const LONGEST: usize = 16;

    /// What someone is called there, when this is the name of such a player here.
    pub fn gamertag(&self, name: &str) -> Option<String> {
        let own = name.strip_prefix(&self.prefix).filter(|own| !own.is_empty() && !self.prefix.is_empty())?;
        // No gamertag has any of its own
        Some(if self.replaces_spaces { own.replace('_', " ") } else { own.into() })
    }

    pub fn name_of(&self, gamertag: &str) -> String {
        let name: String = self.prefix.chars().chain(gamertag.chars()).take(Self::LONGEST).collect();
        if self.replaces_spaces { name.replace(' ', "_") } else { name }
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
    pub jumps: u64,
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
    Chat {
        server: String,
    },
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
    /// How its software is set, in files of its own.
    Config {
        server: String,
    },
    /// Whether players of another edition can join, and what's set about that.
    Crossplay {
        server: String,
    },
    /// How it's running, as its game measures that.
    Measures {
        server: String,
    },
    /// The plugins of what it loads beside its game.
    Mods {
        server: String,
    },
    /// The rules of its world.
    Rules {
        server: String,
    },
    /// Its map, which it draws if there's no picture of it yet and this `draws`.
    Ground {
        server: String,
        draws: bool,
    },
    Worlds {
        server: String,
    },
    /// The maps that it can play.
    Levels {
        server: String,
        pictures: Pictured,
    },
    /// Those that players made, by these words. What's wrong is said in `lang`.
    Shop {
        server: String,
        typed: String,
        lang: String,
    },
    /// Its world from above.
    Map {
        server: String,
    },
    /// Where everyone who plays is in that.
    Places {
        server: String,
    },
    /// What it wrote down of its runs.
    Logs {
        server: String,
    },
    /// The add-ons it has. What's wrong is said in `lang`, here and for the next three.
    Addons {
        server: String,
        lang: String,
    },
    /// Those that the library has for it.
    Library {
        server: String,
        kind: String,
        typed: String,
        many: u32,
        lang: String,
    },
    /// One of the library's.
    Project {
        server: String,
        kind: String,
        project: String,
        lang: String,
    },
    /// What comes along with the first of these. The others are wanted beside it.
    Plan {
        server: String,
        wanted: Vec<Wanted>,
        lang: String,
    },
    /// What Steam has for it. What's wrong is said in `lang`.
    Steam {
        server: String,
        lang: String,
    },
    /// Its backups. What's wrong with a place is said in `lang`.
    Backups {
        server: String,
        lang: String,
    },
    /// Those of all servers there ever were.
    AllBackups {
        lang: String,
    },
}

impl Look {
    /// Of which server it looks at the backups, and in which language. No name is all of them.
    pub fn of_backups(&self) -> Option<(String, String)> {
        match self {
            Self::Backups { server, lang } => Some((server.clone(), lang.clone())),
            Self::AllBackups { lang } => Some((String::new(), lang.clone())),
            _ => None,
        }
    }

    pub fn server(&self) -> &str {
        match self {
            Self::Chat { server }
            | Self::Players { server }
            | Self::Player { server, .. }
            | Self::Options { server }
            | Self::Config { server }
            | Self::Crossplay { server }
            | Self::Mods { server }
            | Self::Worlds { server }
            | Self::Levels { server, .. }
            | Self::Shop { server, .. }
            | Self::Map { server }
            | Self::Places { server }
            | Self::Logs { server }
            | Self::Measures { server }
            | Self::Rules { server }
            | Self::Ground { server, .. }
            | Self::Addons { server, .. }
            | Self::Library { server, .. }
            | Self::Project { server, .. }
            | Self::Plan { server, .. }
            | Self::Steam { server, .. }
            | Self::Backups { server, .. } => server,
            Self::AllBackups { .. } => "",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Seen {
    /// The last of what was said, the newest at the end.
    Chat(Vec<Talk>),
    Players {
        all: Vec<Player>,
        /// Why they couldn't be read. Those that were read before are still there.
        trouble: Option<String>,
        /// How those of another edition are named, when they're let in, or why that couldn't be read.
        naming: Result<Option<Naming>, String>,
    },
    Player(Vitals),
    Options {
        /// By their ID. One that can't be what it is comes as the text that's there.
        all: Map<String, Value>,
        /// Why they couldn't be read.
        trouble: Option<String>,
    },
    Config(Vec<ConfigFile>),
    Crossplay(Crossplay),
    /// What was found last, or why nothing was.
    Measures(Result<Value, String>),
    Mods {
        /// All of it is there.
        here: bool,
        all: Vec<Plugin>,
        /// Why they couldn't be read.
        trouble: Option<String>,
    },
    Rules {
        all: Vec<Rule>,
        /// Why they couldn't be read.
        trouble: Option<String>,
    },
    Worlds {
        /// The one it runs, the others, and then those that were deleted.
        all: Vec<World>,
        /// Why they couldn't be read.
        trouble: Option<String>,
    },
    Levels {
        all: Vec<Level>,
        /// Why they couldn't be read. Those that were read before are still there.
        trouble: Option<String>,
        /// For a game that goes from one to the next.
        cycle: Option<Cycle>,
    },
    Shop(Result<Shop, String>),
    Logs {
        /// The newest first.
        all: Vec<Log>,
        /// Why they couldn't be read.
        trouble: Option<String>,
    },
    Map {
        /// How much of it a picture shows, in the measure of its places.
        side: u32,
        lands: Vec<Land>,
        /// Why they couldn't be read. Those that were read before are still there.
        trouble: Option<String>,
    },
    Places(Vec<Spot>),
    Ground {
        own: Option<Ground>,
        /// Why it couldn't be read.
        trouble: Option<String>,
        /// By its name.
        picture: String,
        /// The server draws it now.
        draws: bool,
        /// Why there's no picture.
        failed: Option<String>,
    },
    Addons(Shelf),
    Library {
        all: Vec<Offer>,
        more: bool,
        trouble: Option<String>,
    },
    Project(Result<Box<Project>, String>),
    Plan(Result<Plan, String>),
    Steam {
        /// It's being asked, which can take a minute.
        asking: bool,
        /// Its last answer, or why there's none.
        newest: Option<Result<Newest, String>>,
    },
    Backups(Versions),
}

/// How something is set that has a file for that.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ConfigFile {
    pub id: String,
    /// From the server's folder.
    pub path: String,
    /// It's there.
    pub made: bool,
    /// As with options, by their ID.
    pub all: Map<String, Value>,
    /// Why it couldn't be read.
    pub trouble: Option<String>,
}

/// Of what a server loads beside its game.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Plugin {
    pub file: String,
    pub title: String,
    pub on: bool,
    /// Someone added it.
    pub own: bool,
}

/// What's done about those.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Modding {
    /// All of it.
    Switch(bool),
    Turn {
        file: String,
        on: bool,
    },
    Remove(String),
    /// Answers with what these files are called.
    Add(Given),
}

/// Whether players of another edition of the game can join.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Crossplay {
    pub on: bool,
    /// Only some of what it takes is there.
    pub half: bool,
    pub files: Vec<ConfigFile>,
    /// Why nobody can tell.
    pub trouble: Option<String>,
}

/// What a server wrote down of one of its runs.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Log {
    /// Its file's.
    pub name: String,
    /// When something was written in it last.
    pub modified: u64,
    pub size: u64,
}

/// The lines of one that have these words.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct WantedLog {
    pub name: String,
    pub find: String,
}

/// The add-ons of a server.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Shelf {
    pub all: Vec<Addon>,
    /// Why they couldn't be read.
    pub trouble: Option<String>,
    /// Why the library doesn't say more about them.
    pub unsure: Option<String>,
    /// The world that some are in is there. Or else the server makes it at its next start.
    pub made: bool,
    /// How many files came in its modpack.
    pub packed: usize,
    pub terms: Terms,
}

/// What a library wants said where something of its own is, and what it calls itself there. Nothing for most.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Terms {
    pub name: String,
    pub link: String,
    pub said: Vec<String>,
}

/// How an add-on is there.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stands {
    #[default]
    Installed,
    Uploaded,
    /// The server doesn't load it.
    Off,
    Unreadable,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Addon {
    pub kind: String,
    /// Or a folder, by its name.
    pub file: String,
    pub name: String,
    pub version: String,
    /// It's a folder instead of a file.
    pub folder: bool,
    /// Why it's no file that can be one.
    pub damaged: Option<String>,
    /// What the file has to be is known, so that it can be checked.
    pub sure: bool,
    pub stands: Stands,
    /// What the library knows of it, if it has it.
    pub known: Option<Known>,
}

/// What a library knows of a file.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Known {
    pub offer: Offer,
    pub version: String,
    /// The ID of one that fits better.
    pub update: Option<String>,
    /// None fits the server. These are the versions of the game that the newest is for.
    pub stranded: Option<Vec<String>>,
}

/// Something that a library has.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Offer {
    /// Its ID there.
    pub project: String,
    pub name: String,
    pub about: String,
    /// Where it is, or once a window hears of it, the picture's name.
    pub icon: String,
    pub used: Used,
}

/// What a library says of how much something is used.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Used {
    Downloads(u64),
    Subscribers(u64),
    /// Nothing, but when it was last changed, in milliseconds since 1970.
    Updated(u64),
}

impl Default for Used {
    fn default() -> Self {
        Self::Downloads(0)
    }
}

/// The first of those that a library found.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Offers {
    pub all: Vec<Offer>,
    pub more: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Project {
    pub offer: Offer,
    /// All that its page says, as Markdown, and the names of the pictures in it, by where they are.
    pub body: String,
    pub pictures: BTreeMap<String, String>,
    /// Its page there.
    pub link: String,
    /// What else there is to know, in the language of whoever looks, each with what it is.
    pub facts: Vec<(String, String)>,
    /// Those that fit the server, the best first.
    pub releases: Vec<Release>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Release {
    pub id: String,
    pub version: String,
}

/// What installing something comes down to.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Plan {
    /// What it can't do without, and doesn't have yet.
    pub needs: Vec<Part>,
    /// What it works with.
    pub likes: Vec<Part>,
    /// What those need, by name.
    pub brings: Vec<String>,
    /// What it doesn't work with, by name.
    pub clashes: Vec<String>,
    /// Why it can't be had.
    pub trouble: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Part {
    pub project: String,
    pub name: String,
    /// The one that fits, unless there's none.
    pub version: Option<String>,
    /// Those of the game that this is for.
    pub games: Vec<String>,
}

/// How updating all of a kind went.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Updated {
    /// How many were looked at, and those that are other ones now, by name.
    pub all: usize,
    pub done: Vec<String>,
    /// None fits these: the file, its name, and the versions of the game that the newest is for.
    pub stranded: Vec<(String, String, Vec<String>)>,
    /// Why not, by name.
    pub failed: Vec<(String, String)>,
    /// The library doesn't know these, by name.
    pub unknown: Vec<String>,
}

impl Updated {
    /// There's no more to say of any of them.
    pub fn is_whole(&self) -> bool {
        self.stranded.is_empty() && self.failed.is_empty() && self.unknown.is_empty()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Wanted {
    pub kind: String,
    pub project: String,
    /// The one that fits best when it's empty.
    pub release: String,
}

/// What's done about add-ons.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Errand {
    /// Reads them again, and asks the library again about what it didn't answer.
    Again,
    /// Out of the library, with all they need. Each takes the place of the one that's there.
    Get(Vec<Wanted>),
    Remove {
        kind: String,
        files: Vec<String>,
    },
    /// Every plugin and mod, whichever software they're for.
    RemoveAll,
    /// Gets the best ones there are of all of this kind, or of this file. Answers with `Updated`.
    Update {
        kind: String,
        file: Option<String>,
    },
    /// Lets players of another edition in, or not anymore.
    Crossplay(bool),
    /// Something that players get from there.
    Link {
        kind: String,
        url: String,
    },
    /// Answers with what these files are called.
    Add {
        kind: String,
        given: Given,
    },
}

/// Files that are to be a server's.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Given {
    /// What a window offers, on this computer.
    Window { computer: String, view: u64, what: FilesOffered },
    /// What a block was given.
    File(BlockFile),
}

impl Given {
    pub fn files(&self) -> Vec<FileOffered> {
        match self {
            Self::Window { what, .. } => what.files.clone(),
            Self::File(own) => vec![FileOffered { path: own.name.clone(), size: own.size, ..Default::default() }],
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct World {
    /// Of its files.
    pub name: String,
    /// What it's called in the game, when that's not the same.
    pub title: String,
    /// It's the one that the server runs.
    pub active: bool,
    /// Or else the server makes it at its next start.
    pub made: bool,
    /// What there is of it by now, such as its Nether.
    pub parts: Vec<String>,
    /// In bytes.
    pub size: u64,
    /// When it last ran, in milliseconds since 1970.
    pub played: Option<u64>,
    /// Why there's no more to know of it.
    pub trouble: Option<String>,
    /// What only its game knows how to say.
    pub own: Map<String, Value>,
    pub deleted: Option<Deleted>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Deleted {
    /// Of the server's, where it is now.
    pub folder: String,
    /// In milliseconds since 1970.
    pub at: u64,
}

impl World {
    pub fn title(&self) -> &str {
        if self.title.is_empty() { &self.name } else { &self.title }
    }
}

/// What's done about worlds, by their names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Deed {
    /// Has the server run it, at once when it's running.
    Choose {
        name: String,
        /// It's made for that. How, by option.
        new: Option<Map<String, Value>>,
    },
    Delete(String),
    /// `trash` is the folder it's in.
    PutBack {
        trash: String,
        name: String,
    },
    /// For good.
    Remove {
        trash: String,
        name: String,
    },
    /// Out of these files.
    Add {
        name: String,
        given: Given,
    },
    /// Makes a zip of it, to be fetched as `world/<server>/<name>`.
    Pack(String),
}

/// Of a game's world.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub about: String,
    pub value: Value,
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
    /// Makes this server, which is on no computer yet.
    Create {
        name: String,
        game: String,
    },
    /// Sets up one that isn't, or tries again.
    SetUp(Choice),
    /// Gives a stopped one other software, or the same anew.
    Change(Choice),
    /// The same for one that may run, which stops for that and starts again.
    Switch {
        choice: Choice,
        /// It's backed up before, to `place` if nobody chose where yet.
        back_up: bool,
        place: Place,
    },
    /// Once it's there.
    Pack(NewPack),
    /// Ends whatever else runs its world, and starts it.
    Free,
    /// Its world stays as it is.
    LeaveLocked,
    /// `agree` accepts the agreement first.
    Start {
        agree: bool,
    },
    /// Accepts the agreement, and leaves it at that.
    Agree,
    /// Or stops getting what it needs.
    Stop,
    /// It keeps the software it has after all, and is on again if it was. Also once it couldn't get other software.
    Stay,
    Restart,
    Save,
    /// Sees at once which parts of its world there are.
    Survey,
    /// Has it draw its map from above.
    Draw,
    /// Its next start makes another map, and forgets what players `learned` too. Answers with whether it had one.
    Wipe {
        learned: bool,
    },
    /// Asks Steam again what it has for it.
    AskSteam,
    /// Measures at once how it's running.
    Measure,
    /// Looks up the pictures again that it couldn't get.
    AskFaces,
    Command(String),
    /// The server says this to everyone.
    Say(String),
    Order(Order),
    Set {
        option: String,
        value: Value,
    },
    /// Sets something in the files of its software.
    Configure {
        id: String,
        value: Value,
    },
    Rule {
        id: String,
        value: Value,
    },
    World(Deed),
    Levels(Staging),
    Addon(Errand),
    Mods(Modding),
    Files(Filing),
    Rename(String),
    /// How it looks in the game's list of servers. Without a message that stays.
    List {
        message: Option<String>,
        icon: NewIcon,
    },
    /// Makes a backup now.
    BackUp {
        place: Place,
        /// What it's called, when it's called anything.
        label: Option<String>,
    },
    /// It's not made after all, or not put back.
    StopBackup,
    /// Keeps the next ones there.
    KeepAt(String),
    /// Has them made by itself, or not anymore.
    Routine {
        /// How many hours are between two, and how many are kept.
        on: Option<(u32, u32)>,
        place: Place,
    },
    Restore(BackupAt),
    RemoveBackup(BackupAt),
    /// Makes this server from a backup.
    Adopt {
        name: String,
        at: BackupAt,
    },
    RestartAfterCrash(bool),
    DailyRestart(Option<u8>),
    UpdateItself(bool),
    /// Takes it off the list. Its files stay.
    Remove,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NewIcon {
    #[default]
    Stay,
    Remove,
    /// A PNG of the game's size, in Base64.
    Put(String),
}

/// Where backups are kept from now on, when nobody has chosen that yet. It's what the window shows.
pub type Place = Option<String>;

/// What's done about a server's files. Paths are from its folder.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Filing {
    /// A folder.
    Make {
        folder: String,
        name: String,
    },
    Rename {
        path: String,
        name: String,
    },
    /// For good.
    Delete(Vec<String>),
    /// Answers with `Brought`.
    Bring {
        folder: String,
        what: Stuff,
        taken: Option<Taken>,
    },
    /// `what` is a `FileSaved`'s, on this computer.
    Save {
        path: String,
        computer: String,
        view: u64,
        what: FilesOffered,
    },
    /// Puts this in a file that has other text in it.
    Write {
        path: String,
        text: String,
    },
}

/// What goes into a folder.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stuff {
    /// Of the same server.
    Own { paths: Vec<String>, keep: bool },
    /// Files that a window has, on this computer.
    Offered { computer: String, view: u64, what: FilesOffered },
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

    pub fn most_players(&self) -> Option<u32> {
        self.live.max_players.or(self.facts.most)
    }
}

impl everywhere::State for State {
    type Look = Look;
    type Seen = Seen;

    fn streams(&self) -> impl Iterator<Item = &str> {
        std::iter::empty()
    }
}
