//! Files from many folders in one list: those a search finds, the last ones and those with a star. In
//! such a list the place comes before a file's path.
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, PoisonError, RwLock},
    time::{Duration, Instant},
};

use folders::{AGAIN, Folder, Follow, join, line_of, split};
use paper::{FileInfo, FileKind, FileRow, FileRows, files::Source};
use serde::{Deserialize, Serialize};
use tokio::{
    io::AsyncWriteExt,
    sync::{mpsc, watch},
    task::spawn_blocking,
    time::{sleep, timeout},
};
use unicode_normalization::UnicodeNormalization;

use crate::{
    WORDS,
    kept::{Entry, Kept},
    problem::{Result, problem},
    words::{MORE, OWN},
};

/// More than anyone looks through. A search ends there and says so.
pub const MOST: usize = 1000;
/// It begins once nobody typed for this long: each letter ends the search before.
const TYPED: Duration = Duration::from_millis(200);
/// How often what's found is told.
const TOLD: Duration = Duration::from_millis(150);

/// The places that are here, by their ID, and what each is called.
pub type Here = Arc<RwLock<HashMap<String, (String, Arc<Folder>)>>>;

/// What to search for.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Search {
    pub words: String,
    /// Only in this folder of this place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub within: Option<(String, String)>,
}

/// What the places are called where files of several are.
#[derive(Clone, Default)]
pub struct Titles {
    /// This one, when there are several.
    pub computer: Option<String>,
    /// Drive's own folder, when this is the only one.
    pub own: String,
}

impl Titles {
    pub fn of(&self, id: &str, name: &str) -> String {
        match (&self.computer, id == OWN) {
            (Some(computer), true) => computer.clone(),
            (None, true) => self.own.clone(),
            (Some(computer), false) => format!("{computer} › {name}"),
            (None, false) => name.into(),
        }
    }
}

/// Where something is, from what its place is called.
pub fn way(title: &str, folder: &str) -> String {
    [title].into_iter().chain(folder.split('/')).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" › ")
}

#[derive(Clone)]
pub struct Found {
    pub here: Here,
    pub titles: Titles,
}

impl Found {
    /// One of a place, as it is in such a list. `None` when it's gone.
    pub fn row(&self, place: &str, path: &str) -> Option<FileRow> {
        let (name, folder) = self.here.read().ok()?.get(place)?.clone();
        let (row, title) = (folder.row(path).ok()?, self.titles.of(place, &name));
        Some(FileRow { path: join(place, path), place: way(&title, split(path).0), ..row })
    }

    /// The files that something is kept of, the last one first. What was opened is from when it was.
    pub fn all_of(&self, kept: &Kept) -> Result<Vec<FileRow>> {
        let all = kept.all()?.into_iter().filter(|own| own.trash.is_none());
        let row = |own: Entry| self.row(&own.place, &own.path).map(|row| FileRow { modified: own.at.or(row.modified), ..row });
        // Only files are opened, and a folder that came in isn't one of the last
        let rows = all.filter_map(|own| Some((own.at.is_some(), row(own)?))).filter(|(opened, row)| !opened || row.kind == FileKind::File);
        Ok(rows.map(|(_, row)| row).collect())
    }

    /// Where something in a place is on the computer.
    pub fn at(&self, place: &str, path: &str) -> Result<PathBuf> {
        let folder = self.here.read().unwrap_or_else(PoisonError::into_inner).get(place).map(|own| own.1.clone());
        folder.ok_or(problem("placeGone"))?.at(path)
    }

    /// Says where these are, whose path has their place.
    pub fn say_where(&self, rows: &mut [FileRow]) {
        let here = self.here.read().unwrap_or_else(PoisonError::into_inner);
        let titles: HashMap<&str, String> = here.iter().map(|(id, (name, _))| (id.as_str(), self.titles.of(id, name))).collect();
        for row in rows {
            let (place, path) = row.path.split_once('/').unwrap_or_default();
            row.place = way(titles.get(place).map_or("", String::as_str), split(path).0);
        }
    }
}

fn plain(text: &str) -> String {
    text.nfc().collect::<String>().to_lowercase()
}

/// What's searched for, as `has` wants it.
pub fn words(text: &str) -> Vec<String> {
    plain(text).split_whitespace().map(String::from).collect()
}

/// Whether all of these are in a name.
pub fn has(name: &str, words: &[String]) -> bool {
    let name = plain(name);
    words.iter().all(|word| name.contains(word))
}

/// Every place is looked through from the top down, so what's nearest to it is first. `tell` is false
/// once nobody wants to know. Returns whether there's more than it told.
pub fn look(all: &Found, search: &Search, mut tell: impl FnMut(Option<FileRow>) -> bool) -> bool {
    let words = words(&search.words);
    if words.is_empty() {
        return false;
    }
    let mut places: Vec<(String, Arc<Folder>)> =
        all.here.read().map(|all| all.iter().map(|(id, (_, folder))| (id.clone(), folder.clone())).collect()).unwrap_or_default();
    // Drive's own files, then those of disks and folders
    places.sort_by_key(|(id, _)| (id.contains(['-', ':']), id.clone()));
    let mut from = String::new();
    if let Some((place, folder)) = &search.within {
        places.retain(|(id, _)| id == place);
        from.clone_from(folder);
    }
    // One in another is looked through as itself
    let tops: HashSet<PathBuf> = places.iter().filter_map(|(_, folder)| folder.root().canonicalize().ok()).collect();
    let mut found = 0;
    for (place, folder) in places {
        let mut level = vec![from.clone()];
        while !level.is_empty() {
            let mut next = Vec::new();
            for at in level {
                if !tell(None) {
                    return false;
                }
                for (path, inside) in folder.names(&at) {
                    if has(split(&path).1, &words)
                        && let Some(row) = all.row(&place, &path)
                    {
                        if found == MOST {
                            return true;
                        }
                        found += 1;
                        if !tell(Some(row)) {
                            return false;
                        }
                    }
                    if inside.is_some_and(|full| !tops.contains(&full)) {
                        next.push(path);
                    }
                }
            }
            level = next;
        }
    }
    false
}

