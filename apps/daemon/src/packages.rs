//! What several panels run, such as Java: got from Paperboard's registry, and kept in a folder each.
use std::{
    collections::BTreeMap,
    env,
    fs::{self, File},
    io,
    path::{Component, Path, PathBuf},
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail, ensure};
use aws_lc_rs::{
    digest::{SHA256, digest},
    signature::{ED25519, UnparsedPublicKey},
};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use fetch::Check;
use flate2::read::GzDecoder;
use paper::{PackageState, lang::Strings, place, problem::Problem, store, strings};
use ruzstd::decoding::StreamingDecoder;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::task::spawn_blocking;

use crate::{glibc, keep};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// What Paperboard's releases are signed with.
const KEY: &str = "nPZxRUXmI+YzHGY7gJrpx4R+6+Q0nWQxQ9crtJjdxF8=";
/// v0.5 takes another from there too, for tests.
pub fn key() -> String {
    env::var("PAPERBOARD_RELEASE_PUBLIC_KEY").unwrap_or_else(|_| KEY.into())
}

/// More than this isn't a package.
const ENTRIES: usize = 100_000;
const BYTES: u64 = 4 << 30;

#[derive(Deserialize)]
struct Release {
    name: String,
    version: String,
    platforms: BTreeMap<String, Build>,
}

/// What the registry has under a name for this computer's system, signed by Paperboard.
pub struct Offer {
    name: String,
    pub version: String,
    build: Build,
}

#[derive(Deserialize)]
struct Build {
    url: String,
    sha256: String,
    signature: String,
    #[serde(default)]
    layout: Layout,
    /// How to put together one from what its maker has, instead of a layout.
    recipe: Option<Recipe>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Recipe {
    /// What kind of archive it is.
    unpack: String,
    /// Where each path in the package is in the archive.
    take: BTreeMap<String, String>,
}

/// Whether a path leads down from where it is, and has no letters that could mean anything else.
fn is_plain(path: &str) -> bool {
    let letters = |own: &str| own.bytes().all(|byte| byte.is_ascii_alphanumeric() || b" _+.,@()-".contains(&byte));
    path.len() <= 200 && path.split('/').all(|own| !["", ".", ".."].contains(&own) && letters(own))
}

/// What kinds are known here. The registry has more.
const UNPACKS: [&str; 4] = [ALONE, "msi", "tar", "zip"];
/// It isn't an archive: the recipe has it by this name.
const ALONE: &str = "file";
const TAKES: usize = 16;

impl Recipe {
    /// Fails for one that can't be followed exactly.
    fn check(&self) -> Result<()> {
        let ends: Vec<&String> = self.take.keys().collect();
        let one_in_another = ends.iter().any(|own| ends.iter().any(|other| other.starts_with(&format!("{own}/"))));
        let plain = self.take.iter().all(|(to, from)| is_plain(to) && is_plain(from));
        ensure!(plain && !one_in_another && (1..=TAKES).contains(&ends.len()), "a damaged recipe");
        Ok(())
    }

    /// What its signature has for it.
    fn sum(&self) -> Result<String> {
        let all = serde_json::to_vec(&(&self.unpack, self.take.iter().collect::<Vec<_>>()))?;
        Ok(digest(&SHA256, &all).as_ref().iter().map(|byte| format!("{byte:02x}")).collect())
    }

    /// Takes what it says out of an unpacked archive.
    fn follow(&self, from: &Path, to: &Path) -> Result<()> {
        let root = from.canonicalize()?;
        for (end, start) in &self.take {
            let start = from.join(start);
            let real = start.canonicalize().with_context(|| format!("it has no {}", start.display()))?;
            ensure!(real.starts_with(&root), "{} leads outside", start.display());
            let end = to.join(end);
            fs::create_dir_all(end.parent().context("no folder")?)?;
            fs::rename(start, end)?;
        }
        let root = to.canonicalize()?;
        check_links(&root, &root)
    }
}

/// Where its `bin` is in the archive.
#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Layout {
    /// In a folder around everything, or not.
    #[default]
    Wrapped,
    Root,
    /// The archive is what belongs in it.
    Bin,
}

fn is_name(name: &str) -> bool {
    let plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"-._".contains(&byte);
    (1..=64).contains(&name.len()) && !name.starts_with('.') && name.bytes().all(plain)
}

