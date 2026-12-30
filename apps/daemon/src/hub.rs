//! Connections, panels, and the views that join an app to a panel. One task owns all of it, so
//! nothing here is shared or locked.
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    env,
    path::{Path, PathBuf},
    rc::Rc,
    time::Duration,
};

use anyhow::{Context, Result};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::{
    BackupPlace, Control, Frame, FrameKind, HOME, Installed, Loss, Opening, PAPERBOARD_ITSELF, PROTOCOL, PackageState, PanelInfo, Preferences, Refusal, Report,
    SETTINGS, Trouble, Words, as_is,
    blocks::{PAPERBOARD, Reply, Said},
    cloud::{CloudHere, CloudNews},
    is_own,
    link::{self, Reader, Sender},
    local::Listener,
    place,
    problem::{self, Problem},
    store,
};
use serde::{Deserialize, Serialize};
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::{JoinSet, spawn_local},
    time::{interval, sleep, timeout},
};

use crate::{
    backups::{Asker, Service},
    cloud::{self, Cloud},
    endpoints,
    group::{Answer, Chosen, Peers, look_at, random, same, trouble},
    keep,
    library::{self, Here},
    moving,
    own_blocks::{OwnBlocks, Wish},
    packages,
    panels::{self, Panel},
    ports, preferences, web,
};

/// How long the one that had everything end may take to hear that it has.
const HEARS: Duration = Duration::from_secs(2);
/// How long a panel has to connect after it's started.
const START: Duration = Duration::from_secs(20);
/// How long a daemon that an app started waits for the next app: enough for the app to restart itself.
const ALONE: Duration = Duration::from_secs(5);
/// Each app numbers its own views, this far apart from the next app's.
const VIEWS_PER_APP: u64 = 1 << 32;
const OTHER_VERSION: &str = "The two have different versions of Paperboard.";

/// How long a panel that also runs without a window stays stopped when it ended by itself.
const AGAIN: Duration = Duration::from_secs(10);
/// Which ones do, in Paperboard's folder.
const STAY: &str = "local/running.json";
/// Which ones don't run on this computer at all. The same as v0.5's.
const DISABLED: &str = "local/disabled-panels.json";
/// How long the views of an app are kept for it after its connection broke.
const AWAY: Duration = Duration::from_secs(60);
/// How long anyone elsewhere may say nothing, and how often who called says something.
const SILENCE: Duration = Duration::from_secs(45);
const PING: Duration = Duration::from_secs(15);
/// The longest between two tries to bring back a line to another computer.
const LINE: Duration = Duration::from_secs(30);

/// What went wrong with having a panel here is one problem of it.
const LIBRARY: &str = "library";

type ConnId = u64;
type AppId = u64;
type FarId = u64;

pub enum Event {
    Connected(Sender, Reader, Place),
    Frame(ConnId, Frame),
    Closed(ConnId),
    /// A panel's program ended. The number says which start of it.
    Ended(usize, u64),
    TooSlow(usize, u64),
    Alone(u64),
    /// Someone asked for that.
    End,
    EndAll(ConnId),
    /// A newer version of this program is in its place.
    Renewed,
    /// Whether Paperboard's folder can be another one, which is what's to be done then: a `Control::MoveHome`.
    HomeChecked(ConnId, Control, Option<Words>),
    /// An app that was away for the nth time didn't come back.
    Forgotten(AppId, u64),
    /// Something about the group of computers changed.
    Computers,
    /// Which computers are nearby changed.
    Nearby,
    /// Whether ports that are taken are refused changed.
    Ports,
    /// What this panel shares changed on another computer.
    Shared(String),
    /// A disk may have been plugged in or pulled out.
    Disks,
    /// Where backups can be kept, as the nth look found.
    Places(u64, Vec<BackupPlace>),
    /// How getting a package goes.
    Package(String, PackageState),
    /// Another computer called and signed in, with this print. `None` when its token isn't good.
    Caller {
        print: Option<String>,
        protocol: u32,
        sender: Sender,
        reader: Reader,
    },
    /// How calling another computer went.
    Reached(String, Result<(Sender, Reader)>),
    /// It's time to call it again.
    CallAgain(String),
    /// It's time to open this line again.
    OpenAgain(u64),
    /// A panel is about to change on the disk: it ends, and doesn't start again before `Put` or `Back`. False when a
    /// window shows it, unless that's to count for nothing.
    Hold(String, bool, oneshot::Sender<bool>),
    /// It's there, in this version, and starts. Whether it does is told, or why not.
    Put(Box<Panel>, oneshot::Sender<Result<(), Loss>>),
    /// It's as it was.
    Back(String),
    /// It isn't there anymore. With `true` neither is what it kept.
    Gone(String, bool, oneshot::Sender<problem::Result<()>>),
    /// What's wrong with having it here, or nothing anymore.
    PanelTrouble(String, Option<Report>),
    /// Something that Settings shows of Paperboard Cloud.
    CloudChanged,
    /// It's time to start this panel, unless it runs or has nothing to do anymore.
    Start(usize),
}

#[derive(Clone, Copy, PartialEq)]
pub enum Place {
    /// The daemon's own socket, which only this person's programs can open.
    Here,
    /// Anywhere else: it needs a pass.
    Afar,
    /// Anywhere too, but whoever it is touched a passkey that this computer trusts.
    Cloud,
}

#[derive(Clone, Copy, PartialEq)]
enum Who {
    /// Hasn't said yet.
    Unknown,
    App(AppId),
    /// By its place in `Hub::panels`.
    Panel(usize),
    /// Another computer that this one called.
    Far(FarId),
}

struct Conn {
    who: Who,
    from: Place,
    sender: Sender,
}

enum State {
    Stopped,
    Starting { token: String },
    Running { conn: ConnId },
}

struct Running {
    panel: Panel,
    state: State,
    /// Counts its starts, so news of an earlier one is told apart.
    start: u64,
    /// Numbers the views it opens, as an app's.
    opener: AppId,
    /// What was said to it while it started.
    waiting: Vec<Frame>,
    /// Dropped to stop the program.
    stop: Option<oneshot::Sender<()>>,
    /// Who wants it to start again as soon as its program has ended.
    restart: Vec<Reply>,
    /// How many of its programs haven't ended.
    programs: u32,
    held: Held,
    /// Who waits for whether it starts.
    trial: Option<oneshot::Sender<Result<(), Loss>>>,
    /// It was removed. Its place stays, since others are told by theirs.
    gone: bool,
}

#[derive(Serialize, Deserialize)]
struct Disabled {
    panels: BTreeSet<String>,
}

/// Whether its files are being changed.
enum Held {
    No,
    /// Once its programs have ended. Whoever does it is told.
    Ending(oneshot::Sender<bool>),
    Yes,
}

impl Running {
    fn new(panel: Panel) -> Self {
        Self {
            panel,
            state: State::Stopped,
            start: 0,
            opener: 0,
            waiting: Vec::new(),
            stop: None,
            restart: Vec::new(),
            programs: 0,
            held: Held::No,
            trial: None,
            gone: false,
        }
    }
}

struct App {
    /// The other computer it is, or none for a window.
    from: Option<String>,
    /// None while it's away.
    conn: Option<ConnId>,
    /// Lets it go on after its connection broke.
    key: String,
    /// Counts the times it went away.
    away: u64,
    /// The views it lost while it was away, and why.
    lost: Vec<(u64, Loss)>,
}

#[derive(Clone, Copy, PartialEq)]
enum Opener {
    App(AppId),
    Panel(usize),
}

/// What a view shows, or talks with.
#[derive(Clone, Copy, PartialEq)]
enum At {
    Panel(usize),
    /// Paperboard's own blocks, which are here.
    Own,
    /// A panel on another computer, and the view's number there once it's opened.
    Far(FarId, Option<u64>),
}

/// One window on one panel, a panel's line to itself on another computer, or a line to a panel's blocks.
struct View {
    opener: Opener,
    at: At,
    /// What was asked for.
    ask: Opening,
    /// What the opener was told of why its line isn't there.
    lost: Option<Loss>,
}

/// Another computer that a panel here talks with. It's called when the first view needs it, and
/// let go of after the last.
struct Far {
    print: String,
    conn: Option<ConnId>,
    calling: bool,
    /// The next view's number there.
    next: u64,
    /// How often it was called since it last answered.
    tries: u32,
}

/// A package on its way here.
struct Getting {
    state: PackageState,
    /// The panels that need it.
    by: HashSet<usize>,
}

