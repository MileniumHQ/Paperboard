//! Sets a server up. Everything is made in a folder beside its files, so that one that isn't ready
//! has nothing of it.
use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Map, Value, json};
use tokio::{process::Command, time::timeout};

use super::{
    launch::{java_for, numbers},
    software::{self, Kind},
};
use crate::{
    WORDS,
    games::{Job, get_java, share},
    words::{Setup, Step},
};

/// How long an installer may take, which gets the game and its parts by itself.
const INSTALLER: Duration = Duration::from_secs(30 * 60);
/// The names v0.5 has for such folders, and what it keeps in one that has files of a person's.
const FOLDER: &str = ".install-";
const JOURNAL: &str = "journal.json";
/// What an install never has, as it's the server's or a person's.
const NOT_OURS: [&str; 15] = [
    "config",
    "mods",
    "plugins",
    "logs",
    "crash-reports",
    "world",
    "world_nether",
    "world_the_end",
    "server.properties",
    "eula.txt",
    "ops.json",
    "whitelist.json",
    "banned-players.json",
    "banned-ips.json",
    "usercache.json",
];

/// The folder an install is made in. It goes when the install is over, however that went.
struct Making(PathBuf);

impl Making {
    fn begin(folder: &Path) -> Result<Self> {
        fs::create_dir_all(folder)?;
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            // One that this program had no time to take away
            if entry.file_name().to_string_lossy().starts_with(FOLDER) && !entry.path().join(JOURNAL).exists() {
                fs::remove_dir_all(entry.path())?;
            }
        }
        let own = folder.join(format!("{FOLDER}{}-1", SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis()));
        fs::create_dir_all(own.join("server"))?;
        Ok(Self(own))
    }
}

impl Drop for Making {
    fn drop(&mut self) {
        match fs::remove_dir_all(&self.0) {
            Err(error) if error.kind() != ErrorKind::NotFound => eprintln!("{} is left over: {error}", self.0.display()),
            _ => {}
        }
        if let Some(folder) = self.0.parent() {
            // quiet: one that has any files stays
            let _ = fs::remove_dir(folder);
        }
    }
}

/// Returns what the server's settings say of it afterwards.
pub async fn install(job: Job) -> Result<Map<String, Value>> {
    let (id, version) = (&job.choice.software, &job.choice.version);
    let own = software::ALL.iter().find(|own| own.id == *id).with_context(|| format!("no software {id}"))?;
    let say = |key: &str| WORDS.get(&job.lang, key, &[("software", &own.name), ("version", version)]);
    let going = |step, share| (job.news)(Setup::Going { step, share });

    going(Step::Looking, None);
    let java = java_for(numbers(version).with_context(|| say("setup.noBuild"))?);
    let build = software::build(own, version, &job.endpoints, &job.lang).await?;

    let making = Making::begin(&job.folder)?;
    let files = making.0.join("server");
    let file = if build.kind == Kind::Jar { files.join("server.jar") } else { making.0.join("installer.jar") };
    fetch::file(&build.url, &file, &build.check, |now| going(Step::Software, share(now.bytes, now.of))).await?;

    let home = get_java(&job.packages, &format!("java-{java}"), java, &job.lang, &*job.news).await?;

    let launch = match &build.kind {
        Kind::Jar => json!({"type": "jar", "jar": "server.jar"}),
        Kind::Installer { arguments, jars } => {
            going(Step::Installing, None);
            run(&home, &file, &files, &say("setup.installerFailed")).await?;
            entry(&files, arguments, jars).with_context(|| say("setup.installerFailed"))?
        }
    };
    let names = put(&files, &job.folder)?;
    let staging = making.0.file_name().unwrap_or_default().to_string_lossy();
    let install = json!({"software": id, "version": version, "build": build.id, "launch": launch, "files": names, "staging": staging});
    let settings = json!({"software": id, "version": version, "configured": true, "install": install});
    Ok(settings.as_object().cloned().unwrap_or_default())
}

async fn run(java: &Path, installer: &Path, files: &Path, failed: &str) -> Result<()> {
    let mut command = Command::new(java.join("bin").join(if cfg!(windows) { "java.exe" } else { "java" }));
    command.env("JAVA_HOME", java).arg("-jar").arg(installer).arg("--installServer").arg(files);
    // It writes its log where it runs
    command.current_dir(installer.parent().context("no folder")?).stdin(Stdio::null()).kill_on_drop(true);
    let ended = timeout(INSTALLER, command.output()).await.context(failed.to_string())??;
    if !ended.status.success() {
        let said = [String::from_utf8_lossy(&ended.stdout), String::from_utf8_lossy(&ended.stderr)].concat();
        let lines: Vec<&str> = said.lines().filter(|line| !line.trim().is_empty()).collect();
        bail!("{failed}\n{}", lines[lines.len().saturating_sub(5)..].join("\n"));
    }
    Ok(())
}

/// What an installer left to start.
fn entry(files: &Path, arguments: &str, jars: &[String]) -> Option<Value> {
    let [unix, windows] = ["unix", "win"].map(|system| format!("{arguments}/{system}_args.txt"));
    if files.join(&unix).is_file() && files.join(&windows).is_file() {
        return Some(json!({"type": "argfile", "unix": unix, "windows": windows}));
    }
    jars.iter().find(|jar| files.join(jar).is_file()).map(|jar| json!({"type": "jar", "jar": jar}))
}

/// Moves what was made in among the server's files, and returns the names of that.
fn put(made: &Path, folder: &Path) -> Result<Vec<String>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(made)? {
        let name = entry?.file_name().into_string().ok().context("a file with a damaged name")?;
        ensure!(!NOT_OURS.contains(&name.to_lowercase().as_str()) && !name.starts_with('.'), "an install can't have {name}");
        names.push(name);
    }
    names.sort();
    names.iter().try_for_each(|name| place(&made.join(name), &folder.join(name)))?;
    Ok(names)
}

/// Some of it may be there from a time that didn't end well.
fn place(from: &Path, to: &Path) -> io::Result<()> {
    if !(from.is_dir() && to.is_dir()) {
        return fs::rename(from, to);
    }
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        place(&entry.path(), &to.join(entry.file_name()))?;
    }
    Ok(())
}
