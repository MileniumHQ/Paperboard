//! The connection to this computer's daemon, which is started when it isn't running.
use std::{
    env,
    fs::{self, File},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use paper::{Frame, link, place};
use tokio::{
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    time::sleep,
};

/// How long a daemon that was just started has to answer.
const START: Duration = Duration::from_secs(10);

pub enum Heard {
    /// A new connection. What's sent from here on goes over it.
    Connected(UnboundedSender<Frame>),
    Frame(Frame),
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
pub fn connect(home: PathBuf) -> UnboundedReceiver<Heard> {
    let (tell, heard) = unbounded_channel();
    thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("an event loop");
        runtime.block_on(async {
            loop {
                match reach(&home).await {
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
    let (out, mut waiting) = unbounded_channel();
    if tell.send(Heard::Connected(out)).is_err() {
        return false;
    }
    let read = async {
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
    };
    let write = async {
        while let Some(frame) = waiting.recv().await {
            sender.send(frame);
        }
    };
    tokio::pin!(read);
    tokio::select! {
        open = &mut read => open,
        // The window let go of this connection
        () = write => false,
    }
}

async fn reach(home: &Path) -> Result<(link::Sender, link::Reader), Failure> {
    let socket = place::socket(home);
    if let Ok(connected) = link::connect(&socket).await {
        return Ok(connected);
    }
    let program = env::current_exe().ok().and_then(|own| Some(own.parent()?.join("papercrane").with_extension(env::consts::EXE_EXTENSION)));
    let Some(program) = program.filter(|program| program.is_file()) else { return Err(Failure::new("failed.missing", "")) };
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
    // Ctrl+C in the terminal this window was started from isn't for the daemon
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command.spawn().with_context(|| format!("can't run {}", program.display()))
}
