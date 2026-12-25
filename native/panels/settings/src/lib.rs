//! Paperboard's settings, for all of the computers that act as one.
mod computer;
mod computers;
mod help;
mod own;
mod places;
mod report;

use std::{collections::HashMap, fmt::Display, process::ExitCode, sync::LazyLock};

use paper::{
    Direction, ListVariant, ModalSize, Node, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperModal, PaperPage, PaperPanel, Toast, ToastVariant,
    ViewMessage,
    lang::Strings,
    nodes,
    panel::{Event, Panel},
    strings,
};
use serde::{Deserialize, Serialize};
use tokio::{select, sync::mpsc};

use crate::{computers::Computers, help::Help, own::Own, places::Places};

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
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Page {
    #[default]
    General,
    Appearance,
    Computers,
    Backups,
    Endpoints,
    Help,
}

impl Page {
    /// Each with its icon and the key of its name, in the order of the menu.
    const ALL: [(Self, &str, &str); 6] = [
        (Self::General, "tune", "generalPage"),
        (Self::Appearance, "palette", "appearancePage"),
        (Self::Computers, "devices", "computers"),
        (Self::Backups, "backup", "backups"),
        (Self::Endpoints, "link", "endpointsPage"),
        (Self::Help, "help", "helpPage"),
    ];
}

#[derive(Default)]
struct Window {
    lang: String,
    page: Page,
    /// The ID of the one whose own page is open, in `Computers`.
    computer: String,
    computers: computers::Dialog,
    places: places::Dialog,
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
fn draw(panel: &Panel, window: &Window, computers: &Computers, places: &Places, own: &Own) -> Node {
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
        (Page::General, _) => (own.general(window), Own::folder_dialog(window)),
        (Page::Appearance, _) => (own.appearance(window), None),
        (Page::Endpoints, _) => (own.endpoints(window), own.dialog(window)),
        (Page::Help, _) => (Help::page(window), Help::dialog(window)),
    };
    let page = PaperPage { key: format!("{} {}", name(window.page), window.computer), children, ..Default::default() };
    let modal = PaperModal {
        key: "settings".into(),
        title: window.say("title"),
        size: ModalSize::Full,
        fill: true,
        crumbs: title.into_iter().chain(computer.map(|own| own.name.clone())).collect(),
        on_navigate: paper::Action::new(Act::GoUp),
        on_back: if computer.is_some() { paper::Action::new(Act::Go) } else { paper::Action::default() },
        on_close: paper::Action::new(Act::Close),
        children: nodes![PaperPanel { key: "pages".into(), menu: nodes![menu], children: nodes![page] }],
        ..Default::default()
    };
    PaperFlex { children: [modal.into()].into_iter().chain(dialog).collect(), ..Default::default() }.into()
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
    let mut windows: HashMap<u64, Window> = HashMap::new();
    loop {
        let event = select! {
            event = panel.next() => event,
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
        };
        let Some(event) = event else { return ExitCode::SUCCESS };
        match event {
            Event::Opened { view, lang, at } => {
                let window = windows.entry(view).or_default();
                window.lang = lang;
                // A page's name, and a computer's ID after `computers/`
                let (page, computer) = at.split_once('/').unwrap_or((&at, ""));
                if let Ok(page) = serde_json::from_value(page.into()) {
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
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            Event::Own(news) => {
                own.on_news(&mut panel, &mut windows, &news);
                computers.on_news(&panel, &mut windows, news);
            }
            _ => {}
        }
        computers.settle(&panel, &windows);
        places.settle(&panel, &windows);
        for (view, window) in &windows {
            let root = draw(&panel, window, &computers, &places, &own);
            panel.show(*view, root);
        }
    }
}
