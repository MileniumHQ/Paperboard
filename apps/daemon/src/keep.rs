//! `papercrane keep`: holds one program for a panel, so that it goes on when the panel, the daemon
//! or an update ends. What it says and hears is in `paper::keep`.
#[cfg(unix)]
#[path = "keep/unix.rs"]
mod system;
#[cfg(windows)]
#[path = "keep/windows.rs"]
mod system;

use std::{
    env, fs,
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
    pin::pin,
    sync::{Arc, Condvar, Mutex, PoisonError, mpsc as threads},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use paper::{
    Frame, FrameKind,
    history::History,
    keep::{Ask, NOTE, READY, SOCKET, Tell},
    link::{self, Reader},
    local, place,
};
#[cfg(windows)]
pub use system::parent;
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt},
    sync::mpsc::{self, UnboundedSender},
    task::{JoinHandle, JoinSet},
    time::{sleep, timeout},
};

use crate::older;

/// How long after it did something the program in front is looked at, and for how long again.
const SOON: Duration = Duration::from_millis(300);
const BUSY: Duration = Duration::from_millis(1500);
/// How long a panel may leave what was printed unread before the program goes on without it.
const STUCK: Duration = Duration::from_secs(10);
/// How many bytes of what's printed may be on their way to the panel before it's read no further.
const AHEAD: usize = 128 * 1024;
/// How long what an ended program printed last may take to arrive.
const LAST_WORDS: Duration = Duration::from_millis(500);
/// How long the daemon may be gone, for a program that ends with it: enough to start another.
const ALONE: Duration = Duration::from_secs(30);
/// How long a program has to end when the computer or the app does, in seconds.
const END: u32 = 30;

struct Arguments {
    folder: PathBuf,
    /// The size of its terminal, if it's in one.
    terminal: Option<(u16, u16)>,
    /// The daemon it ends with.
    with: Option<PathBuf>,
    /// What v0.5 left of the one that already runs the program.
    older: Option<PathBuf>,
    program: Vec<String>,
}

fn arguments() -> Option<Arguments> {
    let mut given = env::args().skip(2);
    let folder = given.next()?.into();
    let (mut terminal, mut with) = (None, None);
    loop {
        match given.next()?.as_str() {
            "--older" => return Some(Arguments { folder, terminal, with, older: Some(given.next()?.into()), program: Vec::new() }),
            "--terminal" => terminal = Some((given.next()?.parse().ok()?, given.next()?.parse().ok()?)),
            "--with" => with = Some(given.next()?.into()),
            "--" => return Some(Arguments { folder, terminal, with, older: None, program: given.collect() }).filter(|own| !own.program.is_empty()),
            _ => return None,
        }
    }
}

enum Event {
    /// There's something in `Printing`.
    Printed,
    /// Nothing more will be printed.
    Closed,
    Ended(u32),
    /// From the nth panel to connect.
    Asked(u64, Frame),
    Gone(u64),
    /// So many bytes of what was printed have reached the nth panel.
    Written(u64, usize),
    /// It's time to see whether the panel still reads.
    Reading,
    Soon,
    /// It has ended, but something it left behind holds its terminal open.
    Late,
    /// Whoever was to come back to it is gone.
    Alone,
    /// It was asked to end, and had time to.
    Overdue,
}

/// The panel that listens. There's one at most: a new one takes over.
struct Listener {
    to: mpsc::UnboundedSender<Out>,
    writer: JoinHandle<()>,
    reader: JoinHandle<()>,
}

enum Out {
    /// `Written` says when it has left.
    Printed(Vec<u8>),
    Say(Frame),
}

