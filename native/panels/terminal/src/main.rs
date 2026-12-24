//! The Terminal panel: tabs of shells, the same in every window.
mod history;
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
    time::Duration,
};

use anyhow::{Context, Result, bail};
use paper::{
    LoaderStatus, ToastVariant, ViewMessage,
    lang::Strings,
    panel::{Event, Panel},
    store, strings,
};
use serde_json::Value;
use tokio::{sync::mpsc, time::timeout};

use crate::{
    marks::Mark,
    session::{Session, later},
    shell::{News, Offered, Shell},
    tabs::{Beside, Layout, Split, Tab, Tabs},
    window::{Act, Dialog, Missed, Part, Window},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// How long a shell that was asked to end has to do it.
const END: Duration = Duration::from_secs(5);
/// The same, when this program is ending: less than the daemon gives it.
const LAST_END: Duration = Duration::from_secs(2);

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
    /// Shells whose tab has closed, until they have ended.
    ending: HashMap<u32, Shell>,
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
    let mut terminal = Terminal {
        panel,
        data,
        offered: shell::offered(),
        tabs,
        unreadable,
        live: HashMap::new(),
        windows: HashMap::new(),
        ending: HashMap::new(),
        next_stream: 1,
        news,
    };
    let sessions: Vec<String> = terminal.tabs.list.iter().flat_map(Tab::sessions).map(|session| session.id.clone()).collect();
    sessions.into_iter().for_each(|id| terminal.add_session(id));
    loop {
        tokio::select! {
            event = terminal.panel.next() => match event {
                Some(event) => terminal.on_event(event),
                None => break,
            },
            Some(news) = heard.recv() => terminal.on_news(news),
        }
    }
    terminal.end(&mut heard).await;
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
                    if let Some(live) = self.live.values().find(|live| live.stream == stream && live.answers(view))
                        && let Some(shell) = &live.shell
                    {
                        shell.write(text.into());
                    }
                }
                ViewMessage::Show { .. } | ViewMessage::Toast { .. } | ViewMessage::Copy { .. } | ViewMessage::Screen { .. } => {}
            },
        }
    }

    fn on_news(&mut self, news: News) {
        let stream = match &news {
            News::Printed(stream, _) | News::Ended(stream, _) | News::Soon(stream) | News::Stalled(stream) | News::Overdue(stream) => *stream,
        };
        if let Some(shell) = self.ending.get(&stream) {
            match news {
                News::Printed(..) => shell.read_on(),
                News::Overdue(_) => shell.end(true),
                News::Ended(..) => drop(self.ending.remove(&stream)),
                News::Soon(_) | News::Stalled(_) => {}
            }
            return;
        }
        let Some(id) = self.id_of(stream) else { return };
        let Some(live) = self.live.get_mut(&id) else { return };
        match news {
            News::Printed(_, bytes) => {
                let marks = live.marks.read(&bytes);
                live.printed(&self.panel, &bytes);
                let mut changed = self.miss(&id, |missed| !std::mem::replace(&mut missed.busy, true));
                for mark in marks {
                    changed |= self.on_mark(&id, mark);
                }
                if changed {
                    self.draw();
                }
            }
            News::Ended(_, code) => {
                let lang = self.windows.values().next().map_or("en", |window| &window.lang);
                let why = match code {
                    0 => WORDS.get(lang, "screen.exited", &[]),
                    code => WORDS.get(lang, "screen.exitedWithCode", &[("code", &code)]),
                };
                live.ended(&self.panel, &format!("\r\n{} {}", dim(why), dim(WORDS.get(lang, "screen.startNew", &[]))));
                self.draw();
            }
            News::Soon(_) => {
                let busy = live.soon();
                let program = live.shell.as_ref().and_then(Shell::program).unwrap_or_default();
                // For a moment, a program that's starting or ending has no name
                let mut changed = !program.is_empty() && live.program != program;
                if changed {
                    live.program = program;
                }
                if !busy {
                    changed |= self.miss(&id, |missed| std::mem::replace(&mut missed.busy, false));
                }
                if changed {
                    self.draw();
                }
            }
            News::Stalled(_) => live.stalled(),
            News::Overdue(_) => {}
        }
    }

    /// True when a window has to show it.
    fn on_mark(&mut self, id: &str, mark: Mark) -> bool {
        let Some(live) = self.live.get_mut(id) else { return false };
        match mark {
            Mark::Prompt => return !std::mem::replace(&mut live.at_prompt, true),
            Mark::Started(line) => {
                live.command = Some(line);
                return std::mem::replace(&mut live.at_prompt, false);
            }
            Mark::Ended { failed } => {
                if live.command.take().is_some() {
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
                let running = |live: &Session| live.command.as_ref().map(|line| if line.is_empty() { live.program.clone() } else { line.clone() });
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
                let Some(live) = own.live.remove(&id) else { continue };
                let stream = live.stream;
                if let Some(shell) = live.close(&own.panel) {
                    shell.end(false);
                    own.ending.insert(stream, shell);
                    later(&own.news, END, News::Overdue(stream));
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
        if let Err(error) = live.resize(&self.panel, cols, rows) {
            eprintln!("a shell didn't take its size: {error:#}");
        }
        if new {
            live.watch(&self.panel, view);
            if live.shell.is_none() && live.is_new() {
                self.start(view, &id);
            }
        }
    }

    fn type_into(&mut self, view: u64, id: &str, bytes: Vec<u8>) {
        let Some(live) = self.live.get_mut(id) else { return };
        match &live.shell {
            Some(shell) => {
                shell.write(bytes);
                live.stir();
            }
            None => self.start(view, id),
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
            let why = WORDS.get(&lang, "screen.openFailed", &[("error", &format!("{error:#}"))]);
            live.ended(&self.panel, &format!("{}\r\n{}", dim(why), dim(WORDS.get(&lang, "screen.pressToRetry", &[]))));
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

    /// Ends every shell before this program does.
    async fn end(mut self, heard: &mut mpsc::UnboundedReceiver<News>) {
        for live in self.live.into_values() {
            let stream = live.stream;
            if let Some(shell) = live.shell {
                shell.end(false);
                self.ending.insert(stream, shell);
            }
        }
        let all = async {
            while !self.ending.is_empty() {
                match heard.recv().await {
                    Some(News::Printed(stream, _)) => self.ending.get(&stream).into_iter().for_each(Shell::read_on),
                    Some(News::Ended(stream, _)) => drop(self.ending.remove(&stream)),
                    Some(_) => {}
                    None => break,
                }
            }
        };
        if timeout(LAST_END, all).await.is_err() {
            self.ending.values().for_each(|shell| shell.end(true));
        }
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
