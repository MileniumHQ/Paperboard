//! One server's life: started, read, stopped, and started again after a crash.
mod addons;
mod backups;
mod chat;
mod configs;
mod crossplay;
mod daily;
mod files;
mod ground;
mod leftover;
mod levels;
mod logs;
mod map;
mod mods;
mod moving;
mod options;
mod players;
mod rules;
mod steam;
mod talk;
mod updates;
mod worlds;

use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fmt::Display,
    fs, io,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, UdpSocket},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Error, Result, bail, ensure};
use paper::{
    BackupInfo, ConsoleLineType, HeldPort, PortProtocol, Ports,
    backups::Backups,
    console::Console,
    images::Images,
    keep::{Ask, Found, Heard, Hearing, Kept, Tell},
    panel::Panel,
};
use serde_json::{Map, Value};
use tokio::{
    sync::{mpsc, watch},
    task::{JoinSet, spawn_blocking},
    time::{sleep, timeout},
};

use crate::{
    WORDS,
    games::{self, Game, Its, Job, Lacks, Pending, Run, Runs, Said, Secrets, Stock, Told, options::Kind, swap, talks::Word},
    list::Saved,
    older,
    restore::{Journal, Restoring},
    words::{
        self, Choice, Facts, Land, Level, Live, Lock, Look, Moved, Naming, NewPack, Newest, Order, Player, Runtime, Setup, Shop, Staging, Status, Step, Who,
    },
    world_files::Upload,
};
use addons::{Shelf, Shelved};
pub use addons::{icon, picture};
use backups::{Backed, Under};
pub use backups::{CALLED_OFF, Ended, ROUTINE, Routine};
use configs::Configs;
use daily::Daily;
pub use files::text_in;
use ground::Drawn;
use levels::Stage;
use logs::Logs;
pub use logs::{FILE as LOG, place_of, text_of};
use map::Charts;
pub use map::FILE as MAP;
use mods::Rack;
use moving::Moving;
pub use options::HELD;
use options::Options;
use players::{Known, is_named};
use rules::{Book, Learned};
use steam::Latest;
use talk::Talking;
use updates::Updates;
use worlds::{Atlas, Charted};

/// How many seconds a server has to end once it had its time to write its world, or when it has none to write yet.
const ENDING: u32 = 10;
const SAVING: Duration = Duration::from_secs(120);
/// How many ports after its own are tried.
const PORTS: u16 = 100;
/// So many crashes within this long, and a person has to look at it.
const CRASHES: usize = 3;
const CRASHES_WITHIN: Duration = Duration::from_secs(600);
const AGAIN: Duration = Duration::from_secs(5);
/// How long a keeper may take to say what it has.
const ANSWER: Duration = Duration::from_secs(5);
/// So many lines that were typed in a terminal are waited for.
const TYPED: usize = 50;
/// The longest line that's waited for.
const LONGEST: usize = 64 * 1024;

/// What happened to a server, by its ID. The number is that of the run it's about.
pub struct News {
    pub server: String,
    run: u32,
    what: What,
}

enum What {
    Heard(Heard),
    /// It should have stopped by now.
    Overdue,
    /// It should have saved by now.
    Unsaved(u32),
    /// Time to start it after a crash.
    Again,
    Setup(Setup),
    /// What it needed is here. The settings are those that are different.
    Ready(Result<Map<String, Value>>),
    /// Everyone its files know.
    Read(Result<Vec<Player>>, Result<Option<Naming>, String>),
    /// What some of them are called now, by their ID.
    Named(Vec<(String, Result<Option<String>>)>),
    Rules(Learned),
    Worlds(Charted),
    Levels(Result<Stock>),
    /// What people call them.
    Titled(BTreeMap<String, String>),
    /// Those that someone looked for.
    Shop(Look, Result<Shop, String>),
    /// What's known of the one that's to be added, by the ticket of that.
    Item(u64, Staging, Result<Value>),
    /// The parts of its world.
    Lands(Result<Vec<Land>>),
    /// What it loads beside its game is here, or these plugins of that, by the ticket.
    Mods(u64, Result<Option<Vec<String>>>),
    /// It should have loaded some by now.
    Unloaded(u64),
    Addons(Shelved),
    Steam(Result<Newest>),
    /// What there is instead of its software, if that's something else.
    Newest(Result<Option<Choice>>),
    /// How something that was done about its files went, by its ticket.
    Files(u64, Result<Value, String>),
    /// Whom an order is about.
    Found {
        ticket: u64,
        order: Order,
        who: Result<Who>,
    },
    /// Of the backup with this number.
    Backup(u32, Backed),
    /// Something that it said where it's spoken with.
    Told(Word),
    /// Whatever else ran its world is gone.
    Freed(u64, Result<()>),
    /// How an order went.
    Did {
        ticket: u64,
        went: Result<(), String>,
    },
}

/// What's to be done about it that it can't do itself.
pub enum Next {
    Nothing,
    /// Its software was made, which these settings are for.
    Made(Map<String, Value>),
    Start,
    /// It stopped.
    Over,
    BackedUp(Ended),
    /// Its files are from a backup.
    Restored(Box<(Restoring, Journal)>),
}

/// What a script can wait for.
#[derive(Clone, Debug, PartialEq)]
pub enum Happened {
    Started,
    Stopped,
    Crashed,
    Joined(String),
    Left(String),
    Chat {
        who: String,
        words: String,
    },
    BackedUp(BackupInfo),
    /// Why not.
    NotBackedUp(String),
}

