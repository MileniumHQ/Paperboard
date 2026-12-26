//! Recognizing what's in photos. Models look at each photo on this computer once, and what they make of it is kept
//! as numbers. A search finds the photos nearest to its words by those, the topics have theirs, and people and pets
//! are told apart. It's off until someone turns it on, which every computer hears. On, a computer with photos gets
//! the models and looks at them, the last one taken first, and at each new one as it comes. Off, it deletes the
//! models and all that was made with them.
mod faces;
mod fields;
mod groups;
mod model;
mod models;
mod numbers;
mod people;
mod reading;
mod records;
mod topics;

use std::{
    collections::{HashMap, HashSet, VecDeque},
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use paper::store;
use serde::{Deserialize, Serialize};
use tokio::{runtime::Handle, sync::watch, task::spawn_blocking, time::sleep};

pub use faces::Part;
pub use groups::{Kind, is_same};
pub use models::{Packaged, SIZE};
pub use people::{Everyone, Found, Person, read};
pub use records::{Key, key_of};
pub use topics::{TOPICS, Topic};

use crate::{
    kept::Kept,
    photos::{Photos, Places, Shot},
    problem::{Problem, Result, problem},
};
use models::{Eyes, Models, Seen};
use numbers::{dot, unit, unit_of};
use people::People;
use reading::Reader;
use records::Records;

/// How many numbers a photo is described by.
const DESCRIBED: usize = 768;
/// How often it tells how far it is.
const TOLD: Duration = Duration::from_secs(1);
/// How often it tells of what it found, which has every window ask for all of that.
const FOUND: Duration = Duration::from_secs(15);
/// The model that reads words is kept for so long after the last search.
const IDLE: Duration = Duration::from_secs(30);
/// What so many of the last words mean is kept.
const WORDS_KEPT: usize = 8;
/// What can be wrong with it: its setting can't be read, or what it made can't be deleted.
const SETTING: &str = "recognition.json";
const REPORT: &str = "recognition";

/// How far a computer is.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    pub on: bool,
    /// When it was last turned on or off. The last of all computers counts.
    pub changed: u64,
    pub step: Step,
    /// Of `total`: bytes while they come, or else photos.
    pub done: u64,
    pub total: u64,
    /// Why it stopped.
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    #[default]
    Ready,
    Downloading,
    Looking,
    Failed,
}

/// What's kept of it, as v0.5 has it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Setting {
    on: bool,
    changed: u64,
    /// There may be something left to delete.
    leftover: bool,
    /// Of whoever turned it on, for saying what goes wrong. v0.5 doesn't have it.
    #[serde(default)]
    lang: String,
}

/// What of it a list of photos needs.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Needs {
    pub topics: bool,
    pub people: bool,
    pub words: Option<String>,
}

#[derive(Clone, Default)]
pub struct Recognized {
    /// The bits of the topics that each photo is in.
    pub topics: HashMap<Key, u8>,
    pub everyone: Arc<Everyone>,
    /// How near each photo is to the words, from -1 to 1.
    pub scores: HashMap<Key, f32>,
}

#[derive(Default)]
struct Words {
    /// `None` while nobody searches.
    reader: Option<Reader>,
    /// What the last ones mean.
    last: VecDeque<(String, Vec<f32>)>,
    /// How many were read.
    count: usize,
}

struct Inner<M> {
    models: M,
    photos: Photos,
    file: PathBuf,
    setting: Mutex<Setting>,
    state: Mutex<State>,
    /// How many times it was turned on or off. It's also said again when it's to try again.
    turn: watch::Sender<usize>,
    descriptions: Records,
    /// The topics of each photo that was looked at, by its place, once that was read.
    described: Mutex<HashMap<String, HashMap<Key, u8>>>,
    people: People,
    words: Mutex<Words>,
    news: Box<dyn Fn(News) + Send + Sync>,
}

/// Has the memory of a model go back once that's let go. glibc would keep up to 240 MB of it for later: after it
/// saw large pieces come and go, it no longer asks the system for each of them, unless it's told what's large.
fn give_back() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    unsafe {
        libc::mallopt(libc::M_MMAP_THRESHOLD, 128 * 1024);
    }
}