/// Notes that this panel uses it, so that it stays while the panel does. v0.5 reads this too.
pub fn note_user(packages: &Path, name: &str, panel: &str) -> Result<()> {
    ensure!(is_name(name), "{name:?} isn't a package's name");
    let path = packages.join("users.json");
    let mut users: BTreeMap<String, Vec<String>> = store::load(&path).context("users.json is damaged")?.unwrap_or_default();
    let own = users.entry(name.into()).or_default();
    if !own.iter().any(|own| own == panel) {
        own.push(panel.into());
        store::save(&path, &users)?;
    }
    Ok(())
}

/// This panel doesn't use this one anymore, or any, and what only it used goes with it.
pub fn let_go(packages: &Path, panel: &str, only: Option<&str>) -> Result<()> {
    let path = packages.join("users.json");
    let mut users: BTreeMap<String, Vec<String>> = store::load(&path).context("users.json is damaged")?.unwrap_or_default();
    let mut unused = Vec::new();
    for (name, own) in users.iter_mut().filter(|own| only.is_none_or(|only| own.0 == only)) {
        let had = own.len();
        own.retain(|own| own != panel);
        if own.is_empty() && had > 0 && is_name(name) {
            unused.push(name.clone());
        }
    }
    for name in unused {
        remove(packages, &name)?;
        users.remove(&name);
    }
    if path.exists() {
        store::save(&path, &users)?;
    }
    Ok(())
}

/// Nobody uses this one.
pub fn remove(packages: &Path, name: &str) -> Result<()> {
    ensure!(is_name(name), "{name:?} isn't a package's name");
    for folder in [name.to_string(), format!("{READY}{name}")] {
        match fs::remove_dir_all(packages.join(folder)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error).with_context(|| format!("can't remove {name}")),
            _ => {}
        }
    }
    let mut index = index(packages)?;
    if index.remove(name).is_some() {
        store::save(&packages.join("index.json"), &index)?;
    }
    Ok(())
}

/// What went wrong with getting one, for people.
pub fn problem(error: &anyhow::Error) -> Problem {
    if let Some(trouble) = error.downcast_ref::<fetch::Trouble>() {
        return trouble.into();
    }
    if let Some(own) = error.downcast_ref::<Problem>() {
        return own.clone();
    }
    match error.downcast_ref::<io::Error>().and_then(io::Error::raw_os_error) {
        Some(code) => io::Error::from_raw_os_error(code).into(),
        None => Problem::system(format!("{error:#}")),
    }
}

