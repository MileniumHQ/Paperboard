//! A panel's side of its connection to the daemon.
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    env,
    hash::{DefaultHasher, Hash, Hasher},
    io,
    path::PathBuf,
    process,
    sync::{Arc, Mutex, PoisonError},
};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{mpsc, watch};

use crate::{
    BackupPlace, ComputerInfo, Control, Frame, FrameKind, HeldPort, Loss, Node, Opening, PROTOCOL, PackageState, Ports, Report, ViewMessage, WidgetAsk, Words,
    backups::Backups,
    blocks::Said,
    end_on_mistakes,
    files::{Fetcher, Wanted},
    is_under,
    link::{self, Sender},
    place,
};

pub enum Event {
    /// A window opened this panel, and shows it in this language. One that's already open was away
    /// for a while, and knows nothing of what it showed.
    Opened {
        view: u64,
        lang: String,
        /// Where in the panel, when whoever opened it said (`ViewMessage::Open`).
        at: String,
    },
    /// Home, here or on another computer, shows this widget of the panel. From here on it's as a window that's
    /// opened: it's shown something, and tells what's done with that.
    Widget {
        view: u64,
        lang: String,
        widget: WidgetAsk,
    },
    Closed {
        view: u64,
    },
    Said {
        view: u64,
        message: Box<ViewMessage>,
    },
    /// What was typed into a terminal, or sent on another stream. Also on a line.
    Stream {
        view: u64,
        stream: u32,
        bytes: Vec<u8>,
    },
    /// This panel on another computer is at the other end of a line: one it called, or one from
    /// `call`. On one that was lost before, everything begins anew.
    Line {
        line: u64,
        computer: String,
    },
    /// It said this on a line.
    Heard {
        line: u64,
        message: Value,
    },
    /// The line broke, and why. One from `call` comes back by itself, as an `Event::Line`.
    Lost {
        line: u64,
        why: Loss,
    },
    /// `Panel::own` and `others` say something else.
    Computers,
    /// Another computer changed something in `Panel::shared`.
    Shared,
    /// `Panel::backup_places` and `backups_at` say something else.
    BackupPlaces,
    /// This couldn't be shared, so `Panel::shared` is as before.
    NotShared {
        key: String,
        why: String,
    },
    /// This secret isn't kept, so it's gone once the panel ends.
    SecretNotKept {
        name: String,
        why: String,
    },
    /// `Panel::ports_taken` says something else.
    Ports,
    /// Only for Settings, which has more to do with the daemon than others.
    Own(Control),
    /// `Panel::fetcher` is to get this. `Everywhere` sees to it.
    Wanted(Wanted),
    /// Someone uses this panel's blocks. `Blocks::hear` sees to it.
    Blocks(Said),
}

pub struct Panel {
    sender: Sender,
    frames: mpsc::Receiver<Frame>,
    /// What each window shows now.
    shown: HashMap<u64, Node>,
    /// Those that are on this computer, and not in a browser.
    here: HashSet<u64>,
    /// By the name windows ask for them with.
    pictures: HashMap<String, Cow<'static, [u8]>>,
    /// Those that windows asked for and that aren't here.
    missing: HashMap<String, HashSet<u64>>,
    own: ComputerInfo,
    others: Vec<ComputerInfo>,
    shared: BTreeMap<String, Value>,
    secrets: Result<BTreeMap<String, String>, String>,
    endpoints: BTreeMap<String, String>,
    ports: Ports,
    /// Those of its own programs, once that was said.
    holds: Option<Vec<HeldPort>>,
    packages: Packages,
    /// Whether it's to run without a window, once that was said.
    stays: Option<bool>,
    backups: Backups,
    backup_places: Vec<BackupPlace>,
    backups_at: BTreeMap<String, String>,
    backup_services: Vec<String>,
    /// Those that are open, or called.
    lines: HashSet<u64>,
    /// Those to its blocks.
    users: HashSet<u64>,
    reports: Reports,
    next_line: u64,
    /// The files that this panel wants from elsewhere.
    orders: mpsc::UnboundedReceiver<Wanted>,
    fetcher: Fetcher,
}