struct Keeper {
    folder: PathBuf,
    program: Program,
    history: History,
    note: String,
    /// The program in front.
    name: String,
    ended: Option<u32>,
    closed: bool,
    /// It was asked to end, so nobody has to hear that it did.
    unwanted: bool,
    /// The computer shuts down, or its app is gone. The panel's next start is to know that it ran until then.
    lost: bool,
    listener: Option<Listener>,
    /// Counts panels, so news of an earlier one is told apart.
    listeners: u64,
    /// The bytes of what was printed that haven't reached the panel, and when that last changed.
    unread: usize,
    read: Instant,
    /// A `Reading` is on its way.
    timed: bool,
    active: Instant,
    /// A `Soon` is on its way.
    expected: bool,
    events: UnboundedSender<Event>,
}

/// Runs until the program has ended and the panel knows.
pub async fn run() -> Result<()> {
    let own =
        arguments().context("use: papercrane keep <folder> [--terminal <columns> <rows>] [--with <socket>] (-- <program> [arguments] | --older <record>)")?;
    let (events, mut happened) = mpsc::unbounded_channel();
    let socket = place::reachable(&own.folder.join(SOCKET));
    let mut older = match &own.older {
        Some(record) => Some(older::programs::reach(record).await),
        None => None,
    };
    let mut begin = || {
        make(&own.folder).with_context(|| format!("can't make {}", own.folder.display()))?;
        // A socket that isn't in the folder, as a deep one's can't be, stays there when a keeper is killed. The
        // folder is this keeper's alone now, so what's left there is nobody's
        match fs::remove_file(&socket) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                clear(&own.folder)?;
                return Err(error).with_context(|| format!("can't replace {}", socket.display()));
            }
            _ => {}
        }
        let begun = local::Listener::bind(&socket).with_context(|| format!("can't listen on {}", socket.display())).and_then(|listener| {
            let started = older.take().unwrap_or_else(|| start(&own.program, own.terminal));
            match started.and_then(|started| Program::with(started, events.clone())) {
                Ok(program) => Ok((listener, program)),
                Err(error) => {
                    listener.close()?;
                    Err(error)
                }
            }
        });
        if begun.is_err() {
            clear(&own.folder)?;
        }
        begun
    };
    let (mut listener, program) = match begin() {
        Ok(begun) => begun,
        Err(error) => {
            // Whoever started it hears why
            println!("{}", format!("{error:#}").replace('\n', " "));
            return Err(error);
        }
    };
    // quiet: whoever started it may have ended meanwhile, and comes back to it
    let _ = writeln!(io::stdout(), "{READY}");
    // The folder it was started in is the program's, and can be on a disk that's to be removed
    env::set_current_dir(if cfg!(windows) { env::var_os("SystemRoot").context("SystemRoot isn't set")? } else { "/".into() })?;
    if let Some(daemon) = own.with {
        tokio::spawn(watch(daemon, events.clone()));
    }
    let mut keeper = Keeper {
        folder: own.folder.clone(),
        program,
        history: own.terminal.map_or_else(|| History::new(0, 0), |(cols, rows)| History::new(cols, rows)),
        note: String::new(),
        name: String::new(),
        ended: None,
        closed: false,
        unwanted: false,
        lost: false,
        listener: None,
        listeners: 0,
        unread: 0,
        read: Instant::now(),
        timed: false,
        active: Instant::now(),
        expected: false,
        events,
    };
    keeper.stir();
    let mut asked = pin!(system::asked_to_end()?);
    let mut leaving = false;
    let code = loop {
        if let Some(code) = keeper.ended
            && keeper.closed
            && (keeper.unwanted || keeper.listener.is_some())
        {
            break code;
        }
        tokio::select! {
            accepted = listener.accept() => {
                let (read, write) = accepted?;
                keeper.listen(read, write);
            }
            Some(event) = happened.recv() => keeper.on_event(event),
            () = &mut asked, if !leaving => {
                leaving = true;
                keeper.lose();
            }
        }
    };
    // Before anyone hears that it ended, so that another can start with this name
    listener.close()?;
    if !keeper.lost {
        clear(&own.folder)?;
    }
    keeper.tell(&Tell::Ended { code });
    if let Some(Listener { to, writer, .. }) = keeper.listener {
        drop(to);
        // quiet: a panel that stopped reading doesn't need to hear it
        let _ = timeout(STUCK, writer).await;
    }
    Ok(())
}

