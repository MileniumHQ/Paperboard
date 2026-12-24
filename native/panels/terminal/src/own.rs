//! This computer's tabs and shells, for its own windows and for the Terminals of other computers.
use std::{
    collections::{BTreeMap, HashMap},
    env,
    fmt::Display,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail, ensure};
use paper::{
    ViewMessage,
    keep::{Heard, Kept, Tell},
    panel::Panel,
    store,
};
use tokio::sync::mpsc::UnboundedSender;

use crate::{
    WORDS,
    marks::Mark,
    session::{self, News, Session, Watcher},
    shell::{self, Offered},
    tabs::{self, Split, Tab, Tabs},
    words::{Change, Part, State},
};

pub struct Own {
    data: PathBuf,
    offered: Vec<Offered>,
    pub tabs: Tabs,
    /// Why `tabs.json` can't be read. Nothing opens then, and nothing is written over it.
    unreadable: Option<String>,
    /// By session ID: every one there is has one.
    live: HashMap<String, Session>,
    /// The Terminals of other computers, by line, and which session each of their streams is.
    pub callers: HashMap<u64, HashMap<u32, String>>,
    /// What's said inside a terminal is in the language of whoever opened one last.
    pub lang: String,
    news: UnboundedSender<News>,
}

impl Own {
    pub async fn load(data: PathBuf, news: UnboundedSender<News>, panel: &Panel) -> Result<Self> {
        let (tabs, unreadable) = match Tabs::load(&data.join("tabs.json")) {
            Ok(tabs) => (tabs, None),
            Err(error) => (Tabs::default(), Some(error.to_string())),
        };
        let mut own = Self { data, offered: shell::offered(), tabs, unreadable, live: HashMap::new(), callers: HashMap::new(), lang: "en".into(), news };
        let sessions: Vec<String> = own.tabs.list.iter().flat_map(Tab::sessions).map(|session| session.id.clone()).collect();
        for id in sessions {
            own.add_session(id.clone());
            own.go_on(panel, &id).await;
        }
        // One whose tab closed just before this panel stopped
        if own.unreadable.is_none() {
            for id in Kept::names()?.iter().filter(|id| !own.live.contains_key(*id)) {
                if let Some((kept, _)) = Kept::find(id).await? {
                    session::end(&kept);
                }
            }
        }
        Ok(own)
    }

    /// Goes on with the shell a session had when this panel last ran.
    async fn go_on(&mut self, panel: &Panel, id: &str) {
        let Some(live) = self.live.get_mut(id) else { return };
        match live.go_on(id).await {
            Ok(Some(folder)) => {
                if let Some(session) = self.tabs.session_mut(id) {
                    session.cwd = Some(folder);
                }
            }
            Ok(None) => {}
            Err(error) => self.on_failed(panel, id, &format!("{error:#}")),
        }
    }

    /// What there is, for every window everywhere.
    pub fn state(&self) -> State {
        State {
            tabs: self.tabs.list.clone(),
            live: self.live.iter().map(|(id, session)| (id.clone(), session.live.clone())).collect(),
            offered: self.offered.clone(),
            home: env::home_dir().unwrap_or_default().to_string_lossy().into(),
            unreadable: self.unreadable.clone(),
        }
    }

    pub fn streams(&self) -> BTreeMap<String, u32> {
        self.live.iter().map(|(id, session)| (id.clone(), session.stream)).collect()
    }

    /// The session that a window, or another computer, knows by this stream.
    fn id_of(&self, (view, stream): Watcher) -> Option<String> {
        match self.callers.get(&view) {
            Some(streams) => streams.get(&stream).cloned(),
            None => self.live.iter().find(|(_, live)| live.stream == stream).map(|(id, _)| id.clone()),
        }
    }

    /// It's gone, or knows nothing anymore of what it showed.
    pub fn unwatch(&mut self, gone: impl Fn(Watcher) -> bool) {
        self.live.values_mut().for_each(|live| live.unwatch(&gone));
    }

