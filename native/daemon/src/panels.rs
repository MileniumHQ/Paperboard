//! The panels on this computer: finding and starting them.
use std::{
    collections::BTreeMap,
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use paper::{Endpoint, PanelInfo, place};
use serde::Deserialize;
use tokio::{net::TcpStream, process::Command, sync::oneshot, time::timeout};

use crate::older;

/// How long a panel that was told to stop has to do it.
const STOP: Duration = Duration::from_secs(3);

pub struct Panel {
    pub info: PanelInfo,
    /// A PNG picture.
    pub icon: Vec<u8>,
    /// The online services it uses.
    pub endpoints: Vec<Endpoint>,
    folder: PathBuf,
    pub program: PathBuf,
}

/// What `manifest.json` says that the daemon needs.
#[derive(Deserialize)]
struct Manifest {
    id: String,
    name: String,
    version: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    icon: String,
    program: String,
    /// Whether it has blocks.
    #[serde(default)]
    blocks: bool,
    #[serde(default)]
    endpoints: BTreeMap<String, Service>,
}

#[derive(Deserialize)]
struct Service {
    name: String,
    url: String,
}

/// Reads the panels in `folder`. One that can't be read is said aloud and left out.
pub fn find(folder: &Path) -> Result<Vec<Panel>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(folder).with_context(|| format!("can't read the panels in {}", folder.display()))? {
        let folder = entry?.path();
        match read(&folder) {
            Ok(panel) => found.push(panel),
            Err(error) => eprintln!("papercrane: {} isn't a panel: {error:#}", folder.display()),
        }
    }
    found.sort_by(|a, b| a.info.name.cmp(&b.info.name));
    Ok(found)
}

fn read(folder: &Path) -> Result<Panel> {
    let manifest: Manifest = serde_json::from_slice(&fs::read(folder.join("manifest.json")).context("no manifest.json")?)?;
    ensure!(folder.file_name().is_some_and(|name| name == manifest.id.as_str()), "its folder isn't named {}", manifest.id);
    let icon = if manifest.icon.is_empty() { Vec::new() } else { fs::read(folder.join(&manifest.icon)).with_context(|| format!("no {}", manifest.icon))? };
    let mut name = DefaultHasher::new();
    icon.hash(&mut name);
    Ok(Panel {
        info: PanelInfo {
            id: manifest.id,
            name: manifest.name,
            description: manifest.description,
            version: manifest.version,
            icon: if icon.is_empty() { String::new() } else { format!("{:016x}", name.finish()) },
            blocks: manifest.blocks,
        },
        icon,
        endpoints: manifest.endpoints.into_iter().map(|(id, Service { name, url })| Endpoint { id, name, url: url.clone(), default: url }).collect(),
        program: folder.join(manifest.program),
        folder: folder.into(),
    })
}

/// Windows gives an accepted connection to every panel that's started later. It would stay open
/// there when the daemon ends, and the other side wouldn't hear that it did.
pub fn keep_from_panels(connection: &TcpStream) -> io::Result<()> {
    #[cfg(windows)]
    socket2::SockRef::from(connection).set_no_inherit(true)?;
    #[cfg(unix)]
    let _ = connection;
    Ok(())
}

/// Starts a panel's program. What's returned second finishes once the program has ended; dropping
/// what's returned first ends it.
pub fn start(panel: &Panel, home: &Path, keeper: &Path, with_app: bool, token: &str) -> Result<(oneshot::Sender<()>, impl Future<Output = ()> + 'static)> {
    let data = home.join("files").join(&panel.info.id);
    let logs = home.join("logs");
    fs::create_dir_all(&data)?;
    fs::create_dir_all(&logs)?;
    older::restores::undo(&home.join("backups/.work"), &panel.info.id, &data)?;
    let log = File::options().create(true).append(true).open(logs.join(format!("{}.log", panel.info.id)))?;
    let mut command = Command::new(&panel.program);
    if with_app {
        command.env(place::WITH_APP_VAR, "1");
    }
    let mut child = command
        .current_dir(&panel.folder)
        .env("PAPERBOARD_DIR", home)
        .env(place::SOCKET_VAR, place::socket(home))
        .env(place::TOKEN_VAR, token)
        .env(place::DATA_VAR, data)
        .env(place::SETTINGS_VAR, home.join("configs").join(format!("{}.json", panel.info.id)))
        .env(place::PACKAGES_VAR, home.join("packages"))
        .env(place::KEEPER_VAR, keeper)
        .env(place::KEEP_VAR, home.join("keep").join(&panel.info.id))
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("can't run {}", panel.program.display()))?;
    let (stop, stopped) = oneshot::channel::<()>();
    let name = panel.info.name.clone();
    let ended = async move {
        tokio::select! {
            _ = child.wait() => return,
            _ = stopped => {}
        }
        // It ends by itself once its connection has closed; one that doesn't is made to
        if timeout(STOP, child.wait()).await.is_err()
            && let Err(error) = child.kill().await
        {
            eprintln!("papercrane: can't stop {name}: {error}");
        }
    };
    Ok((stop, ended))
}
