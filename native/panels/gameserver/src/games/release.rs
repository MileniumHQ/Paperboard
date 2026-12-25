//! Software that's one download, whose hash is known beforehand. All of it goes into the server's folder `install`,
//! with a file beside it that says what it is, as v0.5 has it.
use std::{
    fs::File,
    io::BufReader,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, anyhow, ensure};
use fetch::Check;
use lzma_rust2::XzReader;
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tar::Archive;
use tokio::task::spawn_blocking;

use super::{
    Job, Version, share,
    swap::{Making, Olds},
};
use crate::{
    WORDS,
    words::{Setup, Step},
};

pub const FOLDER: &str = "install";
const RECORD: &str = "release.json";

/// One that was tried, and is known to be what its maker made.
pub struct Release {
    pub version: &'static str,
    /// Of the service it's from.
    pub path: &'static str,
    pub sha256: &'static str,
}

#[derive(Serialize, Deserialize)]
struct Record {
    version: String,
    sha256: String,
    source: String,
}

/// What a game's one software is, the newest of its releases first.
pub struct Releases {
    pub software: &'static str,
    pub name: &'static str,
    /// The service it's from.
    pub service: &'static str,
    pub all: &'static [Release],
    /// The one folder that's in it, and the program in that.
    pub root: &'static str,
    pub program: &'static str,
}

/// The version that's here.
pub fn installed(folder: &Path) -> Result<Option<String>> {
    Ok(store::load::<Record>(&folder.join(FOLDER).join(RECORD))?.map(|own| own.version))
}

impl Releases {
    pub fn versions(&self) -> Vec<Version> {
        self.all.iter().map(|own| Version { id: own.version.into(), early: false }).collect()
    }

    /// What's in it, in a server's folder.
    pub fn at(&self, folder: &Path) -> PathBuf {
        folder.join(FOLDER).join(self.root)
    }

    pub fn program(&self, folder: &Path) -> PathBuf {
        self.at(folder).join(self.program)
    }

    pub async fn install(&'static self, job: Job) -> Result<Map<String, Value>> {
        let going = |step, share, of| (job.news)(Setup::Going { step, share, of });
        let version = &job.choice.version;
        let own = self.all.iter().find(|own| own.version == version);
        let own = own.with_context(|| WORDS.get(&job.lang, "release.notVerified", &[("name", &self.name), ("version", version)]))?;
        let source = format!("{}{}", job.endpoints.get(self.service).with_context(|| format!("no address for {}", self.service))?, own.path);
        let making = Making::begin(&job.folder)?;
        let (archive, into) = (making.beside().join("download"), making.files().join(FOLDER));
        fetch::file(&source, &archive, &Check::Sha256(own.sha256.into()), |now| going(Step::Software, share(now.bytes, now.of), now.of)).await?;

        going(Step::Installing, None, None);
        let record = Record { version: own.version.into(), sha256: own.sha256.into(), source };
        let damaged = WORDS.get(&job.lang, "release.damaged", &[("name", &self.name)]);
        let staging = spawn_blocking(move || {
            unpack(&archive, &into, self.root).map_err(|error| anyhow!("{damaged}: {error:#}"))?;
            ensure!(into.join(self.root).join(self.program).is_file(), "{damaged}");
            store::save(&into.join(RECORD), &record)?;
            making.keep(&[FOLDER.into()], Olds { replaced: vec![FOLDER.into()], gone: Vec::new() })
        })
        .await??;
        let settings = json!({"software": self.software, "version": own.version, "configured": true, "install": {"staging": staging}});
        Ok(settings.as_object().cloned().unwrap_or_default())
    }
}

/// Only plain files and folders, all in the one that's called `root`.
fn unpack(archive: &Path, into: &Path, root: &str) -> Result<()> {
    let own = XzReader::new(BufReader::new(File::open(archive)?), true);
    std::fs::create_dir_all(into)?;
    for entry in Archive::new(own).entries()? {
        let mut entry = entry?;
        let (kind, path) = (entry.header().entry_type(), entry.path()?.into_owned());
        ensure!((kind.is_file() || kind.is_dir()) && path.starts_with(root), "{} doesn't belong there", path.display());
        ensure!(entry.unpack_in(into)?, "{} leads elsewhere", path.display());
    }
    Ok(())
}
