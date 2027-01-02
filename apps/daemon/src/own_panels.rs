//! Panels that people make themselves, or get from someone else than Paperboard: read from a folder or an archive on
//! this computer. They're kept apart from the registry's, and nothing but the next upload changes one. The other
//! computers get it from this one (`library`).
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::{PanelInfo, problem::Problem};
use serde_json::{Value, json};
use tokio::task::spawn_blocking;

use crate::{
    group::{Version, is_panel_id},
    library::problem,
    packages,
    panels::{self, Found, Panel},
};

/// Where they are, in Paperboard's folder.
pub const FOLDER: &str = "own-panels";
/// What only the IDs of Paperboard's own panels begin with, so that no other passes for one or gets at what it keeps.
const OURS: &str = "dev.paperboard.";
/// What macOS puts beside what it packs.
const LITTER: &str = "__MACOSX";
/// The most of what a program printed that's told of it.
const SAID: usize = 2000;

/// Copies the panel at `from` to `to`, which mustn't be there. Returns the folder in it that's the panel. A mistake of
/// whoever made it is a `Problem`.
pub async fn bring(from: PathBuf, to: PathBuf) -> Result<(PathBuf, Panel)> {
    spawn_blocking(move || {
        let folder = copy(&from, &to)?;
        let panel = check(&folder)?;
        Ok((folder, panel))
    })
    .await?
}

fn copy(from: &Path, to: &Path) -> Result<PathBuf> {
    let there = fs::metadata(from).ok().filter(|_| from.is_absolute());
    let Some(there) = there else { return Err(problem("own.notThere").with("path", from.display()).into()) };
    if there.is_dir() {
        // Looked for first, so that a folder that was named by mistake isn't copied
        ensure!(from.join("manifest.json").is_file(), problem("own.noManifest"));
        copy_folder(from, to)?;
        return Ok(to.into());
    }
    packages::open(from, to).map_err(|error| problem("own.noArchive").with("error", format!("{error:#}")))?;
    let root = to.canonicalize()?;
    packages::check_links(&root, &root)?;
    if to.join("manifest.json").is_file() {
        return Ok(to.into());
    }
    // Packing a folder often puts all of it in one
    let inside: Vec<_> = fs::read_dir(to)?.collect::<Result<_, _>>()?;
    let mut inside = inside.into_iter().filter(|own| own.file_name() != LITTER);
    match (inside.next(), inside.next()) {
        (Some(only), None) if only.path().join("manifest.json").is_file() => Ok(only.path()),
        _ => Err(problem("own.noManifest").into()),
    }
}

fn copy_folder(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (kind, path) = (entry.file_type()?, entry.path());
        if kind.is_dir() {
            copy_folder(&path, &to.join(entry.file_name()))?;
        } else {
            // One leads somewhere that's another place, or nowhere, once it's copied
            ensure!(kind.is_file(), problem("own.notAFile").with("path", path.display()));
            fs::copy(&path, to.join(entry.file_name())).with_context(|| format!("can't copy {}", path.display()))?;
        }
    }
    Ok(())
}

/// Whether Paperboard can run what's in this folder, as far as can be said without doing so.
pub fn check(folder: &Path) -> Result<Panel> {
    let wrong = |error: String| problem("own.badManifest").with("error", error);
    let said: Value = serde_json::from_slice(&fs::read(folder.join("manifest.json"))?).map_err(|error| wrong(error.to_string()))?;
    let id = said["id"].as_str().ok_or_else(|| wrong("it has no id".into()))?;
    ensure!(is_panel_id(id) && id.contains('.'), problem("own.badId").with("id", id));
    ensure!(!id.starts_with(OURS), problem("own.reserved").with("prefix", OURS));
    let mut panel = match panels::read(folder, Some(id)).map_err(|error| wrong(format!("{error:#}")))? {
        Found::Panel(panel) => *panel,
        Found::Older { .. } => return Err(problem("own.older").into()),
    };
    ensure!(Version::read(&panel.info.version).is_some(), wrong(format!("{} isn't a version like 1.0.0", panel.info.version)));
    if let Some(needs) = panel.needs.filter(|needs| *needs > Version::own()) {
        return Err(problem("own.needsNewer").with("needed", needs).with("running", Version::own()).into());
    }
    let program = panel.program.as_deref().filter(|program| program.is_file());
    let Some(program) = program else { return Err(problem("own.noProgram").with("program", &said["program"]).into()) };
    // Not every archive says that it can be run
    #[cfg(unix)]
    fs::set_permissions(program, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
    #[cfg(windows)]
    let _ = program;
    panel.info.uploaded = true;
    Ok(panel)
}

/// Why this can't be added beside the panels that are here.
pub fn clashes<'a>(info: &PanelInfo, mut here: impl Iterator<Item = &'a PanelInfo>) -> Option<Problem> {
    here.find(|own| own.id == info.id && !own.uploaded).map(|own| problem("own.taken").with("name", own.name_in("en")).with("id", &info.id))
}

