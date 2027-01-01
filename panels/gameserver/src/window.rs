//! What a window shows of the servers: all of them, or one with its console.
use std::{
    collections::HashMap,
    iter,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use paper::{
    everywhere::{self, Away, key, place_of},
    panel::Panel,
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    WORDS,
    addons::{self, Chosen, Shown},
    catalog::{Catalog, Query},
    chat::Writing,
    choosing::{self, Choosing},
    files::{After, FilesAct, Named},
    games::{self, Game, Icon, Tile},
    levels::Finding,
    map::Looking,
    modpacks::{self, Packed, Packing},
    mods::ModsAct,
    roster::{Filter, Roster},
    rotation::{Adding, LevelsAct},
    setup::{At, Draft},
    words::{Choice, Deed, Filing, Lock, Look, Naming, NewIcon, Order, Pictured, Seen, Server, Setup, Shut, State, Status, Step, To, Updated, WantedLog, Who},
    worlds,
};

pub type Computer = everywhere::Computer<State, Then>;

/// The other edition of the game, when someone new on the whitelist is chosen from both.
pub const BEDROCK: &str = "bedrock";

/// Everything a person can do here. Servers go by their `key`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    Show(String),
    Back,
    New,
    /// A new server of this game.
    Game(String),
    /// These have what was chosen for the new server as the value.
    Name,
    Computer,
    Software,
    Version,
    /// Which versions are listed.
    SeekVersion,
    Releases,
    Early,
    /// Tries to look up its versions again.
    Again,
    /// Makes it.
    Create,
    /// On to the next step of setting up the server that's shown.
    Next,
    SetUp(String, Choice),
    /// Back to its first step.
    OtherSetup,
    /// The one that's chosen in the menu of a server's pages is the value.
    Tab,
    GoTo(Tab),
    /// What's written for the chat, and sending it.
    Write,
    Speak(String),
    /// Shows this part of its world from above, or goes to this player there.
    Land,
    GoToPlayer,
    /// Has this server draw its map.
    Draw(String),
    /// Whether what players learned goes too, and doing it.
    WipeLearned,
    Wipe,
    /// What the page says was read.
    Dismiss,
    /// These are about the players of the server that's shown.
    Search,
    Sort,
    Filter(Filter),
    /// The player's key is the value.
    Player,
    /// Back to all of them.
    Uncover,
    Order(String, Order),
    /// Among the options.
    Find,
    /// An option of a server, by its ID.
    Set(String, String),
    /// The map that's chosen in the dialog, what's looked for among them, and that it's to be that one.
    PickLevel(String),
    FindLevel,
    LevelMode,
    ChangeLevel,
    /// The maps that the server that's shown goes through.
    Levels(LevelsAct),
    /// How a new server is to be played. Nothing is any way.
    PlayMode(String),
    /// Back to that from the map that it starts on.
    Before,
    ToPacks,
    /// One of its software, in a file of that.
    Configure(String, String),
    /// What a server loads beside its game.
    Mods(String, ModsAct),
    /// Lets players of another edition join this server, or not.
    Crossplay(String),
    /// A rule of its world.
    SetRule(String, String),
    /// What was picked is the value.
    UploadWorld(String),
    /// What the dialog that's open is about.
    AddWorld,
    MakeWorld,
    /// An option of the new one, by its ID.
    NewWorldIs(String),
    /// Of this server, by its name.
    DownloadWorld(String, String),
    // These are about a server's add-ons of a kind
    /// What was picked is the value.
    UploadAddons(String, String),
    /// All of this kind, or this file.
    UpdateAddons(String, String, Option<String>),
    ReloadAddons(String, String),
    /// What to look for in the library is the value.
    Seek,
    MoreOffers,
    /// The link that players are to get something from is.
    LinkTo,
    Link(String, String),
    /// Which version of what the dialog is about is.
    Release,
    /// Has this one come along with it, or not.
    AddonToo(String),
    /// Does what the dialog is about.
    GetAddon,
    RemoveAddon,
    /// One of those that nothing fits, or all of them.
    RemoveStranded(Option<String>),
    ChangePack,
    /// What was picked is the value.
    UploadPack(String),
    /// In the files of the server that's shown.
    Files(FilesAct),
    /// The log that's the value.
    Log,
    FindInLog,
    ReadLogAgain,
    /// What the dialog that's open is about.
    Allow,
    Edition,
    Send,
    /// Asks whether to give the server that's shown the software that's chosen.
    Change,
    BackUpFirst,
    Switch(String, Choice),
    UninstallAll(String),
    Menu(Menu),
    CloseMenu,
    Ask(Dialog),
    CloseDialog,
    /// A letter in a dialog.
    Typed,
    /// Of this server in the game's list. The picture that was picked is the value.
    PickIcon(String),
    /// Says what the dialog that's open has.
    Message,
    Rename,
    Do(String, To),
    /// The command is the value.
    Command(String),
    // Of a server's backups. What's chosen is the value
    BackUp(String),
    /// What's chosen in the dialog.
    KeptIn,
    PickPlace,
    Routine(String),
    Every(String),
    Keep(String),
    AfterCrash(String),
    /// The hour is the value.
    Daily(String),
    UpdateItself(String),
    /// Goes on to make the new server from a backup.
    FromBackup,
    /// Whose, and which one.
    Of,
    Which,
    Adopt,
}

/// What a menu is about.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Menu {
    Server(String),
    IconOf(String),
    /// What a world is uploaded as.
    WorldFor(String),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Dialog {
    /// Which game a new server is to be of.
    NewGame,
    /// What it's to be called.
    NewServer,
    /// Or which backup it's to be made from.
    FromBackup,
    Agree(String),
    /// There are players on it.
    Stop(String),
    Rename {
        server: String,
        name: String,
    },
    Remove(String),
    NameFile {
        server: String,
        named: Named,
        name: String,
    },
    /// What it says in the game's list of servers, once someone wrote something else.
    Message {
        server: String,
        message: Option<String>,
    },
    /// Which map it plays.
    Level {
        server: String,
        name: String,
        finding: Finding,
    },
    /// More of them that it goes through: those that it has, or that players made.
    AddLevels(Adding),
    /// Takes away one that players made, by its item and what it's called.
    RemoveLevel {
        server: String,
        item: String,
        title: String,
    },
    /// Of what it loads beside its game. It's one that someone added.
    RemovePlugin {
        server: String,
        file: String,
        title: String,
    },
    /// It goes through what the game has for that again.
    ResetCycle(String),
    /// Getting it the first time, from Steam.
    Download(String),
    Change {
        server: String,
        choice: Choice,
        /// It's backed up before, where that can be asked for.
        back_up: bool,
    },
    /// It's getting this. `begun` says that was seen, and `had` how many plugins and mods it had before, unless it only
    /// gets the same again.
    Switching {
        server: String,
        choice: Choice,
        had: Option<usize>,
        /// What it does before it gets that.
        before: Vec<Step>,
        begun: bool,
    },
    Switched {
        server: String,
        choice: Choice,
        had: usize,
    },
    /// Someone new on the whitelist.
    Allow {
        server: String,
        name: String,
        /// It's one of another edition of the game.
        crosses: bool,
        /// Nobody can be called this.
        wrong: bool,
    },
    /// Away from the server, for good when it's a `ban`.
    Send {
        server: String,
        who: Who,
        ban: bool,
        why: String,
    },
    Forget {
        server: String,
        who: Who,
    },
    World {
        server: String,
        name: String,
    },
    NewWorld(worlds::Draft),
    /// A pack that was picked, until someone is sure.
    AddPack {
        server: String,
        offered: FilesOffered,
    },
    /// One that was picked, until its name is chosen.
    AddWorld {
        server: String,
        /// What's said of the world in it.
        about: String,
        name: String,
        offered: FilesOffered,
    },
    DeleteWorld {
        server: String,
        name: String,
    },
    /// Players are on, who leave when the server starts again with it.
    SwitchWorld {
        server: String,
        name: String,
    },
    /// Starts it over on another map.
    Wipe {
        server: String,
        learned: bool,
    },
    /// For good, out of this folder.
    RemoveWorld {
        server: String,
        trash: String,
        name: String,
    },
    Addon(Shown),
    InstallAddon(Chosen),
    RemoveAddon {
        shown: Shown,
        /// The page of it is under the dialog.
        over: bool,
    },
    /// What of this kind couldn't be updated.
    Updates {
        server: String,
        kind: String,
        updated: Updated,
    },
    Pack(Packing),
    /// For good.
    DeleteFiles {
        server: String,
        paths: Vec<String>,
    },
    /// These names are taken where files go.
    TakenFiles {
        server: String,
        filing: Filing,
        names: Vec<String>,
        offer: Option<String>,
    },
    /// Where backups go from now on, by its ID, and what waits for that.
    KeepAt {
        server: String,
        at: String,
        then: Option<To>,
    },
    /// Puts one back, or removes it.
    Backup {
        server: String,
        at: BackupAt,
        made: u64,
        restore: bool,
    },
}

