//! What's installed on another computer, and how, by its system.
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use fetch::Check;
use paper::problem::{Problem, Result};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::task::spawn_blocking;

use super::{
    door::hex,
    remote::{System, quoted},
    ssh::problem,
};
use crate::packages::{is_signed, open};

/// Where the program goes: v0.5 has it there too, and what it installed is replaced.
pub const UNIX: &str = "$HOME/.local/bin/papercrane";
pub const WINDOWS: &str = "$env:LOCALAPPDATA\\Paperboard\\bin\\papercrane.exe";

/// What to run there, once the program is in place, for a service that starts with the computer.
/// `is_root` is an administrator on Windows, and `has_password` says that `sudo` can read one.
pub fn service(system: System, program: &str, is_root: bool, has_password: bool) -> String {
    let program = quoted(system, program);
    match system {
        // The one of an account runs only while that's signed in at the screen
        System::Windows => format!("$ErrorActionPreference = 'Continue'; & {program} install-service --system"),
        System::Mac if !is_root && has_password => format!("sudo -S -p '' {program} install-service --system"),
        // There's no other account to run it as
        _ if is_root => format!("{program} install-service --system --run-as root"),
        _ => format!("{program} install-service"),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Published {
    version: String,
    sha256: String,
    signature: String,
    download_url: Option<String>,
}

/// The program for one kind of computer, signed by Paperboard.
pub struct Release {
    pub version: String,
    sha256: String,
    url: String,
    program: String,
}

impl Release {
    /// None when there's none for that kind of computer.
    pub async fn find(registry: &str, key: &str, target: &str) -> Result<Option<Self>> {
        let at = format!("{registry}/paperdl/crane");
        let mut all: BTreeMap<String, Published> = match fetch::json(&format!("{at}/index.json")).await {
            Err(fetch::Trouble::Refused { status: 404, .. }) => return Ok(None),
            all => all.map_err(|error| Problem::from(&error))?,
        };
        let Some(own) = all.remove(target) else { return Ok(None) };
        let sha256 = own.sha256.to_lowercase();
        if !is_signed(&["paperboard-release-v1", "crane", &own.version, &sha256], &own.signature, key) {
            return Err(problem("setup.unsigned").with("version", own.version).with("target", target));
        }
        let program = format!("papercrane-{target}{}", if target.starts_with("windows") { ".exe" } else { "" });
        Ok(Some(Self { version: own.version, sha256, url: own.download_url.unwrap_or_else(|| format!("{at}/{target}/download")), program }))
    }

    /// Where the program is, once it's in this folder.
    pub fn program_in(&self, folder: &Path) -> PathBuf {
        folder.join("files").join(&self.program)
    }

    /// Gets it into this folder. Returns the program and its checksum.
    pub async fn get(&self, folder: &Path, mut percent: impl FnMut(u8)) -> Result<(Vec<u8>, String)> {
        let (archive, to) = (folder.join("archive"), folder.join("files"));
        let check = Check::Sha256(self.sha256.clone());
        let went = fetch::file(&self.url, &archive, &check, |now| {
            if let Some(of) = now.of.filter(|of| *of > 0) {
                percent((now.bytes.min(of) * 100 / of) as u8);
            }
        });
        went.await.map_err(|error| Problem::from(&error))?;
        let opened = spawn_blocking(move || open(&archive, &to));
        opened.await.map_err(Problem::system)?.map_err(|error| Problem::system(format!("{error:#}")))?;
        read(self.program_in(folder)).await
    }
}

/// A program and its checksum.
pub async fn read(program: PathBuf) -> Result<(Vec<u8>, String)> {
    let went = spawn_blocking(move || {
        let bytes = fs::read(program)?;
        let sum = hex(&Sha256::digest(&bytes));
        Ok::<_, std::io::Error>((bytes, sum))
    });
    Ok(went.await.map_err(Problem::system)??)
}
