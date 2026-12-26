//! One shell with what it has printed, and the windows that show it.
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use paper::{
    ViewMessage,
    everywhere::Watcher,
    history::History,
    keep::{Ask, Found, Heard, Hearing, Kept, Tell},
    panel::Panel,
};
use serde::{Deserialize, Serialize};
use tokio::{
    sync::mpsc::{self, UnboundedSender},
    time::{sleep, timeout},
};

use crate::{
    marks::{Mark, Marks},
    shell, tabs,
    words::Live,
};

/// What happens to a session, by its ID.
pub enum News {
    /// Its shell's keeper said something. What comes after something printed waits until this
    /// panel has dealt with that.
    Heard(String, Heard),
    /// It's a moment later: see `Session::soon`.
    Soon(String),
    /// No window has drawn anything for a while.
    Stalled(String),
}

/// How much may be on its way to a window that hasn't drawn it.
const UNDRAWN: u64 = 1024 * 1024;
/// How long a shell waits for a window to draw before it goes on without it.
const PATIENCE: Duration = Duration::from_secs(2);
/// How long a shell counts as busy after it last did something.
const BUSY: Duration = Duration::from_millis(1500);
const SOON: Duration = Duration::from_millis(300);
/// How long a keeper has to say what it holds.
const ANSWER: Duration = Duration::from_secs(3);

#[derive(Default)]
struct Watch {
    undrawn: u64,
    /// It couldn't keep up. It's shown the end of the history once it has drawn what it has.
    skipped: bool,
}

/// What a shell said it's doing. Its keeper holds this for the next start of this panel, since what
/// said it can be long gone from the history by then.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Doing {
    /// The command running in it, as typed, or empty when the shell didn't say.
    pub command: Option<String>,
    /// It waits for a command, and none has started since.
    pub at_prompt: bool,
}

struct Shell {
    kept: Kept,
    /// Asks for what it prints next.
    more: mpsc::UnboundedSender<()>,
}

pub struct Session {
    id: String,
    pub live: Live,
    shell: Option<Shell>,
    marks: Marks,
    history: History,
    watching: HashMap<Watcher, Watch>,
    /// The shell waits for a window to draw.
    paused: bool,
    active: Instant,
    /// A `News::Soon` is on its way.
    expected: bool,
    news: UnboundedSender<News>,
}

impl Session {
    pub fn new(id: String, news: UnboundedSender<News>) -> Self {
        Self {
            id,
            live: Live::default(),
            shell: None,
            marks: Marks::default(),
            history: History::new(80, 24),
            watching: HashMap::new(),
            paused: false,
            active: Instant::now(),
            expected: false,
            news,
        }
    }

    /// Starts its shell, on an empty screen that begins with `note`.
    pub fn start(&mut self, panel: &Panel, tab: &tabs::Session, note: &str, scripts: &Path) -> Result<()> {
        let size = self.history.size();
        self.history = History::new(size.0, size.1);
        self.history.add(note.as_bytes());
        for (watcher, watch) in &mut self.watching {
            replay(panel, *watcher, &self.history, watch);
        }
        self.marks = Marks::default();
        self.live.doing = Doing::default();
        let command = shell::command(tab.shell.as_deref(), tab.cwd.as_deref().map(Path::new), scripts)?;
        self.have(Kept::start(&self.id, &command, Some(size))?);
        // Its keeper says which program it is a moment later
        self.live.program = Path::new(command.get_program()).file_stem().unwrap_or_default().to_string_lossy().into_owned();
        Ok(())
    }

    /// Goes on with the shell it had when this panel last ran, if that still has one. Returns the
    /// folder it's in, when it said so since.
    pub async fn go_on(&mut self) -> Result<Option<String>> {
        let Found::Runs(kept, mut hearing) = Kept::find(&self.id).await? else { return Ok(None) };
        let mut marks = Vec::new();
        let note = loop {
            match timeout(ANSWER, hearing.next()).await.context("its keeper doesn't answer")? {
                Some(Heard::Told(Tell::Past { cols, rows })) => self.history.resize(cols, rows),
                Some(Heard::Told(Tell::Now { cols, rows, note })) => {
                    self.history.resize(cols, rows);
                    break note;
                }
                Some(Heard::Printed(bytes)) => {
                    marks.extend(self.marks.read(&bytes));
                    self.history.add(&bytes);
                }
                Some(Heard::Told(Tell::Program { .. } | Tell::Ended { .. })) => {}
                Some(Heard::Failed(why)) => bail!(why),
                None => bail!("its keeper said nothing"),
            }
        };
        self.live.doing = serde_json::from_str(&note).unwrap_or_default();
        self.have((kept, hearing));
        // These are newer than the note, or what it was made from
        for mark in &marks {
            self.hear(mark);
        }
        Ok(marks.into_iter().rev().find_map(|mark| if let Mark::Folder(folder) = mark { Some(folder) } else { None }))
    }

