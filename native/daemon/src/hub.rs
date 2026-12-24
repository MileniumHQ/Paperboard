//! Connections, panels, and the views that join an app to a panel. One task owns all of it, so
//! nothing here is shared or locked.
use std::{
    collections::HashMap,
    env,
    path::PathBuf,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::{
    Control, Frame, FrameKind, PROTOCOL, Refusal, Trouble,
    link::{self, Reader, Sender},
};
use tokio::{
    net::UnixListener,
    sync::{mpsc, oneshot},
    task::{JoinSet, spawn_local},
    time::{interval, sleep, timeout},
};

use crate::{
    group::{Peers, random, same, trouble},
    panels::{self, Panel},
    web,
};

/// How long a panel has to connect after it's started.
const START: Duration = Duration::from_secs(20);
/// How long a daemon that an app started waits for the next app: enough for the app to restart itself.
const ALONE: Duration = Duration::from_secs(5);
/// Each app numbers its own views, this far apart from the next app's.
const VIEWS_PER_APP: u64 = 1 << 32;
const OTHER_VERSION: &str = "The two have different versions of Paperboard.";

/// How long the views of an app are kept for it after its connection broke.
const AWAY: Duration = Duration::from_secs(60);
/// How long anyone elsewhere may say nothing, and how often who called says something.
const SILENCE: Duration = Duration::from_secs(45);
const PING: Duration = Duration::from_secs(15);
/// The panel that may change the group.
const SETTINGS: &str = "settings";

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
    /// An app that was away for the nth time didn't come back.
    Forgotten(AppId, u64),
    /// Something about the group of computers changed.
    Computers,
    /// Another computer called and signed in, with this print. `None` when its token isn't good.
    Caller {
        print: Option<String>,
        protocol: u32,
        again: String,
        sender: Sender,
        reader: Reader,
    },
    /// How calling another computer went.
    Reached(String, Result<(Sender, Reader)>),
    /// It's time to call it again.
    CallAgain(String),
}

#[derive(Clone, Copy, PartialEq)]
pub enum Place {
    /// The daemon's own socket, which only this person's programs can open.
    Here,
    /// Anywhere else: it needs a pass.
    Afar,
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
    /// Dropped to stop the program.
    stop: Option<oneshot::Sender<()>>,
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
    lost: Vec<(u64, String)>,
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
    /// The same panel on another computer, and the view's number there once it's opened.
    Far(FarId, Option<u64>),
}

/// One window on one panel, or a panel's line to itself on another computer.
struct View {
    opener: Opener,
    at: At,
    lang: String,
}

/// Another computer that a panel here talks with. It's called when the first view needs it, and
/// let go of after the last.
struct Far {
    print: String,
    conn: Option<ConnId>,
    calling: bool,
    /// Lets it go on with its views after the connection broke, which start at `base`.
    key: String,
    base: u64,
    next: u64,
    /// When the connection broke, and how often it was tried since.
    broke: Instant,
    tries: u32,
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
    next_conn: ConnId,
    next_app: AppId,
    /// Lets a browser in, for as long as this daemon runs.
    pass: String,
    /// Where a browser finds this computer, once someone asked.
    page: Option<String>,
    /// Ends once the last app has gone, because an app started it.
    with_app: bool,
    /// Counts apps coming and going, so a wait that an app interrupted is told apart.
    app_changes: u64,
    events: mpsc::UnboundedSender<Event>,
    /// Every panel's program that hasn't ended.
    programs: JoinSet<()>,
}