pub struct Hub {
    home: PathBuf,
    /// This program, which also keeps what panels run. An update puts another one in its place.
    own: PathBuf,
    panels: Vec<Running>,
    conns: HashMap<ConnId, Conn>,
    apps: HashMap<AppId, App>,
    views: HashMap<u64, View>,
    fars: HashMap<FarId, Far>,
    next_far: FarId,
    peers: Peers,
    backups: Service,
    getting: HashMap<String, Getting>,
    own_blocks: OwnBlocks,
    /// Or why it stays off.
    cloud: std::result::Result<Rc<Cloud>, Words>,
    library: mpsc::UnboundedSender<library::Ask>,
    /// The IDs of the panels that run without a window too.
    stay: BTreeSet<String>,
    /// The IDs of those that someone has not run here.
    disabled: BTreeSet<String>,
    /// The panels that were told of last.
    told: Vec<PanelInfo>,
    /// Who wants to know which computers are nearby.
    lookers: HashSet<ConnId>,
    next_conn: ConnId,
    next_app: AppId,
    /// Lets a browser in, for as long as this daemon runs.
    pass: String,
    /// And why they can't be read.
    preferences: (Preferences, Option<String>),
    /// Where a browser finds this computer, once someone asked.
    page: Option<String>,
    /// The window that's in front of this, and how many panels it was told run.
    window: Option<(ConnId, usize)>,
    /// Ends once the last app has gone, because an app started it.
    with_app: bool,
    /// It's an app's own, in a folder that no `PAPERBOARD_DIR` says.
    is_movable: bool,
    /// Counts apps coming and going, so a wait that an app interrupted is told apart.
    app_changes: u64,
    events: mpsc::UnboundedSender<Event>,
    /// Every panel's program that hasn't ended.
    programs: JoinSet<()>,
    /// Who waits to hear that all that's kept has ended too.
    ends_all: Option<(ConnId, link::Sender)>,
}

/// Runs until `stop` resolves, or the last app is gone when `with_app`. True when a newer one is to go on in its place.
pub async fn serve(
    home: PathBuf,
    here: Here,
    with_app: bool,
    is_usual: bool,
    network: Chosen,
    listener: &mut Listener,
    stop: impl Future<Output = ()>,
) -> Result<bool> {
    let (events, mut happened) = mpsc::unbounded_channel();
    let peers = Peers::start(&home, network, events.clone())?;
    let backups = Service::start(&home, peers.clone(), events.clone()).context("can't make backups")?;
    let stay: Option<BTreeSet<String>> = store::load(&home.join(STAY)).unwrap_or_else(|error| {
        eprintln!("papercrane: which panels run without a window can't be read: {error}");
        None
    });
    let disabled = store::load(&home.join(DISABLED)).with_context(|| format!("{DISABLED} is damaged"))?.map(|Disabled { panels }| panels).unwrap_or_default();
    let preferences = preferences_in(&home);
    let cloud = Cloud::start(&home, peers.clone(), events.clone()).map_err(|error| {
        eprintln!("papercrane: Paperboard Cloud stays off: {error:#}");
        cloud::why_off(&error)
    });
    let library = library::keep(&home, &here, peers.clone(), events.clone());
    let mut hub = Hub {
        home,
        own: env::current_exe()?,
        panels: here.panels.into_iter().map(Running::new).collect(),
        conns: HashMap::new(),
        apps: HashMap::new(),
        views: HashMap::new(),
        fars: HashMap::new(),
        next_far: 1,
        peers,
        backups,
        getting: HashMap::new(),
        own_blocks: OwnBlocks::default(),
        cloud,
        library,
        stay: stay.clone().unwrap_or_default(),
        disabled,
        told: Vec::new(),
        lookers: HashSet::new(),
        next_conn: 1,
        next_app: 1,
        pass: random()?,
        preferences,
        page: None,
        window: None,
        with_app,
        is_movable: with_app && is_usual,
        app_changes: 0,
        events,
        programs: JoinSet::new(),
        ends_all: None,
    };
    hub.told = hub.infos();
    hub.apps_changed();
    for panel in 0..hub.panels.len() {
        // While that isn't known, any that was used may have to. They say so once they run
        let is_disabled = hub.disabled.contains(&hub.panels[panel].panel.info.id);
        if stay.is_none() && !is_disabled && hub.home.join("files").join(&hub.panels[panel].panel.info.id).is_dir() {
            hub.start(panel).unwrap_or_else(|error| eprintln!("papercrane: a panel can't start: {error:#}"));
        }
        hub.keep_up(panel);
    }
    if stay.is_none() {
        store::save(&hub.home.join(STAY), &hub.stay)?;
    }
    tokio::pin!(stop);
    let mut ping = interval(PING);
    let mut is_renewed = false;
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (read, write) = accepted?;
                let (sender, reader) = link::open(read, write);
                hub.on_event(Event::Connected(sender, reader, Place::Here));
            }
            Some(event) = happened.recv() => {
                is_renewed = matches!(event, Event::Renewed);
                if hub.on_event(event) {
                    break;
                }
                hub.tell_running();
            }
            _ = ping.tick() => hub.fars.values().filter_map(|far| far.conn).for_each(|conn| hub.say(conn, &Control::Ping)),
            () = &mut stop => break,
        }
    }
    // Panels save what they hold when their connection closes, so they get to finish
    hub.backups.end();
    hub.conns.clear();
    // It has some of whoever follows them
    hub.own_blocks = OwnBlocks::default();
    hub.panels.clear();
    while hub.programs.join_next().await.is_some() {}
    // Before anything can start this again, and with it what's ending
    if let Some((id, asker)) = hub.ends_all.take() {
        let ended = keep::end_all(&hub.home.join("keep")).await.map_err(|error| format!("{error:#}"));
        asker.send(control(&Control::EndedAll { ended }));
        drop(asker);
        let heard = async { while happened.recv().await.is_some_and(|event| !matches!(event, Event::Closed(own) if own == id)) {} };
        // quiet: whoever asked doesn't listen anymore, and all has ended
        let _ = timeout(HEARS, heard).await;
    }
    Ok(is_renewed)
}

fn control(message: &Control) -> Frame {
    Frame::json(FrameKind::Control, 0, message)
}

fn preferences_in(home: &Path) -> (Preferences, Option<String>) {
    preferences::load(home).map_or_else(|error| (Preferences::default(), Some(error.to_string())), |own| (own, None))
}

impl Hub {
    /// True when it's time to end.
    fn on_event(&mut self, event: Event) -> bool {
        match event {
            Event::Connected(sender, reader, from) => {
                self.on_connected(sender, reader, from);
            }
            Event::Frame(id, frame) => match frame.kind {
                FrameKind::Control => self.on_control(id, &frame),
                FrameKind::View | FrameKind::Stream => self.pass_on(id, frame),
            },
            Event::Closed(id) => self.on_closed(id),
            Event::Ended(panel, start) => {
                self.panels[panel].programs -= 1;
                if self.panels[panel].start == start && !matches!(self.panels[panel].state, State::Stopped) {
                    self.lose_panel(panel, &Loss::Stopped);
                }
                for reply in std::mem::take(&mut self.panels[panel].restart) {
                    self.restart(panel, reply);
                }
                self.let_change(panel);
            }
            Event::TooSlow(panel, start) => {
                if self.panels[panel].start == start && matches!(self.panels[panel].state, State::Starting { .. }) {
                    self.lose_panel(panel, &Loss::Slow);
                }
            }
            Event::Start(panel) => self.keep_up(panel),
            Event::Hold(id, in_any_case, told) => self.hold(&id, in_any_case, told),
            Event::Put(panel, told) => self.put(*panel, told),
            Event::Back(id) => {
                if let Some(panel) = self.place_of(&id) {
                    self.go_on(panel);
                }
            }
            Event::Gone(id, data, told) => {
                // quiet: whoever asked may have gone
                let _ = told.send(self.take_out(&id, data).map_err(|error| packages::problem(&error)));
            }
            Event::PanelTrouble(id, report) => self.own_blocks.report(&id, LIBRARY, report),
            Event::Alone(changes) => return changes == self.app_changes,
            Event::Forgotten(app, away) => {
                if self.apps.get(&app).is_some_and(|app| app.conn.is_none() && app.away == away) {
                    self.forget(app);
                }
            }
            Event::Computers => self.computers_changed(),
            Event::Nearby => self.tell_nearby(),
            Event::Ports => (0..self.panels.len()).for_each(|panel| self.tell_ports(panel)),
            Event::Shared(id) => {
                if let Some(panel) = self.place_of(&id) {
                    self.tell_shared(panel, None);
                }
            }
            Event::EndAll(id) => {
                self.ends_all = self.conns.get(&id).map(|conn| (id, conn.sender.clone()));
                return true;
            }
            Event::End | Event::Renewed => return true,
            Event::HomeChecked(id, ask, why) => return self.move_home(id, ask, why),
            Event::Disks => self.backups.look(),
            Event::CloudChanged => {
                let told = self.cloud_here();
                self.settings().into_iter().for_each(|conn| self.say(conn, &told));
            }
            Event::Places(look, places) => {
                if self.backups.found(look, places) {
                    (0..self.panels.len()).for_each(|panel| self.tell_places(panel));
                }
            }
            Event::Package(name, state) => self.on_package(&name, state),
            Event::Caller { print, protocol, sender, reader } => {
                let id = self.on_connected(sender, reader, Place::Afar);
                match print {
                    None => self.refuse(id, Refusal::Pass, "That computer isn't paired with this one."),
                    Some(_) if protocol != PROTOCOL => self.refuse(id, Refusal::Version, OTHER_VERSION),
                    Some(print) => {
                        // One that calls again hasn't got its last connection anymore
                        self.forget_computer(|from| from == print);
                        if let Err(error) = self.welcome(id, "", Some(print)) {
                            self.refuse(id, Refusal::Mistake, &format!("{error:#}"));
                        }
                    }
                }
            }
            Event::Reached(print, reached) => self.on_reached(&print, reached),
            Event::CallAgain(print) => self.call_far(&print),
            Event::OpenAgain(view) => match self.views.get(&view).map(|view| (view.at, view.opener, view.lost.is_some())) {
                Some((At::Far(far, None), ..)) => self.open_there(far),
                Some((At::Panel(panel), opener, true)) => self.begin_here(view, panel, opener),
                _ => {}
            },
        }
        false
    }