pub enum News {
    /// Its state is another.
    Further,
    /// What's wrong with this and why, or that it isn't anymore.
    Wrong(&'static str, Option<(Problem, Problem)>),
}

pub struct Recognition<M = Packaged>(Arc<Inner<M>>);

impl<M> Clone for Recognition<M> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

fn lock<T>(own: &Mutex<T>) -> MutexGuard<'_, T> {
    own.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Those of a photo, by its key.
fn keys(shots: &[Shot], place: &str) -> HashSet<Key> {
    shots.iter().filter(|own| own.place == place).map(|own| own.key).collect()
}

fn places(shots: &[Shot]) -> HashSet<&str> {
    shots.iter().map(|own| own.place.as_str()).collect()
}

impl<M: Models> Recognition<M> {
    /// Goes on from where it was.
    pub fn new(data: &Path, models: M, photos: Photos, news: impl Fn(News) + Send + Sync + 'static) -> Self {
        let file = data.join(SETTING);
        let setting: Setting = store::load(&file).map(Option::unwrap_or_default).unwrap_or_else(|error| {
            let title = problem("keptUnreadable").with("file", file.display()).with("error", &error);
            news(News::Wrong(SETTING, Some((title, Problem::system(&error)))));
            Setting::default()
        });
        let own = Self(Arc::new(Inner {
            models,
            photos,
            file,
            state: Mutex::new(State { on: setting.on, changed: setting.changed, ..Default::default() }),
            setting: Mutex::new(setting),
            turn: watch::channel(0).0,
            descriptions: Records::new(data.join("photo-descriptions"), DESCRIBED),
            described: Mutex::default(),
            people: People::new(data),
            words: Mutex::default(),
            news: Box::new(news),
        }));
        give_back();
        tokio::spawn(own.clone().run());
        own
    }

    pub fn state(&self) -> State {
        lock(&self.0.state).clone()
    }

    /// The panel has to go on running for this, though nobody looks.
    pub fn has_work(&self) -> bool {
        let (state, setting) = (self.state(), lock(&self.0.setting));
        matches!(state.step, Step::Downloading | Step::Looking) || !setting.on && setting.leftover && state.step != Step::Failed
    }

    /// The faces that someone said aren't a person's: they follow their photos.
    pub fn nots(&self) -> Arc<Kept> {
        self.0.people.nots.clone()
    }

    /// Turns it on or off, unless that was changed later than this.
    pub fn set(&self, on: bool, changed: u64, lang: String) -> Result<()> {
        {
            let mut setting = lock(&self.0.setting);
            if changed <= setting.changed {
                return Ok(());
            }
            let next = Setting { on, changed, leftover: setting.leftover || on, lang };
            store::save(&self.0.file, &next)?;
            *setting = next;
        }
        (self.0.news)(News::Wrong(SETTING, None));
        *lock(&self.0.state) = State { on, changed, ..Default::default() };
        self.0.turn.send_modify(|own| *own += 1);
        (self.0.news)(News::Further);
        Ok(())
    }

    /// Tries again after it failed.
    pub fn try_again(&self) {
        self.0.turn.send_modify(|_| {});
    }

    /// What a person is now. What was said of anyone before it was last turned on or off is forgotten.
    pub fn set_person(&self, person: &Person) -> Result<()> {
        if person.changed > lock(&self.0.setting).changed { self.0.people.set(person) } else { Ok(()) }
    }

    /// These photos aren't of this person.
    pub fn not(&self, place: &str, paths: &[String], person: &str) -> Result<()> {
        self.0.people.not(self.0.photos.shots(), place, paths, person)
    }

    pub fn everyone(&self) -> Result<Arc<Everyone>> {
        if self.state().on { self.0.people.everyone(self.0.photos.shots()) } else { Ok(Arc::default()) }
    }

    /// What's known of the photos that are here. It has to read, so it's done where that may take a while.
    pub fn recognized(&self, needs: &Needs) -> Result<Recognized> {
        if *needs == Needs::default() || !self.state().on {
            return Ok(Recognized::default());
        }
        let shots = self.0.photos.shots();
        let mut own = Recognized::default();
        if needs.topics {
            own.topics =
                self.described(&shots, |all| places(&shots).into_iter().filter_map(|own| all.get(own)).flatten().map(|own| (*own.0, *own.1)).collect())?;
        }
        if let Some(words) = needs.words.as_ref().filter(|_| self.0.models.are_here()) {
            let words = self.read(words).map_err(Problem::system)?;
            for place in places(&shots) {
                let all = self.0.descriptions.all(place)?;
                own.scores.extend(all.iter().map(|(key, numbers)| (key, dot(&unit_of(numbers), &words))));
            }
        }
        if needs.people {
            own.everyone = self.0.people.everyone(shots)?;
        }
        Ok(own)
    }