    fn have(&mut self, (kept, mut hearing): (Kept, Hearing)) {
        let (more, mut asked) = mpsc::unbounded_channel();
        let (news, id) = (self.news.clone(), self.id.clone());
        tokio::spawn(async move {
            while let Some(heard) = hearing.next().await {
                let printed = matches!(heard, Heard::Printed(_));
                if news.send(News::Heard(id.clone(), heard)).is_err() || printed && asked.recv().await.is_none() {
                    return;
                }
            }
        });
        self.shell = Some(Shell { kept, more });
        self.stir();
    }

    /// The last lines it printed, as text.
    pub fn printed_last(&self, lines: usize) -> String {
        let all: Vec<u8> = self.history.runs().iter().flat_map(|run| &run.bytes).copied().collect();
        let text = plain(&String::from_utf8_lossy(&all));
        let all: Vec<&str> = text.trim_end().lines().collect();
        all[all.len().saturating_sub(lines)..].join("\n")
    }

    pub fn has_shell(&self) -> bool {
        self.shell.is_some()
    }

    pub fn write(&self, bytes: &[u8]) {
        if let Some(shell) = &self.shell {
            shell.kept.write(bytes);
        }
    }

    /// It printed something, with these marks in it.
    pub fn printed(&mut self, panel: &Panel, bytes: &[u8]) -> Vec<Mark> {
        self.stir();
        self.print(panel, bytes);
        self.paused = true;
        self.pace();
        if self.paused {
            self.later(PATIENCE, News::Stalled(self.id.clone()));
        }
        self.marks.read(bytes)
    }

    /// Keeps what a mark says about what the shell is doing.
    pub fn hear(&mut self, mark: &Mark) {
        let was = &self.live.doing;
        let doing = match mark {
            Mark::Prompt => Doing { at_prompt: true, ..was.clone() },
            Mark::Started(line) => Doing { command: Some(line.clone()), at_prompt: false },
            Mark::Ended(_) => Doing { command: None, ..was.clone() },
            Mark::Bell => return self.live.rang += 1,
            Mark::Folder(_) => return,
        };
        if *was == doing {
            return;
        }
        if let Mark::Ended(code) = mark {
            self.live.ended += 1;
            self.live.failed = *code != 0;
        }
        if let (Some(shell), Ok(text)) = (&self.shell, serde_json::to_string(&doing)) {
            shell.kept.ask(&Ask::Note { text });
        }
        self.live.doing = doing;
    }

    /// The program in it has ended.
    pub fn ended(&mut self, panel: &Panel, note: &str) {
        self.shell = None;
        self.live.doing = Doing::default();
        self.live.program.clear();
        self.paused = false;
        self.print(panel, note.as_bytes());
    }

    /// It has never had a shell, or shown why not.
    pub fn is_new(&self) -> bool {
        self.history.runs().iter().all(|run| run.bytes.is_empty())
    }

    pub fn is_watched_by(&self, watcher: Watcher) -> bool {
        self.watching.contains_key(&watcher)
    }

    /// Every window answers what a program asks its terminal, and it's to hear one of them.
    pub fn answers(&self, watcher: Watcher) -> bool {
        self.watching.keys().min() == Some(&watcher)
    }

    /// A window shows this terminal from now on.
    pub fn watch(&mut self, panel: &Panel, watcher: Watcher) {
        let mut watch = Watch::default();
        replay(panel, watcher, &self.history, &mut watch);
        self.watching.insert(watcher, watch);
    }

    pub fn unwatch(&mut self, gone: impl Fn(Watcher) -> bool) {
        self.watching.retain(|watcher, _| !gone(*watcher));
        self.pace();
    }

    /// Tells the shell and every window how large the screen is: the last window to ask decides.
    pub fn resize(&mut self, panel: &Panel, cols: u16, rows: u16) {
        if self.history.size() == (cols, rows) || cols == 0 || rows == 0 {
            return;
        }
        if let Some(shell) = &self.shell {
            shell.kept.ask(&Ask::Resize { cols, rows });
        }
        self.history.resize(cols, rows);
        for ((view, stream), _) in self.watching.iter().filter(|(_, watch)| !watch.skipped) {
            panel.say(*view, &ViewMessage::Screen { stream: *stream, cols, rows, past: false });
        }
    }

    pub fn drawn(&mut self, panel: &Panel, watcher: Watcher, bytes: u64) {
        if let Some(watch) = self.watching.get_mut(&watcher) {
            watch.undrawn = watch.undrawn.saturating_sub(bytes);
            if watch.skipped && watch.undrawn == 0 {
                replay(panel, watcher, &self.history, watch);
            }
        }
        self.pace();
    }

