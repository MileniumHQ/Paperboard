//! The panels on this computer: finding and starting them.
use std::{
    collections::BTreeMap,
    env,
    ffi::OsStr,
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io,
    path::{Component, Path, PathBuf},
    process::{ExitCode, Stdio},
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use paper::{Endpoint, HOME, PanelInfo, SETTINGS, Words, as_is, is_own, place};
use serde::Deserialize;
use tokio::{net::TcpStream, process::Command, sync::oneshot, time::timeout};

use crate::{
    group::{Version, is_panel_id},
    older,
};

/// How long a panel that was told to stop has to do it.
const STOP: Duration = Duration::from_secs(3);

/// Paperboard's own, which are part of this program: they come and go with it.
const OWN: [Own; 3] = [
    Own { id: HOME, name: "Home", run: widgets::main, icon: &[], description: Words::new },
    Own { id: SETTINGS, name: "Settings", run: settings::main, icon: &[], description: Words::new },
    Own {
        id: "scripts",
        name: "Scripts",
        run: scripts::main,
        icon: include_bytes!("../../../branding/icons/png/scripts.png"),
        description: scripts::description,
    },
];

struct Own {
    id: &'static str,
    name: &'static str,
    run: fn() -> ExitCode,
    /// Neither the icon nor this is there for the ones that aren't among the others on Home.
    icon: &'static [u8],
    description: fn() -> Words,
}

/// What starts one of those, before its ID.
pub const RUN: &str = "panel";

pub fn run_own(id: Option<&OsStr>) -> ExitCode {
    match OWN.iter().find(|own| id == Some(own.id.as_ref())) {
        Some(own) => (own.run)(),
        None => {
            eprintln!("papercrane: there's no such panel in this program");
            ExitCode::FAILURE
        }
    }
}

pub enum Found {
    Panel(Box<Panel>),
    /// One from before v0.6, which nothing here can run.
    Older {
        id: String,
        name: String,
    },
}

pub struct Panel {
    pub info: PanelInfo,
    /// The first version of Paperboard that can run it.
    pub needs: Option<Version>,
    /// A PNG picture.
    pub icon: Vec<u8>,
    /// The online services it uses.
    pub endpoints: Vec<Endpoint>,
    folder: PathBuf,
    /// None for one of Paperboard's own.
    pub program: Option<PathBuf>,
}

/// What `manifest.json` says that the daemon needs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    id: String,
    name: String,
    version: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    publisher: String,
    /// The name and what it is in others than English, by the language's tag.
    #[serde(default)]
    languages: BTreeMap<String, Named>,
    #[serde(default)]
    icon: String,
    /// v0.5's have none.
    program: Option<String>,
    #[serde(default)]
    min_paperboard: String,
    /// Whether it has blocks.
    #[serde(default)]
    blocks: bool,
    #[serde(default)]
    endpoints: BTreeMap<String, Service>,
}

#[derive(Deserialize)]
struct Named {
    name: Option<String>,
    description: Option<String>,
}

#[derive(Deserialize)]
struct Service {
    name: String,
    url: String,
}

pub fn own() -> impl Iterator<Item = Panel> {
    OWN.iter().map(|own| Panel {
        info: PanelInfo {
            id: own.id.into(),
            name: as_is(own.name),
            description: (own.description)(),
            version: env!("CARGO_PKG_VERSION").into(),
            icon: name_of(own.icon),
            // The rest have none that anything could use
            blocks: !is_own(own.id),
            built_in: true,
            ..Default::default()
        },
        needs: None,
        icon: own.icon.into(),
        endpoints: Vec::new(),
        folder: PathBuf::new(),
        program: None,
    })
}

/// What a picture is called, by what's in it.
fn name_of(icon: &[u8]) -> String {
    if icon.is_empty() {
        return String::new();
    }
    let mut name = DefaultHasher::new();
    icon.hash(&mut name);
    format!("{:016x}", name.finish())
}

/// Reads the panels in `folder`. One that can't be read is said aloud and left out.
pub fn find(folder: &Path) -> Result<Vec<Found>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(folder).with_context(|| format!("can't read the panels in {}", folder.display()))? {
        let folder = entry?.path();
        match read(&folder, None) {
            Ok(panel) => found.push(panel),
            Err(error) => eprintln!("papercrane: {} isn't a panel: {error:#}", folder.display()),
        }
    }
    Ok(found)
}

/// Its folder is named by its ID, unless that's given.
pub fn read(folder: &Path, id: Option<&str>) -> Result<Found> {
    let manifest: Manifest = serde_json::from_slice(&fs::read(folder.join("manifest.json")).context("no manifest.json")?)?;
    let named = id.or_else(|| folder.file_name()?.to_str());
    ensure!(named == Some(&manifest.id) && is_panel_id(&manifest.id), "it's {} in a folder for another", manifest.id);
    let Some(program) = manifest.program else { return Ok(Found::Older { id: manifest.id, name: manifest.name }) };
    ensure!(Path::new(&program).components().all(|part| matches!(part, Component::Normal(_))), "its program isn't in it");
    let icon = if manifest.icon.is_empty() { Vec::new() } else { fs::read(folder.join(&manifest.icon)).with_context(|| format!("no {}", manifest.icon))? };
    let words = |english: String, of: fn(&Named) -> &Option<String>| -> Words {
        let others = manifest.languages.iter().filter_map(|(lang, own)| Some((lang.clone(), of(own).clone()?)));
        others.chain([("en".into(), english)]).collect()
    };
    Ok(Found::Panel(Box::new(Panel {
        info: PanelInfo {
            id: manifest.id,
            name: words(manifest.name, |own| &own.name),
            description: words(manifest.description, |own| &own.description),
            publisher: manifest.publisher,
            version: manifest.version,
            icon: name_of(&icon),
            blocks: manifest.blocks,
            disabled: false,
            uploaded: false,
            built_in: false,
        },
        needs: Version::read(&manifest.min_paperboard),
        icon,
        endpoints: manifest.endpoints.into_iter().map(|(id, Service { name, url })| Endpoint { id, name, url: url.clone(), default: url }).collect(),
        program: Some(folder.join(program)),
        folder: folder.into(),
    })))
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
    let program = panel.program.as_deref().unwrap_or(keeper);
    let mut command = Command::new(program);
    if panel.program.is_none() {
        command.args([RUN, &panel.info.id]);
    }
    if with_app {
        command.env(place::WITH_APP_VAR, "1");
    }
    let mut child = command
        .current_dir(if panel.program.is_some() { &panel.folder } else { home })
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
        .with_context(|| format!("can't run {}", program.display()))?;
    let (stop, stopped) = oneshot::channel::<()>();
    let name = panel.info.id.clone();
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