/// Runs until `stop` resolves, or the last app is gone when `with_app`.
pub async fn serve(home: PathBuf, panels: Vec<Panel>, with_app: bool, listener: UnixListener, stop: impl Future<Output = ()>) -> Result<()> {
    let (events, mut happened) = mpsc::unbounded_channel();
    let peers = Peers::start(&home.join("local"), events.clone())?;
    let mut hub = Hub {
        home,
        own: env::current_exe()?,
        panels: panels.into_iter().map(|panel| Running { panel, state: State::Stopped, start: 0, opener: 0, stop: None }).collect(),
        conns: HashMap::new(),
        apps: HashMap::new(),
        views: HashMap::new(),
        fars: HashMap::new(),
        next_far: 1,
        peers,
        next_conn: 1,
        next_app: 1,
        pass: random()?,
        page: None,
        with_app,
        app_changes: 0,
        events,
        programs: JoinSet::new(),
    };
    hub.apps_changed();
    tokio::pin!(stop);
    let mut ping = interval(PING);
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (read, write) = accepted?.0.into_split();
                let (sender, reader) = link::open(read, write);
                hub.on_event(Event::Connected(sender, reader, Place::Here));
            }
            Some(event) = happened.recv() => if hub.on_event(event) { break },
            _ = ping.tick() => hub.fars.values().filter_map(|far| far.conn).for_each(|conn| hub.say(conn, &Control::Ping)),
            () = &mut stop => break,
        }
    }
    // Panels save what they hold when their connection closes, so they get to finish
    hub.conns.clear();
    hub.panels.clear();
    while hub.programs.join_next().await.is_some() {}
    Ok(())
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
                if self.panels[panel].start == start && !matches!(self.panels[panel].state, State::Stopped) {
                    self.lose_panel(panel, "stopped.");
                }
            }
            Event::TooSlow(panel, start) => {
                if self.panels[panel].start == start && matches!(self.panels[panel].state, State::Starting { .. }) {
                    self.lose_panel(panel, "took too long to start.");
                }
            }
            Event::Alone(changes) => return changes == self.app_changes,
            Event::Forgotten(app, away) => {
                if self.apps.get(&app).is_some_and(|app| app.conn.is_none() && app.away == away) {
                    self.forget(app);
                }
            }
            Event::Computers => self.computers_changed(),
            Event::Caller { print, protocol, again, sender, reader } => {
                let id = self.on_connected(sender, reader, Place::Afar);
                match print {
                    None => self.refuse(id, Refusal::Pass, "That computer isn't paired with this one."),
                    Some(_) if protocol != PROTOCOL => self.refuse(id, Refusal::Version, OTHER_VERSION),
                    Some(print) => {
                        if let Err(error) = self.welcome(id, &again, Some(print)) {
                            self.refuse(id, Refusal::Mistake, &format!("{error:#}"));
                        }
                    }
                }
            }
            Event::Reached(print, reached) => self.on_reached(&print, reached),
            Event::CallAgain(print) => self.call_far(&print),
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
                    Place::Afar => timeout(SILENCE, reader.next()).await.unwrap_or(Ok(None)),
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
                let starting = self.panels.iter().position(|p| matches!(&p.state, State::Starting { token: own } if *own == token));
                let Some(panel) = starting else { return self.refuse(id, Refusal::Mistake, "That panel isn't being started.") };
                self.know(id, Who::Panel(panel));
                self.panels[panel].state = State::Running { conn: id };
                self.greet(id, self.panels[panel].opener, String::new());
                self.say(id, &self.computers());
                if self.panels[panel].panel.info.id == SETTINGS {
                    self.say(id, &self.peers.pairing());
                }
                for (view, waiting) in self.views.iter().filter(|(_, view)| view.at == At::Panel(panel)) {
                    self.say(id, &self.opening(*view, waiting));
                }
            }
            (Who::Unknown, Control::HelloApp { .. } | Control::HelloPanel { .. }) => self.refuse(id, Refusal::Version, OTHER_VERSION),
            (Who::App(app), Control::OpenView { view, panel, lang, .. }) => self.open_view(id, app, view, &panel, lang),
            (Who::Panel(panel), Control::OpenView { view, computer, .. }) => self.open_far(id, panel, view, &computer),
            (Who::App(app), Control::CloseView { view }) if self.opened_by(view, Opener::App(app)) => self.close_view(view),
            (Who::Panel(panel), Control::CloseView { view }) if self.opened_by(view, Opener::Panel(panel)) => self.close_view(view),
            (Who::Far(far), message) => self.on_far(id, far, message),
            (Who::App(_), Control::Ping) => self.say(id, &Control::Pong),
            (Who::App(_), Control::AskPage) if from == Place::Here => match self.page() {
                Ok(address) => self.say(id, &Control::Page { address }),
                Err(error) => self.refuse(id, Refusal::Mistake, &format!("{error:#}")),
            },
            (Who::App(_), Control::AskIcon { panel }) => {
                if let Some(found) = self.panels.iter().find(|p| p.panel.info.id == panel) {
                    self.say(id, &Control::Icon { panel, data: BASE64.encode(&found.panel.icon) });
                }
            }
            // Its panel stopped at the same moment
            (Who::App(_) | Who::Panel(_), Control::CloseView { .. }) => {}
            (_, change) if self.may_change_group(id) => self.change_group(id, change),
            _ => self.refuse(id, Refusal::Mistake, "That message doesn't belong here."),
        }
    }

    /// Lets an app in: a new one, or the one with the key `again`, back with the views it had.
    fn welcome(&mut self, id: ConnId, again: &str, from: Option<String>) -> Result<()> {
        let back = self.apps.iter().find(|(_, app)| app.from == from && same(&app.key, again)).map(|(id, _)| *id);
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
            self.say(id, &Control::Panels { panels: self.panels.iter().map(|p| p.panel.info.clone()).collect() });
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
            None => self.page.insert(web::listen(self.events.clone())?),
        };
        Ok(format!("{address}/#{}", self.pass))
    }

    fn know(&mut self, id: ConnId, who: Who) {
        if let Some(conn) = self.conns.get_mut(&id) {
            conn.who = who;
        }
    }

    fn greet(&self, id: ConnId, opener: AppId, key: String) {
        self.say(id, &Control::Welcome { computer: self.peers.own().name, version: env!("CARGO_PKG_VERSION").into(), views: opener * VIEWS_PER_APP, key });
    }

    /// Hands a view's frame to its other side, without looking inside.
    fn pass_on(&self, from: ConnId, mut frame: Frame) {
        // One for a view that has just closed has nowhere to go
        let Some(conn) = self.conns.get(&from) else { return };
        if let Who::Far(far) = conn.who {
            let near = self.views.iter().find(|(_, view)| view.at == At::Far(far, Some(frame.view)));
            let Some((near, _)) = near else { return };
            frame.view = *near;
        }
        let Some(view) = self.views.get(&frame.view) else { return };
        let to_opener = match (conn.who, view.at) {
            (Who::App(app), _) if view.opener == Opener::App(app) => false,
            (Who::Panel(panel), _) if view.opener == Opener::Panel(panel) => false,
            (Who::Panel(panel), At::Panel(at)) if panel == at => true,
            (Who::Far(far), At::Far(at, _)) if far == at => true,
            _ => return,
        };
        let to = match (to_opener, view.at) {
            (true, _) => self.opener_conn(view.opener),
            (false, At::Panel(panel)) => self.conn_of(panel),
            (false, At::Far(far, Some(there))) => {
                frame.view = there;
                self.fars.get(&far).and_then(|far| far.conn)
            }
            (false, At::Far(_, None)) => None,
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
        Control::OpenView { view: id, panel: String::new(), computer: from.map(|print| self.peers.id_of(&print)).unwrap_or_default(), lang: view.lang.clone() }
    }

    fn open_view(&mut self, conn: ConnId, app: AppId, view: u64, id: &str, lang: String) {
        if view / VIEWS_PER_APP != app || self.views.contains_key(&view) {
            return self.refuse(conn, Refusal::Mistake, "That view isn't this app's to open.");
        }
        let Some(panel) = self.panels.iter().position(|p| p.panel.info.id == id) else {
            return self.say(conn, &Control::ViewLost { view, why: "This computer doesn't have that panel.".into() });
        };
        if matches!(self.panels[panel].state, State::Stopped)
            && let Err(error) = self.start(panel)
        {
            eprintln!("papercrane: {id} can't start: {error:#}");
            let why = format!("{} couldn't start: {error:#}", self.panels[panel].panel.info.name);
            return self.say(conn, &Control::ViewLost { view, why });
        }
        let opened = View { opener: Opener::App(app), at: At::Panel(panel), lang };
        if let Some(conn) = self.conn_of(panel) {
            self.say(conn, &self.opening(view, &opened));
        }
        self.views.insert(view, opened);
    }

    fn close_view(&mut self, id: u64) {
        let Some(view) = self.views.remove(&id) else { return };
        match view.at {
            At::Panel(panel) => {
                if let Some(conn) = self.conn_of(panel) {
                    self.say(conn, &Control::CloseView { view: id });
                }
            }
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
    fn lose_view(&mut self, view: u64, opener: Opener, why: &str) {
        if let Some(conn) = self.opener_conn(opener) {
            self.say(conn, &Control::ViewLost { view, why: why.into() });
        } else if let Opener::App(app) = opener
            && let Some(app) = self.apps.get_mut(&app)
        {
            app.lost.push((view, why.into()));
        }
    }

    // Other computers

    fn computers(&self) -> Control {
        Control::Computers { own: self.peers.own(), others: self.peers.others() }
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
            Control::ConfirmAdd => self.peers.confirm_add(),
            Control::EndAdd => self.peers.end_add(),
            Control::RemoveComputer { id } => changed = self.peers.remove(&id),
            Control::RenameComputer { id, name } => changed = self.peers.rename(&id, &name),
            _ => return self.refuse(id, Refusal::Mistake, "That message doesn't belong here."),
        }
        if let Err(error) = changed {
            eprintln!("papercrane: {error:#}");
            self.say(id, &Control::GroupTrouble { why: trouble(&error) });
        }
    }

    fn computers_changed(&mut self) {
        // One that was removed is let go of at once, in both directions
        let gone: Vec<AppId> = self.apps.iter().filter(|(_, app)| app.from.as_ref().is_some_and(|print| !self.peers.has(print))).map(|(id, _)| *id).collect();
        for app in gone {
            if let Some(conn) = self.apps[&app].conn {
                self.conns.remove(&conn);
            }
            self.forget(app);
        }
        let gone: Vec<FarId> = self.fars.iter().filter(|(_, far)| !self.peers.has(&far.print)).map(|(id, _)| *id).collect();
        gone.into_iter().for_each(|far| self.lose_far(far, &Trouble::Interrupted));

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
    }

    /// A panel talks to itself on another computer.
    fn open_far(&mut self, conn: ConnId, panel: usize, view: u64, computer: &str) {
        if view / VIEWS_PER_APP != self.panels[panel].opener || self.views.contains_key(&view) {
            return self.refuse(conn, Refusal::Mistake, "That view isn't this panel's to open.");
        }
        let Some(print) = self.peers.print_of(computer) else {
            return self.say(conn, &Control::ViewLost { view, why: Trouble::Interrupted.to_string() });
        };
        let known = self.fars.iter().find(|(_, far)| far.print == print).map(|(id, _)| *id);
        let far = known.unwrap_or_else(|| {
            let id = self.next_far;
            self.next_far += 1;
            let far = Far { print: print.clone(), conn: None, calling: false, key: String::new(), base: 0, next: 0, broke: Instant::now(), tries: 0 };
            self.fars.insert(id, far);
            id
        });
        self.views.insert(view, View { opener: Opener::Panel(panel), at: At::Far(far, None), lang: String::new() });
        self.open_there(far);
        self.call_far(&print);
    }

    /// Calls another computer, unless that's under way or done.
    fn call_far(&mut self, print: &str) {
        let Some(far) = self.fars.values_mut().find(|far| far.print == print && far.conn.is_none() && !far.calling) else { return };
        far.calling = true;
        let (peers, events, print, again) = (self.peers.clone(), self.events.clone(), print.to_string(), far.key.clone());
        spawn_local(async move {
            let reached = peers.link(&print, again).await;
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
            Control::Welcome { views, key, .. } => {
                let Some(far) = self.fars.get_mut(&id) else { return };
                if let Some(other) = far.conn.replace(conn) {
                    self.conns.remove(&other);
                }
                (far.calling, far.tries) = (false, 0);
                if far.key != key {
                    // It didn't know this one anymore, so everything is opened anew
                    (far.key, far.base, far.next) = (key, views, 0);
                    for view in self.views.values_mut().filter(|view| matches!(view.at, At::Far(at, _) if at == id)) {
                        view.at = At::Far(id, None);
                    }
                }
                self.open_there(id);
            }
            Control::ViewLost { view, why } => {
                let lost: Vec<(u64, View)> = self.views.extract_if(|_, near| near.at == At::Far(id, Some(view))).collect();
                lost.into_iter().for_each(|(near, view)| self.lose_view(near, view.opener, &why));
                self.drop_unused(id);
            }
            Control::Refused { reason, why } => {
                let why = if reason == Refusal::Version { Trouble::OtherVersion } else { Trouble::Said { text: why } };
                self.conns.remove(&conn);
                self.lose_far(id, &why);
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
        for view in self.views.values_mut().filter(|view| view.at == At::Far(id, None)) {
            let there = far.base + far.next;
            far.next += 1;
            view.at = At::Far(id, Some(there));
            if let Opener::Panel(panel) = view.opener {
                open.push((there, self.panels[panel].panel.info.id.clone()));
            }
        }
        for (view, panel) in open {
            self.say(conn, &Control::OpenView { view, panel, computer: String::new(), lang: String::new() });
        }
    }

    /// The connection ended, or there was none. Its views wait for it a while.
    fn far_broke(&mut self, id: FarId, why: &Trouble) {
        let Some(far) = self.fars.get_mut(&id) else { return };
        far.calling = false;
        if far.conn.take().is_some() {
            far.broke = Instant::now();
        }
        // One that never answered isn't waited for
        if far.key.is_empty() || far.broke.elapsed() > AWAY || !matches!(why, Trouble::Unreachable { .. }) {
            return self.lose_far(id, why);
        }
        let wait = Duration::from_millis(250 << far.tries.min(5));
        far.tries += 1;
        let again = Event::CallAgain(far.print.clone());
        self.after(wait, again);
    }

    fn lose_far(&mut self, id: FarId, why: &Trouble) {
        let lost: Vec<(u64, View)> = self.views.extract_if(|_, view| matches!(view.at, At::Far(at, _) if at == id)).collect();
        lost.into_iter().for_each(|(near, view)| self.lose_view(near, view.opener, &why.to_string()));
        self.drop_unused(id);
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
        running.stop = Some(stop);
        running.start = start;
        running.state = State::Starting { token };
        self.after(START, Event::TooSlow(index, start));
        Ok(())
    }

    /// Ends a panel and tells every window that was showing it.
    fn lose_panel(&mut self, panel: usize, what: &str) {
        let running = &mut self.panels[panel];
        running.stop = None;
        let state = std::mem::replace(&mut running.state, State::Stopped);
        let why = format!("{} {what}", running.panel.info.name);
        eprintln!("papercrane: {why}");
        if let State::Running { conn } = state {
            self.conns.remove(&conn);
        }
        let opened: Vec<u64> = self.views.iter().filter(|(_, view)| view.opener == Opener::Panel(panel)).map(|(id, _)| *id).collect();
        opened.into_iter().for_each(|view| self.close_view(view));
        let lost: Vec<(u64, View)> = self.views.extract_if(|_, view| view.at == At::Panel(panel)).collect();
        lost.into_iter().for_each(|(id, view)| self.lose_view(id, view.opener, &why));
    }

    fn on_closed(&mut self, id: ConnId) {
        let Some(conn) = self.conns.remove(&id) else { return };
        match conn.who {
            // On this computer it has ended. From elsewhere, its connection may just have broken
            Who::App(app) if conn.from == Place::Here || !self.views.values().any(|view| view.opener == Opener::App(app)) => self.forget(app),
            Who::App(app) => {
                let Some(gone) = self.apps.get_mut(&app) else { return };
                gone.conn = None;
                gone.away += 1;
                let away = gone.away;
                self.after(AWAY, Event::Forgotten(app, away));
            }
            Who::Panel(panel) => self.lose_panel(panel, "stopped."),
            Who::Far(far) => self.far_broke(far, &Trouble::Unreachable { detail: "the connection broke".into() }),
            Who::Unknown => {}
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

    fn conn_of(&self, panel: usize) -> Option<ConnId> {
        match self.panels[panel].state {
            State::Running { conn } => Some(conn),
            State::Stopped | State::Starting { .. } => None,
        }
    }

    fn say(&self, to: ConnId, message: &Control) {
        if let Some(conn) = self.conns.get(&to) {
            conn.sender.send(Frame::json(FrameKind::Control, 0, message));
        }
    }

    fn refuse(&mut self, id: ConnId, reason: Refusal, why: &str) {
        eprintln!("papercrane: refused a connection: {why}");
        self.say(id, &Control::Refused { reason, why: why.into() });
        self.on_closed(id);
    }
}