    /// The numbers of these words, made as long as 1.
    fn read(&self, words: &str) -> pictures::Result<Vec<f32>> {
        let mut own = lock(&self.0.words);
        if let Some((_, known)) = own.last.iter().find(|own| own.0 == words) {
            return Ok(known.clone());
        }
        if own.reader.is_none() {
            own.reader = Some(self.0.models.reader()?);
        }
        let numbers = unit(own.reader.as_ref().expect("it was just opened").read(words)?);
        own.count += 1;
        own.last.push_front((words.into(), numbers.clone()));
        own.last.truncate(WORDS_KEPT);
        let (count, inner) = (own.count, self.0.clone());
        Handle::current().spawn(async move {
            sleep(IDLE).await;
            let mut own = lock(&inner.words);
            if own.count == count {
                own.reader = None;
            }
        });
        Ok(numbers)
    }

    /// The topics of the photos in these places that were looked at.
    fn described<R>(&self, shots: &[Shot], use_it: impl FnOnce(&mut HashMap<String, HashMap<Key, u8>>) -> R) -> io::Result<R> {
        let mut own = lock(&self.0.described);
        for place in places(shots) {
            if !own.contains_key(place) {
                let all = self.0.descriptions.all(place)?.iter().map(|(key, numbers)| (key, topics::topics_of(numbers))).collect();
                own.insert(place.into(), all);
            }
        }
        Ok(use_it(&mut own))
    }

    /// Works whenever there's something to do.
    async fn run(self) {
        let (mut turn, mut photos, mut wanted) = (self.0.turn.subscribe(), self.0.photos.news(), None);
        loop {
            turn.mark_unchanged();
            photos.mark_unchanged();
            let on = lock(&self.0.setting).on;
            // Nobody may have looked at photos here yet
            if on && !self.0.photos.is_known() {
                wanted.get_or_insert_with(|| self.0.photos.wanted());
            } else {
                wanted = None;
            }
            if let Err(error) = self.work(&mut turn).await {
                eprintln!("photos can't be recognized: {error}");
                self.tell(State { step: Step::Failed, error: Some(error.to_string()), ..self.state() });
            }
            tokio::select! {
                _ = turn.changed() => {}
                _ = photos.changed(), if on => {}
            }
        }
    }

    async fn work(&self, turn: &mut watch::Receiver<usize>) -> pictures::Result<()> {
        let (now, setting) = (*turn.borrow(), lock(&self.0.setting).clone());
        if !setting.on {
            if setting.leftover {
                self.clear().await;
            }
            return Ok(());
        }
        let own = self.clone();
        let (total, waiting) = spawn_blocking(move || own.waiting()).await??;
        // A computer without photos has no need of the models
        let ready = State { step: Step::Ready, done: total, total, error: None, ..self.state() };
        if total == 0 || waiting.is_empty() && self.0.models.are_here() {
            self.tell(ready);
            return Ok(());
        }
        if !self.0.models.are_here() {
            let told = Mutex::new(None::<Instant>);
            let news = |done| {
                let mut told = lock(&told);
                if told.is_none_or(|own| own.elapsed() >= TOLD) {
                    *told = Some(Instant::now());
                    self.tell(State { step: Step::Downloading, done, total: SIZE, error: None, ..self.state() });
                }
            };
            tokio::select! {
                went = self.0.models.get(setting.lang, news) => went?,
                // It's off, or to begin anew
                _ = turn.changed() => {
                    turn.mark_changed();
                    return Ok(());
                }
            }
        }
        let own = self.clone();
        spawn_blocking(move || own.look(waiting, total, now)).await?
    }

    /// How many photos are here, and those that weren't looked at, the last one taken first.
    fn waiting(&self) -> io::Result<(u64, Vec<Shot>)> {
        let (shots, places) = self.0.photos.shots_and_places();
        if let Some(places) = places {
            self.tidy(&shots, &places)?;
        }
        let mut waiting = self.described(&shots, |all| {
            let is_new = |own: &&Shot| all.get(&own.place).is_none_or(|all| !all.contains_key(&own.key));
            shots.iter().filter(is_new).cloned().collect::<Vec<_>>()
        })?;
        waiting.sort_by(|a, b| b.taken.cmp(&a.taken).then_with(|| (&a.place, &a.path).cmp(&(&b.place, &b.path))));
        Ok((shots.len() as u64, waiting))
    }

