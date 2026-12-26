//! Running SteamCMD. It changes itself and what's beside it, so this panel has its own copy, and runs one at a time.
use std::{
    collections::VecDeque,
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::{Context, Error, Result, bail, ensure};
use paper::panel::{Packages, Panel};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    process::{Child, Command},
    sync::Mutex,
    task::spawn_blocking,
    time::timeout,
};

use crate::{WORDS, games::release::FOLDER};

/// What the registry calls it.
const PACKAGE: &str = "steamcmd";
/// Where the panel's copy is, and what's its home.
const OWN: &str = ".steam";
const NAME: &str = if cfg!(windows) { "steamcmd.exe" } else { "steamcmd.sh" };
/// What the one for Linux starts, and what that needs from the system.
const INNER: &str = "linux32/steamcmd";
const LOADER: &str = "/lib/ld-linux.so.2";
/// What it gets is for the system that runs it, which is the small Linux on a Mac.
const FOR: &[&str] = if cfg!(target_os = "macos") { &["+@sSteamCmdForcePlatformType", "linux"] } else { &[] };
/// How long an answer may take, and all of a server.
pub const ASKING: Duration = Duration::from_secs(1800);
pub const GETTING: Duration = Duration::from_secs(6 * 3600);
/// How many of its last lines are told with what went wrong.
const LAST: usize = 8;

static TURN: Mutex<()> = Mutex::const_new(());

pub struct Program {
    path: PathBuf,
    home: PathBuf,
    lang: String,
}

/// How a run ended.
pub struct Ended {
    code: Option<i32>,
    last: VecDeque<String>,
}

impl Ended {
    /// What went wrong, with what it said last.
    pub fn with(&self, mut words: String) -> String {
        if let Some(code) = self.code.filter(|code| *code != 0) {
            words += &format!(" ({code})");
        }
        self.last.iter().for_each(|line| words += &format!("\n{line}"));
        words
    }
}

/// What games load to be on Steam. On Linux, SteamCMD puts it there whenever it runs.
pub fn client() -> Vec<PathBuf> {
    if cfg!(windows) {
        ["steamclient64.dll", "tier0_s64.dll", "vstdlib_s64.dll"].map(|own| redist().join(own)).into()
    } else if cfg!(target_os = "macos") {
        vec![redist().join("linux64/steamclient.so")]
    } else {
        vec![Panel::data().join(OWN).join("steamcmd/linux64/steamclient.so")]
    }
}

/// Where that is gotten to by itself on the others.
pub fn redist() -> PathBuf {
    Panel::data().join(OWN).join("redist").join(FOLDER)
}

/// Ends it, and all that it started, when nobody wants what it does anymore.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(group) = self.0.id().and_then(|id| i32::try_from(id).ok()).filter(|group| *group > 1) {
            // SAFETY: a plain system call. It leads its own group, so this program isn't in it
            unsafe { libc::killpg(group, libc::SIGKILL) };
        }
        // quiet: it has ended by itself
        #[cfg(not(unix))]
        let _ = self.0.start_kill();
    }
}

