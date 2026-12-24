//! One shell with what it has printed, and the windows that show it.
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant},
};

use anyhow::Result;
use paper::{ViewMessage, panel::Panel};
use tokio::{sync::mpsc::UnboundedSender, time::sleep};

use crate::{
    history::History,
    marks::Marks,
    shell::{News, Shell},
    tabs,
};

/// How much may be on its way to a window that hasn't drawn it.
const UNDRAWN: u64 = 1024 * 1024;
/// How long a shell waits for a window to draw before it goes on without it.
const PATIENCE: Duration = Duration::from_secs(2);
/// How long a shell counts as busy after it last did something.
const BUSY: Duration = Duration::from_millis(1500);
const SOON: Duration = Duration::from_millis(300);

#[derive(Default)]
struct Watch {
    undrawn: u64,
    /// It couldn't keep up. It's shown the end of the history once it has drawn what it has.
    skipped: bool,
}

pub struct Session {
    pub stream: u32,
    pub shell: Option<Shell>,
    pub marks: Marks,
    pub program: String,
    /// The command running in it, as typed, or empty when the shell didn't say.
    pub command: Option<String>,
    /// Its shell said it waits for a command, and none has started since.
    pub at_prompt: bool,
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
            shell: None,
            marks: Marks::default(),
            program: String::new(),
            command: None,
            at_prompt: false,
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
        self.marks = Marks::default();
        self.shell = Some(Shell::start(self.stream, tab.shell.as_deref(), tab.cwd.as_deref().map(Path::new), size, scripts, self.news.clone())?);
        self.stir();
        for (view, watch) in &mut self.watching {
            replay(panel, *view, self.stream, &self.history, watch);
        }
        Ok(())
    }

    /// The program in it has ended.
    pub fn ended(&mut self, panel: &Panel, note: &str) {
        self.shell = None;
        self.command = None;
        self.at_prompt = false;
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
    pub fn resize(&mut self, panel: &Panel, cols: u16, rows: u16) -> Result<()> {
        if self.history.size() == (cols, rows) || cols == 0 || rows == 0 {
            return Ok(());
        }
        if let Some(shell) = &self.shell {
            shell.resize(cols, rows)?;
        }
        self.history.resize(cols, rows);
        for (view, _) in self.watching.iter().filter(|(_, watch)| !watch.skipped) {
            panel.say(*view, &ViewMessage::Screen { stream: self.stream, cols, rows, past: false });
        }
        Ok(())
    }

    /// The shell printed something.
    pub fn printed(&mut self, panel: &Panel, bytes: &[u8]) {
        self.stir();
        self.print(panel, bytes);
        self.paused = true;
        self.pace();
        if self.paused {
            self.later(PATIENCE, News::Stalled(self.stream));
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
            if let Some(shell) = &self.shell {
                shell.read_on();
            }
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

    fn later(&self, wait: Duration, news: News) {
        later(&self.news, wait, news);
    }

    /// Ends its terminal in every window. Its shell is handed back, to be ended.
    pub fn close(self, panel: &Panel) -> Option<Shell> {
        self.watching.keys().for_each(|view| panel.stream(*view, self.stream, &[]));
        self.shell
    }
}

pub fn later(news: &UnboundedSender<News>, wait: Duration, what: News) {
    let news = news.clone();
    tokio::spawn(async move {
        sleep(wait).await;
        // quiet: fails only when this program is ending
        let _ = news.send(what);
    });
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
