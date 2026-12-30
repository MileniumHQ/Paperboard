//! What scripts can be written in, and what runs them. That's whatever this computer has: nothing is installed for it.
use std::{
    env::{self, consts::EXE_SUFFIX},
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

use paper::{keep::on_its_own, problem::Problem};
use tokio::time::timeout;

use super::problem;

pub struct Language {
    pub id: &'static str,
    pub name: &'static str,
    /// What its files' names end in.
    pub ends: &'static [&'static str],
    pub logo: &'static [u8],
    /// Whatever runs it, the best first.
    runners: &'static [Runner],
}

struct Runner {
    name: &'static str,
    program: &'static str,
    /// Before the file.
    words: &'static [&'static str],
    /// In a folder with one of these, that's what it was made with.
    signs: &'static [&'static str],
}

const fn runner(name: &'static str, program: &'static str, words: &'static [&'static str]) -> Runner {
    Runner { name, program, words, signs: &[] }
}

/// For both of the web's languages.
const WEB: [Runner; 3] = [
    Runner { signs: &["bun.lock", "bun.lockb"], ..runner("Bun", "bun", &["run"]) },
    Runner { signs: &["deno.json", "deno.jsonc", "deno.lock"], ..runner("Deno", "deno", &["run", "--allow-all"]) },
    Runner { signs: &["package-lock.json", "pnpm-lock.yaml", "yarn.lock"], ..runner("Node.js", "node", &[]) },
];

pub const ALL: [Language; 10] = [
    Language { id: "typescript", name: "TypeScript", ends: &["ts", "mts", "cts"], logo: include_bytes!("../../art/languages/typescript.png"), runners: &WEB },
    Language { id: "javascript", name: "JavaScript", ends: &["js", "mjs", "cjs"], logo: include_bytes!("../../art/languages/javascript.png"), runners: &WEB },
    Language {
        id: "python",
        name: "Python",
        ends: &["py"],
        logo: include_bytes!("../../art/languages/python.png"),
        runners: &[runner("Python", "python3", &[]), runner("Python", "python", &[])],
    },
    Language {
        id: "shell",
        name: "Shell",
        ends: &["sh", "bash"],
        logo: include_bytes!("../../art/languages/bash.png"),
        runners: &[runner("Bash", "bash", &[])],
    },
    Language {
        id: "powershell",
        name: "PowerShell",
        ends: &["ps1"],
        logo: include_bytes!("../../art/languages/powershell.png"),
        runners: &[
            runner("PowerShell", "pwsh", &["-NoProfile", "-File"]),
            runner("PowerShell", "powershell", &["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]),
        ],
    },
    Language { id: "ruby", name: "Ruby", ends: &["rb"], logo: include_bytes!("../../art/languages/ruby.png"), runners: &[runner("Ruby", "ruby", &[])] },
    Language { id: "lua", name: "Lua", ends: &["lua"], logo: include_bytes!("../../art/languages/lua.png"), runners: &[runner("Lua", "lua", &[])] },
    Language { id: "php", name: "PHP", ends: &["php"], logo: include_bytes!("../../art/languages/php.png"), runners: &[runner("PHP", "php", &[])] },
    Language { id: "go", name: "Go", ends: &["go"], logo: include_bytes!("../../art/languages/go.png"), runners: &[runner("Go", "go", &["run"])] },
    // Cargo finds the file by itself, from its folder
    Language {
        id: "rust",
        name: "Rust",
        ends: &["rs"],
        logo: include_bytes!("../../art/languages/rust.png"),
        runners: &[runner("Cargo", "cargo", &["run", "--release", "--quiet"])],
    },
];

/// The one that a file with this name is in.
pub fn of(file: &str) -> Option<&'static Language> {
    let end = Path::new(file).extension()?.to_str()?.to_lowercase();
    ALL.iter().find(|own| own.ends.contains(&end.as_str()))
}

impl Language {
    pub fn is_for_the_web(&self) -> bool {
        matches!(self.id, "typescript" | "javascript")
    }

    /// How a file in this folder is run, and the name of what does that. `path` is where programs are looked for.
    pub fn command(&self, folder: &Path, file: &str, path: &OsStr) -> Result<(Command, &'static str), Problem> {
        let known = |own: &&Runner| own.signs.iter().any(|sign| folder.join(sign).exists());
        let first = self.runners.iter().find(known);
        let mut all = first.into_iter().chain(self.runners);
        // One of its own, with what it needs
        let venv = folder.join(".venv").join(if cfg!(windows) { "Scripts" } else { "bin" }).join(format!("python{EXE_SUFFIX}"));
        let found =
            if self.id == "python" && venv.is_file() { Some((venv, &self.runners[0])) } else { all.find_map(|own| Some((find(own.program, path)?, own))) };
        let Some((program, runner)) = found else {
            let mut names: Vec<_> = self.runners.iter().map(|own| own.name).collect();
            names.dedup();
            return Err(problem("noRunner").with("language", self.name).with("programs", names.join(", ")));
        };
        let mut command = Command::new(program);
        command.args(runner.words);
        if self.id != "rust" {
            command.arg(file);
        }
        command.current_dir(folder).env("PATH", path).env("PYTHONUNBUFFERED", "1");
        Ok((command, runner.name))
    }
}

fn find(program: &str, path: &OsStr) -> Option<PathBuf> {
    env::split_paths(path).map(|folder| folder.join(format!("{program}{EXE_SUFFIX}"))).find(|own| is_program(own))
}

#[cfg(unix)]
fn is_program(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    file.metadata().is_ok_and(|own| own.is_file() && own.permissions().mode() & 0o111 != 0)
}

#[cfg(windows)]
fn is_program(file: &Path) -> bool {
    // The store's stand-ins for Python have nothing in them
    file.metadata().is_ok_and(|own| own.is_file() && own.len() > 0)
}

/// Where someone's programs are. Paperboard may have been started without a shell, which is where many of them are added,
/// such as by nvm. `papercrane` is there first.
pub async fn path(papercrane: &Path) -> OsString {
    let own = env::var_os("PATH").unwrap_or_default();
    let shell = if cfg!(unix) { of_shell().await } else { None };
    let mut all: Vec<PathBuf> = papercrane.parent().map(Into::into).into_iter().collect();
    for folder in shell.iter().chain([&own]).flat_map(env::split_paths) {
        if folder.is_absolute() && !all.contains(&folder) {
            all.push(folder);
        }
    }
    env::join_paths(all).unwrap_or(own)
}

/// What a new terminal has. Whatever else the shell says at its start is passed over.
async fn of_shell() -> Option<OsString> {
    const MARK: &str = "paperboard-path=";
    let mut command = Command::new(env::var_os("SHELL")?);
    command.args(["-ilc", &format!("printf '\\n%s%s\\n' '{MARK}' \"$PATH\"")]).stdin(Stdio::null()).stderr(Stdio::null());
    // It isn't to take the terminal that Paperboard may have been started in
    on_its_own(&mut command);
    let mut command = tokio::process::Command::from(command);
    let said = timeout(Duration::from_secs(5), command.kill_on_drop(true).output()).await.ok()?.ok()?;
    let said = String::from_utf8_lossy(&said.stdout).into_owned();
    said.lines().rev().find_map(|line| line.strip_prefix(MARK)).filter(|path| !path.is_empty()).map(Into::into)
}