impl Program {
    pub async fn get(packages: &Packages, lang: &str) -> Result<Self> {
        // The one for a Mac is for Intel
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            let went = Command::new("/usr/bin/arch").args(["-x86_64", "/usr/bin/true"]).stderr(Stdio::null()).status().await?;
            ensure!(went.success(), WORDS.get(lang, "hosts.rosetta", &[]));
        }
        let from = packages.get(PACKAGE, lang, |_| {}).await.map_err(Error::msg)?.join("bin");
        let own = Panel::data().join(OWN);
        let (home, path) = (own.join("home"), own.join("steamcmd").join(NAME));
        let _turn = TURN.lock().await;
        if !path.is_file() {
            let into = own.join("steamcmd");
            spawn_blocking(move || put(&from, &into)).await??;
        }
        fs::create_dir_all(&home)?;
        if cfg!(target_os = "linux") {
            can_run(&path.with_file_name(INNER), lang)?;
        }
        Ok(Self { path, home, lang: lang.into() })
    }

    /// Does this, once it's its turn. `heard` gets each line.
    pub async fn run(&self, words: &[String], within: Duration, mut heard: impl FnMut(&str)) -> Result<Ended> {
        let _turn = TURN.lock().await;
        // On Windows, one that changed itself does nothing else, and says so with its code
        if cfg!(windows) {
            let mut tries = 0;
            while self.once(&["+quit".into()], ASKING, &mut |_| {}).await?.code != Some(0) {
                tries += 1;
                ensure!(tries < 3, WORDS.get(&self.lang, "steam.keepsChanging", &[]));
            }
        }
        self.once(words, within, &mut heard).await
    }

    async fn once(&self, words: &[String], within: Duration, heard: &mut impl FnMut(&str)) -> Result<Ended> {
        let mut command = Command::new(&self.path);
        command.args(FOR).args(words).current_dir(self.path.parent().context("it's in no folder")?).env("HOME", &self.home);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        command.process_group(0);
        let mut own = Running(command.spawn().with_context(|| self.path.display().to_string())?);
        let (Some(out), Some(wrong)) = (own.0.stdout.take(), own.0.stderr.take()) else { bail!("nothing can be read of it") };
        let mut last = VecDeque::new();
        let mut hear = |line: &str| {
            heard(line);
            last.push_back(line.to_string());
            if last.len() > LAST {
                last.pop_front();
            }
        };
        let run = async {
            let (mut out, mut wrong) = (Lines::of(out), Lines::of(wrong));
            let (mut more, mut also) = (true, true);
            while more || also {
                let line = tokio::select! {
                    line = out.next(), if more => { more = line.is_some(); line }
                    line = wrong.next(), if also => { also = line.is_some(); line }
                };
                if let Some(line) = line.filter(|line| !line.is_empty()) {
                    hear(&line);
                }
            }
            own.0.wait().await
        };
        let code = timeout(within, run).await.with_context(|| WORDS.get(&self.lang, "steam.tooLong", &[]))??.code();
        Ok(Ended { code, last })
    }
}

struct Lines<R>(BufReader<R>);

impl<R: AsyncRead + Unpin> Lines<R> {
    fn of(from: R) -> Self {
        Self(BufReader::new(from))
    }

    /// The next one, without what colors it. `None` when there are no more.
    async fn next(&mut self) -> Option<String> {
        let mut line = Vec::new();
        // quiet: what can't be read has ended
        if self.0.read_until(b'\n', &mut line).await.unwrap_or_default() == 0 {
            return None;
        }
        let line = String::from_utf8_lossy(&line);
        // How far it is comes over what it said before
        let line = line.trim_end().rsplit('\r').next().unwrap_or_default();
        Some(plain(line).trim().into())
    }
}

/// Without what a terminal takes as orders.
fn plain(line: &str) -> String {
    let mut parts = line.split("\x1b[");
    let first = parts.next().unwrap_or_default().to_string();
    parts.fold(first, |all, part| all + part.find(|own: char| own.is_ascii_alphabetic()).map_or("", |end| &part[end + 1..]))
}

/// All at once, so that it's never half of it.
fn put(from: &Path, into: &Path) -> Result<()> {
    let beside = into.with_extension("new");
    if beside.exists() {
        fs::remove_dir_all(&beside)?;
    }
    if into.exists() {
        fs::remove_dir_all(into)?;
    }
    copy(from, &beside)?;
    Ok(fs::rename(&beside, into)?)
}

fn copy(from: &Path, into: &Path) -> Result<()> {
    fs::create_dir_all(into)?;
    for entry in fs::read_dir(from).with_context(|| from.display().to_string())? {
        let entry = entry?;
        let to = into.join(entry.file_name());
        if entry.path().is_dir() { copy(&entry.path(), &to)? } else { fs::copy(entry.path(), to).map(drop)? }
    }
    Ok(())
}