impl Panel {
    /// Connects to the daemon that started this program.
    pub async fn connect() -> io::Result<Self> {
        end_on_mistakes();
        let var = |name| env::var(name).map_err(|_| io::Error::other(format!("{name} isn't set: Paperboard starts this program")));
        let (sender, mut reader) = link::connect(&PathBuf::from(var(place::SOCKET_VAR)?)).await?;
        sender.send(Frame::json(FrameKind::Control, 0, &Control::HelloPanel { protocol: PROTOCOL, token: var(place::TOKEN_VAR)? }));
        let (to, frames) = mpsc::channel(64);
        tokio::spawn(async move {
            loop {
                match reader.next().await {
                    Ok(Some(frame)) => {
                        if to.send(frame).await.is_err() {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(error) => {
                        eprintln!("lost the daemon: {error}");
                        break;
                    }
                }
            }
        });
        let (order, orders) = mpsc::unbounded_channel();
        let mut panel = Self {
            fetcher: Fetcher { orders: order, sender: sender.clone() },
            orders,
            packages: Packages { sender: sender.clone(), states: Arc::default() },
            stays: None,
            backups: Backups::new(sender.clone()),
            backup_places: Vec::new(),
            backup_services: Vec::new(),
            backups_at: BTreeMap::new(),
            secrets: Ok(BTreeMap::new()),
            endpoints: BTreeMap::new(),
            ports: Ports::default(),
            holds: None,
            reports: Reports { sender: sender.clone(), fixed: Arc::default() },
            sender,
            frames,
            shown: HashMap::new(),
            here: HashSet::new(),
            pictures: HashMap::new(),
            missing: HashMap::new(),
            own: ComputerInfo::default(),
            others: Vec::new(),
            shared: BTreeMap::new(),
            lines: HashSet::new(),
            users: HashSet::new(),
            next_line: 0,
        };
        // The daemon says how things are before anything happens
        loop {
            let frame = panel.frames.recv().await.ok_or(io::ErrorKind::ConnectionAborted)?;
            if let Ok(Some(Event::Shared)) = panel.read(frame) {
                return Ok(panel);
            }
        }
    }

    /// The folder this panel keeps its data in.
    pub fn data() -> PathBuf {
        given(place::DATA_VAR)
    }

    /// The JSON file with its settings, which isn't there until something is saved in it.
    pub fn settings() -> PathBuf {
        given(place::SETTINGS_VAR)
    }

    /// The folder that a package's `bin` is in, or `None` when it isn't here. `Panel::packages` gets it.
    pub fn package(name: &str) -> Option<PathBuf> {
        place::package(&given(place::PACKAGES_VAR), name)
    }

    /// Gets what several panels run, such as Java. It can be sent wherever that's needed.
    pub fn packages(&self) -> Packages {
        self.packages.clone()
    }

    /// Whether this panel has something to do without a window, so it's started with Paperboard too.
    pub fn keep_running(&mut self, on: bool) {
        if self.stays != Some(on) {
            self.stays = Some(on);
            self.control(&Control::KeepRunning { on });
        }
    }

    /// Makes backups, and gets things back from them. It can be sent wherever that's needed.
    pub fn backups(&self) -> Backups {
        self.backups.clone()
    }

    /// Where backups can be kept.
    pub fn backup_places(&self) -> &[BackupPlace] {
        &self.backup_places
    }

    /// The online services that this computer can sign in to, to keep backups there.
    pub fn backup_services(&self) -> &[String] {
        &self.backup_services
    }

    /// Where this panel's are, by target. The one for whatever isn't here has no name.
    pub fn backups_at(&self) -> &BTreeMap<String, String> {
        &self.backups_at
    }

    /// Gets files from other computers and from windows.
    pub fn fetcher(&self) -> Fetcher {
        self.fetcher.clone()
    }

    pub fn reports(&self) -> Reports {
        self.reports.clone()
    }

    pub(crate) fn sender(&self) -> &Sender {
        &self.sender
    }

    /// Where the online services in this panel's manifest are now, by name.
    pub fn endpoints(&self) -> &BTreeMap<String, String> {
        &self.endpoints
    }

    /// The ports that programs of other panels have, and whether one that's taken is to be refused.
    pub fn ports_taken(&self) -> &Ports {
        &self.ports
    }

    /// Says which ports this panel's programs have now: all of them. Paperboard shows them, and tells other panels.
    pub fn hold_ports(&mut self, ports: Vec<HeldPort>) {
        if self.holds.as_ref() != Some(&ports) {
            self.control(&Control::HoldPorts { ports: ports.clone() });
            self.holds = Some(ports);
        }
    }

    /// What this panel keeps secret on this computer, by name, or why that can't be read.
    pub fn secrets(&self) -> Result<&BTreeMap<String, String>, &str> {
        self.secrets.as_ref().map_err(String::as_str)
    }

    /// Keeps a secret, or forgets it. `Event::SecretNotKept` says when that didn't work.
    pub fn keep_secret(&mut self, name: &str, value: Option<&str>) {
        if let Ok(secrets) = &mut self.secrets {
            match value {
                Some(value) => drop(secrets.insert(name.into(), value.into())),
                None => drop(secrets.remove(name)),
            }
        }
        self.control(&Control::KeepSecret { name: name.into(), value: value.map(Into::into) });
    }

    /// What happens next, or `None` when it's time to end.
    pub async fn next(&mut self) -> Option<Event> {
        loop {
            let frame = tokio::select! {
                frame = self.frames.recv() => frame?,
                Some(wanted) = self.orders.recv() => return Some(Event::Wanted(wanted)),
            };
            match self.read(frame) {
                Ok(Some(event)) => return Some(event),
                Ok(None) => {}
                Err(error) => eprintln!("not a message: {error}"),
            }
        }
    }

    /// `None` for what this version doesn't know.
    fn read(&mut self, frame: Frame) -> serde_json::Result<Option<Event>> {
        let view = frame.view;
        Ok(Some(match frame.kind {
            FrameKind::Stream => match frame.read_stream() {
                Some((stream, bytes)) => Event::Stream { view, stream, bytes: bytes.into() },
                None => return Ok(None),
            },
            FrameKind::View if self.users.contains(&view) => Event::Blocks(Said::Asked(view, self.sender.clone(), frame.read_json()?)),
            FrameKind::View if self.lines.contains(&view) => Event::Heard { line: view, message: frame.read_json()? },
            FrameKind::View => match frame.read_json()? {
                ViewMessage::AskPicture { name } if self.give_picture(view, name.clone()) => return Ok(None),
                message => Event::Said { view, message: Box::new(message) },
            },
            FrameKind::Control => match frame.read_json()? {
                Control::OpenView(Opening { view, lang, widget: Some(widget), .. }) => {
                    self.shown.remove(&view);
                    Event::Widget { view, lang, widget }
                }
                Control::OpenView(Opening { view, by, .. }) if !by.is_empty() => {
                    self.users.insert(view);
                    Event::Blocks(Said::Opened(view))
                }
                Control::OpenView(Opening { view, computer, .. }) if !computer.is_empty() || self.lines.contains(&view) => {
                    self.lines.insert(view);
                    Event::Line { line: view, computer }
                }
                Control::OpenView(Opening { view, lang, at, here, .. }) => {
                    self.shown.remove(&view);
                    if here {
                        self.here.insert(view);
                    }
                    Event::Opened { view, lang, at }
                }
                Control::CloseView { view } if self.users.remove(&view) => Event::Blocks(Said::Ended(view)),
                Control::CloseView { view } if self.lines.remove(&view) => Event::Lost { line: view, why: Loss::Closed },
                Control::CloseView { view } => {
                    self.shown.remove(&view);
                    self.here.remove(&view);
                    self.missing.retain(|_, views| !views.remove(&view) || !views.is_empty());
                    Event::Closed { view }
                }
                Control::ViewLost { view, why } => Event::Lost { line: view, why },
                Control::Welcome { views, .. } => {
                    self.next_line = views;
                    return Ok(None);
                }
                Control::Computers { own, others } => {
                    (self.own, self.others) = (own, others);
                    Event::Computers
                }
                Control::Shared { values } => {
                    self.shared = values;
                    Event::Shared
                }
                Control::Secrets { values, why } => {
                    self.secrets = why.map_or(Ok(values), Err);
                    return Ok(None);
                }
                Control::SecretNotKept { name, why } => Event::SecretNotKept { name, why },
                Control::PortsTaken(ports) => {
                    self.ports = ports;
                    Event::Ports
                }
                Control::Endpoints { urls } => {
                    self.endpoints = urls;
                    return Ok(None);
                }
                Control::Package { name, state } => {
                    if let Some(own) = self.packages.states().get(&name) {
                        own.send_replace(Some(state));
                    }
                    return Ok(None);
                }
                Control::Backup { ask, news } => {
                    self.backups.hear(ask, news);
                    return Ok(None);
                }
                Control::BackupPlaces { places, chosen, .. } if (&places, &chosen) == (&self.backup_places, &self.backups_at) => return Ok(None),
                Control::BackupPlaces { places, chosen, services } => {
                    (self.backup_places, self.backups_at, self.backup_services) = (places, chosen, services);
                    Event::BackupPlaces
                }
                Control::NotShared { key, why } => Event::NotShared { key, why },
                own @ (Control::Pairing { .. }
                | Control::Nearby { .. }
                | Control::Address { .. }
                | Control::GroupTrouble { .. }
                | Control::Preferences { .. }
                | Control::NotPreferred { .. }
                | Control::Installed { .. }
                | Control::EndpointNotChosen { .. }
                | Control::HomeStays { .. }
                | Control::Icon { .. }
                | Control::Computer { .. }
                | Control::CloudSays { .. }
                | Control::PortsNotKept { .. }) => Event::Own(own),
                _ => return Ok(None),
            },
        }))
    }

    /// Makes a window show this. Nothing is sent when it already does.
    pub fn show(&mut self, view: u64, root: Node) {
        let message = match self.shown.get(&view) {
            Some(shown) if *shown == root => return,
            Some(shown) => shown.until(&root),
            None => ViewMessage::Show { root: root.clone() },
        };
        self.say(view, &message);
        self.shown.insert(view, root);
    }

    pub fn say(&self, view: u64, message: &ViewMessage) {
        self.tell(view, message);
    }

    /// The name to show a picture by. Windows ask for it once.
    pub fn picture(&mut self, file: impl Into<Cow<'static, [u8]>>) -> String {
        let file = file.into();
        let mut hash = DefaultHasher::new();
        file.hash(&mut hash);
        let name = format!("{:016x}", hash.finish());
        self.pictures.insert(name.clone(), file);
        name
    }

    /// Nothing shows it anymore.
    pub fn forget_picture(&mut self, name: &str) {
        self.pictures.remove(name);
    }

    /// False when it isn't here. It's given once it is.
    pub fn give_picture(&mut self, view: u64, name: String) -> bool {
        let found = self.pictures.get(&name).map(|file| BASE64.encode(file));
        let here = found.is_some();
        match found {
            Some(data) => self.say(view, &ViewMessage::Picture { name, data }),
            None => drop(self.missing.entry(name).or_default().insert(view)),
        }
        here
    }

    /// One that windows here asked for came from elsewhere.
    pub fn take_picture(&mut self, name: String, file: Vec<u8>) {
        self.pictures.insert(name.clone(), file.into());
        for view in self.missing.remove(&name).into_iter().flatten() {
            self.give_picture(view, name.clone());
        }
    }

    pub fn missing_pictures(&self) -> impl Iterator<Item = &str> {
        self.missing.keys().map(String::as_str)
    }

    pub fn stream(&self, view: u64, stream: u32, bytes: &[u8]) {
        // An empty one says that the stream has ended
        if !bytes.is_empty() {
            self.sender.send(Frame::stream(view, stream, bytes));
        }
    }

    pub fn end_stream(&self, view: u64, stream: u32) {
        self.sender.send(Frame::stream(view, stream, &[]));
    }

    /// This computer.
    pub fn own(&self) -> &ComputerInfo {
        &self.own
    }

    /// Whether this window is on this computer, and not in a browser, which can be anywhere.
    pub fn is_here(&self, view: u64) -> bool {
        self.here.contains(&view)
    }

    /// Those that act as one with it.
    pub fn others(&self) -> &[ComputerInfo] {
        &self.others
    }

    /// Opens a line to this panel on another computer. `Event::Line` says when it's there.
    pub fn call(&mut self, computer: &str) -> u64 {
        self.open_line(Opening { computer: computer.into(), ..Default::default() })
    }

    /// The same to what another panel has on some computer: its blocks, or a widget.
    pub fn open_line(&mut self, to: Opening) -> u64 {
        let line = self.next_line;
        self.next_line += 1;
        self.lines.insert(line);
        self.control(&Control::OpenView(Opening { view: line, ..to }));
        line
    }

    /// Says something on a line, in words of the panel's own.
    pub fn tell(&self, line: u64, message: &impl Serialize) {
        self.sender.send(Frame::json(FrameKind::View, line, message));
    }

    /// Ends a line that this panel called.
    pub fn hang_up(&mut self, line: u64) {
        if self.lines.remove(&line) {
            self.control(&Control::CloseView { view: line });
        }
    }

    /// What this panel shares with itself on every computer, by `<field>/<name>`.
    pub fn shared(&self) -> &BTreeMap<String, Value> {
        &self.shared
    }

    /// Changes something in it, or takes it out when it's `null`.
    pub fn share(&mut self, key: &str, value: Value) {
        if self.shared.get(key).unwrap_or(&Value::Null) == &value {
            return;
        }
        if value.is_null() {
            self.shared.remove(key);
        } else {
            self.shared.insert(key.into(), value.clone());
        }
        self.control(&Control::Share { key: key.into(), value });
    }

    pub fn control(&self, message: &Control) {
        self.sender.send(Frame::json(FrameKind::Control, 0, message));
    }
}

/// Where a panel tells of what went wrong and nobody waits to hear of.
#[derive(Clone)]
pub struct Reports {
    sender: Sender,
    /// The keys of what isn't wrong, as far as that was said.
    fixed: Arc<Mutex<HashSet<String>>>,
}

impl Reports {
    fn say(&self, key: &str, problem: Option<Report>) {
        self.sender.send(Frame::json(FrameKind::Control, 0, &Control::Report { key: key.into(), problem }));
    }

    /// What didn't work, and why. It stays with the panel until it's `fixed`, or dismissed. Said again,
    /// it's new again.
    pub fn wrong(&self, key: &str, title: impl Into<Words>, why: impl Into<Words>) {
        let report = Report { title: title.into(), why: why.into() };
        eprintln!("{}: {}", report.title["en"], report.why["en"]);
        self.fixed.lock().unwrap_or_else(PoisonError::into_inner).retain(|own| !is_under(key, own));
        self.say(key, Some(report));
    }

    /// What was wrong with this key isn't anymore, nor is what was with any under it, `<key>/…`.
    pub fn fixed(&self, key: &str) {
        // The first time it may be left from before this program started
        if self.fixed.lock().unwrap_or_else(PoisonError::into_inner).insert(key.into()) {
            self.say(key, None);
        }
    }
}

/// The daemon's packages, which are here once they're needed.
#[derive(Clone)]
pub struct Packages {
    sender: Sender,
    /// Those that were asked for, and what the daemon last said of each.
    states: States,
}

type States = Arc<Mutex<HashMap<String, watch::Sender<Option<PackageState>>>>>;

impl Packages {
    fn states(&self) -> std::sync::MutexGuard<'_, HashMap<String, watch::Sender<Option<PackageState>>>> {
        self.states.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The folder that its `bin` is in, once it's here. Fails in the words of the daemon, in this
    /// language where it can. `news` hears how it goes. The panel has to read its events meanwhile.
    pub async fn get(&self, name: &str, lang: &str, mut news: impl FnMut(PackageState)) -> Result<PathBuf, String> {
        let mut state = self.ask(name, &Control::NeedPackage { name: name.into(), lang: lang.into() });
        loop {
            state.changed().await.map_err(|error| error.to_string())?;
            let now = state.borrow_and_update().clone();
            match now {
                Some(PackageState::Here { folder }) => return Ok(folder.into()),
                Some(PackageState::Failed { why }) => return Err(why),
                Some(going) => news(going),
                None => {}
            }
        }
    }

    /// The panel doesn't use it anymore, so it's deleted unless another one does.
    pub async fn let_go(&self, name: &str) -> Result<(), String> {
        let mut state = self.ask(name, &Control::DropPackage { name: name.into() });
        loop {
            state.changed().await.map_err(|error| error.to_string())?;
            match state.borrow_and_update().clone() {
                Some(PackageState::Gone) => return Ok(()),
                Some(PackageState::Failed { why }) => return Err(why),
                _ => {}
            }
        }
    }

    fn ask(&self, name: &str, ask: &Control) -> watch::Receiver<Option<PackageState>> {
        let mut state = self.states().entry(name.into()).or_insert_with(|| watch::channel(None).0).subscribe();
        // What was said before was about another time
        state.mark_unchanged();
        self.sender.send(Frame::json(FrameKind::Control, 0, ask));
        state
    }
}

fn given(name: &str) -> PathBuf {
    match env::var_os(name) {
        Some(path) => path.into(),
        None => {
            eprintln!("{name} isn't set: Paperboard starts this program");
            process::exit(1)
        }
    }
}
