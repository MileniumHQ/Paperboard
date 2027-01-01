//! The servers of Valve's Source games, which Steam has. What sets one game apart from the others is what a `Source` says.
//!
//! In the server's folder, `install` has what Steam got. The rest is the owner's, and is linked into there: the logs, and
//! what the game keeps of its own. `players.json` and `bans.json` are the panel's.
mod cycle;
mod files;
mod launch;
mod libraries;
mod maps;
mod mods;
mod options;
mod output;
mod people;
mod players;
mod second;
mod vpk;
mod wiki;

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use anyhow::Result;
use paper::ConsoleLineType;
use serde_json::{Map, Value};

use self::people::Game;
use super::{
    Hosts, Icon, Its, Job, Keep, Launch, Levels, Mods, Pending, Players, Run, Runs, Said, Software, Steps, Tile,
    options::Field,
    release::FOLDER,
    steam::{self, App, BUILD},
};
use crate::{
    WORDS,
    words::{Facts, Live, Moved, Runtime},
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
    /// Such as `[U:1:15]`.
    Third,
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
            Self::Third => id.strip_prefix("[U:1:").and_then(|own| own.strip_suffix(']')).is_some_and(is_number),
        }
    }
}

/// Where a game has pictures of its maps, with `{map}` for the name of one.
enum Pictures {
    Its {
        /// In this archive.
        archive: &'static str,
        path: &'static str,
        /// And beside it, for a map that someone added.
        loose: Option<&'static str>,
    },
    /// On the page of a wiki, which also says what people call them.
    Wiki(Wiki),
}

struct Wiki {
    /// The service in the manifest, and the page there.
    service: &'static str,
    page: &'static str,
    /// The same for people.
    link: &'static str,
}

/// From the server, its options and its folder.
type Starts = fn(&Its, &Map<String, Value>, &Path) -> Result<Vec<String>>;

/// What sets the servers of one game apart.
pub struct Source {
    app: App,
    hosts: Hosts,
    /// The folder with the game itself, in what Steam gets.
    folder: &'static str,
    /// Where its libraries are.
    libraries: &'static [&'static str],
    /// The package with a library that not every Linux has, by the name of that.
    lends: &'static [(&'static str, Runtime)],
    /// It's only safe from cheaters with Steam's own library in its home.
    client: bool,
    ids: Ids,
    fields: fn() -> Vec<Field>,
    /// The options that a running server takes at once, and has in its `server.cfg`.
    variables: &'static [&'static str],
    /// What the game keeps in its folder that's the owner's: folders, and a database.
    folders: &'static [&'static str],
    database: Option<&'static str>,
    /// Where someone's own maps can be too, beside those of the game: in each folder of these.
    adds: &'static [&'static str],
    /// The setting that says how it's played, or else what its maps' names begin with says so. `levels.source.modes`
    /// has the words for these.
    mode: Option<&'static str>,
    modes: &'static [(&'static str, &'static str)],
    pictures: Option<Pictures>,
    /// It goes from one map to the next, and can play those that players made. Steam's Workshop has them for this game.
    workshop: Option<&'static str>,
    /// SourceMod is for it.
    sourcemod: bool,
    /// It runs on Source 2.
    second: bool,
    kept: &'static [Keep],
    /// What only this game is started with, as it's set. Fails with why it can't start like that.
    starts: Starts,
}