    fn on_connected(&mut self, sender: Sender, mut reader: Reader, from: Place) -> ConnId {
        let id = self.next_conn;
        self.next_conn += 1;
        self.conns.insert(id, Conn { who: Who::Unknown, from, sender });
        let events = self.events.clone();
        spawn_local(async move {
            loop {
                let next = match from {
                    Place::Here => reader.next().await,
                    Place::Afar | Place::Cloud => timeout(SILENCE, reader.next()).await.unwrap_or(Ok(None)),
                };
                let event = match next {
                    Ok(Some(frame)) => Event::Frame(id, frame),
                    Ok(None) => break,
                    Err(error) => {
                        eprintln!("papercrane: a connection broke: {error}");
                        break;
                    }
                };
                if events.send(event).is_err() {
                    return;
                }
            }
            // quiet: fails only when the daemon itself is ending
            let _ = events.send(Event::Closed(id));
        });
        id
    }

    fn on_control(&mut self, id: ConnId, frame: &Frame) {
        let Some(&Conn { who, from, .. }) = self.conns.get(&id) else { return };
        let message = match frame.read_json::<Control>() {
            Ok(message) => message,
            Err(error) => return self.refuse(id, Refusal::Mistake, &format!("That isn't a message: {error}")),
        };
        match (who, message) {
            (Who::Unknown, Control::HelloApp { protocol: PROTOCOL, pass, again }) => {
                if from == Place::Afar && !same(&pass, &self.pass) {
                    return self.refuse(id, Refusal::Pass, "That pass isn't good, or not anymore.");
                }
                if let Err(error) = self.welcome(id, &again, None) {
                    self.refuse(id, Refusal::Mistake, &format!("{error:#}"));
                }
            }
            (Who::Unknown, Control::HelloPanel { protocol: PROTOCOL, token }) if from == Place::Here => {
                let starting = self.panels.iter().position(|p| matches!(&p.state, State::Starting { token: own } if *own == token && !token.is_empty()));
                let Some(panel) = starting else { return self.refuse(id, Refusal::Mistake, "That panel isn't being started.") };
                self.know(id, Who::Panel(panel));
                self.panels[panel].state = State::Running { conn: id };
                if let Some(told) = self.panels[panel].trial.take() {
                    // quiet: the daemon is ending
                    let _ = told.send(Ok(()));
                }
                self.greet(id, self.panels[panel].opener, String::new());
                self.say(id, &self.computers());
                if let Err(error) = self.tell_endpoints(id, panel) {
                    return self.refuse(id, Refusal::Mistake, &format!("{error:#}"));
                }
                self.tell_secrets(id, panel);
                self.tell_ports(panel);
                self.tell_shared(panel, None);
                self.tell_places(panel);
                if self.panels[panel].panel.info.id == SETTINGS {
                    self.say(id, &self.peers.pairing());
                    self.say(id, &self.liked());
                    self.say(id, &self.installed());
                    self.say(id, &self.cloud_here());
                }
                for (view, waiting) in self.views.iter().filter(|(_, view)| view.at == At::Panel(panel)) {
                    self.say(id, &self.opening(*view, waiting));
                }
                for frame in std::mem::take(&mut self.panels[panel].waiting) {
                    self.conns[&id].sender.send(frame);
                }
            }
            (Who::Unknown, Control::HelloApp { .. } | Control::HelloPanel { .. }) => self.refuse(id, Refusal::Version, OTHER_VERSION),
            (Who::App(app), Control::OpenView(ask)) if ask.by.is_empty() => self.open_view(id, app, ask),
            (Who::App(app), Control::OpenView(ask)) => self.open_line(id, Opener::App(app), ask),
            (Who::Panel(own), Control::OpenView(ask)) => {
                let id_of_own = self.panels[own].panel.info.id.clone();
                let (panel, by) = if ask.panel.is_empty() { (id_of_own, String::new()) } else { (ask.panel, id_of_own) };
                self.open_line(id, Opener::Panel(own), Opening { panel, by, ..ask });
            }
            (Who::App(app), Control::CloseView { view }) if self.opened_by(view, Opener::App(app)) => self.close_view(view),
            (Who::Panel(panel), Control::CloseView { view }) if self.opened_by(view, Opener::Panel(panel)) => self.close_view(view),
            (Who::Panel(panel), Control::Share { key, value }) => {
                let id = &self.panels[panel].panel.info.id;
                let shared = if id == HOME { self.peers.put_home(&key, value) } else { self.peers.share(id, &key, value) };
                if let Err(error) = shared {
                    self.tell_shared(panel, Some(&Control::NotShared { key, why: format!("{error:#}") }));
                }
            }
            (Who::Panel(panel), Control::KeepSecret { name, value }) => {
                let kept = self.backups.vault().set(&self.panels[panel].panel.info.id, [(name.clone(), value.as_deref())]);
                if let Err(error) = kept {
                    eprintln!("papercrane: a secret isn't kept: {error}");
                    self.say(id, &Control::SecretNotKept { name, why: error.to_string() });
                }
            }
            (Who::Panel(panel), Control::NeedPackage { name, lang }) => self.need_package(id, panel, name, lang),
            (Who::Panel(panel), Control::DropPackage { name }) => self.drop_package(id, panel, name),
            (Who::Panel(panel), Control::AskBackup { ask, want, lang }) => {
                let (sender, info) = (self.conns[&id].sender.clone(), &self.panels[panel].panel.info);
                self.backups.ask(Asker { conn: id, sender, panel: info.id.clone(), version: info.version.clone() }, ask, *want, lang);
            }
            (Who::Panel(panel), Control::Report { key, problem }) => {
                self.own_blocks.report(&self.panels[panel].panel.info.id, &key, problem);
            }
            (Who::Panel(panel), Control::KeepRunning { on }) => {
                let id = &self.panels[panel].panel.info.id;
                let changed = if on { self.stay.insert(id.clone()) } else { self.stay.remove(id) };
                if changed && let Err(error) = store::save(&self.home.join(STAY), &self.stay) {
                    eprintln!("papercrane: which panels run without a window isn't remembered: {error}");
                }
            }
            (Who::Panel(panel), Control::HoldPorts { ports }) => match ports::hold(&self.home, &self.panels[panel].panel.info.id, ports) {
                Ok(true) => (0..self.panels.len()).filter(|other| *other != panel).for_each(|other| self.tell_ports(other)),
                Ok(false) => {}
                Err(error) => eprintln!("papercrane: the ports of {} aren't kept: {error:#}", self.panels[panel].panel.info.id),
            },
            (Who::Panel(_), Control::StopBackup { ask }) => self.backups.stop(id, ask),
            (Who::Far(far), message) => self.on_far(id, far, message),
            (Who::App(_), Control::Ping) => self.say(id, &Control::Pong),
            // quiet, both: fails only when it's ending already
            (Who::App(_), Control::End) if from == Place::Here => drop(self.events.send(Event::End)),
            (Who::App(_), Control::EndAll) if from == Place::Here => drop(self.events.send(Event::EndAll(id))),
            (Who::App(_), Control::ShowWindow) if from == Place::Here => {
                let other = self.window.filter(|(other, _)| *other != id);
                match other {
                    Some((other, _)) => self.say(other, &Control::ShowWindow),
                    None => self.window = Some((id, usize::MAX)),
                }
                self.say(id, &Control::WindowShown { already: other.is_some() });
            }
            (Who::App(_), Control::AskPage) if from == Place::Here => match self.page() {
                Ok(address) => self.say(id, &Control::Page { address }),
                Err(error) => self.refuse(id, Refusal::Mistake, &format!("{error:#}")),
            },
            (Who::App(_) | Who::Panel(_), Control::AskIcon { panel }) => {
                if let Some(found) = self.here().find(|p| p.panel.info.id == panel) {
                    self.say(id, &Control::Icon { panel, data: BASE64.encode(&found.panel.icon) });
                }
            }
            // Its panel stopped at the same moment
            (Who::App(_) | Who::Panel(_), Control::CloseView { .. }) => {}
            (Who::Panel(own), change) if self.panels[own].panel.info.id == SETTINGS && self.is_set(id, &change) => {}
            (_, change) if self.may_change_group(id) => self.change_group(id, change),
            _ => self.refuse(id, Refusal::Mistake, "That message doesn't belong here."),
        }
    }