    /// Lets go of what was made of photos that aren't here anymore.
    fn tidy(&self, shots: &[Shot], Places { here, known }: &Places) -> io::Result<()> {
        self.0.descriptions.keep_places(known)?;
        self.0.people.keep_places(known)?;
        let mut had_gone = false;
        self.described(shots, |all| {
            all.retain(|place, _| known.contains(place));
            for place in here {
                let (keys, Some(own)) = (keys(shots, place), all.get_mut(place)) else { continue };
                if own.keys().any(|key| !keys.contains(key)) {
                    self.0.descriptions.keep(place, &keys)?;
                    self.0.people.keep(place, &keys)?;
                    own.retain(|key, _| keys.contains(key));
                    had_gone = true;
                }
            }
            Ok::<_, io::Error>(())
        })??;
        if had_gone {
            self.0.photos.say();
        }
        Ok(())
    }

    /// Looks at these, unless it's turned off meanwhile.
    fn look(&self, waiting: Vec<Shot>, total: u64, turn: usize) -> pictures::Result<()> {
        let ready = State { step: Step::Ready, done: total, total, error: None, ..self.state() };
        if waiting.is_empty() {
            self.tell(ready);
            return Ok(());
        }
        let eyes = self.0.models.eyes()?;
        let (mut told, mut told_found) = (None::<Instant>, Instant::now());
        for (nth, shot) in waiting.iter().enumerate() {
            if told.is_none_or(|own| own.elapsed() >= TOLD) {
                told = Some(Instant::now());
                let done = total - (waiting.len() - nth) as u64;
                self.tell(State { step: Step::Looking, done, ..ready.clone() });
            }
            // quiet: it was moved, deleted or unplugged meanwhile, and waits for the next time
            let file = self.0.photos.file(shot).and_then(|file| std::fs::read(file).ok());
            let seen = match file.map(|file| pictures::photo(&file)) {
                Some(Ok(photo)) => Some(eyes.look(photo)?),
                // It holds no picture, and isn't tried again until it changes
                Some(Err(_)) => Some(Seen { described: vec![0; DESCRIBED], faces: Vec::new() }),
                None => None,
            };
            if *self.0.turn.borrow() != turn {
                return Ok(());
            }
            if let Some(Seen { described, faces }) = seen {
                self.0.people.add(&shot.place, shot.key, &faces)?;
                // This comes last: with it, the photo counts as looked at
                self.0.descriptions.add(&shot.place, shot.key, [described.as_slice()].into_iter())?;
                lock(&self.0.described).entry(shot.place.clone()).or_default().insert(shot.key, topics::topics_of(&described));
            }
            if told_found.elapsed() >= FOUND {
                told_found = Instant::now();
                self.0.photos.say();
            }
        }
        self.0.photos.say();
        self.tell(ready);
        Ok(())
    }

    /// Deletes what it made and what it downloaded.
    async fn clear(&self) {
        let own = self.clone();
        let forget = move || {
            lock(&own.0.described).clear();
            *lock(&own.0.words) = Words::default();
            own.0.descriptions.clear()?;
            own.0.people.clear()
        };
        let went = async {
            spawn_blocking(forget).await.map_err(Problem::system)??;
            self.0.models.let_go().await.map_err(Problem::system)?;
            let mut setting = lock(&self.0.setting);
            // Turned on again meanwhile, there will be something to delete another time
            if !setting.on {
                let next = Setting { leftover: false, ..setting.clone() };
                store::save(&self.0.file, &next)?;
                *setting = next;
            }
            Ok::<_, Problem>(())
        };
        match went.await {
            Ok(()) => (self.0.news)(News::Wrong(REPORT, None)),
            // The next start of Drive tries again
            Err(why) => {
                (self.0.news)(News::Wrong(REPORT, Some((problem("recognitionLeftover"), why))));
                lock(&self.0.state).step = Step::Failed;
            }
        }
        self.0.photos.say();
        (self.0.news)(News::Further);
    }

