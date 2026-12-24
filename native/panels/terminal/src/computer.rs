//! A computer as the windows here see it: its tabs, and for another one, the line to its Terminal.
use std::collections::{BTreeMap, HashMap};

use paper::{ComputerInfo, Loss, Trouble, ViewMessage, panel::Panel};

use crate::{
    session::next_stream,
    words::{Change, Say, State},
};

pub struct Computer {
    pub info: ComputerInfo,
    pub state: State,
    /// What windows know its sessions' terminals by.
    pub streams: BTreeMap<String, u32>,
    /// `None` while it answers.
    pub away: Option<Away>,
    line: Option<Line>,
    relays: Vec<Relay>,
    /// Numbers what's asked and shown there. Never the same twice, so what was said on a line that
    /// broke isn't taken for something newer.
    next: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Away {
    /// It hasn't been heard yet.
    Connecting,
    Lost(Loss),
}

struct Line {
    id: u64,
    open: bool,
    /// What it was asked, and hasn't answered.
    asked: HashMap<u32, Asked>,
}

/// What to do in a window once something is done.
#[derive(Clone, Debug, PartialEq)]
pub struct Asked {
    pub view: u64,
    /// The words for when it can't be.
    pub title: &'static str,
    pub then: Then,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Then {
    Nothing,
    /// Shows this tab.
    Show(String),
    CloseDialog,
}

/// A session there in a window here.
struct Relay {
    view: u64,
    /// The window's name for it.
    stream: u32,
    session: String,
    /// The name for it on the line.
    there: u32,
    size: (u16, u16),
    lang: String,
}

impl Computer {
    /// This computer, whose tabs are at hand.
    pub fn own(info: ComputerInfo) -> Self {
        Self { info, state: State::default(), streams: BTreeMap::new(), away: None, line: None, relays: Vec::new(), next: 0 }
    }

    pub fn other(info: ComputerInfo) -> Self {
        Self { away: Some(Away::Connecting), ..Self::own(info) }
    }

    /// Whether this is what windows know one of its terminals by.
    pub fn has(&self, stream: u32) -> bool {
        self.streams.values().any(|own| *own == stream)
    }

    pub fn line(&self) -> Option<u64> {
        self.line.as_ref().map(|line| line.id)
    }

    /// The line, while something can be said on it.
    fn open_line(&self) -> Option<u64> {
        self.line.as_ref().filter(|line| line.open).map(|line| line.id)
    }

    /// Opens a line, if there's none yet.
    pub fn call(&mut self, panel: &mut Panel) {
        if self.line.is_none() {
            self.line = Some(Line { id: panel.call(&self.info.id), open: false, asked: HashMap::new() });
        }
    }

    /// The line is there, so everything that windows here show is asked for.
    pub fn begin(&mut self, panel: &Panel) {
        let Some(line) = &mut self.line else { return };
        line.open = true;
        let id = line.id;
        for relay in &mut self.relays {
            self.next += 1;
            relay.there = self.next;
            relay.begin(panel, id);
        }
    }

    /// The line broke. Returns what will never be answered.
    pub fn lose(&mut self, why: Loss) -> Vec<Asked> {
        self.away = Some(Away::Lost(why));
        let Some(line) = &mut self.line else { return Vec::new() };
        line.open = false;
        std::mem::take(&mut line.asked).into_values().collect()
    }

    /// What it said about its terminals.
    pub fn take(&mut self, panel: &Panel, state: State) {
        self.away = None;
        // It may close a tab that nobody shows, so this is how a window hears so
        self.relays.retain(|relay| {
            let there = state.live.contains_key(&relay.session);
            if !there {
                panel.end_stream(relay.view, relay.stream);
            }
            there
        });
        self.streams.retain(|session, _| state.live.contains_key(session));
        for session in state.live.keys() {
            self.streams.entry(session.clone()).or_insert_with(next_stream);
        }
        self.state = state;
    }

    pub fn ask(&mut self, panel: &Panel, change: Change, asked: Asked) {
        if let Some(line) = &mut self.line {
            self.next += 1;
            line.asked.insert(self.next, asked);
            panel.tell(line.id, &Say::Do { ask: self.next, change });
        }
    }

