//! Paperboard's settings, for all of the computers that act as one.
mod computers;
mod places;

use std::{collections::HashMap, fmt::Display, process::ExitCode, sync::LazyLock};

use paper::{
    ListVariant, Node, PaperIcon, PaperList, PaperListItem, PaperPanel, Toast, ToastVariant, ViewMessage,
    lang::Strings,
    nodes,
    panel::{Event, Panel},
    strings,
};
use serde::{Deserialize, Serialize};
use tokio::{select, sync::mpsc};

use crate::{computers::Computers, places::Places};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
enum Act {
    /// To a `Page`.
    Go,
    Computers(computers::Act),
    Places(places::Act),
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Page {
    #[default]
    Computers,
    Backups,
}

#[derive(Default)]
struct Window {
    lang: String,
    page: Page,
    computers: computers::Dialog,
    places: places::Dialog,
}

impl Window {
    fn say(&self, key: &str) -> String {
        self.say_with(key, &[])
    }

    fn say_with(&self, key: &str, values: &[(&str, &dyn Display)]) -> String {
        WORDS.get(&self.lang, key, values)
    }

    fn toast(&self, panel: &Panel, view: u64, variant: ToastVariant, title: &str, message: String) {
        panel.say(view, &ViewMessage::Toast(Toast { title: self.say(title), message, variant, ..Default::default() }));
    }
}

fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

fn draw(panel: &Panel, window: &Window, computers: &Computers, places: &Places) -> Node {
    let item = |value: &str, symbol: &str, words: &str| {
        Node::from(PaperListItem { value: value.into(), icon: symbol.into(), children: window.say(words), ..Default::default() })
    };
    let menu = PaperList {
        key: "pages".into(),
        variant: ListVariant::Menu,
        value: if window.page == Page::Computers { "computers" } else { "backups" }.into(),
        on_value_change: paper::Action::new(Act::Go),
        children: vec![item("computers", "devices", "computers"), item("backups", "backup", "places.title")],
        ..Default::default()
    };
    let children = match window.page {
        Page::Computers => computers.draw(panel, window),
        Page::Backups => places.draw(panel, window),
    };
    PaperPanel { key: "settings".into(), menu: nodes![menu], children }.into()
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let mut panel = match Panel::connect().await {
        Ok(panel) => panel,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    let (news, mut heard) = mpsc::unbounded_channel();
    let mut computers = Computers::default();
    let mut places = Places::new(&mut panel, news);
    let mut windows: HashMap<u64, Window> = HashMap::new();
    loop {
        let event = select! {
            event = panel.next() => event,
            Some(news) = heard.recv() => {
                places.on_news(&panel, &mut windows, news);
                Some(Event::BackupPlaces)
            }
        };
        let Some(event) = event else { return ExitCode::SUCCESS };
        match event {
            Event::Opened { view, lang } => windows.entry(view).or_default().lang = lang,
            Event::Closed { view } => drop(windows.remove(&view)),
            Event::Said { view, message } => {
                if let ViewMessage::Act { on, value } = *message
                    && let Some(window) = windows.get_mut(&view)
                {
                    match on.read() {
                        Ok(Act::Go) => {
                            if let Ok(page) = serde_json::from_value(value) {
                                window.page = page;
                            }
                        }
                        Ok(Act::Computers(act)) => computers.act(&panel, view, window, act, &value),
                        Ok(Act::Places(act)) => places.act(&panel, view, window, act, &value),
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            Event::Group(news) => computers.on_news(&panel, &mut windows, news),
            _ => {}
        }
        computers.settle(&panel, &windows);
        places.settle(&panel, &windows);
        for (view, window) in &windows {
            let root = draw(&panel, window, &computers, &places);
            panel.show(*view, root);
        }
    }
}