pub static GARRYS_MOD: Source = Source {
    app: App { id: 4020, name: "Garry's Mod", branch: "x86-64", program: if cfg!(windows) { "srcds_win64.exe" } else { "bin/linux64/srcds" } },
    hosts: Hosts {
        server: "source.garrysMod",
        systems: &[("linux", "Linux"), ("windows", "Windows")],
        processors: &["x86_64"],
        processor: "hosts.processor",
        on_a_mac: true,
    },
    folder: "garrysmod",
    libraries: &["bin/linux64", "linux64", ""],
    lends: &[],
    client: false,
    ids: Ids::Second,
    fields: options::garrys_mod,
    variables: &["hostname", "sbox_noclip", "sbox_godmode", "sbox_playershurtplayers", "sbox_weapons", "sbox_maxprops"],
    folders: &["addons", "data"],
    database: Some("sv.db"),
    adds: &["custom", "addons"],
    mode: Some("gamemode"),
    modes: &[],
    pictures: Some(Pictures::Its { archive: "garrysmod_dir.vpk", path: "maps/thumb/{map}.png", loose: Some("maps/thumb/{map}.png") }),
    workshop: None,
    sourcemod: false,
    second: false,
    kept: &[("install/garrysmod/cfg/paperboard_secrets.cfg", true, "source.passwordsFile"), (FOLDER, false, "source.managed")],
    starts: launch::garrys_mod,
};

pub static TEAM_FORTRESS_2: Source = Source {
    app: App { id: 232250, name: "Team Fortress 2", branch: "public", program: if cfg!(windows) { "srcds_win64.exe" } else { "srcds_linux64" } },
    hosts: Hosts {
        server: "source.teamFortress2",
        systems: &[("linux", "Linux"), ("windows", "Windows")],
        processors: &["x86_64"],
        processor: "hosts.processor",
        on_a_mac: true,
    },
    folder: "tf",
    libraries: &["bin/linux64"],
    lends: &[("libcurl-gnutls.so.4", Runtime::CurlGnutls)],
    client: true,
    ids: Ids::Third,
    fields: options::team_fortress_2,
    variables: &["hostname", "mp_timelimit", "mp_winlimit", "tf_bot_quota", "mp_autoteambalance", "tf_weapon_criticals", "mp_friendlyfire", "sv_alltalk"],
    folders: &[],
    database: None,
    adds: &["custom"],
    mode: None,
    modes: &[
        ("arena", "arena"),
        ("cp", "controlPoint"),
        ("cppl", "controlPointPayload"),
        ("ctf", "captureTheFlag"),
        ("koth", "kingOfTheHill"),
        ("2koth", "kingOfTheHill"),
        ("mvm", "mannVsMachine"),
        ("pass", "passTime"),
        ("pd", "playerDestruction"),
        ("pl", "payload"),
        ("plr", "payloadRace"),
        ("rd", "robotDestruction"),
        ("sd", "specialDelivery"),
        ("tc", "territorialControl"),
        ("tow", "tugOfWar"),
        ("tr", "training"),
        ("vsh", "versusSaxtonHale"),
        ("zi", "zombieInfection"),
    ],
    pictures: Some(Pictures::Wiki(Wiki { service: "tf2-wiki", page: "/wiki/List_of_maps", link: "https://wiki.teamfortress.com/wiki/List_of_maps" })),
    workshop: Some("tf2"),
    sourcemod: true,
    second: false,
    kept: &[("install/tf/cfg/paperboard_secrets.cfg", true, "source.passwordsFile"), (FOLDER, false, "source.managed")],
    starts: |_, _, _| Ok(Vec::new()),
};

pub static COUNTER_STRIKE_2: Source = Source {
    app: App {
        id: 730,
        name: "Counter-Strike 2",
        branch: "public",
        program: if cfg!(windows) { "game/bin/win64/cs2.exe" } else { "game/bin/linuxsteamrt64/cs2" },
    },
    hosts: Hosts {
        server: "source.counterStrike2",
        systems: &[("linux", "Linux"), ("windows", "Windows")],
        processors: &["x86_64"],
        processor: "hosts.processor",
        on_a_mac: true,
    },
    folder: "game/csgo",
    libraries: &["game/bin/linuxsteamrt64"],
    lends: &[],
    client: true,
    ids: Ids::Third,
    fields: options::counter_strike_2,
    variables: &["hostname", "bot_quota", "bot_difficulty", "mp_autoteambalance"],
    folders: &[],
    database: None,
    adds: &[],
    mode: Some(second::MODE),
    modes: &[("de", "bombDefusal"), ("cs", "hostageRescue"), ("ar", "armsRace")],
    pictures: Some(Pictures::Its { archive: "pak01_dir.vpk", path: "panorama/images/map_icons/screenshots/360p/{map}_png.vtex_c", loose: None }),
    workshop: None,
    sourcemod: false,
    second: true,
    kept: &[("install/game/csgo/cfg/paperboard_secrets.cfg", true, "source.passwordsFile"), (FOLDER, false, "source.managed")],
    starts: |_, all, _| second::starts(all),
};

