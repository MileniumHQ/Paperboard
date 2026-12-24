//! The photos in the places of this computer, and what each says of itself. The places are looked through
//! while someone looks at photos, and a photo is read only when it's new or different, so a second look is
//! quick. What was found is kept the way v0.5 keeps it. It can always be found again.
mod cities;
mod names;
mod shown;

use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::BufReader,
    path::PathBuf,
    sync::{
        Arc, PoisonError, RwLock,
        atomic::{AtomicUsize, Ordering::Relaxed},
        mpsc::{RecvTimeoutError, channel},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

use jiff::{Timestamp, tz::TimeZone};
use paper::{FileFact, FileKind, FileRow, lang::clock, store};
use pictures::{About, Special, Spot};
use serde::{Deserialize, Deserializer, Serialize};
use tokio::{sync::watch, task::spawn_blocking, time::sleep};

use crate::{
    WORDS,
    folder::{Folder, join, milliseconds, modified, split},
    found::Here,
};
use cities::City;

/// One whose shorter side is less than this is an icon or a texture, and not a photo.
const SMALLEST: u32 = 320;
/// How many files are read at once.
const AT_ONCE: usize = 8;
/// How often a look tells what it found so far.
const TOLD: Duration = Duration::from_secs(1);
/// How often the places are looked through anyway: others put photos there too.
const AGAIN: Duration = Duration::from_secs(30);
/// Changes come in crowds.
const CROWD: Duration = Duration::from_millis(500);
/// A place that wasn't there for this long doesn't come back.
const FORGOTTEN: u64 = 90 * 24 * 60 * 60 * 1000;
/// When it was last there is only kept again after so long, if nothing else is different.
const KEPT: u64 = 24 * 60 * 60 * 1000;
/// Folders of programs, whose pictures aren't anyone's photos.
const NOT_PHOTOS: [&str; 4] = ["node_modules", "__pycache__", "$RECYCLE.BIN", "System Volume Information"];
/// Those that came in for so long are the ones added recently.
const ADDED: u64 = 30 * 24 * 60 * 60 * 1000;

/// What's known of a photo.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Photo {
    pub width: u32,
    pub height: u32,
    /// What the clock showed where it was taken, in milliseconds since 1970 as if that were UTC.
    #[serde(deserialize_with = "whole")]
    pub taken: i64,
    /// When it came to this computer.
    #[serde(deserialize_with = "whole")]
    pub added: i64,
    pub at: Option<At>,
    pub camera: Option<String>,
    pub kinds: Vec<Special>,
    #[serde(rename = "orientation")]
    turned: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct At {
    #[serde(flatten)]
    pub spot: Spot,
    pub city: Option<City>,
}

/// v0.5 has parts of milliseconds.
fn whole<'de, D: Deserializer<'de>, T: TryFrom<i64>>(from: D) -> Result<T, D::Error> {
    let own = f64::deserialize(from)? as i64;
    T::try_from(own).map_err(|_| serde::de::Error::custom("a time that isn't one"))
}

/// A file with a photo's name.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Known {
    size: u64,
    #[serde(deserialize_with = "whole")]
    modified: u64,
    /// `None` when it isn't one.
    photo: Option<Photo>,
}

#[derive(Clone, Debug, Default)]
struct Place {
    /// When it was last looked through.
    seen: u64,
    files: HashMap<String, Known>,
}

/// It goes up when more is read of a photo, or the cities are others: they're all read again then.
const VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
struct Saved<P> {
    version: u32,
    places: Vec<P>,
}

#[derive(Deserialize)]
struct SavedPlace {
    id: String,
    seen: u64,
    files: Vec<(String, Known)>,
}

#[derive(Serialize)]
struct SavingPlace<'a> {
    id: &'a str,
    seen: u64,
    files: Vec<(&'a String, &'a Known)>,
}

/// Which photos a list has.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Which {
    All,
    City(City),
    Kind(Special),
    /// The last ones that came in, by when they did.
    Added,
    /// Those there are twice.
    Copies,
}

/// Tags all but the first of the same photo.
pub const EXTRA: &str = "extra";

