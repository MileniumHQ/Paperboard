//! The files of worlds: what there is, what was deleted, and those that come and go.
//!
//! - One that's deleted moves into a folder `.trash-<time>-<number>` of the server's, as in v0.5. It can be put
//!   back from there.
//! - One that comes or goes passes through the panel's folder `.worlds/<server>`, which is emptied whenever the
//!   panel starts or ends. A new world only moves to the server once it's whole.
use std::{
    cmp::Reverse,
    fs::{self, File, Metadata},
    io::{self, BufReader, BufWriter, Read},
    path::{Component, Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail, ensure};
use paper::{everywhere::offered, files::Fetcher, panel::Panel};
use tokio::{
    io::AsyncWriteExt,
    task::{JoinSet, spawn_blocking},
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use crate::{
    WORDS,
    games::Worlds,
    list::new_name,
    words::{Deleted, Given, World},
};

pub const FOLDER: &str = ".worlds";
const TRASH: &str = ".trash-";
/// How many files are on their way at once. Small ones wait mostly for an answer.
const AT_ONCE: usize = 8;
/// These are packed already, and are most of a world.
const PACKED: [&str; 4] = ["mca", "mcc", "png", "zip"];

/// So much of so much is done.
pub type Going = Arc<dyn Fn(u64, u64) + Send + Sync>;

/// What comes or goes passes through here.
pub fn folder_of(server: &str) -> PathBuf {
    Panel::data().join(FOLDER).join(server)
}

/// The file that a world with this name comes and goes as.
pub fn file_of(worlds: &dyn Worlds, name: &str) -> String {
    format!("{name}{}", worlds.ending().unwrap_or(".zip"))
}

/// Where a world is once it's packed, to be fetched from there.
pub fn packed(server: &str, file: &str) -> PathBuf {
    folder_of(server).join(file)
}

/// Nobody fetches anything anymore, and what didn't get here won't.
pub fn forget_all() {
    match fs::remove_dir_all(Panel::data().join(FOLDER)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => eprintln!("what worlds passed through is left over: {error}"),
        _ => {}
    }
}

fn is_there(path: &Path) -> bool {
    path.symlink_metadata().is_ok()
}

/// Every file in a folder or that is one, with its path from `root`. Links aren't followed, and one that goes away
/// meanwhile isn't there.
fn walk(root: &Path, path: &str, each: &mut dyn FnMut(&str, &Metadata) -> Result<()>) -> Result<()> {
    let full = root.join(path);
    let gone = |error: &io::Error| error.kind() == io::ErrorKind::NotFound;
    let about = match full.symlink_metadata() {
        Err(error) if gone(&error) => return Ok(()),
        about => about.with_context(|| full.display().to_string())?,
    };
    if about.is_file() {
        return each(path, &about);
    } else if !about.is_dir() {
        return Ok(());
    }
    let entries = match fs::read_dir(&full) {
        Err(error) if gone(&error) => return Ok(()),
        entries => entries.with_context(|| full.display().to_string())?,
    };
    for entry in entries {
        let name = entry?.file_name();
        walk(root, &format!("{path}/{}", name.to_str().with_context(|| format!("{} has a name that can't be read", name.display()))?), each)?;
    }
    Ok(())
}

fn look(worlds: &dyn Worlds, folder: &Path, name: &str) -> Result<World> {
    let mut size = 0;
    for place in worlds.places(name) {
        walk(folder, &place, &mut |_, about| {
            size += about.len();
            Ok(())
        })?;
    }
    let about = match worlds.about(folder, name) {
        Ok(about) => about.unwrap_or_default(),
        Err(error) => World { made: true, trouble: Some(format!("{error:#}")), ..Default::default() },
    };
    Ok(World { name: name.into(), size, ..about })
}

fn is_trash(name: &str) -> bool {
    name.strip_prefix(TRASH).is_some_and(|own| own.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))
}

/// Whether this folder of a server is one with deleted worlds, which are put back or thrown out on
/// the Worlds page. A player's things have only their folder.
pub fn has_deleted(worlds: &dyn Worlds, folder: &Path, name: &str) -> bool {
    is_trash(name) && worlds.names(&folder.join(name)).is_ok_and(|own| !own.is_empty())
}

/// All worlds of a server: the one it runs, the others, and those that were deleted.
pub fn read(worlds: &dyn Worlds, folder: &Path, active: &str) -> Result<Vec<World>> {
    let mut names = worlds.names(folder)?;
    if !names.iter().any(|name| name == active) {
        names.push(active.into());
    }
    let mut all = names.iter().map(|name| Ok(World { active: name == active, ..look(worlds, folder, name)? })).collect::<Result<Vec<_>>>()?;
    for entry in fs::read_dir(folder)? {
        let Ok(trash) = entry?.file_name().into_string() else { continue };
        if !is_trash(&trash) {
            continue;
        }
        let at = trash[TRASH.len()..].split('-').next().and_then(|at| at.parse().ok()).unwrap_or_default();
        for name in worlds.names(&folder.join(&trash))? {
            all.push(World { deleted: Some(Deleted { folder: trash.clone(), at }), ..look(worlds, &folder.join(&trash), &name)? });
        }
    }
    let by_name = worlds.shows_unmade();
    all.sort_by_cached_key(|own| {
        let played = (!by_name).then_some((!own.active, Reverse(own.played)));
        (own.deleted.as_ref().map(|own| Reverse(own.at)), by_name && own.made, played, own.name.to_lowercase(), own.name.clone())
    });
    Ok(all)
}

/// Whether nothing in the server's folder is in the way of a world with this name, also where big and small letters
/// are the same.
pub fn is_free(worlds: &dyn Worlds, folder: &Path, name: &str) -> Result<bool> {
    for place in worlds.places(name) {
        let place = folder.join(place);
        let (Some(within), Some(own)) = (place.parent(), place.file_name()) else { continue };
        let entries = match fs::read_dir(within) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            entries => entries?,
        };
        for entry in entries {
            if entry?.file_name().to_string_lossy().to_lowercase() == own.to_string_lossy().to_lowercase() {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// All of a world, or nothing of it.
fn move_world(worlds: &dyn Worlds, name: &str, from: &Path, to: &Path) -> Result<()> {
    let places: Vec<String> = worlds.places(name).into_iter().filter(|place| is_there(&from.join(place))).collect();
    ensure!(!places.is_empty(), "there's no world {name}");
    let mut moved: Vec<&String> = Vec::new();
    for place in &places {
        let new = to.join(place);
        let within = new.parent().map_or(Ok(()), fs::create_dir_all);
        let went = if is_there(&new) { Err(io::ErrorKind::AlreadyExists.into()) } else { within.and_then(|()| fs::rename(from.join(place), &new)) };
        if let Err(error) = went {
            for place in moved {
                fs::rename(to.join(place), from.join(place)).with_context(|| format!("{place} is still in {}", to.display()))?;
            }
            return Err(error).with_context(|| place.clone());
        }
        moved.push(place);
    }
    Ok(())
}

/// A folder in a server's own that isn't there yet, for what's gone from it.
pub fn new_trash(folder: &Path) -> PathBuf {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    folder.join(format!("{TRASH}{now}-{}", new_name()))
}

/// Moves these, by their paths in the server's folder, to where they can be had back. One that's gone already is gone.
pub fn throw_away(folder: &Path, paths: &[PathBuf]) -> Result<()> {
    let trash = new_trash(folder);
    for path in paths {
        let to = trash.join(path);
        fs::create_dir_all(to.parent().context("no folder")?)?;
        match fs::rename(folder.join(path), &to) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error).with_context(|| path.display().to_string()),
            _ => {}
        }
    }
    Ok(())
}

pub fn delete(worlds: &dyn Worlds, folder: &Path, name: &str) -> Result<()> {
    let trash = new_trash(folder);
    fs::create_dir(&trash)?;
    let went = move_world(worlds, name, folder, &trash);
    leave(worlds, &trash, name);
    went
}

/// Takes away a trash folder that has nothing in it anymore, now that this world has left it.
fn leave(worlds: &dyn Worlds, trash: &Path, name: &str) {
    for place in worlds.places(name) {
        for within in Path::new(&place).ancestors().skip(1) {
            // quiet: one that has other things in it stays
            let _ = fs::remove_dir(trash.join(within));
        }
    }
}

/// `trash` is the name of the folder it's in. That its name is free was found out before.
pub fn put_back(worlds: &dyn Worlds, folder: &Path, trash: &str, name: &str) -> Result<()> {
    ensure!(is_trash(trash), "no trash {trash}");
    let trash = folder.join(trash);
    move_world(worlds, name, &trash, folder)?;
    leave(worlds, &trash, name);
    Ok(())
}

/// For good.
pub fn remove(worlds: &dyn Worlds, folder: &Path, trash: &str, name: &str) -> Result<()> {
    ensure!(is_trash(trash), "no trash {trash}");
    let trash = folder.join(trash);
    ensure!(worlds.names(&trash)?.iter().any(|own| own == name), "there's no world {name}");
    for place in worlds.places(name).iter().map(|place| trash.join(place)).filter(|place| is_there(place)) {
        let went = if place.is_dir() { fs::remove_dir_all(&place) } else { fs::remove_file(&place) };
        went.with_context(|| place.display().to_string())?;
    }
    leave(worlds, &trash, name);
    Ok(())
}

pub fn has_room(folder: &Path, bytes: u64, lang: &str) -> Result<()> {
    if fs4::available_space(folder)? < bytes {
        bail!(WORDS.get(lang, "worlds.noRoom", &[]));
    }
    Ok(())
}

/// Makes a zip of a world, that `packed` says the place of.
pub fn pack(worlds: &dyn Worlds, (folder, server): (&Path, &str), name: &str, lang: &str, going: &Going) -> Result<()> {
    let mut files = Vec::new();
    // What's beside one that's a file is only good to its game
    let places = worlds.places(name).into_iter().take(if worlds.ending().is_some() { 1 } else { usize::MAX });
    for place in places {
        walk(folder, &place, &mut |path, about| {
            if !worlds.is_left_out(path.rsplit('/').next().unwrap_or_default()) {
                files.push((path.to_string(), about.len()));
            }
            Ok(())
        })?;
    }
    let total = files.iter().map(|(_, size)| size).sum();
    let (to, part) = (packed(server, &file_of(worlds, name)), folder_of(server).join(format!("{}.part", new_name())));
    fs::create_dir_all(folder_of(server))?;
    has_room(&folder_of(server), total, lang)?;
    let mut done = 0;
    let mut write = || -> Result<()> {
        if let (Some(_), [(path, _)]) = (worlds.ending(), &files[..]) {
            fs::copy(folder.join(path), &part)?;
            return Ok(fs::rename(&part, &to)?);
        }
        let mut zip = ZipWriter::new(BufWriter::new(File::create(&part)?));
        for (path, size) in &files {
            let file = match File::open(folder.join(path)) {
                // The server did something with it meanwhile
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                file => file.with_context(|| path.clone())?,
            };
            let is_packed = Path::new(path).extension().is_some_and(|own| PACKED.iter().any(|end| own.eq_ignore_ascii_case(end)));
            let how = if is_packed { CompressionMethod::Stored } else { CompressionMethod::Deflated };
            zip.start_file(path, SimpleFileOptions::default().compression_method(how).large_file(true))?;
            io::copy(&mut BufReader::new(file), &mut zip).with_context(|| path.clone())?;
            done += size;
            going(done, total);
        }
        zip.finish()?.into_inner().map_err(io::IntoInnerError::into_error)?;
        fs::rename(&part, &to)?;
        Ok(())
    };
    write().inspect_err(|_| {
        // quiet: it's emptied when the panel starts again at the latest
        let _ = fs::remove_file(&part);
    })
}

/// What's on its way here.
#[derive(Clone)]
pub struct Upload {
    /// Of the world that's in it.
    pub name: String,
    pub given: Given,
    /// This computer's ID.
    pub here: String,
    pub lang: String,
}

/// Where each of these goes, or that it's nowhere.
fn sorted(worlds: &dyn Worlds, files: &[String], own: &Upload) -> Result<Vec<Option<PathBuf>>> {
    let say = |words: &str| WORDS.get(&own.lang, words, &[]);
    let to = worlds.sort(files, &own.name).map_err(|why| anyhow::anyhow!(say(why)))?;
    // Whoever made it said what these are called
    let is_safe = |path: &PathBuf| {
        let plain = |part: Component| matches!(part, Component::Normal(name) if name.to_str().is_some_and(|name| !name.contains(['\\', ':', '\0'])));
        path.components().all(plain)
    };
    ensure!(to.iter().flatten().all(is_safe), say("worlds.unsafe"));
    Ok(to)
}

/// Brings one to the server's folder. `unpacks` hears when it's here, and may have to be unpacked.
pub async fn bring(
    worlds: &'static dyn Worlds,
    folder: PathBuf,
    server: String,
    own: Upload,
    fetcher: Fetcher,
    going: Going,
    unpacks: impl Fn(),
) -> Result<()> {
    let own = Arc::new(own);
    let hidden = folder_of(&server).join(new_name());
    fs::create_dir_all(&hidden)?;
    let went = async {
        let all = own.given.files();
        let total = all.iter().map(|file| file.size).sum();
        has_room(&hidden, total, &own.lang)?;
        let new = hidden.join("new");
        // A block's is always one, whatever it's called
        let is_zip = matches!(own.given, Given::File(_)) || matches!(&all[..], [file] if file.path.to_lowercase().ends_with(".zip"));
        if worlds.ending().is_some() {
            let place = new.join(worlds.places(&own.name).swap_remove(0));
            fetch(&fetcher, &own, vec![(0, place.clone())], &going).await?;
            unpacks();
            let lang = own.lang.clone();
            spawn_blocking(move || worlds.check(&place, &lang)).await??;
        } else if is_zip {
            let zip = hidden.join("upload.zip");
            fetch(&fetcher, &own, vec![(0, zip.clone())], &going).await?;
            unpacks();
            let (new, own) = (new.clone(), own.clone());
            spawn_blocking(move || unpack(worlds, &zip, &new, &own)).await??;
        } else {
            let names: Vec<String> = all.iter().map(|file| file.path.clone()).collect();
            let to = sorted(worlds, &names, &own)?;
            let files = to.into_iter().enumerate().filter_map(|(place, to)| Some((place, new.join(to?)))).collect();
            fetch(&fetcher, &own, files, &going).await?;
            unpacks();
        }
        let own = own.clone();
        spawn_blocking(move || {
            worlds.about(&new, &own.name).ok().with_context(|| WORDS.get(&own.lang, "worlds.damaged", &[]))?;
            ensure!(is_free(worlds, &folder, &own.name)?, WORDS.get(&own.lang, "worlds.taken", &[]));
            move_world(worlds, &own.name, &new, &folder)
        })
        .await?
    };
    let went = went.await;
    if let Err(error) = fs::remove_dir_all(&hidden) {
        eprintln!("{} is left over: {error}", hidden.display());
    }
    went
}

/// Gets these of what's offered, by their place in that.
pub async fn fetch(fetcher: &Fetcher, own: &Upload, files: Vec<(usize, PathBuf)>, going: &Going) -> Result<()> {
    let given = own.given.files();
    let (computer, view) = match &own.given {
        Given::Window { computer, view, .. } => (computer, *view),
        Given::File(file) => {
            for (_, to) in files {
                fs::create_dir_all(to.parent().context("no folder")?)?;
                file.save(&own.here, fetcher, &to, &own.lang).await.map_err(anyhow::Error::msg)?;
            }
            return Ok(());
        }
    };
    let (done, total) = (Arc::new(AtomicU64::new(0)), given.iter().map(|file| file.size).sum());
    let mut all = JoinSet::new();
    for (place, to) in files {
        if all.len() >= AT_ONCE {
            all.join_next().await.transpose()?.transpose()?;
        }
        fs::create_dir_all(to.parent().context("no folder")?)?;
        let file = &given[place];
        let (from, path, size) = (offered(computer, view, &file.file), file.path.clone(), file.size);
        let (fetcher, lang, done, going) = (fetcher.clone(), own.lang.clone(), done.clone(), going.clone());
        all.spawn(async move {
            let of = |why: String| anyhow::anyhow!("{path}: {why}");
            let mut incoming = fetcher.get(from, &lang).await.map_err(of)?;
            let mut file = tokio::fs::File::create_new(&to).await.with_context(|| path.clone())?;
            let mut length = 0;
            while let Some(bytes) = incoming.next().await.map_err(of)? {
                file.write_all(&bytes).await.with_context(|| path.clone())?;
                length += bytes.len() as u64;
                going(done.fetch_add(bytes.len() as u64, Relaxed) + bytes.len() as u64, total);
            }
            file.flush().await.with_context(|| path.clone())?;
            ensure!(length == size, "{path} isn't all here");
            Ok(())
        });
    }
    while let Some(went) = all.join_next().await {
        went??;
    }
    Ok(())
}

fn unpack(worlds: &dyn Worlds, zip: &Path, new: &Path, own: &Upload) -> Result<()> {
    let mut zip = ZipArchive::new(BufReader::new(File::open(zip)?)).ok().with_context(|| WORDS.get(&own.lang, "worlds.damagedZip", &[]))?;
    let mut names = Vec::new();
    let mut sizes = Vec::new();
    for place in 0..zip.len() {
        let file = zip.by_index_raw(place)?;
        // Some programs on Windows write these the wrong way around. A link could lead anywhere
        names.push(if file.is_file() { file.name()?.replace('\\', "/") } else { String::new() });
        sizes.push(file.size());
    }
    let to = sorted(worlds, &names, own)?;
    let total = sizes.iter().zip(&to).filter(|(_, to)| to.is_some()).fold(0_u64, |sum, (size, _)| sum.saturating_add(*size));
    fs::create_dir_all(new)?;
    has_room(new, total, &own.lang)?;
    to.into_iter().enumerate().filter_map(|(place, to)| Some((place, new.join(to?)))).try_for_each(|(place, to)| take_out(&mut zip, place, &to))
}

/// Puts one file of a zip here, where there's none yet.
pub fn take_out(zip: &mut ZipArchive<BufReader<File>>, place: usize, to: &Path) -> Result<()> {
    fs::create_dir_all(to.parent().context("no folder")?)?;
    let own = zip.by_index(place)?;
    let (name, size) = (own.name()?.to_string(), own.size());
    // One that's there twice fails here
    let mut file = File::create_new(to).with_context(|| name.clone())?;
    // No more than it says it has, or it could fill the disk
    let length = io::copy(&mut own.take(size.saturating_add(1)), &mut file).with_context(|| name.clone())?;
    ensure!(length == size, "{name} isn't what the zip says it is");
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::games::{self, minecraft_world};

    fn minecraft() -> &'static dyn Worlds {
        games::find("minecraft").unwrap().runs.unwrap().worlds().unwrap()
    }

    #[test]
    fn a_deleted_world_is_put_back_or_goes_for_good() {
        let folder = tempfile::tempdir().unwrap();
        let (folder, worlds) = (folder.path(), minecraft());
        for name in ["world", "world_nether", "other"] {
            minecraft_world(folder, name).unwrap();
        }
        let names = || -> Vec<(String, bool, bool)> {
            read(worlds, folder, "world").unwrap().into_iter().map(|own| (own.name, own.made, own.deleted.is_some())).collect()
        };
        let own = |name: &str, made, deleted| (name.to_string(), made, deleted);
        assert_eq!(names(), [own("world", true, false), own("other", true, false)]);
        delete(worlds, folder, "world").unwrap();
        // It's what the server makes next
        assert_eq!(names(), [own("world", false, false), own("other", true, false), own("world", true, true)]);
        assert!(!folder.join("world_nether").exists() && is_free(worlds, folder, "world").unwrap());

        let trash = read(worlds, folder, "world").unwrap().pop().unwrap().deleted.unwrap().folder;
        fs::create_dir(folder.join("world_nether")).unwrap();
        assert!(!is_free(worlds, folder, "World").unwrap());
        assert!(put_back(worlds, folder, &trash, "world").is_err() && !folder.join("world").exists());
        fs::remove_dir(folder.join("world_nether")).unwrap();
        put_back(worlds, folder, &trash, "world").unwrap();
        assert!(folder.join("world_nether/level.dat").exists() && !folder.join(&trash).exists());

        delete(worlds, folder, "other").unwrap();
        let trash = read(worlds, folder, "world").unwrap().pop().unwrap().deleted.unwrap().folder;
        assert!(remove(worlds, folder, "..", "other").is_err() && remove(worlds, folder, &trash, "world").is_err());
        remove(worlds, folder, &trash, "other").unwrap();
        assert_eq!(names(), [own("world", true, false)]);
    }

    #[test]
    fn a_zip_leads_nowhere_else() {
        let folder = tempfile::tempdir().unwrap();
        let given = Given::Window { computer: String::new(), view: 0, what: Default::default() };
        let own = Upload { name: "new".into(), given, here: String::new(), lang: "en".into() };
        let unpacked = |names: &[&str]| {
            let at = folder.path().join("one.zip");
            let mut zip = ZipWriter::new(File::create(&at).unwrap());
            for name in names {
                zip.start_file(*name, SimpleFileOptions::default()).unwrap();
                zip.write_all(b"some").unwrap();
            }
            zip.finish().unwrap();
            let new = folder.path().join(new_name());
            unpack(minecraft(), &at, &new, &own).map(|()| new)
        };
        let new = unpacked(&["w\\level.dat", "w\\region\\r.0.0.mca", "w/session.lock"]).unwrap();
        assert!(new.join("new/region/r.0.0.mca").exists() && !new.join("new/session.lock").exists());
        for bad in ["../../x", "/x", "a:b", "x/../../../y"] {
            assert!(unpacked(&["w/level.dat", &format!("w/{bad}")]).is_err_and(|error| error.to_string().contains("safe")), "{bad}");
        }
        fs::write(folder.path().join("one.zip"), "no zip").unwrap();
        assert!(unpack(minecraft(), &folder.path().join("one.zip"), &folder.path().join("x"), &own).is_err());
    }
}
