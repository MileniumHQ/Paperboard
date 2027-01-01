//! Backups of what panels hold. The daemon makes them, so every panel has them in the same way, and none
//! has to know how its files get where someone wants them.
mod choices;
mod online;

use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    thread,
    time::{Duration, Instant},
};

use ::backups::{Backups, Folder, List, Maker, News, Shelf, Slice, Step, Wanted, Which, folder_of, problem};
use paper::{
    BackupAt, BackupInfo, BackupNews, BackupPlace, BackupPlaceKind, BackupStep, BackupWant, ComputerInfo, Control, Frame, FrameKind, SETTINGS,
    link::Sender,
    problem::{Problem, Result},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::{
    runtime::Handle,
    sync::mpsc::UnboundedSender,
    task::{spawn_blocking, spawn_local},
    time::sleep,
};

use self::choices::Choices;
pub use self::online::lend;
use crate::{
    group::{Far, Peers, Way, hex},
    hub::Event,
    older,
    vault::Vault,
};

/// This computer, as a place.
const OWN: &str = "local";
/// Paperboard's folder on a disk. v0.5's own.
const ON_DISK: &str = ".paperboard-ext";
/// How often a panel hears how far it is.
const NEWS: Duration = Duration::from_millis(250);
/// The system says a disk is there a moment before all of it is.
const PLUGGED: Duration = Duration::from_millis(300);
/// The lists of what's in a backup that are kept, for looking through its folders.
const LISTS: usize = 4;
/// The most of what couldn't be read that a panel hears of.
const LEFT_OUT: usize = 200;

/// Who asks for something.
pub struct Asker {
    pub conn: u64,
    pub sender: Sender,
    pub panel: String,
    pub version: String,
}

/// By who asked and the ask's number, what stops it.
type Asks = Rc<RefCell<HashMap<(u64, u32), Arc<AtomicBool>>>>;

pub struct Service {
    shop: Arc<Shop>,
    peers: Peers,
    events: UnboundedSender<Event>,
    asks: Asks,
    /// How often places were looked for. An older answer doesn't count.
    looks: u64,
    /// `None` until they were found once.
    places: Option<Vec<BackupPlace>>,
}

impl Service {
    pub fn start(home: &Path, peers: Peers, events: UnboundedSender<Event>) -> io::Result<Self> {
        let folder = home.join("backups");
        let all = folder.join(".work");
        let work = all.join("v06");
        older::restores::clear(&all, &work)?;
        ::backups::clear(&work)?;
        let shop = Shop {
            home: home.into(),
            choices: Choices::new(&folder),
            vault: Vault::new(home),
            folder,
            work,
            runtime: Handle::current(),
            open: Mutex::default(),
            lists: Mutex::default(),
            busy: Mutex::default(),
            catching_up: Mutex::default(),
        };
        let mut disks = disks::Watch::new()?;
        let news = events.clone();
        spawn_local(async move {
            loop {
                if let Err(error) = disks.next().await {
                    return eprintln!("papercrane: disks that are plugged in aren't noticed anymore: {error}");
                }
                sleep(PLUGGED).await;
                if news.send(Event::Disks).is_err() {
                    return;
                }
            }
        });
        let mut own = Self { shop: Arc::new(shop), peers, events, asks: Rc::default(), looks: 0, places: None };
        own.look();
        Ok(own)
    }

    pub fn vault(&self) -> &Vault {
        &self.shop.vault
    }

    // Where they can be kept

    /// Looks where backups can be kept now. `Event::Places` brings it.
    pub fn look(&mut self) {
        self.looks += 1;
        let (look, shop, known, events) = (self.looks, self.shop.clone(), Known::of(&self.peers), self.events.clone());
        if let Err(error) = shop.forget_gone(&known.lines) {
            eprintln!("papercrane: {error}");
        }
        spawn_local(async move {
            let known = Arc::new(known);
            let (own, there) = (shop.clone(), known.clone());
            match blocking(move || own.places(&there)).await {
                // quiet: fails only when the daemon itself is ending
                Ok(places) => drop(events.send(Event::Places(look, places.into_iter().map(|place| place.shown).collect()))),
                Err(error) => eprintln!("papercrane: can't tell where backups can be kept: {error}"),
            }
            match blocking(move || shop.catch_up(&known)).await {
                // quiet: as above
                Ok(true) => drop(events.send(Event::Disks)),
                Ok(false) => {}
                Err(error) => eprintln!("papercrane: can't get what it takes to use a place: {error}"),
            }
        });
    }

    /// True when that's what there is now.
    pub fn found(&mut self, look: u64, places: Vec<BackupPlace>) -> bool {
        let is_new = look == self.looks;
        if is_new {
            self.places = Some(places);
        }
        is_new
    }

    /// What a panel is told, once that's known.
    pub fn places_for(&self, panel: &str) -> Option<Control> {
        let places = self.places.clone()?;
        let chosen = self.shop.choices.now().map(|chosen| chosen.of(panel)).unwrap_or_else(|error| {
            // Whoever makes a backup hears it too
            eprintln!("papercrane: {error}");
            Default::default()
        });
        Some(Control::BackupPlaces { places, chosen, services: online::services() })
    }

    // What panels ask

    pub fn ask(&self, by: Asker, ask: u32, want: BackupWant, lang: String) {
        let stop = Arc::new(AtomicBool::new(false));
        self.asks.borrow_mut().insert((by.conn, ask), stop.clone());
        let (asks, peers, events) = (self.asks.clone(), self.peers.clone(), self.events.clone());
        let known = Known::of(&peers);
        let (sender, key) = (by.sender.clone(), (by.conn, ask));
        let job = Job { shop: self.shop.clone(), known, by, ask, lang: lang.clone(), stop, said: Mutex::default() };
        spawn_local(async move {
            let done = match want {
                BackupWant::Keep { target, place } => {
                    let (shop, panel) = (job.shop.clone(), job.by.panel.clone());
                    let kept = async {
                        let (place, line) = blocking(move || job.ready(&place)).await?;
                        if let Some(line) = line {
                            peers.put_location(&line).map_err(Problem::system)?;
                        }
                        shop.choices.choose(&panel, target, place)
                    };
                    // quiet: fails only when the daemon itself is ending
                    kept.await.inspect(|()| drop(events.send(Event::Disks))).map(|()| done())
                }
                BackupWant::Add { .. } | BackupWant::Forget { .. } if job.by.panel != SETTINGS => Err(problem("cannotBe")),
                BackupWant::Add { place } => {
                    let shop = job.shop.clone();
                    match blocking(move || job.add(place)).await {
                        Ok(added) => {
                            let went = shop.hold(&added).and_then(|()| peers.put_location(&added.line).map_err(Problem::system));
                            let (lang, said) = (lang.clone(), went.clone());
                            blocking(move || {
                                added.tell(&said, &lang);
                                Ok(())
                            })
                            .await
                            .and(went)
                            .map(|()| done())
                        }
                        Err(problem) => Err(problem),
                    }
                }
                BackupWant::Forget { place } => peers.forget_location(&place).map(|()| done()).map_err(Problem::system),
                want => blocking(move || job.run(want)).await,
            };
            asks.borrow_mut().remove(&key);
            say(&sender, ask, done.unwrap_or_else(|problem| BackupNews::Failed { why: problem.say(&lang), away: problem.key == "away" }));
        });
    }

    pub fn stop(&self, conn: u64, ask: u32) {
        if let Some(stop) = self.asks.borrow().get(&(conn, ask)) {
            stop.store(true, Relaxed);
        }
    }

    /// Whoever asked is gone.
    pub fn stop_all(&self, conn: u64) {
        self.asks.borrow().iter().filter(|((by, _), _)| *by == conn).for_each(|(_, stop)| stop.store(true, Relaxed));
    }

    /// Stops all work. Until it has, the connections of the panels that asked for it stay open.
    pub fn end(&self) {
        self.asks.borrow().values().for_each(|stop| stop.store(true, Relaxed));
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        self.end();
    }
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    spawn_blocking(work).await.unwrap_or_else(|error| Err(Problem::system(error)))
}

fn say(to: &Sender, ask: u32, news: BackupNews) {
    to.send(Frame::json(FrameKind::Control, 0, &Control::Backup { ask, news }));
}

fn done() -> BackupNews {
    BackupNews::Done { backup: None, left_out: Vec::new(), files: Vec::new(), data: Value::Null }
}

fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the group of computers says, at the time something was asked.
struct Known {
    own: ComputerInfo,
    /// The others, and how those that are there are reached.
    others: Vec<(ComputerInfo, Option<Way>)>,
    lines: Vec<Line>,
}

impl Known {
    fn of(peers: &Peers) -> Self {
        let mut lines: Vec<Line> = peers.locations().into_iter().filter_map(|line| serde_json::from_value(line).ok()).collect();
        lines.sort_by_key(|line| line.label.to_lowercase());
        let mut ways = peers.ways();
        let others = peers.others().into_iter().map(|other| (ways.remove(&other.id).filter(|_| other.online && other.trouble.is_none()), other));
        Self { own: peers.own(), others: others.map(|(way, other)| (other, way)).collect(), lines }
    }
}

/// A place that someone added, as every computer knows it.
#[derive(Clone, Serialize, Deserialize)]
struct Line {
    id: String,
    label: String,
    /// Another one whenever what it takes to use the place is.
    rev: String,
    kind: String,
    /// Of a disk.
    #[serde(skip_serializing_if = "Option::is_none")]
    device: Option<Device>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    /// The one that uses it.
    computer: String,
    drive_id: String,
}

struct Place {
    shown: BackupPlace,
    /// Where its files are, while it's there.
    at: Option<At>,
    line: Option<Line>,
}

#[derive(Clone, PartialEq)]
enum At {
    Own,
    /// Where it's mounted, and what it says it is once something was kept there.
    Disk(PathBuf, Option<String>),
    Computer(Way),
    /// What it's known by now, too.
    Online(::online::Place, String),
}

impl Place {
    fn away(&self) -> Problem {
        problem(if self.shown.kind == BackupPlaceKind::Service { "notGiven" } else { "away" }).of(&self.shown.name)
    }
}

/// A backup, and the place it's at.
type Found = (String, Which);
/// Locks, by place and folder.
type Busy = HashMap<(String, String), Arc<Mutex<()>>>;

/// What the threads that do the work share.
struct Shop {
    home: PathBuf,
    choices: Choices,
    vault: Vault,
    folder: PathBuf,
    work: PathBuf,
    runtime: Handle,
    /// By place, and where that was.
    open: Mutex<HashMap<String, (At, Arc<Backups>)>>,
    lists: Mutex<VecDeque<(Found, Arc<List>)>>,
    /// One is made or removed at a time in each.
    busy: Mutex<Busy>,
    catching_up: Mutex<()>,
}

impl Shop {
    fn places(&self, known: &Known) -> Result<Vec<Place>> {
        let ComputerInfo { id: computer, name, icon, .. } = known.own.clone();
        let shown = BackupPlace { id: OWN.into(), name, icon, kind: BackupPlaceKind::Own, here: true, ..Default::default() };
        let mut places = vec![Place { shown, at: Some(At::Own), line: None }];
        places.extend(known.others.iter().map(|(other, way)| {
            let (id, name, icon) = (other.id.clone(), other.name.clone(), other.icon.clone());
            let shown = BackupPlace { id, name, icon, kind: BackupPlaceKind::Computer, here: way.is_some(), ..Default::default() };
            Place { shown, at: way.clone().map(At::Computer), line: None }
        }));
        let disk = |id: &str, name: &str, here| {
            let (id, name, icon) = (id.into(), name.into(), "usb".into());
            BackupPlace { id, name, icon, kind: BackupPlaceKind::Disk, here, ..Default::default() }
        };
        for plugged in disks::all()? {
            let drive = drive_at(&plugged.root)?;
            let line = known.lines.iter().find(|line| drive.is_some() && line.device.as_ref().map(|device| &device.drive_id) == drive.as_ref()).cloned();
            let (id, name) = line.as_ref().map_or((&plugged.id, &plugged.name), |line| (&line.id, &line.label));
            places.push(Place { shown: disk(id, name, true), at: Some(At::Disk(plugged.root, drive)), line });
        }
        for line in &known.lines {
            let is_ours = line.device.as_ref().is_some_and(|device| device.computer == computer);
            if is_ours && !places.iter().any(|place| place.shown.id == line.id) {
                places.push(Place { shown: disk(&line.id, &line.label, false), at: None, line: Some(line.clone()) });
            }
        }
        // Why it can't be read is said to whoever makes a backup
        let held = self.choices.now().map(|chosen| chosen.held).unwrap_or_default();
        places.extend(known.lines.iter().filter_map(|line| {
            let at = online::at(line)?;
            let (id, name, service, here) = (line.id.clone(), line.label.clone(), line.kind.clone(), held.get(&line.id) == Some(&line.rev));
            let shown = BackupPlace { id, name, icon: "cloud".into(), kind: BackupPlaceKind::Service, here, service, at: at.at() };
            Some(Place { shown, at: here.then(|| At::Online(at, line.rev.clone())), line: Some(line.clone()) })
        }));
        Ok(places)
    }

    fn backups(&self, place: &Place) -> Result<Arc<Backups>> {
        let at = place.at.clone().ok_or_else(|| place.away())?;
        let mut open = locked(&self.open);
        if let Some((_, own)) = open.get(&place.shown.id).filter(|(was, _)| *was == at) {
            return Ok(own.clone());
        }
        let shelf: Box<dyn Shelf> = match at.clone() {
            At::Own => Box::new(Folder(self.folder.join("panels"))),
            At::Disk(root, drive) => {
                let drive = drive.ok_or_else(Problem::gone)?;
                Box::new(OnDisk { files: Folder(root.join(ON_DISK).join("backups")), root, drive, away: place.away() })
            }
            At::Computer(way) => Box::new(Far::new(way, place.shown.name.clone(), self.runtime.clone())),
            At::Online(at, _) => self.open_online(&place.shown.id, &place.shown.name, &at)?,
        };
        let made = Arc::new(Backups::new(shelf, self.work.clone()));
        open.insert(place.shown.id.clone(), (at, made.clone()));
        Ok(made)
    }

    fn busy(&self, place: &str, folder: String) -> Arc<Mutex<()>> {
        locked(&self.busy).entry((place.into(), folder)).or_default().clone()
    }
}

/// What the system says of a disk that's gone.
#[cfg(unix)]
const PULLED_OUT: [i32; 3] = [libc::EIO, libc::ENXIO, libc::ENODEV];
#[cfg(windows)]
const PULLED_OUT: [i32; 4] = {
    use windows_sys::Win32::Foundation::{ERROR_DEVICE_NOT_CONNECTED, ERROR_IO_DEVICE, ERROR_NO_SUCH_DEVICE, ERROR_NOT_READY};
    [ERROR_DEVICE_NOT_CONNECTED as i32, ERROR_IO_DEVICE as i32, ERROR_NO_SUCH_DEVICE as i32, ERROR_NOT_READY as i32]
};

/// What the disk mounted here was given to be known by. `None` when it wasn't, or when there's none.
fn drive_at(root: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(root.join(ON_DISK).join("id")) {
        Ok(id) => Ok(Some(id.trim().to_string()).filter(|id| id.len() == 32 && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))),
        // Someone else's says nothing here, and neither does one that's being pulled out
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::PermissionDenied) => Ok(None),
        Err(error) if error.raw_os_error().is_some_and(|code| PULLED_OUT.contains(&code)) => Ok(None),
        Err(error) => Err(error),
    }
}