struct Inner {
    file: PathBuf,
    here: Here,
    /// `None` until the file was read.
    places: RwLock<Option<HashMap<String, Place>>>,
    /// How many look at photos.
    wanted: watch::Sender<usize>,
    /// Someone began to.
    began: watch::Sender<()>,
    /// They're different.
    news: watch::Sender<()>,
}

/// Photos are looked for while there's one of these.
pub struct Wanted(Photos);

impl Drop for Wanted {
    fn drop(&mut self) {
        self.0.0.wanted.send_modify(|own| *own -= 1);
    }
}

#[derive(Clone)]
pub struct Photos(Arc<Inner>);

impl Photos {
    /// Doesn't look by itself.
    fn idle(file: PathBuf, here: Here) -> Self {
        let (wanted, began, news) = (watch::channel(0).0, watch::channel(()).0, watch::channel(()).0);
        Self(Arc::new(Inner { file, here, places: RwLock::default(), wanted, began, news }))
    }

    /// `changed` says that Drive did something to files.
    pub fn new(file: PathBuf, here: Here, mut changed: watch::Receiver<()>) -> Self {
        let own = Self::idle(file, here);
        let looks = own.clone();
        tokio::spawn(async move {
            let (mut wanted, mut began) = (looks.0.wanted.subscribe(), looks.0.began.subscribe());
            while wanted.wait_for(|own| *own > 0).await.is_ok() {
                changed.mark_unchanged();
                began.mark_unchanged();
                let (since, look) = (Instant::now(), looks.clone());
                if let Err(error) = spawn_blocking(move || look.look()).await {
                    eprintln!("photos can't be looked for: {error}");
                }
                let took = since.elapsed();
                sleep(CROWD.max(took * 3)).await;
                tokio::select! {
                    () = sleep(AGAIN.max(took * 20)) => {}
                    // Also one that isn't about the files, such as a star
                    _ = changed.changed() => looks.0.news.send_replace(()),
                    _ = began.changed() => {}
                }
            }
        });
        own
    }

    pub fn wanted(&self) -> Wanted {
        self.0.wanted.send_modify(|own| *own += 1);
        self.0.began.send_replace(());
        Wanted(self.clone())
    }

    /// They're different.
    pub fn news(&self) -> watch::Receiver<()> {
        self.0.news.subscribe()
    }

    fn here(&self) -> Vec<(String, Arc<Folder>)> {
        let here = self.0.here.read().unwrap_or_else(PoisonError::into_inner);
        here.iter().map(|(id, (_, folder))| (id.clone(), folder.clone())).collect()
    }

    fn read(&self) -> HashMap<String, Place> {
        let saved = store::load::<Saved<SavedPlace>>(&self.0.file).unwrap_or_else(|error| {
            eprintln!("the photos that were found before can't be read, so they're looked for anew: {error}");
            None
        });
        let places = saved.filter(|own| own.version == VERSION).map(|own| own.places).unwrap_or_default();
        places.into_iter().map(|own| (own.id, Place { seen: own.seen, files: own.files.into_iter().collect() })).collect()
    }

    fn with<R>(&self, use_it: impl FnOnce(&mut HashMap<String, Place>) -> R) -> R {
        let mut places = self.0.places.write().unwrap_or_else(PoisonError::into_inner);
        use_it(places.get_or_insert_with(|| self.read()))
    }

    /// Every place that's here was looked through before.
    pub fn is_known(&self) -> bool {
        let here = self.here();
        let places = self.0.places.read().unwrap_or_else(PoisonError::into_inner);
        here.iter().all(|(id, _)| places.as_ref().and_then(|own| own.get(id)).is_some_and(|own| own.seen > 0))
    }

    /// The photos of the places that are here, with their place and path.
    fn all<R>(&self, use_it: impl FnOnce(Vec<(&str, &str, &Known, &Photo)>) -> R) -> R {
        if self.0.places.read().unwrap_or_else(PoisonError::into_inner).is_none() {
            self.with(|_| ());
        }
        let here = self.here();
        let places = self.0.places.read().unwrap_or_else(PoisonError::into_inner);
        let of = |id: &str| places.as_ref().and_then(|own| own.get_key_value(id));
        let files = here.iter().filter_map(|(id, _)| of(id)).flat_map(|(id, own)| own.files.iter().map(move |(path, known)| (id, path, known)));
        use_it(files.filter_map(|(id, path, known)| Some((id.as_str(), path.as_str(), known, known.photo.as_ref()?))).collect())
    }

