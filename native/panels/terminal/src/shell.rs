//! A running shell, and the shells this computer has.
use std::{
    collections::HashSet,
    env, fs, io,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::mpsc as threads,
    thread,
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use base64::Engine;
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use tokio::sync::mpsc;

/// What a shell does, by its stream.
pub enum News {
    /// The next is read once `Shell::read_on` was called.
    Printed(u32, Vec<u8>),
    Ended(u32, u32),
    /// It's a moment later: see `Session::soon`.
    Soon(u32),
    /// No window has drawn anything for a while.
    Stalled(u32),
    /// It was asked to end, and had time to.
    Overdue(u32),
}

pub struct Shell {
    pty: Box<dyn MasterPty + Send>,
    typed: threads::Sender<Vec<u8>>,
    more: threads::Sender<()>,
    pid: Option<u32>,
}

impl Shell {
    /// Starts a shell, the computer's own when none is named.
    pub fn start(
        stream: u32,
        shell: Option<&str>,
        folder: Option<&Path>,
        (cols, rows): (u16, u16),
        scripts: &Path,
        news: mpsc::UnboundedSender<News>,
    ) -> Result<Self> {
        let program = match shell {
            Some(shell) => {
                ensure!(offered().iter().any(|own| own.path == shell), "this computer has no shell {shell}");
                shell.into()
            }
            None => default_shell(),
        };
        let pair = native_pty_system().openpty(size(cols, rows))?;
        let mut command = CommandBuilder::new(&program);
        for (name, _) in env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("PAPERBOARD_")) {
            command.env_remove(name);
        }
        mark(&mut command, &program, scripts)?;
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("TERM_PROGRAM", "Paperboard");
        command.env_remove("OLDPWD");
        if let Some(folder) = folder.map(Path::to_path_buf).or_else(env::home_dir) {
            command.env("PWD", &folder);
            command.cwd(folder);
        }
        let mut child = pair.slave.spawn_command(command).with_context(|| format!("can't start {program}"))?;
        drop(pair.slave);
        let (mut from, mut to) = (pair.master.try_clone_reader()?, pair.master.take_writer()?);
        let (typed, writing) = threads::channel::<Vec<u8>>();
        let (more, asked) = threads::channel();
        let pid = child.process_id();

        // A terminal is read and written with calls that wait, so each waits in a thread of its own
        spawn("write", move || while writing.recv().is_ok_and(|bytes| to.write_all(&bytes).and_then(|()| to.flush()).is_ok()) {})?;
        let printed = news.clone();
        let (last, all_read) = threads::channel::<()>();
        spawn("read", move || {
            let _last = last;
            let mut buffer = vec![0; 64 * 1024];
            // Its end is an error on Linux, and the thread below says it
            while let Ok(read @ 1..) = from.read(&mut buffer) {
                if printed.send(News::Printed(stream, buffer[..read].into())).is_err() || asked.recv().is_err() {
                    break;
                }
            }
        })?;
        spawn("wait", move || {
            let code = child.wait().map_or(1, |status| status.exit_code());
            // Its last words come first. Something it left running can keep the terminal open
            // quiet: either way it has ended
            let _ = all_read.recv_timeout(Duration::from_millis(500));
            // quiet: fails only when this program is ending
            let _ = news.send(News::Ended(stream, code));
        })?;
        Ok(Self { pty: pair.master, typed, more, pid })
    }

    pub fn write(&self, bytes: Vec<u8>) {
        // quiet: fails only once the shell has ended, which `News` says
        let _ = self.typed.send(bytes);
    }

    pub fn read_on(&self) {
        // quiet: the same
        let _ = self.more.send(());
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        self.pty.resize(size(cols, rows))
    }

    /// The program the keyboard reaches: the shell, or what it runs.
    #[cfg(target_os = "linux")]
    pub fn program(&self) -> Option<String> {
        let name = fs::read_to_string(format!("/proc/{}/comm", self.pty.process_group_leader()?)).ok()?;
        Some(name.trim_end().into())
    }

    #[cfg(target_os = "macos")]
    pub fn program(&self) -> Option<String> {
        let mut name = [0u8; 64];
        // SAFETY: it writes at most the size it's given
        let length = unsafe { libc::proc_name(self.pty.process_group_leader()?, name.as_mut_ptr().cast(), name.len() as u32) };
        (length > 0).then(|| String::from_utf8_lossy(&name[..length as usize]).into())
    }

    /// Windows doesn't say which program is in front.
    #[cfg(windows)]
    pub fn program(&self) -> Option<String> {
        None
    }

    /// Asks the shell and what it runs to end, or makes them.
    #[cfg(unix)]
    pub fn end(&self, by_force: bool) {
        let signal = if by_force { libc::SIGKILL } else { libc::SIGHUP };
        let groups = HashSet::from([self.pid.map(|pid| pid as i32), self.pty.process_group_leader()]);
        for group in groups.into_iter().flatten().filter(|group| *group > 1) {
            // SAFETY: a plain system call. The shell leads its own group, so this program isn't in it
            unsafe { libc::killpg(group, signal) };
        }
    }

    /// Closing the terminal ends what runs in it, which dropping this does.
    #[cfg(windows)]
    pub fn end(&self, _by_force: bool) {}
}