/// Clears away what a daemon that ended was still getting.
pub fn clear(packages: &Path) -> io::Result<()> {
    let found = match fs::read_dir(packages) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        found => found?,
    };
    for entry in found {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with(GETTING) {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

const GETTING: &str = ".getting-";
/// Newer versions, each with what `index.json` is to say of it.
const READY: &str = ".ready-";
const NOTE: &str = "note.json";

/// Gets a package that isn't here, and returns the folder that its `bin` is in. `registry` says
/// where to get it, and `key` what it has to be signed with.
pub async fn get(packages: &Path, registry: &str, key: &str, name: &str, mut news: impl FnMut(PackageState)) -> Result<PathBuf> {
    ensure!(is_name(name), "{name:?} isn't a package's name");
    if let Some(folder) = place::package(packages, name) {
        return Ok(folder);
    }
    news(PackageState::Getting { bytes: 0, of: None });
    let offer = Offer::find(registry, key, name).await?;
    let own = packages.join(format!("{GETTING}{name}"));
    let went = async {
        let ready = offer.bring(&own, news).await?;
        put(packages, &ready, &offer)?;
        place::package(packages, name).context("it has no programs")
    }
    .await;
    if own.exists() {
        fs::remove_dir_all(&own)?;
    }
    went
}

impl Offer {
    pub async fn find(registry: &str, key: &str, name: &str) -> Result<Self> {
        let Release { name: own, version, mut platforms } = fetch::json(&format!("{registry}/package/{name}.json")).await?;
        ensure!(own == name, "the registry answered with {own} instead");
        let system = glibc::system(name);
        let build = platforms.remove(system).ok_or_else(|| Problem::new(&WORDS, "noBuild").with("name", name).with("system", system))?;
        let known = build.recipe.as_ref().is_none_or(|own| UNPACKS.contains(&own.unpack.as_str()));
        ensure!(known, "this version of Paperboard can't unpack {name}");
        let offer = Self { name: own, version, build };
        offer.verify(key)?;
        Ok(offer)
    }

    fn note(&self) -> Result<Value> {
        Ok(json!({"name": self.name, "version": self.version, "sha256": self.build.sha256, "installedAt": now()?}))
    }

    /// Only what Paperboard signed for this system is ever run.
    fn verify(&self, key: &str) -> Result<()> {
        let sum = self.build.sha256.to_lowercase();
        let mut parts = vec!["paperboard-release-v1", "package", &self.name, &self.version, glibc::system(&self.name), &sum];
        let recipe = self.build.recipe.as_ref().map(|own| own.check().and_then(|()| own.sum())).transpose()?;
        parts.extend(recipe.as_deref());
        ensure!(is_signed(&parts, &self.build.signature, key), Problem::new(&WORDS, "unsigned").with("name", &self.name));
        Ok(())
    }

    /// Gets it into this folder, which is made anew, and returns the one in it that it's in.
    pub async fn bring(&self, own: &Path, news: impl FnMut(PackageState)) -> Result<PathBuf> {
        let folder = self.unpacked(own, news).await?;
        // The folder that it's brought into is in the one that it goes to
        glibc::prepare(&self.name, &folder, own.parent().context("no folder")?)?;
        Ok(folder)
    }

    async fn unpacked(&self, own: &Path, mut news: impl FnMut(PackageState)) -> Result<PathBuf> {
        if own.exists() {
            fs::remove_dir_all(own)?;
        }
        fs::create_dir_all(own)?;
        let archive = own.join("archive");
        let check = Check::Sha256(self.build.sha256.clone());
        fetch::file(&self.build.url, &archive, &check, |now| news(PackageState::Getting { bytes: now.bytes, of: now.of })).await?;
        news(PackageState::Unpacking);
        let (to, layout) = (own.join("files"), self.build.layout);
        let Some(recipe) = &self.build.recipe else { return spawn_blocking(move || unpack(&archive, &to, layout)).await? };
        let from = own.join("all");
        if recipe.unpack == ALONE {
            fs::create_dir(&from)?;
            fs::rename(archive, from.join(ALONE))?;
            recipe.follow(&from, &to)?;
            return Ok(to);
        }
        spawn_blocking({
            let from = from.clone();
            move || open(&archive, &from)
        })
        .await??;
        recipe.follow(&from, &to)?;
        Ok(to)
    }
}

/// Whether this key signed a release with these parts.
pub fn is_signed(parts: &[&str], signature: &str, key: &str) -> bool {
    let (Ok(key), Ok(signature)) = (BASE64.decode(key), BASE64.decode(signature)) else { return false };
    let plain = parts.iter().all(|part| !part.contains(['\n', '\r']));
    plain && UnparsedPublicKey::new(&ED25519, key).verify(parts.join("\n").as_bytes(), &signature).is_ok()
}

/// Unpacks it, and returns the folder in it that's the package.
fn unpack(archive: &Path, to: &Path, layout: Layout) -> Result<PathBuf> {
    open(archive, &if matches!(layout, Layout::Bin) { to.join("bin") } else { to.into() })?;
    let root = to.canonicalize()?;
    check_links(&root, &root)?;
    if to.join("bin").is_dir() || !matches!(layout, Layout::Wrapped) {
        return Ok(to.into());
    }
    let mut inside = fs::read_dir(to)?;
    match (inside.next().transpose()?, inside.next()) {
        (Some(only), None) if only.file_type()?.is_dir() => Ok(only.path()),
        _ => bail!("it has no programs"),
    }
}

/// Puts all that's in an archive there.
pub fn open(archive: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    let mut start = [0; 4];
    io::Read::read_exact(&mut File::open(archive)?, &mut start)?;
    match start {
        [b'P', b'K', ..] => unzip(archive, to),
        [0x1f, 0x8b, ..] => untar(GzDecoder::new(io::BufReader::new(File::open(archive)?)), to),
        [0x28, 0xb5, 0x2f, 0xfd] => untar(StreamingDecoder::new(io::BufReader::new(File::open(archive)?))?, to),
        [0xd0, 0xcf, 0x11, 0xe0] => uncab(archive, to),
        _ => bail!("this version of Paperboard doesn't know this kind of archive"),
    }
}

fn untar(archive: impl io::Read, to: &Path) -> Result<()> {
    let mut archive = tar::Archive::new(archive);
    let mut bytes = 0;
    for (count, entry) in archive.entries()?.enumerate() {
        let mut entry = entry?;
        bytes += entry.size();
        ensure!(count < ENTRIES && bytes <= BYTES, "it's too large");
        let kind = entry.header().entry_type();
        if kind.is_pax_global_extensions() {
            continue;
        }
        let path = entry.path()?.display().to_string();
        ensure!(kind.is_file() || kind.is_dir() || kind.is_symlink() || kind.is_hard_link(), "{path} isn't a file");
        // It leaves out what would land outside, also through a link
        ensure!(entry.unpack_in(to)?, "{path} leads outside");
    }
    Ok(())
}

fn unzip(archive: &Path, to: &Path) -> Result<()> {
    let mut archive = zip::ZipArchive::new(io::BufReader::new(File::open(archive)?))?;
    ensure!(archive.len() < ENTRIES, "it's too large");
    let mut bytes = 0;
    for place in 0..archive.len() {
        let mut entry = archive.by_index(place)?;
        let path = entry.enclosed_name().context("something in it leads outside")?;
        ensure!(!entry.is_symlink() && path.components().all(|part| matches!(part, Component::Normal(_))), "{} isn't a file", path.display());
        let path = to.join(path);
        if entry.is_dir() {
            fs::create_dir_all(path)?;
            continue;
        }
        fs::create_dir_all(path.parent().context("no folder")?)?;
        let mut file = File::create_new(&path)?;
        // What it says about its size isn't what counts
        bytes += io::copy(&mut io::Read::take(&mut entry, BYTES - bytes + 1), &mut file)?;
        ensure!(bytes <= BYTES, "it's too large");
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(mode & 0o755 | 0o600))?;
        }
    }
    Ok(())
}

