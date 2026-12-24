//! `papercrane keep`: holds one program for a panel, so that it goes on when the panel, the daemon
//! or an update ends. What it says and hears is in `paper::keep`.
use std::{
    collections::HashSet,
    env, fs,
    io::{ErrorKind, Read, Write},
    os::unix::{
        fs::DirBuilderExt,
        process::{CommandExt, ExitStatusExt},
    },
    path::{Path, PathBuf},
    process::Stdio,
    sync::mpsc as threads,
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use paper::{
    Frame, FrameKind,
    history::History,
    keep::{Ask, NOTE, READY, SOCKET, Tell},
    link::{self, Reader},
    place,
};
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use tokio::{
    io::AsyncWriteExt,
    net::{UnixListener, UnixStream},
    signal::unix::{SignalKind, signal},
    sync::mpsc::{self, UnboundedSender},
    task::JoinHandle,
    time::{sleep, timeout},
};

/// How long after it did something the program in front is looked at, and for how long again.
const SOON: Duration = Duration::from_millis(300);
const BUSY: Duration = Duration::from_millis(1500);
/// How long a panel may leave what was printed unread before the program goes on without it.
const STUCK: Duration = Duration::from_secs(10);
/// How many pieces of what's printed may be on their way to the panel. A piece is 4 KB on Linux.
const AHEAD: usize = 32;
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
    program: Vec<String>,
}

fn arguments() -> Option<Arguments> {
    let mut given = env::args().skip(2);
    let folder = given.next()?.into();
    let (mut terminal, mut with) = (None, None);
    loop {
        match given.next()?.as_str() {
            "--terminal" => terminal = Some((given.next()?.parse().ok()?, given.next()?.parse().ok()?)),
            "--with" => with = Some(given.next()?.into()),
            "--" => return Some(Arguments { folder, terminal, with, program: given.collect() }).filter(|own| !own.program.is_empty()),
            _ => return None,
        }
    }
}

enum Event {
    Printed(Vec<u8>),
    /// Nothing more will be printed.
    Closed,
    Ended(u32),
    /// From the nth panel to connect.
    Asked(u64, Frame),
    Gone(u64),
    /// So many pieces of what was printed have reached the nth panel.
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
    /// The pieces of what was printed that haven't reached the panel, and when that last changed.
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
    let own = arguments().context("use: papercrane keep <folder> [--terminal <columns> <rows>] [--with <socket>] -- <program> [arguments]")?;
    let (events, mut happened) = mpsc::unbounded_channel();
    let socket = place::reachable(&own.folder.join(SOCKET));
    let begin = || {
        fs::DirBuilder::new().recursive(true).mode(0o700).create(&own.folder).with_context(|| format!("can't make {}", own.folder.display()))?;
        let listener = UnixListener::bind(&socket).with_context(|| format!("can't listen on {}", socket.display()))?;
        Ok((listener, Program::start(&own.program, own.terminal, events.clone())?))
    };
    let (listener, program) = match begin() {
        Ok(begun) => begun,
        Err(error) => {
            // Whoever started it hears why
            println!("{}", format!("{error:#}").replace('\n', " "));
            clear(&own.folder, &socket)?;
            return Err(error);
        }
    };
    println!("{READY}");
    // The folder it was started in is the program's, and can be on a disk that's to be removed
    env::set_current_dir("/")?;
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
    let mut terminate = signal(SignalKind::terminate())?;
    let code = loop {
        if let Some(code) = keeper.ended
            && keeper.closed
            && (keeper.unwanted || keeper.listener.is_some())
        {
            break code;
        }
        tokio::select! {
            accepted = listener.accept() => keeper.listen(accepted?.0),
            Some(event) = happened.recv() => keeper.on_event(event),
            _ = terminate.recv() => keeper.lose(),
        }
    };
    // Before anyone hears that it ended, so that another can start with this name
    if keeper.lost {
        fs::remove_file(&socket)?
    } else {
        clear(&own.folder, &socket)?
    }
    keeper.tell(&Tell::Ended { code });
    if let Some(Listener { to, writer }) = keeper.listener {
        drop(to);
        // quiet: a panel that stopped reading doesn't need to hear it
        let _ = timeout(STUCK, writer).await;
    }
    Ok(())
}