    /// What's known of one, for whoever looks at it.
    pub fn facts(&self, place: &str, path: &str, lang: &str) -> Vec<FileFact> {
        let own = self.with(|places| places.get(place).and_then(|own| own.files.get(path)).and_then(|own| own.photo.clone()));
        let Some(own) = own else { return Vec::new() };
        let city = own.at.and_then(|at| at.city).and_then(|city| cities::named(city, lang));
        let city = city.map(|own| if own.region.is_empty() || own.region == own.name { own.name } else { format!("{}, {}", own.name, own.region) });
        let size = WORDS.get(lang, "photos.pixels", &[("width", &own.width), ("height", &own.height)]);
        let facts = [("taken", Some(clock(own.taken))), ("place", city), ("camera", own.camera), ("dimensions", Some(size))];
        let fact = |(label, value): (&str, Option<String>)| Some(FileFact { label: WORDS.get(lang, &format!("photos.{label}"), &[]), value: value? });
        facts.into_iter().filter_map(fact).collect()
    }

    /// A place that isn't one of Drive's anymore.
    pub fn forget(&self, place: &str) {
        if self.with(|places| places.remove(place)).is_some() {
            self.save();
            self.0.news.send_replace(());
        }
    }

    fn save(&self) {
        let known = self.0.places.read().unwrap_or_else(PoisonError::into_inner);
        let places = known.iter().flatten().map(|(id, own)| SavingPlace { id, seen: own.seen, files: own.files.iter().collect() }).collect();
        if let Err(error) = store::save_dense(&self.0.file, &Saved { version: VERSION, places }) {
            eprintln!("the photos that were found will be looked for anew: {error}");
        }
    }

    /// Looks through every place that's here.
    fn look(&self) {
        let here = self.here();
        // One in another is looked through as itself
        let tops: HashSet<PathBuf> = here.iter().filter_map(|(_, folder)| folder.root().canonicalize().ok()).collect();
        let mut is_new = false;
        for (id, folder) in &here {
            is_new |= self.look_in(id, folder, &tops);
        }
        let now = milliseconds(SystemTime::now());
        is_new |= self.with(|places| {
            let count = places.len();
            places.retain(|_, own| now.saturating_sub(own.seen) < FORGOTTEN);
            places.len() < count
        });
        if is_new {
            self.save();
        }
    }