/// What's in the cabinets of one of Windows' installers, by the names that it has for them.
fn uncab(archive: &Path, to: &Path) -> Result<()> {
    let mut installer = cfb::open(archive)?;
    let streams: Vec<PathBuf> = installer.walk().filter(cfb::Entry::is_stream).map(|own| own.path().into()).collect();
    let (mut count, mut bytes) = (0, 0);
    for stream in streams {
        let mut whole = Vec::new();
        io::Read::read_to_end(&mut installer.open_stream(stream)?, &mut whole)?;
        if !whole.starts_with(b"MSCF") {
            continue;
        }
        let mut cabinet = cab::Cabinet::new(io::Cursor::new(whole))?;
        let names: Vec<String> = cabinet.folder_entries().flat_map(|own| own.file_entries()).map(|own| own.name().into()).collect();
        for name in names {
            ensure!(is_plain(&name) && !name.contains('/'), "{name} isn't a file");
            count += 1;
            let mut file = File::create_new(to.join(&name))?;
            bytes += io::copy(&mut io::Read::take(cabinet.read_file(&name)?, BYTES - bytes + 1), &mut file)?;
            ensure!(count < ENTRIES && bytes <= BYTES, "it's too large");
        }
    }
    Ok(())
}

/// Nothing in it may lead out of it.
pub fn check_links(root: &Path, folder: &Path) -> Result<()> {
    for entry in fs::read_dir(folder)? {
        let (kind, path) = entry.and_then(|entry| Ok((entry.file_type()?, entry.path())))?;
        if kind.is_dir() {
            check_links(root, &path)?;
        } else if kind.is_symlink() {
            ensure!(path.canonicalize().is_ok_and(|end| end.starts_with(root)), "{} leads outside, or nowhere", path.display());
        }
    }
    Ok(())
}

/// It's all there, so it takes its place.
fn put(packages: &Path, ready: &Path, offer: &Offer) -> Result<()> {
    let to = packages.join(&offer.name);
    if to.exists() {
        // Without programs, or it would have been used
        fs::remove_dir_all(&to)?;
    }
    fs::rename(ready, &to)?;
    note(packages, &offer.name, offer.note()?)
}

