//! The Terminal panel: tabs of shells, the same in every window, from every computer of the group.
mod blocks;
mod marks;
mod own;
mod saved;
mod session;
mod shell;
mod tabs;
mod window;
mod words;

use std::{
    collections::HashMap,
    process::ExitCode,
    sync::LazyLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::Result;
use paper::{
    LoaderStatus, ViewMessage, as_is,
    blocks::Blocks,
    everywhere::{Asked, Asker, Away, Everywhere, News, key, place_of},
    lang::Strings,
    panel::{Event, Panel},
    problem::Problem,
    strings,
    widget::Shown,
};
use serde_json::{Value, json};
use tokio::{
    sync::mpsc,
    time::{Instant, sleep_until},
};

use crate::{
    own::{Own, new_id},
    saved::{
        Draft, Saved,
        widget::{self, COMMAND, Pinned},
    },
    tabs::{Layout, Tab},
    window::{Act, Computer, Dialog, Menu, Placed, Then, Window},
    words::{Change, Part, State},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// What the Terminals of all computers share: the order of the tabs, and the one last shown.
const ORDER: &str = "tabOrder/order";
const LAST: &str = "lastTab/last";

/// How often a window says anew how long ago something was.
const AGO: Duration = Duration::from_secs(15);

/// Milliseconds since 1970.
fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// The last lines of what a command printed, which say why it failed.
fn tail(printed: &str) -> String {
    const LINES: usize = 10;
    const CHARACTERS: usize = 1000;
    let lines: Vec<_> = printed.trim().lines().collect();
    let tail = lines[lines.len().saturating_sub(LINES)..].join("\n");
    match tail.char_indices().rev().nth(CHARACTERS - 1) {
        Some((at, _)) if at > 0 => format!("…{}", &tail[at..]),
        _ => tail,
    }
}

struct Terminal {
    panel: Panel,
    own: Own,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    /// On Home, here or on another computer.
    widgets: HashMap<u64, Pinned>,
    blocks: Blocks,
    /// The saved commands that were there last.
    saved: Vec<Saved>,
    /// When it was last said how long ago something was.
    said: Instant,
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
    let (ran, mut runs) = mpsc::unbounded_channel();
    let mut panel = Panel::connect().await?;
    let own = Own::load(Panel::data(), news, ran, &mut panel).await?;
    let all = Everywhere::new(&panel, "Terminal", &WORDS);
    let saved = saved::list(&panel);
    let (windows, widgets, blocks) = Default::default();
    let mut terminal = Terminal { panel, own, all, windows, widgets, blocks, saved, said: Instant::now() };
    loop {
        let changed = tokio::select! {
            event = terminal.panel.next() => match event {
                Some(event) => terminal.on_event(event),
                None => break,
            },
            Some(news) = heard.recv() => terminal.own.on_news(&terminal.panel, news),
            Some(news) = runs.recv() => terminal.on_run(news),
            () = sleep_until(terminal.said + AGO), if terminal.says_ago() => true,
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
        let news = self.all.hear(&mut self.panel, event);
        self.own.lang.clone_from(&self.all.lang);
        match news {
            News::Nothing => return false,
            News::Changed => {}
            News::State { place, was } => self.note_missed(place, &was),
            News::Do { asker, change } => self.carry_out(asker, change),
            News::Done { view, then, .. } => self.done(view, then),
            News::Said { name, by, message } => return self.own.hear(&self.panel, &name, by, message),
            News::Typed { name, bytes } => return self.own.typed(&self.panel, &name, &bytes),
            News::Unwatched { view, stream } => {
                self.own.unwatch(|by| by.0 == view && stream.is_none_or(|stream| by.1 == stream));
                return false;
            }
            News::Event(Event::Opened { view, lang, .. }) => {
                self.own.unwatch(|by| by.0 == view);
                // One that was here before is as it was, but for its language
                let last = self.panel.shared().get(LAST).and_then(Value::as_str).map(Into::into);
                self.windows.entry(view).or_insert_with(|| Window { fresh: true, wants: last, ..Default::default() }).lang = lang;
            }
            News::Event(Event::Widget { view, lang, widget }) => {
                self.widgets.insert(view, Pinned { shown: Shown { lang, ask: widget }, refused: None });
            }
            News::Event(Event::Closed { view }) => {
                self.widgets.remove(&view);
                self.windows.remove(&view);
                self.own.unwatch(|by| by.0 == view);
                return false;
            }
            News::Event(Event::Said { view, message }) => {
                let ViewMessage::Act { on, value } = *message else { return false };
                if let Some(own) = self.widgets.get_mut(&view) {
                    match on.read() {
                        Ok(widget::Act::Run) => {
                            let id = own.shown.option(COMMAND).to_string();
                            let from = self.own.runs.of(&id);
                            self.own.lang.clone_from(&own.shown.lang);
                            own.refused = self.own.apply(&self.panel, Change::Run { id }).err().map(|why| (why.to_string(), from));
                        }
                        Ok(widget::Act::Open) => self.panel.say(view, &ViewMessage::Open { panel: String::new(), at: String::new() }),
                        Err(error) => eprintln!("not something to do in a widget: {error}"),
                    }
                    return true;
                }
                match on.read() {
                    Ok(act) => self.act(view, act, value),
                    Err(error) => {
                        eprintln!("not something to do here: {error}");
                        return false;
                    }
                }
            }
            News::Event(Event::NotShared { key, why }) => {
                if key == LAST {
                    self.panel.reports().wrong("last-tab", &Problem::new(&WORDS, "lastTab"), &Problem::new(&WORDS, "lastTabWhy").with("error", why));
                } else if key != ORDER {
                    self.windows.keys().for_each(|view| self.all.toast(&self.panel, *view, "errors.saveCommand", why.clone()));
                } else if self.windows.is_empty() {
                    self.panel.reports().wrong("tab-order", &Problem::new(&WORDS, "saveOrder"), as_is(&why));
                } else {
                    self.windows.keys().for_each(|view| self.all.toast(&self.panel, *view, "errors.saveOrder", why.clone()));
                }
            }
            News::Event(Event::Shared) => {}
            News::Event(Event::Blocks(said)) => {
                let Some(call) = self.blocks.hear(said, |lang| blocks::offer(lang, &self.saved)) else { return false };
                self.answer(call);
            }
            // It has no files that a window can ask for
            News::Fetch { .. } | News::Event(_) => return false,
        }
        true
    }

    /// Something may be different, so everyone who shows it hears so.
    fn settle(&mut self) {
        if let Some(was) = self.all.own_is(&self.panel, self.own.state()) {
            self.note_missed(0, &was);
            self.note_tabs(&was);
        }
        for (event, values) in self.own.happened.drain(..) {
            self.blocks.happened("", event, &values);
        }
        self.said = Instant::now();
        let saved = saved::list(&self.panel);
        if self.saved != saved {
            self.saved = saved;
            self.blocks.changed("", "saved-commands");
            self.blocks.changed_offer(|lang| blocks::offer(lang, &self.saved));
        }
        for view in self.windows.keys().copied().collect::<Vec<_>>() {
            self.choose_tab(view);
        }
        let order = self.order();
        let placed = self.placed(&order);
        let shown = saved::Shown { list: &self.saved, unreadable: self.own.runs.unreadable.as_ref(), now: now() };
        let windows = self.windows.iter().map(|(view, window)| (*view, window.draw(self.all.computers(), &placed, self.own.tabs.layout, &shown)));
        let widgets = self.widgets.iter().map(|(view, own)| (*view, own.draw(&self.saved, &self.own.runs, shown.now)));
        let drawn: Vec<_> = windows.chain(widgets).collect();
        drawn.into_iter().for_each(|(view, root)| self.panel.show(view, root));
    }

    /// Someone sees how long ago a saved command ran.
    fn says_ago(&self) -> bool {
        let shows = |window: &Window| window.menu == Some(Menu::Saved) || matches!(window.dialog, Some(Dialog::Saved(_)));
        !self.widgets.is_empty() || self.windows.values().any(shows)
    }

    /// True when one is over.
    fn on_run(&mut self, news: saved::News) -> bool {
        let Some((id, run, waiting)) = self.own.runs.hear(&self.panel, news) else { return false };
        // It may have been removed meanwhile
        if self.saved.iter().any(|own| own.id == id) {
            let how = json!({ "command": id, "succeeded": run.exit_code == Some(0), "exit-code": run.exit_code, "result": run.result() });
            self.own.happened.push(("saved-command-finished", how));
        }
        self.settle();
        waiting.into_iter().for_each(|reply| reply.done(Value::Null));
        false
    }

    /// A computer's tabs were like this, so what's new is noted for each window that isn't showing it.
    fn note_missed(&mut self, place: usize, was: &State) {
        let Computer { info, state, .. } = &self.all.computers()[place];
        for tab in &state.tabs {
            let id = key(&info.id, tab.id());
            for session in tab.sessions() {
                let (Some(was), Some(now)) = (was.live.get(&session.id), state.live.get(&session.id)) else { continue };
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
    }

    /// Keeps a window on a tab that's there.
    fn choose_tab(&mut self, view: u64) {
        let order = self.order();
        let placed = self.placed(&order);
        let place = |id: &str| placed.iter().position(|tab| tab.key == id);
        let Some(window) = self.windows.get(&view) else { return };
        // The tab a window waits for may be on a computer that hasn't been heard yet
        let waiting = self.all.computers().iter().any(|other| other.away == Some(Away::Connecting) && other.info.trouble.is_none());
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
            None if window.tab.is_empty() => place(&key(&self.all.computers()[0].info.id, &self.own.tabs.active_tab_id)).or(Some(0)),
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
            if fresh && !waiting && self.all.computers()[0].state.unreadable.is_none() {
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
        if computer == self.all.computers()[0].info.id && self.own.shown(&self.panel, id) {
            self.blocks.changed("", "active-tab");
        }
        self.panel.share(LAST, tab.into());
    }

    fn order(&self) -> Vec<String> {
        self.panel.shared().get(ORDER).and_then(|order| serde_json::from_value(order.clone()).ok()).unwrap_or_default()
    }

    /// Every computer's tabs in the order that all share. Those it doesn't name come after, as they were made.
    fn placed(&self, order: &[String]) -> Vec<Placed<'_>> {
        let all = self.all.computers().iter().flat_map(|computer| computer.state.tabs.iter().map(move |tab| (computer, tab)));
        let mut placed: Vec<Placed> = all.map(|(computer, tab)| Placed { key: key(&computer.info.id, tab.id()), computer, tab }).collect();
        placed.sort_by_key(|tab| match order.iter().position(|key| *key == tab.key) {
            Some(place) => (place, 0),
            None => (order.len(), tab.tab.made()),
        });
        placed
    }

    fn find(&self, key: &str) -> Option<(usize, &Tab)> {
        let (computer, id) = place_of(key);
        let place = self.all.place_of(computer)?;
        Some((place, self.all.computers()[place].state.tabs.iter().find(|tab| tab.sessions().any(|session| session.id == id))?))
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
                let unheard = |key: &str| self.all.computers().iter().any(|other| other.away == Some(Away::Connecting) && other.info.id == place_of(key).0);
                self.panel.share(ORDER, json!(tabs::keep_places(keys, &known, unheard)));
            }
            Act::New(computer, shell) => {
                let window = &self.windows[&view];
                let current = self.find(&window.tab).filter(|(place, _)| self.all.computers()[*place].away.is_none());
                let place = match computer {
                    Some(id) => self.all.place_of(&id),
                    None => Some(current.map_or(0, |(place, _)| place)),
                };
                let Some(place) = place else { return };
                // It opens in the folder you are in
                let beside = current.filter(|(at, _)| *at == place).map(|(_, tab)| window.session(&window.tab, tab).id.clone());
                let there = &self.all.computers()[place];
                let label = WORDS.get(&window.lang, "tabs.defaultName", &[("number", &(there.state.tabs.len() + 1))]);
                match new_id("tab") {
                    Ok(id) => {
                        let shows = Then::Show(key(&there.info.id, &id));
                        self.change(view, place, "errors.openTab", Change::Open { id, label, shell, beside, folder: None }, shows);
                    }
                    Err(error) => self.all.toast(&self.panel, view, "errors.openTab", format!("{error:#}")),
                }
            }
            Act::ToggleLayout => {
                let toggled = self.own.change(|tabs| {
                    tabs.layout = if tabs.layout == Layout::Vertical { Layout::Horizontal } else { Layout::Vertical };
                    Ok(())
                });
                if let Err(error) = toggled {
                    self.all.toast(&self.panel, view, "errors.saveLayout", format!("{error:#}"));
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
                let name = if found.named == Some(true) { found.label.clone() } else { window.title(&tab, found, &self.all.computers()[place].state) };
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
                let live = &self.all.computers()[place].state.live;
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
            Act::RunSaved(id) => {
                let Some((place, _)) = self.find(&self.windows[&view].tab) else { return };
                self.change(view, place, "errors.startSaved", Change::Run { id }, Then::Nothing);
            }
            Act::ManageSaved => self.dialog(view, Dialog::Saved(Draft::default())),
            Act::RemoveSaved(id) => saved::forget(&mut self.panel, &id),
            Act::NameSaved | Act::WriteSaved | Act::KeepSaved => {
                let Some(Dialog::Saved(draft)) = &mut window.dialog else { return };
                let text = value.as_str().unwrap_or_default();
                match act {
                    Act::NameSaved => draft.name = text.into(),
                    Act::WriteSaved => draft.command = text.into(),
                    _ if draft.command.trim().is_empty() || self.own.runs.unreadable.is_some() => {}
                    _ => match saved::keep(&mut self.panel, &draft.name, &draft.command, &window.lang) {
                        Ok(_) => *draft = Draft::default(),
                        Err(why) => {
                            let why = why.say(&window.lang);
                            self.all.toast(&self.panel, view, "errors.saveCommand", why);
                        }
                    },
                }
            }
            Act::ReadSaved => self.own.runs.read(&mut self.panel),
        }
    }

    fn dialog(&mut self, view: u64, dialog: Dialog) {
        self.windows.entry(view).and_modify(|window| window.dialog = Some(dialog));
    }

    /// Gives a session the keyboard in its tab, and returns that.
    fn focus(&mut self, view: u64, session: &str) -> Option<String> {
        let (place, tab) = self.find(session)?;
        let (computer, id) = (&self.all.computers()[place].info.id, place_of(session).1);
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
        let title = self.windows.get(&view).map(|window| window.say(title)).unwrap_or_default();
        if let Some((asker, change)) = self.all.ask(&self.panel, place, change, Asked { view, title, then }) {
            self.carry_out(asker, change);
        }
    }

    fn carry_out(&mut self, asker: Asker<Then>, change: Change) {
        let went = self.apply(change);
        // How it is now is said first
        self.settle();
        if let Some((view, then, _)) = self.all.did(&self.panel, asker, went.map(|_| Value::Null).map_err(|error| format!("{error:#}"))) {
            self.done(view, then);
        }
    }

    /// Changes this computer's tabs.
    fn apply(&mut self, change: Change) -> Result<()> {
        let closing = if let Change::Close { tab, part: Part::Tab } = &change { Some(key(&self.all.computers()[0].info.id, tab)) } else { None };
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

    fn done(&mut self, view: u64, then: Then) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        match then {
            Then::Nothing => {}
            Then::Show(tab) => window.wants = Some(tab),
            Then::CloseDialog => window.dialog = None,
        }
    }
}