fn random<const N: usize>() -> Result<String> {
    let mut random = [0; N];
    getrandom::fill(&mut random).map_err(Problem::system)?;
    Ok(hex(&random))
}

/// A folder on a disk that can be pulled out at any time. The folder it was mounted at may stay behind, and
/// nothing must ever be put there.
struct OnDisk {
    files: Folder,
    root: PathBuf,
    drive: String,
    away: Problem,
}

impl OnDisk {
    fn is_here(&self) -> bool {
        matches!(drive_at(&self.root), Ok(Some(id)) if id == self.drive)
    }

    fn there<T>(&self, does: impl FnOnce(&Folder) -> Result<T>) -> Result<T> {
        if !self.is_here() {
            return Err(self.away.clone());
        }
        does(&self.files).map_err(|error| if error.key == "stopped" || self.is_here() { error } else { self.away.clone() })
    }
}

impl Shelf for OnDisk {
    fn list(&self, start: &str) -> Result<Vec<(String, u64)>> {
        self.there(|files| files.list(start))
    }

    fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()> {
        self.there(|files| files.put(name, from, went))
    }

    fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
        self.there(|files| files.get(name, into, most, went))
    }

    fn remove(&self, name: &str) -> Result<()> {
        self.there(|files| files.remove(name))
    }

    fn free(&self) -> Result<Option<u64>> {
        self.there(Folder::free)
    }
}