pub struct Server {
    pub saved: Saved,
    pub folder: PathBuf,
    game: Option<&'static Game>,
    facts: Facts,
    secrets: Secrets,
    talk: Option<Talking>,
    trouble: Option<String>,
    pub setup: Option<Setup>,
    /// The software it's getting.
    wanted: Option<Choice>,
    /// Something else runs its world.
    pub lock: Lock,
    /// Whoever waits for its new pack.
    packs: Option<u64>,
    /// What gets it ready. It ends when this goes.
    job: JoinSet<()>,
    live: Live,
    /// The ports of the run that began last.
    holds: Vec<HeldPort>,
    /// What its keeper holds.
    noted: Live,
    program: Option<Kept>,
    console: Console,
    chat: chat::Chat,
    /// The start of a line whose end hasn't come yet.
    rest: Vec<u8>,
    run: u32,
    /// How many times it was asked for its players that nobody has to see.
    quiet: u32,
    /// The names that follow are an answer to that.
    is_quiet: bool,
    saving: bool,
    saves: u32,
    under: Option<Under>,
    /// How many there were.
    backed: u32,
    /// It's to start once nobody needs its files to stay as they are, and whether its agreement was accepted.
    pub starts: Option<bool>,
    /// It's made from a backup, and isn't in the list yet.
    pub arriving: bool,
    backups: Backups,
    /// The folder that all servers are in, unless they're from when there was only one.
    servers: String,
    daily: Daily,
    updates: Updates,
    /// What it has is being swapped, with all that takes.
    moving: Option<Moving>,
    steam: Latest,
    /// It said that it crashed. Its exit code may still be a good one.
    crashed: bool,
    /// How its last run ended, since the panel started.
    pub over: Option<Over>,
    /// What was typed in its terminal, which that shows.
    typed: VecDeque<String>,
    /// What it was busy with in the line before.
    progress: Option<String>,
    crashes: Vec<Instant>,
    /// Something in its files is different by now.
    unread: bool,
    pub known: Known,
    options: Options,
    configs: Configs,
    /// Those of what lets players of another edition in.
    crossing: Configs,
    book: Book,
    atlas: Atlas,
    stage: Stage,
    rack: Rack,
    shelf: Shelf,
    logs: Logs,
    charts: Charts,
    ground: Drawn,
    /// Whoever waits until it has saved.
    savers: Vec<u64>,
    /// What scripts may wait for, since the last time.
    pub happened: Vec<Happened>,
    /// How orders went, by their ticket.
    pub answers: Vec<(u64, Result<Value, String>)>,
    news: mpsc::Sender<News>,
    pub lang: String,
}

/// In milliseconds since 1970.
fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// How a run ended.
#[derive(Clone, Copy)]
pub struct Over {
    pub crashed: bool,
    /// Of its program, when that ran at all.
    pub code: Option<u32>,
    pub at: u64,
}

impl Server {
    pub fn new(saved: Saved, servers: &str, news: mpsc::Sender<News>, backups: Backups, lang: &str) -> Self {
        Self {
            game: games::find(&saved.game),
            folder: folder(&saved.directory),
            saved,
            facts: Facts::default(),
            secrets: Secrets::new(),
            talk: None,
            trouble: None,
            setup: None,
            wanted: None,
            job: JoinSet::new(),
            live: Live::default(),
            holds: Vec::new(),
            noted: Live::default(),
            program: None,
            console: Console::default(),
            chat: chat::Chat::default(),
            rest: Vec::new(),
            run: 0,
            quiet: 0,
            is_quiet: false,
            saving: false,
            saves: 0,
            under: None,
            backed: 0,
            starts: None,
            arriving: false,
            backups,
            servers: servers.into(),
            daily: Daily::default(),
            updates: Updates::default(),
            moving: None,
            steam: Latest::default(),
            crashed: false,
            over: None,
            typed: VecDeque::new(),
            progress: None,
            crashes: Vec::new(),
            unread: false,
            known: Known::default(),
            options: Options::default(),
            configs: Configs::default(),
            crossing: Configs::default(),
            book: Book::default(),
            atlas: Atlas::default(),
            stage: Stage::default(),
            rack: Rack::default(),
            shelf: Shelf::default(),
            logs: Logs::default(),
            charts: Charts::default(),
            ground: Drawn::default(),
            savers: Vec::new(),
            happened: Vec::new(),
            lock: Lock::Free,
            packs: None,
            answers: Vec::new(),
            news,
            lang: lang.into(),
        }
    }

