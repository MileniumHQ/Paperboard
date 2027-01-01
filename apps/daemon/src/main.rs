//! Papercrane's command line.
mod app_update;
mod backups;
mod cli;
mod cloud;
mod doing;
mod endpoints;
mod glibc;
mod group;
mod hub;
mod identity;
mod keep;
mod library;
mod making;
mod mcp;
mod meter;
mod moving;
mod newer;
mod older;
mod own_blocks;
mod own_panels;
mod packages;
mod panels;
mod ports;
mod preferences;
mod running;
mod service;
mod using;
mod vault;
mod web;

use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::ExitCode,
};

use anyhow::{Context, Result, bail, ensure};
use clap::Parser;
use cli::{Cli, CloudCommand, Command};
use group::Chosen;
use newer::Own;
use paper::{local::Listener, place};
use tokio::task::{LocalSet, spawn_local};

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
    if let Some(socket) = env::var_os(group::ssh::ASKS) {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("an event loop");
        return runtime.block_on(group::ssh::help(&socket, env::args_os().nth(1))).unwrap_or_else(|error| {
            eprintln!("papercrane: {error}");
            ExitCode::FAILURE
        });
    }
    if env::args_os().nth(1).as_deref() == Some(panels::RUN.as_ref()) {
        return panels::run_own(env::args_os().nth(2).as_deref());
    }
    // It's started for every program that's kept, and what comes after is that program's
    let cli = (env::args_os().nth(1).as_deref() != Some("keep".as_ref())).then(Cli::parse);
    if let Some(folder) = cli.as_ref().and_then(|cli| cli.data_dir.as_ref()) {
        // SAFETY: nothing else runs in this process yet
        unsafe { env::set_var("PAPERBOARD_DIR", folder) };
    }
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("an event loop");
    match LocalSet::new().block_on(&runtime, run(cli)) {
        Ok(code) => code,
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

async fn run(cli: Option<Cli>) -> Result<ExitCode> {
    let Some(cli) = cli else { return keep::run().await.map(|()| ExitCode::SUCCESS) };
    // Only that: a version that's about to replace another is asked for it, also by v0.5
    if cli.version {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(ExitCode::SUCCESS);
    }
    let home = place::home;
    let command = cli.command.unwrap_or(Command::Serve(cli.serve));
    #[cfg(unix)]
    if !matches!(command, Command::Serve(_) | Command::Mcp) {
        // Whoever reads what it says, such as `head`, may have had enough
        // SAFETY: only what the signal does is changed
        unsafe { libc::signal(libc::SIGPIPE, libc::SIG_DFL) };
    }
    match command {
        Command::Serve(how) => {
            // It would be in a folder that's about to be empty
            ensure!(cli.data_dir.is_some() || !moving::is_going()?, "Paperboard's folder is being moved");
            serve(home()?, &how, cli.data_dir.is_none()).await
        }
        Command::Pair { json } => running::pair(&home()?, json).await,
        Command::Identify { json } => identity::print(json),
        Command::Status => running::status(&home()?).await,
        Command::Web => running::page(&home()?).await,
        Command::Closeall => running::close_all(&home()?).await,
        Command::Move => moving::run().await,
        Command::Cloud(CloudCommand::Link { cloud, app }) => running::link_cloud(&home()?, cloud, app).await,
        Command::Cloud(CloudCommand::Unlink) => running::unlink_cloud(&home()?).await,
        Command::UpdateApp { kind } => Ok(app_update::run(&home()?, kind).await),
        Command::Mcp => mcp::run().await.map(|()| ExitCode::SUCCESS),
        Command::Blocks { panel, at, json } => using::blocks(panel.as_deref(), &at, json).await,
        Command::Run { what, dangerous } => using::run(what, dangerous).await,
        Command::Read(what) => using::read(what).await,
        Command::Listen(what) => using::listen(what).await,
        Command::InstallService(how) => service::install(how, cli.data_dir).await,
        Command::UninstallService(which) => service::uninstall(&which).await,
    }
}

/// `is_usual` when nobody said which folder.
async fn serve(home: PathBuf, how: &cli::Serve, is_usual: bool) -> Result<ExitCode> {
    if how.log {
        service::log_to_file(&home)?;
    }
    // Where someone works on them, or a test puts them
    let linked = env::var_os("PAPERBOARD_PANELS").map(PathBuf::from);
    let lock = lock(&home)?;
    if older::is_running(&home).await {
        return Err(OlderRuns(home.display().to_string()).into());
    }
    let own = Own::new()?;
    if own.start()? {
        drop(lock);
        return own.go_on();
    }
    spawn_local(own.clone().settle());
    let socket = place::socket(&home);
    // With the lock held, one that's still here was left by a daemon that crashed
    match fs::remove_file(&socket) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error).with_context(|| format!("can't replace {}", socket.display())),
        _ => {}
    }
    packages::clear(&home.join("packages")).context("can't clear away unfinished packages")?;
    glibc::point(&home.join("packages")).context("can't point at the app's libraries")?;
    if let Err(error) = packages::settle(&home.join("packages"), &home.join("keep")).await {
        eprintln!("papercrane: packages can't be updated: {error:#}");
    }
    if let Err(error) = older::programs::take_over(&home).await {
        eprintln!("papercrane: what v0.5 left running isn't taken over: {error:#}");
    }
    let mut listener = Listener::bind(&socket).with_context(|| format!("can't listen on {}", socket.display()))?;

    let network = Chosen { port: how.listen.port, host: how.listen.host };
    let asked = asked_to_end()?;
    let parent = parent_ended(how.exit_with_parent)?;
    let stop = async move {
        tokio::select! { () = asked => {}, () = parent => {} }
    };
    let mut here = library::here(&home, linked.as_deref())?;
    here.own = own.renews(how.with_app, how.log).then(|| own.clone());
    let ended = hub::serve(home, here, how.with_app, is_usual, network, &mut listener, stop).await;
    listener.close()?;
    if ended? {
        drop(lock);
        return own.go_on();
    }
    Ok(ExitCode::SUCCESS)
}

/// In Paperboard's folder.
const LOCK: &str = "sockets/daemon-v1.lock";

/// Two daemons never share one folder: this is held for as long as one runs.
fn lock(home: &Path) -> Result<fs::File> {
    let sockets = home.join("sockets");
    fs::create_dir_all(&sockets).with_context(|| format!("can't make {}", sockets.display()))?;
    let lock = fs::File::options().create(true).truncate(false).write(true).open(home.join(LOCK))?;
    match lock.try_lock() {
        Ok(()) => Ok(lock),
        Err(fs::TryLockError::WouldBlock) => bail!("already running for {}", home.display()),
        Err(fs::TryLockError::Error(error)) => Err(error.into()),
    }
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

/// Finishes once the program that started this one has ended, if that's `wanted`. Ending a task on
/// Windows only ends what it started, which is the console that this one is in.
fn parent_ended(wanted: bool) -> Result<impl Future<Output = ()>> {
    #[cfg(windows)]
    let parent = wanted.then(keep::parent).transpose()?;
    #[cfg(unix)]
    let parent = wanted.then(std::future::pending::<()>);
    Ok(async move {
        match parent {
            Some(parent) => parent.await,
            None => std::future::pending().await,
        }
    })
}
