//! The games, and what a server of each needs.
mod accounts;
mod colors;
pub mod config;
mod factorio;
mod minecraft;
pub mod options;
mod palworld;
pub mod release;
mod rust;
mod seen;
mod source;
pub mod steam;
pub mod swap;
pub mod talks;
mod terraria;
mod valheim;

use std::{
    collections::{BTreeMap, HashSet},
    fmt, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    pin::Pin,
    process::Command,
};

use anyhow::{Result, anyhow, bail};
use fetch::Check;
use paper::{
    ConsoleLineType, PackageState, PaperBadgeVariant, PaperRole, StyledColor, StyledFormat,
    files::Fetcher,
    panel::{Packages, Panel},
    styled::Styled,
};
use serde_json::{Map, Value};

#[cfg(test)]
pub use self::minecraft::make_world as minecraft_world;
use self::{
    options::Field,
    release::Releases,
    talks::{Measures, Talk},
};
use crate::{
    WORDS,
    list::Saved,
    words::{
        Choice, Cycle, Facts, Ground, Known, Land, Level, Live, Moved, Naming, Offer, Offers, Order, Plan, Player, Plugin, Project, Rule, Runtime, Setup, Shop,
        Staging, Step, Terms, Wanted, Who, World,
    },
    world_files::Upload,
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

/// What a server says to those who see it in the game's own list of servers, or who join.
pub struct Listing {
    /// That's this option.
    pub option: &'static str,
    /// Its `title`, what the button to `edit` it says, and what's shown for `none` are words under this key. So is that the
    /// old one `stays` until the next start once there's none, in a game that can't take it away from a running server.
    /// In one that can't change it either, that's what's said of any that's `saved`. `about` is what's said where it's
    /// written, and `failed` when it wasn't saved.
    pub words: &'static str,
    /// How much that can be.
    pub lines: u32,
    pub longest: u32,
    /// The looks that words can have besides a color.
    pub formats: &'static [StyledFormat],
    /// Named as among the words, `colors.<name>`.
    pub colors: Vec<StyledColor>,
    /// The color of words without one.
    pub default_color: String,
    /// How wide and high the icon beside it is, in pixels, and the file that's in.
    pub icon: Option<(u32, &'static str)>,
}

impl Listing {
    /// It has no looks at all.
    pub fn is_plain(&self) -> bool {
        self.formats.is_empty() && self.colors.is_empty()
    }
}

/// What can run a game's servers. `setup.about.<game>.<id>` says what it's like.
pub struct Software {
    pub id: &'static str,
    pub name: &'static str,
    pub icon: Icon,
    pub recommended: bool,
    pub steps: Steps,
}

/// What it takes to get one.
#[derive(Clone, Copy, PartialEq)]
pub enum Steps {
    /// Only itself.
    Program,
    Java,
    /// Java, for a program that makes the server.
    Installer,
}

pub enum Icon {
    /// A Material Symbol.
    Symbol(&'static str),
    Picture(&'static [u8]),
    /// A picture in one color, which is that of the text around it.
    Shape(&'static [u8]),
}

/// The computers that a server runs on, when that's not all of them.
pub struct Hosts {
    /// The key of what the server is called there.
    pub server: &'static str,
    /// As Rust names them, and as people do.
    pub systems: &'static [(&'static str, &'static str)],
    pub processors: &'static [&'static str],
    /// The key of what's said about another processor.
    pub processor: &'static str,
    /// Whether the one for Linux was tried in the small Linux that a Mac can have.
    pub on_a_mac: bool,
}

impl Hosts {
    /// Why it doesn't run on a computer with these, if it doesn't.
    pub fn refuse(&self, system: &str, processor: &str, lang: &str) -> Option<String> {
        let server = WORDS.get(lang, self.server, &[]);
        // The computer hasn't said yet
        if system.is_empty() || processor.is_empty() || system == "macos" && self.on_a_mac {
            return None;
        }
        if !self.systems.iter().any(|(own, _)| *own == system) {
            let systems = self.systems.iter().map(|(_, name)| *name).collect::<Vec<_>>().join(", ");
            let system = [("linux", "Linux"), ("macos", "macOS"), ("windows", "Windows")].iter().find(|(own, _)| *own == system).map_or(system, |own| own.1);
            return Some(WORDS.get(lang, "hosts.system", &[("server", &server), ("systems", &systems), ("system", &system)]));
        }
        let processors = self.processors.iter().map(|own| if *own == "x86_64" { "x64" } else { *own }).collect::<Vec<_>>().join(", ");
        (!self.processors.contains(&processor)).then(|| WORDS.get(lang, self.processor, &[("server", &server), ("architectures", &processors)]))
    }
}

/// What a plain page of players has, which says who they are and lets people in or out.
pub struct Plain {
    /// Besides kicking and banning, what can be given to one. Its words are under `players.<game>`.
    pub gives: &'static [Gift],
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gift {
    /// `operator`, with `aboutOperator`.
    Operator,
    /// `allowed`, with `allowOn` or `allowOff`, as the fact `whitelist` is.
    Allow,
}

/// Something in a server's folder that stays as it is: where, whether nobody sees what it holds, and the key of
/// why, under `errors`.
pub type Keep = (&'static str, bool, &'static str);

/// Something else that a server listens on, which its settings have by this ID. It's told where before it starts, and
/// that can be another one when its own is taken.
pub struct Beside {
    pub id: &'static str,
    pub usual: u16,
    pub udp: bool,
    /// Only this panel uses it, at the computer that it's on.
    pub private: bool,
    /// The key of what it's called.
    pub label: &'static str,
}

/// What an overview has beside a server's players and how long it's up.
pub struct Tile {
    /// A Material Symbol.
    pub icon: &'static str,
    pub label: String,
    pub value: String,
}

/// What a plain page of players has about one of them that only their game knows how to say.
pub struct About {
    /// What they do now, for the list. Empty unless they're on.
    pub playing: String,
    /// Shown after whether they're on.
    pub badges: Vec<String>,
    /// What `facts` are.
    pub title: String,
    pub facts: Vec<Fact>,
}

pub struct Fact {
    /// A Material Symbol.
    pub icon: &'static str,
    pub label: String,
    pub value: String,
    pub tone: Option<PaperRole>,
}

/// Something that whoever looks at a running server is told.
pub struct Notice {
    /// A Material Symbol.
    pub icon: &'static str,
    pub title: String,
    pub body: String,
}

/// Of a game, as its software names them.
#[derive(Clone, Debug, PartialEq)]
pub struct Version {
    pub id: String,
    /// It isn't quite ready.
    pub early: bool,
}

/// Writes a file anew that only this account can read.
pub fn keep_private(path: &Path, text: &str) -> io::Result<()> {
    let mut how = fs::OpenOptions::new();
    how.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut how, 0o600);
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    how.open(path)?.write_all(text.as_bytes())
}

/// Whether Windows keeps this name for itself, whatever comes after a dot.
fn is_device(name: &str) -> bool {
    let own = name.split('.').next().unwrap_or_default().to_ascii_lowercase();
    let port = own.strip_prefix("com").or(own.strip_prefix("lpt"));
    ["con", "prn", "aux", "nul"].contains(&&*own) || port.is_some_and(|rest| matches!(rest.as_bytes(), [b'0'..=b'9']))
}

/// Getting software for a server.
pub struct Job {
    pub choice: Choice,
    /// The pack it's to come from, when that's a file.
    pub given: Option<(Upload, Fetcher)>,
    /// What the server is until then.
    pub was: Saved,
    /// The server's own.
    pub folder: PathBuf,
    pub endpoints: Endpoints,
    pub packages: Packages,
    pub lang: String,
    pub news: Told,
}

/// Hears how something goes.
pub type Told = Box<dyn Fn(Setup) + Send + Sync>;

/// Where the small Linux is that a Mac runs servers in, which are only made for that.
pub fn linux() -> PathBuf {
    Panel::data().join(".linux")
}

/// Why this Mac can't have one.
pub fn no_linux(lang: &str) -> Option<String> {
    let lacks = linux::can().err()?;
    Some(WORDS.get(lang, if lacks == linux::Lacks::Rosetta { "hosts.rosetta" } else { "hosts.oldMac" }, &[]))
}

/// Where it is, once it's here.
pub async fn get_runtime(packages: &Packages, own: Runtime, lang: &str, news: &(dyn Fn(Setup) + Send + Sync)) -> Result<PathBuf> {
    let failed = |why: &dyn fmt::Display| anyhow!(WORDS.get(lang, "launch.noRuntime", &[("name", &own), ("error", why)]));
    if own == Runtime::Linux {
        let folder = linux();
        if !linux::is_here(&folder) {
            let going = |now: fetch::Progress| news(Setup::Going { step: Step::Runtime { own, here: false }, share: share(now.bytes, now.of), of: now.of });
            linux::get(&folder, going).await.map_err(|error| match error.downcast_ref::<fetch::Trouble>() {
                Some(trouble) => failed(&trouble.say(lang)),
                None => failed(&format!("{error:#}")),
            })?;
        }
        return Ok(folder);
    }
    let going = |state| {
        news(match state {
            PackageState::Getting { bytes, of } => Setup::Going { step: Step::Runtime { own, here: false }, share: share(bytes, of), of },
            _ => Setup::Going { step: Step::Runtime { own, here: true }, share: None, of: None },
        });
    };
    let went = packages.get(&own.package(), lang, going).await;
    went.map_err(|why| failed(&why))
}

/// Out of 100.
pub fn share(bytes: u64, of: Option<u64>) -> Option<u8> {
    of.filter(|of| *of > 0).map(|of| (bytes.saturating_mul(100) / of).min(100) as u8)
}

/// Why a server can't start yet: something it runs on isn't here.
#[derive(Debug)]
pub enum Lacks {
    Runtime(Runtime),
    /// What its settings say it has.
    Software,
}

impl fmt::Display for Lacks {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Runtime(own) => write!(f, "{own} isn't here"),
            Self::Software => write!(f, "its software isn't here"),
        }
    }
}

impl std::error::Error for Lacks {}

/// A server, as its game looks at it.
pub struct Its<'a> {
    pub saved: &'a Saved,
    /// Its own.
    pub folder: &'a Path,
    /// The secrets that were set, by the ID of their option.
    pub secrets: &'a Secrets,
    pub lang: &'a str,
}

pub type Secrets = BTreeMap<&'static str, String>;

/// One that's on, as its game follows it.
pub struct Run<'a> {
    pub its: Its<'a>,
    /// `own` in it is the game's to change.
    pub live: &'a mut Live,
    /// It said this while nobody listened, or even before.
    pub past: bool,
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
    /// Something that nobody has to see.
    Unsaid,
    /// Players can join.
    Ready,
    Stopping,
    Joined(String),
    Left(String),
    /// A player said this to everyone.
    Chat {
        who: String,
        words: String,
    },
    /// The server itself said this to everyone.
    Server(String),
    /// The answer to `Runs::who`. The names only when the line has them.
    Players {
        most: Option<u32>,
        names: Option<Vec<String>>,
    },
    /// One more of them, on a line of their own.
    Player(String),
    Saved,
    /// It writes nothing to the disk by itself anymore.
    Paused,
    /// The answer to what comes last in `Runs::save` and `Runs::pause`, for a game that doesn't say when it saved.
    /// It answers one after the other.
    Answered,
    Crashed,
    /// It waits for something that nobody can tell it. The key of what's wrong.
    Stuck(&'static str),
    /// Another program has its world open.
    Locked,
    /// The answer to one of `Players::ask`.
    Vital {
        /// What the game calls them, which can have more in it than their name.
        whose: String,
        what: Vital,
        value: f32,
    },
    /// An answer to one of `Maps::ask`.
    Place {
        /// The same is true of this.
        whose: String,
        at: Whereabouts,
    },
    /// Another line of the answer to `Runs::who`, which isn't about one of them.
    More,
    /// Others may be on than it said, so it's asked again.
    Others,
    /// One of its lists of players may be different.
    Lists,
    /// This is so from now on, as its settings are to say.
    Settled(&'static str, Value),
}

/// Where someone is: in which part of the world, or where in that.
#[derive(Clone, Debug, PartialEq)]
pub enum Whereabouts {
    In(String),
    At(i32, i32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Vital {
    Health,
    Food,
    Level,
    Progress,
}

/// What a game knows of its players, and lets one do about them.
pub trait Players: Sync {
    /// How their page is, unless it's the one with what they did in the game.
    fn plain(&self) -> Option<Plain> {
        None
    }
    /// Only a server that runs can ban someone, or let them back in. `players.<game>.needsServer` says so.
    fn needs_server(&self) -> bool {
        false
    }
    /// The key of why nobody can be given any of what that page `gives` yet.
    fn holds_back(&self, _facts: &Facts) -> Option<&'static str> {
        None
    }
    /// How it's marked there who is an operator.
    fn marks(&self) -> PaperBadgeVariant {
        PaperBadgeVariant::Monochrome
    }
    /// Whether someone can be sent away who may come back.
    fn kicks(&self) -> bool {
        true
    }
    /// Whether this can be a player's name, so that it's safe in a command.
    fn is_name(&self, name: &str) -> bool;
    /// Whether an account can have it. With `naming`, players of another edition have names here too.
    fn is_account(&self, name: &str, naming: Option<&Naming>) -> bool;
    /// Everyone the server's files know, and those who are on now.
    fn read(&self, folder: &Path, online: &[String], naming: Option<&Naming>) -> Result<Vec<Player>>;
    /// This one is on, or was just now, as this line says.
    fn see(&self, _folder: &Path, _name: &str, _line: &str) -> Result<()> {
        Ok(())
    }
    /// Only the answer to `Runs::who` says all that there is to know of someone who joins.
    fn asks_at_join(&self) -> bool {
        false
    }
    /// Its commands only find those who are on. The others are banned in its files, which it reads whenever someone joins.
    fn finds_only_those_on(&self) -> bool {
        false
    }
    /// What has a running server send away someone who just joined it and is banned, and what its console says of that.
    fn turns_away(&self, _its: &Its, _live: &Live, _name: &str) -> Result<Option<(String, String)>> {
        Ok(None)
    }
    /// Whoever has this name.
    fn find(&self, folder: PathBuf, name: String, naming: Option<Naming>, endpoints: Endpoints, lang: String) -> Pending<Who>;
    /// The key of why this can't be done to this one, who was found.
    fn refuses(&self, _order: &Order) -> Option<&'static str> {
        None
    }
    /// What whoever has this ID is called now, when it's someone who can change that. `None` when they're gone.
    fn name(&self, _id: &str, _naming: Option<&Naming>, _endpoints: &Endpoints) -> Option<Pending<Option<String>>> {
        None
    }
    /// The command that has a running server do it, or why it can't. For `Forget`, the one that sends them away.
    /// `None` when it's done to the files all the same.
    fn command(&self, its: &Its, order: &Order, naming: Option<&Naming>) -> Result<Option<String>>;
    /// What a line says about whether that was done, or why not.
    fn answer(&self, order: &Order, line: &str) -> Option<Result<(), String>>;
    /// Whether the server's files say that it was.
    fn is_so(&self, folder: &Path, order: &Order) -> Result<bool>;
    /// Does it to the files of a server that doesn't run, or that doesn't have this player on.
    /// Everyone in `order` has an ID.
    fn apply(&self, folder: &Path, order: &Order, lang: &str) -> Result<()>;
    /// Whether this version keeps why someone was sent away, and tells them.
    fn takes_why(&self, _version: &str) -> bool {
        true
    }
    /// Whether this version has a command that kills someone.
    fn kills(&self, _version: &str) -> bool {
        true
    }
    /// The commands that ask this version how someone is.
    fn ask(&self, _version: &str, _name: &str) -> Vec<String> {
        Vec::new()
    }
    /// Those on a running server whom nobody plays.
    fn bots(&self, _live: &Live) -> Vec<Player> {
        Vec::new()
    }
    fn about(&self, _player: &Player, _live: &Live, _lang: &str) -> Option<About> {
        None
    }
    /// Its lists only have accounts, so whoever is banned by name has to be found first.
    fn goes_by_ids(&self) -> bool {
        false
    }
    /// Gives an order for a running server what that calls whom it's about, where only a run knows.
    fn point(&self, _live: &Live, _order: &mut Order) {}
    /// What a running server is told once `apply` changed its files.
    fn tells(&self, _order: &Order, _live: &Live) -> Vec<String> {
        Vec::new()
    }
    /// Their face, when they have one of their own. `None` for whom there's nothing to look up.
    fn face(&self, _id: &str, _endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        None
    }
}

/// Rules that a game has for its worlds.
pub trait Rules: Sync {
    /// Those that the server's version has, as they're set in this world's files, or usually are.
    fn read(&self, saved: &Saved, folder: &Path, world: &str) -> Result<Vec<Rule>>;
    /// What sets one in a running server.
    fn commands(&self, saved: &Saved, folder: &Path, world: &str, id: &str, value: &Value) -> Vec<String>;
    /// The rule that a line says was set, and to what.
    fn heard(&self, line: &str) -> Option<(String, Value)>;
}

/// The maps that a server can play, of which it starts on one.
pub trait Levels: Sync {
    /// The option that says which one that is.
    fn option(&self) -> &'static str;
    /// The one that a running server plays.
    fn playing(&self, live: &Live) -> Option<String>;
    /// Whether one can be called this, so that it leads nowhere else.
    fn is_name(&self, name: &str) -> bool;
    /// All that it has, by their names, and those it goes through.
    fn read(&self, its: &Its) -> Result<Stock>;
    /// What people call them, by their names in lower case, where someone else knows that.
    fn titles(&self, _endpoints: &Endpoints) -> Option<Pending<BTreeMap<String, String>>> {
        None
    }
    /// Where that and their pictures are from, which `levels.<game>.credit` names.
    fn credit(&self) -> Option<&'static str> {
        None
    }
    fn cycles(&self) -> Option<&'static dyn Cycles> {
        None
    }
    /// What there is to know of the one with this name, without looking for it.
    fn about(&self, name: &str) -> Level;
    /// Its picture, as a PNG. `None` where there's nothing to look up.
    fn picture(&self, folder: &Path, name: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>>;
}

/// The maps that a server has.
#[derive(Debug, Default, PartialEq)]
pub struct Stock {
    pub all: Vec<Level>,
    pub cycle: Option<Cycle>,
}

/// How a game goes from one map to the next, some of which players made.
pub trait Cycles: Sync {
    /// The settings that are different once that's done. One to add is `found` by then.
    fn plan(&self, its: &Its, live: &Live, staging: &Staging, found: Option<&Value>) -> Result<Map<String, Value>>;
    /// What has a running server go through others.
    fn tells(&self, saved: &Saved) -> String;
    /// What's kept of one that players made, with its `title`. Fails when it isn't a map.
    fn look_up(&self, item: String, endpoints: &Endpoints, lang: &str) -> Pending<Value>;
    /// Those that go by these words, or are played most. A link to one is as good.
    fn find(&self, typed: String, endpoints: &Endpoints) -> Pending<Shop>;
}

/// Which world a file is, by its start.
pub type Opens = fn(&[u8], &str) -> Result<World>;

/// The worlds that a server has, of which it runs one.
pub trait Worlds: Sync {
    /// The option that says which one that is.
    fn option(&self) -> &'static str;
    /// Each is one file that ends with this, and comes and goes as that.
    fn ending(&self) -> Option<&'static str> {
        None
    }
    /// A new one is made the way that the last was, unless someone says otherwise.
    fn remembers(&self) -> bool {
        false
    }
    /// All in this folder, which can also be one that deleted ones are in.
    fn names(&self, folder: &Path) -> Result<Vec<String>>;
    /// What there is to know of one but how large it is. `None` when there's no such world.
    fn about(&self, folder: &Path, name: &str) -> Result<Option<World>>;
    /// What's under the name of one that's fine, in someone's language.
    fn summary(&self, world: &World, lang: &str) -> String;
    /// The rest that there is to know of it: what each is about, what that is, and whether people copy that.
    fn rows(&self, world: &World, lang: &str) -> Vec<(String, String, bool)>;
    /// Why this version of the server may not open it, as a title and more of it.
    fn doubt(&self, _world: &World, _version: &str, _lang: &str) -> Option<[String; 2]> {
        None
    }
    /// The one that it runs is shown before it's made, and they go by their names instead of when they were played.
    fn shows_unmade(&self) -> bool {
        false
    }
    /// What reads one from the start of its file, where that says what it is.
    fn opens(&self) -> Option<Opens> {
        None
    }
    /// What goes away with it.
    fn delete_note(&self, world: &World, lang: &str) -> String;
    /// The key of what a name has to be.
    fn rule(&self) -> &'static str {
        "worlds.badName"
    }
    /// The keys of what's said to someone who uploads one, and who makes one.
    fn notes(&self) -> [Option<&'static str>; 2] {
        [None, None]
    }
    /// What one can have in that folder. The first is always there.
    fn places(&self, name: &str) -> Vec<String>;
    /// Whether a new one can be called this, on every kind of computer.
    fn is_name(&self, name: &str) -> bool;
    /// Where each of these files goes in the server's folder, to be a world with this name. `None` for one that
    /// isn't of the world in them. Fails with the key of the words that say why there's none.
    fn sort(&self, _files: &[String], _name: &str) -> Result<Vec<Option<PathBuf>>, &'static str> {
        Err("worlds.notOne")
    }
    /// Fails for a file that isn't one, where each is a file.
    fn check(&self, _file: &Path, _lang: &str) -> Result<()> {
        Ok(())
    }
    /// A file that's only good while the server runs, by its name.
    fn is_left_out(&self, _file: &str) -> bool {
        false
    }
    /// Makes one, where the server doesn't do that when it starts.
    fn make(&self, _its: &Its, _name: &str, _how: &Map<String, Value>) -> Option<Pending<()>> {
        None
    }
}