    pub fn runs(&self) -> Option<&'static dyn Runs> {
        self.game.and_then(|game| game.runs)
    }

    pub fn state(&self) -> words::Server {
        words::Server {
            id: self.saved.id.clone(),
            name: self.saved.name.clone(),
            game: self.saved.game.clone(),
            is_set_up: self.saved.is_set_up(),
            choice: self.saved.choice(),
            wanted: self.wanted.clone(),
            setup: self.going(),
            live: self.live.clone(),
            facts: self.facts.clone(),
            trouble: self.trouble.clone(),
            saving: self.saving,
            schedule: self.saved.backup_schedule.clone(),
            automation: self.saved.automation(),
            // That's part of what it's getting then
            backing: self.backing().filter(|_| !self.backs_up_to_move()),
            arriving: self.arriving,
            // The start that failed is over first
            lock: if self.is_offline() { self.lock } else { Lock::Free },
        }
    }

    fn going(&self) -> Option<Setup> {
        match (&self.setup, &self.under) {
            (Some(Setup::Going { step: step @ Step::BackingUp, .. }), Some(under)) => Some(Setup::Going { step: *step, share: under.percent(), of: None }),
            (own, _) => own.clone(),
        }
    }

    /// It's something else now, and so may be all of its files.
    pub fn become_other(&mut self, panel: &mut Panel, saved: Saved) {
        (self.game, self.saved, self.arriving) = (games::find(&saved.game), saved, false);
        self.changed();
        self.look(panel);
    }

    /// Any of its files can be different by now.
    fn changed(&mut self) {
        (self.known.stale, self.unread) = (true, true);
        self.options.stale();
        self.configs.stale();
        self.crossing.stale();
        self.book.stale();
        self.atlas.stale();
        self.stage.stale();
        self.rack.stale();
        self.shelf.stale();
        self.ground.stale();
    }

    pub fn is_offline(&self) -> bool {
        self.live.status == Status::Offline
    }

    fn its(&self) -> Its<'_> {
        Its { saved: &self.saved, folder: &self.folder, secrets: &self.secrets, lang: &self.lang }
    }

    /// It's getting what it needs.
    pub fn is_busy(&self) -> bool {
        matches!(self.setup, Some(Setup::Going { .. }))
    }

    pub fn is_installing(&self) -> bool {
        self.wanted.is_some()
    }

    /// What it would listen on. One that isn't set up has none yet.
    pub fn usual_ports(&self) -> impl Iterator<Item = u16> {
        let runs = self.runs().filter(|_| self.saved.is_set_up());
        let many = if self.saved.is_set_up() { runs.map_or(1, |runs| runs.ports()) } else { 0 };
        let beside = runs.map(|runs| runs.beside()).unwrap_or_default().iter().map(|own| self.port_of(own));
        (0..many).map(|own| self.facts.port.saturating_add(own)).chain(beside)
    }

    /// What it listens on now, or is about to.
    pub fn ports(&self) -> impl Iterator<Item = u16> {
        let moved = self.live.moved.map(|moved| moved.to);
        [Some(self.facts.port), moved].into_iter().flatten().chain(self.live.also.iter().copied()).filter(|_| !self.is_offline())
    }

    /// The same, for Paperboard to show and other panels to stay off.
    pub fn holds(&self) -> impl Iterator<Item = &HeldPort> {
        self.holds.iter().filter(|_| !self.is_offline())
    }

    /// Reads its files again.
    pub fn look(&mut self, panel: &mut Panel) {
        let Some(runs) = self.runs() else { return };
        self.secrets.clear();
        for field in runs.fields(self.saved.text("software"), self.saved.text("version")) {
            let Kind::Secret { name } = field.kind else { continue };
            match panel.secrets() {
                Ok(all) => self.secrets.extend(all.get(&self.secret(name)).map(|own| (field.id, own.clone()))),
                Err(why) => return self.trouble = Some(why.into()),
            }
        }
        match runs.facts(&self.its()) {
            Ok((mut facts, icon)) => {
                if let Some(moved) = self.live.moved.filter(|moved| moved.to == facts.port) {
                    facts.port = moved.from;
                }
                facts.own.extend(runs.beside().iter().map(|own| (own.id.into(), self.port_of(own).into())));
                let icon = icon.map(|file| panel.picture(file)).unwrap_or_default();
                (self.facts, self.trouble) = (Facts { icon, ..facts }, None);
            }
            Err(error) => self.trouble = Some(format!("{error:#}")),
        }
    }

    fn secret(&self, name: &str) -> String {
        format!("{}-{name}", self.saved.id)
    }

    fn word(&self, key: &str, values: &[(&str, &dyn Display)]) -> String {
        WORDS.get(&self.lang, key, values)
    }

    fn say(&mut self, kind: ConsoleLineType, key: &str, values: &[(&str, &dyn Display)]) {
        self.console.add(kind, &self.word(key, values));
    }

    /// Its files are what its settings say, wherever the last change of software ended.
    pub fn settle(&mut self) -> Result<()> {
        let left = swap::settle(&self.folder, swap::staging(&self.saved.settings)).with_context(|| self.word("errors.unsettled", &[]))?;
        if let Some(error) = left {
            self.say(ConsoleLineType::Warn, "console.leftOver", &[("error", &error)]);
        }
        Ok(())
    }

    /// Gets it the software that its settings name.
    pub fn set_up(&mut self, panel: &Panel) -> Result<()> {
        if self.saved.is_set_up() { Ok(()) } else { self.install(panel, self.saved.choice(), None) }
    }

    /// Gets it other software, or the same anew.
    pub fn change(&mut self, panel: &Panel, choice: Choice) -> Result<()> {
        if !self.is_offline() {
            bail!(self.word("versions.stopFirst", &[]));
        }
        self.may_have(&choice)?;
        self.install_instead(panel, choice, None)
    }

    /// Whether it can have this instead of what it has.
    fn may_have(&self, choice: &Choice) -> Result<()> {
        if !self.saved.is_set_up() {
            bail!(self.word("launch.notSetUp", &[("name", &self.saved.name)]));
        }
        let runs = self.runs().context("no such game")?;
        let had = self.saved.choice().software;
        if !runs.releases().is_empty() && had != choice.software {
            // A world that one made can be more than the other can read
            let name = |id: &str| runs.software().iter().find(|own| own.id == id).map_or(id.to_string(), |own| own.name.into());
            bail!(self.word("release.otherSoftware", &[("current", &name(&had)), ("wanted", &name(&choice.software))]));
        }
        Ok(())
    }

    fn may_change(&self) -> Result<()> {
        if !self.saved.is_set_up() {
            bail!(self.word("launch.notSetUp", &[("name", &self.saved.name)]));
        }
        if !self.is_offline() {
            bail!(self.word("versions.stopFirst", &[]));
        }
        Ok(())
    }

    /// Gets it another pack. `answers` has this ticket once it's there.
    pub fn repack(&mut self, panel: &Panel, new: NewPack, ticket: u64) -> Result<()> {
        ensure!(!self.is_busy(), self.word("backups.busy", &[]));
        let none = Choice { software: self.saved.text("software").into(), version: self.facts.version.clone(), pack: None };
        let (choice, given) = match new {
            NewPack::Of(choice) => (choice, None),
            NewPack::Remove => (none, None),
            NewPack::File(given) => (none, Some(Upload { name: String::new(), given, here: panel.own().id.clone(), lang: self.lang.clone() })),
        };
        self.may_change()?;
        self.install_instead(panel, choice, given)?;
        self.packs = Some(ticket);
        Ok(())
    }

    /// A switch that failed before this doesn't decide anymore whether it's on after that.
    fn install_instead(&mut self, panel: &Panel, choice: Choice, given: Option<Upload>) -> Result<()> {
        let is_moving = self.is_moving();
        self.install(panel, choice, given)?;
        if !is_moving {
            self.moving = None;
        }
        Ok(())
    }

    fn install(&mut self, panel: &Panel, choice: Choice, given: Option<Upload>) -> Result<()> {
        if self.is_busy() {
            return Ok(());
        }
        if self.is_held() {
            bail!(self.word("backups.busy", &[]));
        }
        self.settle()?;
        let runs = self.runs().context("no such game")?;
        if let Some(why) = runs.refuses(std::env::consts::OS, std::env::consts::ARCH, &self.lang) {
            bail!(why);
        }
        if let Some(why) = runs.is_in_linux(&choice.software).then(|| games::no_linux(&self.lang)).flatten() {
            bail!(why);
        }
        self.wanted = Some(choice.clone());
        let (was, folder, lang) = (self.saved.clone(), self.folder.clone(), self.lang.clone());
        let (endpoints, packages, given) = (panel.endpoints().clone(), panel.packages(), given.map(|own| (own, panel.fetcher())));
        self.begin(Step::Looking, |news| runs.install(Job { choice, given, was, folder, endpoints, packages, lang, news }));
        Ok(())
    }

    /// Gets what it can't start without. Then it starts.
    fn need(&mut self, panel: &Panel, lacks: Lacks, agree: bool) -> Result<()> {
        let Lacks::Runtime(own) = lacks else {
            self.install(panel, self.saved.choice(), None)?;
            self.starts = Some(agree);
            return Ok(());
        };
        let (packages, lang) = (panel.packages(), self.lang.clone());
        self.begin(Step::Runtime { own, here: false }, |news| {
            Box::pin(async move {
                games::get_runtime(&packages, own, &lang, &*news).await?;
                Ok(Map::new())
            })
        });
        Ok(())
    }

    fn begin(&mut self, step: Step, job: impl FnOnce(Told) -> Pending<Map<String, Value>>) {
        self.run += 1;
        let first = Setup::Going { step, share: None, of: None };
        self.setup = Some(first.clone());
        // Only how it is now matters, not every step on the way
        let (now, mut later) = watch::channel(first);
        let tell = move |setup| {
            _ = now.send_if_modified(|own| {
                *own != setup && {
                    *own = setup;
                    true
                }
            })
        };
        let mut job = job(Box::new(tell));
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        self.job = JoinSet::new();
        self.job.spawn(async move {
            loop {
                let (what, over) = tokio::select! {
                    // Which step it was at when it ended matters too
                    biased;
                    Ok(()) = later.changed() => (What::Setup(later.borrow_and_update().clone()), false),
                    went = &mut job => (What::Ready(went), true),
                };
                if news.send(News { server: server.clone(), run, what }).await.is_err() || over {
                    return;
                }
            }
        });
    }

    pub fn fail(&mut self, installing: bool, why: String) {
        (self.starts, self.wanted, self.updates) = (None, None, Updates::default());
        if self.packs.is_some() {
            self.setup = None;
            return self.packed(Err(why));
        }
        let step = if let Some(Setup::Going { step, .. }) = self.setup { step } else { Step::Looking };
        self.setup = Some(Setup::Failed { installing, step, why });
    }

    /// Whoever waits for its new pack hears how that went.
    pub fn packed(&mut self, went: Result<Value, String>) {
        self.answers.extend(self.packs.take().map(|ticket| (ticket, went)));
    }

    /// Accepts what its maker requires.
    pub fn agree(&mut self, panel: &mut Panel) -> Result<()> {
        if !self.saved.is_set_up() {
            bail!(self.word("launch.notSetUp", &[("name", &self.saved.name)]));
        }
        if self.is_busy() || self.is_held() {
            bail!(self.word("backups.busy", &[]));
        }
        self.runs().context("no such game")?.agree(&self.folder)?;
        self.look(panel);
        Ok(())
    }

    /// Whoever looks at this wants to know how it is now, whatever was read before.
    pub fn stale(&mut self, look: &Look) {
        match look {
            Look::Players { .. } => self.known.stale = true,
            Look::Options { .. } => self.options.stale(),
            Look::Config { .. } => self.configs.stale(),
            Look::Crossplay { .. } => {
                self.crossing.stale();
                self.shelf.stale();
            }
            Look::Rules { .. } => self.book.stale(),
            Look::Worlds { .. } => self.atlas.stale(),
            Look::Levels { .. } => self.stage.stale(),
            Look::Mods { .. } => self.rack.stale(),
            Look::Logs { .. } => self.logs.stale(),
            Look::Addons { .. } => self.shelf.stale(),
            Look::Steam { .. } => self.steam.stale(),
            Look::Ground { .. } => self.ground.stale(),
            _ => {}
        }
    }

    /// Whether what's known for this is from after it was `stale`.
    pub fn is_fresh(&self, look: &Look) -> bool {
        match look {
            Look::Players { .. } => self.known.is_fresh(),
            Look::Rules { .. } => self.book.is_fresh(),
            Look::Worlds { .. } => self.atlas.is_fresh(),
            Look::Levels { .. } => self.stage.is_fresh(),
            Look::Addons { .. } => self.shelf.is_fresh(),
            Look::Crossplay { .. } => self.shelf.is_read(),
            Look::Steam { .. } => self.steam.is_known(),
            // The others are read at once, or looked up for this alone
            _ => true,
        }
    }

    /// `taken` are the ports of this panel's others, which may not have opened them yet.
    pub fn start(&mut self, panel: &mut Panel, agree: bool, taken: &HashSet<u16>) -> Result<()> {
        if !self.is_offline() || self.is_busy() {
            return Ok(());
        }
        if self.is_held() {
            self.starts = Some(agree);
            self.setup = Some(Setup::Going { step: Step::BackedUp, share: None, of: None });
            return Ok(());
        }
        (self.setup, self.moving) = (None, None);
        if self.updates_first(panel, agree) {
            return Ok(());
        }
        let went = match self.try_start(panel, agree, taken) {
            Err(error) => match error.downcast::<Lacks>() {
                Ok(lacks) => self.need(panel, lacks, agree),
                Err(error) => Err(error),
            },
            went => went,
        };
        if let Err(error) = &went {
            self.say(ConsoleLineType::Error, "console.failed", &[("error", &format!("{error:#}"))]);
        }
        went
    }

    fn try_start(&mut self, panel: &mut Panel, agree: bool, taken: &HashSet<u16>) -> Result<()> {
        let game = self.game.context("no such game")?;
        let Some(runs) = game.runs else { bail!(self.word("servers.notYet", &[("game", &game.name)])) };
        if !self.saved.is_set_up() {
            bail!(self.word("launch.notSetUp", &[("name", &self.saved.name)]));
        }
        if agree {
            runs.agree(&self.folder)?;
        }
        self.settle()?;
        // Nobody may have been here when its last run ended
        self.set_held()?;
        self.make_up(panel, runs)?;
        self.look(panel);
        if let Some(trouble) = &self.trouble {
            bail!(trouble.clone());
        }
        if let Some(agreement) = runs.agreement().filter(|_| !self.facts.agreed) {
            bail!(self.word("dialogs.agreementRequired", &[("holder", &agreement.holder)]));
        }
        let Ports { refuse, held } = panel.ports_taken().clone();
        let taken = &taken.iter().copied().chain(held.iter().flat_map(|own| own.port..=own.last())).collect();
        let also = self.listens(taken)?;
        let from = self.facts.port;
        let last = from.saturating_add(PORTS);
        let is_free = |port: u16| !taken.contains(&port) && !also.contains(&port) && is_free(port, if runs.is_udp() { udp } else { tcp });
        let Some(to) = (from..=last).find(|port| (0..runs.ports()).all(|own| port.checked_add(own).is_some_and(is_free))) else {
            bail!(self.word("launch.noPort", &[("port", &from), ("count", &(last - from))]))
        };
        let moved = (to != from).then_some(Moved { from, to });
        let mut also: Vec<u16> = (1..runs.ports()).map(|own| to + own).chain(also).collect();
        let beside = self.beside(runs, to, &mut also, taken)?;
        if refuse {
            let label = game.name.to_string();
            let mut all = [(label, to, from)].into_iter().chain(beside.iter().map(|(own, to, from)| (self.word(own.label, &[]), *to, *from)));
            if let Some((label, _, port)) = all.find(|(_, to, from)| to != from) {
                bail!(match held.iter().find(|own| (own.port..=own.last()).contains(&port)) {
                    Some(own) => self.word("launch.portHeld", &[("label", &label), ("port", &port), ("holder", &own.label)]),
                    None => self.word("launch.portInUse", &[("label", &label), ("port", &port)]),
                });
            }
        }
        let mut facts = self.facts.clone();
        facts.own.extend(beside.iter().map(|(own, port, _)| (own.id.into(), (*port).into())));
        let mut launch = runs.launch(&self.its(), &facts, moved.map(|moved| moved.to))?;
        if runs.is_in_linux(self.saved.text("software")) {
            let linux = games::linux();
            if !linux::is_here(&linux) {
                bail!(Lacks::Runtime(Runtime::Linux));
            }
            let private: Vec<u16> = beside.iter().filter(|(own, ..)| own.private).map(|(_, port, _)| *port).collect();
            let ports: Vec<u16> = [to].into_iter().chain(also.iter().copied()).filter(|port| !private.contains(port)).collect();
            launch.command = linux::within(
                &linux,
                &launch.command,
                &linux::Given { folders: &[&self.folder], ports: &ports, private: &private, terminal: runs.terminal() },
            )?;
        }
        let mut own = runs.begins(&self.its(), &facts);
        own.extend(beside.iter().map(|(own, port, _)| (own.id.into(), (*port).into())));
        self.have(Kept::start(&self.saved.id, &launch.command, runs.terminal())?);
        launch.says.iter().for_each(|(kind, text)| self.console.add(*kind, text));
        if let Some(moved) = moved {
            self.say(ConsoleLineType::Warn, "console.portMoved", &[("from", &moved.from), ("to", &moved.to)]);
        }
        for (own, to, from) in beside.into_iter().filter(|(_, to, from)| to != from) {
            let label = self.word(own.label, &[]);
            self.say(ConsoleLineType::Warn, "console.portMovedNamed", &[("label", &label), ("from", &from), ("to", &to)]);
        }
        self.live = Live { status: Status::Starting, moved, also, own, ..Default::default() };
        self.begin_talk(panel, runs, false);
        (self.crashed, self.lock) = (false, Lock::Free);
        self.known.news = true;
        Ok(())
    }

    /// Goes on with the program it had when this panel last ran, if that's still there.
    pub async fn go_on(&mut self, panel: &mut Panel) -> Result<()> {
        let servers = folder(&self.servers);
        let last = older::Last::read(&servers, &self.saved.id)?;
        self.go_on_from(panel, &last).await?;
        Ok(older::Last::forget(&servers, &self.saved.id)?)
    }

    async fn go_on_from(&mut self, panel: &mut Panel, last: &older::Last) -> Result<()> {
        let mut is_older = false;
        let found = match Kept::find(&self.saved.id).await? {
            Found::Nothing => {
                is_older = true;
                older::find(&self.saved).await?
            }
            found => found,
        };
        let (kept, mut hearing) = match found {
            Found::Runs(kept, hearing) => (kept, hearing),
            Found::Lost(note) => {
                self.remember();
                self.forget_running(panel);
                let was = if is_older && note.is_empty() { self.of_older(panel, last) } else { noted(&note) };
                return self.lost(was);
            }
            Found::Nothing => {
                self.remember();
                if last.running {
                    let was = self.of_older(panel, last);
                    self.lost(was)?;
                }
                return Ok(());
            }
        };
        let mut past = Vec::new();
        let note = loop {
            match timeout(ANSWER, hearing.next()).await.context("its keeper doesn't answer")? {
                Some(Heard::Told(Tell::Now { note, .. })) => break note,
                Some(Heard::Told(_)) => {}
                Some(Heard::Printed(bytes)) => past.extend(bytes),
                Some(Heard::Failed(why)) => bail!(why),
                None => bail!("its keeper said nothing"),
            }
        };
        let is_new = is_older && note.is_empty();
        self.live = if is_new { self.of_older(panel, last) } else { noted(&note) };
        if !is_new {
            self.noted = self.live.clone();
        }
        // What happened meanwhile is at the end of this, and what's in the note is told again
        self.printed(&past, true);
        self.have((kept, hearing));
        self.note();
        if let Some(runs) = self.runs() {
            self.look(panel);
            self.begin_talk(panel, runs, true);
        }
        match self.live.status {
            Status::Online => {
                // Whatever copied its files ended with the last panel
                self.unpause();
                self.greet();
            }
            // Whoever waited for that is gone
            Status::Stopping | Status::Restarting => self.later(self.stopping(), What::Overdue),
            Status::Offline | Status::Starting => {}
        }
        Ok(())
    }

    /// How a run is going that v0.5 began.
    fn of_older(&mut self, panel: &mut Panel, last: &older::Last) -> Live {
        self.look(panel);
        let mut live = Live { status: Status::Online, since: last.online_since, moved: last.moved(), ..Default::default() };
        if let Some(runs) = self.runs() {
            live.own = runs.begins(&self.its(), &self.facts);
            live.own.extend(runs.beside().iter().map(|own| (own.id.into(), last.port_of(self.port_of(own)).into())));
        }
        live
    }

    /// It ran until the computer shut down, or lost power.
    fn lost(&mut self, mut was: Live) -> Result<()> {
        if let Some(runs) = self.runs() {
            runs.ends(&self.its(), &mut was)?;
            runs.over(&self.folder, was.moved)?;
        }
        self.set_held()?;
        // It was to stop anyway
        if matches!(was.status, Status::Stopping | Status::Offline) {
            return Ok(());
        }
        let starts = self.saved.automation().restart_after_crash;
        self.starts = starts.then_some(false);
        self.say(ConsoleLineType::Warn, if starts { "console.lostRestarting" } else { "console.lost" }, &[]);
        Ok(())
    }

    fn have(&mut self, (kept, mut hearing): (Kept, Hearing)) {
        self.run += 1;
        self.program = Some(kept);
        (self.quiet, self.saving) = (0, false);
        self.typed.clear();
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            while let Some(heard) = hearing.next().await {
                if news.send(News { server: server.clone(), run, what: What::Heard(heard) }).await.is_err() {
                    return;
                }
            }
        });
    }

    pub fn on_news(&mut self, panel: &mut Panel, news: News) -> Next {
        match news.what {
            // These are as good in the next run
            What::Read(went, naming) => {
                self.read_them(went, naming);
                return Next::Nothing;
            }
            What::Named(names) => {
                self.named(names);
                return Next::Nothing;
            }
            What::Rules(learned) => {
                self.learned(learned);
                return Next::Nothing;
            }
            What::Worlds(charted) => {
                self.charted(charted);
                return Next::Nothing;
            }
            What::Levels(went) => {
                self.staged(went);
                return Next::Nothing;
            }
            What::Titled(titles) => {
                self.titled(titles);
                return Next::Nothing;
            }
            What::Shop(look, went) => {
                self.found_levels(&look, went);
                return Next::Nothing;
            }
            What::Item(ticket, staging, went) => {
                self.looked_up(panel, ticket, &staging, went);
                return Next::Nothing;
            }
            What::Lands(went) => {
                self.surveyed(went);
                return Next::Nothing;
            }
            What::Addons(shelved) => {
                self.shelved(shelved);
                return Next::Nothing;
            }
            What::Steam(went) => {
                self.newest_on_steam(went);
                return Next::Nothing;
            }
            What::Mods(ticket, went) => {
                self.brought(panel, ticket, went);
                return Next::Nothing;
            }
            What::Files(ticket, went) => {
                self.answers.push((ticket, went));
                self.changed();
                self.look_again(panel);
                return Next::Nothing;
            }
            What::Found { ticket, order, who } => {
                self.found(panel, ticket, order, who);
                return Next::Nothing;
            }
            What::Backup(..) | What::Freed(..) => {}
            _ if news.run != self.run => return Next::Nothing,
            _ => {}
        }
        let next = match news.what {
            What::Backup(number, news) => self.backed(number, news),
            What::Heard(Heard::Printed(bytes)) => {
                self.printed(&bytes, false);
                Next::Nothing
            }
            What::Heard(Heard::Told(Tell::Ended { code })) => self.over(panel, Some(code)),
            What::Heard(Heard::Told(_)) => Next::Nothing,
            What::Heard(Heard::Failed(why)) => {
                self.say(ConsoleLineType::Error, "console.failed", &[("error", &why)]);
                // Nothing would be different the next time
                self.live.status = Status::Stopping;
                self.over(panel, None)
            }
            What::Told(word) => {
                self.told(word);
                Next::Nothing
            }
            What::Overdue => {
                self.say(ConsoleLineType::Error, "console.forced", &[]);
                self.end();
                Next::Nothing
            }
            What::Unsaved(saves) => {
                if self.saving && saves == self.saves {
                    self.say(ConsoleLineType::Error, "console.saveUnconfirmed", &[]);
                    self.not_saved(&self.word("console.saveUnconfirmed", &[]));
                }
                Next::Nothing
            }
            What::Setup(setup) => {
                self.setup = Some(setup);
                Next::Nothing
            }
            What::Ready(went) => {
                self.setup = None;
                self.steam.stale();
                let installing = self.wanted.take().is_some();
                match went {
                    Ok(settings) if installing => {
                        if self.updates.is_known() {
                            let new = settings.get(games::steam::BUILD).or(settings.get("version"));
                            self.say(ConsoleLineType::Info, "console.updated", &[("version", &new.and_then(Value::as_str).unwrap_or_default())]);
                        }
                        Next::Made(settings)
                    }
                    Ok(_) => Next::Start,
                    Err(error) => {
                        eprintln!("{} isn't ready: {error:#}", self.saved.id);
                        self.fail(installing, explain(&error, &self.lang));
                        Next::Nothing
                    }
                }
            }
            What::Newest(went) => {
                self.newest_is(panel, went);
                Next::Nothing
            }
            What::Freed(ticket, went) => self.freed(ticket, went),
            What::Unloaded(ticket) => {
                self.not_loaded(ticket);
                Next::Nothing
            }
            What::Did { ticket, went } => {
                self.did(ticket, went);
                Next::Nothing
            }
            What::Read(..) | What::Named(_) | What::Rules(_) | What::Worlds(_) | What::Levels(_) | What::Lands(_) => Next::Nothing,
            What::Titled(_) | What::Shop(..) | What::Item(..) | What::Mods(..) => Next::Nothing,
            What::Addons(_) | What::Steam(_) | What::Files(..) | What::Found { .. } => Next::Nothing,
            What::Again if self.is_offline() => Next::Start,
            What::Again => Next::Nothing,
        };
        self.look_again(panel);
        next
    }

    fn look_again(&mut self, panel: &mut Panel) {
        if std::mem::take(&mut self.unread) {
            self.options.stale();
            self.look(panel);
        }
    }

    /// `past` is what was printed while nobody listened, or even before.
    fn printed(&mut self, bytes: &[u8], past: bool) {
        self.rest.extend(bytes);
        while let Some(end) = self.rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=end).collect();
            self.line(&String::from_utf8_lossy(&line), past);
        }
        if self.rest.len() > LONGEST {
            let line = std::mem::take(&mut self.rest);
            self.line(&String::from_utf8_lossy(&line), past);
        }
    }

    fn line(&mut self, line: &str, past: bool) {
        let Some(runs) = self.runs() else { return };
        let line = self.redacted(line.trim_end_matches(['\r', '\n']));
        let own = runs.plain(&line);
        let line = &own.text;
        if line.trim().is_empty() {
            return;
        }
        let progress = runs.progress(line).map(String::from);
        if progress.is_some() && progress == self.progress {
            return;
        }
        self.progress = progress;
        let its = Its { saved: &self.saved, folder: &self.folder, secrets: &self.secrets, lang: &self.lang };
        let said = runs.hear(line, &mut Run { its, live: &mut self.live, past });
        self.answered(runs, line, &said);
        self.hear_rule(line);
        self.loaded(line);
        self.known.news |= self.chat.hear(&said);
        if let (false, Said::Joined(name) | Said::Left(name) | Said::Player(name)) = (past, &said)
            && let Err(error) = runs.players().see(&self.folder, name, line)
        {
            eprintln!("that {name} was on {} isn't written down: {error:#}", self.saved.id);
        }
        let joined = if let (false, Said::Joined(name)) = (past, &said) { Some(name.clone()) } else { None };
        // Its terminal shows what was typed, which its console does already
        if self.typed.front().is_some_and(|own| own == line) {
            self.typed.pop_front();
            return;
        }
        if let Some(then) = self.understand(runs, said, past) {
            match runs.shown(line) {
                Some(own) if own.is_empty() => {}
                Some(own) => self.console.add(runs.kind(line), &own),
                None => self.console.add(runs.kind(line), &own.to_string()),
            }
            if let Some(name) = joined {
                self.turn_away(runs, &name);
            }
            self.follow(then);
        }
    }

    /// Without the secrets that it runs with, or will.
    fn redacted(&self, line: &str) -> String {
        let running = self.talk.iter().flat_map(|own| own.secrets.values());
        self.secrets.values().chain(running).filter(|own| !own.is_empty()).fold(line.to_string(), |line, secret| line.replace(secret, "[redacted]"))
    }

    /// Takes in what it said. Returns whether it's to be greeted or asked who's on, or `None` for what nobody has to see.
    fn understand(&mut self, runs: &'static dyn Runs, said: Said, past: bool) -> Option<(bool, bool)> {
        // Only what follows such an answer belongs to it
        self.is_quiet &= matches!(said, Said::Player(_) | Said::More | Said::Settled(..));
        let (mut greets, mut asks) = (false, false);
        let live = &mut self.live;
        self.known.stale |= matches!(said, Said::Joined(_) | Said::Left(_) | Said::Players { names: Some(_), .. } | Said::Player(_) | Said::More | Said::Lists);
        match said {
            Said::Ready if live.status == Status::Starting => {
                live.status = Status::Online;
                // A new world is there by now
                self.atlas.stale();
                live.since = Some(now());
                greets = !past;
                if let Err(error) = runs.ready(&self.folder) {
                    self.console.add(ConsoleLineType::Error, &format!("{error:#}"));
                }
                self.happened.extend((!past).then_some(Happened::Started));
            }
            // Someone typed it in the console or in the game
            Said::Stopping if live.status == Status::Online => live.status = Status::Stopping,
            Said::Joined(name) => {
                live.players.retain(|own| !own.eq_ignore_ascii_case(&name));
                live.players.push(name.clone());
                self.happened.extend((!past).then_some(Happened::Joined(name)));
                asks = !past && runs.players().asks_at_join();
            }
            Said::Left(name) => {
                live.players.retain(|own| !own.eq_ignore_ascii_case(&name));
                self.happened.extend((!past).then_some(Happened::Left(name)));
            }
            Said::Chat { who, words } => self.happened.extend((!past).then_some(Happened::Chat { who, words })),
            Said::Players { most, names } => {
                live.max_players = most.or(live.max_players);
                if let Some(names) = names {
                    live.players = names;
                }
                self.is_quiet = past || self.quiet > 0;
                self.quiet = self.quiet.saturating_sub(1);
                if self.is_quiet {
                    return None;
                }
            }
            Said::Player(name) => {
                live.players.retain(|own| !own.eq_ignore_ascii_case(&name));
                live.players.push(name);
                // Some say how many there are only after them
                if past || self.is_quiet || self.quiet > 0 {
                    return None;
                }
            }
            Said::Saved => self.heard_saved(),
            Said::Paused => self.heard_paused(false),
            Said::Answered => {
                let asked = self.saving || self.is_pausing();
                self.heard_paused(false);
                self.heard_saved();
                if asked {
                    return None;
                }
            }
            Said::Crashed => self.crashed = true,
            Said::Stuck(why) if !past => {
                self.console.add(ConsoleLineType::Error, &self.word(why, &[]));
                self.crashed = true;
                self.end();
                return None;
            }
            Said::Locked if !past && self.live.status == Status::Starting => self.lock = Lock::Held,
            Said::More if past || self.is_quiet => return None,
            Said::Others => asks = self.live.status == Status::Online,
            Said::Lists => self.unread = true,
            Said::Settled(id, value) => {
                self.saved.settings.insert(id.into(), value);
                self.unread = true;
                if self.is_quiet {
                    return None;
                }
            }
            // Only this panel asks for it with these numbers
            Said::Vital { whose, what, value } => {
                self.vital(&whose, what, value);
                return None;
            }
            // Nobody can tell anymore who asked for it
            Said::Place { .. } if past => return None,
            Said::Place { whose, at } if self.is_at(&whose, at.clone()) => return None,
            Said::Unsaid => return None,
            Said::Ready | Said::More | Said::Stopping | Said::Locked | Said::Place { .. } | Said::Stuck(_) | Said::Server(_) | Said::Nothing => {}
        }
        Some((greets, asks))
    }

    fn follow(&mut self, (greets, asks): (bool, bool)) {
        if greets {
            self.greet();
        } else if asks {
            self.ask_who();
        }
    }

    /// Whoever waits for that hears why.
    fn not_saved(&mut self, why: &str) {
        self.saving = false;
        self.answers.extend(self.savers.drain(..).map(|ticket| (ticket, Err(why.into()))));
    }

    fn heard_saved(&mut self) {
        self.saving = false;
        self.answers.extend(self.savers.drain(..).map(|ticket| (ticket, Ok(Value::Null))));
        self.book.stale();
        self.heard_paused(true);
    }

    fn write(&mut self, line: &str) {
        if let Some(talk) = &self.talk {
            // quiet: it ends just before the run does
            let _ = talk.tells.send(line.into());
            return;
        }
        let (Some(program), Some(runs)) = (&self.program, self.runs()) else { return };
        match runs.pass(&self.folder, line) {
            Ok(line) => {
                if runs.terminal().is_some() {
                    self.typed.push_back(self.redacted(&line));
                    // One that it never showed isn't waited for
                    while self.typed.len() > TYPED {
                        self.typed.pop_front();
                    }
                }
                program.write(&runs.bytes(&line));
            }
            Err(error) => self.console.add(ConsoleLineType::Error, &format!("{error:#}")),
        }
    }

    /// It takes commands now.
    fn greet(&mut self) {
        if !self.runs().is_some_and(|runs| runs.has_commands()) {
            return;
        }
        self.tell_untold();
        self.tell_rules();
        self.ask_who();
    }

    fn ask_who(&mut self) {
        if let Some(runs) = self.runs() {
            self.quiet += 1;
            self.write(runs.who());
        }
    }

    /// Its keeper holds how it's going, for this panel's next start.
    pub fn note(&mut self) {
        if let Some(program) = self.program.as_ref().filter(|_| self.live != self.noted) {
            program.ask(&Ask::Note { text: serde_json::to_string(&self.live).expect("it's always JSON") });
            self.noted.clone_from(&self.live);
        }
    }

    /// Stops it, and starts it again when `again`. Or it doesn't get ready anymore.
    pub fn stop(&mut self, again: bool) {
        self.moving = None;
        self.packed(Ok(CALLED_OFF));
        (self.setup, self.wanted, self.starts, self.job) = (None, None, None, JoinSet::new());
        self.stay_stopped();
        self.updates = Updates::default();
        match self.live.status {
            Status::Offline => self.run += 1,
            Status::Stopping => {}
            // It's on its way, but not back again
            Status::Restarting => self.live.status = if again { Status::Restarting } else { Status::Stopping },
            Status::Starting | Status::Online if self.runs().is_some_and(|runs| !runs.has_commands()) => {
                self.live.status = if again { Status::Restarting } else { Status::Stopping };
                self.say(ConsoleLineType::Command, "console.savesAsItQuits", &[("game", &self.game.map(|game| game.name).unwrap_or_default())]);
                if again {
                    self.say(ConsoleLineType::Info, "console.restarting", &[]);
                }
                if let Some(program) = &self.program {
                    program.ask(&Ask::End { within: self.stopping().as_secs() as u32 + ENDING });
                }
                self.later(self.stopping(), What::Overdue);
            }
            // It reads no commands yet, and has nothing to save
            Status::Starting => {
                self.live.status = if again { Status::Restarting } else { Status::Stopping };
                self.end();
            }
            Status::Online => {
                self.live.status = if again { Status::Restarting } else { Status::Stopping };
                if let Some(runs) = self.runs() {
                    self.console.add(ConsoleLineType::Command, runs.stop());
                    self.write(runs.stop());
                    if self.talk.as_ref().is_some_and(|own| own.tells.is_closed()) {
                        self.end();
                    }
                }
                if again {
                    self.say(ConsoleLineType::Info, "console.restarting", &[]);
                }
                self.later(self.stopping(), What::Overdue);
            }
        }
    }

    fn stopping(&self) -> Duration {
        Duration::from_secs(self.runs().map_or(0, |runs| runs.stopping()).into())
    }

    /// For one that reads none.
    fn needs_commands(&self, words: &str) -> Result<()> {
        let without = self.game.filter(|game| game.runs.is_some_and(|runs| !runs.has_commands()));
        without.map_or(Ok(()), |game| Err(Error::msg(self.word(words, &[("game", &game.name)]))))
    }

    fn end(&self) {
        if let Some(program) = &self.program {
            program.ask(&Ask::End { within: ENDING });
        }
    }

    /// `answers` has the ticket once it's written.
    pub fn save(&mut self, ticket: u64) -> Result<()> {
        self.needs_commands("errors.noSave")?;
        if let Some(game) = self.game.filter(|game| game.runs.is_some_and(|runs| runs.save().is_empty())) {
            bail!(self.word("errors.nothingToSave", &[("game", &game.name)]));
        }
        let Some(runs) = self.runs().filter(|_| self.live.status == Status::Online) else { bail!(self.word("errors.commandOffline", &[])) };
        self.savers.push(ticket);
        if !self.saving {
            self.saving = true;
            self.saves += 1;
            self.write(runs.save());
            self.later(SAVING, What::Unsaved(self.saves));
        }
        Ok(())
    }

    pub fn command(&mut self, typed: &str) -> Result<()> {
        // A second line would be a second command
        let typed = typed.trim().replace(['\n', '\r'], " ");
        if typed == "clear" {
            self.console.clear();
            return Ok(());
        }
        if typed.is_empty() {
            return Ok(());
        }
        self.needs_commands("errors.noCommands")?;
        if self.is_offline() {
            bail!(self.word("errors.commandOffline", &[]));
        }
        let line = self.runs().context("no such game")?.typed(&typed).map_err(|why| Error::msg(self.word(why, &[])))?;
        self.console.add(ConsoleLineType::Command, &typed);
        self.write(&line);
        Ok(())
    }

    /// Says this to everyone who's on.
    pub fn tell(&mut self, words: &str) -> Result<()> {
        self.needs_commands("errors.noCommands")?;
        let runs = self.runs().context("no such game")?;
        if self.live.status != Status::Online {
            bail!(self.word("errors.commandOffline", &[]));
        }
        let words = words.trim().replace(['\n', '\r'], " ");
        let line = runs.tell(&words).map_err(|why| Error::msg(self.word(why, &[])))?;
        self.say_to_it(&line);
        if !runs.repeats(self.saved.text("version")) {
            self.known.news |= self.chat.hear(&Said::Server(words));
        }
        Ok(())
    }

    /// Its program ended.
    fn over(&mut self, panel: &mut Panel, code: Option<u32>) -> Next {
        let last = std::mem::take(&mut self.rest);
        self.line(&String::from_utf8_lossy(&last), false);
        self.end_talk(panel);
        let mut was = std::mem::take(&mut self.live);
        self.noted = Live::default();
        self.run += 1;
        (self.program, self.saving) = (None, false);
        self.give_up();
        if let Some(runs) = self.runs()
            && let Err(error) = runs.ends(&self.its(), &mut was).and_then(|()| runs.over(&self.folder, was.moved))
        {
            self.console.add(ConsoleLineType::Error, &format!("{error:#}"));
        }
        if let Err(error) = self.set_held() {
            self.console.add(ConsoleLineType::Error, &format!("{error:#}"));
        }
        self.look(panel);
        self.atlas.stale();
        if was.status == Status::Restarting {
            return Next::Start;
        }
        let crashed = was.status != Status::Stopping && (self.crashed || code != Some(0));
        self.say(if crashed { ConsoleLineType::Warn } else { ConsoleLineType::Info }, "console.stopped", &[]);
        self.over = Some(Over { crashed, code, at: now() });
        self.happened.push(Happened::Stopped);
        if crashed {
            self.happened.push(Happened::Crashed);
            self.after_crash(was.status == Status::Starting, code.filter(|code| *code != 0));
        }
        Next::Over
    }

    fn after_crash(&mut self, starting: bool, code: Option<u32>) {
        let words = match (starting, code) {
            (false, None) => "console.crashed",
            (false, Some(_)) => "console.crashedCode",
            (true, None) => "console.crashedStarting",
            (true, Some(_)) => "console.crashedStartingCode",
        };
        self.say(ConsoleLineType::Error, words, &[("code", &code.unwrap_or_default())]);
        // Its next start would go the same way
        if starting || !self.saved.automation().restart_after_crash {
            return;
        }
        self.crashes.retain(|at| at.elapsed() < CRASHES_WITHIN);
        self.crashes.push(Instant::now());
        if self.crashes.len() >= CRASHES {
            self.say(ConsoleLineType::Error, "console.crashLimit", &[("count", &CRASHES), ("minutes", &(CRASHES_WITHIN.as_secs() / 60))]);
            self.crashes.clear();
        } else {
            self.say(ConsoleLineType::Info, "console.restartingIn", &[("seconds", &AGAIN.as_secs())]);
            self.later(AGAIN, What::Again);
        }
    }

    fn later(&self, wait: Duration, what: What) {
        self.hear_of(async move {
            sleep(wait).await;
            what
        });
    }

    /// Hears what comes of this, unless it runs anew by then.
    fn hear_of(&self, work: impl Future<Output = What> + Send + 'static) {
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: work.await }).await;
        });
    }

    pub fn console(&self) -> &Console {
        &self.console
    }
}