    fn tell_running(&mut self) {
        let now = self.panels.iter().filter(|own| !is_own(&own.panel.info.id) && !matches!(own.state, State::Stopped)).count();
        if let Some((id, told)) = self.window
            && told != now
        {
            self.window = Some((id, now));
            self.say(id, &Control::Running { panels: now });
        }
    }

    /// Lets an app in: a new one, or the one with the key `again`, back with the views it had.
    fn welcome(&mut self, id: ConnId, again: &str, from: Option<String>) -> Result<()> {
        let back = self.apps.iter().find(|(_, app)| from.is_none() && app.from.is_none() && same(&app.key, again)).map(|(id, _)| *id);
        // Its broken connection may not have been noticed here yet
        if let Some(old) = back.and_then(|app| self.apps[&app].conn) {
            self.conns.remove(&old);
        }
        let app = back.unwrap_or(self.next_app);
        if back.is_none() {
            self.next_app += 1;
            self.apps.insert(app, App { from: from.clone(), conn: None, key: random()?, away: 0, lost: Vec::new() });
        }
        let known = self.apps.get_mut(&app).context("it was just here")?;
        known.conn = Some(id);
        let (key, lost) = (known.key.clone(), std::mem::take(&mut known.lost));
        self.know(id, Who::App(app));
        self.greet(id, app, key);
        if from.is_none() {
            self.say(id, &self.liked());
            self.say(id, &self.all_panels());
            self.say(id, &self.computers());
            if self.may_change_group(id) {
                self.say(id, &self.peers.pairing());
            }
        }
        for (view, why) in lost {
            self.say(id, &Control::ViewLost { view, why });
        }
        for (view, open) in self.views.iter().filter(|(_, view)| view.opener == Opener::App(app)) {
            if let At::Panel(panel) = open.at
                && let Some(panel) = self.conn_of(panel)
            {
                self.say(panel, &self.opening(*view, open));
            }
        }
        self.apps_changed();
        Ok(())
    }

    /// Where a browser on this computer opens it. Nothing listens until someone asks.
    fn page(&mut self) -> Result<String> {
        let address = match &self.page {
            Some(address) => address,
            None => self.page.insert(web::listen(self.events.clone(), self.home.clone())?),
        };
        Ok(format!("{address}/#{}", self.pass))
    }

    fn know(&mut self, id: ConnId, who: Who) {
        if let Some(conn) = self.conns.get_mut(&id) {
            conn.who = who;
        }
    }

    fn greet(&self, id: ConnId, opener: AppId, key: String) {
        self.say(
            id,
            &Control::Welcome {
                computer: self.peers.own().name,
                version: env!("CARGO_PKG_VERSION").into(),
                views: opener * VIEWS_PER_APP,
                key,
                cloud: cloud::is_there(),
                with_app: self.with_app,
            },
        );
    }

    /// Hands a view's frame to its other side, without looking inside.
    fn pass_on(&mut self, from: ConnId, mut frame: Frame) {
        // One for a view that has just closed has nowhere to go
        let Some(conn) = self.conns.get(&from) else { return };
        if let Who::Far(far) = conn.who {
            let near = self.views.iter().find(|(_, view)| view.at == At::Far(far, Some(frame.view)));
            let Some((near, _)) = near else { return };
            frame.view = *near;
        }
        let Some(view) = self.views.get(&frame.view) else { return };
        if view.at == At::Own {
            return self.use_own(from, &frame);
        }
        let to_opener = match (conn.who, view.at) {
            (Who::App(app), _) if view.opener == Opener::App(app) => false,
            (Who::Panel(panel), _) if view.opener == Opener::Panel(panel) => false,
            (Who::Panel(panel), At::Panel(at)) if panel == at => true,
            (Who::Far(far), At::Far(at, _)) if far == at => true,
            _ => return,
        };
        let to = match (to_opener, view.at) {
            (true, _) => self.opener_conn(view.opener),
            (false, At::Panel(panel)) => {
                if matches!(self.panels[panel].state, State::Starting { .. }) {
                    self.panels[panel].waiting.push(frame);
                    return;
                }
                self.conn_of(panel)
            }
            (false, At::Far(far, Some(there))) => {
                frame.view = there;
                self.fars.get(&far).and_then(|far| far.conn)
            }
            (false, At::Far(_, None) | At::Own) => None,
        };
        if let Some(to) = to.and_then(|id| self.conns.get(&id)) {
            to.sender.send(frame);
        }
    }

    fn opened_by(&self, view: u64, opener: Opener) -> bool {
        self.views.get(&view).is_some_and(|view| view.opener == opener)
    }

    fn opener_conn(&self, opener: Opener) -> Option<ConnId> {
        match opener {
            Opener::App(app) => self.apps.get(&app).and_then(|app| app.conn),
            Opener::Panel(panel) => self.conn_of(panel),
        }
    }

    /// What a view's panel here is told of it.
    fn opening(&self, id: u64, view: &View) -> Control {
        let from = match view.opener {
            Opener::App(app) => self.apps.get(&app).and_then(|app| app.from.clone()),
            Opener::Panel(_) => None,
        };
        let computer = from.map(|print| self.peers.id_of(&print)).unwrap_or_default();
        // Whoever asks for a widget has seen to that
        let chosen = self.preferences.0.language.as_ref().filter(|_| view.ask.widget.is_none());
        let lang = chosen.unwrap_or(&view.ask.lang).clone();
        Control::OpenView(Opening { view: id, computer, panel: String::new(), lang, ..view.ask.clone() })
    }

    fn open_view(&mut self, conn: ConnId, app: AppId, mut ask: Opening) {
        let view = ask.view;
        if view / VIEWS_PER_APP != app || self.views.contains_key(&view) {
            return self.refuse(conn, Refusal::Mistake, "That view isn't this app's to open.");
        }
        ask.here = self.conns[&conn].from == Place::Here;
        // Which Cloud account a computer goes with is only for whoever is at it
        let is_account = ask.panel == SETTINGS && ask.at.split('/').next() == Some("account");
        let panel = match self.started(&ask.panel) {
            _ if is_account && !ask.here => return self.say(conn, &Control::ViewLost { view, why: Loss::NoPanel }),
            Ok(panel) => panel,
            Err(why) => return self.say(conn, &Control::ViewLost { view, why }),
        };
        let opened = View { opener: Opener::App(app), at: At::Panel(panel), ask, lost: None };
        if let Some(conn) = self.conn_of(panel) {
            self.say(conn, &self.opening(view, &opened));
        }
        self.views.insert(view, opened);
    }

    /// The panel with this ID, which runs or is being started.
    fn started(&mut self, id: &str) -> Result<usize, Loss> {
        let panel = self.place_of(id).ok_or(Loss::NoPanel)?;
        if self.disabled.contains(id) {
            return Err(Loss::Disabled);
        }
        if !matches!(self.panels[panel].held, Held::No) {
            // It starts once it's in place, and hears then what was said
            self.panels[panel].state = State::Starting { token: String::new() };
        } else if matches!(self.panels[panel].state, State::Stopped) {
            self.start(panel).map_err(|error| {
                eprintln!("papercrane: {id} can't start: {error:#}");
                Loss::Failed { detail: format!("{error:#}") }
            })?;
        }
        Ok(panel)
    }

    fn close_view(&mut self, id: u64) {
        let Some(view) = self.views.remove(&id) else { return };
        self.look_again();
        match view.at {
            At::Panel(panel) => {
                if let Some(conn) = self.conn_of(panel) {
                    self.say(conn, &Control::CloseView { view: id });
                }
            }
            At::Own => self.own_blocks.ended(Said::Ended(id)),
            At::Far(far, there) => {
                if let Some(there) = there
                    && let Some(conn) = self.fars.get(&far).and_then(|far| far.conn)
                {
                    self.say(conn, &Control::CloseView { view: there });
                }
                self.drop_unused(far);
            }
        }
    }

    /// Tells who opened a view that there's nothing behind it anymore. An app that's away hears it
    /// once it's back.
    fn lose_view(&mut self, view: u64, opener: Opener, why: &Loss) {
        if let Some(conn) = self.opener_conn(opener) {
            self.say(conn, &Control::ViewLost { view, why: why.clone() });
        } else if let Opener::App(app) = opener
            && let Some(app) = self.apps.get_mut(&app)
        {
            app.lost.push((view, why.clone()));
        }
    }

    // What panels use

    fn tell_endpoints(&self, id: ConnId, panel: usize) -> Result<()> {
        let panel = &self.panels[panel].panel;
        if !panel.endpoints.is_empty() {
            let all = endpoints::of(&self.home, &panel.info.id, &panel.endpoints)?;
            self.say(id, &Control::Endpoints { urls: all.into_iter().map(|own| (own.id, own.url)).collect() });
        }
        Ok(())
    }

    fn tell_secrets(&self, id: ConnId, panel: usize) {
        match self.backups.vault().all(&self.panels[panel].panel.info.id) {
            Ok(values) if values.is_empty() => {}
            Ok(values) => self.say(id, &Control::Secrets { values, why: None }),
            Err(error) => self.say(id, &Control::Secrets { values: BTreeMap::new(), why: Some(error.to_string()) }),
        }
    }

