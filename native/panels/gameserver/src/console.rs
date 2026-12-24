//! What a server printed last, for everyone who shows it.
use std::collections::{HashMap, VecDeque};

use paper::{CONSOLE_LINES, ConsoleLine, ConsoleLineType, everywhere::Watcher, panel::Panel};

/// How much a window may have waiting. One that falls behind misses the middle of a flood.
const UNDRAWN: u64 = 256 * 1024;
/// The longest line, in characters.
const LONGEST: usize = 8000;

/// One of those who show it.
struct Watch {
    /// The line it gets next, counted from the first there ever was.
    next: u64,
    undrawn: u64,
}

pub struct Console {
    /// As they are sent.
    lines: VecDeque<String>,
    /// How many are gone. Never none, so that whoever has nothing yet has missed some.
    gone: u64,
    watching: HashMap<Watcher, Watch>,
}

fn sent(r#type: ConsoleLineType, content: String) -> String {
    serde_json::to_string(&ConsoleLine { r#type, content }).expect("a line is always JSON") + "\n"
}

impl Default for Console {
    fn default() -> Self {
        Self { lines: VecDeque::new(), gone: 1, watching: HashMap::new() }
    }
}

impl Console {
    /// `send` tells those who show it.
    pub fn add(&mut self, kind: ConsoleLineType, text: &str) {
        self.lines.push_back(sent(kind, text.chars().take(LONGEST).collect()));
        if self.lines.len() > CONSOLE_LINES {
            self.lines.pop_front();
            self.gone += 1;
        }
    }

    pub fn clear(&mut self) {
        self.gone += self.lines.len() as u64 + 1;
        self.lines.clear();
    }

    pub fn send(&mut self, panel: &Panel) {
        let end = self.gone + self.lines.len() as u64;
        for ((view, stream), watch) in self.watching.iter_mut().filter(|(_, watch)| watch.undrawn < UNDRAWN && watch.next < end) {
            let mut text = String::new();
            if watch.next < self.gone {
                text = sent(ConsoleLineType::Clear, String::new());
                watch.next = self.gone;
            }
            text.extend(self.lines.range((watch.next - self.gone) as usize..).map(String::as_str));
            watch.next = end;
            watch.undrawn += text.len() as u64;
            panel.stream(*view, *stream, text.as_bytes());
        }
    }

    /// It has none of the lines yet.
    pub fn watch(&mut self, panel: &Panel, by: Watcher) {
        self.watching.insert(by, Watch { next: 0, undrawn: 0 });
        self.send(panel);
    }

    pub fn unwatch(&mut self, gone: impl Fn(Watcher) -> bool) {
        self.watching.retain(|watcher, _| !gone(*watcher));
    }

    pub fn drawn(&mut self, panel: &Panel, by: Watcher, bytes: u64) {
        if let Some(watch) = self.watching.get_mut(&by) {
            watch.undrawn = watch.undrawn.saturating_sub(bytes);
            self.send(panel);
        }
    }
}