/// Why something went wrong, for a person who reads this language.
pub fn explain(error: &Error, lang: &str) -> String {
    match (error.downcast_ref::<fetch::Trouble>(), error.downcast_ref::<paper::problem::Problem>()) {
        (Some(trouble), _) => trouble.say(lang),
        (_, Some(problem)) => problem.say(lang),
        _ => format!("{error:#}"),
    }
}

/// How it was, which its keeper held.
fn noted(note: &str) -> Live {
    // One that this panel couldn't say anything about yet had just been started
    serde_json::from_str(note).unwrap_or(Live { status: Status::Starting, ..Default::default() })
}

/// Where a server's files are.
fn folder(directory: &str) -> PathBuf {
    let data = Panel::data();
    if directory.is_empty() { data } else { data.join(directory) }
}

/// Whether nothing listens on it. Something else can take it until the server does.
fn tcp(at: SocketAddr) -> io::Result<()> {
    TcpListener::bind(at).map(drop)
}

fn udp(at: SocketAddr) -> io::Result<()> {
    UdpSocket::bind(at).map(drop)
}

fn is_free(port: u16, open: impl Fn(SocketAddr) -> io::Result<()>) -> bool {
    // A computer may have no IPv6 at all
    open((Ipv4Addr::UNSPECIFIED, port).into()).is_ok()
        && !open((Ipv6Addr::UNSPECIFIED, port).into()).is_err_and(|error| error.kind() == io::ErrorKind::AddrInUse)
}
