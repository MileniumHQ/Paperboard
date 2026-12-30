//! Paperboard's settings, for all of the computers that act as one.
mod account;
mod computer;
mod computers;
mod help;
mod library;
mod own;
mod panels;
mod paperboard;
mod places;
mod report;
mod scripts;
mod updates;
mod upload;

use std::{collections::HashMap, fmt::Display, process::ExitCode, sync::LazyLock};

use paper::{
    Control, Direction, ListVariant, ModalSize, Node, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperModal, PaperPage, PaperPanel, Toast, ToastVariant,
    ViewMessage,
    files::FromWindows,
    lang::Strings,
    nodes,
    panel::{Event, Panel},
    strings,
};
use serde::{Deserialize, Serialize};
use tokio::{select, sync::mpsc};

use crate::{
    account::Account, computers::Computers, help::Help, library::Library, own::Own, paperboard::Paperboard, places::Places, scripts::Scripts, updates::Updates,
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
enum Act {
    /// To a `Page`.
    Go,
    /// To one of the names over the dialog.
    GoUp,
    Close,
    Computers(computers::Act),
    Places(places::Act),
    Own(own::Act),
    Help(help::Act),
    Library(library::Act),
    Upload(upload::Act),
    Panel(panels::Act),
    Updates(updates::Act),
    Scripts(scripts::Act),
    Account(account::Act),
}

/// What came of something that was asked.
enum News {
    Library(library::Heard),
    /// For the window that asked, as is the last.
    Panel(u64, panels::Heard),
    Updates(u64, updates::Outcome),
    /// Of the upload with this number. The window's offer isn't needed anymore when it's named.
    Upload(u64, u64, String, upload::Heard),
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Page {
    #[default]
    General,
    Appearance,
    Updates,
    Computers,
    Backups,
    Scripts,
    Endpoints,
    Help,
}

impl Page {
    /// Each with its icon and the key of its name, in the order of the menu.
    const ALL: [(Self, &str, &str); 8] = [
        (Self::General, "tune", "generalPage"),
        (Self::Appearance, "palette", "appearancePage"),
        (Self::Updates, "update", "updatesPage"),
        (Self::Computers, "devices", "computers"),
        (Self::Backups, "backup", "backups"),
        (Self::Scripts, "code", "scripts.title"),
        (Self::Endpoints, "link", "endpointsPage"),
        (Self::Help, "help", "helpPage"),
    ];
}

/// What a window shows over Home.
#[derive(Default)]
enum Over {
    #[default]
    Settings,
    Library,
    Account,
    Panel(panels::Dialog),
}

#[derive(Default)]
struct Window {
    lang: String,
    /// It's on this computer, and not in a browser.
    is_here: bool,
    over: Over,
    library: library::Place,
    upload: upload::Dialog,
    account: account::Place,
    page: Page,
    /// The ID of the one whose own page is open, in `Computers`.
    computer: String,
    computers: computers::Dialog,
    places: places::Dialog,
    scripts: scripts::Place,
    own: own::Dialog,
    help: help::Dialog,
}

impl Window {
    fn say(&self, key: &str) -> String {
        self.say_with(key, &[])
    }

    fn say_with(&self, key: &str, values: &[(&str, &dyn Display)]) -> String {
        WORDS.get(&self.lang, key, values)
    }

    /// Several names, as words say them after each other.
    fn names(&self, all: &[&str]) -> String {
        let join = |key: &str, first: &str, last: &str| self.say_with(&format!("names.{key}"), &[("first", &first), ("last", &last)]);
        match all {
            [] => String::new(),
            [one] => one.to_string(),
            [first, last] => join("two", first, last),
            [first, between @ .., last] => join("last", &between.iter().fold(first.to_string(), |all, name| join("more", &all, name)), last),
        }
    }

    fn toast(&self, panel: &Panel, view: u64, variant: ToastVariant, title: String, message: String) {
        panel.say(view, &ViewMessage::Toast(Toast { title, message, variant, ..Default::default() }));
    }
}

fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

/// Something's name, among other words.
fn bold(name: &str) -> String {
    format!("\x1b[1m{name}\x1b[0m")
}

/// A dialog over Home, with a page for each part of the settings.
fn draw(panel: &Panel, window: &Window, computers: &Computers, places: &Places, scripts: &Scripts, own: &Own, updates: &Updates) -> Vec<Node> {
    let name = |page: Page| serde_json::to_value(page).ok().and_then(|name| name.as_str().map(String::from)).unwrap_or_default();
    let item = |(page, symbol, words): (Page, &str, &str)| {
        Node::from(PaperListItem { value: name(page), icon: symbol.into(), children: window.say(words), ..Default::default() })
    };
    let title = Page::ALL.iter().find(|(page, ..)| *page == window.page).map(|(.., words)| window.say(words));
    let menu = PaperList {
        key: "pages".into(),
        variant: ListVariant::Menu,
        direction: Direction::Horizontal,
        value: name(window.page),
        on_value_change: paper::Action::new(Act::Go),
        children: Page::ALL.map(item).into(),
        ..Default::default()
    };
    let computer = computers::all(panel).find(|own| window.page == Page::Computers && own.id == window.computer);
    let (children, dialog) = match (window.page, computer) {
        (Page::Computers, Some(own)) => (computers.pages.draw(panel, window, own), computers.dialog(panel, window)),
        (Page::Computers, None) => (computers.list(panel, window), computers.dialog(panel, window)),
        (Page::Backups, _) => (places.list(panel, window), places.dialog(panel, window)),
        (Page::Scripts, _) => (scripts.list(window), None),
        (Page::General, _) => (own.general(window), Own::folder_dialog(window)),
        (Page::Appearance, _) => (own.appearance(window), None),
        (Page::Updates, _) => (updates.page(window), None),
        (Page::Endpoints, _) => (own.endpoints(window), own.dialog(window)),
        (Page::Help, _) => (Help::page(window), Help::dialog(window)),
    };
    let page = PaperPage { key: format!("{} {}", name(window.page), window.computer), children, ..Default::default() };
    let modal = PaperModal {
        key: "settings".into(),
        title: window.say("title"),
        size: ModalSize::Full,
        fill: true,
        crumbs: title.into_iter().chain(computer.map(|own| computers::called(panel, window, own))).collect(),
        on_navigate: paper::Action::new(Act::GoUp),
        on_back: if computer.is_some() { paper::Action::new(Act::Go) } else { paper::Action::default() },
        on_close: paper::Action::new(Act::Close),
        children: nodes![PaperPanel { key: "pages".into(), menu: nodes![menu], children: nodes![page] }],
        ..Default::default()
    };
    let over = if window.page == Page::Scripts { scripts.over(window) } else { Vec::new() };
    [modal.into()].into_iter().chain(dialog).chain(over).collect()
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
    let (news, mut heard) = mpsc::unbounded_channel();
    let (paused, mut pauses) = mpsc::unbounded_channel();
    let mut computers = Computers::new(paused);
    let mut places = Places::new(&mut panel, news);
    let (news, mut helped) = mpsc::unbounded_channel();
    let (mut own, help) = (Own::new(&mut panel), Help { news });
    let (news, mut asked) = mpsc::unbounded_channel();
    let (mut library, mut updates, mut paperboard) = (Library::new(&mut panel, news.clone()), Updates::default(), Paperboard::new(news));
    let mut account = Account::new(&mut panel);
    let mut scripts = Scripts::new(&mut panel).await;
    let mut files = FromWindows::default();
    let mut windows: HashMap<u64, Window> = HashMap::new();
    loop {
        let event = select! {
            event = panel.next() => match event.map(|event| files.hear(&panel, event)) {
                Some(None) => continue,
                event => event.flatten(),
            },
            Some(news) = heard.recv() => {
                places.on_news(&panel, &mut windows, news);
                Some(Event::BackupPlaces)
            }
            Some(paused) = pauses.recv() => {
                computers.on_pause(&panel, &mut windows, paused);
                Some(Event::BackupPlaces)
            }
            Some((view, news)) = helped.recv() => {
                help.on_news(&panel, &mut windows, view, news);
                Some(Event::BackupPlaces)
            }
            news = scripts.next() => {
                scripts.on_news(&mut panel, &mut windows, news);
                Some(Event::BackupPlaces)
            }
            () = account.is_time() => {
                account.look(&panel, &windows);
                continue;
            }
            Some(news) = asked.recv() => {
                match news {
                    News::Library(heard) => library.on_news(&mut panel, &windows, &own, heard),
                    News::Panel(view, heard) => panels::on_news(&mut panel, &mut paperboard, &mut windows, &own, view, heard),
                    News::Upload(view, number, offer, heard) => {
                        if !offer.is_empty() {
                            panel.say(view, &ViewMessage::Taken { offer, undone: false, why: String::new() });
                        }
                        upload::on_news(&mut panel, &mut paperboard, &mut windows, view, number, heard);
                    }
                    News::Updates(view, outcome) => updates.on_news(&panel, &windows, view, outcome),
                }
                Some(Event::BackupPlaces)
            }
        };
        let Some(event) = event else { return ExitCode::SUCCESS };
        if paperboard.hear(&mut panel, &event) {
            continue;
        }
        let event = scripts.hear(&mut panel, &mut windows, event).unwrap_or(Event::BackupPlaces);
        match event {
            Event::Opened { view, lang, at } => {
                let window = windows.entry(view).or_default();
                (window.lang, window.is_here) = (lang, panel.is_here(view));
                // A page's name, and a computer's ID after `computers/`
                let (page, computer) = at.split_once('/').unwrap_or((&at, ""));
                window.over = panels::Dialog::at(&mut panel, &mut paperboard, &own, view, &window.lang, &at).map_or(Over::Settings, Over::Panel);
                if page == "library" {
                    window.over = Over::Library;
                    window.library = library::Place::new(computer);
                    library.open();
                } else if page == "account" {
                    account.open(&panel, view, window);
                } else if let Ok(page) = serde_json::from_value(page.into()) {
                    (window.page, window.computer) = (page, computer.into());
                }
            }
            Event::Closed { view } => drop(windows.remove(&view)),
            Event::Said { view, message } => {
                if let ViewMessage::Act { on, value } = *message
                    && let Some(window) = windows.get_mut(&view)
                {
                    match on.read() {
                        Ok(Act::Go) => {
                            // Without one it's back to the list that a computer is in
                            window.page = serde_json::from_value(value).unwrap_or(window.page);
                            window.computer.clear();
                        }
                        Ok(Act::GoUp) if matches!(window.over, Over::Library) => window.library.panel = None,
                        Ok(Act::GoUp) => {
                            if value == 0 {
                                window.page = Page::default();
                            }
                            window.computer.clear();
                        }
                        Ok(Act::Close) => panel.say(view, &ViewMessage::Close),
                        Ok(Act::Computers(act)) => computers.act(&panel, view, window, act, &value),
                        Ok(Act::Places(act)) => places.act(&panel, view, window, act, &value),
                        Ok(Act::Own(act)) => own.act(&panel, view, window, act, &value),
                        Ok(Act::Help(act)) => help.act(&panel, &own, view, window, act, &value),
                        Ok(Act::Library(act)) => library.act(&mut panel, &mut paperboard, view, window, act, &value),
                        Ok(Act::Scripts(act)) => scripts.act(&mut panel, &mut windows, view, act, value),
                        Ok(Act::Upload(act)) => window.upload.act(&mut panel, &mut paperboard, view, &window.lang, act, value),
                        Ok(Act::Account(act)) => account.act(&panel, view, window, act, &value),
                        Ok(Act::Panel(act)) => {
                            if let Over::Panel(dialog) = &mut window.over {
                                dialog.act(&mut panel, &mut paperboard, view, &window.lang, act, &value);
                            }
                        }
                        Ok(Act::Updates(updates::Act::Now)) => updates.now(&mut panel, &mut paperboard, view, window),
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            Event::Own(Control::CloudSays { ask, news }) => account.on_news(&panel, &mut windows, ask, news),
            Event::Own(news) => {
                own.on_news(&mut panel, &mut windows, &news);
                computers.on_news(&panel, &mut windows, news);
            }
            _ => {}
        }
        computers.settle(&panel, &windows);
        places.settle(&panel, &windows);
        scripts.settle(&mut panel, &mut windows);
        library.settle(&mut panel, &own, &mut windows);
        account.settle(&panel, &windows);
        for (view, window) in &windows {
            let children = match &window.over {
                Over::Settings => draw(&panel, window, &computers, &places, &scripts, &own, &updates),
                Over::Library => library.draw(&panel, window, &own),
                Over::Account => account.draw(window),
                Over::Panel(dialog) => vec![dialog.draw(&panel, window, &own)],
            };
            panel.show(*view, PaperFlex { children, ..Default::default() }.into());
        }
    }
}