/// What a search finds, as it finds it. After that it follows what becomes of those. `dress` adds what
/// only Drive knows of them.
pub fn searching(all: Found, search: Search, dress: impl Fn(&mut [FileRow]) + Send + Sync + 'static, changed: watch::Receiver<()>, lang: String) -> Source {
    Source::made(FileInfo { live: true, ..Default::default() }, |mut out| async move {
        sleep(TYPED).await;
        let (send, mut heard) = mpsc::channel(256);
        let places = all.clone();
        let walk = spawn_blocking(move || look(&places, &search, |row| row.map_or(!send.is_closed(), |row| send.blocking_send(row).is_ok())));
        let mut known: HashMap<String, FileRow> = HashMap::new();
        let mut put = Vec::new();
        let mut said = Instant::now();
        let looking = WORDS.get(&lang, "search.searching", &[]);
        let mut ready = |put: &mut Vec<FileRow>| {
            let mut put = std::mem::take(put);
            dress(&mut put);
            known.extend(put.iter().map(|row| (row.path.clone(), row.clone())));
            put
        };
        loop {
            match timeout(TOLD, heard.recv()).await {
                Ok(Some(row)) => put.push(row),
                Ok(None) => break,
                // quiet: nothing new was found, and that's said below
                Err(_) => {}
            }
            if said.elapsed() >= TOLD {
                let line = FileRows { put: ready(&mut put), note: Some(looking.clone()), ..Default::default() };
                out.write_all(&line_of(&line)?).await.map_err(|error| error.to_string())?;
                said = Instant::now();
            }
        }
        let put = ready(&mut put);
        let more = walk.await.map_err(|error| error.to_string())?;
        let note = if more { MORE.into() } else { String::new() };
        out.write_all(&line_of(&FileRows { put, whole: true, note: Some(note), ..Default::default() })?).await.map_err(|error| error.to_string())?;
        let paths: Vec<_> =
            known.keys().map(|path| path.split_once('/').map(|(place, path)| (place.to_string(), path.to_string())).unwrap_or_default()).collect();
        let again = move || -> Result<Vec<FileRow>> {
            let mut rows: Vec<_> = paths.iter().filter_map(|(place, path)| all.row(place, path)).collect();
            dress(&mut rows);
            Ok(rows)
        };
        Follow { path: None, changed, lang, known: Some(known), going: None, again: AGAIN }.run(out, Arc::new(again)).await
    })
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path, sync::Arc};

    use super::{Folder, Found, MOST, Search, Titles, look};

    fn here(places: &[(&str, &Path)]) -> Found {
        let folder = |root: &Path| Arc::new(Folder::open(root, Path::new("/nowhere")).unwrap());
        let all: std::collections::HashMap<_, _> = places.iter().map(|(id, root)| ((*id).into(), ((*id).into(), folder(root)))).collect();
        Found { here: Arc::new(all.into()), titles: Titles { computer: None, own: "Own".into() } }
    }

    fn find(here: &Found, words: &str, within: Option<(&str, &str)>) -> (Vec<String>, bool) {
        let mut found = Vec::new();
        let within = within.map(|(place, folder)| (place.into(), folder.into()));
        let more = look(here, &Search { words: words.into(), within }, |row| {
            found.extend(row.map(|row| row.path));
            true
        });
        (found, more)
    }

    #[test]
    fn a_search_finds_every_word_nearest_to_the_top_first() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for path in ["Trips/2026/Beach photo.JPG", "Trips/Beach/other.txt", "photo of a beach.png", "Linked/beach.txt", ".paperboard-trash/beach"] {
            fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
            fs::write(root.join(path), "").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(root, root.join("loop")).unwrap();
        // One place is in the other, and looked through once
        let here = here(&[("drive", root), ("folder-1", &root.join("Linked"))]);
        let all = ["drive/photo of a beach.png", "drive/Trips/Beach", "drive/Trips/2026/Beach photo.JPG", "folder-1/beach.txt"];
        assert_eq!(find(&here, "beach", None).0, all);
        assert_eq!(find(&here, "Photo BEACH", Some(("drive", "Trips"))).0, ["drive/Trips/2026/Beach photo.JPG"]);
        assert_eq!(find(&here, "  ", None).0, Vec::<String>::new());
    }

    #[test]
    fn a_search_ends_at_the_most_it_tells() {
        let dir = tempfile::tempdir().unwrap();
        (0..=MOST).for_each(|number| fs::write(dir.path().join(format!("n{number}")), "").unwrap());
        let (found, more) = find(&here(&[("drive", dir.path())]), "n", None);
        assert_eq!((found.len(), more), (MOST, true));
    }
}
