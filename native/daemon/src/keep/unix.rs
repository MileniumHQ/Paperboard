//! A keeper's program on Linux and macOS.
#[cfg(target_os = "linux")]
use std::fs;
use std::{
    collections::HashSet,
    env, io,
    os::unix::process::{CommandExt, ExitStatusExt},
    process::{Command, Stdio},
};

use anyhow::{Context, Result};
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use tokio::signal::unix::{SignalKind, signal};

use super::Started;

pub struct Held {
    /// Its terminal, if it's in one.
    pty: Option<Box<dyn MasterPty + Send>>,
    pid: Option<u32>,
}

pub fn in_terminal(program: &[String], cols: u16, rows: u16) -> Result<Started> {
    let pair = native_pty_system().openpty(size(cols, rows))?;
    let mut command = CommandBuilder::from_argv(program.iter().map(Into::into).collect());
    command.cwd(env::current_dir()?);
    let mut child = pair.slave.spawn_command(command)?;
    drop(pair.slave);
    let (from, to, pid) = (pair.master.try_clone_reader()?, pair.master.take_writer()?, child.process_id());
    let ended = Box::new(move || child.wait().map_or(1, |status| status.exit_code()));
    Ok(Started { from, to, ended, held: Held { pty: Some(pair.master), pid } })
}

/// What it prints as errors comes in its place among the rest, as in a terminal.
pub fn plain(program: &[String]) -> Result<Started> {
    let (from, out) = io::pipe()?;
    let mut command = Command::new(&program[0]);
    command.args(&program[1..]).stdin(Stdio::piped()).stderr(out.try_clone()?).stdout(out).process_group(0);
    let mut child = command.spawn()?;
    // It holds this end of the pipe open until then
    drop(command);
    let (to, pid) = (child.stdin.take().context("it has no input")?, child.id());
    let ended = Box::new(move || child.wait().map_or(1, |status| status.code().or(status.signal().map(|signal| 128 + signal)).unwrap_or(1) as u32));
    Ok(Started { from: Box::new(from), to: Box::new(to), ended, held: Held { pty: None, pid: Some(pid) } })
}

impl Held {
    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        self.pty.as_ref().context("it isn't in one")?.resize(size(cols, rows))
    }

    /// The program the keyboard reaches: the shell, or what it runs.
    #[cfg(target_os = "linux")]
    pub fn in_front(&self) -> Option<String> {
        let name = fs::read_to_string(format!("/proc/{}/comm", self.pty.as_ref()?.process_group_leader()?)).ok()?;
        Some(name.trim_end().into())
    }

    #[cfg(target_os = "macos")]
    pub fn in_front(&self) -> Option<String> {
        let mut name = [0u8; 64];
        // SAFETY: it writes at most the size it's given
        let length = unsafe { libc::proc_name(self.pty.as_ref()?.process_group_leader()?, name.as_mut_ptr().cast(), name.len() as u32) };
        (length > 0).then(|| String::from_utf8_lossy(&name[..length as usize]).into())
    }

    /// Asks the program and what it runs to end, or makes them.
    pub fn end(&self, by_force: bool) {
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

/// Finishes once the computer wants this keeper to end.
pub fn asked_to_end() -> io::Result<impl Future<Output = ()>> {
    let mut terminate = signal(SignalKind::terminate())?;
    Ok(async move {
        terminate.recv().await;
    })
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols, rows, pixel_width: 0, pixel_height: 0 }
}