    pub fn answered(&mut self, ask: u32) -> Option<Asked> {
        self.line.as_mut()?.asked.remove(&ask)
    }

    /// Why nothing can be done there: a title and a message.
    pub fn why_not(&self, lang: &str) -> Option<(String, String)> {
        let connecting = Loss::Away { why: Trouble::Unreachable { detail: String::new() } };
        let why = match self.away.as_ref()? {
            Away::Connecting => &connecting,
            Away::Lost(why) => why,
        };
        Some(why.say(lang, "Terminal", &self.info.name))
    }

    // Its terminals in windows here

    /// What a window said about one of its terminals.
    pub fn hear(&mut self, panel: &Panel, view: u64, lang: &str, message: ViewMessage) {
        let (ViewMessage::Resize { stream, .. } | ViewMessage::Drawn { stream, .. } | ViewMessage::Answer { stream, .. }) = message else { return };
        let line = self.open_line();
        let known = self.relays.iter().position(|relay| (relay.view, relay.stream) == (view, stream));
        let place = known.or_else(|| {
            let session = self.streams.iter().find(|(_, own)| **own == stream)?.0.clone();
            self.next += 1;
            self.relays.push(Relay { view, stream, session, there: self.next, size: (0, 0), lang: lang.into() });
            Some(self.relays.len() - 1)
        });
        let Some(relay) = place.and_then(|place| self.relays.get_mut(place)) else { return };
        if let ViewMessage::Resize { cols, rows, .. } = message {
            relay.size = (cols, rows);
        }
        let Some(line) = line else { return };
        if known.is_none() {
            return relay.begin(panel, line);
        }
        let there = relay.there;
        panel.say(
            line,
            &match message {
                ViewMessage::Resize { cols, rows, .. } => ViewMessage::Resize { stream: there, cols, rows },
                ViewMessage::Drawn { bytes, .. } => ViewMessage::Drawn { stream: there, bytes },
                ViewMessage::Answer { text, .. } => ViewMessage::Answer { stream: there, text },
                _ => return,
            },
        );
    }

    pub fn typed(&self, panel: &Panel, view: u64, stream: u32, bytes: &[u8]) {
        let relay = self.relays.iter().find(|relay| (relay.view, relay.stream) == (view, stream));
        if let (Some(line), Some(relay)) = (self.open_line(), relay) {
            panel.stream(line, relay.there, bytes);
        }
    }

    /// What a terminal there printed, for the window that shows it.
    pub fn printed(&mut self, panel: &Panel, there: u32, bytes: &[u8]) {
        let Some(place) = self.relays.iter().position(|relay| relay.there == there) else { return };
        let relay = &self.relays[place];
        if bytes.is_empty() {
            panel.end_stream(relay.view, relay.stream);
            self.relays.swap_remove(place);
        } else {
            panel.stream(relay.view, relay.stream, bytes);
        }
    }

    pub fn screen(&self, panel: &Panel, message: ViewMessage) {
        if let ViewMessage::Screen { stream: there, cols, rows, past } = message
            && let Some(relay) = self.relays.iter().find(|relay| relay.there == there)
        {
            panel.say(relay.view, &ViewMessage::Screen { stream: relay.stream, cols, rows, past });
        }
    }

    /// A window is gone, or knows nothing anymore of what it showed.
    pub fn unwatch(&mut self, panel: &Panel, view: u64) {
        let line = self.open_line();
        for relay in self.relays.extract_if(.., |relay| relay.view == view) {
            if let Some(line) = line {
                panel.tell(line, &Say::Unwatch { stream: relay.there });
            }
        }
    }

    /// It isn't one of the group anymore, or nobody looks.
    pub fn leave(&mut self, panel: &mut Panel) {
        for relay in self.relays.drain(..) {
            panel.end_stream(relay.view, relay.stream);
        }
        if let Some(line) = self.line.take() {
            panel.hang_up(line.id);
            self.away = Some(Away::Connecting);
        }
    }
}

impl Relay {
    fn begin(&self, panel: &Panel, line: u64) {
        panel.tell(line, &Say::Watch { stream: self.there, session: self.session.clone(), lang: self.lang.clone() });
        let (cols, rows) = self.size;
        panel.say(line, &ViewMessage::Resize { stream: self.there, cols, rows });
    }
}
