//! The Terminal panel: tabs of shells, the same in every window, from every computer of the group.
mod computer;
mod marks;
mod own;
mod session;
mod shell;
mod tabs;
mod window;
mod words;

use std::{collections::HashMap, process::ExitCode, sync::LazyLock};

use anyhow::Result;
use paper::{
    LoaderStatus, ToastVariant, ViewMessage,
    lang::Strings,
    panel::{Event, Panel},
    strings,
};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::{
    computer::{Asked, Away, Computer, Then},
    own::{Own, new_id},
    tabs::{Layout, Tab},
    window::{Act, Dialog, Placed, Window, key, place_of},
    words::{Change, Part, Say, State},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// What the Terminals of all computers share: the order of the tabs, and the one last shown.
const ORDER: &str = "tabOrder/order";
const LAST: &str = "lastTab/last";

struct Terminal {
    panel: Panel,
    own: Own,
    /// This one first.
    computers: Vec<Computer>,
    windows: HashMap<u64, Window>,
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
    let own = Own::load(Panel::data(), news, &panel).await?;
    let mut computers = vec![Computer::own(panel.own().clone())];
    computers.extend(panel.others().iter().cloned().map(Computer::other));
    let mut terminal = Terminal { panel, own, computers, windows: HashMap::new() };
    loop {
        let changed = tokio::select! {
            event = terminal.panel.next() => match event {
                Some(event) => terminal.on_event(event),
                None => break,
            },
            Some(news) = heard.recv() => terminal.own.on_news(&terminal.panel, news),
        };
        if changed {
            terminal.settle();
        }
    }
    // The shells go on, for this panel's next start
    Ok(())
}

impl Terminal {
    /// True when windows may have something else to show.
    fn on_event(&mut self, event: Event) -> bool {
        match event {
            Event::Opened { view, lang } => {
                self.unwatch(view);
                self.own.lang.clone_from(&lang);
                // One that was here before is as it was
                let last = self.panel.shared().get(LAST).and_then(Value::as_str).map(Into::into);
                self.windows.entry(view).or_insert_with(|| Window { lang, fresh: true, wants: last, ..Default::default() });
                self.computers.iter_mut().skip(1).for_each(|other| other.call(&mut self.panel));
                true
            }
            Event::Closed { view } => {
                self.windows.remove(&view);
                self.unwatch(view);
                if self.windows.is_empty() {
                    self.computers.iter_mut().skip(1).for_each(|other| other.leave(&mut self.panel));
                }
                false
            }
            Event::Stream { view, stream, bytes } => {
                if let Some(other) = self.computers.iter_mut().find(|other| other.line() == Some(view)) {
                    other.printed(&self.panel, stream, &bytes);
                } else if let Some(other) = self.computers[1..].iter().find(|other| other.has(stream) && self.windows.contains_key(&view)) {
                    other.typed(&self.panel, view, stream, &bytes);
                } else {
                    return self.own.typed(&self.panel, (view, stream), &bytes);
                }
                false
            }
            Event::Said { view, message } => match *message {
                ViewMessage::Act { on, value } => match on.read() {
                    Ok(act) => {
                        self.act(view, act, value);
                        true
                    }
                    Err(error) => {
                        eprintln!("not something to do here: {error}");
                        false
                    }
                },
                message => self.on_window(view, message),
            },
            Event::Line { line, computer } => match self.computers.iter_mut().find(|other| other.line() == Some(line)) {
                Some(other) => {
                    other.begin(&self.panel);
                    false
                }
                None => {
                    eprintln!("the Terminal on {computer} asks for this one's tabs");
                    self.own.callers.insert(line, HashMap::new());
                    self.panel.tell(line, &Say::State { state: self.own.state() });
                    false
                }
            },
            Event::Heard { line, message } => match serde_json::from_value(message) {
                Ok(said) => self.on_said(line, said),
                Err(error) => {
                    eprintln!("another computer's Terminal said something else: {error}");
                    false
                }
            },
            Event::Lost { line, why } => {
                if self.own.callers.remove(&line).is_some() {
                    self.own.unwatch(|(view, _)| view == line);
                    return false;
                }
                let Some(other) = self.computers.iter_mut().find(|other| other.line() == Some(line)) else { return false };
                let unanswered = other.lose(why);
                let place = self.computers.iter().position(|other| other.line() == Some(line)).unwrap_or_default();
                unanswered.into_iter().for_each(|asked| self.refuse(&asked, place));
                true
            }
            Event::Computers => {
                self.meet();
                true
            }
            Event::Shared => true,
            Event::NotShared { key, why } => {
                eprintln!("{key} isn't the same on every computer: {why}");
                if key == ORDER {
                    self.windows.keys().for_each(|view| self.toast(*view, "errors.saveOrder", why.clone()));
                }
                true
            }
            Event::Group(_) => false,
        }
    }

    /// The group changed.
    fn meet(&mut self) {
        self.computers[0].info = self.panel.own().clone();
        let others = self.panel.others().to_vec();
        for gone in self.computers.extract_if(1.., |own| others.iter().all(|other| other.id != own.info.id)) {
            let mut gone = gone;
            gone.leave(&mut self.panel);
        }
        for info in others {
            match self.computers.iter_mut().find(|own| own.info.id == info.id) {
                Some(known) => known.info = info,
                None => self.computers.push(Computer::other(info)),
            }
        }
        if !self.windows.is_empty() {
            self.computers.iter_mut().skip(1).for_each(|other| other.call(&mut self.panel));
        }
    }

    /// What another computer's Terminal said.
    fn on_said(&mut self, line: u64, said: Say) -> bool {
        if let Some(streams) = self.own.callers.get_mut(&line) {
            match said {
                Say::Watch { stream, session, lang } => {
                    streams.insert(stream, session);
                    self.own.lang = lang;
                }
                Say::Unwatch { stream } => {
                    streams.remove(&stream);
                    self.own.unwatch(|watcher| watcher == (line, stream));
                }
                Say::Window(message) => return self.own.hear(&self.panel, line, message),
                Say::Do { ask, change } => {
                    let went = self.apply(change);
                    // How it is now is said first
                    self.settle();
                    self.panel.tell(line, &Say::Did { ask, error: went.err().map(|error| format!("{error:#}")) });
                }
                Say::State { .. } | Say::Did { .. } => {}
            }
            return false;
        }
        let Some(place) = self.computers.iter().position(|other| other.line() == Some(line)) else { return false };
        match said {
            Say::State { state } => self.take(place, state),
            Say::Did { ask, error } => {
                if let Some(asked) = self.computers[place].answered(ask) {
                    self.done(&asked, error);
                }
            }
            Say::Window(message) => {
                self.computers[place].screen(&self.panel, message);
                return false;
            }
            Say::Do { .. } | Say::Watch { .. } | Say::Unwatch { .. } => return false,
        }
        true
    }

    /// What a window said about one of its terminals.
    fn on_window(&mut self, view: u64, message: ViewMessage) -> bool {
        let (ViewMessage::Resize { stream, .. } | ViewMessage::Drawn { stream, .. } | ViewMessage::Answer { stream, .. }) = message else { return false };
        let Some(window) = self.windows.get(&view) else { return false };
        match self.computers.iter_mut().skip(1).find(|other| other.has(stream)) {
            Some(other) => {
                other.hear(&self.panel, view, &window.lang, message);
                false
            }
            None => self.own.hear(&self.panel, view, message),
        }
    }

    fn unwatch(&mut self, view: u64) {
        self.own.unwatch(|watcher| watcher.0 == view);
        self.computers.iter_mut().for_each(|other| other.unwatch(&self.panel, view));
    }

    /// Something may be different, so everyone who shows it hears so.
    fn settle(&mut self) {
        let state = self.own.state();
        if self.computers[0].state != state {
            self.own.callers.keys().for_each(|line| self.panel.tell(*line, &Say::State { state: state.clone() }));
            self.take(0, state);
            self.computers[0].streams = self.own.streams();
        }
        for view in self.windows.keys().copied().collect::<Vec<_>>() {
            self.choose_tab(view);
        }
        let order = self.order();
        let placed = self.placed(&order);
        let drawn: Vec<_> = self.windows.iter().map(|(view, window)| (*view, window.draw(&self.computers, &placed, self.own.tabs.layout))).collect();
        drawn.into_iter().for_each(|(view, root)| self.panel.show(view, root));
    }

    /// Takes over how a computer's tabs are now, and notes for each window what it isn't showing.
    fn take(&mut self, place: usize, state: State) {
        let computer = &mut self.computers[place];
        for tab in &state.tabs {
            let id = key(&computer.info.id, tab.id());
            for session in tab.sessions() {
                let (Some(was), Some(now)) = (computer.state.live.get(&session.id), state.live.get(&session.id)) else { continue };
                for window in self.windows.values_mut().filter(|window| window.tab != id) {
                    if now.rang > was.rang {
                        window.missed.entry(id.clone()).or_default().rang = true;
                    }
                    if now.ended > was.ended {
                        let how = if now.failed { LoaderStatus::Error } else { LoaderStatus::Success };
                        window.missed.entry(id.clone()).or_default().ended = Some(how);
                    }
                }
            }
        }
        if place == 0 {
            computer.state = state;
        } else {
            computer.take(&self.panel, state);
        }
    }

    /// Keeps a window on a tab that's there.
    fn choose_tab(&mut self, view: u64) {
        let order = self.order();
        let placed = self.placed(&order);
        let place = |id: &str| placed.iter().position(|tab| tab.key == id);
        let Some(window) = self.windows.get(&view) else { return };
        // The tab a window waits for may be on a computer that hasn't been heard yet
        let waiting = self.computers.iter().any(|other| other.away == Some(Away::Connecting) && other.info.trouble.is_none());
        if let Some(wanted) = &window.wants
            && place(wanted).is_some()
        {
            let wanted = wanted.clone();
            self.show_tab(view, &wanted);
            return self.remember(wanted);
        }
        let next = match place(&window.tab) {
            Some(place) => {
                self.windows.entry(view).and_modify(|window| window.place = place);
                return;
            }
            None if window.tab.is_empty() => place(&key(&self.computers[0].info.id, &self.own.tabs.active_tab_id)).or(Some(0)),
            // It closed, so its neighbour is next
            None => Some(window.place.min(placed.len().saturating_sub(1))),
        };
        let next = next.and_then(|next| placed.get(next)).map(|tab| tab.key.clone());
        let (wants, fresh) = (window.wants.clone().filter(|_| waiting), window.fresh);
        if let Some(next) = next {
            self.show_tab(view, &next);
            match wants {
                // Until a person does something, it still goes to the one last used
                Some(wants) => drop(self.windows.entry(view).and_modify(|window| window.wants = Some(wants))),
                None => self.remember(next),
            }
        } else {
            let window = self.windows.entry(view).or_default();
            window.tab.clear();
            if fresh && !waiting && self.computers[0].state.unreadable.is_none() {
                window.fresh = false;
                self.act(view, Act::New(None, None), Value::Null);
                self.settle();
            }
        }
    }

    fn show_tab(&mut self, view: u64, tab: &str) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        window.missed.remove(tab);
        window.tab = tab.into();
        window.wants = None;
        window.fresh = false;
    }

    /// The next window opens on this tab, on every computer.
    fn remember(&mut self, tab: String) {
        let (computer, id) = place_of(&tab);
        if computer == self.computers[0].info.id {
            self.own.shown(id);
        }
        self.panel.share(LAST, tab.into());
    }

    fn order(&self) -> Vec<String> {
        self.panel.shared().get(ORDER).and_then(|order| serde_json::from_value(order.clone()).ok()).unwrap_or_default()
    }

    /// Every computer's tabs in the order that all share. Those it doesn't name come after, as they were made.
    fn placed(&self, order: &[String]) -> Vec<Placed<'_>> {
        let all = self.computers.iter().flat_map(|computer| computer.state.tabs.iter().map(move |tab| (computer, tab)));
        let mut placed: Vec<Placed> = all.map(|(computer, tab)| Placed { key: key(&computer.info.id, tab.id()), computer, tab }).collect();
        placed.sort_by_key(|tab| match order.iter().position(|key| *key == tab.key) {
            Some(place) => (place, 0),
            None => (order.len(), tab.tab.made()),
        });
        placed
    }

    fn find(&self, key: &str) -> Option<(usize, &Tab)> {
        let (computer, id) = place_of(key);
        let place = self.computers.iter().position(|own| own.info.id == computer)?;
        Some((place, self.computers[place].state.tabs.iter().find(|tab| tab.sessions().any(|session| session.id == id))?))
    }

    fn act(&mut self, view: u64, act: Act, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        // Whatever is chosen in a menu closes it
        window.menu = None;
        window.wants = None;
        match act {
            Act::Choose => {
                let session = value.as_str().unwrap_or_default();
                if let Some(tab) = self.focus(view, session) {
                    self.show_tab(view, &tab);
                    self.remember(tab);
                }
            }
            Act::Focused(session) => drop(self.focus(view, &session)),
            Act::Reorder => {
                let moved: Vec<String> = serde_json::from_value(value).unwrap_or_default();
                let known = self.order();
                let keys: Vec<String> = moved.into_iter().filter(|key| self.find(key).is_some_and(|(_, tab)| tab.id() == place_of(key).1)).collect();
                // A computer that hasn't been heard keeps its tabs' places
                let unheard = |key: &str| self.computers.iter().any(|other| other.away == Some(Away::Connecting) && other.info.id == place_of(key).0);
                self.panel.share(ORDER, json!(tabs::keep_places(keys, &known, unheard)));
            }
            Act::New(computer, shell) => {
                let window = &self.windows[&view];
                let current = self.find(&window.tab).filter(|(place, _)| self.computers[*place].away.is_none());
                let place = match computer {
                    Some(id) => self.computers.iter().position(|own| own.info.id == id),
                    None => Some(current.map_or(0, |(place, _)| place)),
                };
                let Some(place) = place else { return };
                // It opens in the folder you are in
                let beside = current.filter(|(at, _)| *at == place).map(|(_, tab)| window.session(&window.tab, tab).id.clone());
                let there = &self.computers[place];
                let label = WORDS.get(&window.lang, "tabs.defaultName", &[("number", &(there.state.tabs.len() + 1))]);
                match new_id("tab") {
                    Ok(id) => {
                        let shows = Then::Show(key(&there.info.id, &id));
                        self.change(view, place, "errors.openTab", Change::Open { id, label, shell, beside }, shows);
                    }
                    Err(error) => self.toast(view, "errors.openTab", format!("{error:#}")),
                }
            }
            Act::ToggleLayout => {
                let toggled = self.own.change(|tabs| {
                    tabs.layout = if tabs.layout == Layout::Vertical { Layout::Horizontal } else { Layout::Vertical };
                    Ok(())
                });
                if let Err(error) = toggled {
                    self.toast(view, "errors.saveLayout", format!("{error:#}"));
                }
            }
            Act::Menu(menu) => window.menu = Some(menu),
            Act::CloseMenu => {}
            Act::Split(tab, direction) => {
                let (Some((place, found)), Ok(id)) = (self.find(&tab), new_id("pane")) else { return };
                let change = Change::Split { tab: found.id().into(), id, direction };
                self.windows.entry(view).and_modify(|window| _ = window.second.insert(tab.clone()));
                self.change(view, place, "errors.split", change, Then::Show(tab));
            }
            Act::Rename(tab) => {
                let window = &self.windows[&view];
                let Some((place, found)) = self.find(&tab) else { return };
                let name = if found.named == Some(true) { found.label.clone() } else { window.title(&tab, found, &self.computers[place].state) };
                self.dialog(view, Dialog::Rename { tab, name });
            }
            Act::RenameTyped => {
                if let Some(Dialog::Rename { name, .. }) = &mut window.dialog {
                    *name = value.as_str().unwrap_or_default().into();
                }
            }
            Act::RenameSave => {
                let Some(Dialog::Rename { tab, name }) = &window.dialog else { return };
                let (tab, name) = (tab.clone(), name.trim().to_string());
                if let Some((place, found)) = self.find(&tab).filter(|_| !name.is_empty()) {
                    self.change(view, place, "errors.renameTab", Change::Rename { tab: found.id().into(), name }, Then::CloseDialog);
                }
            }
            Act::Close(tab, part) => {
                let Some((place, found)) = self.find(&tab) else { return };
                let live = &self.computers[place].state.live;
                let running = |id: &str| {
                    let live = live.get(id)?;
                    live.doing.command.as_ref().map(|line| if line.is_empty() { live.program.clone() } else { line.clone() })
                };
                let commands: Vec<String> = found.sessions().skip(usize::from(part == Part::Second)).filter_map(|session| running(&session.id)).collect();
                if commands.is_empty() {
                    self.close(view, &tab, part);
                } else {
                    self.dialog(view, Dialog::Close { tab, part, commands });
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

    fn dialog(&mut self, view: u64, dialog: Dialog) {
        self.windows.entry(view).and_modify(|window| window.dialog = Some(dialog));
    }

    /// Gives a session the keyboard in its tab, and returns that.
    fn focus(&mut self, view: u64, session: &str) -> Option<String> {
        let (place, tab) = self.find(session)?;
        let (computer, id) = (&self.computers[place].info.id, place_of(session).1);
        let (tab, second) = (key(computer, tab.id()), tab.id() != id);
        let window = self.windows.get_mut(&view)?;
        if second {
            window.second.insert(tab.clone());
        } else {
            window.second.remove(&tab);
        }
        Some(tab)
    }

    fn close(&mut self, view: u64, tab: &str, part: Part) {
        let Some((place, found)) = self.find(tab) else { return };
        let title = if part == Part::Tab { "errors.closeTab" } else { "errors.closeSplit" };
        self.change(view, place, title, Change::Close { tab: found.id().into(), part }, Then::Nothing);
    }

    /// Changes something about the tabs of one computer, for a window that hears how it went.
    fn change(&mut self, view: u64, place: usize, title: &'static str, change: Change, then: Then) {
        let asked = Asked { view, title, then };
        if place == 0 {
            let went = self.apply(change);
            self.done(&asked, went.err().map(|error| format!("{error:#}")));
        } else if self.computers[place].away.is_some() {
            self.refuse(&asked, place);
        } else {
            self.computers[place].ask(&self.panel, change, asked);
        }
    }

    /// Changes this computer's tabs.
    fn apply(&mut self, change: Change) -> Result<()> {
        let closing = if let Change::Close { tab, part: Part::Tab } = &change { Some(key(&self.computers[0].info.id, tab)) } else { None };
        self.own.apply(&self.panel, change)?;
        // The other computers can't tell one that's closed from one they haven't heard of
        let mut order = self.order();
        let known = order.len();
        order.retain(|key| Some(key) != closing.as_ref());
        if order.len() != known {
            self.panel.share(ORDER, json!(order));
        }
        Ok(())
    }

    fn done(&mut self, asked: &Asked, error: Option<String>) {
        if let Some(error) = error {
            return self.toast(asked.view, asked.title, error);
        }
        let Some(window) = self.windows.get_mut(&asked.view) else { return };
        match &asked.then {
            Then::Nothing => {}
            Then::Show(tab) => window.wants = Some(tab.clone()),
            Then::CloseDialog => window.dialog = None,
        }
    }

    /// Its computer is away.
    fn refuse(&self, asked: &Asked, place: usize) {
        let Some(window) = self.windows.get(&asked.view) else { return };
        if let Some((title, message)) = self.computers[place].why_not(&window.lang) {
            self.toast(asked.view, asked.title, [title, message].join(". "));
        }
    }

    fn toast(&self, view: u64, title: &str, message: String) {
        let Some(window) = self.windows.get(&view) else { return };
        let title = WORDS.get(&window.lang, title, &[]);
        eprintln!("{title}: {message}");
        self.panel.say(view, &ViewMessage::Toast { title, message, variant: ToastVariant::Danger });
    }
}