/// A server's world seen from above, in square pictures. They're made while someone looks at them.
pub trait Maps: Sync {
    /// How much of the world one shows, in the measure of its places.
    fn side(&self) -> u32;
    /// The parts of its world that there's anything of.
    fn lands(&self, folder: &Path, lang: &str) -> Result<Vec<Land>>;
    /// One picture, as a PNG. `None` when there's nothing there anymore.
    fn paint(&self, folder: &Path, land: &str, x: i32, y: i32, lang: &str) -> Result<Option<Vec<u8>>>;
    /// The commands that ask where someone is.
    fn ask(&self, name: &str) -> Vec<String>;
}

/// The map of a server that has only one, and makes it from a few numbers.
pub trait Terrain: Sync {
    /// The key that all its words are under.
    fn words(&self) -> &'static str;
    fn read(&self, saved: &Saved, folder: &Path) -> Result<Ground>;
    /// What has a running server draw it from above.
    fn draw(&self, saved: &Saved) -> String;
    /// Has the next start make another one. What was built on the last goes to the server's trash, with what players
    /// `learned` or without. Returns whether there was one.
    fn wipe(&self, saved: &mut Saved, folder: &Path, learned: bool) -> Result<bool>;
}

/// A kind of add-on, such as a plugin.
#[derive(Debug, PartialEq)]
pub struct AddonKind {
    /// `addons.kinds.<id>` says what several of them are called.
    pub id: &'static str,
    /// A Material Symbol.
    pub symbol: &'static str,
    /// What their files' names end with.
    pub ending: &'static str,
    /// It can be a folder too.
    pub folders: bool,
    /// Its page is among those about the world, instead of the software.
    pub of_world: bool,
    /// The command that has a running server read them again, when it can.
    pub reload: Option<&'static str>,
    /// Players get it from a link, so the server only says where that leads. It has one at most.
    pub linked: bool,
}