impl Keeper {
    fn on_event(&mut self, event: Event) {
        match event {
            Event::Printed(bytes) => {
                self.stir();
                self.history.add(&bytes);
                let Some(listener) = &self.listener else { return self.program.print_on(1) };
                // quiet: `Gone` says when it has stopped listening
                let _ = listener.to.send(Out::Printed(bytes));
                if self.unread == 0 {
                    self.read = Instant::now();
                }
                self.unread += 1;
                self.time();
            }
            Event::Written(listener, pieces) if listener == self.listeners && self.listener.is_some() => {
                self.unread -= pieces;
                self.read = Instant::now();
                self.program.print_on(pieces);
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
                if let Some(name) = self.program.in_front().filter(|name| !name.is_empty() && *name != self.name) {
                    self.name.clone_from(&name);
                    self.tell(&Tell::Program { name });
                }
                if self.active.elapsed() < BUSY {
                    self.expect();
                }
            }
            Event::Alone => self.lose(),
            Event::Overdue if self.ended.is_none() => self.program.end(true),
            Event::Overdue => {}
        }
    }

    fn on_ask(&mut self, frame: &Frame) {
        if let Some((_, bytes)) = frame.read_stream().filter(|_| frame.kind == FrameKind::Stream) {
            self.program.write(bytes.into());
            return self.stir();
        }
        match frame.read_json() {
            Ok(Ask::Resize { cols, rows }) => match self.program.resize(cols, rows) {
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
    fn listen(&mut self, stream: UnixStream) {
        self.leave();
        self.listeners += 1;
        let number = self.listeners;
        let (read, mut write) = stream.into_split();
        let (to, mut waiting) = mpsc::unbounded_channel();
        let events = self.events.clone();
        let writer = tokio::spawn(async move {
            let (mut out, mut next) = (Vec::new(), None);
            while let Some(first) = match next.take() {
                Some(next) => Some(next),
                None => waiting.recv().await,
            } {
                out.clear();
                let mut pieces = 0;
                match first {
                    Out::Say(frame) => frame.append_to(&mut out),
                    // A terminal prints in small pieces, so what's waiting goes as one
                    Out::Printed(mut bytes) => {
                        pieces += 1;
                        while let Ok(more) = waiting.try_recv() {
                            let Out::Printed(more) = more else {
                                next = Some(more);
                                break;
                            };
                            bytes.extend(more);
                            pieces += 1;
                        }
                        Frame::stream(0, 0, &bytes).append_to(&mut out);
                    }
                }
                if write.write_all(&out).await.is_err() {
                    return;
                }
                if pieces > 0 {
                    // quiet: fails only when the keeper is ending
                    let _ = events.send(Event::Written(number, pieces));
                }
            }
        });
        let (events, mut reader) = (self.events.clone(), Reader::new(read));
        tokio::spawn(async move {
            while let Ok(Some(frame)) = reader.next().await {
                if events.send(Event::Asked(number, frame)).is_err() {
                    return;
                }
            }
            // quiet: the same
            let _ = events.send(Event::Gone(number));
        });
        self.listener = Some(Listener { to, writer });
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
            listener.writer.abort();
        }
        self.program.print_on(std::mem::take(&mut self.unread));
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
            self.program.end(false);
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

fn clear(folder: &Path, socket: &Path) -> Result<()> {
    for gone in [fs::remove_file(socket), fs::remove_file(folder.join(NOTE)), fs::remove_dir(folder)] {
        match gone {
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(error).with_context(|| format!("can't clear {}", folder.display())),
            _ => {}
        }
    }
    Ok(())
}

struct Program {
    /// Its terminal, if it's in one.
    pty: Option<Box<dyn MasterPty + Send>>,
    typed: threads::Sender<Vec<u8>>,
    more: threads::Sender<()>,
    pid: Option<u32>,
}

impl Program {
    /// It gets the environment and the folder this keeper was started with.
    fn start(program: &[String], terminal: Option<(u16, u16)>, events: UnboundedSender<Event>) -> Result<Self> {
        match terminal {
            Some(size) => Self::in_terminal(program, size, events),
            None => Self::plain(program, events),
        }
        .with_context(|| format!("can't start {}", program[0]))
    }

    fn in_terminal(program: &[String], (cols, rows): (u16, u16), events: UnboundedSender<Event>) -> Result<Self> {
        let pair = native_pty_system().openpty(size(cols, rows))?;
        let mut command = CommandBuilder::from_argv(program.iter().map(Into::into).collect());
        command.cwd(env::current_dir()?);
        let mut child = pair.slave.spawn_command(command)?;
        drop(pair.slave);
        let (from, to, pid) = (pair.master.try_clone_reader()?, pair.master.take_writer()?, child.process_id());
        let wait = move || child.wait().map_or(1, |status| status.exit_code());
        Self::hold(Some(pair.master), from, to, pid, wait, events)
    }

    /// What it prints as errors comes in its place among the rest, as in a terminal.
    fn plain(program: &[String], events: UnboundedSender<Event>) -> Result<Self> {
        let (from, out) = std::io::pipe()?;
        let mut command = std::process::Command::new(&program[0]);
        command.args(&program[1..]).stdin(Stdio::piped()).stderr(out.try_clone()?).stdout(out).process_group(0);
        let mut child = command.spawn()?;
        // It holds this end of the pipe open until then
        drop(command);
        let (to, pid) = (child.stdin.take().context("it has no input")?, child.id());
        let wait = move || child.wait().map_or(1, |status| status.code().or(status.signal().map(|signal| 128 + signal)).unwrap_or(1) as u32);
        Self::hold(None, from, to, Some(pid), wait, events)
    }

    fn hold(
        pty: Option<Box<dyn MasterPty + Send>>,
        mut from: impl Read + Send + 'static,
        mut to: impl Write + Send + 'static,
        pid: Option<u32>,
        wait: impl FnOnce() -> u32 + Send + 'static,
        events: UnboundedSender<Event>,
    ) -> Result<Self> {
        let (typed, writing) = threads::channel::<Vec<u8>>();
        let (more, asked) = threads::channel();
        (0..AHEAD).try_for_each(|_| more.send(()))?;

        // They're read and written with calls that wait, so each waits in a thread of its own
        spawn("write", move || while writing.recv().is_ok_and(|bytes| to.write_all(&bytes).and_then(|()| to.flush()).is_ok()) {})?;
        let printed = events.clone();
        spawn("read", move || {
            let mut buffer = vec![0; 64 * 1024];
            // Its end is an error on Linux, and the thread below says it
            while asked.recv().is_ok()
                && let Ok(read @ 1..) = from.read(&mut buffer)
            {
                if printed.send(Event::Printed(buffer[..read].into())).is_err() {
                    return;
                }
            }
            // quiet: fails only when the keeper is ending
            let _ = printed.send(Event::Closed);
        })?;
        spawn("wait", move || {
            // quiet: the same
            let _ = events.send(Event::Ended(wait()));
        })?;
        Ok(Self { pty, typed, more, pid })
    }

    fn write(&self, bytes: Vec<u8>) {
        // quiet: fails only once the program has ended
        let _ = self.typed.send(bytes);
    }

    /// Reads this many pieces more.
    fn print_on(&self, pieces: usize) {
        for _ in 0..pieces {
            // quiet: the same
            let _ = self.more.send(());
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        self.pty.as_ref().context("it isn't in one")?.resize(size(cols, rows))
    }

    /// The program the keyboard reaches: the shell, or what it runs.
    #[cfg(target_os = "linux")]
    fn in_front(&self) -> Option<String> {
        let name = fs::read_to_string(format!("/proc/{}/comm", self.pty.as_ref()?.process_group_leader()?)).ok()?;
        Some(name.trim_end().into())
    }

    #[cfg(target_os = "macos")]
    fn in_front(&self) -> Option<String> {
        let mut name = [0u8; 64];
        // SAFETY: it writes at most the size it's given
        let length = unsafe { libc::proc_name(self.pty.as_ref()?.process_group_leader()?, name.as_mut_ptr().cast(), name.len() as u32) };
        (length > 0).then(|| String::from_utf8_lossy(&name[..length as usize]).into())
    }

    /// Asks the program and what it runs to end, or makes them.
    fn end(&self, by_force: bool) {
        let signal = match (by_force, &self.pty) {
            (true, _) => libc::SIGKILL,
            (_, Some(_)) => libc::SIGHUP,
            (_, None) => libc::SIGTERM,
        };
        let groups = HashSet::from([self.pid.map(|pid| pid as i32), self.pty.as_ref().and_then(|pty| pty.process_group_leader())]);
        for group in groups.into_iter().flatten().filter(|group| *group > 1) {
            // SAFETY: a plain system call. The program leads its own group, so this one isn't in it
            unsafe { libc::killpg(group, signal) };
        }
    }
}

fn spawn(name: &str, run: impl FnOnce() + Send + 'static) -> std::io::Result<()> {
    thread::Builder::new().name(name.into()).stack_size(128 * 1024).spawn(run).map(drop)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols, rows, pixel_width: 0, pixel_height: 0 }
}
