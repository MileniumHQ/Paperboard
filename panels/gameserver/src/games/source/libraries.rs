//! The libraries that a server needs of its computer. Not every Linux has all of them.
use std::{
    collections::BTreeSet,
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context, Result, bail};
use paper::panel::Panel;

use super::Source;
use crate::{WORDS, games::Lacks};

/// Where a server looks for its libraries. Fails with those that aren't anywhere.
pub fn folders(source: &Source, install: &Path, lang: &str) -> Result<Vec<PathBuf>> {
    let mut all: Vec<PathBuf> = source.libraries.iter().map(|own| install.join(own)).collect();
    // A Mac's small Linux has them
    if source.lends.is_empty() || !cfg!(target_os = "linux") {
        return Ok(all);
    }
    let mut missing = missing(source, install, &all, lang)?;
    let lent: Vec<_> = source.lends.iter().filter(|(name, _)| missing.contains(*name)).collect();
    for (_, own) in &lent {
        all.push(Panel::package(&own.package()).ok_or(Lacks::Runtime(*own))?.join("bin"));
    }
    if !lent.is_empty() {
        missing = self::missing(source, install, &all, lang)?;
    }
    if !missing.is_empty() {
        let names = missing.iter().cloned().collect::<Vec<_>>().join(", ");
        bail!(WORDS.get(lang, "source.libraries.missing", &[("count", &missing.len()), ("game", &source.app.name), ("libraries", &names)]));
    }
    Ok(all)
}

/// Those that aren't in these folders, and that the computer doesn't have.
fn missing(source: &Source, install: &Path, folders: &[PathBuf], lang: &str) -> Result<BTreeSet<String>> {
    let mut files = vec![install.join(source.app.program)];
    for own in fs::read_dir(&folders[0]).with_context(|| folders[0].display().to_string())? {
        files.extend(Some(own?.path()).filter(|own| own.extension().is_some_and(|own| own == "so")));
    }
    let said = Command::new("ldd").args(files).env("LD_LIBRARY_PATH", env::join_paths(folders)?).output().context("ldd")?;
    if !said.status.success() && said.stdout.is_empty() {
        bail!(WORDS.get(lang, "source.libraries.unknown", &[("game", &source.app.name), ("code", &said.status.code().unwrap_or(-1))]));
    }
    let name = |line: &str| line.trim().strip_suffix(" => not found").map(String::from);
    // Its own are of no use to those that ask for them, and it does without
    Ok(String::from_utf8_lossy(&said.stdout).lines().filter_map(name).filter(|own| !own.ends_with("_srv.so")).collect())
}