/// Where players get something, and its SHA-1, when that's known.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Link {
    pub url: String,
    pub sum: String,
}

/// What an add-on's own file says it is. Any of it can be nothing.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Label {
    /// The same in every version of it, and different from others of its kind.
    pub id: String,
    pub name: String,
    pub version: String,
    /// The version of the server's software that it was made for, which an older one can't have.
    pub built: String,
    /// The IDs of those it can't do without.
    pub needs: Vec<String>,
    /// It's for other software.
    pub stranger: bool,
}

/// Where the file of an add-on is.
#[derive(Debug, PartialEq)]
pub enum Comes {
    Web {
        url: String,
        check: Check,
    },
    /// Something that players made for one of Steam's apps, by its number.
    Workshop {
        app: u32,
        item: u64,
    },
}

/// A file of an add-on. Without a name, it's called what its label says.
#[derive(Debug, PartialEq)]
pub struct Download {
    pub kind: &'static AddonKind,
    pub project: String,
    pub file: String,
    pub from: Comes,
    /// What's written down about it, for those where that is.
    pub record: Option<Record>,
}

/// What a server's folder says about an add-on beside its file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Record {
    /// Its ID in the library, or nothing for one that someone uploaded.
    pub project: String,
    pub name: String,
    /// Where its picture is.
    pub icon: String,
    /// Which one it is of all there were.
    pub release: String,
}