    /// What a window said about one of its terminals. True when something about the tabs is different.
    pub fn hear(&mut self, panel: &Panel, view: u64, message: ViewMessage) -> bool {
        let (ViewMessage::Resize { stream, .. } | ViewMessage::Drawn { stream, .. } | ViewMessage::Answer { stream, .. }) = message else { return false };
        let at = (view, stream);
        let Some(id) = self.id_of(at) else { return false };
        let Some(live) = self.live.get_mut(&id) else { return false };
        match message {
            ViewMessage::Resize { cols, rows, .. } => {
                live.resize(panel, cols, rows);
                if !live.is_watched_by(at) {
                    live.watch(panel, at);
                    // Its shell starts when it's first seen
                    if !live.has_shell() && live.is_new() {
                        self.start(panel, &id);
                        return true;
                    }
                }
            }
            ViewMessage::Drawn { bytes, .. } => live.drawn(panel, at, bytes),
            ViewMessage::Answer { text, .. } if live.answers(at) => live.write(text.as_bytes()),
            _ => {}
        }
        false
    }

    /// True when something about the tabs is different.
    pub fn typed(&mut self, panel: &Panel, at: Watcher, bytes: &[u8]) -> bool {
        let Some(id) = self.id_of(at) else { return false };
        let Some(live) = self.live.get_mut(&id) else { return false };
        if !live.has_shell() {
            self.start(panel, &id);
            return true;
        }
        let was = live.live.busy;
        live.write(bytes);
        live.stir();
        !was
    }

    fn start(&mut self, panel: &Panel, id: &str) {
        let mut note = String::new();
        let Some(session) = self.tabs.session_mut(id) else { return };
        if let Some(gone) = session.cwd.take_if(|folder| !Path::new(folder).is_dir()) {
            note = dim(WORDS.get(&self.lang, "service.folderGone", &[("folder", &gone)])) + "\r\n";
        }
        let session = session.clone();
        let Some(live) = self.live.get_mut(id) else { return };
        if let Err(error) = live.start(panel, &session, &note, &self.data.join("shell")) {
            self.on_failed(panel, id, &format!("{error:#}"));
        }
    }

    /// True when something about the tabs is different.
    pub fn on_news(&mut self, panel: &Panel, news: News) -> bool {
        let (News::Heard(stream, _) | News::Soon(stream) | News::Stalled(stream)) = news;
        let Some((id, live)) = self.live.iter_mut().find(|(_, live)| live.stream == stream) else { return false };
        let id = id.clone();
        match news {
            News::Heard(_, Heard::Printed(bytes)) => {
                let was = live.live.busy;
                let marks = live.printed(panel, &bytes);
                let changed = !was || !marks.is_empty();
                marks.iter().for_each(|mark| live.hear(mark));
                let folder = marks.into_iter().rev().find_map(|mark| if let Mark::Folder(folder) = mark { Some(folder) } else { None });
                if let Some(folder) = folder {
                    self.moved(&id, folder);
                }
                changed
            }
            News::Heard(_, Heard::Told(Tell::Program { name })) => {
                live.live.program = name;
                true
            }
            News::Heard(_, Heard::Told(Tell::Ended { code })) => {
                let why = match code {
                    0 => self.say("screen.exited", &[]),
                    code => self.say("screen.exitedWithCode", &[("code", &code)]),
                };
                self.on_ended(panel, &id, &format!("\r\n{} {}", dim(why), dim(self.say("screen.startNew", &[]))));
                true
            }
            News::Heard(_, Heard::Failed(error)) => {
                self.on_failed(panel, &id, &error);
                true
            }
            News::Heard(_, Heard::Told(Tell::Past { .. } | Tell::Now { .. })) => false,
            News::Soon(_) => {
                live.soon();
                !live.live.busy
            }
            News::Stalled(_) => {
                live.stalled();
                false
            }
        }
    }

    fn moved(&mut self, id: &str, folder: String) {
        if let Some(session) = self.tabs.session_mut(id)
            && session.cwd.as_ref() != Some(&folder)
        {
            session.cwd = Some(folder);
            // Only where the next shell starts is lost, so it isn't worth a word in every window
            if let Err(error) = self.save() {
                eprintln!("a shell's folder wasn't saved: {error}");
            }
        }
    }

    fn say(&self, key: &str, with: &[(&str, &dyn Display)]) -> String {
        WORDS.get(&self.lang, key, with)
    }