/// One word of a command line on Windows, by the rules that programs there take it apart with again.
pub fn as_word(text: &str) -> String {
    if !text.is_empty() && !text.contains([' ', '\t', '\n', '\u{b}', '"']) {
        return text.into();
    }
    let (mut word, mut slashes) = (String::from("\""), 0);
    for letter in text.chars() {
        match letter {
            '\\' => slashes += 1,
            // Before a quote, each of them counts for half
            '"' => word.extend(std::iter::repeat_n('\\', slashes + 1)),
            _ => {}
        }
        if letter != '\\' {
            slashes = 0;
        }
        word.push(letter);
    }
    word.extend(std::iter::repeat_n('\\', slashes));
    word + "\""
}

/// The panels, by their ID, that have a program running here.
pub async fn running(kept: &Path) -> Result<Vec<String>> {
    let mut all = Vec::new();
    for panel in folders(kept)? {
        if running_in(&panel).await? > 0 {
            all.extend(panel.file_name().map(|own| own.to_string_lossy().into_owned()));
        }
    }
    Ok(all)
}

/// How many programs of one panel run, by its folder.
pub async fn running_in(panel: &Path) -> Result<usize> {
    let mut count = 0;
    for folder in folders(panel)? {
        count += usize::from(link::connect(&place::reachable(&folder.join(SOCKET))).await.is_ok());
    }
    Ok(count)
}

/// Ends every program that's kept in this folder, `<panel>/<name>`, and waits until they have.
pub async fn end_all(kept: &Path) -> Result<usize> {
    let mut all = Vec::new();
    for panel in folders(kept)? {
        all.extend(folders(&panel)?);
    }
    end(all).await
}

/// The same for one panel's folder.
pub async fn end_of(panel: &Path) -> Result<usize> {
    end(folders(panel)?).await
}

async fn end(kept: Vec<PathBuf>) -> Result<usize> {
    let mut ending = JoinSet::new();
    for folder in kept {
        ending.spawn(async move {
            let (keeper, mut heard) = match link::connect(&place::reachable(&folder.join(SOCKET))).await {
                Ok(link) => link,
                // It was lost when the computer went down, which its panel is still to hear
                Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => return Ok(0),
                Err(error) => return Err(error).with_context(|| format!("can't reach what runs in {}", folder.display())),
            };
            keeper.send(Frame::json(FrameKind::Control, 0, &Ask::End { within: END }));
            let ended = async {
                while let Some(frame) = heard.next().await? {
                    if frame.kind == FrameKind::Control && matches!(frame.read_json()?, Tell::Ended { .. }) {
                        break;
                    }
                }
                Ok::<_, anyhow::Error>(1)
            };
            timeout(Duration::from_secs((END + 10).into()), ended).await.with_context(|| format!("what runs in {} doesn't end", folder.display()))?
        });
    }
    let mut count = 0;
    while let Some(ended) = ending.join_next().await {
        count += ended??;
    }
    Ok(count)
}

fn folders(of: &Path) -> Result<Vec<PathBuf>> {
    match fs::read_dir(of) {
        Ok(found) => Ok(found.map(|entry| Ok(entry?.path())).collect::<std::io::Result<_>>()?),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error).with_context(|| format!("can't read {}", of.display())),
    }
}