    fn tell_ports(&self, panel: usize) {
        let Some(conn) = self.conn_of(panel) else { return };
        match ports::load(&self.home) {
            Ok(mut ports) => {
                ports.held.retain(|own| own.panel_id != self.panels[panel].panel.info.id);
                self.say(conn, &Control::PortsTaken(ports));
            }
            // Settings shows it
            Err(error) => eprintln!("papercrane: {error:#}"),
        }
    }

    fn tell_places(&self, panel: usize) {
        if let (Some(conn), Some(places)) = (self.conn_of(panel), self.backups.places_for(&self.panels[panel].panel.info.id)) {
            self.say(conn, &places);
        }
    }

    fn need_package(&mut self, id: ConnId, panel: usize, name: String, lang: String) {
        let folder = self.home.join("packages");
        let noted = packages::note_user(&folder, &name, &self.panels[panel].panel.info.id);
        let state = match (noted, self.getting.get_mut(&name)) {
            (Err(error), _) => PackageState::Failed { why: format!("{error:#}") },
            (Ok(()), Some(getting)) => {
                getting.by.insert(panel);
                getting.state.clone()
            }
            (Ok(()), None) => match place::package(&folder, &name) {
                Some(folder) => PackageState::Here { folder: folder.display().to_string() },
                None => {
                    let state = PackageState::Getting { bytes: 0, of: None };
                    self.getting.insert(name.clone(), Getting { state: state.clone(), by: HashSet::from([panel]) });
                    self.get_package(folder, name.clone(), lang);
                    state
                }
            },
        };
        self.say(id, &Control::Package { name, state });
    }

    fn drop_package(&mut self, id: ConnId, panel: usize, name: String) {
        if let Some(getting) = self.getting.get_mut(&name) {
            getting.by.remove(&panel);
        }
        let state = match packages::let_go(&self.home.join("packages"), &self.panels[panel].panel.info.id, Some(&name)) {
            Ok(()) => PackageState::Gone,
            Err(error) => PackageState::Failed { why: format!("{error:#}") },
        };
        self.say(id, &Control::Package { name, state });
    }

    fn get_package(&self, folder: PathBuf, name: String, lang: String) {
        let (events, registry) = (self.events.clone(), endpoints::registry(&self.home));
        spawn_local(async move {
            // quiet: fails only when the daemon itself is ending
            let news = |state| drop(events.send(Event::Package(name.clone(), state)));
            let got = async { packages::get(&folder, &registry?, &packages::key(), &name, news).await };
            news(match got.await {
                Ok(folder) => PackageState::Here { folder: folder.display().to_string() },
                Err(error) => {
                    eprintln!("papercrane: can't get {name}: {error:#}");
                    PackageState::Failed { why: packages::problem(&error).say(&lang) }
                }
            });
        });
    }

    fn on_package(&mut self, name: &str, state: PackageState) {
        let Some(mut getting) = self.getting.remove(name) else { return };
        for conn in getting.by.iter().filter_map(|panel| self.conn_of(*panel)) {
            self.say(conn, &Control::Package { name: name.into(), state: state.clone() });
        }
        if matches!(state, PackageState::Getting { .. } | PackageState::Unpacking) {
            getting.state = state;
            self.getting.insert(name.into(), getting);
        } else if getting.by.is_empty()
            && let Err(error) = packages::remove(&self.home.join("packages"), name)
        {
            eprintln!("papercrane: {name} stays, though nobody uses it: {error:#}");
        }
    }

    // Panels that come, change and go

    /// By name.
    fn infos(&self) -> Vec<PanelInfo> {
        let info = |own: &Running| PanelInfo { disabled: self.disabled.contains(&own.panel.info.id), ..own.panel.info.clone() };
        let mut panels: Vec<PanelInfo> = self.here().map(info).collect();
        panels.sort_by(|a, b| a.name.cmp(&b.name));
        panels
    }

    fn all_panels(&self) -> Control {
        Control::Panels { panels: self.infos() }
    }

    fn panels_changed(&mut self) {
        let now = self.infos();
        let before = std::mem::replace(&mut self.told, now);
        let known = |all: &[PanelInfo]| all.iter().filter(|own| own.id != HOME).cloned().collect::<Vec<_>>();
        self.own_blocks.panels_changed(&known(&before), &known(&self.told));
        let (apps, told) = (self.apps.values().filter(|app| app.from.is_none()).filter_map(|app| app.conn), self.all_panels());
        apps.for_each(|conn| self.say(conn, &told));
        self.tell_settings(&self.installed());
    }

    /// Has the library see whether something it left alone can be done now.
    fn look_again(&self) {
        // quiet: the daemon is ending
        let _ = self.library.send(library::Ask::Changed);
    }

    /// Has a panel run on this computer, or end with all it runs here.
    fn enable(&mut self, id: &str, on: bool, reply: Reply) {
        let changed = if on { self.disabled.remove(id) } else { self.disabled.insert(id.into()) };
        if changed {
            if let Err(error) = store::save(&self.home.join(DISABLED), &Disabled { panels: self.disabled.clone() }) {
                if on {
                    self.disabled.insert(id.into())
                } else {
                    self.disabled.remove(id)
                };
                return reply.answer(Err(error.to_string()));
            }
            self.panels_changed();
        }
        let Some(panel) = self.place_of(id) else { return reply.answer(Ok(serde_json::Value::Null)) };
        if on {
            self.keep_up(panel);
            return reply.answer(Ok(serde_json::Value::Null));
        }
        if !matches!(self.panels[panel].state, State::Stopped) {
            self.lose_panel(panel, &Loss::Disabled);
        }
        let kept = self.home.join("keep").join(id);
        reply.with(async move { keep::end_of(&kept).await.map(|_| serde_json::Value::Null).map_err(|error| format!("{error:#}")) });
    }

    fn hold(&mut self, id: &str, in_any_case: bool, told: oneshot::Sender<bool>) {
        let panel = self.place_of(id);
        let shows = |view: &View, panel| view.at == At::Panel(panel) && view.ask.by.is_empty() && self.is_window(view.opener);
        let is_shown = panel.is_some_and(|panel| self.views.values().any(|view| shows(view, panel)));
        let Some(panel) = panel.filter(|_| in_any_case || !is_shown) else {
            // quiet: whoever asked may have gone
            let _ = told.send(!is_shown);
            return;
        };
        self.panels[panel].held = Held::Ending(told);
        if !matches!(self.panels[panel].state, State::Stopped) {
            self.lose_panel(panel, &Loss::Stopped);
        }
        self.let_change(panel);
    }

    /// Says that a panel can be changed, once nothing of it runs.
    fn let_change(&mut self, panel: usize) {
        let own = &mut self.panels[panel];
        if own.programs == 0 {
            match std::mem::replace(&mut own.held, Held::Yes) {
                // quiet: whoever asked may have gone
                Held::Ending(told) => drop(told.send(true)),
                was => own.held = was,
            }
        }
    }

    fn put(&mut self, panel: Panel, told: oneshot::Sender<Result<(), Loss>>) {
        let known = self.panels.iter().position(|own| own.panel.info.id == panel.info.id);
        let place = known.unwrap_or(self.panels.len());
        match known {
            Some(place) => (self.panels[place].panel, self.panels[place].gone) = (panel, false),
            None => self.panels.push(Running::new(panel)),
        }
        self.panels[place].trial = Some(told);
        self.panels[place].held = Held::No;
        if let Err(error) = self.start(place) {
            eprintln!("papercrane: {} can't start: {error:#}", self.panels[place].panel.info.id);
            self.lose_panel(place, &Loss::Failed { detail: format!("{error:#}") });
        }
        for reply in std::mem::take(&mut self.panels[place].restart) {
            reply.answer(Ok(serde_json::Value::Null));
        }
        self.panels_changed();
    }

    /// Its files are as they were, so it runs again if someone waits for it.
    fn go_on(&mut self, panel: usize) {
        self.panels[panel].held = Held::No;
        if matches!(self.panels[panel].state, State::Starting { .. })
            && let Err(error) = self.start(panel)
        {
            self.lose_panel(panel, &Loss::Failed { detail: format!("{error:#}") });
        }
        self.keep_up(panel);
    }

    fn take_out(&mut self, id: &str, data: bool) -> Result<()> {
        if let Some(panel) = self.place_of(id) {
            self.lose_panel(panel, &Loss::NoPanel);
            (self.panels[panel].gone, self.panels[panel].held) = (true, Held::No);
            self.panels_changed();
        }
        if self.stay.remove(id) {
            store::save(&self.home.join(STAY), &self.stay)?;
        }
        // One that's added again runs
        if self.disabled.remove(id) {
            store::save(&self.home.join(DISABLED), &Disabled { panels: self.disabled.clone() })?;
        }
        self.own_blocks.forget(id);
        if data {
            let names = self.backups.vault().all(id)?.into_keys();
            self.backups.vault().set(id, names.map(|name| (name, None)))?;
            self.peers.forget_values(id)?;
        }
        Ok(())
    }

    fn tell_settings(&self, news: &Control) {
        if let Some(settings) = self.settings() {
            self.say(settings, news);
        }
    }