/// The pages of a server.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tab {
    #[default]
    Overview,
    Chat,
    Players,
    /// Those it can play.
    Maps,
    Map,
    Worlds,
    GameRules,
    Versions,
    Loader,
    /// What it loads beside its game.
    Mods,
    Crossplay,
    Modpacks,
    /// Those of this kind.
    Addons(String),
    Backups,
    Automation,
    Options,
    Files,
    Logs,
    Advanced,
}

impl Tab {
    /// What it goes by in the menu.
    pub fn name(&self) -> String {
        match self {
            Self::Addons(kind) => kind.clone(),
            own => serde_json::to_value(own).ok().and_then(|own| own.as_str().map(Into::into)).unwrap_or_default(),
        }
    }

    pub fn named(name: &str) -> Self {
        serde_json::from_value(name.into()).unwrap_or_else(|_| Self::Addons(name.into()))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Notice {
    BackedUp,
    /// One that was made at this time.
    Restored(u64),
    Deleted,
    /// It's kept at this place from now on, by its name. Whether there was another one.
    KeptAt(String, bool),
    /// These add-ons of a kind are new, by name. They were `installed` from the library, or else uploaded.
    Added {
        kind: String,
        names: Vec<String>,
        installed: bool,
        /// The server ran by then.
        running: bool,
    },
    /// How many there are of a kind, and those that are other ones now, by name.
    Updated {
        kind: String,
        all: usize,
        done: Vec<String>,
        running: bool,
    },
    /// The server reads those of this kind again.
    Reloading(String),
    /// A running server keeps the message that was taken away.
    MessageStays,
    /// Its next start makes another map. Whether it had one, which is in its trash.
    Wiped {
        trashed: bool,
    },
    /// It goes through the maps of a file, but for these that it doesn't have, and those that came so many times more.
    LeftOut {
        missing: Vec<String>,
        repeated: usize,
    },
    Pack {
        name: String,
        version: String,
        /// The server runs another version of the game now.
        switched: bool,
        /// What it had before is in its trash.
        trashed: bool,
        kept: Vec<String>,
    },
}

/// What to do in a window once something is done.
pub enum Then {
    Nothing,
    CloseDialog,
    /// The message was taken away from a running server.
    MessageGone,
    Wiped,
    /// The new server.
    Show(String),
    /// It's being made from a backup, and shown once it's there.
    Adopted,
    /// It was to be set up, or to get something else.
    SetUp,
    Switching,
    /// Whoever was added, by name.
    Player(String),
    /// This map is one of those that it goes through.
    Joined(String),
    /// What a new server is to play is said, which was the last question.
    Ready,
    /// An option isn't on its way anymore, by its ID and the number of what was chosen.
    Set(String, u32),
    /// What was offered with this isn't needed anymore.
    Added(String),
    /// This file is ready to be saved.
    Save(String),
    /// Says that it worked.
    Say(Notice),
    Files(After),
    /// What was offered with this is among the add-ons of this kind of a server's.
    AddonsAdded {
        offer: String,
        server: String,
        kind: String,
    },
    /// These came out of the library for a server, with what they need.
    AddonsGot {
        server: String,
        kind: String,
    },
    /// Says what came of that, for this kind of a server's.
    AddonsUpdated {
        server: String,
        kind: String,
    },
    Linked,
    /// It has another pack, or none. What was offered with this isn't needed anymore.
    Packed(Packed),
    /// This was said in the game's chat.
    Spoken(String),
    /// These files of what the dialog has are gone.
    StrandedGone(Vec<String>),
}

impl Then {
    /// The dialog stays until it's done.
    pub fn closes(&self) -> bool {
        matches!(
            self,
            Self::CloseDialog
                | Self::AddonsGot { .. }
                | Self::Player(_)
                | Self::Show(_)
                | Self::Adopted
                | Self::StrandedGone(_)
                | Self::MessageGone
                | Self::Wiped
        )
    }
}

#[derive(Debug, Default, PartialEq)]
pub enum Page {
    #[default]
    All,
    Server(String),
}

/// The names of the pictures.
pub struct Art {
    /// Each game's banner and icon.
    games: HashMap<&'static str, (String, String)>,
    /// By the game and its ID.
    software: HashMap<(&'static str, &'static str), PaperIcon>,
    /// Those that aren't its own, by where they're from.
    pub web: HashMap<String, String>,
}

impl Art {
    pub fn new(panel: &mut Panel) -> Self {
        let mut own = Self { games: HashMap::new(), software: HashMap::new(), web: HashMap::new() };
        for game in games::all() {
            own.games.insert(game.id, (panel.picture(game.banner), panel.picture(game.icon)));
            for software in game.runs.iter().flat_map(|runs| runs.software()) {
                let picture = match software.icon {
                    Icon::Symbol(symbol) => icon(symbol),
                    Icon::Picture(file) => PaperIcon { src: panel.picture(file), ..Default::default() },
                    Icon::Shape(file) => PaperIcon { src: panel.picture(file), color: Some(PaperColor::Primary), ..Default::default() },
                };
                own.software.insert((game.id, software.id), picture);
            }
        }
        own
    }

    pub fn software(&self, game: &str, id: &str) -> PaperIcon {
        self.software.get(&(game, id)).cloned().unwrap_or_else(|| icon("deployed_code"))
    }

    pub fn web_icon(&self, address: &str) -> String {
        self.web.get(address).cloned().unwrap_or_default()
    }

    pub fn banner(&self, game: &str) -> String {
        self.games.get(game).map(|(banner, _)| banner.clone()).unwrap_or_default()
    }

    /// A server's own icon, or else its game's.
    pub fn icon(&self, server: &Server) -> String {
        if server.facts.icon.is_empty() { self.icon_of(&server.game) } else { server.facts.icon.clone() }
    }

    pub fn icon_of(&self, game: &str) -> String {
        self.games.get(game).map(|(_, icon)| icon.clone()).unwrap_or_default()
    }
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
    pub page: Page,
    pub tab: Tab,
    pub roster: Roster,
    pub choosing: Choosing,
    /// Of the new server, or for the one that's shown.
    pub draft: Draft,
    pub menu: Option<Menu>,
    pub dialog: Option<Dialog>,
    /// The dialog waits for what it wants, and closes once that's done.
    pub waits: bool,
    pub browsing: addons::Browsing,
    /// The server that gets a pack from a file.
    pub unpacks: Option<String>,
    pub writing: Writing,
    pub map: Looking,
    /// No name is the last there is.
    pub log: WantedLog,
    /// How often it was asked to read it again.
    pub log_reads: u32,
    /// What was just done on the page that's shown.
    pub notice: Option<Notice>,
}

pub fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

pub fn row(gap: PaperSpacing, children: Vec<Node>) -> PaperFlex {
    PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap, children, ..Default::default() }
}

pub fn find<'a>(computers: &'a [Computer], server: &str) -> Option<(&'a Computer, &'a Server)> {
    let (computer, id) = place_of(server);
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    Some((computer, computer.state.servers.iter().find(|own| own.id == id)?))
}

/// So many seconds, as `2h 05m`.
pub fn lasted(lang: &str, seconds: u64) -> String {
    let (minutes, hours) = (seconds / 60, seconds / 3600);
    match seconds {
        0..60 => WORDS.get(lang, "uptime.seconds", &[("count", &seconds)]),
        60..3600 => WORDS.get(lang, "uptime.minutes", &[("count", &minutes)]),
        3600..86400 => WORDS.get(lang, "uptime.hours", &[("hours", &hours), ("minutes", &format!("{:02}", minutes % 60))]),
        _ => WORDS.get(lang, "uptime.days", &[("days", &(hours / 24)), ("hours", &(hours % 24))]),
    }
}

/// How long it has been online.
fn uptime(server: &Server) -> Option<Duration> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    let since = Duration::from_millis(server.live.since.filter(|_| server.live.status == Status::Online)?);
    // Another computer's clock can be ahead
    Some(now.saturating_sub(since))
}

/// Where players join it.
pub fn address(computer: &Computer, server: &Server) -> String {
    let host = if computer.state.address.is_empty() { "localhost" } else { &computer.state.address };
    format!("{host}:{}", server.port())
}

/// Which version it has. Steam only knows the build, and the game says its version once it runs.
fn version(server: &Server, lang: &str) -> String {
    let facts = &server.facts;
    let is_build = facts.version.is_empty() && !facts.build.is_empty() && Window::steam_of(server).is_some();
    if is_build { WORDS.get(lang, "steam.build", &[("build", &facts.build)]) } else { facts.version.clone() }
}

/// Its game has only its own software.
fn is_only(server: &Server) -> bool {
    Window::game(server).and_then(|game| game.runs).is_some_and(|runs| runs.software().len() == 1)
}

