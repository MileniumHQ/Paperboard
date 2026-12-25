//! A program that still runs a server's world, though nobody looks after it anymore: from a Paperboard that ended too
//! soon, or started by hand.
use std::{
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};

use anyhow::{Result, ensure};
use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, Signal, System, UpdateKind};
use tokio::task::spawn_blocking;

use super::{Error, Next, Server, What};
use crate::words::Lock;

/// How long it has to save its world. Then it's ended without that.
const SAVING: Duration = Duration::from_secs(30);

/// Ends those that are called `program` and run in this folder.
fn end(folder: &Path, program: &str) -> Result<()> {
    let folder = folders::real(folder)?;
    let mut all = System::new();
    all.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().without_tasks().with_cwd(UpdateKind::Always));
    let is_one = |own: &&sysinfo::Process| {
        let name = own.name().to_string_lossy();
        let name = name.strip_suffix(".exe").unwrap_or(&name);
        name == program && own.cwd().is_some_and(|at| folders::real(at).is_ok_and(|at| at == folder))
    };
    let found: Vec<Pid> = all.processes().values().filter(is_one).map(sysinfo::Process::pid).collect();
    for own in found.iter().filter_map(|pid| all.process(*pid)) {
        // Windows has no way to ask
        if own.kill_with(Signal::Term).is_none() {
            own.kill();
        }
    }
    let begun = Instant::now();
    loop {
        let mut now = System::new();
        now.refresh_processes_specifics(ProcessesToUpdate::Some(&found), true, ProcessRefreshKind::nothing().without_tasks());
        // Whatever started it may not have seen that it ended
        if now.processes().values().all(|own| own.status() == ProcessStatus::Zombie) {
            return Ok(());
        }
        ensure!(begun.elapsed() < SAVING * 2, "{program} doesn't end");
        if begun.elapsed() > SAVING {
            for own in now.processes().values() {
                own.kill();
            }
        }
        sleep(Duration::from_millis(100));
    }
}

impl Server {
    /// Ends whatever else runs its world, and then starts it. `answers` has this ticket once that's done.
    pub fn free(&mut self, ticket: u64) -> Result<()> {
        let program = self.runs().map(|runs| runs.program());
        ensure!(self.lock == Lock::Held && self.is_offline(), "its world isn't locked");
        self.lock = Lock::Ending;
        let folder = self.folder.clone();
        self.hear_of(async move {
            let went = spawn_blocking(move || program.map_or(Ok(()), |program| end(&folder, program))).await;
            What::Freed(ticket, went.map_err(Error::from).flatten())
        });
        Ok(())
    }

    pub(super) fn freed(&mut self, ticket: u64, went: Result<()>) -> Next {
        self.lock = if went.is_ok() { Lock::Free } else { Lock::Held };
        let next = if went.is_ok() { Next::Start } else { Next::Nothing };
        self.answers.push((ticket, went.map(|()| serde_json::Value::Null).map_err(|error| format!("{error:#}"))));
        next
    }
}