/// v0.5 looks there for what it has, too.
fn index(packages: &Path) -> Result<Map<String, Value>> {
    Ok(store::load(&packages.join("index.json")).context("index.json is damaged")?.unwrap_or_default())
}

fn note(packages: &Path, name: &str, note: Value) -> Result<()> {
    let mut index = index(packages)?;
    index.insert(name.into(), note);
    Ok(store::save(&packages.join("index.json"), &index)?)
}

/// Gets the newest version of each one that's here, and leaves it beside that until `settle`.
pub async fn renew(packages: &Path, registry: &str, key: &str) -> Result<()> {
    for (name, has) in index(packages)? {
        let ready = packages.join(format!("{READY}{name}"));
        let noted: Option<Value> = store::load(&ready.join(NOTE))?;
        if !is_name(&name) || place::package(packages, &name).is_none() {
            continue;
        }
        let went = async {
            let offer = Offer::find(registry, key, &name).await?;
            // They aren't all numbered the same way, so what the registry has is the newest
            if [Some(&has), noted.as_ref()].into_iter().flatten().any(|own| own["version"] == offer.version) {
                return Ok(());
            }
            let own = packages.join(format!("{GETTING}{name}"));
            let got = offer.bring(&own, |_| {}).await?;
            // Its folder is all that's kept, so it goes in there first
            store::save(&own.join(NOTE), &offer.note()?)?;
            fs::rename(got, own.join("package"))?;
            if ready.exists() {
                fs::remove_dir_all(&ready)?;
            }
            Ok::<_, anyhow::Error>(fs::rename(own, &ready)?)
        };
        if let Err(error) = went.await {
            eprintln!("papercrane: {name} can't be updated: {error:#}");
        }
    }
    Ok(())
}

/// Puts new versions in their places, but for those of panels that have something running: that may be running from it.
/// `keepers` is where each panel has a folder with its own.
pub async fn settle(packages: &Path, keepers: &Path) -> Result<()> {
    let users: BTreeMap<String, Vec<String>> = store::load(&packages.join("users.json")).context("users.json is damaged")?.unwrap_or_default();
    for name in index(packages)?.keys().filter(|name| is_name(name)) {
        let ready = packages.join(format!("{READY}{name}"));
        let Some(has) = store::load::<Value>(&ready.join(NOTE))? else { continue };
        let mut running = 0;
        for panel in users.get(name).into_iter().flatten() {
            running += keep::running_in(&keepers.join(panel)).await?;
        }
        if running > 0 {
            continue;
        }
        // This may have been begun before, by one that ended at any point of it
        let (new, here, old) = (ready.join("package"), packages.join(name), ready.join("old"));
        if new.exists() {
            if here.exists() {
                if old.exists() {
                    fs::remove_dir_all(&old)?;
                }
                fs::rename(&here, &old)?;
            }
            if let Err(error) = fs::rename(new, &here) {
                fs::rename(old, here)?;
                return Err(error.into());
            }
        }
        note(packages, name, has)?;
        fs::remove_dir_all(ready)?;
    }
    Ok(())
}

/// As JavaScript writes it.
fn now() -> Result<String> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    Ok(time::OffsetDateTime::from_unix_timestamp(now as i64)?.format(&time::format_description::well_known::Rfc3339)?)
}

#[cfg(test)]
mod tests {
    use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
    use flate2::{Compression, write::GzEncoder};
    use tar::{EntryType, Header};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    /// An archive of files, and of links that say where they lead.
    fn archive(entries: &[(&str, EntryType, &str)]) -> Vec<u8> {
        let mut archive = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (path, kind, inside) in entries {
            let mut header = Header::new_gnu();
            header.set_entry_type(*kind);
            header.set_mode(0o755);
            // Written as it is, since the crate refuses to make a bad one
            header.as_old_mut().name[..path.len()].copy_from_slice(path.as_bytes());
            let body = if kind.is_file() { inside.as_bytes() } else { b"" };
            if !kind.is_file() {
                header.as_old_mut().linkname[..inside.len()].copy_from_slice(inside.as_bytes());
            }
            header.set_size(body.len() as u64);
            header.set_cksum();
            archive.append(&header, body).unwrap();
        }
        archive.into_inner().unwrap().finish().unwrap()
    }

