//! Papercrane replaces its own program with a newer one, which goes on in its place. The app's is part of the app, and
//! comes with that.
//!
//! What it takes for that is in a folder beside the program, as v0.5 has it too: the one from before stays there until
//! the new one has run for a while. If that keeps ending, the one from before is put back.
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use paper::{place, problem::Problem, store};
use serde::{Deserialize, Serialize};
use tokio::{process::Command, time::timeout};

use crate::{
    group::{Version, release::Release},
    packages,
};

/// The new one has this long to say its version, before it's used.
const PROBE: Duration = Duration::from_secs(30);
/// It's good once it has run for this long, which is before it looks for the next one. It's taken back when it began so
/// often without that.
const GOOD: Duration = Duration::from_secs(15);
const STARTS: u32 = 3;

const STATE: &str = "state.json";
const BEFORE: &str = "previous";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct State {
    /// Of the one that was put in place.
    version: String,
    binary_sha256: String,
    #[serde(default)]
    starts: u32,
}

/// The program that runs, where it was when it started: afterwards the system may say something else.
#[derive(Clone)]
pub struct Own {
    program: PathBuf,
    folder: PathBuf,
}

impl Own {
    pub fn new() -> Result<Self> {
        let program = env::current_exe().and_then(|own| folders::real(&own)).context("can't tell where this program is")?;
        Ok(Self { folder: with(&program, ".update"), program })
    }

    /// Whether it can replace itself, and then goes on. One that's being worked on isn't replaced, but for tests. Windows
    /// has no way to go on with another program, but starts a service again.
    pub fn renews(&self, with_app: bool, is_service: bool) -> bool {
        let is_released = !cfg!(debug_assertions) || env::var_os("PAPERBOARD_RELEASE_PUBLIC_KEY").is_some();
        // On Android it's a part of the app, which is what gets a new version
        !with_app && is_released && (cfg!(unix) || is_service) && !cfg!(target_os = "android")
    }

    /// The version that kept ending, which isn't tried again.
    fn refused(&self) -> PathBuf {
        with(&self.program, ".refused")
    }

    /// Counts this start, when it's one of the first of a new version. True when the one from before is back in its place.
    pub fn start(&self) -> Result<bool> {
        let file = self.folder.join(STATE);
        let state: Option<State> = store::load(&file).with_context(|| format!("{} is damaged", file.display()))?;
        let Some(mut state) = state.filter(|own| own.version == env!("CARGO_PKG_VERSION")) else {
            self.clear();
            return Ok(false);
        };
        state.starts += 1;
        if state.starts <= STARTS || !self.folder.join(BEFORE).exists() {
            store::save(&file, &state)?;
            return Ok(false);
        }
        store::save(&self.refused(), &state.version)?;
        self.put(&self.folder.join(BEFORE), "failed")?;
        self.clear();
        Ok(true)
    }

    /// Once it has run for a while, the one from before isn't needed anymore.
    pub async fn settle(self) {
        if self.folder.exists() {
            tokio::time::sleep(GOOD).await;
            self.clear();
        }
    }

    /// Keepers go on with the program that they were started with, which Windows then doesn't delete.
    fn clear(&self) {
        let Ok(kept) = fs::read_dir(&self.folder) else { return };
        for kept in kept.flatten() {
            let path = kept.path();
            // quiet: what can't go yet does so after a later start
            let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
        }
        // quiet: the same
        let _ = fs::remove_dir(&self.folder);
    }

    /// Puts a program in the place of this one, which gets that name in the folder.
    fn put(&self, new: &Path, name: &str) -> io::Result<()> {
        let old = self.folder.join(name);
        match fs::remove_file(&old) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                // It still runs, on Windows. Its place has to be free
                fs::rename(&old, tempfile::Builder::new().prefix("left-").tempdir_in(&self.folder)?.keep().join(name))?;
            }
            _ => {}
        }
        if cfg!(unix) {
            // So that there's always one in this place
            fs::hard_link(&self.program, old)?;
            return fs::rename(new, &self.program);
        }
        fs::rename(&self.program, &old)?;
        fs::rename(new, &self.program).inspect_err(|_| {
            // quiet: the first error is the one to tell
            let _ = fs::rename(&old, &self.program);
        })
    }

    /// Looks for a newer version, and puts it in its place. True when there was one, and this one should end.
    pub async fn look(&self, registry: &str) -> Result<bool> {
        let Some(release) = Release::find(registry, &packages::key(), place::system()).await? else { return Ok(false) };
        let version = Version::read(&release.version).with_context(|| format!("{} isn't a version", release.version))?;
        let refused: Option<String> = store::load(&self.refused())?;
        if version <= Version::own() || refused.and_then(|own| Version::read(&own)) >= Some(version) {
            return Ok(false);
        }
        eprintln!("papercrane: Paperboard {} comes in the place of {}", release.version, Version::own());
        fs::create_dir_all(&self.folder).with_context(|| format!("can't write beside {}", self.program.display()))?;
        let getting = tempfile::Builder::new().prefix("getting-").tempdir_in(&self.folder)?;
        let (_, binary_sha256) = release.get(getting.path(), |_| {}).await?;
        let new = release.program_in(getting.path());
        #[cfg(unix)]
        fs::set_permissions(&new, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
        let said = version_of(&new).await.with_context(|| format!("version {} doesn't start on this computer", release.version))?;
        ensure!(said == release.version, "it says it's version {said}, and was signed as {}", release.version);
        store::save(&self.folder.join(STATE), &State { version: said, binary_sha256, starts: 0 })?;
        self.put(&new, BEFORE)?;
        Ok(true)
    }

    /// Goes on as the program that's in this one's place now, with what this one was started with.
    pub fn go_on(&self) -> Result<ExitCode> {
        #[cfg(unix)]
        {
            let mut command = std::process::Command::new(&self.program);
            let error = std::os::unix::process::CommandExt::exec(command.args(env::args_os().skip(1)));
            Err(error).with_context(|| format!("can't go on as {}", self.program.display()))
        }
        // The service starts it again
        #[cfg(windows)]
        Ok(ExitCode::SUCCESS)
    }
}

fn with(program: &Path, end: &str) -> PathBuf {
    let mut name = program.as_os_str().to_owned();
    name.push(end);
    name.into()
}

async fn version_of(program: &Path) -> Result<String> {
    let mut command = Command::new(program);
    let asked = command.arg("--version").stdin(std::process::Stdio::null()).kill_on_drop(true).output();
    let said = timeout(PROBE, asked).await.map_err(|_| Problem::system("it doesn't answer"))??;
    ensure!(said.status.success(), "{}: {}", said.status, String::from_utf8_lossy(&said.stderr).trim());
    Ok(String::from_utf8_lossy(&said.stdout).trim().into())
}