    // Other computers

    fn computers(&self) -> Control {
        Control::Computers { own: self.peers.own(), others: self.peers.others() }
    }

    /// Tells a panel what it shares, and what couldn't be.
    fn tell_shared(&self, panel: usize, trouble: Option<&Control>) {
        let Some(conn) = self.conn_of(panel) else { return };
        let id = &self.panels[panel].panel.info.id;
        let values = if id == HOME { Ok(self.peers.home_layout()) } else { self.peers.values(id) };
        let unreadable = values.as_ref().err().map(|error| Control::NotShared { key: String::new(), why: format!("{error:#}") });
        self.say(conn, &Control::Shared { values: values.unwrap_or_default() });
        trouble.into_iter().chain(&unreadable).for_each(|trouble| self.say(conn, trouble));
    }

    fn may_change_group(&self, id: ConnId) -> bool {
        self.conns.get(&id).is_some_and(|conn| match conn.who {
            Who::App(_) => conn.from == Place::Here,
            Who::Panel(panel) => self.panels[panel].panel.info.id == SETTINGS,
            Who::Unknown | Who::Far(_) => false,
        })
    }

    fn change_group(&mut self, id: ConnId, change: Control) {
        let mut changed = Ok(());
        match change {
            Control::ShowCode => changed = self.peers.show_code(),
            Control::HideCode => self.peers.hide_code(),
            Control::AddComputer { address, code } => self.peers.add(address, code),
            Control::SetUp { address } => self.peers.set_up(address),
            Control::TrustHost { fingerprint } => self.peers.answer_add(Answer::Trust(fingerprint)),
            Control::SignIn { user, password } => self.peers.answer_add(Answer::SignIn(user, password)),
            Control::ConfirmAdd => self.peers.answer_add(Answer::Confirm),
            Control::EndAdd => self.peers.end_add(),
            Control::LookNearby => {
                self.lookers.insert(id);
                self.peers.look(true);
                self.say(id, &self.peers.nearby());
            }
            Control::EndLookNearby => self.stop_looking(id),
            Control::LookAt { address } => {
                let sender = self.conns[&id].sender.clone();
                spawn_local(async move {
                    let found = Box::new(look_at(&address).await);
                    sender.send(control(&Control::Address { address, found }));
                });
            }
            Control::Cloud { ask, want } => match &self.cloud {
                Ok(cloud) => cloud.want(ask, want, self.conns[&id].sender.clone()),
                Err(why) => self.say(id, &Control::CloudSays { ask, news: CloudNews::Failed { code: String::new(), why: why.clone() } }),
            },
            Control::RemoveComputer { id } => changed = self.peers.remove(&id),
            Control::RenameComputer { id, name } => changed = self.peers.rename(&id, &name),
            Control::ChooseIcon { id, icon } => changed = self.peers.choose_icon(&id, icon.as_deref()),
            _ => return self.refuse(id, Refusal::Mistake, "That message doesn't belong here."),
        }
        if let Err(error) = changed {
            eprintln!("papercrane: {error:#}");
            self.say(id, &Control::GroupTrouble { why: trouble(&error) });
        }
    }

    fn cloud_here(&self) -> Control {
        let here = match &self.cloud {
            Ok(cloud) => cloud.here(),
            Err(why) => CloudHere { trouble: Some(why.clone()), ..CloudHere::default() },
        };
        Control::CloudSays { ask: 0, news: CloudNews::State { cloud: Box::new(here) } }
    }

    // What Settings sets

    fn settings(&self) -> Option<ConnId> {
        self.place_of(SETTINGS).and_then(|own| self.conn_of(own))
    }

    fn liked(&self) -> Control {
        let (preferences, why) = self.preferences.clone();
        Control::Preferences { preferences, why }
    }

    fn installed(&self) -> Control {
        let paperboard = PanelInfo { id: PAPERBOARD_ITSELF.into(), name: as_is("Paperboard"), version: env!("CARGO_PKG_VERSION").into(), ..Default::default() };
        let mut why = None;
        let mut part = |info: PanelInfo, own: Vec<_>| {
            let endpoints = endpoints::of(&self.home, &info.id, &own).unwrap_or_else(|error| {
                why = Some(format!("{error:#}"));
                own
            });
            Installed { info, endpoints }
        };
        let mut parts = vec![part(paperboard, endpoints::paperboard())];
        parts.extend(self.here().map(|own| part(own.panel.info.clone(), own.panel.endpoints.clone())));
        Control::Installed { parts, why, movable: self.is_movable }
    }

    /// Whether that was for this.
    fn is_set(&mut self, id: ConnId, change: &Control) -> bool {
        match change {
            Control::AskPreferences => self.like(preferences_in(&self.home)),
            // What's there could be read by someone, and would be gone
            Control::Prefer { .. } if self.preferences.1.is_some() => self.say(id, &self.liked()),
            Control::Prefer { preferences } => match preferences::save(&self.home, preferences) {
                Ok(()) => self.like((preferences.clone(), None)),
                Err(error) => self.say(id, &Control::NotPreferred { why: error.to_string() }),
            },
            Control::ChooseEndpoint { part, endpoint, url } => {
                if let Err(problem) = self.choose_endpoint(part, endpoint, url.as_deref()) {
                    self.say(id, &Control::EndpointNotChosen { why: (&problem).into() });
                }
            }
            Control::AskComputer { id: computer } => {
                let (peers, sender, computer) = (self.peers.clone(), self.conns[&id].sender.clone(), computer.clone());
                spawn_local(async move { sender.send(control(&peers.about(&computer).await)) });
            }
            Control::RefusePorts { id: computer, on } => {
                let (peers, sender, computer, on) = (self.peers.clone(), self.conns[&id].sender.clone(), computer.clone(), *on);
                spawn_local(async move {
                    if let Err(error) = peers.refuse_ports(&computer, on).await {
                        sender.send(control(&Control::PortsNotKept { id: computer.clone(), why: trouble(&error) }));
                    }
                    sender.send(control(&peers.about(&computer).await));
                });
            }
            Control::MoveHome { to, along, .. } => {
                let (home, to, along, events) = (self.home.clone(), PathBuf::from(to), *along, self.events.clone());
                let names = self.here().map(|own| (own.panel.info.id.clone(), own.panel.info.name_in("en").into())).collect();
                let (ask, movable) = (change.clone(), self.is_movable);
                tokio::spawn(async move {
                    let why = if movable { moving::refusal(home, to, along, names).await } else { Some(moving::not_here()) };
                    // quiet: the daemon has ended
                    let _ = events.send(Event::HomeChecked(id, ask, why.as_ref().map(Words::from)));
                });
            }
            _ => return false,
        }
        true
    }

    /// True when the daemon is to end for it.
    fn move_home(&self, id: ConnId, ask: Control, mut why: Option<Words>) -> bool {
        let Control::MoveHome { to, along, now } = ask else { return false };
        if now && why.is_none() {
            match moving::choose(&self.home, Path::new(&to), along) {
                Ok(()) => return true,
                Err(error) => why = Some((&Problem::system(error)).into()),
            }
        }
        self.say(id, &Control::HomeStays { to, along, why });
        false
    }

    fn like(&mut self, preferences: (Preferences, Option<String>)) {
        let spoke = std::mem::replace(&mut self.preferences, preferences).0.language;
        let told = self.liked();
        let apps = self.apps.values().filter(|app| app.from.is_none()).filter_map(|app| app.conn);
        apps.chain(self.settings()).for_each(|conn| self.say(conn, &told));
        if spoke != self.preferences.0.language {
            // Each panel draws its views again, in the other language
            for (id, view) in self.views.iter().filter(|(_, view)| view.ask.by.is_empty() && self.is_window(view.opener)) {
                if let At::Panel(panel) = view.at
                    && let Some(conn) = self.conn_of(panel)
                {
                    self.say(conn, &self.opening(*id, view));
                }
            }
        }
    }

    /// Rather than another computer, or a panel.
    fn is_window(&self, opener: Opener) -> bool {
        matches!(opener, Opener::App(app) if self.apps.get(&app).is_some_and(|app| app.from.is_none()))
    }

    fn choose_endpoint(&self, part: &str, endpoint: &str, url: Option<&str>) -> Result<(), Problem> {
        let panel = self.place_of(part);
        let all = panel.map_or_else(endpoints::paperboard, |own| self.panels[own].panel.endpoints.clone());
        let own = all.iter().find(|own| own.id == endpoint).ok_or_else(Problem::gone)?;
        endpoints::choose(&self.home, part, own, url)?;
        if let Some((panel, conn)) = panel.and_then(|panel| Some((panel, self.conn_of(panel)?))) {
            self.tell_endpoints(conn, panel).map_err(|error| Problem::system(format!("{error:#}")))?;
        }
        self.tell_settings(&self.installed());
        Ok(())
    }

    fn stop_looking(&mut self, id: ConnId) {
        if self.lookers.remove(&id) {
            self.peers.look(!self.lookers.is_empty());
        }
    }

    fn tell_nearby(&self) {
        let nearby = self.peers.nearby();
        self.lookers.iter().for_each(|id| self.say(*id, &nearby));
    }