/// One thing that a panel asked for, on a thread of its own.
struct Job {
    shop: Arc<Shop>,
    known: Known,
    by: Asker,
    ask: u32,
    lang: String,
    stop: Arc<AtomicBool>,
    said: Mutex<Option<(BackupStep, Instant)>>,
}

impl Job {
    fn run(&self, want: BackupWant) -> Result<BackupNews> {
        match want {
            BackupWant::List { target } => self.list(target.as_deref()),
            BackupWant::Look { at, folder } => self.look(&at, &folder),
            BackupWant::Bring { at, paths, into } => self.bring(&at, &paths, Path::new(&into)),
            BackupWant::Remove { at } => {
                let (place, which) = self.find(&at)?;
                let busy = self.shop.busy(&at.place, which.folder.clone());
                let _busy = locked(&busy);
                self.shop.backups(&place)?.remove(&which)?;
                Ok(done())
            }
            BackupWant::Room { place } => {
                let place = self.place(&place)?.ok_or_else(Problem::gone)?;
                // Nothing was ever kept there
                let (used, free) = match &place.at {
                    Some(At::Disk(root, None)) => (0, Folder(root.clone()).free()?),
                    _ => self.shop.backups(&place)?.room()?,
                };
                say(&self.by.sender, self.ask, BackupNews::Room { used, free });
                Ok(done())
            }
            want => self.make(want),
        }
    }