    fn zipped(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut archive = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        for (path, inside) in entries {
            archive.start_file(*path, zip::write::SimpleFileOptions::default().unix_permissions(0o4755)).unwrap();
            io::Write::write_all(&mut archive, inside.as_bytes()).unwrap();
        }
        archive.finish().unwrap().into_inner()
    }

    /// A registry with one package, signed with a key of its own.
    async fn registry(archive: Vec<u8>, change: impl FnOnce(&mut Value)) -> (String, String) {
        registry_with(archive, None, change).await
    }

    /// `more` is what its signature is also for.
    async fn registry_with(archive: Vec<u8>, more: Option<&str>, change: impl FnOnce(&mut Value)) -> (String, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let keys = Ed25519KeyPair::generate().unwrap();
        let sum = digest(&SHA256, &archive);
        let sum: String = sum.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
        let more = more.map(|own| format!("\n{own}")).unwrap_or_default();
        let signature = BASE64.encode(keys.sign(format!("paperboard-release-v1\npackage\ntool-1\n1.2\n{}\n{sum}{more}", place::system()).as_bytes()));
        let mut record = json!({"name": "tool-1", "version": "1.2", "platforms": {place::system(): {"url": format!("{address}/file"), "sha256": sum, "size": archive.len(), "signature": signature}}});
        change(&mut record);
        tokio::spawn(async move {
            loop {
                let (mut caller, _) = listener.accept().await.unwrap();
                let mut asked = [0; 4096];
                let length = caller.read(&mut asked).await.unwrap();
                let body = if asked[..length].starts_with(b"GET /file") { archive.clone() } else { record.to_string().into_bytes() };
                let head = format!("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", body.len());
                caller.write_all(&[head.as_bytes(), &body].concat()).await.unwrap();
            }
        });
        (address, BASE64.encode(keys.public_key()))
    }

    const FILE: EntryType = EntryType::Regular;
    const LINK: EntryType = EntryType::Symlink;

    #[tokio::test]
    async fn a_signed_package_is_here_with_its_programs() {
        let folder = tempfile::tempdir().unwrap();
        let packages = folder.path().join("packages");
        let file = archive(&[("tool-1.2/bin/tool", FILE, "run"), ("tool-1.2/lib/a", FILE, "a"), ("tool-1.2/lib/b", LINK, "a")]);
        let (registry, key) = registry(file, |_| {}).await;
        let mut said = Vec::new();
        let got = get(&packages, &registry, &key, "tool-1", |news| said.push(news)).await.unwrap();
        assert_eq!(got, packages.join("tool-1"));
        assert_eq!((fs::read_to_string(got.join("bin/tool")).unwrap().as_str(), fs::read_to_string(got.join("lib/b")).unwrap().as_str()), ("run", "a"));
        assert_eq!(said.last(), Some(&PackageState::Unpacking));
        let index: Value = store::load(&packages.join("index.json")).unwrap().unwrap();
        assert_eq!(index["tool-1"]["version"], "1.2");
        note_user(&packages, "tool-1", "a").unwrap();
        note_user(&packages, "tool-1", "a").unwrap();
        assert_eq!(store::load::<Value>(&packages.join("users.json")).unwrap().unwrap(), json!({"tool-1": ["a"]}));
        assert!(note_user(&packages, "../configs", "a").is_err());
        // Nothing is left of the way here
        assert_eq!(fs::read_dir(&packages).unwrap().count(), 3);
        // It stays while anyone uses it
        note_user(&packages, "tool-1", "b").unwrap();
        let_go(&packages, "a", Some("other")).unwrap();
        let_go(&packages, "a", Some("tool-1")).unwrap();
        assert!(got.exists());
        let_go(&packages, "b", Some("tool-1")).unwrap();
        assert!(!got.exists() && self::index(&packages).unwrap().is_empty());

        // Windows gets a zip
        let packages = folder.path().join("others");
        let (registry, key) = self::registry(zipped(&[("tool-1.2/bin/tool", "run"), ("tool-1.2/lib/a", "a")]), |_| {}).await;
        let got = get(&packages, &registry, &key, "tool-1", |_| {}).await.unwrap();
        assert_eq!((fs::read_to_string(got.join("bin/tool")).unwrap().as_str(), fs::read_to_string(got.join("lib/a")).unwrap().as_str()), ("run", "a"));
    }

