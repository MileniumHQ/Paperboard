//! Connections, panels, and the views that join an app to a panel. One task owns all of it, so
//! nothing here is shared or locked.
use std::{collections::HashMap, env, path::PathBuf, time::Duration};

use anyhow::{Context, Result};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::{
    Control, Frame, FrameKind, PROTOCOL, Refusal,
    link::{self, Reader, Sender},
};
use tokio::{
    net::UnixListener,
    sync::{mpsc, oneshot},
    task::{JoinSet, spawn_local},
    time::{sleep, timeout},
};

use crate::{
    panels::{self, Panel},
    web,
};

/// How long a panel has to connect after it's started.
const START: Duration = Duration::from_secs(20);
/// How long a daemon that an app started waits for the next app: enough for the app to restart itself.
const ALONE: Duration = Duration::from_secs(5);
/// Each app numbers its own views, this far apart from the next app's.
const VIEWS_PER_APP: u64 = 1 << 32;

/// How long the views of an app are kept for it after its connection broke.
const AWAY: Duration = Duration::from_secs(60);
/// How long another computer may say nothing. Its app pings more often than this.
const SILENCE: Duration = Duration::from_secs(45);

type ConnId = u64;
type AppId = u64;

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
    /// Dropped to stop the program.
    stop: Option<oneshot::Sender<()>>,
}

struct App {
    /// None while it's away.
    conn: Option<ConnId>,
    /// Lets it go on after its connection broke.
    key: String,
    /// Counts the times it went away.
    away: u64,
    /// The views it lost while it was away, and why.
    lost: Vec<(u64, String)>,
}

/// What one window shows of one panel.
struct View {
    app: AppId,
    panel: usize,
    lang: String,
}

impl View {
    fn open(&self, view: u64) -> Control {
        Control::OpenView { view, panel: String::new(), lang: self.lang.clone() }
    }
}