impl Keeper {
    fn on_event(&mut self, event: Event) {
        match event {
            Event::Printed => {
                let bytes = self.program.printing.take();
                self.stir();
                self.history.add(&bytes);
                let Some(listener) = &self.listener else { return self.program.printing.go_on(bytes.len()) };
                let printed = bytes.len();
                // quiet: `Gone` says when it has stopped listening
                let _ = listener.to.send(Out::Printed(bytes));
                if self.unread == 0 {
                    self.read = Instant::now();
                }
                self.unread += printed;
                self.time();
            }
            Event::Written(listener, printed) if listener == self.listeners && self.listener.is_some() => {
                self.unread -= printed;
                self.read = Instant::now();
                self.program.printing.go_on(printed);
            }
            Event::Written(..) => {}
            Event::Reading => {
                self.timed = false;
                if self.unread > 0 && self.read.elapsed() >= STUCK {
                    eprintln!("a panel stopped reading what its program prints");
                    self.leave();
                } else if self.unread > 0 {
                    self.time();
                }
            }
            Event::Closed => self.closed = true,
            Event::Ended(code) => {
                self.ended = Some(code);
                self.after(LAST_WORDS, Event::Late);
            }
            // While a panel is still reading there may be more to come
            Event::Late if self.unread > 0 => self.after(LAST_WORDS, Event::Late),
            Event::Late => self.closed = true,
            Event::Asked(listener, frame) if listener == self.listeners => self.on_ask(&frame),
            Event::Gone(listener) if listener == self.listeners => self.leave(),
            Event::Asked(..) | Event::Gone(_) => {}
            Event::Soon => {
                self.expected = false;
                // For a moment, a program that's starting or ending has no name
                if let Some(name) = self.program.held.in_front().filter(|name| !name.is_empty() && *name != self.name) {
                    self.name.clone_from(&name);
                    self.tell(&Tell::Program { name });
                }
                if self.active.elapsed() < BUSY {
                    self.expect();
                }
            }
            Event::Alone => self.lose(),
            Event::Overdue if self.ended.is_none() => self.program.held.end(true),
            Event::Overdue => {}
        }
    }

    fn on_ask(&mut self, frame: &Frame) {
        if let Some((_, bytes)) = frame.read_stream().filter(|_| frame.kind == FrameKind::Stream) {
            self.program.write(bytes.into());
            return self.stir();
        }
        match frame.read_json() {
            Ok(Ask::Resize { cols, rows }) => match self.program.held.resize(cols, rows) {
                Ok(()) => self.history.resize(cols, rows),
                Err(error) => eprintln!("a terminal didn't take its size: {error:#}"),
            },
            Ok(Ask::Note { text }) => {
                if let Err(error) = fs::write(self.folder.join(NOTE), &text) {
                    eprintln!("a panel's note is only kept for as long as its program runs: {error}");
                }
                self.note = text;
            }
            Ok(Ask::End { within }) => self.end(within),
            Err(error) => eprintln!("not something to ask a keeper: {error}"),
        }
    }

    /// A panel connected: it hears everything so far, and then what comes.
    fn listen(&mut self, read: impl AsyncRead + Send + Unpin + 'static, mut write: impl AsyncWrite + Send + Unpin + 'static) {
        self.leave();
        self.listeners += 1;
        let number = self.listeners;
        let (to, mut waiting) = mpsc::unbounded_channel();
        let events = self.events.clone();
        let writer = tokio::spawn(async move {
            let (mut out, mut next) = (Vec::new(), None);
            while let Some(first) = match next.take() {
                Some(next) => Some(next),
                None => waiting.recv().await,
            } {
                out.clear();
                let mut printed = 0;
                match first {
                    Out::Say(frame) => frame.append_to(&mut out),
                    // A terminal prints in small pieces, so what's waiting goes as one
                    Out::Printed(mut bytes) => {
                        while let Ok(more) = waiting.try_recv() {
                            let Out::Printed(more) = more else {
                                next = Some(more);
                                break;
                            };
                            bytes.extend(more);
                        }
                        printed = bytes.len();
                        Frame::stream(0, 0, &bytes).append_to(&mut out);
                    }
                }
                if write.write_all(&out).await.is_err() {
                    return;
                }
                if printed > 0 {
                    // quiet: fails only when the keeper is ending
                    let _ = events.send(Event::Written(number, printed));
                }
            }
            // quiet: a panel that's gone doesn't need to hear it
            let _ = Frame::end(&mut write).await;
        });
        let (events, mut reader) = (self.events.clone(), Reader::new(read));
        let reader = tokio::spawn(async move {
            while let Ok(Some(frame)) = reader.next().await {
                if events.send(Event::Asked(number, frame)).is_err() {
                    return;
                }
            }
            // quiet: the same
            let _ = events.send(Event::Gone(number));
        });
        self.listener = Some(Listener { to, writer, reader });
        for run in self.history.runs().iter().filter(|run| !run.bytes.is_empty()) {
            self.tell(&Tell::Past { cols: run.cols, rows: run.rows });
            self.send(Frame::stream(0, 0, &run.bytes));
        }
        let (cols, rows) = self.history.size();
        self.tell(&Tell::Now { cols, rows, note: self.note.clone() });
        if !self.name.is_empty() {
            self.tell(&Tell::Program { name: self.name.clone() });
        }
    }

