//! The shells this computer has, and how one is started.
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context, Result, ensure};
use base64::Engine;
use serde::{Deserialize, Serialize};

/// Starts a shell, the computer's own when none is named.
pub fn command(shell: Option<&str>, folder: Option<&Path>, scripts: &Path) -> Result<Command> {
    let program = match shell {
        Some(shell) => {
            ensure!(offered().iter().any(|own| own.path == shell), "this computer has no shell {shell}");
            shell.into()
        }
        None => default_shell(),
    };
    let mut command = Command::new(&program);
    mark(&mut command, &program, scripts)?;
    command.env("TERM", "xterm-256color").env("COLORTERM", "truecolor").env("TERM_PROGRAM", "Paperboard").env_remove("OLDPWD");
    if let Some(folder) = folder.map(Path::to_path_buf).or_else(env::home_dir) {
        command.env("PWD", &folder).current_dir(folder);
    }
    Ok(command)
}

/// Runs one line in the home folder, without anyone at it.
pub fn one_shot(line: &str) -> Command {
    let mut command = if cfg!(windows) { Command::new("cmd.exe") } else { Command::new("sh") };
    command.args(if cfg!(windows) { &["/d", "/s", "/c"][..] } else { &["-c"] }).arg(line);
    if let Some(home) = env::home_dir() {
        command.current_dir(home);
    }
    command
}

/// A shell a new tab can start with.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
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

#[cfg(windows)]
fn default_shell() -> String {
    "powershell.exe".into()
}

/// The one this person signs in with. A daemon that runs as a service isn't told in its environment.
#[cfg(unix)]
fn default_shell() -> String {
    let told = env::var("SHELL").ok().filter(|shell| Path::new(shell).is_file());
    let own = || {
        // SAFETY: what it returns stays until the next such call, and is copied before that. Only
        // one thread of this program makes them
        unsafe {
            let user = libc::getpwuid(libc::getuid()).as_ref()?;
            let shell = std::ffi::CStr::from_ptr(user.pw_shell.as_ref()?).to_str().ok()?;
            Some(shell.to_string()).filter(|shell| Path::new(shell).is_file())
        }
    };
    told.or_else(own).unwrap_or_else(|| "/bin/sh".into())
}

/// Makes a shell say where its commands start and end, with a script that runs the person's own
/// startup files first. One without a script here runs as it always does.
fn mark(command: &mut Command, shell: &str, scripts: &Path) -> Result<()> {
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
        "fish" => drop(command.args(["--init-command", include_str!("../shell/paperboard.fish")])),
        "powershell" | "pwsh" => {
            // Not a file: Windows refuses to run scripts by default
            let utf16: Vec<u8> = include_str!("../shell/paperboard.ps1").encode_utf16().flat_map(u16::to_le_bytes).collect();
            command.args(["-NoLogo", "-NoExit", "-EncodedCommand", &base64::prelude::BASE64_STANDARD.encode(utf16)]);
        }
        _ => {}
    }
    Ok(())
}