    fn on_ended(&mut self, panel: &Panel, id: &str, note: &str) {
        if let Some(live) = self.live.get_mut(id) {
            live.ended(panel, note);
        }
    }

    fn on_failed(&mut self, panel: &Panel, id: &str, error: &str) {
        eprintln!("a shell failed: {error}");
        let why = self.say("screen.openFailed", &[("error", &error)]);
        self.on_ended(panel, id, &format!("{}\r\n{}", dim(why), dim(self.say("screen.pressToRetry", &[]))));
    }

    /// Does what a window asked for, here or on another computer.
    pub fn apply(&mut self, panel: &Panel, change: Change) -> Result<()> {
        match change {
            Change::Open { id, label, shell, beside } => {
                self.new_session(&id)?;
                let cwd = beside.and_then(|id| self.tabs.session_mut(&id)?.cwd.clone());
                let first = tabs::Session { id: id.clone(), shell, cwd };
                self.change(|tabs| {
                    tabs.list.push(Tab { first, label, named: Some(false), split: None });
                    Ok(())
                })?;
                self.add_session(id);
            }
            Change::Split { tab, id, direction } => {
                self.new_session(&id)?;
                self.change(|tabs| {
                    let tab = tabs.get_mut(&tab).context("it has closed")?;
                    ensure!(tab.split.is_none(), "it's already split");
                    tab.split = Some(Split { direction, session: tabs::Session { id: id.clone(), ..tab.first.clone() } });
                    Ok(())
                })?;
                self.add_session(id);
            }
            Change::Rename { tab, name } => self.change(|tabs| {
                let tab = tabs.get_mut(&tab).context("it has closed")?;
                tab.label = name;
                tab.named = Some(true);
                Ok(())
            })?,
            Change::Close { tab, part } => {
                let closing: Vec<String> = self.tabs.get(&tab).context("it has closed")?.sessions().map(|session| session.id.clone()).collect();
                self.change(|tabs| {
                    match part {
                        Part::Tab => tabs.list.retain(|own| own.id() != tab),
                        Part::Second => tabs.list.iter_mut().filter(|own| own.id() == tab).for_each(|own| own.split = None),
                    }
                    Ok(())
                })?;
                for id in closing.iter().skip(usize::from(part == Part::Second)) {
                    if let Some(live) = self.live.remove(id) {
                        live.close(panel);
                    }
                }
            }
        }
        Ok(())
    }

    /// Remembers the tab that a new window opens on.
    pub fn shown(&mut self, tab: &str) {
        if self.tabs.active_tab_id != tab {
            self.tabs.active_tab_id = tab.into();
            // Not worth interrupting anyone: the next window opens on another tab
            if let Err(error) = self.save() {
                eprintln!("the tab last shown wasn't saved: {error}");
            }
        }
    }

    /// Changes the tabs once the change is saved, so nobody sees what a restart would lose.
    pub fn change(&mut self, change: impl FnOnce(&mut Tabs) -> Result<()>) -> Result<()> {
        let before = self.tabs.clone();
        let changed = change(&mut self.tabs).and_then(|()| self.save());
        if changed.is_err() {
            self.tabs = before;
        }
        changed
    }

    fn save(&self) -> Result<()> {
        if let Some(error) = &self.unreadable {
            bail!("{error}");
        }
        Ok(store::save(&self.data.join("tabs.json"), &self.tabs)?)
    }

    /// An ID also names files, and it can be another computer that made it up.
    fn new_session(&self, id: &str) -> Result<()> {
        let fits = id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
        ensure!(fits && !id.is_empty() && !self.live.contains_key(id), "{id:?} isn't a new session's ID");
        Ok(())
    }

    fn add_session(&mut self, id: String) {
        self.live.insert(id, Session::new(self.news.clone()));
    }
}

fn dim(text: impl Display) -> String {
    format!("\x1b[2m{text}\x1b[0m")
}

/// Tabs that nobody has moved are in the order they were made, which v0.5 reads from their IDs.
pub fn new_id(kind: &str) -> Result<String> {
    let mut random = [0; 4];
    getrandom::fill(&mut random)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    Ok(format!("{kind}_{now}_{:08x}", u32::from_le_bytes(random)))
}
