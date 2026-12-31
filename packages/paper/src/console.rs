//! What a program printed last, for everyone who shows it with a `PaperConsole`.
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use tokio::{io::AsyncWriteExt, sync::watch};

use crate::{ConsoleLine, ConsoleLineType, FileInfo, files::Source, styled::Styled};

/// What a console and its lines are fetched by: `console/<name>`.
pub const FILE: &str = "console";
/// How many lines are kept for whoever looks later.
const KEPT: usize = 1000;
/// The longest line, in characters.
pub const LONGEST: usize = 8000;

struct Held {
    /// As they are sent.
    lines: VecDeque<String>,
    /// How many are gone. Never none, so that whoever has nothing yet has missed some.
    gone: u64,
}

#[derive(Clone)]
pub struct Console {
    held: Arc<Mutex<Held>>,
    changed: watch::Sender<()>,
}

pub fn sent(r#type: ConsoleLineType, content: &str) -> String {
    let content = content.char_indices().nth(LONGEST).map_or(content, |(end, _)| &content[..end]).into();
    serde_json::to_string(&ConsoleLine { r#type, content }).expect("a line is always JSON") + "\n"
}

fn read(held: &Mutex<Held>) -> MutexGuard<'_, Held> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Default for Console {
    fn default() -> Self {
        Self { held: Arc::new(Mutex::new(Held { lines: VecDeque::new(), gone: 1 })), changed: watch::Sender::default() }
    }
}

impl Console {
    pub fn add(&self, kind: ConsoleLineType, text: &str) {
        let mut held = read(&self.held);
        held.lines.push_back(sent(kind, text));
        if held.lines.len() > KEPT {
            held.lines.pop_front();
            held.gone += 1;
        }
        self.changed.send_replace(());
    }

    pub fn clear(&self) {
        let mut held = read(&self.held);
        held.gone += held.lines.len() as u64 + 1;
        held.lines.clear();
        self.changed.send_replace(());
    }

    /// The last so many lines.
    pub fn last(&self, many: usize) -> Vec<ConsoleLine> {
        let held = read(&self.held);
        let lines = held.lines.range(held.lines.len().saturating_sub(many)..);
        lines.map(|line| serde_json::from_str(line).expect("it's what `sent` made")).collect()
    }

    /// The same, as text.
    pub fn last_words(&self, many: usize) -> String {
        self.last(many).iter().map(|line| Styled::read(&line.content).text).collect::<Vec<_>>().join("\n")
    }

    /// All of it, and what's added for as long as it's here. Whoever falls behind misses the middle of a flood.
    pub fn source(&self) -> Source {
        let (held, mut changed) = (self.held.clone(), self.changed.subscribe());
        Source::made(FileInfo { live: true, ..Default::default() }, move |mut out| async move {
            let mut next = 0;
            loop {
                changed.mark_unchanged();
                let text = {
                    let held = read(&held);
                    let mut text = if next < held.gone { sent(ConsoleLineType::Clear, "") } else { String::new() };
                    text.extend(held.lines.range(next.saturating_sub(held.gone) as usize..).map(String::as_str));
                    next = held.gone + held.lines.len() as u64;
                    text
                };
                if out.write_all(text.as_bytes()).await.is_err() || changed.changed().await.is_err() {
                    return Ok(());
                }
            }
        })
    }
}
