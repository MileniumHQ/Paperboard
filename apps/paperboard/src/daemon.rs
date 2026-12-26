//! The connection to this computer's daemon, which is started when it isn't running.
use std::{
    env,
    fs::{self, File},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, ensure};
use paper::{Control, Frame, FrameKind, Moving, PROTOCOL, link, place};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    runtime::Handle,
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    time::{sleep, timeout},
};

/// How long one that runs has to say whether there's a window.
const ANSWER: Duration = Duration::from_secs(3);
/// How long a daemon that was just started has to answer.
const START: Duration = Duration::from_secs(10);

pub enum Heard {
    /// A new connection, and where what goes over it is worked on.
    Connected(link::Sender, Handle),
    Frame(Frame),
    /// Paperboard's folder is moved to where someone chose in Settings, and nothing is connected until it has. While it
    /// `Waits`, anything said here has it stay.
    Moves(UnboundedSender<()>),
    Moving(Moving),
    /// The daemon can't be reached, and nothing more is tried.
    Failed(Failure),
}

pub struct Failure {
    /// Its words, in `lang`.
    pub why: &'static str,
    pub detail: String,
}

impl Failure {
    fn new(why: &'static str, detail: impl ToString) -> Self {
        Self { why, detail: detail.to_string() }
    }
}

/// Connects, and again each time the connection closes, until that fails.
pub fn connect() -> UnboundedReceiver<Heard> {
    let (tell, heard) = unbounded_channel();
    thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("an event loop");
        runtime.block_on(async {
            loop {
                match moved(&tell).await {
                    Ok(true) => {}
                    Ok(false) => return,
                    Err(error) => {
                        // quiet: the window has closed
                        let _ = tell.send(Heard::Failed(Failure::new("failed.early", format!("{error:#}"))));
                        return;
                    }
                }
                match reach().await {
                    Ok((sender, reader)) => {
                        let since = Instant::now();
                        if !carry(sender, reader, &tell).await {
                            return;
                        }
                        // One that ends right away isn't started again and again without a rest
                        sleep(Duration::from_secs(1).saturating_sub(since.elapsed())).await;
                    }
                    Err(failure) => {
                        // quiet: the window has closed
                        let _ = tell.send(Heard::Failed(failure));
                        return;
                    }
                }
            }
        });
    });
    heard
}

/// False when the window has closed.
async fn carry(sender: link::Sender, mut reader: link::Reader, tell: &UnboundedSender<Heard>) -> bool {
    if tell.send(Heard::Connected(sender, Handle::current())).is_err() {
        return false;
    }
    loop {
        match reader.next().await {
            Ok(Some(frame)) => {
                if tell.send(Heard::Frame(frame)).is_err() {
                    return false;
                }
            }
            Ok(None) => return true,
            Err(error) => {
                eprintln!("paperboard: the connection broke: {error}");
                return true;
            }
        }
    }
}

/// Whether Paperboard has a window already, which comes to the front then.
pub fn has_window() -> Result<bool> {
    if place::is_to_move()? {
        return Ok(false);
    }
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let asked = async {
        // None runs, so there's no window either
        let Ok((sender, mut reader)) = link::connect(&place::socket(&place::home()?)).await else { return Ok(false) };
        sender.send(Frame::json(FrameKind::Control, 0, &Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() }));
        sender.send(Frame::json(FrameKind::Control, 0, &Control::ShowWindow));
        while let Some(frame) = reader.next().await? {
            match frame.read_json() {
                Ok(Control::WindowShown { already }) => return Ok(already),
                // This one says so in its window
                Ok(Control::Refused { .. }) => break,
                _ => {}
            }
        }
        Ok(false)
    };
    runtime.block_on(async { timeout(ANSWER, asked).await }).context("the daemon doesn't answer")?
}

/// Has the move made that waits, if one does. False when someone is to read how it went first, or the window has closed.
async fn moved(tell: &UnboundedSender<Heard>) -> Result<bool> {
    if !place::is_to_move()? {
        return Ok(true);
    }
    let program = program().context("papercrane isn't beside this program")?;
    let mut command = tokio::process::Command::new(&program);
    command.arg("move").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    paper::keep::on_its_own(command.as_std_mut());
    let mut child = command.spawn().with_context(|| format!("can't run {}", program.display()))?;
    let (mut own, said) = (child.stdin.take().context("it hears nothing")?, child.stdout.take().context("it says nothing")?);
    let mut wrong = child.stderr.take().context("it says nothing")?;
    let (stay, mut stays) = unbounded_channel();
    if tell.send(Heard::Moves(stay)).is_err() {
        return Ok(false);
    }
    let mut lines = BufReader::new(said).lines();
    let mut is_told = false;
    loop {
        tokio::select! {
            line = lines.next_line() => {
                let Some(line) = line? else { break };
                let moving: Moving = serde_json::from_str(&line)?;
                is_told |= matches!(moving, Moving::Left { .. } | Moving::Failed { .. });
                if tell.send(Heard::Moving(moving)).is_err() {
                    // It goes on without this window
                    return Ok(false);
                }
            }
            Some(()) = stays.recv() => {
                // quiet: it had just ended
                let _ = own.write_all(b"c").await;
            }
        }
    }
    let mut why = String::new();
    wrong.read_to_string(&mut why).await?;
    let ended = child.wait().await?;
    ensure!(ended.success() || is_told, "{}", why.trim().trim_start_matches("papercrane: "));
    Ok(!is_told)
}

/// The daemon's, beside this one.
pub fn program() -> Option<PathBuf> {
    let own = env::current_exe().ok()?.parent()?.join("papercrane").with_extension(env::consts::EXE_EXTENSION);
    own.is_file().then_some(own)
}

async fn reach() -> Result<(link::Sender, link::Reader), Failure> {
    let home = place::home().map_err(|error| Failure::new("failed.early", error))?;
    let socket = place::socket(&home);
    if let Ok(connected) = link::connect(&socket).await {
        return Ok(connected);
    }
    let Some(program) = program() else { return Err(Failure::new("failed.missing", "")) };
    let log = home.join("logs/papercrane.log");
    let mut child = start(&program, &log).map_err(|error| Failure::new("failed.early", format!("{error:#}")))?;
    let since = Instant::now();
    while since.elapsed() < START {
        sleep(Duration::from_millis(20)).await;
        if let Ok(connected) = link::connect(&socket).await {
            // It outlives this window, so someone has to hear it end
            thread::spawn(move || child.wait());
            return Ok(connected);
        }
        if let Ok(Some(ended)) = child.try_wait() {
            // Another window may have started one at the same moment
            if let Ok(connected) = link::connect(&socket).await {
                return Ok(connected);
            }
            if ended.code() == Some(place::OLDER_RUNS.into()) {
                return Err(Failure::new("failed.older", ""));
            }
            let said = fs::read_to_string(&log).unwrap_or_default();
            return Err(Failure::new("failed.early", said.lines().last().unwrap_or_default().trim_start_matches("papercrane: ")));
        }
    }
    Err(Failure::new("failed.slow", ""))
}

fn start(program: &Path, log: &Path) -> Result<Child> {
    fs::create_dir_all(log.parent().context("no folder for its log")?)?;
    let log = File::options().create(true).append(true).open(log).with_context(|| format!("can't write {}", log.display()))?;
    let mut command = Command::new(program);
    command.arg("--with-app").stdin(Stdio::null()).stdout(log.try_clone()?).stderr(log);
    paper::keep::on_its_own(&mut command);
    command.spawn().with_context(|| format!("can't run {}", program.display()))
}