    #[tokio::test]
    async fn a_newer_one_comes_when_nothing_runs_from_the_one_before() {
        let folder = tempfile::tempdir().unwrap();
        let (packages, keepers) = (folder.path().join("packages"), folder.path().join("keep"));
        let (registry, key) = self::registry(archive(&[("bin/tool", FILE, "new")]), |_| {}).await;
        get(&packages, &registry, &key, "tool-1", |_| {}).await.unwrap();
        let tool = packages.join("tool-1/bin/tool");
        let version = || index(&packages).unwrap()["tool-1"]["version"].clone();
        let left = || fs::read_dir(&packages).unwrap().filter(|own| own.as_ref().unwrap().file_name().to_string_lossy().starts_with('.')).count();
        // Up to date
        renew(&packages, &registry, &key).await.unwrap();
        assert_eq!(left(), 0);
        note(&packages, "tool-1", json!({ "version": "1.1" })).unwrap();
        fs::write(&tool, "old").unwrap();
        renew(&packages, &registry, &key).await.unwrap();
        assert_eq!((fs::read_to_string(&tool).unwrap().as_str(), left()), ("old", 1));

        // One that ended halfway is taken further
        fs::rename(packages.join("tool-1"), packages.join(".ready-tool-1/old")).unwrap();
        settle(&packages, &keepers).await.unwrap();
        assert_eq!((fs::read_to_string(&tool).unwrap().as_str(), version(), left()), ("new", json!("1.2"), 0));
    }

    #[tokio::test]
    async fn one_from_its_maker_is_put_together_as_its_signature_says() {
        let recipe = |take: Value| json!({ "unpack": "tar", "take": take });
        let take = json!({"bin/tool.sh": "tool.sh", "bin/linux32": "linux32"});
        // As the registry has it for this one
        let sum = "6f8e0b6634e743032a8737df4c23e0ceee69bb70b3f8ace76272ba71d26eceed";
        assert_eq!(serde_json::from_value::<Recipe>(recipe(take.clone())).unwrap().sum().unwrap(), sum);
        let file = || archive(&[("tool.sh", FILE, "run"), ("linux32/tool", FILE, "own"), ("readme", FILE, "")]);
        let has = |own: Value| move |record: &mut Value| record["platforms"][place::system()]["recipe"] = own;
        let folder = tempfile::tempdir().unwrap();
        let packages = folder.path().join("packages");
        let (registry, key) = registry_with(file(), Some(sum), has(recipe(take))).await;
        let got = get(&packages, &registry, &key, "tool-1", |_| {}).await.unwrap();
        assert_eq!(fs::read_to_string(got.join("bin/linux32/tool")).unwrap(), "own");
        assert_eq!(fs::read_dir(&got).unwrap().count(), 1);

        // Some makers have it packed otherwise, or as it is
        let mut own = Vec::new();
        io::Read::read_to_end(&mut GzDecoder::new(&*file()), &mut own).unwrap();
        let own = ruzstd::encoding::compress_to_vec(&*own, ruzstd::encoding::CompressionLevel::Fastest);
        let (registry, key) = registry_with(own, Some(sum), has(recipe(json!({"bin/tool.sh": "tool.sh", "bin/linux32": "linux32"})))).await;
        let got = get(&folder.path().join("zstd"), &registry, &key, "tool-1", |_| {}).await.unwrap();
        assert_eq!(fs::read_to_string(got.join("bin/linux32/tool")).unwrap(), "own");
        let alone = json!({ "unpack": "file", "take": {"bin/model": "file"} });
        let own = serde_json::from_value::<Recipe>(alone.clone()).unwrap().sum().unwrap();
        let (registry, key) = registry_with(b"a model".to_vec(), Some(&own), has(alone)).await;
        let got = get(&folder.path().join("alone"), &registry, &key, "tool-1", |_| {}).await.unwrap();
        assert_eq!(fs::read_to_string(got.join("bin/model")).unwrap(), "a model");

        let others = folder.path().join("others");
        for own in [json!({"bin/tool.sh": "linux32/tool"}), json!({"bin/tool.sh": "../tool.sh"}), json!({"../tool.sh": "tool.sh"}), json!({})] {
            let (registry, key) = registry_with(file(), Some(sum), has(recipe(own))).await;
            assert!(get(&others, &registry, &key, "tool-1", |_| {}).await.is_err());
        }
    }