/// Fails with what the system lacks. SteamCMD is for 32 bits, and a system may have nothing that runs those.
fn can_run(inner: &Path, lang: &str) -> Result<()> {
    let own = fs::read(inner).with_context(|| inner.display().to_string())?;
    let needs = own.windows(LOADER.len()).take(4096).any(|part| part == LOADER.as_bytes());
    if !needs || Path::new(LOADER).exists() {
        return Ok(());
    }
    // quiet: a system without that file isn't one that's known here
    let system = fs::read_to_string("/etc/os-release").unwrap_or_default();
    match package(&system) {
        Some(package) => bail!(WORDS.get(lang, "steam.needsNamed", &[("package", &package)])),
        None => bail!(WORDS.get(lang, "steam.needs", &[])),
    }
}

/// What a system calls the libraries for 32 bits, by its `/etc/os-release`.
fn package(system: &str) -> Option<&'static str> {
    let own = |name: &str| system.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix('=')).unwrap_or_default().trim_matches(['"', '\'']);
    let ids: Vec<&str> = own("ID").split_whitespace().chain(own("ID_LIKE").split_whitespace()).collect();
    let is = |of: &[&str]| ids.iter().any(|id| of.contains(id));
    if is(&["arch", "manjaro", "endeavouros"]) {
        Some("lib32-glibc")
    } else if is(&["debian", "ubuntu"]) {
        Some("libc6:i386")
    } else if is(&["fedora", "rhel", "centos"]) {
        Some("glibc.i686")
    } else {
        ids.iter().any(|id| *id == "suse" || id.starts_with("opensuse")).then_some("glibc-32bit")
    }
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::super::Steam;
    use super::*;

    #[test]
    fn every_system_calls_its_libraries_something_else() {
        assert_eq!(package("NAME=\"Linux Mint\"\nID=linuxmint\nID_LIKE=\"ubuntu debian\"\n"), Some("libc6:i386"));
        assert_eq!(package("ID=\"opensuse-leap\"\nID_LIKE=\"suse opensuse\"\n"), Some("glibc-32bit"));
        assert_eq!(package("ID=nixos\n"), None);
        assert_eq!(plain("\x1b[0mSuccess! \x1b[1;32mApp\x1b[0m"), "Success! App");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn what_players_made_is_there_or_it_says_what_is_not() {
        use std::{os::unix::fs::PermissionsExt, sync::Mutex};
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("steamcmd.sh");
        // Has everything but item 13
        let words = r#"#!/bin/sh
while [ $# -gt 0 ]; do
    if [ "$1" = +force_install_dir ]; then into=$2; fi
    if [ "$1" = +workshop_download_item ]; then
        if [ "$3" = 13 ]; then
            echo "ERROR! Download item 13 failed (File Not Found)."
        else
            mkdir -p "$into/steamapps/workshop/content/$2/$3"
            printf '\033[0mSuccess. Downloaded item %s to "%s" (5 bytes)\n' "$3" "$into"
        fi
    fi
    shift
done
"#;
        fs::write(&path, words).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        let program = Program { path, home: home.path().into(), lang: "en".into() };
        let steam = Steam { program, lang: "en".into() };
        let (into, heard) = (home.path().join("items"), Mutex::new(Vec::new()));
        let there = steam.download(5, &[11, 12], &into, |count| heard.lock().unwrap().push(count)).await.unwrap();
        assert_eq!(there, ["11", "12"].map(|item| into.join("steamapps/workshop/content/5").join(item)));
        assert_eq!(*heard.lock().unwrap(), [0, 1, 2]);
        let wrong = steam.download(5, &[12, 13], &into, |_| {}).await.unwrap_err().to_string();
        assert!(wrong.contains("13: File Not Found") && !wrong.contains("12: "), "{wrong}");
    }
}
