//! Gets a server's software.
use std::{fs, io::ErrorKind, path::Path, process::Stdio, time::Duration};

use anyhow::{Context, Result, bail};
use serde_json::{Map, Value, json};
use tokio::{process::Command, task::spawn_blocking, time::timeout};

use super::{
    launch::{fitting_memory, java_for, numbers},
    lists, options,
    packs::{self, Pack},
    pumpkin,
    software::{self, Kind},
};
use crate::{
    WORDS,
    games::{Job, get_runtime, share, swap::Making},
    list::PACK,
    words::{Runtime, Setup, Step},
};

/// How long an installer may take, which gets the game and its parts by itself.
const INSTALLER: Duration = Duration::from_secs(30 * 60);
/// What a new server with a modpack has, in gigabytes, where there's room for that.
const PACK_MEMORY: f64 = 6.;
/// What no software may bring, as it's the server's or a person's.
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

/// Makes it beside the server's files. Returns what the server's settings say once it's in its place.
pub async fn install(job: Job) -> Result<Map<String, Value>> {
    let going = |step, share, of| (job.news)(Setup::Going { step, share, of });
    going(Step::Looking, None, None);
    let making = Making::begin(&job.folder)?;
    // One knows best what it's for
    let pack = Pack::get(&job, &making).await?;
    let (id, version, build) = match &pack {
        Some(own) => (own.software.id, &own.version, Some(own.build.as_str())),
        None => (job.choice.software.as_str(), &job.choice.version, stays(&job)),
    };
    let own = software::ALL.iter().find(|own| own.id == id).with_context(|| format!("no software {id}"))?;
    let say = |key: &str| WORDS.get(&job.lang, key, &[("software", &own.name), ("version", version)]);
    let home = match numbers(version).with_context(|| say("setup.noBuild"))? {
        _ if id == pumpkin::ID => None,
        version => Some(get_runtime(&job.packages, Runtime::Java(java_for(version)), &job.lang, &*job.news).await?),
    };

    going(Step::Software, None, None);
    let build = software::build(own, version, build, &job.endpoints, &job.lang).await?;
    let files = making.files();
    let file = match build.kind {
        Kind::Jar => files.join("server.jar"),
        Kind::Program => files.join(pumpkin::PROGRAM),
        Kind::Installer { .. } => making.beside().join("installer.jar"),
    };
    fetch::file(&build.url, &file, &build.check, |now| going(Step::Software, share(now.bytes, now.of), now.of)).await?;

    let launch = match &build.kind {
        Kind::Jar => json!({"type": "jar", "jar": "server.jar"}),
        Kind::Program => {
            #[cfg(unix)]
            fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
            json!({"type": "program", "program": pumpkin::PROGRAM})
        }
        Kind::Installer { arguments, jars } => {
            going(Step::Installing, None, None);
            run(home.as_deref().context("no Java")?, &file, &files, &say("setup.installerFailed")).await?;
            entry(&files, arguments, jars).with_context(|| say("setup.installerFailed"))?
        }
    };
    let names = making.names(&NOT_OURS)?;
    let software = json!({"software": id, "version": version, "configured": true});
    let mut settings = software.as_object().cloned().unwrap_or_default();
    if pack.is_some() && !job.was.is_set_up() {
        settings.insert("ramGB".into(), fitting_memory(PACK_MEMORY).into());
    }
    let project = pack.as_ref().map(|own| own.record["projectId"].as_str().unwrap_or_default());
    let mut olds = packs::olds(&job.was, &job.folder, project, brought(&job.was.settings)?)?;
    settings.extend(packs::record(&job.was, pack.as_ref().map(|own| own.record.clone())));
    let install = json!({"software": id, "version": version, "build": build.id, "launch": launch, "files": &names, "staging": null});
    settings.insert("install".into(), install);
    if let Some(here) = pumpkin::turns(&job.folder, id) {
        // What both have
        pumpkin::carry(&job.folder, &files, here, &options::fields(pumpkin::ID, version))?;
    }
    olds.gone.extend(lists::settle(&job.folder, &files, version)?);
    if let Some(pack) = pack {
        pack.lay(&job, &files).await?;
    }
    settings["install"]["staging"] = spawn_blocking(move || making.keep(&names, olds)).await??.into();
    Ok(settings)
}

async fn run(java: &Path, installer: &Path, files: &Path, failed: &str) -> Result<()> {
    let mut command = Command::new(java.join("bin").join(if cfg!(windows) { "java.exe" } else { "java" }));
    command.env("JAVA_HOME", java).arg("-jar").arg(installer).arg("--installServer").arg(files);
    // Before 1.12.2 it puts everything where it runs
    command.current_dir(files).stdin(Stdio::null()).kill_on_drop(true);
    let ended = timeout(INSTALLER, command.output()).await.context(failed.to_string())??;
    if !ended.status.success() {
        let said = [String::from_utf8_lossy(&ended.stdout), String::from_utf8_lossy(&ended.stderr)].concat();
        let lines: Vec<&str> = said.lines().filter(|line| !line.trim().is_empty()).collect();
        bail!("{failed}\n{}", lines[lines.len().saturating_sub(5)..].join("\n"));
    }
    // Its log is there too, and nobody needs that
    let log = files.join(format!("{}.log", installer.file_name().unwrap_or_default().display()));
    fs::remove_file(log).or_else(|error| if error.kind() == ErrorKind::NotFound { Ok(()) } else { Err(error) })?;
    Ok(())
}

/// The build that a server stays on when only its pack goes.
fn stays(job: &Job) -> Option<&str> {
    let was = &job.was;
    let same = (was.text("software"), was.text("version")) == (&*job.choice.software, &*job.choice.version);
    was.settings.get("install")?.get("build")?.as_str().filter(|_| same && was.settings.get(PACK).is_some_and(Value::is_object))
}

/// What an installer left to start.
fn entry(files: &Path, arguments: &str, jars: &[String]) -> Option<Value> {
    let [unix, windows] = ["unix", "win"].map(|system| format!("{arguments}/{system}_args.txt"));
    if files.join(&unix).is_file() && files.join(&windows).is_file() {
        return Some(json!({"type": "argfile", "unix": unix, "windows": windows}));
    }
    jars.iter().find(|jar| files.join(jar).is_file()).map(|jar| json!({"type": "jar", "jar": jar}))
}

/// What the software brought.
fn brought(settings: &Map<String, Value>) -> Result<Vec<String>> {
    match settings.get("install").filter(|own| !own.is_null()) {
        Some(own) => Ok(serde_json::from_value(own["files"].clone())?),
        // Before installs were recorded there was only this
        None => Ok(vec!["server.jar".into()]),
    }
}