fn spawn(name: &str, run: impl FnOnce() + Send + 'static) -> io::Result<()> {
    thread::Builder::new().name(name.into()).stack_size(128 * 1024).spawn(run).map(drop)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols, rows, pixel_width: 0, pixel_height: 0 }
}

/// A shell a new tab can start with.
#[derive(Clone, Debug, PartialEq)]
pub struct Offered {
    pub path: String,
    pub name: String,
}

/// Listed in `/etc/shells`, but nothing a person types into.
const NOT_FOR_PEOPLE: [&str; 7] = ["nologin", "false", "git-shell", "rbash", "systemd-home-fallback-shell", "screen", "tmux"];

/// The shells this computer has, its default first.
pub fn offered() -> Vec<Offered> {
    let mut found: Vec<Offered> = Vec::new();
    let mut seen = HashSet::new();
    let mut offer = |path: PathBuf, name: Option<&str>| {
        let Some(file) = path.file_name().map(|name| name.to_string_lossy().into_owned()) else { return };
        // /bin/bash and /usr/bin/bash are one, but sh linked to bash is still sh
        if let Ok(real) = fs::canonicalize(&path)
            && real.is_file()
            && seen.insert((real, file.to_lowercase()))
        {
            found.push(Offered { path: path.to_string_lossy().into(), name: name.unwrap_or(&file).into() });
        }
    };
    if cfg!(windows) {
        let folder = |name, otherwise: &str| PathBuf::from(env::var_os(name).unwrap_or(otherwise.into()));
        let system = folder("SystemRoot", r"C:\Windows").join("System32");
        offer(system.join(r"WindowsPowerShell\v1.0\powershell.exe"), Some("PowerShell"));
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).for_each(|folder| offer(folder.join("pwsh.exe"), Some("PowerShell 7")));
        offer(system.join("cmd.exe"), Some("Command Prompt"));
        offer(folder("ProgramFiles", r"C:\Program Files").join(r"Git\bin\bash.exe"), Some("Git Bash"));
        offer(system.join("wsl.exe"), Some("WSL"));
    } else {
        offer(default_shell().into(), None);
        let listed = fs::read_to_string("/etc/shells").unwrap_or_default();
        for path in listed.lines().map(str::trim).filter(|line| line.starts_with('/')).map(PathBuf::from) {
            if !path.file_name().is_some_and(|name| NOT_FOR_PEOPLE.iter().any(|not| name == *not)) {
                offer(path, None);
            }
        }
    }
    found
}

fn default_shell() -> String {
    if cfg!(windows) { "powershell.exe".into() } else { CommandBuilder::new_default_prog().get_shell() }
}

/// Makes a shell say where its commands start and end, with a script that runs the person's own
/// startup files first. One without a script here runs as it always does.
fn mark(command: &mut CommandBuilder, shell: &str, scripts: &Path) -> Result<()> {
    let write = |name: &str, text: &str| -> Result<PathBuf> {
        let file = scripts.join(name);
        if fs::read_to_string(&file).ok().as_deref() != Some(text) {
            fs::create_dir_all(scripts)?;
            fs::write(&file, text).with_context(|| format!("can't write {}", file.display()))?;
        }
        Ok(file)
    };
    let name = Path::new(shell).file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    match name.as_str() {
        "bash" => {
            // Git Bash reads a path with forward slashes
            let file = write("paperboard.bash", include_str!("../shell/paperboard.bash"))?.to_string_lossy().replace('\\', "/");
            command.args(["--rcfile", &file]);
        }
        "zsh" => {
            write(".zshenv", include_str!("../shell/zshenv"))?;
            write(".zshrc", include_str!("../shell/zshrc"))?;
            let own = env::var_os("ZDOTDIR");
            command.env("PAPERBOARD_USER_ZDOTDIR_SET", if own.is_some() { "1" } else { "0" });
            command.env("PAPERBOARD_USER_ZDOTDIR", own.unwrap_or_default());
            command.env("ZDOTDIR", scripts);
        }
        "fish" => command.args(["--init-command", include_str!("../shell/paperboard.fish")]),
        "powershell" | "pwsh" => {
            // Not a file: Windows refuses to run scripts by default
            let utf16: Vec<u8> = include_str!("../shell/paperboard.ps1").encode_utf16().flat_map(u16::to_le_bytes).collect();
            command.args(["-NoLogo", "-NoExit", "-EncodedCommand", &base64::prelude::BASE64_STANDARD.encode(utf16)]);
        }
        _ => {}
    }
    Ok(())
}