/// What's there, for whoever is asked whether to add it. `folder` is where panels like it are.
pub async fn look(from: PathBuf, folder: PathBuf, here: BTreeMap<String, PanelInfo>, lang: String) -> Result<Value> {
    fs::create_dir_all(&folder)?;
    let looks = tempfile::Builder::new().prefix(crate::library::GETTING).tempdir_in(folder)?;
    let (_, panel) = bring(from, looks.path().join("panel")).await?;
    let info = &panel.info;
    if let Some(why) = clashes(info, here.values()) {
        return Err(why.into());
    }
    Ok(json!({
        "id": info.id,
        "name": info.name_in(&lang),
        "description": info.description_in(&lang),
        "publisher": info.publisher,
        "version": info.version,
        "replaces": here.get(&info.id).map(|own| &own.version),
        "icon": if panel.icon.is_empty() { Value::Null } else { BASE64.encode(&panel.icon).into() },
    }))
}

/// The end of what a panel's program printed after `from`, the length that its log had.
pub fn said_since(log: &Path, from: u64) -> String {
    let Ok(all) = fs::read(log) else { return String::new() };
    let new = String::from_utf8_lossy(all.get(from as usize..).unwrap_or_default()).trim().to_string();
    let skip = new.chars().count().saturating_sub(SAID);
    new.chars().skip(skip).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn made(manifest: &Value) -> tempfile::TempDir {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("manifest.json"), manifest.to_string()).unwrap();
        fs::write(folder.path().join("run"), "").unwrap();
        folder
    }

    async fn why(from: &Path) -> String {
        let to = tempfile::tempdir().unwrap();
        let went = bring(from.into(), to.path().join("panel")).await;
        went.err().map_or_else(|| "nothing".into(), |error| format!("{error:#}"))
    }

    #[tokio::test]
    async fn what_is_not_a_panel_is_refused_with_the_reason() {
        let good = json!({ "id": "com.example.notes", "name": "Notes", "version": "1.0.0", "program": "run" });
        let with = |key: &str, value: Value| {
            let mut manifest = good.clone();
            manifest[key] = value;
            made(&manifest)
        };
        assert_eq!(why(made(&good).path()).await, "nothing");
        assert!(why(with("id", json!("dev.paperboard.terminal")).path()).await.contains("dev.paperboard."));
        assert!(why(with("id", json!("settings")).path()).await.contains("settings"));
        assert!(why(with("program", json!("gone")).path()).await.contains("gone"));
        assert!(why(with("program", json!("../run")).path()).await.contains("manifest.json"));
        assert!(why(with("program", Value::Null).path()).await.contains("older version"));
        assert!(why(with("version", json!("new")).path()).await.contains("new"));
        assert!(why(with("minPaperboard", json!("99.0.0")).path()).await.contains("99.0.0"));
        assert!(why(tempfile::tempdir().unwrap().path()).await.contains("no manifest.json"));
        assert!(why(Path::new("run")).await.contains("nothing at run"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_is_not_followed() {
        let folder = made(&json!({ "id": "com.example.notes", "name": "Notes", "version": "1.0.0", "program": "run" }));
        std::os::unix::fs::symlink("/etc", folder.path().join("etc")).unwrap();
        assert!(why(folder.path()).await.contains("etc"));
    }
}