impl Source {
    /// The same, for as long as this program runs.
    fn whole(&self) -> &'static Self {
        ALL.into_iter().find(|own| own.app.id == self.app.id).expect("it's one of them")
    }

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
        &[Software { id: "steam", name: "Steam", icon: Icon::Symbol("sports_esports"), recommended: false, steps: Steps::Program }]
    }

    fn steam(&self) -> Option<&'static App> {
        Some(&self.whole().app)
    }

    fn hosts(&self) -> Option<Hosts> {
        let Hosts { server, systems, processors, processor, on_a_mac } = self.hosts;
        Some(Hosts { server, systems, processors, processor, on_a_mac })
    }

    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        let app = &self.whole().app;
        if self.client { steam::install_with_client(app, job) } else { steam::install(app, job) }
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
            own: self.mode.map(|id| ("mode".to_string(), text(id).into())).into_iter().chain(self.mods_in(its)).collect(),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn tiles(&self, facts: &Facts, lang: &str) -> [Tile; 2] {
        self.tiles_now(facts, &Live::default(), lang)
    }

    fn tiles_now(&self, facts: &Facts, live: &Live, lang: &str) -> [Tile; 2] {
        let bots = Game::of(live).here().filter(|own| own.is_bot()).count();
        let map = maps::plain(&Game::of(live).map);
        let mode = match facts.own.get("mode").and_then(Value::as_str) {
            Some(own) => second::mode(own, lang).filter(|_| self.second).unwrap_or_else(|| options::as_words(own)),
            None => {
                let own = self.mode_of(if map.is_empty() { &facts.world } else { &map });
                WORDS.get(lang, &format!("levels.source.modes.{}", own.unwrap_or("custom")), &[])
            }
        };
        [
            Tile { icon: "smart_toy", label: WORDS.get(lang, "source.bots", &[]), value: bots.to_string() },
            Tile { icon: "sports_esports", label: WORDS.get(lang, "source.gameMode", &[]), value: mode },
        ]
    }

    fn is_udp(&self) -> bool {
        true
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(self, its, facts, moved)
    }

    fn begins(&self, _its: &Its, facts: &Facts) -> Map<String, Value> {
        Map::from_iter([("mods".into(), mods::is_on(facts).into())])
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
        output::kind(self, line)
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

    fn logs(&self, _version: &str) -> Option<(&'static str, &'static str)> {
        Some((files::LOGS, ""))
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        &[]
    }

    fn kept(&self, _runs: bool) -> Vec<Keep> {
        self.kept.to_vec()
    }

    fn players(&self) -> &'static dyn Players {
        self.whole()
    }

    fn levels(&self) -> Option<&'static dyn Levels> {
        Some(self.whole())
    }

    fn mods(&self) -> Option<&'static dyn Mods> {
        self.sourcemod.then(|| self.whole() as &dyn Mods)
    }

    fn fields(&self, _software: &str, _version: &str) -> Vec<Field> {
        (self.fields)()
    }

    fn check(&self, its: &Its, all: &Map<String, Value>) -> Result<()> {
        options::check(self, its, all)
    }

    fn commands(&self, _version: &str, id: &str, all: &Map<String, Value>) -> Vec<String> {
        options::commands(self, id, all)
    }

    fn rewrite(&self, its: &Its, all: &Map<String, Value>) -> Result<()> {
        files::write_settings(self, its, all)
    }
}

static ALL: [&Source; 3] = [&GARRYS_MOD, &TEAM_FORTRESS_2, &COUNTER_STRIKE_2];