    /// Goes on without the windows that keep the shell waiting.
    pub fn stalled(&mut self) {
        if self.paused {
            self.watching.values_mut().filter(|watch| watch.undrawn > UNDRAWN).for_each(|watch| watch.skipped = true);
            self.pace();
        }
    }

    /// Lets the shell print on, unless every window still has too much to draw. A slow window
    /// beside a fast one misses the middle of a flood, and gets its end.
    fn pace(&mut self) {
        let late = |watch: &&mut Watch| watch.undrawn > UNDRAWN;
        let keeping_up = self.watching.values().any(|watch| !watch.skipped && watch.undrawn <= UNDRAWN);
        if keeping_up {
            self.watching.values_mut().filter(late).for_each(|watch| watch.skipped = true);
        }
        let wait = !keeping_up && self.watching.values().any(|watch| !watch.skipped);
        if self.paused && !wait {
            self.paused = false;
            self.read_on();
        }
    }

    fn read_on(&self) {
        if let Some(shell) = &self.shell {
            // quiet: fails only once it has ended, which `News` says
            let _ = shell.more.send(());
        }
    }

    fn print(&mut self, panel: &Panel, bytes: &[u8]) {
        self.history.add(bytes);
        for ((view, stream), watch) in self.watching.iter_mut().filter(|(_, watch)| !watch.skipped) {
            panel.stream(*view, *stream, bytes);
            watch.undrawn += bytes.len() as u64;
        }
    }

    /// Something happened: `News::Soon` comes a moment later, and again until it's quiet.
    pub fn stir(&mut self) {
        self.active = Instant::now();
        self.live.busy = true;
        self.expect();
    }

    /// It's a moment later, and maybe quiet by now.
    pub fn soon(&mut self) {
        self.expected = false;
        self.live.busy = self.active.elapsed() < BUSY;
        if self.live.busy {
            self.expect();
        }
    }

    fn expect(&mut self) {
        if !std::mem::replace(&mut self.expected, true) {
            self.later(SOON, News::Soon(self.id.clone()));
        }
    }

    fn later(&self, wait: Duration, what: News) {
        let news = self.news.clone();
        tokio::spawn(async move {
            sleep(wait).await;
            // quiet: fails only when this program is ending
            let _ = news.send(what);
        });
    }

    /// Ends its shell, and its terminal in every window.
    pub fn close(self, panel: &Panel) {
        self.watching.keys().for_each(|(view, stream)| panel.end_stream(*view, *stream));
        if let Some(shell) = self.shell {
            end(&shell.kept);
        }
    }
}

/// Its keeper sees to the rest.
pub fn end(shell: &Kept) {
    shell.ask(&Ask::End { within: 5 });
}

fn replay(panel: &Panel, (view, stream): Watcher, history: &History, watch: &mut Watch) {
    watch.skipped = false;
    for run in history.runs() {
        panel.say(view, &ViewMessage::Screen { stream, cols: run.cols, rows: run.rows, past: true });
        panel.stream(view, stream, &run.bytes);
        watch.undrawn += run.bytes.len() as u64;
    }
    let (cols, rows) = history.size();
    panel.say(view, &ViewMessage::Screen { stream, cols, rows, past: false });
}

/// What's printed without what only a screen understands.
fn plain(printed: &str) -> String {
    let (mut out, mut line) = (String::new(), String::new());
    let mut rest = printed.chars().peekable();
    while let Some(letter) = rest.next() {
        match letter {
            '\x1b' => match rest.next() {
                // Up to the letter that ends it
                Some('[') => while rest.next().is_some_and(|c| !('@'..='~').contains(&c)) {},
                Some(']' | 'P' | '_' | '^') => {
                    while let Some(c) = rest.next() {
                        if c == '\x07' || c == '\x1b' && rest.next_if_eq(&'\\').is_some() {
                            break;
                        }
                    }
                }
                Some('(' | ')') => drop(rest.next()),
                _ => {}
            },
            '\n' => {
                out.push_str(&line);
                out.push('\n');
                line.clear();
            }
            // What's printed next replaces it, unless the line just ends
            '\r' if rest.peek().is_some_and(|next| !matches!(next, '\n' | '\r')) => line.clear(),
            '\x08' => drop(line.pop()),
            '\t' => line.push('\t'),
            letter if letter.is_control() => {}
            letter => line.push(letter),
        }
    }
    out + &line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_printed_is_text() {
        let printed = "\x1b]0;title\x07\x1b[1;32m$\x1b[0m lz\x08s\r\none  two\r\n10%\r100%\r\n\x1b]133;A\x1b\\end\x1b(B";
        assert_eq!(plain(printed), "$ ls\none  two\n100%\nend");
    }
}
