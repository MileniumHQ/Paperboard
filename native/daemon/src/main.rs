//! Papercrane's command line.
mod backups;
mod endpoints;
mod group;
mod hub;
mod keep;
mod mcp;
mod older;
mod own_blocks;
mod packages;
mod panels;
mod vault;
mod web;

use std::{env, fs, io, path::PathBuf, process::ExitCode};

use anyhow::{Context, Result, bail};
use paper::{Control, Frame, FrameKind, PROTOCOL, link, local::Listener, place};
use tokio::task::LocalSet;

#[derive(Debug)]
struct OlderRuns(String);

impl std::error::Error for OlderRuns {}

impl std::fmt::Display for OlderRuns {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "an older version of Paperboard is running for {}. Quit it first.", self.0)
    }
}

fn main() -> ExitCode {
    paper::end_on_mistakes();
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("an event loop");
    match LocalSet::new().block_on(&runtime, run()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) if error.is::<OlderRuns>() => {
            eprintln!("papercrane: {error}");
            ExitCode::from(place::OLDER_RUNS)
        }
        Err(error) => {
            eprintln!("papercrane: {error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    let with_app = match env::args().nth(1).as_deref() {
        None => false,
        Some("--with-app") => true,
        Some("--version") => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Some("web") => return page().await,
        Some("keep") => return keep::run().await,
        Some("mcp") => return mcp::run().await,
        Some(other) => bail!("there's no command named {other}"),
    };
    let home = place::home().context("neither PAPERBOARD_DIR nor a home folder is set")?;
    // Beside the program once installed, or wherever a test puts them
    let folder = match env::var_os("PAPERBOARD_PANELS") {
        Some(folder) => PathBuf::from(folder),
        None => env::current_exe()?.parent().context("this program has no folder")?.join("panels"),
    };
    let sockets = home.join("sockets");
    fs::create_dir_all(&sockets).with_context(|| format!("can't make {}", sockets.display()))?;

    // Held for as long as this runs: two daemons never share one folder
    let lock = fs::File::options().create(true).truncate(false).write(true).open(sockets.join("daemon-v1.lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => bail!("already running for {}", home.display()),
        Err(fs::TryLockError::Error(error)) => return Err(error.into()),
    }
    if older::is_running(&home).await {
        return Err(OlderRuns(home.display().to_string()).into());
    }
    let socket = place::socket(&home);
    // With the lock held, one that's still here was left by a daemon that crashed
    match fs::remove_file(&socket) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error).with_context(|| format!("can't replace {}", socket.display())),
        _ => {}
    }
    packages::clear(&home.join("packages")).context("can't clear away unfinished packages")?;
    let mut listener = Listener::bind(&socket).with_context(|| format!("can't listen on {}", socket.display()))?;

    let ended = hub::serve(home, panels::find(&folder)?, with_app, &mut listener, asked_to_end()?).await;
    listener.close()?;
    ended
}

/// `papercrane web`: prints where a browser on this computer opens it.
async fn page() -> Result<()> {
    let home = place::home().context("neither PAPERBOARD_DIR nor a home folder is set")?;
    let (sender, mut reader) = link::connect(&place::socket(&home)).await.context("Paperboard isn't running")?;
    let say = |message: &Control| sender.send(Frame::json(FrameKind::Control, 0, message));
    say(&Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() });
    say(&Control::AskPage);
    while let Some(frame) = reader.next().await? {
        match frame.read_json()? {
            Control::Page { address } => {
                println!("{address}");
                return Ok(());
            }
            Control::Refused { why, .. } => bail!("{why}"),
            _ => {}
        }
    }
    bail!("Paperboard stopped")
}

/// Finishes once the computer or the person at its keyboard wants this to end.
fn asked_to_end() -> io::Result<impl Future<Output = ()>> {
    #[cfg(unix)]
    let (mut one, mut other) = {
        use tokio::signal::unix::{SignalKind, signal};
        (signal(SignalKind::terminate())?, signal(SignalKind::interrupt())?)
    };
    #[cfg(windows)]
    let (mut one, mut other, mut closed, mut left, mut off) = {
        use tokio::signal::windows::{ctrl_break, ctrl_c, ctrl_close, ctrl_logoff, ctrl_shutdown};
        (ctrl_c()?, ctrl_break()?, ctrl_close()?, ctrl_logoff()?, ctrl_shutdown()?)
    };
    Ok(async move {
        #[cfg(unix)]
        tokio::select! { _ = one.recv() => {}, _ = other.recv() => {} }
        #[cfg(windows)]
        tokio::select! { _ = one.recv() => {}, _ = other.recv() => {}, _ = closed.recv() => {}, _ = left.recv() => {}, _ = off.recv() => {} }
    })
}