    fn tell(&self, next: State) {
        let mut state = lock(&self.0.state);
        // It may have been turned off since
        if (next.on, next.changed) == (state.on, state.changed) && *state != next {
            *state = next;
            drop(state);
            (self.0.news)(News::Further);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        sync::atomic::{AtomicBool, Ordering::Relaxed},
    };

    use folders::Folder;
    use pictures::image::{DynamicImage, RgbImage};
    use tokio::{runtime::Builder, time::timeout};

    use super::*;

    /// Stands in for the models, which are too large for a test. It says how wide the photos are.
    #[derive(Clone, Default)]
    struct Small {
        here: Arc<AtomicBool>,
        breaks: Arc<AtomicBool>,
        looked: Arc<Mutex<Vec<u32>>>,
    }

    impl Models for Small {
        type Eyes = Self;

        fn are_here(&self) -> bool {
            self.here.load(Relaxed)
        }

        async fn get(&self, _: String, news: impl Fn(u64) + Send + Sync) -> pictures::Result<()> {
            news(1);
            self.here.store(true, Relaxed);
            Ok(())
        }

        async fn let_go(&self) -> pictures::Result<()> {
            self.here.store(false, Relaxed);
            Ok(())
        }

        fn eyes(&self) -> pictures::Result<Self> {
            Ok(self.clone())
        }

        fn reader(&self) -> pictures::Result<Reader> {
            Err("there's none".into())
        }
    }

    impl Eyes for Small {
        fn look(&self, photo: DynamicImage) -> pictures::Result<Seen> {
            if self.breaks.load(Relaxed) {
                return Err("out of memory".into());
            }
            lock(&self.looked).push(photo.width());
            Ok(Seen { described: vec![1; DESCRIBED], faces: Vec::new() })
        }
    }

    /// Drive while it runs, on photos in this folder.
    fn runs(home: &Path, models: &Small, does: impl AsyncFnOnce(Recognition<Small>, watch::Sender<()>)) {
        Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
            let here = HashMap::from([("drive".into(), ("Drive".into(), Arc::new(Folder::open(&home.join("drive"), Path::new("/nowhere")).unwrap())))]);
            let changed = watch::channel(()).0;
            let photos = Photos::new(home.join("photos.json"), Arc::new(here.into()), changed.subscribe());
            does(Recognition::new(home, models.clone(), photos, |_| ()), changed).await;
        });
    }

    async fn until(own: &Recognition<Small>, step: Step, done: u64) {
        let is = async {
            while own.state().step != step || own.state().done != done {
                sleep(Duration::from_millis(10)).await;
            }
        };
        timeout(Duration::from_secs(20), is).await.unwrap_or_else(|_| panic!("it's {:?}", own.state()));
    }

    #[test]
    fn each_photo_is_looked_at_once_and_one_that_cant_be_read_doesnt_stop_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let (home, models) = (dir.path(), Small::default());
        fs::create_dir(home.join("drive")).unwrap();
        let draw = |day: u32| RgbImage::new(400 + day, 400).save(home.join(format!("drive/202407{day}.png"))).unwrap();
        [11, 12, 13].into_iter().for_each(draw);
        let whole = fs::read(home.join("drive/20240712.png")).unwrap();
        fs::write(home.join("drive/20240712.png"), &whole[..whole.len() / 2]).unwrap();
        let seen = || std::mem::take(&mut *lock(&models.looked));

        runs(home, &models, async |own, _| {
            assert!(!own.state().on && !own.has_work());
            own.set(true, 5, "en".into()).unwrap();
            until(&own, Step::Ready, 3).await;
            assert_eq!(seen(), [413, 411]);
            // An older change says nothing
            own.set(false, 4, "en".into()).unwrap();
            assert!(own.state().on);
        });
        // After a start of Drive only what's new is looked at, and what failed is tried again
        runs(home, &models, async |own, changed| {
            let _someone_looks = own.0.photos.wanted();
            until(&own, Step::Ready, 3).await;
            models.breaks.store(true, Relaxed);
            draw(14);
            changed.send_replace(());
            until(&own, Step::Failed, 3).await;
            assert_eq!(own.state().error.as_deref(), Some("out of memory"));
            models.breaks.store(false, Relaxed);
            own.try_again();
            until(&own, Step::Ready, 4).await;
            assert_eq!(seen(), [414]);
            assert!(home.join("photo-descriptions").exists());

            own.set(false, 6, "en".into()).unwrap();
            until(&own, Step::Ready, 0).await;
            while own.has_work() {
                sleep(Duration::from_millis(10)).await;
            }
            assert!(!models.are_here() && fs::read_dir(home.join("photo-descriptions")).map_or(0, Iterator::count) == 0);
        });
    }
}
