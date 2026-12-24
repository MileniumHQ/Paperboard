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
use paper::{Control, Frame, FrameKind, PROTOCOL, link, place};
use tokio::{
    net::UnixListener,
    signal::unix::{SignalKind, signal},
    task::LocalSet,
};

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
    let listener = listen(&socket).with_context(|| format!("can't listen on {}", socket.display()))?;

    let (mut terminate, mut interrupt) = (signal(SignalKind::terminate())?, signal(SignalKind::interrupt())?);
    let stop = async {
        tokio::select! { _ = terminate.recv() => {}, _ = interrupt.recv() => {} }
    };
    let ended = hub::serve(home, panels::find(&folder)?, with_app, listener, stop).await;
    fs::remove_file(&socket)?;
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

/// Only this person's programs may connect. The socket is made inside a private folder and moved
/// out, so it's never open to others, not even for a moment.
fn listen(socket: &std::path::Path) -> Result<UnixListener> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let private = socket.with_extension(format!("{}", std::process::id()));
    fs::DirBuilder::new().mode(0o700).create(&private)?;
    let made = private.join("s");
    let listener = UnixListener::bind(&made)?;
    fs::set_permissions(&made, fs::Permissions::from_mode(0o600))?;
    fs::rename(&made, socket)?;
    fs::remove_dir(&private)?;
    Ok(listener)
}