    fn go_on(&self) -> Result<()> {
        if self.stop.load(Relaxed) { Err(problem("stopped")) } else { Ok(()) }
    }

    fn step(&self, step: Step, done: u64, of: u64) -> Result<()> {
        self.go_on()?;
        let step = match step {
            Step::Looking => BackupStep::Looking,
            Step::Packing => BackupStep::Packing,
            Step::Copied => {
                say(&self.by.sender, self.ask, BackupNews::Copied);
                return Ok(());
            }
            Step::Saving => BackupStep::Saving,
            Step::Loading => BackupStep::Loading,
        };
        let mut said = locked(&self.said);
        if !said.is_some_and(|(own, at)| own == step && at.elapsed() < NEWS) {
            *said = Some((step, Instant::now()));
            say(&self.by.sender, self.ask, BackupNews::Going { step, done, of });
        }
        Ok(())
    }

    fn place(&self, id: &str) -> Result<Option<Place>> {
        Ok(self.shop.places(&self.known)?.into_iter().find(|place| place.shown.id == id))
    }

    fn find(&self, at: &BackupAt) -> Result<(Place, Which)> {
        let place = self.place(&at.place)?.ok_or_else(Problem::gone)?;
        let which = Which::new(&self.by.panel, at.target.as_deref(), &at.id).ok_or_else(Problem::gone)?;
        Ok((place, which))
    }