    #[tokio::test]
    async fn an_installer_of_windows_is_opened_without_running_it() {
        let installer = |files: &[(&str, &str)]| {
            let mut builder = cab::CabinetBuilder::new();
            let folder = builder.add_folder(cab::CompressionType::MsZip);
            for (name, _) in files {
                folder.add_file(*name);
            }
            let mut cabinet = builder.build(io::Cursor::new(Vec::new())).unwrap();
            for (_, inside) in files {
                io::Write::write_all(&mut cabinet.next_file().unwrap().unwrap(), inside.as_bytes()).unwrap();
            }
            let mut all = cfb::CompoundFile::create(io::Cursor::new(Vec::new())).unwrap();
            for (name, own) in [("Table", b"MS".to_vec()), ("own.cab", cabinet.finish().unwrap().into_inner())] {
                io::Write::write_all(&mut all.create_stream(name).unwrap(), &own).unwrap();
            }
            all.flush().unwrap();
            all.into_inner().into_inner()
        };
        let recipe = json!({ "unpack": "msi", "take": {"bin/tool.dll": "tool_dll_GAC"} });
        let sum = serde_json::from_value::<Recipe>(recipe.clone()).unwrap().sum().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let packages = folder.path().join("packages");
        let has = |record: &mut Value| record["platforms"][place::system()]["recipe"] = recipe.clone();
        let (registry, key) = registry_with(installer(&[("tool_dll_GAC", "own"), ("other", "")]), Some(&sum), has).await;
        let got = get(&packages, &registry, &key, "tool-1", |_| {}).await.unwrap();
        assert_eq!(fs::read_to_string(got.join("bin/tool.dll")).unwrap(), "own");

        let others = folder.path().join("others");
        for file in [installer(&[("tool_dll_GAC", "own"), ("..\\..\\out", "")]), installer(&[("other", "")])] {
            let (registry, key) = registry_with(file, Some(&sum), has).await;
            assert!(get(&others, &registry, &key, "tool-1", |_| {}).await.is_err());
        }
    }

    #[tokio::test]
    async fn one_that_is_not_as_signed_or_leads_outside_leaves_nothing() {
        let good = || archive(&[("bin/tool", FILE, "run")]);
        let build = |record: &mut Value, key: &str, value: &str| record["platforms"][place::system()][key] = value.into();
        let outside = "/tmp".to_string();
        let mut bad = vec![
            registry(good(), |record| record["version"] = "1.3".into()).await,
            registry(good(), |record| record["name"] = "tool-2".into()).await,
            registry(good(), |record| build(record, "sha256", &"0".repeat(64))).await,
            registry(good(), |record| build(record, "signature", "")).await,
            registry(good(), |record| build(record, "layout", "other")).await,
            registry(good(), |record| build(record, "recipe", "x")).await,
        ];
        // Signed, but by someone else
        let (address, _) = registry(good(), |_| {}).await;
        bad.push((address, KEY.into()));
        for entries in [
            vec![("bin/tool", FILE, "run"), ("../../out", FILE, "x")],
            vec![("bin/tool", FILE, "run"), ("lib", LINK, &outside)],
            vec![("bin/tool", FILE, "run"), ("lib", LINK, "../../.."), ("lib/out", FILE, "x")],
            vec![("bin/tool", FILE, "run"), ("lib", LINK, "nowhere")],
            vec![("bin/tool", FILE, "run"), ("lib", EntryType::Link, "/etc/hostname")],
            vec![("bin/tool", FILE, "run"), ("lib", EntryType::Fifo, "")],
            vec![("lib/tool", FILE, "run"), ("other", FILE, "x")],
        ] {
            bad.push(registry(archive(&entries), |_| {}).await);
        }
        bad.push(registry(zipped(&[("bin/tool", "run"), ("../../out", "x")]), |_| {}).await);
        let folder = tempfile::tempdir().unwrap();
        let packages = folder.path().join("packages");
        fs::create_dir(&packages).unwrap();
        for (place, (registry, key)) in bad.iter().enumerate() {
            assert!(get(&packages, registry, key, "tool-1", |_| {}).await.is_err(), "{place}");
            assert_eq!((fs::read_dir(&packages).unwrap().count(), fs::read_dir(folder.path()).unwrap().count()), (0, 1), "{place}");
        }
    }
}