    /// Goes on without the panel.
    fn leave(&mut self) {
        if let Some(listener) = self.listener.take() {
            // The connection closes once both are gone
            listener.writer.abort();
            listener.reader.abort();
        }
        self.program.printing.go_on(std::mem::take(&mut self.unread));
    }

    fn time(&mut self) {
        if !std::mem::replace(&mut self.timed, true) {
            self.after(STUCK, Event::Reading);
        }
    }

    fn tell(&self, tell: &Tell) {
        self.send(Frame::json(FrameKind::Control, 0, tell));
    }

    fn send(&self, frame: Frame) {
        if let Some(listener) = &self.listener {
            // quiet: `Gone` says when it has stopped listening
            let _ = listener.to.send(Out::Say(frame));
        }
    }

    fn lose(&mut self) {
        self.lost = !self.unwanted;
        self.end(END);
    }

    fn end(&mut self, within: u32) {
        self.unwanted = true;
        if self.ended.is_none() {
            self.program.held.end(false);
            self.after(Duration::from_secs(within.into()), Event::Overdue);
        }
    }

    /// Something happened: `Soon` comes a moment later, and again until it's quiet.
    fn stir(&mut self) {
        self.active = Instant::now();
        self.expect();
    }

    fn expect(&mut self) {
        if !std::mem::replace(&mut self.expected, true) {
            self.after(SOON, Event::Soon);
        }
    }

    fn after(&self, wait: Duration, event: Event) {
        let events = self.events.clone();
        tokio::spawn(async move {
            sleep(wait).await;
            // quiet: fails only when the keeper is ending
            let _ = events.send(event);
        });
    }
}

/// Finishes once the daemon is gone for good. Its connection closes when it ends, and another may
/// start soon after.
async fn watch(daemon: PathBuf, events: UnboundedSender<Event>) {
    let mut seen = Instant::now();
    while seen.elapsed() < ALONE {
        if let Ok((_open, mut reader)) = link::connect(&daemon).await {
            while matches!(reader.next().await, Ok(Some(_))) {}
            seen = Instant::now();
        }
        sleep(Duration::from_secs(1)).await;
    }
    // quiet: fails only when the keeper is ending
    let _ = events.send(Event::Alone);
}

/// Fails when another keeper has it.
fn make(folder: &Path) -> std::io::Result<()> {
    if let Some(all) = folder.parent() {
        fs::create_dir_all(all)?;
    }
    #[cfg(unix)]
    let made = std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(folder);
    #[cfg(windows)]
    let made = fs::create_dir(folder);
    made
}

fn clear(folder: &Path) -> Result<()> {
    for gone in [fs::remove_file(folder.join(NOTE)), fs::remove_dir(folder)] {
        match gone {
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(error).with_context(|| format!("can't clear {}", folder.display())),
            _ => {}
        }
    }
    Ok(())
}

