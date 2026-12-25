//! This computer's tabs and shells, for its own windows and for the Terminals of other computers.
use std::{
    collections::HashMap,
    env,
    fmt::Display,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use paper::{
    ViewMessage,
    everywhere::Watcher,
    keep::{Found, Heard, Kept, Tell},
    panel::Panel,
    problem::Problem,
    store,
};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedSender;

use crate::{
    WORDS,
    marks::Mark,
    now,
    saved::{self, Runs},
    session::{self, News, Session},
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
    /// What's said inside a terminal is in the language of whoever opened one last.
    pub lang: String,
    /// The events that happened and nobody was told of yet.
    pub happened: Vec<(&'static str, Value)>,
    news: UnboundedSender<News>,
    pub runs: Runs,
}

impl Own {
    pub async fn load(data: PathBuf, news: UnboundedSender<News>, ran: UnboundedSender<saved::News>, panel: &mut Panel) -> Result<Self> {
        let (tabs, unreadable) = match Tabs::load(&data.join("tabs.json")) {
            Ok(tabs) => (tabs, None),
            Err(error) => (Tabs::default(), Some(error.to_string())),
        };
        let runs = Runs::load(&data, ran, panel).await?;
        let (offered, live, happened) = (shell::offered(), HashMap::new(), Vec::new());
        let mut own = Self { data, offered, tabs, unreadable, live, lang: "en".into(), happened, news, runs };
        let sessions: Vec<String> = own.tabs.list.iter().flat_map(Tab::sessions).map(|session| session.id.clone()).collect();
        for id in sessions {
            own.add_session(id.clone());
            own.go_on(panel, &id).await;
        }
        // One whose tab closed just before this panel stopped
        if own.unreadable.is_none() {
            for id in Kept::names()?.iter().filter(|id| !own.live.contains_key(*id) && !id.starts_with(saved::RUN)) {
                if let Found::Runs(kept, _) = Kept::find(id).await? {
                    session::end(&kept);
                }
            }
        }
        Ok(own)
    }

    /// Goes on with the shell a session had when this panel last ran.
    async fn go_on(&mut self, panel: &Panel, id: &str) {
        let Some(live) = self.live.get_mut(id) else { return };
        match live.go_on().await {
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
            runs: self.runs.all(),
        }
    }

    /// It's gone, or knows nothing anymore of what it showed.
    pub fn unwatch(&mut self, gone: impl Fn(Watcher) -> bool) {
        self.live.values_mut().for_each(|live| live.unwatch(&gone));
    }

    /// What whoever shows a terminal said about it. True when something about the tabs is different.
    pub fn hear(&mut self, panel: &Panel, id: &str, at: Watcher, message: ViewMessage) -> bool {
        let Some(live) = self.live.get_mut(id) else { return false };
        match message {
            ViewMessage::Resize { cols, rows, .. } => {
                live.resize(panel, cols, rows);
                if !live.is_watched_by(at) {
                    live.watch(panel, at);
                    // Its shell starts when it's first seen
                    if !live.has_shell() && live.is_new() {
                        self.start(panel, id);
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
    pub fn typed(&mut self, panel: &Panel, id: &str, bytes: &[u8]) -> bool {
        let Some(live) = self.live.get_mut(id) else { return false };
        if !live.has_shell() {
            self.start(panel, id);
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
        let (News::Heard(id, _) | News::Soon(id) | News::Stalled(id)) = &news;
        let id = id.clone();
        let Some(live) = self.live.get_mut(&id) else { return false };
        match news {
            News::Heard(_, Heard::Printed(bytes)) => {
                let was = live.live.busy;
                let marks = live.printed(panel, &bytes);
                let changed = !was || !marks.is_empty();
                let mut ended = Vec::new();
                for mark in &marks {
                    if let Mark::Ended(code) = mark {
                        ended.push((live.live.doing.command.clone(), *code));
                    }
                    live.hear(mark);
                }
                let folder = marks.into_iter().rev().find_map(|mark| if let Mark::Folder(folder) = mark { Some(folder) } else { None });
                if let Some(folder) = folder {
                    self.moved(panel, &id, folder);
                }
                // One without a command is a line that was left empty
                for (command, code) in ended.into_iter().filter_map(|(command, code)| Some((command?, code))) {
                    let how =
                        json!({ "tab": self.tab_of(&id), "command": command, "succeeded": code == 0, "exit-code": code, "result": format!("Exit {code}") });
                    self.happened.push(("command-finished", how));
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
                let how = json!({ "tab": self.tab_of(&id), "succeeded": code == 0, "exit-code": code, "result": format!("Exit {code}") });
                self.happened.push(("terminal-exit", how));
                self.on_ended(panel, &id, &stopped(&why, &self.say("screen.startNew", &[])));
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

    /// The tab that a session is in.
    fn tab_of(&self, session: &str) -> &str {
        self.tabs.list.iter().find(|tab| tab.sessions().any(|own| own.id == session)).map_or("", Tab::id)
    }

    pub fn session(&self, id: &str) -> Option<&Session> {
        self.live.get(id)
    }

    /// Types this into it, once it has a shell.
    pub fn write(&mut self, panel: &Panel, id: &str, text: &str) {
        if self.live.get(id).is_some_and(|live| !live.has_shell()) {
            self.start(panel, id);
        }
        if let Some(live) = self.live.get_mut(id) {
            live.write(text.as_bytes());
            live.stir();
        }
    }

    fn moved(&mut self, panel: &Panel, id: &str, folder: String) {
        if let Some(session) = self.tabs.session_mut(id)
            && session.cwd.as_ref() != Some(&folder)
        {
            session.cwd = Some(folder);
            self.save_quietly(panel);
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
        self.on_ended(panel, id, &stopped(&why, &self.say("screen.pressToRetry", &[])));
    }

    /// Does what a window asked for, here or on another computer.
    pub fn apply(&mut self, panel: &Panel, change: Change) -> Result<()> {
        match change {
            Change::Open { id, label, shell, beside, folder } => {
                self.new_session(&id)?;
                let cwd = folder.or_else(|| self.tabs.session_mut(&beside?)?.cwd.clone());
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
            Change::Run { id } => {
                let all = saved::list(panel);
                let saved = all.iter().find(|own| own.id == id).ok_or_else(|| Problem::new(&WORDS, "notFound").with("id", &id));
                saved.and_then(|saved| self.runs.start(saved)).map_err(|why| anyhow!(why.say(&self.lang)))?;
            }
        }
        Ok(())
    }

    /// Remembers the tab that a new window opens on. True when it's another one.
    pub fn shown(&mut self, panel: &Panel, tab: &str) -> bool {
        let changed = self.tabs.active_tab_id != tab;
        if changed {
            self.tabs.active_tab_id = tab.into();
            self.save_quietly(panel);
        }
        changed
    }

    /// Saves where the next window begins, which isn't worth a word in those that are open.
    fn save_quietly(&self, panel: &Panel) {
        match self.save() {
            Ok(()) => panel.reports().fixed("last-tab"),
            Err(error) => {
                let why = Problem::new(&WORDS, "lastTabWhy").with("error", format!("{error:#}"));
                panel.reports().wrong("last-tab", &Problem::new(&WORDS, "lastTab"), &why);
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
        self.live.insert(id.clone(), Session::new(id, self.news.clone()));
    }
}

/// Why a shell has stopped, and what brings it back.
fn stopped(why: &str, then: &str) -> String {
    format!("\r\n\x1b[31m{why}\x1b[0m\r\n{then}\r\n")
}

fn dim(text: impl Display) -> String {
    format!("\x1b[2m{text}\x1b[0m")
}

/// Tabs that nobody has moved are in the order they were made, which v0.5 reads from their IDs.
pub fn new_id(kind: &str) -> Result<String> {
    let mut random = [0; 4];
    getrandom::fill(&mut random)?;
    Ok(format!("{kind}_{}_{:08x}", now(), u32::from_le_bytes(random)))
}