    fn computers_changed(&mut self) {
        // One that was removed is let go of at once, in both directions
        let peers = self.peers.clone();
        self.forget_computer(|from| !peers.has(from));
        for far in self.fars.iter().filter(|(_, far)| !peers.has(&far.print)).map(|(id, _)| *id).collect::<Vec<_>>() {
            self.break_lines(far, &Loss::Away { why: Trouble::Interrupted });
            self.views.retain(|_, view| !matches!(view.at, At::Far(at, _) if at == far));
            self.drop_unused(far);
        }
        // And one that's back is called
        for other in self.peers.others().iter().filter(|other| other.online) {
            if let Some(print) = self.peers.print_of(&other.id) {
                self.call_far(&print);
            }
        }

        let (computers, pairing) = (self.computers(), self.peers.pairing());
        for (id, conn) in &self.conns {
            let told = match conn.who {
                Who::App(app) => self.apps.get(&app).is_some_and(|app| app.from.is_none()),
                Who::Panel(_) => true,
                Who::Unknown | Who::Far(_) => false,
            };
            if told {
                self.say(*id, &computers);
            }
            if self.may_change_group(*id) {
                self.say(*id, &pairing);
            }
        }
        if let Some(own) = self.place_of(HOME) {
            self.tell_shared(own, None);
        }
        self.tell_nearby();
        self.look_again();
        // Places are named after computers, and shared by them
        self.backups.look();
    }

    /// Opens a line to a panel, here or on another computer.
    fn open_line(&mut self, conn: ConnId, opener: Opener, ask: Opening) {
        let (view, computer) = (ask.view, ask.computer.clone());
        let own = match opener {
            Opener::App(app) => app,
            Opener::Panel(panel) => self.panels[panel].opener,
        };
        if view / VIEWS_PER_APP != own || self.views.contains_key(&view) {
            return self.refuse(conn, Refusal::Mistake, "That view isn't this one's to open.");
        }
        let panel = ask.panel.clone();
        let line = |at, lost| View { opener, at, ask, lost };
        if computer.is_empty() || computer == self.peers.own().id {
            if panel == PAPERBOARD {
                self.views.insert(view, line(At::Own, None));
                return self.begin_line(view, String::new());
            }
            let Some(at) = self.place_of(&panel) else {
                return self.say(conn, &Control::ViewLost { view, why: Loss::NoPanel });
            };
            self.views.insert(view, line(At::Panel(at), None));
            return self.begin_here(view, at, opener);
        }
        let Some(print) = self.peers.print_of(&computer) else {
            return self.say(conn, &Control::ViewLost { view, why: Loss::Away { why: Trouble::Interrupted } });
        };
        let known = self.fars.iter().find(|(_, far)| far.print == print).map(|(id, _)| *id);
        let far = known.unwrap_or_else(|| {
            let id = self.next_far;
            self.next_far += 1;
            let far = Far { print: print.clone(), conn: None, calling: false, next: 0, tries: 0 };
            self.fars.insert(id, far);
            id
        });
        self.views.insert(view, line(At::Far(far, None), None));
        self.open_there(far);
        self.call_far(&print);
    }

    /// Begins a line to a panel on this computer, or tries again later. A panel that's being started
    /// hears of it once it runs, and of what's said meanwhile.
    fn begin_here(&mut self, id: u64, panel: usize, opener: Opener) {
        let name = self.panels[panel].panel.info.id.clone();
        match self.started(&name) {
            Ok(_) => {
                if let (Some(conn), Some(view)) = (self.conn_of(panel), self.views.get(&id)) {
                    self.say(conn, &self.opening(id, view));
                }
                self.begin_line(id, String::new());
            }
            Err(why) => self.lose_view(id, opener, &why),
        }
    }

    /// What's said to Paperboard's own blocks.
    fn use_own(&mut self, from: ConnId, frame: &Frame) {
        let (Some(conn), Ok(ask)) = (self.conns.get(&from), frame.read_json()) else { return };
        let runs = |id: &str| self.place_of(id).is_some_and(|own| !matches!(self.panels[own].state, State::Stopped));
        let known = self.infos().into_iter().filter(|own| own.id != HOME);
        let panels: Vec<_> = known.map(|own| (own.clone(), runs(&own.id))).collect();
        let computers: Vec<_> = [self.peers.own()].into_iter().chain(self.peers.others()).collect();
        let said = Said::Asked(frame.view, conn.sender.clone(), ask);
        let programs = || self.panels.iter().filter_map(|own| Some((own.panel.program.clone()?, own.panel.info.id.clone()))).collect();
        let Some((wish, id, reply)) = self.own_blocks.hear(said, &computers, &panels, &self.home, programs) else { return };
        match wish {
            Wish::Restart => {
                if let Some(panel) = self.place_of(&id) {
                    self.restart(panel, reply);
                }
            }
            Wish::Enable | Wish::Disable => self.enable(&id, wish == Wish::Enable, reply),
            Wish::Add => self.ask_library(reply, |far, told| library::Ask::Add(id.clone(), far, told), id.clone().into()),
            Wish::Import => {
                let lang = reply.lang().to_string();
                let (told, went) = oneshot::channel();
                // quiet: the daemon is ending
                let _ = self.library.send(library::Ask::Import(id.into(), told));
                reply.with(async move { went.await.map_err(|error| error.to_string())?.map(Into::into).map_err(|why| why.say(&lang)) });
            }
            Wish::Update => self.ask_library(reply, |far, told| library::Ask::Update(id.clone(), far, told), id.clone().into()),
            Wish::Remove { data } => self.ask_library(reply, |_, told| library::Ask::Remove(id, data, told), serde_json::Value::Null),
            Wish::UpdateAll => {
                let (told, went) = oneshot::channel();
                // quiet: the daemon is ending
                let _ = self.library.send(library::Ask::Look(told));
                let lang = reply.lang().to_string();
                reply.with(async move { went.await.map(|went| went.told(&lang)).map_err(|error| error.to_string()) });
            }
        }
    }

    /// Answers with `value` once the library has done it.
    fn ask_library(&self, reply: Reply, ask: impl FnOnce(watch::Sender<f64>, oneshot::Sender<problem::Result<()>>) -> library::Ask, value: serde_json::Value) {
        let lang = reply.lang().to_string();
        reply.going(|far| {
            let (told, went) = oneshot::channel();
            // quiet: the daemon is ending
            let _ = self.library.send(ask(far, told));
            async move {
                // quiet: the same
                went.await.unwrap_or(Ok(())).map(|()| value).map_err(|why| why.say(&lang))
            }
        });
    }

    /// Calls another computer, unless that's under way or done.
    fn call_far(&mut self, print: &str) {
        let Some(far) = self.fars.values_mut().find(|far| far.print == print && far.conn.is_none() && !far.calling) else { return };
        far.calling = true;
        let (peers, events, print) = (self.peers.clone(), self.events.clone(), print.to_string());
        spawn_local(async move {
            let reached = peers.link(&print).await;
            // quiet: fails only when the daemon itself is ending
            let _ = events.send(Event::Reached(print, reached));
        });
    }

    fn on_reached(&mut self, print: &str, reached: Result<(Sender, Reader)>) {
        // Nobody needs it anymore
        let Some(id) = self.fars.iter().find(|(_, far)| far.print == print).map(|(id, _)| *id) else { return };
        match reached {
            // It's part of the group once it says so
            Ok((sender, reader)) => {
                let conn = self.on_connected(sender, reader, Place::Afar);
                self.know(conn, Who::Far(id));
            }
            Err(error) => self.far_broke(id, &trouble(&error)),
        }
    }

    fn on_far(&mut self, conn: ConnId, id: FarId, message: Control) {
        match message {
            Control::Welcome { views, .. } => {
                let Some(far) = self.fars.get_mut(&id) else { return };
                (far.conn, far.calling, far.next, far.tries) = (Some(conn), false, views, 0);
                self.open_there(id);
            }
            Control::ViewLost { view, why } => {
                let near = self.views.iter_mut().find(|(_, near)| near.at == At::Far(id, Some(view)));
                if let Some((near, view)) = near {
                    view.at = At::Far(id, None);
                    let near = *near;
                    self.break_line(near, &why);
                    self.after(LINE, Event::OpenAgain(near));
                }
            }
            Control::Refused { reason, why } => {
                let why = if reason == Refusal::Version { Trouble::OtherVersion } else { Trouble::Said { text: why } };
                self.conns.remove(&conn);
                self.far_broke(id, &why);
            }
            // The rest is for windows
            _ => {}
        }
    }

    /// Opens what waits for a computer there, once it's connected.
    fn open_there(&mut self, id: FarId) {
        let Some(far) = self.fars.get_mut(&id) else { return };
        let Some(conn) = far.conn else { return };
        let mut open = Vec::new();
        for (near, view) in self.views.iter_mut().filter(|(_, view)| view.at == At::Far(id, None)) {
            let there = far.next;
            far.next += 1;
            view.at = At::Far(id, Some(there));
            open.push((*near, Opening { view: there, computer: String::new(), ..view.ask.clone() }));
        }
        let computer = self.peers.id_of(&far.print);
        for (near, ask) in open {
            self.say(conn, &Control::OpenView(ask));
            self.begin_line(near, computer.clone());
        }
    }