/// What a program is held by.
pub trait Holds {
    fn resize(&self, cols: u16, rows: u16) -> Result<()>;
    /// The program the keyboard reaches: the shell, or what it runs.
    fn in_front(&self) -> Option<String>;
    /// Asks the program and what it runs to end, or makes them.
    fn end(&self, by_force: bool);
}

/// What a program was started with, and its two ends.
pub struct Started {
    pub from: Box<dyn Read + Send>,
    pub to: Box<dyn Write + Send>,
    /// Waits until it has ended and says with which code.
    pub ended: Box<dyn FnOnce() -> u32 + Send>,
    pub held: Box<dyn Holds>,
}

/// It gets the environment and the folder this keeper was started with.
fn start(program: &[String], terminal: Option<(u16, u16)>) -> Result<Started> {
    let started = match terminal {
        Some((cols, rows)) => system::in_terminal(program, cols, rows),
        None => system::plain(program),
    };
    started.with_context(|| format!("can't start {}", program[0]))
}

struct Program {
    held: Box<dyn Holds>,
    typed: threads::Sender<Vec<u8>>,
    printing: Arc<Printing>,
}

impl Program {
    fn with(Started { mut from, mut to, ended, held }: Started, events: UnboundedSender<Event>) -> Result<Self> {
        let (typed, writing) = threads::channel::<Vec<u8>>();

        // They're read and written with calls that wait, so each waits in a thread of its own
        spawn("write", move || while writing.recv().is_ok_and(|bytes| to.write_all(&bytes).and_then(|()| to.flush()).is_ok()) {})?;
        let printing = Arc::new(Printing::default());
        let (own, printed) = (printing.clone(), events.clone());
        spawn("read", move || {
            let mut buffer = vec![0; 64 * 1024];
            // Its end is an error on Linux, and the thread below says it
            while let Ok(read @ 1..) = from.read(&mut buffer) {
                if own.add(&buffer[..read]) && printed.send(Event::Printed).is_err() {
                    return;
                }
            }
            // quiet: fails only when the keeper is ending
            let _ = printed.send(Event::Closed);
        })?;
        spawn("wait", move || {
            // quiet: the same
            let _ = events.send(Event::Ended(ended()));
        })?;
        Ok(Self { held, typed, printing })
    }

    fn write(&self, bytes: Vec<u8>) {
        // quiet: fails only once the program has ended
        let _ = self.typed.send(bytes);
    }
}

/// What was printed and nobody took yet. A terminal prints in small pieces, a few bytes each on
/// macOS, so what comes while the keeper is busy is one piece to it.
#[derive(Default)]
struct Printing {
    waiting: Mutex<Waiting>,
    less: Condvar,
}

#[derive(Default)]
struct Waiting {
    bytes: Vec<u8>,
    /// With what was taken and is still on its way.
    ahead: usize,
}

impl Printing {
    /// Waits while too much is on its way. Says whether it's the first there is to take.
    fn add(&self, printed: &[u8]) -> bool {
        let waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
        let mut waiting = self.less.wait_while(waiting, |waiting| waiting.ahead >= AHEAD).unwrap_or_else(PoisonError::into_inner);
        waiting.ahead += printed.len();
        waiting.bytes.extend(printed);
        waiting.bytes.len() == printed.len()
    }

    fn take(&self) -> Vec<u8> {
        std::mem::take(&mut self.waiting.lock().unwrap_or_else(PoisonError::into_inner).bytes)
    }

    /// This many bytes have arrived.
    fn go_on(&self, arrived: usize) {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner).ahead -= arrived;
        self.less.notify_one();
    }
}

fn spawn(name: &str, run: impl FnOnce() + Send + 'static) -> std::io::Result<()> {
    thread::Builder::new().name(name.into()).stack_size(128 * 1024).spawn(run).map(drop)
}