    fn make(&self, want: BackupWant) -> Result<BackupNews> {
        let BackupWant::Make { target, name, label, root, paths, mut exclude, mut skip, whole, data } = want else { return Err(problem("cannotBe")) };
        let chosen = self.shop.choices.now()?.of(&self.by.panel);
        let chosen = target.as_deref().and_then(|target| chosen.get(target)).or_else(|| chosen.get(""));
        let place = match chosen {
            Some(chosen) => self.place(chosen)?,
            None => None,
        };
        let place = place.ok_or_else(|| problem("noPlace"))?;
        let backups = self.shop.backups(&place)?;

        let elsewhere = root.is_some();
        let root = root.map_or_else(|| self.shop.home.join("files").join(&self.by.panel), PathBuf::from);
        if let Ok(inside) = self.shop.home.canonicalize()?.strip_prefix(root.canonicalize()?) {
            // Backups would hold earlier ones, and what only this computer should have
            let own: Vec<_> = inside.iter().map(|name| name.to_string_lossy()).collect();
            exclude.push(own.join("/"));
        }
        skip.push(ON_DISK.into());
        let computer = Maker { id: self.known.own.id.clone(), name: self.known.own.name.clone() };
        let (panel, version) = (self.by.panel.clone(), Some(self.by.version.clone()));
        let busy = self.shop.busy(&place.shown.id, folder_of(&panel, target.as_deref()));
        let _busy = locked(&busy);
        let wanted = Wanted { panel, version, target, name, label, root, elsewhere, paths, exclude, skip, whole, data, computer };
        let (record, mut left_out) = backups.make(&wanted, &mut |step, done, of| self.step(step, done, of))?;
        left_out.truncate(LEFT_OUT);
        Ok(BackupNews::Done { backup: Some(Box::new((&record).into())), left_out, files: Vec::new(), data: Value::Null })
    }