pub struct Hub {
    home: PathBuf,
    /// This program, which also keeps what panels run. An update puts another one in its place.
    own: PathBuf,
    computer: String,
    panels: Vec<Running>,
    conns: HashMap<ConnId, Conn>,
    apps: HashMap<AppId, App>,
    views: HashMap<u64, View>,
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
pub async fn serve(home: PathBuf, computer: String, panels: Vec<Panel>, with_app: bool, listener: UnixListener, stop: impl Future<Output = ()>) -> Result<()> {
    let (events, mut happened) = mpsc::unbounded_channel();
    let mut hub = Hub {
        home,
        own: env::current_exe()?,
        computer,
        panels: panels.into_iter().map(|panel| Running { panel, state: State::Stopped, start: 0, stop: None }).collect(),
        conns: HashMap::new(),
        apps: HashMap::new(),
        views: HashMap::new(),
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
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (read, write) = accepted?.0.into_split();
                let (sender, reader) = link::open(read, write);
                hub.on_event(Event::Connected(sender, reader, Place::Here));
            }
            Some(event) = happened.recv() => if hub.on_event(event) { break },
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
            Event::Connected(sender, reader, from) => self.on_connected(sender, reader, from),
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
        }
        false
    }

    fn on_connected(&mut self, sender: Sender, mut reader: Reader, from: Place) {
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
    }

    fn on_control(&mut self, id: ConnId, frame: &Frame) {
        let Some(conn) = self.conns.get_mut(&id) else { return };
        let message = match frame.read_json::<Control>() {
            Ok(message) => message,
            Err(error) => return self.refuse(id, Refusal::Mistake, &format!("That isn't a message: {error}")),
        };
        match (conn.who, message) {
            (Who::Unknown, Control::HelloApp { protocol: PROTOCOL, pass, again }) => {
                if conn.from == Place::Afar && !same(&pass, &self.pass) {
                    return self.refuse(id, Refusal::Pass, "That pass isn't good, or not anymore.");
                }
                if let Err(error) = self.welcome(id, &again) {
                    self.refuse(id, Refusal::Mistake, &format!("{error:#}"));
                }
            }
            (Who::Unknown, Control::HelloPanel { protocol: PROTOCOL, token }) if conn.from == Place::Here => {
                let starting = self.panels.iter().position(|p| matches!(&p.state, State::Starting { token: own } if *own == token));
                let Some(panel) = starting else { return self.refuse(id, Refusal::Mistake, "That panel isn't being started.") };
                conn.who = Who::Panel(panel);
                self.panels[panel].state = State::Running { conn: id };
                for (view, waiting) in self.views.iter().filter(|(_, view)| view.panel == panel) {
                    self.say(id, &waiting.open(*view));
                }
            }
            (Who::Unknown, Control::HelloApp { .. } | Control::HelloPanel { .. }) => {
                self.refuse(id, Refusal::Version, "This app and this computer have different versions of Paperboard.")
            }
            (Who::App(app), Control::OpenView { view, panel, lang }) => self.open_view(id, app, view, &panel, lang),
            (Who::App(app), Control::CloseView { view }) if self.views.get(&view).is_some_and(|v| v.app == app) => self.close_view(view),
            (Who::App(_), Control::Ping) => self.say(id, &Control::Pong),
            (Who::App(_), Control::AskPage) if conn.from == Place::Here => match self.page() {
                Ok(address) => self.say(id, &Control::Page { address }),
                Err(error) => self.refuse(id, Refusal::Mistake, &format!("{error:#}")),
            },
            (Who::App(_), Control::AskIcon { panel }) => {
                if let Some(found) = self.panels.iter().find(|p| p.panel.info.id == panel) {
                    self.say(id, &Control::Icon { panel, data: BASE64.encode(&found.panel.icon) });
                }
            }
            // Its panel stopped at the same moment
            (Who::App(_), Control::CloseView { .. }) => {}
            _ => self.refuse(id, Refusal::Mistake, "That message doesn't belong here."),
        }
    }

    /// Lets an app in: a new one, or the one with the key `again`, back with the views it had.
    fn welcome(&mut self, id: ConnId, again: &str) -> Result<()> {
        let back = self.apps.iter().find(|(_, app)| same(&app.key, again)).map(|(id, _)| *id);
        // Its broken connection may not have been noticed here yet
        if let Some(old) = back.and_then(|app| self.apps[&app].conn) {
            self.conns.remove(&old);
        }
        let app = back.unwrap_or(self.next_app);
        if back.is_none() {
            self.next_app += 1;
            self.apps.insert(app, App { conn: None, key: random()?, away: 0, lost: Vec::new() });
        }
        let known = self.apps.get_mut(&app).context("it was just here")?;
        known.conn = Some(id);
        let (key, lost) = (known.key.clone(), std::mem::take(&mut known.lost));
        if let Some(conn) = self.conns.get_mut(&id) {
            conn.who = Who::App(app);
        }
        self.say(id, &Control::Welcome { computer: self.computer.clone(), version: env!("CARGO_PKG_VERSION").into(), views: app * VIEWS_PER_APP, key });
        self.say(id, &Control::Panels { panels: self.panels.iter().map(|p| p.panel.info.clone()).collect() });
        for (view, why) in lost {
            self.say(id, &Control::ViewLost { view, why });
        }
        for (view, open) in self.views.iter().filter(|(_, view)| view.app == app) {
            if let Some(panel) = self.conn_of(open.panel) {
                self.say(panel, &open.open(*view));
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

    /// Hands a view's frame to its other side, without looking inside.
    fn pass_on(&self, from: ConnId, frame: Frame) {
        // One for a view that has just closed has nowhere to go
        let (Some(conn), Some(view)) = (self.conns.get(&from), self.views.get(&frame.view)) else { return };
        let to = match conn.who {
            Who::App(app) if view.app == app => self.conn_of(view.panel),
            Who::Panel(panel) if view.panel == panel => self.apps.get(&view.app).and_then(|app| app.conn),
            _ => None,
        };
        if let Some(to) = to.and_then(|id| self.conns.get(&id)) {
            to.sender.send(frame);
        }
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
        let opened = View { app, panel, lang };
        if let Some(conn) = self.conn_of(panel) {
            self.say(conn, &opened.open(view));
        }
        self.views.insert(view, opened);
    }

    fn close_view(&mut self, id: u64) {
        let Some(view) = self.views.remove(&id) else { return };
        if let Some(conn) = self.conn_of(view.panel) {
            self.say(conn, &Control::CloseView { view: id });
        }
    }

    fn start(&mut self, index: usize) -> Result<()> {
        let token = random()?;
        while self.programs.try_join_next().is_some() {}
        let running = &mut self.panels[index];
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
        let lost: Vec<(u64, AppId)> = self.views.extract_if(|_, view| view.panel == panel).map(|(id, view)| (id, view.app)).collect();
        for (view, app) in lost {
            let Some(app) = self.apps.get_mut(&app) else { continue };
            match app.conn {
                Some(conn) => self.say(conn, &Control::ViewLost { view, why: why.clone() }),
                None => app.lost.push((view, why.clone())),
            }
        }
    }

    fn on_closed(&mut self, id: ConnId) {
        let Some(conn) = self.conns.remove(&id) else { return };
        match conn.who {
            // On this computer it has ended. From elsewhere, its connection may just have broken
            Who::App(app) if conn.from == Place::Here || !self.views.values().any(|view| view.app == app) => self.forget(app),
            Who::App(app) => {
                let Some(gone) = self.apps.get_mut(&app) else { return };
                gone.conn = None;
                gone.away += 1;
                let away = gone.away;
                self.after(AWAY, Event::Forgotten(app, away));
            }
            Who::Panel(panel) => self.lose_panel(panel, "stopped."),
            Who::Unknown => {}
        }
    }

    fn forget(&mut self, app: AppId) {
        self.apps.remove(&app);
        let open: Vec<u64> = self.views.iter().filter(|(_, view)| view.app == app).map(|(id, _)| *id).collect();
        open.into_iter().for_each(|view| self.close_view(view));
        self.apps_changed();
    }

    fn apps_changed(&mut self) {
        self.app_changes += 1;
        if self.with_app && self.apps.is_empty() {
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

/// Text nobody can guess.
fn random() -> Result<String> {
    let mut random = [0; 24];
    getrandom::fill(&mut random)?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Whether two secrets are the same, in the time it takes whatever they are. An empty one never is.
fn same(a: &str, b: &str) -> bool {
    !a.is_empty() && a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |differs, (a, b)| differs | (a ^ b)) == 0
}
