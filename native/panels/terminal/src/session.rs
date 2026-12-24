//! One shell with what it has printed, and the windows that show it.
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use paper::{
    ViewMessage,
    history::History,
    keep::{Ask, Heard, Hearing, Kept, Tell},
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
};

/// What happens to a session, by its stream.
pub enum News {
    /// Its shell's keeper said something. What comes after something printed waits until this
    /// panel has dealt with that.
    Heard(u32, Heard),
    /// It's a moment later: see `Session::soon`.
    Soon(u32),
    /// No window has drawn anything for a while.
    Stalled(u32),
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
    pub stream: u32,
    pub program: String,
    pub doing: Doing,
    shell: Option<Shell>,
    marks: Marks,
    history: History,
    watching: HashMap<u64, Watch>,
    /// The shell waits for a window to draw.
    paused: bool,
    active: Instant,
    /// A `News::Soon` is on its way.
    expected: bool,
    news: UnboundedSender<News>,
}

impl Session {
    pub fn new(stream: u32, news: UnboundedSender<News>) -> Self {
        Self {
            stream,
            program: String::new(),
            doing: Doing::default(),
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
        for (view, watch) in &mut self.watching {
            replay(panel, *view, self.stream, &self.history, watch);
        }
        self.marks = Marks::default();
        self.doing = Doing::default();
        let command = shell::command(tab.shell.as_deref(), tab.cwd.as_deref().map(Path::new), scripts)?;
        self.have(Kept::start(&tab.id, &command, size)?);
        Ok(())
    }

    /// Goes on with the shell it had when this panel last ran, if that still has one. Returns the
    /// folder it's in, when it said so since.
    pub async fn go_on(&mut self, id: &str) -> Result<Option<String>> {
        let Some((kept, mut hearing)) = Kept::find(id).await? else { return Ok(None) };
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
        self.doing = serde_json::from_str(&note).unwrap_or_default();
        self.have((kept, hearing));
        // These are newer than the note, or what it was made from
        for mark in &marks {
            self.hear(mark);
        }
        Ok(marks.into_iter().rev().find_map(|mark| if let Mark::Folder(folder) = mark { Some(folder) } else { None }))
    }

    fn have(&mut self, (kept, mut hearing): (Kept, Hearing)) {
        let (more, mut asked) = mpsc::unbounded_channel();
        let (news, stream) = (self.news.clone(), self.stream);
        tokio::spawn(async move {
            while let Some(heard) = hearing.next().await {
                let printed = matches!(heard, Heard::Printed(_));
                if news.send(News::Heard(stream, heard)).is_err() || printed && asked.recv().await.is_none() {
                    return;
                }
            }
        });
        self.shell = Some(Shell { kept, more });
        self.stir();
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
            self.later(PATIENCE, News::Stalled(self.stream));
        }
        self.marks.read(bytes)
    }

    /// Keeps what a mark says about what the shell is doing. True when that's something else now.
    pub fn hear(&mut self, mark: &Mark) -> bool {
        let doing = match mark {
            Mark::Prompt => Doing { at_prompt: true, ..self.doing.clone() },
            Mark::Started(line) => Doing { command: Some(line.clone()), at_prompt: false },
            Mark::Ended { .. } => Doing { command: None, ..self.doing.clone() },
            Mark::Folder(_) | Mark::Bell => return false,
        };
        let changed = self.doing != doing;
        if changed {
            self.doing = doing;
            if let (Some(shell), Ok(text)) = (&self.shell, serde_json::to_string(&self.doing)) {
                shell.kept.ask(&Ask::Note { text });
            }
        }
        changed
    }

    /// The program in it has ended.
    pub fn ended(&mut self, panel: &Panel, note: &str) {
        self.shell = None;
        self.doing = Doing::default();
        self.program.clear();
        self.paused = false;
        self.print(panel, note.as_bytes());
    }

    /// It has never had a shell, or shown why not.
    pub fn is_new(&self) -> bool {
        self.history.runs().iter().all(|run| run.bytes.is_empty())
    }

    pub fn is_watched_by(&self, view: u64) -> bool {
        self.watching.contains_key(&view)
    }

    /// Every window answers what a program asks its terminal, and it's to hear one of them.
    pub fn answers(&self, view: u64) -> bool {
        self.watching.keys().min() == Some(&view)
    }

    /// A window shows this terminal from now on.
    pub fn watch(&mut self, panel: &Panel, view: u64) {
        let mut watch = Watch::default();
        replay(panel, view, self.stream, &self.history, &mut watch);
        self.watching.insert(view, watch);
    }

    pub fn unwatch(&mut self, view: u64) {
        self.watching.remove(&view);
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
        for (view, _) in self.watching.iter().filter(|(_, watch)| !watch.skipped) {
            panel.say(*view, &ViewMessage::Screen { stream: self.stream, cols, rows, past: false });
        }
    }

    pub fn drawn(&mut self, panel: &Panel, view: u64, bytes: u64) {
        if let Some(watch) = self.watching.get_mut(&view) {
            watch.undrawn = watch.undrawn.saturating_sub(bytes);
            if watch.skipped && watch.undrawn == 0 {
                replay(panel, view, self.stream, &self.history, watch);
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
        for (view, watch) in self.watching.iter_mut().filter(|(_, watch)| !watch.skipped) {
            panel.stream(*view, self.stream, bytes);
            watch.undrawn += bytes.len() as u64;
        }
    }

    /// Something happened: `News::Soon` comes a moment later, and again until it's quiet.
    pub fn stir(&mut self) {
        self.active = Instant::now();
        self.expect();
    }

    /// Whether it's still busy, a moment later.
    pub fn soon(&mut self) -> bool {
        self.expected = false;
        let busy = self.active.elapsed() < BUSY;
        if busy {
            self.expect();
        }
        busy
    }

    fn expect(&mut self) {
        if !std::mem::replace(&mut self.expected, true) {
            self.later(SOON, News::Soon(self.stream));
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
        self.watching.keys().for_each(|view| panel.stream(*view, self.stream, &[]));
        if let Some(shell) = self.shell {
            end(&shell.kept);
        }
    }
}

/// Its keeper sees to the rest.
pub fn end(shell: &Kept) {
    shell.ask(&Ask::End { within: 5 });
}

fn replay(panel: &Panel, view: u64, stream: u32, history: &History, watch: &mut Watch) {
    watch.skipped = false;
    for run in history.runs() {
        panel.say(view, &ViewMessage::Screen { stream, cols: run.cols, rows: run.rows, past: true });
        if !run.bytes.is_empty() {
            panel.stream(view, stream, &run.bytes);
            watch.undrawn += run.bytes.len() as u64;
        }
    }
    let (cols, rows) = history.size();
    panel.say(view, &ViewMessage::Screen { stream, cols, rows, past: false });
}