    fn list(&self, target: Option<&str>) -> Result<BackupNews> {
        let start = match target {
            Some(_) => folder_of(&self.by.panel, target),
            None => folder_of(&self.by.panel, None).split('/').next().unwrap_or_default().into(),
        };
        let places = self.shop.places(&self.known)?;
        let look = |place: &Place| {
            // Nothing was ever kept there
            if matches!(place.at, Some(At::Disk(_, None))) {
                return;
            }
            let all = self.shop.backups(place).and_then(|backups| backups.all(&format!("{start}/")));
            let (backups, why) = match all {
                Ok(all) => {
                    let mut backups: Vec<BackupInfo> = all.records.iter().map(Into::into).chain(all.damaged.iter().map(Which::info)).collect();
                    backups.sort_by(|a, b| (b.made, &b.id).cmp(&(a.made, &a.id)));
                    (backups, None)
                }
                Err(problem) => (Vec::new(), Some(problem.say(&self.lang))),
            };
            say(&self.by.sender, self.ask, BackupNews::Listed { place: place.shown.id.clone(), backups, why });
        };
        thread::scope(|scope| places.iter().for_each(|place| drop(scope.spawn(move || look(place)))));
        Ok(done())
    }

    fn look(&self, at: &BackupAt, folder: &str) -> Result<BackupNews> {
        let (place, which) = self.find(at)?;
        let key = (at.place.clone(), which);
        let known = locked(&self.shop.lists).iter().find(|(own, _)| *own == key).map(|(_, list)| list.clone());
        let list = match known {
            Some(list) => list,
            None => {
                let backups = self.shop.backups(&place)?;
                let list = Arc::new(backups.list(&backups.find(&key.1)?, &mut |step, done, of| self.step(step, done, of))?);
                let mut lists = locked(&self.shop.lists);
                lists.push_back((key, list.clone()));
                if lists.len() > LISTS {
                    lists.pop_front();
                }
                list
            }
        };
        let files = list.folder(folder).ok_or_else(Problem::gone)?;
        Ok(BackupNews::Done { backup: None, left_out: Vec::new(), files, data: Value::Null })
    }