/// Where a server's folder says which add-ons are on, and where each is from.
pub trait Notes: Sync {
    /// By their files, and the IDs of those that are on.
    fn read(&self, folder: &Path) -> Result<(BTreeMap<String, Record>, HashSet<String>)>;
    /// These are new and on, and those are gone. Each is the name of a file, and an ID.
    fn write(&self, folder: &Path, new: &[(&str, &str, &Record)], gone: &[(&str, &str)]) -> Result<()>;
}

/// What add-ons a server can have, and the library they come from.
pub trait Addons: Sync {
    /// The first is what most are.
    fn kinds(&self, software: &str, version: &str) -> Vec<&'static AddonKind>;
    /// Those that only some software takes.
    fn mods(&self) -> Vec<&'static AddonKind>;
    /// The one that players of a server with these options get.
    fn link(&self, options: &Map<String, Value>) -> Option<Link>;
    /// The options of a server whose players get this, or nothing.
    fn linked(&self, link: Option<Link>) -> Map<String, Value>;
    /// Where they are in the server's folder.
    fn folder(&self, kind: &AddonKind, world: &str) -> PathBuf;
    /// The server put this there itself.
    fn is_own(&self, kind: &AddonKind, file: &str) -> bool;
    /// What's written down about them, when that is. Without it, the library knows them by their files.
    fn notes(&self) -> Option<&'static dyn Notes> {
        None
    }
    /// Fails for a file that can't be one.
    fn label(&self, kind: &AddonKind, software: &str, path: &Path) -> Result<Label>;
    fn library(&self) -> &'static str;
    /// Its page of these.
    fn page(&self, kind: &AddonKind) -> &'static str;
    /// Its page of one of them.
    fn page_of(&self, kind: &AddonKind, project: &str) -> String {
        format!("{}/project/{project}", self.page(kind))
    }
    /// Those of these files that the library has, by their SHA-512, or SHA-1 for what's linked. One that something's
    /// written down about goes by its project and release, with an `@` between them.
    fn known(&self, choice: Choice, files: Vec<(&'static AddonKind, String)>, endpoints: Endpoints) -> Pending<BTreeMap<String, Known>>;
    /// Up to `many` of those that go by these words, or are used most.
    fn find(&self, choice: Choice, kind: &'static AddonKind, typed: String, many: u32, endpoints: Endpoints) -> Pending<(Offers, Terms)>;
    fn about(&self, choice: Choice, kind: &'static AddonKind, project: String, endpoints: Endpoints, lang: String) -> Pending<Project>;
    /// What else the first of these needs beside what the server has. The others are wanted with it.
    fn plan(&self, choice: Choice, wanted: Vec<Wanted>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Pending<Plan>;
    /// The files of these and of all they need beside what the server has.
    fn get(&self, choice: Choice, wanted: Vec<Wanted>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Pending<Vec<Download>>;
    /// The file for this version of its software, in what came from a Workshop.
    fn pick(&self, _item: &Path, _version: &str) -> Result<PathBuf> {
        bail!("nothing comes from there")
    }
}

/// Something that a game loads beside itself, which has plugins of its own. Someone turns all of it on or off.
pub trait Mods: Sync {
    /// The setting that says which.
    fn setting(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn is_on(&self, facts: &Facts) -> bool;
    /// Whether a server loaded it when it started.
    fn runs(&self, live: &Live) -> bool;
    /// What it comes in.
    fn packages(&self) -> &'static [&'static str];
    /// Whether all of it is in a server's folder.
    fn is_here(&self, folder: &Path) -> bool;
    /// Puts what these packages have there, but for what is already.
    fn install(&self, folder: &Path, packages: &[PathBuf], lang: &str) -> Result<()>;
    /// Has the game find it at its next start, or not, as it's set.
    fn place(&self, its: &Its) -> Result<()>;
    fn plugins(&self, folder: &Path) -> Result<Vec<Plugin>>;
    /// Returns whether that's different.
    fn turn(&self, folder: &Path, file: &str, on: bool, lang: &str) -> Result<bool>;
    /// For good.
    fn remove(&self, folder: &Path, file: &str, lang: &str) -> Result<()>;
    /// Fails for a name that a new one can't have.
    fn accepts(&self, file: &str, lang: &str) -> Result<()>;
    /// These are where each is now, by their names. None is added when one can't be.
    fn add(&self, folder: &Path, new: &BTreeMap<String, PathBuf>, lang: &str) -> Result<()>;
    /// What has a running server load one, or let go of it.
    fn command(&self, file: &str, on: bool) -> String;
    /// The IDs of those who may do everything with it.
    fn admins(&self, folder: &Path) -> Result<Vec<String>>;
    /// What a line says about whether this one was loaded, or why not.
    fn answer(&self, file: &str, line: &str) -> Option<Result<(), String>>;
}

/// The numbers of a version, to tell which is newer. A 0 at its end says nothing.
pub fn numbers(version: &str) -> Vec<u32> {
    let mut all: Vec<u32> = version.split('.').map_while(|own| own.parse().ok()).collect();
    while all.last() == Some(&0) {
        all.pop();
    }
    all
}

/// Something that a server listens on beside its own port. It's UDP, and TCP too for some.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Listens {
    pub name: &'static str,
    pub port: u16,
    pub tcp: bool,
}

/// How players of another edition of the game join: through add-ons that let them in.
pub trait Crossplay: Sync {
    /// Those add-ons, by the IDs on their labels. The first is what they connect to.
    fn parts(&self) -> &[&'static str];
    /// The files that they keep their settings in.
    fn files(&self) -> &[config::File];
    /// The setting that's the port to connect to.
    fn port(&self) -> &'static str;
    /// The files of those parts that the server lacks, and of all they need beside what it `has`.
    fn get(&self, choice: Choice, lacks: Vec<&'static str>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Pending<Vec<Download>>;
    /// Sets them up to let those players in. Returns the options that the server needs for that.
    fn prepare(&self, folder: &Path, lang: &str) -> Result<Map<String, Value>>;
    /// Fails with why a setting can't be this. `port` is the server's own.
    fn check(&self, folder: &Path, port: u16, id: &str, value: &Value, lang: &str) -> Result<()>;
    /// How the names of those players are made, while the last of those parts is there.
    fn naming(&self, folder: &Path) -> Result<Naming>;
    /// What they listen on once the server starts.
    fn listens(&self, folder: &Path, lang: &str) -> Result<Vec<Listens>>;
}

/// Sets of add-ons that go together, and come with the software they're for.
pub trait Packs: Sync {
    /// Whether any are for this software.
    fn fits(&self, software: &str) -> bool;
    /// Where they're from, and its page of them.
    fn library(&self) -> (&'static str, &'static str);
    /// So `many` for this software that go by these words, or are used most.
    fn find(&self, software: &str, typed: String, many: u32, endpoints: Endpoints) -> Pending<Offers>;
    /// One, and all of it that a server can have, the newest first.
    fn releases(&self, project: String, endpoints: Endpoints, lang: String) -> Pending<(Offer, Vec<PackRelease>)>;
    /// The files that a server has from one.
    fn brought(&self, saved: &Saved, folder: &Path) -> Result<HashSet<String>>;
}

/// A version of a pack.
#[derive(Clone, Debug, PartialEq)]
pub struct PackRelease {
    /// The versions of the game that it's for.
    pub games: Vec<String>,
    /// With the software and version that it's for.
    pub choice: Choice,
}

/// What's particular to one game's servers. `folder` is the server's own.
pub trait Runs: Sync {
    fn software(&self) -> &'static [Software];
    /// What the words are under that it has together with games like it, where a game's own are under its name.
    fn family(&self) -> Option<&'static str> {
        None
    }
    /// The one that a server has whose settings don't say.
    fn unsaid(&self) -> &'static str {
        match self.software() {
            [own] => own.id,
            _ => "",
        }
    }
    /// For each software its releases, when it's one download from its maker.
    fn releases(&self) -> &'static [&'static dyn Releases] {
        &[]
    }
    /// What Steam has of it, for one that comes from there. It has one version, which is changed where it is.
    fn steam(&self) -> Option<&'static steam::App> {
        None
    }
    /// Those that can be installed, the newest first.
    fn versions(&self, software: &str, endpoints: &Endpoints) -> Pending<Vec<Version>> {
        match self.releases().iter().find(|own| own.software() == software) {
            Some(own) => release::versions(*own, endpoints),
            None => Box::pin(async { Ok(Vec::new()) }),
        }
    }
    /// A server can get the newest of them by itself.
    fn updates(&self) -> bool {
        self.steam().is_some()
    }
    fn hosts(&self) -> Option<Hosts> {
        None
    }
    /// There's nothing to choose for a new server, which has the newest there is.
    fn has_one_choice(&self) -> bool {
        self.updates() && self.software().len() == 1
    }
    /// Why it doesn't run on a computer with these, if it doesn't.
    fn refuses(&self, system: &str, processor: &str, lang: &str) -> Option<String> {
        self.hosts()?.refuse(system, processor, lang)
    }
    /// Whether this software of it runs on every system.
    fn is_everywhere(&self, _software: &str) -> bool {
        false
    }
    /// Whether that has a small Linux of its own here.
    fn is_in_linux(&self, software: &str) -> bool {
        cfg!(target_os = "macos") && self.hosts().is_some_and(|own| own.on_a_mac) && !self.is_everywhere(software)
    }
    /// Whether this version of the game came before that one, whose worlds it may not open.
    fn is_older(&self, _version: &str, _than: &str) -> bool {
        false
    }
    /// Makes the software beside the server's files. Returns what's different in the settings of a
    /// server that has it.
    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        match self.releases().iter().find(|own| own.software() == job.choice.software) {
            Some(own) => release::install(*own, job),
            None => Box::pin(async move { bail!("no software {}", job.choice.software) }),
        }
    }
    /// The key of what's said to someone who's about to choose this, when it can't have the world that's there.
    fn parting(&self, _was: &Choice, _choice: &Choice) -> Option<&'static str> {
        None
    }
    /// The folders in a server's own that only have what `install` made. They aren't in its backups, and nobody
    /// changes anything there.
    fn managed(&self) -> &'static [&'static str] {
        if self.releases().is_empty() { &[] } else { &[release::FOLDER] }
    }
    /// Gives a new server a port that isn't one of these, and returns settings that fit this
    /// computer.
    fn first(&self, folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>>;
    fn agreement(&self) -> Option<Agreement> {
        None
    }
    fn agree(&self, _folder: &Path) -> Result<()> {
        Ok(())
    }
    /// The icon comes as the picture itself.
    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)>;
    /// The key of what the overview says it is, where that's more than its software.
    fn badge(&self, _facts: &Facts) -> Option<&'static str> {
        None
    }
    /// Those of one that `measures` has none here.
    fn tiles(&self, _facts: &Facts, _lang: &str) -> [Tile; 2] {
        ["", ""].map(|icon| Tile { icon, label: String::new(), value: String::new() })
    }
    /// The same for one that's on, where that says more.
    fn tiles_now(&self, facts: &Facts, _live: &Live, lang: &str) -> [Tile; 2] {
        self.tiles(facts, lang)
    }
    /// What players can type to join one that's on, instead of its address.
    fn code(&self, _live: &Live) -> Option<String> {
        None
    }
    /// Said above its console while it's on.
    fn notice(&self, _facts: &Facts, _live: &Live, _lang: &str) -> Option<Notice> {
        None
    }
    fn listing(&self) -> Option<Listing> {
        None
    }
    /// The key of what's shown where its message would be, for one that shows that and has none.
    fn no_message(&self) -> Option<&'static str> {
        None
    }
    /// The message as the game's files have it, and with the looks it stands for.
    fn read_message(&self, own: &str) -> Styled {
        Styled::read(own)
    }
    fn write_message(&self, message: &Styled) -> String {
        message.text.clone()
    }
    /// A picture of the size the game wants, or none.
    fn put_icon(&self, _folder: &Path, _icon: Option<&[u8]>) -> Result<()> {
        bail!("this game shows none")
    }
    /// How many ports in a row it listens on, of which its own is the first.
    fn ports(&self) -> u16 {
        1
    }
    /// Its port is one for UDP instead of TCP.
    fn is_udp(&self) -> bool {
        false
    }
    /// What it listens on besides those. `facts` has the ports in `own` when it starts, and so has how it's going.
    fn beside(&self) -> &'static [Beside] {
        &[]
    }
    /// The secrets that it can't be without, by the ID of their option. They're made up when nobody sets them.
    fn makes_up(&self) -> &'static [&'static str] {
        &[]
    }
    /// `moved` is the port to use when its own is taken. Fails with `Lacks` until that's here.
    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch>;
    /// What it keeps in mind of a run from before that starts, as `own` in how it's going.
    fn begins(&self, _its: &Its, _facts: &Facts) -> Map<String, Value> {
        Map::new()
    }
    /// Players can join by now, so it has read what it was started with.
    fn ready(&self, _folder: &Path) -> Result<()> {
        Ok(())
    }
    /// The columns and rows of the terminal that it needs to read commands.
    fn terminal(&self) -> Option<(u16, u16)> {
        None
    }
    /// The run is over, and `live` is how it went last.
    fn ends(&self, _its: &Its, _live: &mut Live) -> Result<()> {
        Ok(())
    }
    /// The run is over, however that came. It may have written down the port it moved to, or something secret.
    fn over(&self, folder: &Path, moved: Option<Moved>) -> Result<()>;
    /// Speaks with a running server, for one that isn't told anything where it runs. It goes on until the run is over.
    fn talks(&self, _its: &Its, _live: &Live, _talk: Talk) -> Option<Pin<Box<dyn Future<Output = ()> + Send>>> {
        None
    }
    /// What `talks` finds out about how it's going.
    fn measures(&self) -> Option<&'static dyn Measures> {
        None
    }
    /// What the program that it runs in is called.
    fn program(&self) -> &'static str;
    /// What a line says and how it looks, without what it has before that.
    fn plain(&self, line: &str) -> Styled {
        Styled::read(line)
    }
    /// What it's busy with, for one of many lines that say how far that is. It's shown once.
    fn progress<'a>(&self, _line: &'a str) -> Option<&'a str> {
        None
    }
    fn read(&self, line: &str) -> Said;
    /// The same for one whose lines only mean something together.
    fn hear(&self, line: &str, _run: &mut Run) -> Said {
        self.read(line)
    }
    fn kind(&self, line: &str) -> ConsoleLineType;
    /// How its console shows a line that it doesn't show as it came. Nothing for one that nobody has to see.
    fn shown(&self, _line: &str) -> Option<String> {
        None
    }
    /// What has a running server do what this line says, when it can't read all that's in one.
    fn pass(&self, _folder: &Path, line: &str) -> Result<String> {
        Ok(line.into())
    }
    /// How it reads this line.
    fn bytes(&self, line: &str) -> Vec<u8> {
        format!("{line}\n").into_bytes()
    }
    /// Whether it reads commands. One that doesn't saves its world once its program is told to end, and has none of
    /// what follows.
    fn has_commands(&self) -> bool {
        true
    }
    /// How long it may take to write its world before it's made to end, in seconds.
    fn stopping(&self) -> u32 {
        60
    }
    /// The commands that stop it, save its world, and ask who's on.
    fn stop(&self) -> &'static str {
        ""
    }
    fn save(&self) -> &'static str {
        ""
    }
    fn who(&self) -> &'static str {
        ""
    }
    /// The command that says this to everyone who's on. Fails with the key of the words that say why it can't.
    fn tell(&self, _words: &str) -> Result<String, &'static str> {
        Err("errors.noCommands")
    }
    /// Whether this version says what it told everyone.
    fn repeats(&self, _version: &str) -> bool {
        true
    }
    /// What to write to it when someone types this in its console. Fails the same way.
    fn typed(&self, typed: &str) -> Result<String, &'static str> {
        Ok(typed.strip_prefix('/').unwrap_or(typed).into())
    }
    /// Whatever's typed there is said to everyone instead.
    fn broadcasts(&self) -> bool {
        false
    }
    /// The key of what's said where someone can type that.
    fn placeholder(&self) -> &'static str {
        ""
    }
    /// Those that have it write its world to the disk, and then nothing more until `unpause`, so that it can be
    /// copied. It says `Paused` and `Saved`.
    fn pause(&self) -> &'static [&'static str] {
        &[]
    }
    fn unpause(&self) -> Option<&'static str> {
        None
    }
    /// Files that it only writes when it saves, but bit by bit: a copy of one that's written meanwhile is no good.
    fn rewrites(&self, _its: &Its) -> Vec<PathBuf> {
        Vec::new()
    }
    /// The folder that this version writes down its runs in, nothing for its own, and the file of the one that's on, or was last.
    fn logs(&self, version: &str) -> Option<(&'static str, &'static str)>;
    /// The folder that it writes down its crashes in, and how the files of those end.
    fn crash_reports(&self) -> Option<(&'static str, &'static str)> {
        None
    }
    /// The names of files that aren't put into backups.
    fn not_backed_up(&self) -> &'static [&'static str];
    /// What in its folder nobody changes by hand, and what they can't see, while it runs or not.
    fn kept(&self, _runs: bool) -> Vec<Keep> {
        Vec::new()
    }
    fn players(&self) -> &'static dyn Players;
    fn rules(&self, _version: &str) -> Option<&'static dyn Rules> {
        None
    }
    fn worlds(&self) -> Option<&'static dyn Worlds> {
        None
    }
    fn levels(&self) -> Option<&'static dyn Levels> {
        None
    }
    fn addons(&self) -> Option<&'static dyn Addons> {
        None
    }
    fn packs(&self) -> Option<&'static dyn Packs> {
        None
    }
    fn mods(&self) -> Option<&'static dyn Mods> {
        None
    }
    /// The files that this software keeps its own settings in, which can be none. `None` when there's nothing to it.
    fn loader(&self, _software: &str) -> Option<&'static [config::File]> {
        None
    }
    fn crossplay(&self, _software: &str, _version: &str) -> Option<&'static dyn Crossplay> {
        None
    }
    /// `None` when no map can be made of a world of this version.
    fn map(&self, _version: &str) -> Option<&'static dyn Maps> {
        None
    }
    fn terrain(&self) -> Option<&'static dyn Terrain> {
        None
    }
    /// What can be set about one with this software and version.
    fn fields(&self, software: &str, version: &str) -> Vec<Field>;
    /// Whether something can be set while it runs. That's held until it has stopped.
    fn sets_while_running(&self) -> bool {
        true
    }
    /// Fails with why it can't be set like this. A secret in `all` is its new value, or whether it has one.
    fn check(&self, _its: &Its, _all: &Map<String, Value>) -> Result<()> {
        Ok(())
    }
    /// How they're set, by their ID. One that can't be what it is comes as the text that's there.
    /// `moved` is the port this run uses instead.
    fn options(&self, saved: &Saved, _folder: &Path, _moved: Option<Moved>) -> Result<Map<String, Value>> {
        Ok(self.fields(saved.text("software"), saved.text("version")).iter().map(|field| (field.id.into(), field.value(&saved.settings))).collect())
    }
    /// Sets some of a server that doesn't run, in its files or in `saved`.
    fn set(&self, saved: &mut Saved, _folder: &Path, changes: &Map<String, Value>) -> Result<()> {
        let fields = self.fields(saved.text("software"), saved.text("version"));
        saved.settings.extend(changes.iter().filter_map(|(id, value)| Some((id.clone(), fields.iter().find(|own| own.id == id)?.kind.fit(value)?))));
        Ok(())
    }
    /// What makes this one so at once in a running server of this version, when there's such a thing. `all` is how
    /// everything is set.
    fn commands(&self, _version: &str, _id: &str, _all: &Map<String, Value>) -> Vec<String> {
        Vec::new()
    }
    /// It's set like this from now on, while it runs. For what it reads again before its next start.
    fn rewrite(&self, _its: &Its, _all: &Map<String, Value>) -> Result<()> {
        Ok(())
    }
    /// What setting this comes down to, when it's about who may join.
    fn order(&self, _id: &str, _value: &Value) -> Option<Order> {
        None
    }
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
    game!("terraria", "Terraria", "landscape", Some(&terraria::Terraria)),
    game!("valheim", "Valheim", "forest", Some(&valheim::Valheim)),
    game!("factorio", "Factorio", "factory", Some(&factorio::Factorio)),
    game!("palworld", "Palworld", "pets", Some(&palworld::Palworld)),
    game!("rust", "Rust", "forest", Some(&rust::Rust)),
    game!("counter-strike-2", "Counter-Strike 2", "sports_esports", Some(&source::COUNTER_STRIKE_2)),
    game!("team-fortress-2", "Team Fortress 2", "sports_esports", Some(&source::TEAM_FORTRESS_2)),
    game!("garrys-mod", "Garry's Mod", "construction", Some(&source::GARRYS_MOD)),
];

pub fn all() -> &'static [Game] {
    &GAMES
}

pub fn find(id: &str) -> Option<&'static Game> {
    GAMES.iter().find(|game| game.id == id)
}

/// Words of this kind that a game has of its own, or else those that all of its family have.
pub fn words(lang: &str, kind: &str, game: &str, words: &str, values: &[(&str, &dyn fmt::Display)]) -> Option<String> {
    let of = |own: &str| WORDS.find(lang, &format!("{kind}.{own}.{words}"), values);
    of(game).or_else(|| of(find(game)?.runs?.family()?))
}