/// What runs it, such as `Paper 1.21.4`.
pub fn software(server: &Server, lang: &str) -> String {
    let only = Window::game(server).filter(|_| is_only(server));
    let name = only.map_or(server.facts.software.as_str(), |game| game.name);
    [name, &version(server, lang)].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

pub fn is_online(computer: &Computer, server: &Server) -> bool {
    computer.away.is_none() && server.live.status == Status::Online
}

impl Window {
    pub fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    pub fn is_new(&self) -> bool {
        matches!(self.dialog, Some(Dialog::NewGame | Dialog::NewServer | Dialog::FromBackup))
    }

    /// The server that's shown.
    pub fn shown<'a>(&self, computers: &'a [Computer]) -> Option<(&'a Computer, &'a Server)> {
        if let Page::Server(id) = &self.page { find(computers, id) } else { None }
    }

    /// Shows a server from its first page.
    pub fn open(&mut self, computers: &[Computer], server: String) {
        (self.page, self.tab, self.dialog) = (Page::Server(server), Tab::default(), None);
        (self.roster, self.choosing) = (Roster::default(), Choosing::default());
        (self.browsing, self.notice) = (addons::Browsing::default(), None);
        (self.writing, self.map) = (Writing::default(), Looking::default());
        self.log = WantedLog::default();
        self.draft = self.draft_of_shown(computers).unwrap_or_default();
    }

    /// What it has, or is to have, to choose something else from there.
    pub fn draft_of_shown(&self, computers: &[Computer]) -> Option<Draft> {
        let (_, server) = self.shown(computers)?;
        Some(Draft::of(Self::game(server)?, server))
    }

    /// What this looks at more closely, and on which computer.
    pub fn looks(&self, computers: &[Computer]) -> Vec<(String, Look)> {
        if self.dialog == Some(Dialog::FromBackup) {
            return vec![self.looks_for_servers()];
        }
        let Some((computer, server)) = self.shown(computers) else { return Vec::new() };
        if !server.is_set_up {
            let asks = Self::steam_of(server).is_some() && server.setup.is_none() && !server.arriving && self.refuses(computer, server).is_none();
            return asks.then(|| (computer.info.id.clone(), self.look_at_steam(server))).into_iter().collect();
        }
        let looks = match &self.tab {
            _ if matches!(self.draft.at, At::Mode | At::Level) => vec![Self::looks_at_levels(server, Pictured::All)],
            Tab::Overview => Self::looks_at_measures(server).into_iter().chain(self.looks_at_level(server)).collect(),
            Tab::Maps => self.looks_at_cycle(server),
            Tab::Automation | Tab::Files => Vec::new(),
            Tab::Versions if Self::has_releases(server) => Vec::new(),
            Tab::Versions if Self::steam_of(server).is_some() => vec![self.look_at_steam(server)],
            Tab::Versions => vec![self.look_at_addons(server)],
            Tab::Logs => vec![Self::looks_at_logs(server)],
            Tab::Chat => Self::looks_at_chat(server),
            Tab::Map if Self::terrain_of(server).is_some() => vec![Self::looks_at_ground(server)],
            Tab::Map => Self::looks_at_map(server),
            Tab::Players => {
                let own = self.looks_at(server, computer.seen(&Look::Players { server: server.id.clone() }));
                own.into_iter().chain(Self::looks_at_measures(server)).collect()
            }
            Tab::Backups => vec![self.looks_at_backups(server)],
            Tab::Worlds => self.looks_at_worlds(server),
            Tab::GameRules => vec![self.looks_at_rules(server)],
            Tab::Addons(kind) => self.looks_at_addons(computer, server, kind),
            Tab::Modpacks => vec![self.look_at_addons(server)],
            Tab::Loader => vec![Self::looks_at_configs(server)],
            Tab::Mods => vec![Self::looks_at_mods(server)],
            Tab::Crossplay => vec![Self::looks_at_crossplay(server)],
            Tab::Options | Tab::Advanced => vec![Look::Options { server: server.id.clone() }],
        };
        looks.into_iter().map(|look| (computer.info.id.clone(), look)).collect()
    }

    /// What has to be looked up for someone to choose from.
    pub fn queries(&self, computers: &[Computer]) -> Vec<Query> {
        let Some((_, server)) = self.shown(computers) else { return Vec::new() };
        let chooses = (!server.is_set_up && !server.arriving || self.tab == Tab::Versions) && Self::steam_of(server).is_none();
        if self.draft.at == At::Pack || self.tab == Tab::Modpacks && Self::packs_of(server).is_some() {
            return self.looks_for_packs(server);
        }
        chooses.then(|| self.draft.query()).into_iter().collect()
    }

    pub fn next_tick(&self, computers: &[Computer]) -> Option<Duration> {
        let (computer, server) = self.shown(computers)?;
        let up = uptime(server).filter(|_| computer.away.is_none())?;
        let every = if up.as_secs() < 60 { 1_000 } else { 60_000 };
        Some(Duration::from_millis(every - up.as_millis() as u64 % every))
    }

    pub fn draw(&mut self, computers: &[Computer], art: &Art, catalog: &Catalog) -> Node {
        // One that's gone, or isn't what a dialog asked about anymore, isn't shown
        if matches!(self.page, Page::Server(_)) && self.shown(computers).is_none() {
            self.page = Page::All;
        }
        // The server's software can be another one now
        let has_tab = self.shown(computers).is_none_or(|(_, server)| match &self.tab {
            Tab::Addons(kind) => Self::addons_of(server).is_some_and(|(_, kinds)| kinds.iter().any(|own| own.id == kind)),
            Tab::Modpacks => Self::packs_of(server).is_some(),
            Tab::Loader => Self::loader_of(server).is_some(),
            Tab::Mods => Self::modded_of(server).is_some(),
            Tab::Crossplay => Self::crossplay_of(server).is_some(),
            Tab::Map => Self::map_of(server).is_some() || Self::terrain_of(server).is_some(),
            Tab::Maps => Self::levels_of(server).is_some_and(|own| own.cycles().is_some()),
            Tab::GameRules => Self::game(server).and_then(|game| game.runs?.rules(&server.choice.version)).is_some(),
            Tab::Worlds => Self::game(server).and_then(|game| game.runs?.worlds()).is_some(),
            Tab::Chat => Self::has_commands(server),
            _ => true,
        });
        if !has_tab {
            self.tab = Tab::default();
        }
        if matches!(&self.dialog, Some(Dialog::Addon(shown) | Dialog::RemoveAddon { shown, .. }) if !self.is_there(computers, shown)) {
            self.dialog = None;
        }
        self.follow(computers);
        self.offer_steam(computers);
        self.adopted(computers);
        self.dialog.take_if(|dialog| {
            let is = |server: &str, status: Status| find(computers, server).is_some_and(|(_, server)| server.live.status == status);
            match dialog {
                Dialog::NewGame | Dialog::NewServer | Dialog::FromBackup => false,
                Dialog::Agree(server) | Dialog::Wipe { server, .. } => !is(server, Status::Offline),
                Dialog::Change { server, .. } => find(computers, server).is_none_or(|(_, own)| Self::has_releases(own) && own.live.status != Status::Offline),
                Dialog::World { server, name } => Self::world_of(computers, server, name).is_none(),
                Dialog::DeleteWorld { server, name } => Self::world_of(computers, server, name).is_none() || !is(server, Status::Offline),
                Dialog::SwitchWorld { server, name } => Self::world_of(computers, server, name).is_none() || !is(server, Status::Online),
                Dialog::Stop(server) => !is(server, Status::Online),
                Dialog::Download(server) => find(computers, server).is_none_or(|(_, own)| own.is_set_up || own.setup.is_some()),
                Dialog::Rename { server, .. }
                | Dialog::NameFile { server, .. }
                | Dialog::Remove(server)
                | Dialog::Message { server, .. }
                | Dialog::Level { server, .. }
                | Dialog::AddLevels(Adding { server, .. })
                | Dialog::RemoveLevel { server, .. }
                | Dialog::RemovePlugin { server, .. }
                | Dialog::ResetCycle(server)
                | Dialog::Switching { server, .. }
                | Dialog::Switched { server, .. }
                | Dialog::Allow { server, .. }
                | Dialog::Send { server, .. }
                | Dialog::Backup { server, .. }
                | Dialog::KeepAt { server, .. }
                | Dialog::NewWorld(worlds::Draft { server, .. })
                | Dialog::AddWorld { server, .. }
                | Dialog::AddPack { server, .. }
                | Dialog::RemoveWorld { server, .. }
                | Dialog::Addon(Shown { server, .. })
                | Dialog::InstallAddon(Chosen { shown: Shown { server, .. }, .. })
                | Dialog::RemoveAddon { shown: Shown { server, .. }, .. }
                | Dialog::Updates { server, .. }
                | Dialog::Pack(Packing { server, .. })
                | Dialog::DeleteFiles { server, .. }
                | Dialog::TakenFiles { server, .. }
                | Dialog::Forget { server, .. } => find(computers, server).is_none(),
            }
        });
        self.waits &= self.dialog.is_some();
        let mut step = None;
        let page = match self.shown(computers) {
            Some((computer, server)) if server.arriving => self.arriving(computer, server),
            Some((computer, server)) if server.is_set_up && self.draft.at == At::Software => self.server(computer, server, art, catalog),
            Some((computer, server)) => {
                step = Some(Place { title: self.step_title(), ..Default::default() });
                self.wizard(&key(&computer.info.id, &server.id), computer, server, art, catalog)
            }
            None => self.servers(computers, art),
        };
        let mut children = vec![page];
        children.extend(self.menu(computers));
        children.extend(self.dialogs(computers, art, catalog));
        children.extend(self.locked(computers).filter(|_| self.dialog.is_none()));
        let places = self.shown(computers).map(|(_, server)| Place { title: server.name.clone(), on_back: Action::new(Act::Back) });
        PaperPlaces { key: "view".into(), places: places.into_iter().chain(step).collect(), children }.into()
    }

    fn servers(&self, computers: &[Computer], art: &Art) -> Node {
        let new = PaperButton {
            key: "new".into(),
            variant: PaperButtonVariant::Success,
            effect: true,
            on_click: Action::new(Act::New),
            children: nodes![icon("add"), self.say("servers.new")],
            ..Default::default()
        };
        // The button is where there's nothing else to look at
        let empty = computers.iter().all(|own| own.state.servers.is_empty() && own.state.unreadable.is_none());
        let (above, below) = if empty { (Vec::new(), nodes![new]) } else { (nodes![new], Vec::new()) };
        let mut children = nodes![PaperPageHeader { icon: "dns".into(), title: self.say("servers.title"), children: above, ..Default::default() }];
        for computer in computers {
            // Its servers would say it's away, but nobody knows them yet
            let unheard = computer.state == State::default() && !matches!(computer.away, None | Some(Away::Connecting | Away::Lost(Loss::NoPanel)));
            if let Some((title, message)) = computer.why_not(&self.lang, "Game Server").filter(|_| unheard) {
                children.extend(nodes![PaperQuote {
                    variant: Some(PaperRole::Warning),
                    icon: "cloud_off".into(),
                    title,
                    children: nodes![message],
                    ..Default::default()
                }]);
            }
            if let Some(why) = &computer.state.unreadable {
                let title = WORDS.get(&self.lang, "errors.unreadableOn", &[("computer", &computer.info.name)]);
                children.extend(nodes![PaperError { title, error: why.clone(), ..Default::default() }]);
            }
        }
        let cards: Vec<Node> = computers
            .iter()
            .flat_map(|computer| computer.state.servers.iter().map(move |server| (computer, server)))
            .map(|(computer, server)| self.card(computers, computer, server, art))
            .collect();
        if !cards.is_empty() {
            children.extend(nodes![PaperGrid { key: "servers".into(), min: Some(PaperSize::CardMin), even: true, children: cards, ..Default::default() }]);
        } else if empty {
            children.extend(nodes![PaperEmptyState {
                icon: "dns".into(),
                title: self.say("servers.emptyTitle"),
                description: self.say("servers.emptyDescription"),
                children: below
            }]);
        }
        PaperPage { key: "servers".into(), width: PageWidth::Wide, children, ..Default::default() }.into()
    }

    pub fn game(server: &Server) -> Option<&'static Game> {
        games::find(&server.game)
    }

    pub fn has_commands(server: &Server) -> bool {
        Self::game(server).and_then(|game| game.runs).is_none_or(|runs| runs.has_commands())
    }

    fn subtitle(&self, server: &Server) -> String {
        let name = Self::game(server).map_or(server.game.as_str(), |game| game.name);
        // Its game isn't known before its backup is here
        let has = if server.is_set_up { software(server, &self.lang) } else { String::new() };
        // One that has only its own software is named once
        let own = if is_only(server) && !has.is_empty() { "" } else { name };
        [own, &has].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ")
    }

    fn badge(&self, computer: &Computer, server: &Server) -> PaperBadge {
        let (words, variant) = match (&computer.away, server.live.status) {
            (Some(Away::Connecting), _) => ("status.connecting", PaperBadgeVariant::Monochrome),
            (Some(Away::Lost(_)), _) => ("status.unreachable", PaperBadgeVariant::Monochrome),
            (None, _) if server.backing.as_ref().is_some_and(|own| own.step.restores()) => ("status.restoring", PaperBadgeVariant::Monochrome),
            (None, Status::Offline) if matches!(server.setup, Some(Setup::Going { .. })) => ("status.settingUp", PaperBadgeVariant::Monochrome),
            (None, Status::Offline) if server.trouble.is_some() || server.setup.is_some() => ("status.error", PaperBadgeVariant::Danger),
            (None, Status::Offline) => ("status.offline", PaperBadgeVariant::Monochrome),
            (None, Status::Starting) => ("status.starting", PaperBadgeVariant::Monochrome),
            (None, Status::Online) => ("status.online", PaperBadgeVariant::Success),
            (None, Status::Stopping) => ("status.stopping", PaperBadgeVariant::Monochrome),
            (None, Status::Restarting) => ("status.restarting", PaperBadgeVariant::Monochrome),
        };
        PaperBadge { variant, children: self.say(words), ..Default::default() }
    }

    fn players(&self, server: &Server) -> String {
        let count = server.live.players.len();
        match server.most_players() {
            Some(max) => WORDS.get(&self.lang, "servers.playersOfMax", &[("count", &count), ("max", &max)]),
            None => WORDS.get(&self.lang, "servers.players", &[("count", &count)]),
        }
    }

    /// Why nothing can be done with it, as far as that isn't its status.
    fn trouble(&self, server: &Server) -> Option<String> {
        match Self::game(server) {
            _ if server.arriving => None,
            Some(Game { runs: Some(_), .. }) if server.setup.is_some() => None,
            Some(Game { runs: Some(_), .. }) if !server.is_set_up => Some(self.say("servers.finishSetup")),
            Some(Game { runs: Some(_), .. }) => server.trouble.clone(),
            Some(game) => Some(WORDS.get(&self.lang, "servers.notYet", &[("game", &game.name)])),
            None => Some(WORDS.get(&self.lang, "servers.notYet", &[("game", &server.game)])),
        }
    }

    fn card(&self, computers: &[Computer], computer: &Computer, server: &Server, art: &Art) -> Node {
        let id = key(&computer.info.id, &server.id);
        let game = Self::game(server).filter(|game| game.runs.is_some());
        let port = WORDS.get(&self.lang, "servers.port", &[("port", &server.port())]);
        let port = match is_online(computer, server) {
            true => WORDS.get(&self.lang, "servers.portOnline", &[("port", &server.port()), ("players", &self.players(server))]),
            false => port,
        };
        let port = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: port, ..Default::default() };
        let more = PaperButton {
            key: format!("more {id}"),
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.say("common.more"),
            disabled: computer.away.is_some(),
            on_click: Action::new(Act::Menu(Menu::Server(id.clone()))),
            children: nodes![icon("more_vert")],
            ..Default::default()
        };
        let several = computers.len() > 1;
        PaperMediaCard {
            banner: art.banner(&server.game),
            banner_alt: WORDS.get(&self.lang, "servers.bannerAlt", &[("game", &Self::game(server).map_or(server.game.as_str(), |game| game.name))]),
            icon: nodes![PaperAvatar {
                src: art.icon(server),
                size: AvatarSize::Large,
                shape: AvatarShape::Square,
                fallback_icon: Self::game(server).map_or("dns", |game| game.symbol).into(),
                ..Default::default()
            }],
            // With one computer, nothing says which one anything is on
            overline: if several { computer.info.name.clone() } else { String::new() },
            overline_icon: if several { computer.info.icon.clone() } else { String::new() },
            title: server.name.clone(),
            subtitle: self.subtitle(server),
            description: match &server.setup {
                Some(Setup::Going { step, .. }) => self.step(server, *step),
                Some(Setup::Failed { why, .. }) => why.clone(),
                None => self.trouble(server).unwrap_or_default(),
            },
            badge: nodes![self.badge(computer, server)],
            footer_left: if game.is_some() && server.is_set_up { nodes![port] } else { Vec::new() },
            footer_right: nodes![more],
            disabled: computer.away.is_some(),
            effect: Some(false),
            on_click: if game.is_some() || server.arriving { Action::new(Act::Show(id.clone())) } else { Action::default() },
            key: id,
            ..Default::default()
        }
        .into()
    }

    /// A server's pages, and the menu to choose one of them.
    fn server(&self, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Node {
        let id = key(&computer.info.id, &server.id);
        let kinds = Self::addons_of(server).map(|(_, kinds)| kinds).unwrap_or_default();
        let kinds = |of_world: bool| kinds.iter().filter(move |kind| kind.of_world == of_world).map(|kind| (Tab::Addons(kind.id.into()), kind.symbol));
        let loader = Self::loader_of(server).map(|_| (Tab::Loader, "settings_applications"));
        let map = (Self::map_of(server).is_some() || Self::terrain_of(server).is_some()).then_some((Tab::Map, "map"));
        let mods = Self::modded_of(server).map(|_| (Tab::Mods, "extension"));
        let levels = Self::levels_of(server).and_then(|own| own.cycles()).map(|_| (Tab::Maps, "map"));
        let crossplay = Self::crossplay_of(server).map(|_| (Tab::Crossplay, "devices"));
        let packs = Self::packs_of(server).map(|_| (Tab::Modpacks, modpacks::SYMBOL));
        let runs = Self::game(server).and_then(|game| game.runs);
        let worlds = runs.and_then(|runs| runs.worlds()).map(|_| (Tab::Worlds, "public"));
        let rules = runs.and_then(|runs| runs.rules(&server.choice.version)).map(|_| (Tab::GameRules, "list_alt_check"));
        let has_more = choosing::fields(server).iter().any(|field| field.page == games::options::Page::Advanced);
        let more = has_more.then_some((Tab::Advanced, "settings"));
        let ours = [(Tab::Options, "tune"), (Tab::Files, "folder"), (Tab::Logs, "description"), (Tab::Backups, "backup"), (Tab::Automation, "schedule")];
        let (is_steam, chat) = (Self::steam_of(server).is_some(), Self::has_commands(server).then_some((Tab::Chat, "chat")));
        let groups: [(&str, Vec<(Tab, &str)>); 5] = [
            ("", vec![(Tab::Overview, "dashboard")]),
            ("play", chat.into_iter().chain([(Tab::Players, "group")]).chain(levels).chain(map).chain(crossplay).collect()),
            ("world", worlds.into_iter().chain(rules).chain(kinds(true)).collect()),
            (
                "software",
                [(Tab::Versions, if is_steam { "update" } else { "deployed_code" })]
                    .into_iter()
                    .chain(loader)
                    .chain(mods)
                    .chain(kinds(false))
                    .chain(packs)
                    .collect(),
            ),
            ("server", ours.into_iter().chain(more).collect()),
        ];
        let mut children = Vec::new();
        for (group, tabs) in groups.into_iter().filter(|(_, tabs)| !tabs.is_empty()) {
            if !group.is_empty() {
                children.extend(nodes![PaperListLabel { children: self.say(&format!("tabGroups.{group}")) }]);
            }
            for (tab, symbol) in tabs {
                let value = tab.name();
                let words = match tab {
                    Tab::Addons(kind) => format!("addons.kinds.{kind}"),
                    Tab::Versions if is_steam => "tabs.updates".into(),
                    _ => format!("tabs.{value}"),
                };
                children.extend(nodes![PaperListItem { value, icon: symbol.into(), children: self.say(&words), ..Default::default() }]);
            }
        }
        let menu = PaperList {
            key: "pages".into(),
            variant: ListVariant::Menu,
            value: self.tab.name(),
            scrollable: true,
            on_value_change: Action::new(Act::Tab),
            children,
            ..Default::default()
        };
        let page = match &self.tab {
            Tab::Overview => self.overview(&id, computer, server, art),
            Tab::Chat => self.chat_page(&id, computer, server),
            Tab::Players => self.players_page(&id, computer, server),
            Tab::Maps => self.cycle_page(&id, computer, server),
            Tab::Map if Self::terrain_of(server).is_some() => self.ground_page(&id, computer, server),
            Tab::Map => self.map_page(&id, computer, server),
            Tab::Worlds => self.worlds_page(&id, computer, server),
            Tab::GameRules => self.rules_page(&id, computer, server),
            Tab::Addons(kind) => self.addons_page(&id, computer, server, kind),
            Tab::Modpacks => self.packs_page(&id, computer, server, art, catalog),
            Tab::Versions => self.versions_page(&id, computer, server, catalog),
            Tab::Loader => self.loader_page(&id, computer, server),
            Tab::Mods => self.mods_page(&id, computer, server),
            Tab::Crossplay => self.crossplay_page(&id, computer, server),
            Tab::Backups => self.backups_page(&id, computer, server),
            Tab::Automation => self.automation_page(&id, computer, server),
            Tab::Options | Tab::Advanced => self.options_page(&id, computer, server),
            Tab::Files => self.files_page(&id, computer, server),
            Tab::Logs => self.logs_page(&id, computer, server),
        };
        PaperPanel { key: format!("server {id}"), menu: nodes![menu], children: vec![page] }.into()
    }

    fn overview(&self, id: &str, computer: &Computer, server: &Server, art: &Art) -> Node {
        let mut above = nodes![self.address(id, computer, server, art), self.controls(id, computer, server)];
        above.extend(self.setup(id, server, computer.away.is_some()));
        if is_online(computer, server) {
            above.extend(self.stats(computer, server));
        }
        let away = self.away(computer);
        if away.is_some() {
            above.extend(away);
        } else if let Some(trouble) = self.trouble(server) {
            above.extend(nodes![PaperError { title: trouble, ..Default::default() }]);
        }
        above.extend(self.shut(server));
        above.extend(self.message_stays(server).map(Node::from));
        if let Some(moved) = server.live.moved {
            let title = WORDS.get(&self.lang, "server.portMoved", &[("from", &moved.from), ("to", &moved.to)]);
            let join = WORDS.get(&self.lang, "server.playersJoinOn", &[("port", &moved.to)]);
            let next = WORDS.get(&self.lang, "server.nextStart", &[("span", &moved.from)]);
            above.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "swap_horiz".into(),
                title,
                children: nodes![format!("{join} {next}")],
                ..Default::default()
            }]);
        }
        let runs = Self::game(server).and_then(|game| game.runs);
        for own in runs.iter().flat_map(|runs| runs.beside()) {
            let (Some(to), Some(from)) = (server.live.own.get(own.id), server.facts.own.get(own.id)) else { continue };
            if to == from {
                continue;
            }
            let label = self.say(own.label);
            let title = WORDS.get(&self.lang, "server.portMovedNamed", &[("label", &label), ("from", &from), ("to", &to)]);
            let uses = WORDS.get(&self.lang, "server.usesPort", &[("span", &to)]);
            let next = WORDS.get(&self.lang, "server.nextStart", &[("span", &from)]);
            let (variant, children) = (Some(PaperRole::Warning), nodes![format!("{uses} {next}")]);
            above.extend(nodes![PaperQuote { variant, icon: "swap_horiz".into(), title, children, ..Default::default() }]);
        }
        if let Some(own) = runs.filter(|_| is_online(computer, server)).and_then(|runs| runs.notice(&server.facts, &server.live, &self.lang)) {
            above.extend(nodes![PaperQuote { icon: own.icon.into(), title: own.title, children: nodes![own.body], ..Default::default() }]);
        }
        let stopped = server.live.status == Status::Offline;
        let empty = PaperEmptyState {
            icon: "terminal".into(),
            title: self.say(if stopped { "server.stoppedTitle" } else { "server.emptyTitle" }),
            description: self.say(if stopped { "server.stoppedDescription" } else { "server.emptyDescription" }),
            ..Default::default()
        };
        let console = PaperConsole {
            key: format!("console {id}"),
            file: key(&computer.info.id, &format!("{}/{}", console::FILE, server.id)),
            show_input: Self::has_commands(server),
            placeholder: self.say(runs.filter(|runs| runs.has_commands()).map_or("server.command", |runs| runs.placeholder())),
            prompt: if runs.is_some_and(|runs| runs.broadcasts()) { "campaign" } else { "chevron_right" }.into(),
            on_command: Action::new(Act::Command(id.into())),
            empty: nodes![empty],
            ..Default::default()
        };
        let children = nodes![
            PaperFlex { key: "above".into(), gap: PaperSpacing::Full, scrollable: true, children: above, ..Default::default() },
            PaperCard { key: "console".into(), flex: true, min_height: Some(PaperSize::FieldWide), children: nodes![console], ..Default::default() },
        ];
        PaperPage { key: "overview".into(), fill: PageFill::Wide, children, ..Default::default() }.into()
    }

    /// It couldn't start, as something else runs its world.
    fn locked(&self, computers: &[Computer]) -> Option<Node> {
        let (computer, server) = self.shown(computers).filter(|(_, own)| self.tab == Tab::Overview && own.lock != Lock::Free)?;
        let does = |to: To| Action::new(Act::Do(key(&computer.info.id, &server.id), to));
        let body = PaperText { preset: PaperTextPreset::Body, children: self.say("locked.body"), ..Default::default() };
        let footer = nodes![
            PaperButton { on_click: does(To::LeaveLocked), children: nodes![self.say("locked.leave")], ..Default::default() },
            PaperButton {
                key: "sure".into(),
                variant: PaperButtonVariant::Danger,
                disabled: server.lock == Lock::Ending,
                on_click: does(To::Free),
                children: nodes![icon("skull"), self.say("locked.free")],
                ..Default::default()
            }
        ];
        let (title, on_close) = (self.say("locked.title"), does(To::LeaveLocked));
        Some(PaperModal { key: "locked".into(), title, size: ModalSize::Small, on_close, children: nodes![body], footer, ..Default::default() }.into())
    }

    /// Nobody can join, as nobody is on its whitelist.
    fn shut(&self, server: &Server) -> Option<Node> {
        let words = match server.facts.shut? {
            Shut::Everyone => "shut.everyone",
            Shut::AllButOperators => "shut.allButOperators",
        };
        let button = |words: &str, tab: Tab| PaperButton { on_click: Action::new(Act::GoTo(tab)), children: nodes![self.say(words)], ..Default::default() };
        let buttons = nodes![button("shut.add", Tab::Players), button("shut.options", Tab::Options)];
        let children = nodes![format!("{} {}", self.say(words), self.say("shut.advice")), PaperFlex { wrap: true, ..row(PaperSpacing::Half, buttons) }];
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
        Some(PaperQuote { variant: Some(PaperRole::Warning), icon: "lock".into(), title: self.say("shut.title"), children, ..Default::default() }.into())
    }

    pub fn away(&self, computer: &Computer) -> Option<Node> {
        let (title, message) = computer.why_not(&self.lang, "Game Server")?;
        Some(PaperQuote { variant: Some(PaperRole::Warning), icon: "cloud_off".into(), title, children: nodes![message], ..Default::default() }.into())
    }

    /// One that's made from a backup, or couldn't be.
    fn arriving(&self, computer: &Computer, server: &Server) -> Node {
        let (id, away) = (key(&computer.info.id, &server.id), computer.away.is_some());
        let mut children: Vec<Node> = self.away(computer).into_iter().collect();
        children.extend(self.arrival(&id, server, away));
        PaperPage { key: "arriving".into(), children, ..Default::default() }.into()
    }

    fn arrival(&self, id: &str, server: &Server, away: bool) -> Vec<Node> {
        if server.backing.is_some() {
            return self.backing(id, server, away).into_iter().collect();
        }
        let remove = PaperButton {
            key: "give up".into(),
            disabled: away,
            on_click: Action::new(Act::Do(id.into(), To::Remove)),
            children: nodes![self.say("common.remove")],
            ..Default::default()
        };
        let why = if let Some(Setup::Failed { why, .. }) = &server.setup { why.as_str() } else { "" };
        nodes![
            PaperError { title: self.say("errors.restore"), error: why.into(), ..Default::default() },
            PaperFlex { justify: Justify::End, ..row(PaperSpacing::Half, nodes![remove]) }
        ]
    }

    fn address(&self, id: &str, computer: &Computer, server: &Server, art: &Art) -> PaperCard {
        let address = address(computer, server);
        let place = row(
            PaperSpacing::Half,
            nodes![
                PaperText { size: Some(3), weight: Some(600), children: address.clone(), ..Default::default() },
                PaperCopyButton { text: address, title: self.say("server.copyAddress"), ..Default::default() }
            ],
        );
        let mut words = nodes![place];
        words.extend(self.message(id, server, computer.away.is_some()).map(Node::from));
        words.extend(self.level(id, computer, server));
        let quiet = |size, children| PaperText { size, color: Some(PaperColor::TextSubtle), children, ..Default::default() };
        if server.facts.message.is_empty()
            && let Some(none) = Self::game(server).and_then(|game| game.runs?.no_message())
        {
            words.extend(nodes![quiet(Some(4), self.say(none))]);
        }
        if words.len() < 2 && !server.facts.message.is_empty() {
            let code = Self::game(server).and_then(|game| game.runs?.code(&server.live)).filter(|_| server.live.status == Status::Online);
            words.push(match code {
                None => quiet(Some(4), server.facts.message.clone()).into(),
                Some(code) => {
                    let own = quiet(Some(4), WORDS.get(&self.lang, "server.joinCode", &[("code", &code)]));
                    let copy = PaperCopyButton { text: code, title: self.say("server.copyJoinCode"), ..Default::default() };
                    let all = nodes![quiet(Some(4), server.facts.message.clone()), row(PaperSpacing::Onefourth, nodes![own, copy])];
                    PaperFlex { wrap: true, ..row(PaperSpacing::Half, all) }.into()
                }
            });
        }
        let listed = Self::game(server).and_then(|game| game.runs?.listing()?.icon).is_some_and(|_| server.is_set_up && computer.away.is_none());
        let avatar = PaperAvatar {
            key: "icon".into(),
            src: art.icon(server),
            tile: String::new(),
            alt: self.say("listing.icon"),
            size: AvatarSize::Xlarge,
            shape: AvatarShape::Square,
            fallback_icon: if listed { "image" } else { Self::game(server).map_or("dns", |game| game.symbol) }.into(),
            accent: None,
            picks: Some(FileKind::File),
            edit_label: self.say("listing.changeIcon"),
            on_edit: if listed { Action::new(Act::PickIcon(id.into())) } else { Action::default() },
            on_context_menu: if listed { Action::new(Act::Menu(Menu::IconOf(id.into()))) } else { Action::default() },
        };
        let words = PaperFlex { gap: PaperSpacing::Onefourth, grow: true, children: words, ..Default::default() };
        PaperCard { children: nodes![row(PaperSpacing::Threefourths, nodes![avatar, words])], ..Default::default() }
    }

    /// Stops it, once that's sure when there are players on it.
    pub fn stop(&self, id: &str, server: &Server) -> Action {
        let asks = server.live.status == Status::Online && !server.live.players.is_empty();
        Action::new(if asks { Act::Ask(Dialog::Stop(id.into())) } else { Act::Do(id.into(), To::Stop) })
    }

    fn controls(&self, id: &str, computer: &Computer, server: &Server) -> PaperFlex {
        let away = computer.away.is_some();
        let does = |to: To| Action::new(Act::Do(id.into(), to));
        let status = server.live.status;
        let mut buttons = match status {
            // What stops that is with how it goes
            Status::Offline if matches!(server.setup, Some(Setup::Going { .. })) => Vec::new(),
            Status::Offline => {
                let asks = Self::game(server)
                    .and_then(|game| game.runs)
                    .and_then(|runs| runs.agreement())
                    .filter(|_| server.is_set_up && !server.facts.agreed && server.trouble.is_none());
                let start = if asks.is_some() { Action::new(Act::Ask(Dialog::Agree(id.into()))) } else { does(To::Start { agree: false }) };
                nodes![PaperButton {
                    disabled: away,
                    effect: true,
                    on_click: start,
                    children: nodes![icon("power"), self.say("common.start")],
                    ..Default::default()
                }]
            }
            _ => {
                let stopping = status == Status::Stopping;
                nodes![PaperButton {
                    variant: PaperButtonVariant::Danger,
                    disabled: away,
                    busy: stopping,
                    on_click: self.stop(id, server),
                    children: nodes![icon("stop"), self.say(if stopping { "server.stopping" } else { "common.stop" })],
                    ..Default::default()
                }]
            }
        };
        if status == Status::Online {
            let tool = |symbol: &str, words: &str, variant, busy, to| PaperButton {
                icon: true,
                variant,
                busy,
                disabled: away,
                title: self.say(words),
                on_click: does(to),
                children: nodes![icon(symbol)],
                ..Default::default()
            };
            buttons.extend(nodes![tool("restart_alt", "common.restart", PaperButtonVariant::Warning, false, To::Restart)]);
            if Self::game(server).and_then(|game| game.runs).is_some_and(|runs| !runs.save().is_empty()) {
                buttons.extend(nodes![tool("save", "common.save", PaperButtonVariant::Primary, server.saving, To::Save)]);
            }
        }
        let mut badges = nodes![self.badge(computer, server)];
        let own = Self::game(server).and_then(|game| game.runs?.badge(&server.facts)).map(|words| self.say(words));
        for words in [version(server, &self.lang), own.unwrap_or_else(|| server.facts.software.clone())] {
            if !words.is_empty() {
                badges.extend(nodes![PaperBadge { children: words, ..Default::default() }]);
            }
        }
        let group = |gap, children| PaperFlex { wrap: true, ..row(gap, children) };
        PaperFlex {
            justify: Justify::SpaceBetween,
            wrap: true,
            ..row(PaperSpacing::Half, nodes![group(PaperSpacing::Half, buttons), group(PaperSpacing::Onefourth, badges)])
        }
    }

    /// How it's running, when its game measures that.
    fn looks_at_measures(server: &Server) -> Vec<Look> {
        let measured = server.live.status == Status::Online && Self::game(server).and_then(|game| game.runs?.measures()).is_some();
        measured.then(|| Look::Measures { server: server.id.clone() }).into_iter().collect()
    }

    /// What was measured of it last.
    pub fn measured(computer: &Computer, server: &Server) -> Option<Result<Value, String>> {
        let Some(Seen::Measures(own)) = Self::looks_at_measures(server).first().and_then(|look| computer.seen(look)) else { return None };
        Some(own.clone())
    }

    /// Four things about one that's on, and why the two that its game measures aren't there.
    fn stats(&self, computer: &Computer, server: &Server) -> Vec<Node> {
        let live = &server.live;
        let players = match live.max_players.or(server.facts.most) {
            Some(max) => format!("{} / {max}", live.players.len()),
            None => live.players.len().to_string(),
        };
        let up = uptime(server).unwrap_or_default().as_secs();
        let tile =
            |symbol: &str, words: &str, value: String| Node::from(PaperStatTile { icon: symbol.into(), label: self.say(words), value, ..Default::default() });
        // Two pairs: side by side when all four fit, or else one over the other, never three and one
        let pair = |children| PaperGrid { columns: Some(2), children, ..Default::default() };
        let Some(runs) = Self::game(server).and_then(|game| game.runs) else { return Vec::new() };
        let own = match runs.measures().map(|own| (own, Self::measured(computer, server))) {
            None => runs.tiles_now(&server.facts, live, &self.lang).map(|tile| (tile, None)),
            Some((own, Some(Ok(now)))) => own.tiles(&now, &self.lang),
            // Nobody knows yet
            Some((_, None)) => return Vec::new(),
            Some((_, Some(Err(why)))) => {
                let on_action = Action::new(Act::Do(key(&computer.info.id, &server.id), To::Measure));
                return nodes![PaperError { action: self.say("common.tryAgain"), on_action, ..self.trouble_with("server.healthFailed", &why) }];
            }
        };
        let own = own.map(|(Tile { icon, label, value }, tone)| Node::from(PaperStatTile { icon: icon.into(), label, value, tone, ..Default::default() }));
        let mut all: Vec<Node> =
            iter::once(tile("group", "server.players", players)).chain(own).chain([tile("schedule", "server.uptime", lasted(&self.lang, up))]).collect();
        let second = pair(all.split_off(all.len() / 2));
        let first = pair(all);
        nodes![PaperGrid { min: Some(PaperSize::CardMin), fit: true, children: nodes![first, second], ..Default::default() }]
    }

    fn menu(&self, computers: &[Computer]) -> Option<Node> {
        let menu = self.menu.as_ref()?;
        let (Menu::Server(id) | Menu::IconOf(id) | Menu::WorldFor(id)) = menu;
        let (computer, server) = find(computers, id)?;
        let away = computer.away.is_some();
        let item = |symbol: &str, words: &str, disabled: bool, act: Act| PaperContextMenuItem {
            icon: symbol.into(),
            disabled,
            on_click: Action::new(act),
            children: self.say(words),
            ..Default::default()
        };
        let on_close = Action::new(Act::CloseMenu);
        if let Menu::IconOf(_) = menu {
            let change = PaperContextMenuItem { picks: Some(FileKind::File), ..item("image", "listing.change", away, Act::PickIcon(id.clone())) };
            let gone = Act::Do(id.clone(), To::List { message: None, icon: NewIcon::Remove });
            let remove = PaperContextMenuItem { danger: true, ..item("delete", "common.remove", away || server.facts.icon.is_empty(), gone) };
            return Some(PaperContextMenu { key: "icon menu".into(), on_close, children: nodes![change, remove], ..Default::default() }.into());
        }
        if let Menu::WorldFor(_) = menu {
            let upload =
                |symbol: &str, words: &str, picks| PaperContextMenuItem { picks: Some(picks), ..item(symbol, words, away, Act::UploadWorld(id.clone())) };
            let children = nodes![upload("folder_zip", "worlds.uploadZip", FileKind::File), upload("folder", "worlds.uploadFolder", FileKind::Folder)];
            return Some(PaperContextMenu { key: "world menu".into(), target: "upload world".into(), on_close, children, ..Default::default() }.into());
        }
        let runs = Self::game(server).is_some_and(|game| game.runs.is_some());
        let children = nodes![
            item("open_in_new", "common.open", away || !runs, Act::Show(id.clone())),
            item("edit", "common.rename", away, Act::Ask(Dialog::Rename { server: id.clone(), name: server.name.clone() })),
            PaperSeparator::default(),
            PaperContextMenuItem { danger: true, ..item("delete", "common.remove", away, Act::Ask(Dialog::Remove(id.clone()))) }
        ];
        Some(PaperContextMenu { key: format!("menu {id}"), target: format!("more {id}"), placement: MenuPlacement::BelowRight, on_close, children }.into())
    }

    /// The dialog that's open, over the one that it's from.
    fn dialogs(&self, computers: &[Computer], art: &Art, catalog: &Catalog) -> Vec<Node> {
        let under = match &self.dialog {
            Some(Dialog::NewGame) => return vec![self.games_dialog(art)],
            Some(Dialog::NewServer) => return [self.games_dialog(art)].into_iter().chain(self.new_server_dialog(computers)).collect(),
            Some(own) => match Self::under(own) {
                Some(Dialog::Addon(shown)) => self.addon_dialog(computers, &shown),
                Some(Dialog::World { server, name }) => self.world_dialog(computers, &server, &name),
                _ => None,
            },
            None => None,
        };
        under.into_iter().chain(self.dialog(computers, catalog)).collect()
    }

    /// How players of another edition are named on a server, when they're let in.
    pub fn naming<'a>(computers: &'a [Computer], id: &str) -> Option<&'a Naming> {
        let (computer, server) = find(computers, id)?;
        let Some(Seen::Players { naming, .. }) = computer.seen(&Look::Players { server: server.id.clone() }) else { return None };
        naming.as_ref().ok()?.as_ref()
    }

    /// The dialog that this one was opened from, and is over.
    fn under(dialog: &Dialog) -> Option<Dialog> {
        match dialog {
            Dialog::InstallAddon(Chosen { shown, over: true, .. }) | Dialog::RemoveAddon { shown, over: true } => Some(Dialog::Addon(shown.clone())),
            Dialog::DeleteWorld { server, name } | Dialog::SwitchWorld { server, name } => Some(Dialog::World { server: server.clone(), name: name.clone() }),
            _ => None,
        }
    }

    /// Closes the dialog that's open, and goes back to the one that it's from.
    pub fn close_dialog(&mut self) -> Option<Dialog> {
        let own = self.dialog.take();
        self.dialog = own.as_ref().and_then(Self::under);
        self.waits = false;
        own
    }

    fn dialog(&self, computers: &[Computer], catalog: &Catalog) -> Option<Node> {
        let text = |words: String| Node::from(PaperText { preset: PaperTextPreset::Body, children: words, ..Default::default() });
        let named = |server: &str, words: &str| {
            let (_, server) = find(computers, server)?;
            Some((server, WORDS.get(&self.lang, words, &[("name", &server.name)])))
        };
        let (title, children, words, variant, act) = match self.dialog.as_ref()? {
            Dialog::NewGame | Dialog::NewServer => return None,
            Dialog::FromBackup => return Some(self.backup_dialog(computers)),
            Dialog::Download(server) => return find(computers, server).and_then(|(computer, own)| self.download_dialog(server, computer, own)),
            Dialog::Change { server, choice, back_up } => {
                let (computer, own) = find(computers, server)?;
                return Some(self.change_dialog(server, computer, own, choice, *back_up, catalog));
            }
            Dialog::Switching { server, choice, before, .. } => {
                let (computer, own) = find(computers, server)?;
                return Some(self.switching_dialog(server, computer, own, choice, before, catalog));
            }
            Dialog::Switched { server, choice, had } => return Some(self.switched_dialog(server, find(computers, server)?.1, choice, *had)),
            Dialog::World { server, name } => return self.world_dialog(computers, server, name),
            Dialog::NewWorld(draft) => return self.new_world_dialog(computers, draft),
            Dialog::AddWorld { server, name, about, .. } => return self.upload_dialog(computers, server, name, about),
            Dialog::AddPack { offered, .. } => return Some(self.add_pack_dialog(offered)),
            Dialog::DeleteWorld { server, name } => {
                let world = Self::world_of(computers, server, name)?;
                let body = self.delete_world_words(find(computers, server)?.1, world)?;
                let act = Act::Do(server.clone(), To::World(Deed::Delete(name.clone())));
                (WORDS.get(&self.lang, "worlds.deleteTitle", &[("title", &world.title())]), vec![text(body)], "common.delete", PaperButtonVariant::Danger, act)
            }
            Dialog::SwitchWorld { server, name } => {
                let title = WORDS.get(&self.lang, "worlds.switchTitle", &[("title", &Self::world_of(computers, server, name)?.title())]);
                let online = WORDS.get(&self.lang, "worlds.switchOnline", &[("count", &find(computers, server)?.1.live.players.len())]);
                (title, vec![text(online)], "worlds.switchNow", PaperButtonVariant::Danger, Self::switch_world(server, name))
            }
            Dialog::TakenFiles { names, .. } => {
                let answer = |own| Action::new(Act::Files(FilesAct::Answer(own)));
                return Some(folders::taken_dialog(&self.lang, names, Action::new(Act::CloseDialog), answer));
            }
            Dialog::DeleteFiles { server: id, paths } => {
                let (_, server) = find(computers, id)?;
                let (title, body) = self.delete_files_dialog(server, paths);
                let act = Act::Do(id.clone(), To::Files(Filing::Delete(paths.clone())));
                (title, body.into_iter().map(text).collect(), "common.delete", PaperButtonVariant::Danger, act)
            }
            Dialog::Wipe { server, learned } => return self.wipe_dialog(computers, server, *learned),
            Dialog::RemoveWorld { server, trash, name } => {
                let act = Act::Do(server.clone(), To::World(Deed::Remove { trash: trash.clone(), name: name.clone() }));
                let title = WORDS.get(&self.lang, "worlds.removeTitle", &[("name", name)]);
                (title, vec![text(self.say("worlds.removeBody"))], "worlds.remove", PaperButtonVariant::Danger, act)
            }
            Dialog::Addon(shown) => return self.addon_dialog(computers, shown),
            Dialog::InstallAddon(own) => return self.install_dialog(computers, own),
            Dialog::RemoveAddon { shown, .. } => return self.remove_dialog(computers, shown),
            Dialog::Updates { server, kind, updated } => return self.updates_dialog(computers, server, kind, updated),
            Dialog::Pack(own) => return self.pack_dialog(computers, own, catalog),
            Dialog::Agree(id) => {
                let (_, server) = find(computers, id)?;
                let agreement = Self::game(server)?.runs?.agreement()?;
                let children = nodes![
                    text(WORDS.get(&self.lang, "dialogs.agreementRequired", &[("holder", &agreement.holder)])),
                    PaperLink { href: agreement.url.into(), children: self.say("dialogs.readAgreement"), ..Default::default() }
                ];
                (agreement.name.into(), children, "dialogs.acceptAndStart", PaperButtonVariant::Primary, Act::Do(id.clone(), To::Start { agree: true }))
            }
            Dialog::Stop(id) => {
                let (server, title) = named(id, "dialogs.stopTitle")?;
                let online = WORDS.get(&self.lang, "dialogs.playersOnline", &[("count", &server.live.players.len())]);
                (title, vec![text(online)], "common.stop", PaperButtonVariant::Danger, Act::Do(id.clone(), To::Stop))
            }
            Dialog::Rename { name, .. } => {
                let input = PaperInput {
                    key: "name".into(),
                    label: self.say("dialogs.name"),
                    value: name.clone(),
                    full_width: true,
                    auto_focus: true,
                    on_input: Action::new(Act::Typed),
                    on_submit: Action::new(Act::Rename),
                    ..Default::default()
                };
                (self.say("dialogs.renameTitle"), nodes![input], "dialogs.saveName", PaperButtonVariant::Primary, Act::Rename)
            }
            Dialog::NameFile { named, name, .. } => {
                let (title, input, does) = self.name_file_dialog(named, name);
                (title, vec![input], does, PaperButtonVariant::Primary, Act::Files(FilesAct::Name))
            }
            Dialog::Allow { server, name, crosses, wrong } => {
                let own = |java: &'static str, bedrock: &'static str| self.say(if *crosses { bedrock } else { java });
                let input = PaperInput {
                    key: "username".into(),
                    icon: "person".into(),
                    label: own("players.username", "players.gamertag"),
                    value: name.clone(),
                    error: if *wrong { own("players.badName", "players.badGamertag") } else { String::new() },
                    full_width: true,
                    auto_focus: true,
                    on_input: Action::new(Act::Typed),
                    on_submit: Action::new(Act::Allow),
                    ..Default::default()
                };
                let about = PaperText {
                    size: Some(2),
                    color: Some(PaperColor::TextSubtle),
                    children: own("players.aboutUsername", "players.aboutGamertag"),
                    ..Default::default()
                };
                let mut children = nodes![PaperFlex { gap: PaperSpacing::Half, children: nodes![input, about], ..Default::default() }];
                if Self::naming(computers, server).is_some() {
                    let item = |value: &str, icon: &str, name: &str| {
                        Node::from(PaperSelectorItem { value: value.into(), icon: nodes![self::icon(icon)], children: name.into(), ..Default::default() })
                    };
                    let edition = PaperSelector {
                        key: "edition".into(),
                        direction: Direction::Horizontal,
                        value: if *crosses { BEDROCK } else { "java" }.into(),
                        on_value_change: Action::new(Act::Edition),
                        children: vec![item("java", "computer", "Java"), item(BEDROCK, "sports_esports", "Bedrock")],
                    };
                    children.insert(0, edition.into());
                }
                let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
                (self.say("players.allowTitle"), children, "players.add", PaperButtonVariant::Primary, Act::Allow)
            }
            Dialog::Send { server, who, .. } if find(computers, server).is_some_and(|(_, own)| Self::plain_of(own).is_some()) => {
                let (title, body) = self.plain_ban_dialog(find(computers, server)?.1, who);
                (title, vec![body], "players.ban", PaperButtonVariant::Danger, Act::Send)
            }
            Dialog::Send { server, who, ban, why } => {
                let (_, own) = find(computers, server)?;
                let takes_why = Self::game(own).and_then(|game| game.runs).is_none_or(|runs| runs.players().takes_why(&own.choice.version));
                let input = PaperInput {
                    key: "why".into(),
                    label: self.say("players.reason"),
                    value: why.clone(),
                    full_width: true,
                    auto_focus: true,
                    on_input: Action::new(Act::Typed),
                    on_submit: Action::new(Act::Send),
                    ..Default::default()
                };
                let title = WORDS.get(&self.lang, if *ban { "players.banTitle" } else { "players.kickTitle" }, &[("name", &who.name)]);
                let body = if takes_why { input.into() } else { text(self.say(if *ban { "players.banBody" } else { "players.kickBody" })) };
                (title, vec![body], if *ban { "players.ban" } else { "players.kick" }, PaperButtonVariant::Danger, Act::Send)
            }
            Dialog::Forget { server, who } => {
                let title = WORDS.get(&self.lang, "players.forgetTitle", &[("name", &who.name)]);
                let act = Act::Order(server.clone(), Order::Forget(who.clone()));
                (title, vec![text(self.say("players.forgetBody"))], "players.forgetSure", PaperButtonVariant::Danger, act)
            }
            Dialog::KeepAt { server, at, .. } => return self.places_dialog(computers, server, at),
            Dialog::Backup { server, at, made, restore } => {
                let place = find(computers, server)?.0.state.keeps.iter().find(|own| own.id == at.place).map(|own| own.name.clone()).unwrap_or_default();
                let (title, body, sure, to) = match restore {
                    true => ("backups.restoreTitle", "backups.restoreBody", "backups.restore", To::Restore(at.clone())),
                    false => ("backups.removeTitle", "backups.removeBody", "common.delete", To::RemoveBackup(at.clone())),
                };
                let say = |words: &str| WORDS.get(&self.lang, words, &[("date", &lang::date(*made)), ("location", &place)]);
                (say(title), vec![text(say(body))], sure, PaperButtonVariant::Danger, Act::Do(server.clone(), to))
            }
            Dialog::Level { server, name, finding } => return self.level_dialog(computers, server, name, finding),
            Dialog::AddLevels(own) => return self.add_levels_dialog(computers, own),
            Dialog::RemoveLevel { title, .. } => {
                let say = |words: &str| WORDS.get(&self.lang, words, &[("map", title)]);
                (
                    say("levels.removeMap"),
                    vec![text(say("levels.removeWorkshopBody"))],
                    "common.remove",
                    PaperButtonVariant::Danger,
                    Act::Levels(LevelsAct::Remove),
                )
            }
            Dialog::RemovePlugin { server, file, title } => {
                let [title, body] = self.remove_plugin_dialog(find(computers, server)?.1, file, title);
                (title, vec![text(body)], "common.remove", PaperButtonVariant::Danger, Act::Mods(server.clone(), ModsAct::Remove))
            }
            Dialog::ResetCycle(_) => {
                let body = vec![text(self.say("levels.resetBody"))];
                (self.say("levels.resetTitle"), body, "levels.useGameCycle", PaperButtonVariant::Danger, Act::Levels(LevelsAct::Reset))
            }
            Dialog::Message { server, message } => {
                let input = self.message_input(find(computers, server)?.1, message.clone())?;
                let words = Self::game(find(computers, server)?.1)?.runs?.listing()?.words;
                (self.say(&format!("{words}.title")), input, "common.save", PaperButtonVariant::Primary, Act::Message)
            }
            Dialog::Remove(id) => {
                let (_, title) = named(id, "dialogs.removeTitle")?;
                (
                    title,
                    nodes![PaperText { children: self.say("dialogs.removeBody"), ..Default::default() }],
                    "dialogs.remove",
                    PaperButtonVariant::Primary,
                    Act::Do(id.clone(), To::Remove),
                )
            }
        };
        let close = Action::new(Act::CloseDialog);
        let cancel =
            PaperButton { variant: PaperButtonVariant::Text, on_click: close.clone(), children: nodes![self.say("common.cancel")], ..Default::default() };
        let lacks = matches!(&self.dialog, Some(Dialog::Rename { name: typed, .. } | Dialog::Allow { name: typed, .. }) if typed.trim().is_empty());
        let of_message = if let Some(Dialog::Message { server, message }) = &self.dialog { Some((find(computers, server)?.1, message)) } else { None };
        let is_plain = of_message.and_then(|(server, _)| Self::game(server)?.runs?.listing()).is_some_and(|own| own.is_plain());
        let same = of_message.is_some_and(|(server, message)| self.is_same_message(server, message.as_deref()));
        let unable = matches!(&self.dialog, Some(Dialog::Send { server, ban: true, .. }) if self.lacks_server(find(computers, server)?.1));
        let sure = PaperButton {
            key: "sure".into(),
            variant,
            disabled: lacks || same || unable,
            busy: self.waits,
            on_click: Action::new(act),
            children: nodes![self.say(words)],
            ..Default::default()
        };
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
        let size = match self.dialog {
            Some(Dialog::Message { .. }) if is_plain => ModalSize::Small,
            Some(Dialog::Rename { .. } | Dialog::Remove(_) | Dialog::Message { .. }) => ModalSize::Medium,
            _ => ModalSize::Small,
        };
        Some(Self::modal(title, size, children, nodes![cancel, sure]))
    }
}
