//! Servers that v0.5 left running, which go on here, and how their last run went.
//! TODO(remove after v0.7)
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use paper::keep::{Found, Kept};
use serde::Deserialize;

use crate::{list::Saved, words::Moved};

/// What v0.5's program of a server is called. The one server from when there was only one has the short name.
fn names(saved: &Saved) -> [String; 2] {
    let short = if saved.game == "minecraft" { "mc-server".into() } else { format!("{}-server", saved.game) };
    [format!("{}-{short}", saved.id), short]
}

/// One of its names, but for a short one that another server has.
pub fn is_named(saved: &Saved, name: &str) -> bool {
    let [own, short] = names(saved);
    name == own || name == short && saved.directory.is_empty()
}

/// The program that v0.5 started for a server.
pub async fn find(saved: &Saved) -> io::Result<Found> {
    for name in names(saved).iter().filter(|name| is_named(saved, name)) {
        match Kept::find(name).await? {
            Found::Nothing => {}
            found => return Ok(found),
        }
    }
    Ok(Found::Nothing)
}

/// How a server's last run was when v0.5 ended. In `<servers>/history/<id>.json`, beside its console and chat.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Last {
    pub running: bool,
    pub online_since: Option<u64>,
    port_moves: Vec<Move>,
}

#[derive(Deserialize)]
struct Move {
    from: u16,
    to: u16,
    primary: bool,
}

impl Last {
    fn file(servers: &Path, id: &str) -> PathBuf {
        servers.join("history").join(format!("{id}.json"))
    }

    pub fn read(servers: &Path, id: &str) -> io::Result<Self> {
        let file = Self::file(servers, id);
        match fs::read(&file) {
            Ok(own) => Ok(serde_json::from_slice(&own).unwrap_or_else(|error| {
                eprintln!("{} doesn't say how the server's last run was: {error}", file.display());
                Self::default()
            })),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    /// Once the server goes on from it.
    pub fn forget(servers: &Path, id: &str) -> io::Result<()> {
        fs::remove_file(Self::file(servers, id)).or_else(|error| if error.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(error) })
    }

    pub fn moved(&self) -> Option<Moved> {
        self.port_moves.iter().find(|own| own.primary).map(|own| Moved { from: own.from, to: own.to })
    }

    /// Where something beside the game listened that has this port in the settings.
    pub fn port_of(&self, port: u16) -> u16 {
        self.port_moves.iter().find(|own| !own.primary && own.from == port).map_or(port, |own| own.to)
    }
}
