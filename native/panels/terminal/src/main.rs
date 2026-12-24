//! The Terminal panel: tabs of shells, the same in every window.
mod marks;
mod session;
mod shell;
mod tabs;
mod window;

use std::{
    collections::HashMap,
    env,
    fmt::Display,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::LazyLock,
};

use anyhow::{Context, Result, bail};
use paper::{
    LoaderStatus, ToastVariant, ViewMessage,
    keep::{Heard, Kept, Tell},
    lang::Strings,
    panel::{Event, Panel},
    store, strings,
};
use serde_json::Value;
use tokio::sync::mpsc;

use crate::{
    marks::Mark,
    session::{News, Session},
    shell::Offered,
    tabs::{Beside, Layout, Split, Tab, Tabs},
    window::{Act, Dialog, Missed, Part, Window},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

struct Terminal {
    panel: Panel,
    data: PathBuf,
    offered: Vec<Offered>,
    tabs: Tabs,
    /// Why `tabs.json` can't be read. Nothing opens then, and nothing is written over it.
    unreadable: Option<String>,
    /// By session ID: every one there is has one.
    live: HashMap<String, Session>,
    windows: HashMap<u64, Window>,
    next_stream: u32,
    news: mpsc::UnboundedSender<News>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    let (news, mut heard) = mpsc::unbounded_channel();
    let panel = Panel::connect().await?;
    let data = Panel::data();
    let (tabs, unreadable) = match Tabs::load(&data.join("tabs.json")) {
        Ok(tabs) => (tabs, None),
        Err(error) => (Tabs::default(), Some(error.to_string())),
    };
    let mut terminal =
        Terminal { panel, data, offered: shell::offered(), tabs, unreadable, live: HashMap::new(), windows: HashMap::new(), next_stream: 1, news };
    let sessions: Vec<String> = terminal.tabs.list.iter().flat_map(Tab::sessions).map(|session| session.id.clone()).collect();
    for id in sessions {
        terminal.add_session(id.clone());
        terminal.go_on(&id).await;
    }
    // One whose tab closed just before this panel stopped
    if terminal.unreadable.is_none() {
        for id in Kept::names()?.iter().filter(|id| !terminal.live.contains_key(*id)) {
            if let Some((kept, _)) = Kept::find(id).await? {
                session::end(&kept);
            }
        }
    }
    loop {
        tokio::select! {
            event = terminal.panel.next() => match event {
                Some(event) => terminal.on_event(event),
                None => break,
            },
            Some(news) = heard.recv() => terminal.on_news(news),
        }
    }
    // The shells go on, for this panel's next start
    Ok(())
}

impl Terminal {
    fn on_event(&mut self, event: Event) {
        match event {
            Event::Opened { view, .. } if self.windows.contains_key(&view) => {
                self.live.values_mut().for_each(|live| live.unwatch(view));
                self.draw();
            }
            Event::Opened { view, lang } => {
                self.windows.insert(view, Window { lang, tab: self.tabs.active_tab_id.clone(), ..Default::default() });
                if self.tabs.list.is_empty() && self.unreadable.is_none() {
                    self.attempt(view, "errors.openTab", |own| own.open_tab(view, None));
                } else {
                    let first = self.tabs.get(&self.tabs.active_tab_id).or(self.tabs.list.first()).map(|tab| tab.id().to_string());
                    first.into_iter().for_each(|tab| self.show_tab(view, tab));
                }
                self.draw();
            }
            Event::Closed { view } => {
                self.windows.remove(&view);
                self.live.values_mut().for_each(|live| live.unwatch(view));
            }
            Event::Stream { view, stream, bytes } => {
                if let Some(id) = self.id_of(stream) {
                    self.type_into(view, &id, bytes);
                }
            }
            Event::Said { view, message } => match *message {
                ViewMessage::Act { on, value } => match on.read() {
                    Ok(act) => {
                        self.act(view, act, value);
                        self.draw();
                    }
                    Err(error) => eprintln!("not something to do here: {error}"),
                },
                ViewMessage::Resize { stream, cols, rows } => self.on_resize(view, stream, cols, rows),
                ViewMessage::Drawn { stream, bytes } => {
                    if let Some(id) = self.id_of(stream)
                        && let Some(live) = self.live.get_mut(&id)
                    {
                        live.drawn(&self.panel, view, bytes);
                    }
                }
                ViewMessage::Answer { stream, text } => {
                    if let Some(live) = self.live.values().find(|live| live.stream == stream && live.answers(view)) {
                        live.write(text.as_bytes());
                    }
                }
                ViewMessage::Show { .. } | ViewMessage::Toast { .. } | ViewMessage::Copy { .. } | ViewMessage::Screen { .. } => {}
            },
        }
    }

    fn on_news(&mut self, news: News) {
        let (News::Heard(stream, _) | News::Soon(stream) | News::Stalled(stream)) = news;
        let Some(id) = self.id_of(stream) else { return };
        let Some(live) = self.live.get_mut(&id) else { return };
        match news {
            News::Heard(_, Heard::Printed(bytes)) => {
                let marks = live.printed(&self.panel, &bytes);
                let mut changed = self.miss(&id, |missed| !std::mem::replace(&mut missed.busy, true));
                for mark in marks {
                    changed |= self.on_mark(&id, mark);
                }
                if changed {
                    self.draw();
                }
            }
            News::Heard(_, Heard::Told(Tell::Program { name })) => {
                live.program = name;
                self.draw();
            }
            News::Heard(_, Heard::Told(Tell::Ended { code })) => {
                let why = match code {
                    0 => self.say("screen.exited", &[]),
                    code => self.say("screen.exitedWithCode", &[("code", &code)]),
                };
                self.on_ended(&id, &format!("\r\n{} {}", dim(why), dim(self.say("screen.startNew", &[]))));
            }
            News::Heard(_, Heard::Failed(error)) => self.on_failed(&id, &error),
            News::Heard(_, Heard::Told(Tell::Past { .. } | Tell::Now { .. })) => {}
            News::Soon(_) => {
                if !live.soon() && self.miss(&id, |missed| std::mem::replace(&mut missed.busy, false)) {
                    self.draw();
                }
            }
            News::Stalled(_) => live.stalled(),
        }
    }

    /// Words inside a terminal, which every window shows: they're in the language of one.
    fn say(&self, key: &str, with: &[(&str, &dyn Display)]) -> String {
        WORDS.get(self.windows.values().next().map_or("en", |window| &window.lang), key, with)
    }

    fn on_ended(&mut self, id: &str, note: &str) {
        if let Some(live) = self.live.get_mut(id) {
            live.ended(&self.panel, note);
        }
        self.draw();
    }

    fn on_failed(&mut self, id: &str, error: &str) {
        eprintln!("a shell failed: {error}");
        let why = self.say("screen.openFailed", &[("error", &error)]);
        self.on_ended(id, &format!("{}\r\n{}", dim(why), dim(self.say("screen.pressToRetry", &[]))));
    }

    /// Goes on with the shell a session had when this panel last ran.
    async fn go_on(&mut self, id: &str) {
        let Some(live) = self.live.get_mut(id) else { return };
        match live.go_on(id).await {
            Ok(Some(folder)) => {
                if let Some(session) = self.tabs.session_mut(id) {
                    session.cwd = Some(folder);
                }
            }
            Ok(None) => {}
            Err(error) => self.on_failed(id, &format!("{error:#}")),
        }
    }

    /// True when a window has to show it.
    fn on_mark(&mut self, id: &str, mark: Mark) -> bool {
        let Some(live) = self.live.get_mut(id) else { return false };
        let changed = live.hear(&mark);
        match mark {
            Mark::Prompt | Mark::Started(_) => return changed,
            Mark::Ended { failed } => {
                if changed {
                    let how = if failed { LoaderStatus::Error } else { LoaderStatus::Success };
                    return self.miss(id, |missed| missed.ended.replace(how) != Some(how));
                }
            }
            Mark::Bell => return self.miss(id, |missed| !std::mem::replace(&mut missed.rang, true)),
            Mark::Folder(folder) => {
                if let Some(session) = self.tabs.session_mut(id)
                    && session.cwd.as_ref() != Some(&folder)
                {
                    session.cwd = Some(folder);
                    // Only where the next shell starts is lost, so it isn't worth a word in every window
                    if let Err(error) = self.save() {
                        eprintln!("a shell's folder wasn't saved: {error}");
                    }
                    return true;
                }
            }
        }
        false
    }

    /// Notes something in every window that isn't showing the session's tab. True when one took it as news.
    fn miss(&mut self, session: &str, mut note: impl FnMut(&mut Missed) -> bool) -> bool {
        let Some(tab) = self.tabs.of(session).map(Tab::id) else { return false };
        let mut news = false;
        for window in self.windows.values_mut().filter(|window| window.tab != tab) {
            news |= note(window.missed.entry(tab.into()).or_default());
        }
        news
    }

    fn act(&mut self, view: u64, act: Act, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        // Whatever is chosen in a menu closes it
        window.menu = None;
        match act {
            Act::Choose => {
                let session = value.as_str().unwrap_or_default();
                if let Some(tab) = self.tabs.of(session) {
                    let (id, second) = (tab.id().to_string(), tab.id() != session);
                    self.focus(view, &id, second);
                    self.show_tab(view, id);
                }
            }
            Act::Focused(session) => {
                if let Some(tab) = self.tabs.of(&session) {
                    let (id, second) = (tab.id().to_string(), tab.id() != session);
                    self.focus(view, &id, second);
                }
            }
            Act::Reorder => {
                let order: Vec<String> = serde_json::from_value(value).unwrap_or_default();
                self.attempt(view, "errors.saveOrder", |own| {
                    own.change(|tabs| {
                        tabs.list.sort_by_key(|tab| order.iter().position(|id| id == tab.id()).unwrap_or(usize::MAX));
                        Ok(())
                    })
                });
            }
            Act::New(shell) => self.attempt(view, "errors.openTab", |own| own.open_tab(view, shell)),
            Act::ToggleLayout => self.attempt(view, "errors.saveLayout", |own| {
                own.change(|tabs| {
                    tabs.layout = if tabs.layout == Layout::Vertical { Layout::Horizontal } else { Layout::Vertical };
                    Ok(())
                })
            }),
            Act::Menu(menu) => window.menu = Some(menu),
            Act::CloseMenu => {}
            Act::Split(tab, beside) => self.attempt(view, "errors.split", |own| own.split(view, &tab, beside)),
            Act::Rename(tab) => {
                let window = &self.windows[&view];
                let Some(found) = self.tabs.get(&tab) else { return };
                let name = if found.named == Some(true) { found.label.clone() } else { window.title(self, found) };
                self.dialog(view, Some(Dialog::Rename { tab, name }));
            }
            Act::RenameTyped => {
                if let Some(Dialog::Rename { name, .. }) = &mut window.dialog {
                    *name = value.as_str().unwrap_or_default().into();
                }
            }
            Act::RenameSave => {
                let Some(Dialog::Rename { tab, name }) = &window.dialog else { return };
                let (tab, name) = (tab.clone(), name.trim().to_string());
                if !name.is_empty() {
                    self.attempt(view, "errors.renameTab", |own| {
                        own.change(|tabs| {
                            let tab = tabs.get_mut(&tab).context("it has closed")?;
                            tab.label = name;
                            tab.named = Some(true);
                            Ok(())
                        })?;
                        own.dialog(view, None);
                        Ok(())
                    });
                }
            }
            Act::Close(id, part) => {
                let Some(tab) = self.tabs.get(&id) else { return };
                let closing = tab.sessions().skip(if part == Part::Second { 1 } else { 0 });
                let running = |live: &Session| live.doing.command.as_ref().map(|line| if line.is_empty() { live.program.clone() } else { line.clone() });
                let commands: Vec<String> = closing.filter_map(|session| self.live.get(&session.id).and_then(running)).collect();
                if commands.is_empty() {
                    self.close(view, &id, part);
                } else {
                    self.dialog(view, Some(Dialog::Close { tab: id, part, commands }));
                }
            }
            Act::CloseSure => {
                if let Some(Dialog::Close { tab, part, .. }) = window.dialog.take() {
                    self.close(view, &tab, part);
                }
            }
            Act::CloseDialog => window.dialog = None,
        }
    }

    fn dialog(&mut self, view: u64, dialog: Option<Dialog>) {
        if let Some(window) = self.windows.get_mut(&view) {
            window.dialog = dialog;
        }
    }

    fn focus(&mut self, view: u64, tab: &str, second: bool) {
        if let Some(window) = self.windows.get_mut(&view) {
            if second {
                window.second.insert(tab.into())
            } else {
                window.second.remove(tab)
            };
        }
    }

    /// Shows a tab in one window. It's also what the next window opens on.
    fn show_tab(&mut self, view: u64, tab: String) {
        if let Some(window) = self.windows.get_mut(&view) {
            window.missed.remove(&tab);
            window.tab.clone_from(&tab);
        }
        if self.tabs.active_tab_id != tab {
            self.tabs.active_tab_id = tab;
            // Not worth interrupting anyone: the next window opens on another tab
            if let Err(error) = self.save() {
                eprintln!("the tab last shown wasn't saved: {error}");
            }
        }
    }

    fn open_tab(&mut self, view: u64, shell: Option<String>) -> Result<()> {
        let id = new_id("tab")?;
        let window = &self.windows[&view];
        // It opens in the folder you are in
        let cwd = self.tabs.get(&window.tab).and_then(|tab| window.session(tab).cwd.clone());
        let label = WORDS.get(&window.lang, "tabs.defaultName", &[("number", &(self.tabs.list.len() + 1))]);
        let first = tabs::Session { id: id.clone(), shell, cwd };
        self.change(|tabs| {
            tabs.list.push(Tab { first, label, named: Some(false), split: None });
            Ok(())
        })?;
        self.add_session(id.clone());
        self.show_tab(view, id);
        Ok(())
    }

    fn split(&mut self, view: u64, tab: &str, direction: Beside) -> Result<()> {
        let id = new_id("pane")?;
        self.change(|tabs| {
            let tab = tabs.get_mut(tab).context("it has closed")?;
            if tab.split.is_none() {
                tab.split = Some(Split { direction, session: tabs::Session { id: id.clone(), ..tab.first.clone() } });
            }
            Ok(())
        })?;
        if self.tabs.of(&id).is_some() {
            self.add_session(id);
        }
        self.focus(view, tab, true);
        self.show_tab(view, tab.into());
        Ok(())
    }

    fn close(&mut self, view: u64, tab: &str, part: Part) {
        self.attempt(view, if part == Part::Tab { "errors.closeTab" } else { "errors.closeSplit" }, |own| {
            let place = own.tabs.list.iter().position(|own| own.id() == tab).context("it has closed")?;
            let closing: Vec<String> =
                own.tabs.list[place].sessions().skip(if part == Part::Second { 1 } else { 0 }).map(|session| session.id.clone()).collect();
            own.change(|tabs| {
                match part {
                    Part::Tab => drop(tabs.list.remove(place)),
                    Part::Second => tabs.list[place].split = None,
                }
                Ok(())
            })?;
            for id in closing {
                if let Some(live) = own.live.remove(&id) {
                    live.close(&own.panel);
                }
            }
            let next = own.tabs.list.get(place).or(own.tabs.list.last()).map(|tab| tab.id().to_string()).unwrap_or_default();
            let lost: Vec<u64> = own.windows.iter().filter(|(_, window)| part == Part::Tab && window.tab == tab).map(|(view, _)| *view).collect();
            for view in lost {
                own.show_tab(view, next.clone());
            }
            for window in own.windows.values_mut() {
                window.second.remove(tab);
            }
            Ok(())
        });
    }

    /// Changes the tabs once the change is saved, so nobody sees what a restart would lose.
    fn change(&mut self, change: impl FnOnce(&mut Tabs) -> Result<()>) -> Result<()> {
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

    /// Does something for one window, which hears it when it fails.
    fn attempt(&mut self, view: u64, title: &str, work: impl FnOnce(&mut Self) -> Result<()>) {
        if let Err(error) = work(self) {
            let title = WORDS.get(&self.windows[&view].lang, title, &[]);
            eprintln!("{title}: {error:#}");
            self.panel.say(view, &ViewMessage::Toast { title, message: format!("{error:#}"), variant: ToastVariant::Danger });
        }
    }

    fn add_session(&mut self, id: String) {
        self.live.insert(id, Session::new(self.next_stream, self.news.clone()));
        self.next_stream += 1;
    }

    fn id_of(&self, stream: u32) -> Option<String> {
        self.live.iter().find(|(_, live)| live.stream == stream).map(|(id, _)| id.clone())
    }

    /// A terminal came into view, or its window changed. Its shell starts when it's first seen.
    fn on_resize(&mut self, view: u64, stream: u32, cols: u16, rows: u16) {
        let Some(id) = self.id_of(stream) else { return };
        let Some(live) = self.live.get_mut(&id) else { return };
        let new = !live.is_watched_by(view);
        live.resize(&self.panel, cols, rows);
        if new {
            live.watch(&self.panel, view);
            if !live.has_shell() && live.is_new() {
                self.start(view, &id);
            }
        }
    }

    fn type_into(&mut self, view: u64, id: &str, bytes: Vec<u8>) {
        let Some(live) = self.live.get_mut(id) else { return };
        if live.has_shell() {
            live.write(&bytes);
            live.stir();
        } else {
            self.start(view, id);
        }
    }

    fn start(&mut self, view: u64, id: &str) {
        let lang = self.windows.get(&view).map_or("en", |window| &window.lang).to_string();
        let mut note = String::new();
        let Some(session) = self.tabs.session_mut(id) else { return };
        if let Some(gone) = session.cwd.take_if(|folder| !Path::new(folder).is_dir()) {
            note = dim(WORDS.get(&lang, "service.folderGone", &[("folder", &gone)])) + "\r\n";
        }
        let session = session.clone();
        let Some(live) = self.live.get_mut(id) else { return };
        if let Err(error) = live.start(&self.panel, &session, &note, &self.data.join("shell")) {
            self.on_failed(id, &format!("{error:#}"));
        }
    }

    /// A folder as a prompt shows it, with `~` for the home folder.
    fn shown_folder(&self, folder: &str) -> String {
        match env::home_dir().and_then(|home| Some(Path::new(folder).strip_prefix(home).ok()?.to_path_buf())) {
            Some(rest) if rest.as_os_str().is_empty() => "~".into(),
            Some(rest) => Path::new("~").join(rest).to_string_lossy().into(),
            None => folder.into(),
        }
    }

    fn draw(&mut self) {
        let drawn: Vec<_> = self.windows.iter().map(|(view, window)| (*view, window.draw(self))).collect();
        drawn.into_iter().for_each(|(view, root)| self.panel.show(view, root));
    }
}

fn dim(text: impl Display) -> String {
    format!("\x1b[2m{text}\x1b[0m")
}

fn new_id(kind: &str) -> Result<String> {
    let mut random = [0; 8];
    getrandom::fill(&mut random)?;
    Ok(format!("{kind}_{:016x}", u64::from_le_bytes(random)))
}
