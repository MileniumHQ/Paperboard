//! Home: widgets of Paperboard and its panels, on every computer. The launcher over it is each window's own.
mod gallery;
mod gone;
mod guests;
mod layout;
mod ring;
mod sources;
mod widgets;

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    process::ExitCode,
    sync::LazyLock,
};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::{
    Action, Align, Control, ControlSize, FilesOffered, Loss, Node, PaperButton, PaperButtonVariant, PaperEmptyState, PaperError, PaperFlex, PaperSpacing,
    PaperWidget, PaperWidgetGrid, PaperWidgetMessage, PaperWidgetTile, SETTINGS, Toast, ToastVariant, ViewMessage, WidgetAdded, WidgetMoved, WidgetRoom,
    blocks::PAPERBOARD,
    lang::Strings,
    nodes,
    panel::{Event, Panel},
    problem::Problem,
    strings,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use tokio::{
    select,
    time::{Instant, sleep_until},
};

use crate::{
    gallery::{Gallery, OWN, offered},
    guests::{Guests, Key},
    layout::{Item, MOST_ITEMS, PAGE, Source as From},
    sources::{Sources, Wanted},
    widgets::{FLAG, FLAGS, Shown, size_name},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
enum Act {
    /// These are sent with what `PaperWidgetGrid` says.
    Room,
    Move,
    Remove,
    Add,
    /// A button in the tile with this ID.
    RemoveThis(String),
    Edit,
    Done,
    StartOver,
    /// Tries to keep Home as it's shown.
    Keep,
    /// In the gallery, with what's chosen.
    Source,
    Back,
    /// Of the card with this key.
    Size(String, usize),
    Computer(String),
    Pick(String, String),
    Open {
        panel: String,
        at: String,
    },
    Retry(String),
    /// Something of another panel's, on the line that it's from.
    Guest {
        line: u64,
        on: Value,
    },
}

#[derive(Default)]
struct Window {
    lang: String,
    /// It's on this computer, and not in a browser.
    is_here: bool,
    room: WidgetRoom,
    is_edited: bool,
    gallery: Gallery,
}

impl Window {
    /// The name its Home is kept by. A phone has another.
    fn kind(&self) -> &'static str {
        if self.room.phone { "phone" } else { "window" }
    }
}

#[derive(Default)]
struct Home {
    /// As it was arranged, when that couldn't be kept, and why.
    failed: BTreeMap<String, (Vec<Item>, String)>,
    /// What was arranged last.
    tried: BTreeMap<String, Vec<Item>>,
    sources: Sources,
    guests: Guests,
    /// Pictures of the panels, and of Paperboard.
    icons: HashMap<String, String>,
}

impl Home {
    /// What a window shows, or why that can't be read.
    fn items(&self, panel: &Panel, window: &Window) -> Result<Vec<Item>, Problem> {
        let (kind, own) = (window.kind(), &*panel.own().id);
        if let Some((items, _)) = self.failed.get(kind) {
            return Ok(items.clone());
        }
        if let Some(kept) = panel.shared().get(kind) {
            return layout::read(kept, window.room.phone);
        }
        if !window.room.phone {
            return Ok(layout::usual(own, window.room.across));
        }
        let of_window = panel.shared().get("window").map_or_else(|| Ok(layout::usual(own, PAGE)), |kept| layout::read(kept, false))?;
        let is_here = |id: &str| id == own || panel.others().iter().any(|own| own.id == id);
        Ok(layout::for_phone(&of_window, window.room.rows, is_here))
    }

    fn keep(&mut self, panel: &mut Panel, window: &Window, items: Vec<Item>) {
        let kind = window.kind();
        panel.share(kind, layout::written(&items));
        self.failed.remove(kind);
        self.tried.insert(kind.into(), items);
    }

    fn not_kept(&mut self, key: &str, why: String) {
        if let Some(items) = self.tried.remove(key) {
            self.failed.insert(key.into(), (items, why));
        }
    }

    /// A panel's icon is asked for once its name is known.
    fn ask_icons(&mut self, panel: &mut Panel) {
        if self.icons.is_empty() {
            let own = panel.picture(include_bytes!("../../../apps/paperboard/assets/icon.png"));
            self.icons.insert(OWN.into(), own);
        }
        let own = &*panel.own().id;
        let offer = self.sources.get(own, PAPERBOARD).and_then(|own| own.offers().next());
        for info in offer.into_iter().flat_map(|own| &own.panels).filter(|own| !own.icon.is_empty()) {
            if !self.icons.contains_key(&info.id) {
                self.icons.insert(info.id.clone(), String::new());
                panel.control(&Control::AskIcon { panel: info.id.clone() });
            }
        }
    }

    fn act(&mut self, panel: &mut Panel, view: u64, window: &mut Window, act: Act, value: Value) {
        let items = self.items(panel, window);
        let shown = Shown { lang: &window.lang, is_here: window.is_here, panel, sources: &self.sources };
        match act {
            Act::Room => window.room = said(value).unwrap_or_default(),
            Act::Edit => window.is_edited = true,
            Act::Done => {
                (window.is_edited, window.gallery.source) = (false, None);
                if let Ok(items) = items
                    && window.room.phone
                {
                    // A page that nothing is on anymore closes up
                    let tidy = layout::without_empty_pages(&items);
                    if tidy != items {
                        self.keep(panel, window, tidy);
                    }
                }
            }
            Act::Move => {
                if let (Ok(mut items), Some(WidgetMoved { key, x, y })) = (items, said(value))
                    && let Some(place) = items.iter().position(|item| item.id == key)
                    && self.fits(window, &items, (x, y), &items[place])
                {
                    (items[place].x, items[place].y) = (x, y);
                    self.keep(panel, window, items);
                }
            }
            Act::Remove => {
                if let (Ok(items), Some(key)) = (items, value.as_str()) {
                    self.remove(panel, window, items, key);
                }
            }
            Act::RemoveThis(id) => {
                if let Ok(items) = items {
                    self.remove(panel, window, items, &id);
                }
            }
            Act::Add => {
                if let (Ok(items), Some(added)) = (items, said::<WidgetAdded>(value))
                    && let Some(item) = window.gallery.items(shown, Some(&added.key)).pop()
                {
                    match self.add(window, items, item.clone(), &added) {
                        Some(items) => self.keep(panel, window, items),
                        None if added.at.is_none() => no_room(shown, view, window, &item),
                        None => {}
                    }
                }
            }
            Act::StartOver => self.keep(panel, window, vec![]),
            Act::Keep => {
                if let Some((items, _)) = self.failed.remove(window.kind()) {
                    self.keep(panel, window, items);
                }
            }
            Act::Source => window.gallery.source = value.as_str().map(String::from),
            Act::Back => window.gallery.source = None,
            Act::Size(card, size) => window.gallery.change(card).size = size,
            Act::Computer(card) => window.gallery.change(card).computer = value.as_str().unwrap_or_default().into(),
            Act::Pick(card, option) => {
                window.gallery.change(card).picked.insert(option, value.as_str().unwrap_or_default().into());
            }
            Act::Open { panel: id, at } => open(shown, view, id, at, None),
            Act::Retry(id) => {
                let previews = window.gallery.items(shown, Some(&id));
                if let Some(item) = items.iter().flatten().chain(&previews).find(|item| item.id == id) {
                    match key_of(&window.lang, item) {
                        Some(key) => self.guests.again(panel, &key),
                        None => self.sources.again(&item.computer_id),
                    }
                }
            }
            Act::Guest { line, on } => self.guests.act(panel, view, line, on, value),
        }
    }

    fn fits(&self, window: &Window, items: &[Item], at: (u32, u32), item: &Item) -> bool {
        if window.room.phone { layout::fits_page(items, at, item.size, window.room.rows, &item.id) } else { layout::fits(items, at, item.size, &item.id) }
    }

    fn remove(&mut self, panel: &mut Panel, window: &Window, mut items: Vec<Item>, id: &str) {
        items.retain(|item| item.id != id);
        self.keep(panel, window, items);
    }

    /// `None` when there's no room.
    fn add(&self, window: &Window, mut items: Vec<Item>, item: Item, added: &WidgetAdded) -> Option<Vec<Item>> {
        let at = match added.at {
            Some(at) => Some(at).filter(|at| self.fits(window, &items, *at, &item)),
            None if window.room.phone => layout::free_on_page(&items, item.size, window.room.rows, added.page),
            None => layout::free(&items, item.size, added.across),
        };
        let ((x, y), id) = (at.filter(|_| items.len() < MOST_ITEMS)?, new_id());
        items.push(Item { id, x, y, ..item });
        Some(items)
    }

    /// Opens the lines that windows need now, and ends the others. Returns when to do that again.
    fn settle(&mut self, panel: &mut Panel, windows: &HashMap<u64, Window>) -> Option<Instant> {
        let own = panel.own().id.clone();
        let (mut wanted, mut placed, mut seen) = (Wanted::default(), HashSet::new(), HashSet::new());
        for window in windows.values() {
            let shown = Shown { lang: &window.lang, is_here: window.is_here, panel, sources: &self.sources };
            let mut items = self.items(panel, window).unwrap_or_default();
            if window.is_edited {
                items.extend(window.gallery.items(shown, None));
            }
            let keys = items.iter().filter_map(|item| key_of(&window.lang, item));
            placed.extend(keys.clone());
            if !window.room.seen {
                continue;
            }
            seen.extend(keys.filter(|key| why_not(shown, &key.computer).is_none()));
            wanted.langs.insert(window.lang.clone());
            wanted.places.insert((own.clone(), PAPERBOARD.into()));
            let online: Vec<_> = shown.computers().filter(|(.., online)| *online).map(|(id, ..)| id).collect();
            let first = items.iter().map(|item| item.y).min();
            for item in items.iter().filter(|item| online.contains(&&*item.computer_id)) {
                wanted.places.insert((item.computer_id.clone(), PAPERBOARD.into()));
                if item.source == From::Panel {
                    wanted.places.insert((item.computer_id.clone(), item.panel_id.clone()));
                } else if (!window.room.peeks || Some(item.y) == first) && ["cpu", "memory", "disk", "network", "uptime", "panels"].contains(&&*item.widget_id)
                {
                    *wanted.usage.entry(item.computer_id.clone()).or_default() |= ["cpu", "memory", "panels"].contains(&&*item.widget_id);
                }
            }
            if window.is_edited {
                for computer in online {
                    wanted.places.insert((computer.into(), PAPERBOARD.into()));
                    let panels = shown.panels(computer).into_iter().flatten().filter(|own| own.blocks);
                    wanted.places.extend(panels.map(|own| (computer.into(), own.id.clone())));
                }
            }
        }
        self.guests.settle(panel, &placed, &seen);
        self.sources.settle(panel, &wanted)
    }

    fn draw(&self, panel: &Panel, window: &Window) -> Node {
        let shown = Shown { lang: &window.lang, is_here: window.is_here, panel, sources: &self.sources };
        let items = self.items(panel, window);
        let mut grid = PaperWidgetGrid {
            key: window.kind().into(),
            phone: window.room.phone,
            editing: window.is_edited,
            on_room: Action::new(Act::Room),
            on_edit: Action::new(Act::Edit),
            on_done: Action::new(Act::Done),
            on_move: Action::new(Act::Move),
            on_remove: Action::new(Act::Remove),
            on_add: Action::new(Act::Add),
            ..Default::default()
        };
        // It says how much room there is once it's there
        if window.room.across == 0 {
            return grid.into();
        }
        let items = match items {
            Ok(items) => items,
            Err(why) => {
                let error = PaperError { title: shown.say("home.loadFailed"), error: why.say(&window.lang), ..Default::default() };
                let over = button(shown, "home.startOver", PaperButtonVariant::Danger, Act::StartOver);
                grid.center = nodes![PaperFlex { align: Align::Center, gap: PaperSpacing::Half, children: nodes![error, over], ..Default::default() }];
                (grid.editing, grid.on_edit) = (false, Action::default());
                return grid.into();
            }
        };
        if items.is_empty() && !window.is_edited {
            let (title, description) = (shown.say("home.welcome"), shown.say("home.welcomeDescription"));
            let children = nodes![button(shown, "home.addWidgets", PaperButtonVariant::Primary, Act::Edit)];
            grid.center = nodes![PaperEmptyState { icon: "widgets".into(), title, description, children }];
            grid.on_edit = Action::default();
        }
        if let Some((_, why)) = self.failed.get(window.kind()) {
            grid.note = nodes![PaperError {
                title: shown.say("home.saveFailed"),
                error: shown.say_with("home.saveFailedWhy", &[("reason", why)]),
                action: shown.say("home.tryAgain"),
                on_action: Action::new(Act::Keep),
                ..Default::default()
            }];
        }
        if window.is_edited {
            let content = |item: &Item| self.content(shown, item);
            grid.gallery = nodes![window.gallery.draw(shown, window.room.phone, items.len() >= MOST_ITEMS, &self.icons, content)];
        }
        let tile = |item: &Item| {
            let children = nodes![self.content(shown, item)];
            PaperWidgetTile { key: item.id.clone(), x: item.x, y: item.y, size: item.size, label: shown.label(item), children }.into()
        };
        grid.children = items.iter().map(tile).collect();
        grid.into()
    }

    /// What's in a tile: the widget, or why that isn't there.
    fn content(&self, shown: Shown, item: &Item) -> Node {
        let name = shown.computer(&item.computer_id);
        let again = Action::new(Act::Retry(item.id.clone()));
        // A preview has no tile to go from
        let is_placed = !item.id.contains('/');
        let remove = || is_placed.then(|| button(shown, "tile.remove", PaperButtonVariant::Text, Act::RemoveThis(item.id.clone()))).into_iter().collect();
        let missing = |why: String, again: Option<Action>| widgets::missing(shown, item, shown.label(item), "", why, again, remove());
        if let Some(why) = why_not(shown, &item.computer_id) {
            return missing(why, None);
        }
        let size = size_name(item.size);
        if item.source == From::Builtin {
            let Some(own) = widgets::builtin(&item.widget_id) else { return missing(shown.say("tile.noSuchWidget"), None) };
            let name = shown.say(&format!("widgets.{}.name", own.id));
            if !own.has(item.size) {
                return missing(shown.say_with("tile.noSuchSize", &[("name", &name), ("size", &size)]), None);
            }
            if own.id == FLAG && !FLAGS.iter().any(|(id, _)| item.options.get(FLAG).is_some_and(|own| own == id)) {
                return missing(shown.say_with("tile.noSuchChoice", &[("name", &name.to_lowercase())]), None);
            }
            return widgets::draw(shown, item, own);
        }
        let panel = shown.panel_name(&item.computer_id, &item.panel_id);
        let is_known = |id: &str| shown.panels(&item.computer_id).is_none_or(|mut all| all.any(|own| own.id == id));
        let not_there = || missing(shown.say_with("tile.notInstalled", &[("panel", &panel), ("name", &name)]), None);
        if !is_known(&item.panel_id) {
            return not_there();
        }
        if let Some(offer) = self.sources.get(&item.computer_id, &item.panel_id).and_then(|own| own.offer(shown.lang)) {
            let Some(widget) = offer.widgets.iter().find(|own| own.id == item.widget_id) else {
                return missing(shown.say_with("tile.noLongerOffered", &[("panel", &panel)]), None);
            };
            if !widget.sizes.contains(&item.size) {
                return missing(shown.say_with("tile.noLongerOfferedSize", &[("panel", &panel), ("size", &size)]), None);
            }
        }
        let guest = key_of(shown.lang, item).and_then(|key| self.guests.get(&key));
        match guest.map(|own| (&own.lost, &own.root)) {
            Some((Some(Loss::NoPanel), _)) => not_there(),
            Some((Some(why), _)) => missing(why.say(shown.lang, &panel, name).0, Some(again)),
            Some((None, Some(root))) => root.clone(),
            _ => PaperWidget {
                title: shown.label(item),
                children: nodes![PaperWidgetMessage { title: shown.say("tile.loading"), description: shown.say("tile.loadingWidget"), ..Default::default() }],
                ..Default::default()
            }
            .into(),
        }
    }
}

/// Which widget of another panel this is.
fn key_of(lang: &str, item: &Item) -> Option<Key> {
    let of = |item: &Item| Key { computer: item.computer_id.clone(), panel: item.panel_id.clone(), lang: lang.into(), ask: item.ask() };
    (item.source == From::Panel).then(|| of(item))
}

/// Why nothing of a computer can be shown.
fn why_not(shown: Shown, computer: &str) -> Option<String> {
    let Some((_, name, online)) = shown.computers().find(|(id, ..)| *id == computer) else { return Some(shown.say("tile.computerRemoved")) };
    (!online).then(|| shown.say_with("tile.offline", &[("name", &name)]))
}

fn said<T: DeserializeOwned>(value: Value) -> Option<T> {
    serde_json::from_value(value).inspect_err(|error| eprintln!("not what's said here: {error}")).ok()
}

fn button(shown: Shown, words: &str, variant: PaperButtonVariant, act: Act) -> Node {
    let size = if variant == PaperButtonVariant::Text { ControlSize::Tiny } else { ControlSize::default() };
    PaperButton { variant, size, on_click: Action::new(act), children: nodes![shown.say(words)], ..Default::default() }.into()
}

fn no_room(shown: Shown, view: u64, window: &Window, item: &Item) {
    let offered = item.id.split_once('/').and_then(|(source, id)| offered(shown, source).into_iter().find(|own| own.id == id));
    let Some(widget) = offered else { return };
    let has_smaller = widget.sizes.iter().any(|own| own.w * own.h < item.size.w * item.size.h);
    let message = match (window.room.phone, has_smaller) {
        (true, true) => "home.noRoomPhoneSmaller",
        (true, false) => "home.noRoomPhone",
        (false, true) => "home.noRoomSmaller",
        (false, false) => "home.noRoomMove",
    };
    let title = shown.say_with("home.noRoom", &[("name", &widget.name), ("size", &size_name(item.size))]);
    let toast = Toast { title, message: shown.say(message), variant: ToastVariant::Warning, ..Default::default() };
    shown.panel.say(view, &ViewMessage::Toast(toast));
}

/// Opens a panel in a window. It shows what's on every computer, but has to be on this one.
fn open(shown: Shown, view: u64, id: String, at: String, with: Option<(Action, FilesOffered)>) {
    let own = shown.panel.own();
    let is_here = id == SETTINGS || shown.panels(&own.id).is_none_or(|mut all| all.any(|own| own.id == id));
    let message = if is_here {
        ViewMessage::Open { panel: id, at, with }
    } else {
        let on = shown.computers().find(|(computer, ..)| shown.panels(computer).is_some_and(|mut all| all.any(|own| own.id == id)));
        let name = shown.panel_name(on.map_or(&own.id, |(computer, ..)| computer), &id);
        if let Some((_, FilesOffered { offer, .. })) = with {
            shown.panel.say(view, &ViewMessage::Taken { offer, undone: true, why: String::new() });
        }
        let title = Loss::NoPanel.say(shown.lang, &name, &own.name).0;
        ViewMessage::Toast(Toast { title, variant: ToastVariant::Warning, ..Default::default() })
    };
    shown.panel.say(view, &message);
}

fn new_id() -> String {
    let mut bytes = [0; 8];
    getrandom::fill(&mut bytes).expect("the system has random numbers");
    format!("{:016x}", u64::from_le_bytes(bytes))
}

/// Runs it, as `papercrane panel` does.
#[tokio::main(flavor = "current_thread")]
pub async fn main() -> ExitCode {
    let mut panel = match Panel::connect().await {
        Ok(panel) => panel,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    gone::bring_old_home(&mut panel);
    let (mut home, mut windows) = (Home::default(), HashMap::<u64, Window>::new());
    let mut again = None;
    loop {
        let event = select! {
            event = panel.next() => event,
            () = sleep_until(again.unwrap_or_else(Instant::now)), if again.is_some() => Some(Event::Computers),
        };
        let Some(event) = event else { return ExitCode::SUCCESS };
        match event {
            Event::Opened { view, lang, .. } => {
                let window = windows.entry(view).or_default();
                (window.lang, window.is_here) = (lang, panel.is_here(view));
            }
            Event::Closed { view } => drop(windows.remove(&view)),
            Event::Said { view, message } => {
                if let ViewMessage::Act { on, value } = *message
                    && let Some(window) = windows.get_mut(&view)
                {
                    match on.read() {
                        Ok(act) => home.act(&mut panel, view, window, act, value),
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            Event::Line { line, .. } => {
                if !home.sources.is_up(line) {
                    home.guests.is_up(line);
                }
            }
            Event::Heard { line, message } => {
                if !home.sources.hear(line, &message)
                    && let Some(wish) = home.guests.hear(&mut panel, line, message)
                    && let Some(window) = windows.get(&wish.window)
                {
                    let shown = Shown { lang: &window.lang, is_here: window.is_here, panel: &panel, sources: &home.sources };
                    match wish.message {
                        ViewMessage::Open { panel, at, with } => open(shown, wish.window, panel, at, with),
                        message => panel.say(wish.window, &message),
                    }
                }
            }
            Event::Lost { line, why } => {
                if !home.sources.lost(line, &why) {
                    home.guests.lost(line, why);
                }
            }
            Event::NotShared { key, why } => home.not_kept(&key, why),
            Event::Own(Control::Icon { panel: of, data }) => {
                if let Ok(icon) = BASE64.decode(data) {
                    home.icons.insert(of, panel.picture(icon));
                }
            }
            _ => {}
        }
        home.ask_icons(&mut panel);
        again = home.settle(&mut panel, &windows);
        for (view, window) in &windows {
            let root = home.draw(&panel, window);
            panel.show(*view, root);
        }
    }
}