    /// Whether there's anything to save.
    fn look_in(&self, id: &str, place: &Folder, tops: &HashSet<PathBuf>) -> bool {
        let began = milliseconds(SystemTime::now());
        let (mut there, mut other) = (HashSet::new(), Vec::new());
        let mut left = vec![String::new()];
        while let Some(folder) = left.pop() {
            let mut files = Vec::new();
            for (path, inside) in place.names(&folder) {
                match inside {
                    Some(full) if !tops.contains(&full) && !NOT_PHOTOS.contains(&split(&path).1) => left.push(path),
                    None if names::is_photo(&path) => files.push(path),
                    _ => {}
                }
            }
            let files = files.into_iter().filter_map(|path| {
                // What a link leads to is shown where it is
                let about = place.root().join(&path).symlink_metadata().ok().filter(fs::Metadata::is_file)?;
                Some((path, about.len(), modified(&about), about.created().map_or(modified(&about), milliseconds)))
            });
            let files: Vec<_> = files.collect();
            self.with(|places| {
                let known = places.get(id);
                for file in files {
                    there.insert(file.0.clone());
                    if !known.and_then(|own| own.files.get(&file.0)).is_some_and(|own| (own.size, own.modified) == (file.1, file.2)) {
                        other.push(file);
                    }
                }
            });
        }
        // Its disk may have been pulled out just now
        if !place.root().is_dir() {
            return false;
        }
        let (is_other, next) = (!other.is_empty(), AtomicUsize::new(0));
        thread::scope(|scope| {
            let (send, found) = channel();
            for _ in 0..AT_ONCE.min(other.len()) {
                let (send, next, other) = (send.clone(), &next, &other);
                scope.spawn(move || {
                    while let Some((path, size, modified, added)) = other.get(next.fetch_add(1, Relaxed)) {
                        let own = File::open(place.root().join(path)).ok().and_then(|file| pictures::about(&mut BufReader::new(file)));
                        let photo = own.filter(|own| own.width.min(own.height) >= SMALLEST).map(|own| photo_of(path, own, *modified, *added));
                        // quiet: the other end is there until all of these are done
                        let _ = send.send((path.clone(), Known { size: *size, modified: *modified, photo }));
                    }
                });
            }
            drop(send);
            let (mut some, mut told) = (Vec::new(), Instant::now());
            loop {
                let is_last = match found.recv_timeout(TOLD) {
                    Ok(own) => {
                        some.push(own);
                        false
                    }
                    Err(why) => why == RecvTimeoutError::Disconnected,
                };
                if is_last || told.elapsed() >= TOLD {
                    if !some.is_empty() {
                        self.with(|places| places.entry(id.into()).or_default().files.extend(some.drain(..)));
                        self.0.news.send_replace(());
                    }
                    told = Instant::now();
                }
                if is_last {
                    break;
                }
            }
        });
        let (is_first, had_gone, is_old) = self.with(|places| {
            let own = places.entry(id.into()).or_default();
            let (was, count) = (own.seen, own.files.len());
            own.files.retain(|path, _| there.contains(path));
            own.seen = began;
            (was == 0, own.files.len() < count, began.saturating_sub(was) > KEPT)
        });
        if is_first || had_gone {
            self.0.news.send_replace(());
        }
        is_other || is_first || had_gone || is_old
    }

    /// These photos, as a list of files from many folders has them.
    pub fn list(&self, which: &Which) -> Vec<FileRow> {
        let since = milliseconds(SystemTime::now()).saturating_sub(ADDED) as i64;
        self.all(|mut all| {
            let mut extra = HashSet::new();
            match which {
                Which::All => {}
                Which::City(city) => all.retain(|own| own.3.at.is_some_and(|at| at.city == Some(*city))),
                Which::Kind(kind) => all.retain(|own| own.3.kinds.contains(kind)),
                Which::Added => all.retain(|own| own.3.added >= since),
                Which::Copies => {
                    let mut same: HashMap<_, Vec<_>> = HashMap::new();
                    // Two photos never have all of these in common by chance
                    all.iter().for_each(|own| same.entry((own.3.taken, own.2.size, own.3.width, own.3.height)).or_default().push(*own));
                    all.clear();
                    for mut own in same.into_values().filter(|own| own.len() > 1) {
                        // The one that came first is the one to keep
                        own.sort_by_key(|own| (own.3.added, own.0, own.1));
                        extra.extend(own[1..].iter().map(|own| (own.0, own.1)));
                        all.extend(own);
                    }
                }
            }
            let row = |(place, path, known, photo): (&str, &str, &Known, &Photo)| FileRow {
                path: join(place, path),
                kind: FileKind::File,
                size: Some(known.size),
                modified: Some(known.modified),
                when: Some(if *which == Which::Added { photo.added } else { photo.taken }),
                tags: if extra.contains(&(place, path)) { vec![EXTRA.into()] } else { Vec::new() },
                ..Default::default()
            };
            all.into_iter().map(row).collect()
        })
    }
}

fn photo_of(path: &str, about: About, modified: u64, added: u64) -> Photo {
    let at = about.spot.map(|spot| At { spot, city: cities::nearest(spot.latitude, spot.longitude) });
    let kinds = names::kinds(path, &about);
    let taken = about.taken.or_else(|| names::time_in(split(path).1)).unwrap_or_else(|| on_clock(modified as i64));
    Photo { width: about.width, height: about.height, taken, added: added as i64, at, camera: about.camera, kinds, turned: about.turned }
}