    fn bring(&self, at: &BackupAt, paths: &[String], into: &Path) -> Result<BackupNews> {
        let (place, which) = self.find(at)?;
        let backups = self.shop.backups(&place)?;
        let record = backups.find(&which)?;
        fs::create_dir(into)?;
        let brought = backups.bring(&record, (!paths.is_empty()).then_some(paths), into, &mut |step, done, of| self.step(step, done, of));
        let data = brought.inspect_err(|_| {
            if let Err(error) = fs::remove_dir_all(into) {
                eprintln!("papercrane: {} holds part of a backup and can't be removed: {error}", into.display());
            }
        })?;
        Ok(BackupNews::Done { backup: Some(Box::new((&record).into())), left_out: Vec::new(), files: Vec::new(), data })
    }

    /// Makes sure that backups can be kept at a place. Returns its ID from now on, and what the other
    /// computers have to know of it.
    fn ready(&self, id: &str) -> Result<(String, Option<Line>)> {
        let place = self.place(id)?.ok_or_else(Problem::gone)?;
        let Some(At::Disk(root, drive)) = &place.at else { return Ok((id.into(), None)) };
        let computer = self.known.own.id.clone();
        if place.line.as_ref().and_then(|line| line.device.as_ref()).is_some_and(|device| device.computer == computer) {
            return Ok((id.into(), None));
        }
        let drive_id = match drive.clone() {
            Some(drive) => drive,
            None => mark(root)?,
        };
        let device = Some(Device { computer, drive_id });
        let line = match place.line {
            // It was in another computer until now
            Some(line) => Line { device, rev: random::<8>()?, ..line },
            None => Line {
                id: format!("d-{}", random::<6>()?),
                label: label(place.shown.name),
                rev: random::<8>()?,
                kind: "device".into(),
                device,
                rest: Map::new(),
            },
        };
        Ok((line.id.clone(), Some(line)))
    }
}

/// As much of a name as v0.5 takes.
fn label(mut name: String) -> String {
    while name.encode_utf16().count() > 60 {
        name.pop();
    }
    name
}

/// Gives a disk something to be known by, wherever it's plugged in.
fn mark(root: &Path) -> Result<String> {
    let (folder, id) = (root.join(ON_DISK), random::<16>()?);
    fs::create_dir_all(&folder)?;
    let made = folder.join("id.part");
    let mut file = fs::File::create(&made)?;
    file.write_all(id.as_bytes())?;
    file.sync_all()?;
    fs::rename(made, folder.join("id"))?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::{Folder, ON_DISK, OnDisk, Shelf, Slice, drive_at, label, mark, problem};

    #[test]
    fn nothing_is_put_where_a_disk_was() {
        let disk = tempfile::tempdir().unwrap();
        let root = disk.path().to_path_buf();
        assert_eq!(drive_at(&root).unwrap(), None);
        let drive = mark(&root).unwrap();
        assert_eq!(drive_at(&root).unwrap(), Some(drive.clone()));
        let away = problem("away").of("My Stick");
        let shelf = OnDisk { files: Folder(root.join(ON_DISK).join("backups")), root: root.clone(), drive, away: away.clone() };
        let file = root.join("a file");
        std::fs::write(&file, "text").unwrap();
        let from = Slice::all(&file).unwrap();
        shelf.put("panel/_panel/one", &from, &mut |_| Ok(())).unwrap();
        assert_eq!(shelf.list("").unwrap(), [("panel/_panel/one".to_string(), 4)]);

        // It's pulled out, and the folder it was mounted at is still there. Then another is plugged in there
        std::fs::remove_dir_all(root.join(ON_DISK)).unwrap();
        for _ in 0..2 {
            assert_eq!(shelf.put("panel/_panel/two", &from, &mut |_| Ok(())), Err(away.clone()));
            assert_eq!(shelf.list(""), Err(away.clone()));
            assert!(!root.join(ON_DISK).join("backups").exists());
            mark(&root).unwrap();
        }
    }

    #[test]
    fn a_disks_name_fits_what_v05_takes() {
        assert_eq!(label("🦊".repeat(40)), "🦊".repeat(30));
    }
}