    /// Tells whoever opened a line that it's there. Its other end hears the same.
    fn begin_line(&mut self, id: u64, computer: String) {
        let Some(view) = self.views.get_mut(&id) else { return };
        view.lost = None;
        let (opener, panel) = (view.opener, if view.ask.by.is_empty() { String::new() } else { view.ask.panel.clone() });
        if let Some(conn) = self.opener_conn(opener) {
            self.say(conn, &Control::OpenView(Opening { view: id, panel, computer, ..Default::default() }));
        }
    }

    /// Tells whoever opened a line that it isn't there for now, once for each reason.
    fn break_line(&mut self, id: u64, why: &Loss) {
        let Some(view) = self.views.get_mut(&id) else { return };
        let opener = view.opener;
        if view.lost.replace(why.clone()).as_ref() != Some(why)
            && let Some(conn) = self.opener_conn(opener)
        {
            self.say(conn, &Control::ViewLost { view: id, why: why.clone() });
        }
    }

    fn break_lines(&mut self, far: FarId, why: &Loss) {
        let mut lines = Vec::new();
        for (id, view) in self.views.iter_mut().filter(|(_, view)| matches!(view.at, At::Far(at, _) if at == far)) {
            view.at = At::Far(far, None);
            lines.push(*id);
        }
        lines.into_iter().for_each(|line| self.break_line(line, why));
    }

    /// The connection ended, or there was none. It's called again for as long as a line needs it.
    fn far_broke(&mut self, id: FarId, why: &Trouble) {
        self.break_lines(id, &Loss::Away { why: why.clone() });
        let Some(far) = self.fars.get_mut(&id) else { return };
        (far.conn, far.calling) = (None, false);
        let wait = LINE.min(Duration::from_millis(250 << far.tries.min(10)));
        far.tries += 1;
        let again = Event::CallAgain(far.print.clone());
        self.after(wait, again);
    }

    fn drop_unused(&mut self, id: FarId) {
        if !self.views.values().any(|view| matches!(view.at, At::Far(at, _) if at == id))
            && let Some(far) = self.fars.remove(&id)
            && let Some(conn) = far.conn
        {
            self.conns.remove(&conn);
        }
    }

    fn start(&mut self, index: usize) -> Result<()> {
        let token = random()?;
        while self.programs.try_join_next().is_some() {}
        let opener = self.next_app;
        self.next_app += 1;
        let running = &mut self.panels[index];
        running.opener = opener;
        let start = running.start + 1;
        let events = self.events.clone();
        let (stop, ended) = panels::start(&running.panel, &self.home, &self.own, self.with_app, &token)?;
        self.programs.spawn_local(async move {
            ended.await;
            // quiet: fails only when the daemon itself is ending
            let _ = events.send(Event::Ended(index, start));
        });
        running.programs += 1;
        running.stop = Some(stop);
        running.start = start;
        running.state = State::Starting { token };
        self.after(START, Event::TooSlow(index, start));
        Ok(())
    }

    /// Has a panel start again. What it holds is saved first, since its program gets to end.
    fn restart(&mut self, panel: usize, reply: Reply) {
        if matches!(self.panels[panel].state, State::Stopped) && matches!(self.panels[panel].held, Held::No) {
            return reply.answer(self.start(panel).map(|()| serde_json::Value::Null).map_err(|error| format!("{error:#}")));
        }
        if matches!(self.panels[panel].held, Held::No) {
            self.lose_panel(panel, &Loss::Stopped);
        }
        self.panels[panel].restart.push(reply);
    }

    /// Starts a panel that runs without a window too, if it doesn't.
    fn keep_up(&mut self, panel: usize) {
        let own = &self.panels[panel];
        if self.stay.contains(&own.panel.info.id)
            && matches!((&own.state, &own.held), (State::Stopped, Held::No))
            && !own.gone
            && !self.disabled.contains(&own.panel.info.id)
            && let Err(error) = self.start(panel)
        {
            eprintln!("papercrane: {} can't start: {error:#}", self.panels[panel].panel.info.id);
            self.after(AGAIN, Event::Start(panel));
        }
    }

    /// Ends a panel and tells every window that was showing it.
    fn lose_panel(&mut self, panel: usize, why: &Loss) {
        let running = &mut self.panels[panel];
        running.stop = None;
        running.waiting.clear();
        if let Some(told) = running.trial.take() {
            // quiet: the daemon is ending
            let _ = told.send(Err(why.clone()));
        }
        let state = std::mem::replace(&mut running.state, State::Stopped);
        eprintln!("papercrane: {} {}", running.panel.info.id, if *why == Loss::Slow { "took too long to start" } else { "stopped" });
        if let State::Running { conn } = state {
            self.conns.remove(&conn);
        }
        let opened: Vec<u64> = self.views.iter().filter(|(_, view)| view.opener == Opener::Panel(panel)).map(|(id, _)| *id).collect();
        opened.into_iter().for_each(|view| self.close_view(view));
        // A line comes back by itself. One from another computer does so from there
        let stays =
            |view: &View| !view.ask.by.is_empty() && !matches!(view.opener, Opener::App(app) if self.apps.get(&app).is_some_and(|app| app.from.is_some()));
        let lines: Vec<u64> = self.views.iter().filter(|(_, view)| view.at == At::Panel(panel) && stays(view)).map(|(id, _)| *id).collect();
        for line in &lines {
            self.break_line(*line, why);
            self.after(AGAIN, Event::OpenAgain(*line));
        }
        let lost: Vec<(u64, View)> = self.views.extract_if(|id, view| view.at == At::Panel(panel) && !lines.contains(id)).collect();
        lost.into_iter().for_each(|(id, view)| self.lose_view(id, view.opener, why));
        self.after(AGAIN, Event::Start(panel));
    }

    fn on_closed(&mut self, id: ConnId) {
        self.stop_looking(id);
        self.backups.stop_all(id);
        self.window.take_if(|(own, _)| *own == id);
        let Some(conn) = self.conns.remove(&id) else { return };
        match conn.who {
            // On this computer it has ended. From elsewhere, its connection may just have broken
            Who::App(app) if self.apps.get(&app).is_some_and(|app| app.from.is_some()) => self.forget(app),
            Who::App(app) if conn.from == Place::Here || !self.views.values().any(|view| view.opener == Opener::App(app)) => self.forget(app),
            Who::App(app) => {
                let Some(gone) = self.apps.get_mut(&app) else { return };
                gone.conn = None;
                gone.away += 1;
                let away = gone.away;
                self.after(AWAY, Event::Forgotten(app, away));
            }
            Who::Panel(panel) => self.lose_panel(panel, &Loss::Stopped),
            Who::Far(far) => self.far_broke(far, &Trouble::Unreachable { detail: "the connection broke".into() }),
            Who::Unknown => {}
        }
    }

    /// Lets go of computers that called this one.
    fn forget_computer(&mut self, which: impl Fn(&str) -> bool) {
        for app in self.apps.iter().filter(|(_, app)| app.from.as_deref().is_some_and(&which)).map(|(id, _)| *id).collect::<Vec<_>>() {
            if let Some(conn) = self.apps[&app].conn {
                self.conns.remove(&conn);
            }
            self.forget(app);
        }
    }

    fn forget(&mut self, app: AppId) {
        self.apps.remove(&app);
        let open: Vec<u64> = self.views.iter().filter(|(_, view)| view.opener == Opener::App(app)).map(|(id, _)| *id).collect();
        open.into_iter().for_each(|view| self.close_view(view));
        self.apps_changed();
    }

    fn apps_changed(&mut self) {
        self.app_changes += 1;
        // Another computer doesn't keep it running
        if self.with_app && self.apps.values().all(|app| app.from.is_some()) {
            self.after(ALONE, Event::Alone(self.app_changes));
        }
    }

    fn after(&self, wait: Duration, event: Event) {
        let events = self.events.clone();
        spawn_local(async move {
            sleep(wait).await;
            // quiet: fails only when the daemon itself is ending
            let _ = events.send(event);
        });
    }

    fn here(&self) -> impl Iterator<Item = &Running> {
        self.panels.iter().filter(|own| !own.gone)
    }

    fn place_of(&self, id: &str) -> Option<usize> {
        self.panels.iter().position(|own| own.panel.info.id == id && !own.gone)
    }

    fn conn_of(&self, panel: usize) -> Option<ConnId> {
        match self.panels[panel].state {
            State::Running { conn } => Some(conn),
            State::Stopped | State::Starting { .. } => None,
        }
    }

    fn say(&self, to: ConnId, message: &Control) {
        if let Some(conn) = self.conns.get(&to) {
            conn.sender.send(control(message));
        }
    }

    fn refuse(&mut self, id: ConnId, reason: Refusal, why: &str) {
        eprintln!("papercrane: refused a connection: {why}");
        self.say(id, &Control::Refused { reason, why: why.into() });
        self.on_closed(id);
    }
}