/// What the clocks here showed then.
fn on_clock(milliseconds: i64) -> i64 {
    let clock = Timestamp::from_millisecond(milliseconds).map(|own| own.to_zoned(TimeZone::system()).datetime());
    clock.ok().and_then(pictures::in_utc).unwrap_or(milliseconds)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use pictures::image::RgbImage;

    use super::*;

    fn photos(root: &Path, places: &[&str]) -> Photos {
        let here: HashMap<_, _> = places
            .iter()
            .map(|name| ((*name).to_string(), ((*name).to_string(), Arc::new(Folder::open(&root.join(name), Path::new("/nowhere")).unwrap()))))
            .collect();
        Photos::idle(root.join("photos.json"), Arc::new(here.into()))
    }

    fn paths(photos: &Photos, which: &Which) -> Vec<String> {
        let mut rows = photos.list(which);
        rows.sort_by(|a, b| b.when.cmp(&a.when).then_with(|| a.path.cmp(&b.path)));
        rows.into_iter().map(|row| row.path).collect()
    }

    fn draw(root: &Path, path: &str, side: u32) {
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        RgbImage::new(side, side).save(root.join(path)).unwrap();
    }

    #[test]
    fn photos_are_found_in_every_place_and_follow_what_happens_to_them() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        draw(root, "drive/IMG_20240719_180455.jpg", 400);
        draw(root, "drive/Trip/IMG_20240720.png", 400);
        draw(root, "drive/Screenshots/20230101.png", 400);
        draw(root, "drive/Trip/icon 20240720.png", 64);
        draw(root, "drive/node_modules/20240720.png", 400);
        fs::write(root.join("drive/20240720.jpg"), "not a photo").unwrap();
        // One place is in the other, and looked through once
        draw(root, "drive/Linked/20250101.jpg", 400);
        std::fs::create_dir(root.join("stick")).unwrap();
        fs::copy(root.join("drive/Trip/IMG_20240720.png"), root.join("stick/IMG_20240720.png")).unwrap();
        let own = photos(root, &["drive", "stick", "drive/Linked"]);
        assert!(own.list(&Which::All).is_empty() && !own.is_known());
        own.look();
        assert!(own.is_known());
        let all = [
            "drive/Linked/20250101.jpg",
            "drive/Trip/IMG_20240720.png",
            "stick/IMG_20240720.png",
            "drive/IMG_20240719_180455.jpg",
            "drive/Screenshots/20230101.png",
        ];
        assert_eq!(paths(&own, &Which::All), all);
        assert_eq!(paths(&own, &Which::Kind(Special::Screenshot)), all[4..]);
        assert_eq!(own.list(&Which::Copies).iter().filter(|own| own.tags == [EXTRA]).count(), 1);
        fs::rename(root.join("drive/Trip"), root.join("drive/Journey")).unwrap();
        fs::remove_file(root.join("stick/IMG_20240720.png")).unwrap();
        own.look();
        let now = [all[0], "drive/Journey/IMG_20240720.png", all[3], all[4]];
        assert_eq!(paths(&own, &Which::All), now);
        // It's all known the next time
        assert_eq!(paths(&photos(root, &["drive", "stick", "drive/Linked"]), &Which::All), now);
    }

    #[test]
    fn what_v05_found_is_known() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("drive")).unwrap();
        let saved = r#"{"version":1,"places":[{"id":"drive","seen":1735000000000,"files":[["a.jpg",{"size":5,"modified":1721412295123.4567,"photo":{"taken":1721412295000,"width":4000,"height":3000,"orientation":6,"camera":"iPhone 15","kinds":["selfie"],"at":{"latitude":45.5,"longitude":-73.5,"city":6077243},"added":1721412295123.4567}}],["b.png",{"size":6,"modified":1,"photo":null}]]}]}"#;
        fs::write(dir.path().join("photos.json"), saved).unwrap();
        let own = photos(dir.path(), &["drive"]);
        let rows = own.list(&Which::City(6_077_243));
        assert_eq!((rows.len(), rows[0].when, rows[0].modified), (1, Some(1_721_412_295_000), Some(1_721_412_295_123)));
        assert!(own.is_known());
    }
}
