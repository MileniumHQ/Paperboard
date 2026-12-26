//! Software that's one download from its maker, who says which is the newest. All of it goes into the server's folder
//! `install`, with a file in there that says what it is, as v0.5 has it.
use std::{
    fs::{self, File},
    io::{self, BufReader, Read},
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
use zip::ZipArchive;

use super::{
    Endpoints, Job, Pending, Runtime, Version, get_runtime, share,
    swap::{Making, Olds},
};
use crate::{
    WORDS,
    words::{Setup, Step},
};

pub const FOLDER: &str = "install";

/// Where one is, and what it has to be.
pub struct Source {
    pub address: String,
    pub check: Check,
}

/// The releases of one software, each of which is an archive. Paths are in the folder `install`.
pub trait Releases: Sync {
    /// Its ID.
    fn software(&self) -> &'static str;
    /// What its maker calls it.
    fn name(&self) -> &'static str;
    /// The newest one that's ready.
    fn newest(&self, endpoints: &Endpoints) -> Pending<String>;
    fn source(&self, version: &str, endpoints: &Endpoints) -> Pending<Source>;
    /// What it runs on, when that's not in it.
    fn runs_on(&self) -> Option<Runtime> {
        None
    }
    /// Where a file or folder of the archive goes, or `None` for what isn't needed.
    fn place(&self, version: &str, name: &str) -> Option<String>;
    /// The file that says which one it is.
    fn record(&self, version: &str) -> String;
    fn program(&self, version: &str) -> String;
}

/// The address of one of the services in the manifest.
pub fn service<'a>(endpoints: &'a Endpoints, name: &str) -> Result<&'a str> {
    endpoints.get(name).map(String::as_str).with_context(|| format!("no address for {name}"))
}

/// Which version this is. The rest that's in there is for people.
#[derive(Serialize, Deserialize)]
struct Record {
    version: String,
    source: String,
}

/// The program of this version, when it's here.
pub fn program(own: &dyn Releases, folder: &Path, version: &str) -> Result<Option<PathBuf>> {
    let install = folder.join(FOLDER);
    let is = store::load::<Record>(&install.join(own.record(version)))?.is_some_and(|own| own.version == version);
    let program = install.join(own.program(version));
    Ok((is && program.is_file()).then_some(program))
}

pub fn versions(own: &'static dyn Releases, endpoints: &Endpoints) -> Pending<Vec<Version>> {
    let newest = own.newest(endpoints);
    Box::pin(async move { Ok(vec![Version { id: newest.await?, early: false }]) })
}

pub fn install(own: &'static dyn Releases, job: Job) -> Pending<Map<String, Value>> {
    Box::pin(async move {
        let going = |step, share, of| (job.news)(Setup::Going { step, share, of });
        let version = job.choice.version;
        // It's part of an address and of paths
        ensure!(is_version(&version), "{version:?} is no version");
        if let Some(runtime) = own.runs_on() {
            get_runtime(&job.packages, runtime, &job.lang, &*job.news).await?;
        }
        going(Step::Software, None, None);
        let source = own.source(&version, &job.endpoints).await?;
        let making = Making::begin(&job.folder)?;
        let (archive, into) = (making.beside().join("download"), making.files().join(FOLDER));
        fetch::file(&source.address, &archive, &source.check, |now| going(Step::Software, share(now.bytes, now.of), now.of)).await?;

        going(Step::Installing, None, None);
        let damaged = WORDS.get(&job.lang, "release.damaged", &[("name", &own.name())]);
        let record = Record { version: version.clone(), source: source.address };
        let staging = spawn_blocking(move || {
            let place = |name: &str| own.place(&record.version, name);
            unpack(&archive, &into, &place).map_err(|error| anyhow!("{damaged}: {error:#}"))?;
            let program = into.join(own.program(&record.version));
            ensure!(program.is_file(), "{damaged}");
            #[cfg(unix)]
            fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
            store::save(&into.join(own.record(&record.version)), &record)?;
            making.keep(&[FOLDER.into()], Olds { replaced: vec![FOLDER.into()], gone: Vec::new() })
        })
        .await??;
        let settings = json!({"software": own.software(), "version": version, "configured": true, "install": {"staging": staging}});
        Ok(settings.as_object().cloned().unwrap_or_default())
    })
}

pub fn is_version(version: &str) -> bool {
    version.starts_with(|own: char| own.is_ascii_alphanumeric())
        && version.len() <= 64
        && version.chars().all(|own| own.is_ascii_alphanumeric() || ".-_".contains(own))
}

/// Only plain files and folders, where `place` says.
fn unpack(archive: &Path, into: &Path, place: &dyn Fn(&str) -> Option<String>) -> Result<()> {
    let to = |name: &str| -> Result<Option<PathBuf>> {
        let Some(own) = place(name) else { return Ok(None) };
        let own = own.trim_end_matches('/');
        ensure!(own.is_empty() || super::swap::is_plain(own), "{name} leads elsewhere");
        Ok(Some(into.join(own)))
    };
    let put = |path: &Path, from: &mut dyn Read| -> io::Result<()> {
        fs::create_dir_all(path.parent().unwrap_or(into))?;
        io::copy(from, &mut File::create(path)?)?;
        Ok(())
    };
    fs::create_dir_all(into)?;
    let mut start = [0; 2];
    File::open(archive)?.read_exact(&mut start)?;
    let file = BufReader::new(File::open(archive)?);
    if start == *b"PK" {
        let mut zip = ZipArchive::new(file)?;
        for place in 0..zip.len() {
            let mut entry = zip.by_index(place)?;
            ensure!(!entry.is_symlink(), "{} is a link", String::from_utf8_lossy(entry.name_raw()));
            let name = entry.name()?.into_owned();
            match to(&name)? {
                Some(path) if entry.is_dir() => fs::create_dir_all(path)?,
                Some(path) => put(&path, &mut entry)?,
                None => {}
            }
        }
        return Ok(());
    }
    for entry in Archive::new(XzReader::new(file, true)).entries()? {
        let mut entry = entry?;
        let (kind, path) = (entry.header().entry_type(), entry.path()?.into_owned());
        ensure!(kind.is_file() || kind.is_dir(), "{} is neither a file nor a folder", path.display());
        match to(path.to_str().context("a name can't be read")?)? {
            Some(path) if kind.is_dir() => fs::create_dir_all(path)?,
            Some(path) => {
                fs::create_dir_all(path.parent().unwrap_or(into))?;
                entry.unpack(path)?;
            }
            None => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    #[test]
    fn nothing_in_a_download_gets_out_of_its_folder() {
        let folder = tempfile::tempdir().unwrap();
        let unpacked = |name: &str| {
            let archive = folder.path().join("download");
            let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"text").unwrap();
            zip.finish().unwrap();
            unpack(&archive, &folder.path().join("install"), &|own| own.strip_prefix("a/").map(String::from))
        };
        unpacked("a/b/c.txt").unwrap();
        assert_eq!(fs::read(folder.path().join("install/b/c.txt")).unwrap(), b"text");
        for bad in ["a/../../c.txt", "a//c.txt", "a/b\\..\\c.txt", "a/C:/c.txt"] {
            assert!(unpacked(bad).is_err(), "{bad}");
        }
        assert!(["2.1.28", "2026.08.3.0"].iter().all(|own| is_version(own)));
        assert!(!["", "../2", "2/3", ".."].iter().any(|own| is_version(own)));
    }
}
