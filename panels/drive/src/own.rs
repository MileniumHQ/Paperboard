//! The places of this computer, and what's done in them.
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, PoisonError, atomic::Ordering::Relaxed},
    time::{Duration, Instant},
};

use disks::{Disk, Stays};
use folders::{
    AGAIN, Bring, Brought, Folder, Follow, From, Going, listing, outermost, random, shown, split, sweep_all,
    sync::{Group, Running as Syncing, Status, Synced, Troubles},
    zip,
};
use paper::{
    BackupPlace, FileBadge, FileInfo, FileKind, FileRow, PaperRole,
    everywhere::key,
    files::{Fetcher, Source, Why},
    panel::{Panel, Reports},
    store,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::{
    io::AsyncWriteExt,
    sync::{mpsc, watch},
    task::{JoinHandle, spawn_blocking},
    time::{interval, sleep, timeout},
};

use crate::{
    WORDS,
    blocks::Step,
    found::{Found, Here, Titles, has, searching, way, words},
    guard::{self, Guard, GuardNews, guards},
    host,
    kept::{Kept, Noted, follows},
    past::{self, Past},
    photos::{AlbumInfo, Marked, Photos, Sum, Which},
    problem::{Problem, Result, problem},
    recognize::{self, Needs, Packaged, Recognition},
    saved::Saved,
    small::{self, Shape, Small},
    watch::{Became, Told, Watch},
    words::{
        self, BACKED, COMPUTERS, COVER, Change, DRAWN, Effect, FACE, FACTS, FILE, FOLDERS, Few, GUARDED, Guarded, HOST, Job, Kind, LIST, Left, Look, OLD, OWN,
        OnDisk, PHOTOS, Place, Pulled, RECENT, SEARCH, SMALL, SQUARE, STARRED, SYNC, Seen, State, Sync, TREE, To, WAS, WAS_ZIP, What, ZIP,
    },
};

/// How often windows hear how far something is.
const NEWS: Duration = Duration::from_millis(250);
/// How often the linked folders are looked for, and how full the disks are. Disks say when they come and go.
const LOOK: Duration = Duration::from_secs(10);
/// What photos show is looked for once nobody typed for this long.
const TYPED: Duration = Duration::from_millis(300);
/// Photos say themselves when they're different.
const HARDLY: Duration = Duration::from_secs(60 * 60);
/// How often what's been in the trash for too long is let go.
const TIDY: Duration = Duration::from_secs(60 * 60);

type Work = Box<dyn FnOnce(&Folder) -> Result<Value> + Send>;

/// Says how something that was asked for went.
pub type Ticket = u64;

pub enum News {
    /// Something was done, with its answer.
    Did(Ticket, Result<Value, Why>),
    Job(u64, JobNews),
    /// A folder that was asked for can be linked, and is there.
    Link(Ticket, String, Option<String>, Result<PathBuf, Why>),
    /// This place was ejected, or why it stays.
    Ejected(Ticket, String, Result<(), Why>),
    Looked(HashMap<String, Looked>, Vec<Disk>),
    /// Recognizing what's in photos is further.
    Recognizing,
    /// How something is now that's followed.
    Seen(Look, Seen),
    /// Why this folder can't be linked, or nothing, for `Look::Linkable`.
    Linkable(Look, String),
    Guard(GuardNews),
    /// It's known now what has to be done for this, such as all that was in a folder of a backup.
    Next(Ticket, Box<Change>),
    /// What became of files in this place.
    Files(String, Told),
    /// How syncing this place goes, and what can't be synced.
    Synced(String, Status, Troubles),
    Tick,
}

/// What happens here that scripts can hear of: an event of Drive's, and its values.
pub type Happened = (&'static str, Value);

pub enum JobNews {
    Going,
    Ended(Result<Brought, Why>),
}

/// How a place is now. Its folder is `None` when it isn't there.
pub struct Looked {
    folder: Option<Arc<Folder>>,
    trashed: bool,
    free: Option<u64>,
    total: Option<u64>,
    volume: Option<u64>,
}

/// Where a place is.
struct Spot {
    id: String,
    kind: Kind,
    name: String,
    icon: Option<String>,
    root: PathBuf,
}

/// A linked folder, as v0.5 keeps it.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Linked {
    id: String,
    path: PathBuf,
    /// v0.5 doesn't have it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    /// By which ID it's synced.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sync: Option<String>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

struct Running {
    shown: Job,
    going: Arc<Going>,
    task: JoinHandle<()>,
    /// Of whoever waits for it.
    ticket: Ticket,
}

pub struct Own {
    /// Paperboard's.
    home: PathBuf,
    /// Drive's own files.
    root: PathBuf,
    /// Where it's kept which folders are linked.
    kept: PathBuf,
    linked: Vec<Linked>,
    trouble: Option<String>,
    disks: Vec<Disk>,
    /// The disks that are being ejected.
    leaving: HashSet<String>,
    pulled: Pulled,
    found: HashMap<String, Looked>,
    /// Those that are here, for lists of files from all of them.
    here: Here,
    pub recent: Arc<Kept>,
    pub noted: Noted,
    /// What the albums are called.
    albums: Arc<Saved<AlbumInfo>>,
    /// It's looking now, and whether it should again right after.
    looking: Option<bool>,
    jobs: Vec<Running>,
    /// When the trash was last looked through.
    tidied: Option<Instant>,
    last_job: u64,
    /// Drive changed something itself, so whoever lists a folder reads it again.
    changed: watch::Sender<()>,
    news: mpsc::UnboundedSender<News>,
    pub fetcher: Fetcher,
    reports: Reports,
    small: Small,
    photos: Photos,
    recognition: Recognition,
    /// What someone looks at that's found out again whenever it's different: photos, and what widgets show.
    followed: HashMap<Look, (Following, Option<Seen>)>,
    /// Whether the folders can be linked that someone looks at for that, once it's known.
    linkable: HashMap<Look, Option<String>>,
    pub guard: Guard,
    pub past: Past,
    watches: HashMap<String, Watch>,
    /// By place. One whose list can't be read isn't synced.
    synced: HashMap<String, (Option<Syncing>, Status)>,
    /// What's known of each synced folder is in here.
    lists: PathBuf,
    group: Group,
    pub happened: Vec<Happened>,
    /// Zips that were made for blocks.
    pub given: PathBuf,
    /// Where backups can be kept, and where they are.
    keeps: Vec<BackupPlace>,
    kept_at: BTreeMap<String, String>,
}

/// A number for the disk it's on.
#[cfg(unix)]
fn volume_of(root: &Path) -> Option<u64> {
    std::fs::metadata(root).ok().map(|about| std::os::unix::fs::MetadataExt::dev(&about))
}

/// The same for its drive's letter.
#[cfg(windows)]
fn volume_of(root: &Path) -> Option<u64> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut number = DefaultHasher::new();
    root.canonicalize().ok()?.components().next()?.hash(&mut number);
    Some(number.finish())
}

fn place_of(disk: &Disk) -> String {
    format!("disk:{}", disk.id)
}

/// Why a disk stays, as a problem.
fn stays(why: Stays) -> Problem {
    match why {
        Stays::Busy => problem("diskBusy"),
        Stays::NotOne => problem("notEjectable"),
        Stays::NoTool => problem("noEjecting"),
        Stays::Said(error) => Problem::system(error),
    }
}

/// What's kept of files, beside them.
#[derive(Clone)]
struct Marks {
    stars: Arc<Kept>,
    guarded: Arc<Saved<Guarded>>,
    /// What the badge of one with a star is called. Nothing where all of them have one.
    star: Option<String>,
    /// What the badge of a folder that's backed up is called, and of one whose last backup failed.
    badges: [String; 2],
    /// What Paperboard's own folder is called.
    data: String,
}

/// Goes on until nobody has it anymore.
struct Following(JoinHandle<()>);

impl Drop for Following {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn marked(noted: &Noted, recognition: &Recognition, needs: &Needs) -> Result<Marked> {
    Ok(Marked { starred: noted.stars.all()?, albums: noted.albums.all()?, recognized: recognition.recognized(needs)? })
}

/// Adds what only Drive knows of these. They're from one place, or have theirs in their path.
fn dress(rows: &mut [FileRow], place: &str, marks: &Marks) {
    // quiet: Starred and Backups say why they can't be read
    let guarded = marks.guarded.all().unwrap_or_default();
    // quiet: the same
    let starred: HashSet<String> =
        marks.stars.all().unwrap_or_default().into_iter().filter(|own| own.trash.is_none()).map(|own| key(&own.place, &own.path)).collect();
    for row in rows {
        let path = if place.is_empty() { row.path.clone() } else { key(place, &row.path) };
        // Photos are shown as squares, by their path
        if row.when.is_none() && row.size.is_some_and(|size| small::has(row.name(), size)) {
            row.picture = format!("{SMALL}/{path}");
        }
        if small::is_rare(row.name()) {
            row.drawn = format!("{DRAWN}/{path}");
        }
        let (at, inside) = path.split_once('/').unwrap_or((&path, ""));
        if guards(&guarded, at, inside).is_some() {
            row.tags.push(GUARDED.into());
        }
        if starred.contains(&path) {
            row.tags.push(STARRED.into());
            row.badge = marks.star.clone().map(|label| FileBadge { icon: "star".into(), label, tone: Some(PaperRole::Warning) });
        }
        // The only one that's there but can't be opened
        if row.disabled {
            row.name = Some(marks.data.clone());
        }
        let Some(own) = guarded.iter().find(|own| !own.stopped && own.place == at && own.path == inside) else { continue };
        row.tags.push(BACKED.into());
        // There's room for one, and this one says whether the folder is safe
        if !place.is_empty() {
            let [label, bad] = &marks.badges;
            row.badge = Some(match own.failed() {
                Some(_) => FileBadge { icon: "gpp_maybe".into(), label: bad.clone(), tone: Some(PaperRole::Danger) },
                None => FileBadge { icon: "shield".into(), label: label.clone(), tone: None },
            });
        }
    }
}

fn file_event(kind: Kind, root: &Path, became: Became, path: &str) -> Happened {
    let event = match became {
        Became::Added => "file-added",
        Became::Changed => "file-changed",
        Became::Removed => "file-removed",
    };
    let full = path.split('/').fold(root.to_path_buf(), |full, part| full.join(part));
    let mut values = json!({ "file": shown(&full), "name": split(path).1, "place": shown(root) });
    // One that's still among Drive's own files can be used by the other blocks
    if kind == Kind::Own && became != Became::Removed {
        values["item"] = path.into();
    }
    (event, values)
}

/// It isn't among the places yet.
fn is_new(path: &Path, disks: &[Disk], linked: &[Linked]) -> Result<()> {
    if let Some(disk) = disks.iter().find(|disk| disk.root == path) {
        return Err(problem("isDisk").of(&disk.name));
    }
    if linked.iter().any(|own| own.path == path) {
        return Err(problem("isLinked").of(name_of(path)));
    }
    Ok(())
}

/// Fails when the folder at `path` can't be synced by this ID too: a file is only in one.
fn may_sync(path: &Path, sync: Option<&str>, linked: &[Linked]) -> Result<()> {
    for own in linked.iter().filter(|own| own.sync.is_some()) {
        if own.path == path || sync.is_some() && own.sync.as_deref() == sync {
            return Err(problem("isSynced").of(name_of(&own.path)));
        }
        if own.path.starts_with(path) || path.starts_with(&own.path) {
            return Err(problem("syncedAround").with("name", name_of(path)).with("other", name_of(&own.path)));
        }
    }
    Ok(())
}

fn name_of(root: &Path) -> String {
    root.file_name().map_or_else(|| shown(root), |name| name.to_string_lossy().into_owned())
}

impl Own {
    pub fn load(panel: &Panel, news: mpsc::UnboundedSender<News>) -> std::io::Result<Self> {
        let data = Panel::data();
        let root = data.join("files");
        std::fs::create_dir_all(&root)?;
        // Its data is in `files/<panel>`
        let home = data.ancestors().nth(2).unwrap_or(&data).to_path_buf();
        let kept = data.join("places.json");
        let (linked, trouble) = match store::load::<Value>(&kept) {
            Ok(saved) => match saved.map(|saved| serde_json::from_value::<Vec<Linked>>(saved["folders"].clone())).transpose() {
                Ok(linked) => (linked.unwrap_or_default(), None),
                Err(error) => (Vec::new(), Some(error.to_string())),
            },
            Err(error) => (Vec::new(), Some(format!("{error:#}"))),
        };
        let (guard_news, here, changed) = (news.clone(), Here::default(), watch::channel(()).0);
        let photos = Photos::new(data.join("photos.json"), here.clone(), changed.subscribe());
        let recognizing = news.clone();
        let reports = panel.reports();
        let heard = move |own| match own {
            // quiet: the panel is ending
            recognize::News::Further => drop(recognizing.send(News::Recognizing)),
            recognize::News::Wrong(key, Some((title, why))) => reports.wrong(key, &title, &why),
            recognize::News::Wrong(key, None) => reports.fixed(key),
        };
        let recognition = Recognition::new(&data, Packaged(panel.packages()), photos.clone(), heard);
        let own = Self {
            home,
            root,
            kept,
            linked,
            trouble,
            disks: Vec::new(),
            leaving: HashSet::new(),
            pulled: Pulled::default(),
            found: HashMap::new(),
            photos,
            here,
            recent: Arc::new(Kept::or_none(data.join("recents.json"))),
            noted: Noted {
                stars: Arc::new(Kept::new(data.join("starred.json"))),
                albums: Arc::new(Kept::new(data.join("album-photos.json"))),
                nots: recognition.nots(),
            },
            recognition,
            albums: Arc::new(Saved::new(data.join("albums.json"))),
            followed: HashMap::new(),
            linkable: HashMap::new(),
            looking: None,
            jobs: Vec::new(),
            tidied: None,
            last_job: 0,
            changed,
            news,
            fetcher: panel.fetcher(),
            reports: panel.reports(),
            small: Small::new(data.join("small")),
            guard: Guard::new(Saved::new(data.join("protected.json")), panel, guard_news),
            past: Past::new(data.join("was"), panel.backups())?,
            watches: HashMap::new(),
            synced: HashMap::new(),
            lists: data.join("synced"),
            group: Group::default(),
            happened: Vec::new(),
            given: data.join("given"),
            keeps: Vec::new(),
            kept_at: BTreeMap::new(),
        };
        let root = own.root.clone();
        spawn_blocking(move || sweep_all(&root));
        let news = own.news.clone();
        let mut watch = disks::Watch::new()?;
        tokio::spawn(async move {
            let mut tick = interval(LOOK);
            while news.send(News::Tick).is_ok() {
                tokio::select! {
                    _ = tick.tick() => {}
                    // quiet: what it says is only that it's time to look
                    _ = watch.next() => {}
                }
            }
        });
        Ok(own)
    }

    fn spots(&self) -> Vec<Spot> {
        let own = Spot { id: OWN.into(), kind: Kind::Own, name: name_of(&self.root), icon: None, root: self.root.clone() };
        let disks = self.disks.iter().map(|disk| Spot { id: place_of(disk), kind: Kind::Disk, name: disk.name.clone(), icon: None, root: disk.root.clone() });
        let linked = self.linked.iter().map(|own| Spot {
            id: own.id.clone(),
            kind: Kind::Folder,
            name: name_of(&own.path),
            icon: own.icon.clone(),
            root: own.path.clone(),
        });
        [own].into_iter().chain(disks).chain(linked).collect()
    }

    /// Looks which places are there, and how full they are. Once at a time, so that what's found last is newest.
    fn look(&mut self) {
        if let Some(again) = &mut self.looking {
            *again = true;
            return;
        }
        self.looking = Some(false);
        let tidy = self.tidied.is_none_or(|last| last.elapsed() >= TIDY);
        if tidy {
            self.tidied = Some(Instant::now());
        }
        let roots: Vec<_> = self.spots().into_iter().filter(|own| own.kind != Kind::Disk).map(|own| (own.id, own.root)).collect();
        let (known, home, news, noted, reports) = (self.disks.clone(), self.home.clone(), self.news.clone(), self.noted.clone(), self.reports.clone());
        spawn_blocking(move || {
            let disks = match disks::all() {
                Ok(disks) => {
                    reports.fixed("disks");
                    disks
                }
                Err(error) => {
                    reports.wrong("disks", &problem("cantLook"), &Problem::system(error));
                    known
                }
            };
            let find = |root: &Path| {
                let folder = Folder::open(root, &home).ok().map(Arc::new);
                let trashed = folder.as_ref().is_some_and(|own| own.in_trash().is_ok_and(|all| !all.is_empty()));
                Looked { folder, trashed, free: fs4::available_space(root).ok(), total: fs4::total_space(root).ok(), volume: volume_of(root) }
            };
            let roots = roots.into_iter().chain(disks.iter().map(|disk| (place_of(disk), disk.root.clone())));
            let found: HashMap<_, _> = roots.map(|(id, root)| (id, find(&root))).collect();
            let old: Vec<_> = if tidy { found.iter().filter_map(|(id, own)| Some((id.clone(), own.folder.clone()?))).collect() } else { Vec::new() };
            // quiet: the panel is ending
            let _ = news.send(News::Looked(found, disks));
            for (id, place) in old {
                let went = place.tidy_trash();
                noted.left_in_trash(&id, &place);
                let key = format!("trash/{id}");
                match went {
                    Ok(_) => reports.fixed(&key),
                    Err(why) => reports.wrong(&key, &problem("cantSweep"), &why),
                }
            }
        });
    }

    /// The disk that this is on, if that's one that can be unplugged.
    fn disk_of(&self, root: &Path) -> Option<OnDisk> {
        let disk = self.disks.iter().filter(|disk| root.starts_with(&disk.root)).max_by_key(|disk| disk.root.as_os_str().len())?;
        Some(OnDisk { id: place_of(disk), name: disk.name.clone() })
    }

    fn disk_under(&self, place: &str) -> Option<OnDisk> {
        self.spots().iter().find(|own| own.id == place).and_then(|own| self.disk_of(&own.root))
    }

    /// Begins the next backup that's due.
    fn back_up(&mut self) {
        let mut roots: HashMap<_, _> = HashMap::new();
        for Spot { id, name, root, .. } in self.spots() {
            // One that's only just started doesn't know yet which disks there are
            if let Some(place) = self.found.get(&id).and_then(|found| found.folder.clone()) {
                roots.insert(id, (place, name, self.disk_of(&root)));
            }
        }
        self.guard.advance(|own| {
            let (place, name, disk) = roots.get(&own.place)?;
            let is_same = disk.as_ref().map(|disk| &disk.id) == own.disk.as_ref().map(|disk| &disk.id);
            let name = if own.place == OWN { WORDS.get(&own.lang, "places.own", &[]) } else { name.clone() };
            is_same.then(|| guard::Here { place: place.clone(), name: guard::name_of(own, &name) })
        });
    }

    /// What anyone looks at, and where backups can be kept.
    pub fn hears(&mut self, panel: &Panel, looks: HashSet<Look>) {
        let (keeps, kept_at) = (panel.backup_places(), panel.backups_at());
        if self.keeps != keeps || self.kept_at != *kept_at {
            (self.keeps, self.kept_at) = (keeps.to_vec(), kept_at.clone());
            if let Err(why) = self.guard.places_are(keeps, kept_at) {
                eprintln!("a backup that failed waits for its time: {}", why.say("en"));
            }
        }
        self.linkable.retain(|look, _| looks.contains(look));
        self.followed.retain(|look, _| looks.contains(look));
        let mut of_backups = HashSet::new();
        for look in looks {
            match look {
                Look::Linkable { .. } if self.linkable.contains_key(&look) => {}
                Look::Linkable { ref folder, sync, ref lang } => {
                    let (folder, lang, home, root, news) = (folder.clone(), lang.clone(), self.home.clone(), self.root.clone(), self.news.clone());
                    let (disks, linked) = (self.disks.clone(), self.linked.clone());
                    self.linkable.insert(look.clone(), None);
                    spawn_blocking(move || {
                        let went = host::linkable(&folder, &home, &root).and_then(|path| match sync {
                            true => may_sync(&path, None, &linked).and_then(|()| is_new(&path, &disks, &[])),
                            false => is_new(&path, &disks, &linked),
                        });
                        // quiet: the panel is ending
                        let _ = news.send(News::Linkable(look, went.err().map(|why| why.say(&lang)).unwrap_or_default()));
                    });
                }
                Look::Versions { target, lang } => drop(of_backups.insert((target, lang))),
                Look::Photos { .. } | Look::Best { .. } | Look::Few { .. } if self.followed.contains_key(&look) => {}
                Look::Photos { ref lang } => {
                    let following = self.sum(lang.clone());
                    self.followed.insert(look, (following, None));
                }
                Look::Best { ref which, ref lang } => {
                    let Ok(which) = serde_json::from_str(which) else { continue };
                    let following = self.best(look.clone(), which, lang.clone());
                    self.followed.insert(look, (following, None));
                }
                Look::Few { ref of, ref lang } => {
                    let following = self.few(look.clone(), if of == RECENT { self.recent.clone() } else { self.noted.stars.clone() }, lang.clone());
                    self.followed.insert(look, (following, None));
                }
            }
        }
        self.guard.look(of_backups);
        self.back_up();
    }

    /// Adds the photos up, and again whenever they're different.
    fn sum(&self, lang: String) -> Following {
        let (photos, noted, albums, news) = (self.photos.clone(), self.noted.clone(), self.albums.clone(), self.news.clone());
        let (mut own, mut changed, recognition) = (self.photos.news(), self.changed.subscribe(), self.recognition.clone());
        Following(tokio::spawn(async move {
            let _wanted = photos.wanted();
            loop {
                own.mark_unchanged();
                changed.mark_unchanged();
                let sum = spawn_blocking({
                    let (photos, noted, albums, recognition, lang) = (photos.clone(), noted.clone(), albums.clone(), recognition.clone(), lang.clone());
                    move || {
                        let marked = marked(&noted, &recognition, &Needs { topics: true, people: true, words: None });
                        let (marked, infos, trouble) = match (marked, albums.all()) {
                            (Ok(marked), Ok(infos)) => (marked, infos, None),
                            (Err(why), _) | (_, Err(why)) => (Marked::default(), Vec::new(), Some(why.say(&lang))),
                        };
                        Sum { trouble, ..photos.sum(&marked, infos, &lang) }
                    }
                });
                match sum.await {
                    // quiet: the panel is ending
                    Ok(sum) => drop(news.send(News::Seen(Look::Photos { lang: lang.clone() }, Seen::Photos(sum)))),
                    Err(error) => eprintln!("photos can't be added up: {error}"),
                }
                tokio::select! { _ = own.changed() => {}, _ = changed.changed() => {} }
                // Changes come in crowds
                sleep(NEWS).await;
            }
        }))
    }

    /// How well the photo shows what's searched for that does so best, and again whenever photos are different.
    fn best(&self, look: Look, which: Which, lang: String) -> Following {
        let (photos, noted, recognition, news) = (self.photos.clone(), self.noted.clone(), self.recognition.clone(), self.news.clone());
        let mut changed = self.photos.news();
        Following(tokio::spawn(async move {
            sleep(TYPED).await;
            loop {
                changed.mark_unchanged();
                let (photos, noted, recognition, which) = (photos.clone(), noted.clone(), recognition.clone(), which.clone());
                let find = spawn_blocking(move || marked(&noted, &recognition, &which.needs()).map(|marked| photos.best(&which, &marked)));
                let best = find.await.map_err(|error| error.to_string()).and_then(|own| own.map_err(|why| why.say(&lang)));
                // quiet: the panel is ending
                let _ = news.send(News::Seen(look.clone(), Seen::Best(best)));
                if changed.changed().await.is_err() {
                    break;
                }
                sleep(NEWS).await;
            }
        }))
    }

    /// The files something is kept of, for a widget.
    fn few(&self, look: Look, kept: Arc<Kept>, lang: String) -> Following {
        let (here, mut changed, news) = (Found { here: self.here.clone(), titles: Titles::default() }, self.changed.subscribe(), self.news.clone());
        Following(tokio::spawn(async move {
            loop {
                changed.mark_unchanged();
                let (kept, here, lang) = (kept.clone(), here.clone(), lang.clone());
                let read = spawn_blocking(move || {
                    let few =
                        |row: FileRow| Few { name: row.name().into(), size: row.size.filter(|_| row.kind == FileKind::File), at: row.modified, path: row.path };
                    here.all_of(&kept).map(|rows| rows.into_iter().map(few).collect()).map_err(|why| why.say(&lang))
                });
                match read.await {
                    // quiet: the panel is ending
                    Ok(few) => drop(news.send(News::Seen(look.clone(), Seen::Few(few)))),
                    Err(error) => eprintln!("a widget's files can't be read: {error}"),
                }
                // quiet: they're read again either way, as one may be changed from elsewhere
                let _ = timeout(AGAIN, changed.changed()).await;
                sleep(NEWS).await;
            }
        }))
    }

    /// What there is to know of what's looked at.
    pub fn seen(&self) -> Vec<(Look, Seen)> {
        let followed = self.followed.iter().filter_map(|(look, (_, seen))| Some((look.clone(), seen.clone()?)));
        let versions =
            self.guard.versions().map(|((target, lang), own)| (Look::Versions { target: target.clone(), lang: lang.clone() }, Seen::Versions(own.clone())));
        let linkable = self.linkable.iter().filter_map(|(look, why)| Some((look.clone(), Seen::Linkable(why.clone()?))));
        versions.chain(followed).chain(linkable).collect()
    }

    pub fn state(&self) -> State {
        let places = self.spots().into_iter().map(|Spot { id, kind, name, icon, root }| {
            let found = self.found.get(&id);
            Place {
                kind,
                name,
                icon,
                location: shown(&root),
                // Until it's known, nobody is told that it's gone
                available: found.is_none_or(|found| found.folder.is_some()),
                trashed: found.is_some_and(|found| found.trashed),
                free: found.and_then(|found| found.free),
                total: found.and_then(|found| found.total),
                volume: found.and_then(|found| found.volume),
                sync: self.linked.iter().find(|own| own.id == id).and_then(|own| own.sync.clone()).map(|sync| {
                    let status = self.synced.get(&id).map(|(_, status)| status.clone()).unwrap_or_default();
                    Sync { id: sync, status }
                }),
                id,
            }
        });
        let jobs = self.jobs.iter().map(|own| {
            let total = own.going.total.load(Relaxed);
            Job { done: own.going.done.load(Relaxed), total: (total > 0).then_some(total), ..own.shown.clone() }
        });
        State {
            places: places.collect(),
            jobs: jobs.collect(),
            trouble: self.trouble.clone(),
            home: std::env::home_dir().map(|home| host::path_of(&home)).unwrap_or_default(),
            pulled: self.pulled.clone(),
            unguarded: self.guard.all().err().map(|why| why.say("en")),
            // quiet: the line above says why they can't be read
            guarded: self.guard.all().unwrap_or_default(),
            backing: self.guard.backing(),
            keeps: self.keeps.clone(),
            kept_at: self.kept_at.clone(),
            recognition: self.recognition.state(),
        }
    }

    /// Something goes on that has to end, though nobody looks.
    pub fn has_work(&self) -> bool {
        self.guard.has_work() || self.recognition.has_work() || self.linked.iter().any(|own| own.sync.is_some())
    }

    /// The computers there are.
    pub fn group_is(&mut self, group: Group) {
        if self.group != group {
            self.synced.values().filter_map(|(own, _)| own.as_ref()).for_each(|own| own.group_is(group.clone()));
            self.group = group;
        }
        for own in &self.linked {
            let Some(sync) = own.sync.as_ref().filter(|_| !self.synced.contains_key(&own.id)) else { continue };
            let (id, news) = (own.id.clone(), self.news.clone());
            let tell = move |status, troubles| {
                // quiet: the panel is ending
                let _ = news.send(News::Synced(id.clone(), status, troubles));
            };
            let running = match Synced::open(sync, &own.path, &self.home, &self.lists.join(sync), &self.group.name, false) {
                Ok(synced) => Some(Syncing::start(synced, self.group.clone(), self.fetcher.clone(), tell)),
                Err(why) => {
                    tell(Status::Paused, [(String::new(), why)].into());
                    None
                }
            };
            self.synced.insert(own.id.clone(), (running, Status::default()));
        }
    }

    /// Syncs a linked folder by this ID.
    fn sync(&mut self, place: &str, sync: String) -> Result<()> {
        let mut linked = self.linked.clone();
        let own = linked.iter_mut().find(|own| own.id == place).ok_or(problem("placeGone"))?;
        if own.sync.as_ref() == Some(&sync) {
            return Ok(());
        }
        may_sync(&own.path, Some(&sync), &self.linked)?;
        // It names a file
        folders::check_name(&sync)?;
        drop(Synced::open(&sync, &own.path, &self.home, &self.lists.join(&sync), &self.group.name, true)?);
        own.sync = Some(sync);
        self.keep(linked)
    }

    fn stop_sync(&mut self, place: &str) -> Result<()> {
        let mut linked = self.linked.clone();
        let own = linked.iter_mut().find(|own| own.id == place).ok_or(problem("placeGone"))?;
        let (path, sync) = (own.path.clone(), own.sync.take());
        self.keep(linked)?;
        self.synced.remove(place);
        self.reports.fixed(&format!("sync/{place}"));
        if let Some(sync) = sync {
            Synced::forget(&path, &self.lists.join(sync));
        }
        Ok(())
    }

    pub fn place(&self, id: &str) -> Result<Arc<Folder>> {
        let found = self.found.get(id).and_then(|found| found.folder.clone());
        if let Some(folder) = found {
            return Ok(folder);
        }
        // Drive has only just started
        let spot = self.spots().into_iter().find(|own| own.id == id).ok_or(problem("placeGone"))?;
        Ok(Arc::new(Folder::open(&spot.root, &self.home).map_err(|_| problem("placeAway").of(spot.name))?))
    }

    /// What someone fetches: `<what>/<place>/<path>`, or a list of files from all places. `computer` is what
    /// this one is called when there are several.
    pub fn source(
        &self,
        file: &str,
        from: u64,
        upto: Option<u64>,
        lang: String,
        computer: Option<String>,
    ) -> impl Future<Output = Result<Source, Why>> + Send + use<> {
        let mut parts = file.splitn(3, '/').map(String::from);
        let (what, place, path) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
        let titles = Titles { computer, own: WORDS.get(&lang, "places.own", &[]) };
        let title = titles.of(&place, &self.spots().into_iter().find(|own| own.id == place).map(|own| own.name).unwrap_or_default());
        let after = |what: &str| file.strip_prefix(what).map(|rest| rest.trim_matches('/').to_string());
        let (computers, anywhere, search, photos, cover, face) = (after(COMPUTERS), after(HOST), after(SEARCH), after(PHOTOS), after(COVER), after(FACE));
        // Those of them that have the words after it
        let kept = after(RECENT).map(|words| (words, self.recent.clone())).or_else(|| Some((after(STARRED)?, self.noted.stars.clone())));
        let synced = (what == SYNC).then(|| {
            let of = self.linked.iter().find(|own| own.sync.as_ref() == Some(&place))?;
            Some(self.synced.get(&of.id)?.0.as_ref()?.source(&path, from, upto, lang.clone()))
        });
        let (id, place) = (place.clone(), self.place(&place));
        let say = |words: &str| WORDS.get(&lang, words, &[]);
        let badges = [say("guard.badge"), say("guard.lastFailedTitle")];
        let star = (what != STARRED).then(|| say("starred.badge"));
        let marks = Marks { stars: self.noted.stars.clone(), guarded: self.guard.saved(), star, badges, data: say("files.data") };
        let (changed, small, here) = (self.changed.subscribe(), self.small.clone(), Found { here: self.here.clone(), titles });
        let (past, all_photos, noted, recognition) = (self.past.clone(), self.photos.clone(), self.noted.clone(), self.recognition.clone());
        let was = [OLD, WAS, WAS_ZIP].iter().find_map(|what| past::named(file.strip_prefix(what)?.strip_prefix('/')?));
        // Where what's in the backup came from, for telling what's different now
        let now = was.as_ref().and_then(|(at, inside)| {
            // quiet: it's shown without what changed since
            let own = self.guard.all().unwrap_or_default().into_iter().find(|own| Some(&own.id) == at.target.as_ref())?;
            let place = self.found.get(&own.place)?.folder.clone()?;
            (self.disk_under(&own.place) == own.disk).then(|| (place, [own.path.as_str(), inside].join("/").trim_matches('/').to_string()))
        });
        async move {
            let say = |why: Problem| why.say(&lang);
            if let Some(synced) = synced {
                return synced.ok_or_else(|| say(Problem::gone()))?.await;
            }
            if let Some(all) = computers {
                return Ok(listing(None, changed, lang.clone(), Arc::new(move || host::computers(&all))));
            }
            if let Some(path) = anywhere {
                return Ok(listing(Some(host::at(&path)), changed, lang.clone(), Arc::new(move || host::list(&path))));
            }
            if let Some((at, path)) = was {
                return match what.as_str() {
                    OLD => {
                        let files = past.backups.look(at, path.clone(), &lang).await.map_err(|no| no.why)?;
                        let (watched, said) = (now.as_ref().and_then(|(place, path)| place.at(path).ok()), lang.clone());
                        let list = move || {
                            let now = now.as_ref().and_then(|(place, path)| match place.list(path) {
                                Ok(rows) => Some(rows),
                                // All of it was deleted since
                                Err(why) => (why == Problem::gone().of(path)).then(Vec::new),
                            });
                            Ok(past::rows(&path, &files, now, &said))
                        };
                        Ok(listing(watched, changed, lang.clone(), Arc::new(list)))
                    }
                    WAS_ZIP => {
                        let paths: Vec<String> = serde_json::from_str(&path).map_err(|_| say(Problem::gone()))?;
                        let place = past.place(at, paths.clone(), &lang).await?;
                        Ok(zip(Arc::new(place), paths, lang.clone()))
                    }
                    _ => {
                        let brought = past.bring(at, vec![path.clone()], &lang).await?.join(&path);
                        Source::open(&brought, from, upto).await.map_err(|error| say(Problem::from(error).of(split(&path).1)))
                    }
                };
            }
            if let Some(search) = search {
                let search = serde_json::from_str(&search).map_err(|_| say(Problem::gone()))?;
                return Ok(searching(here, search, move |rows| dress(rows, "", &marks), changed, lang.clone()));
            }
            if let Some(which) = photos {
                let which: Which = serde_json::from_str(&which).map_err(|_| say(Problem::gone()))?;
                let (wanted, changed) = (all_photos.wanted(), all_photos.news());
                let going = {
                    let (photos, lang) = (all_photos.clone(), lang.clone());
                    move || if photos.is_known() { String::new() } else { WORDS.get(&lang, "photos.looking", &[]) }
                };
                let list = move || {
                    let mut rows = all_photos.list(&which, &marked(&noted, &recognition, &which.needs())?);
                    here.say_where(&mut rows);
                    dress(&mut rows, "", &marks);
                    Ok(rows)
                };
                return Ok(Source::made(FileInfo { live: true, ..Default::default() }, move |out| async move {
                    let _wanted = wanted;
                    Follow { path: None, changed, lang, known: None, going: Some(Arc::new(going)), again: HARDLY }.run(out, Arc::new(list)).await
                }));
            }
            if let Some(cover) = cover {
                // What's before the first line says which it was, so that another one goes by another name
                let mut parts = cover.splitn(3, '/').skip(1);
                let nth = parts.next().and_then(|own| own.parse().ok());
                let which = parts.next().and_then(|own| serde_json::from_str::<Which>(own).ok());
                let (Some(nth), Some(which)) = (nth, which) else { return Err(say(Problem::gone())) };
                let find = spawn_blocking(move || Ok(all_photos.nth(&which, &marked(&noted, &recognition, &which.needs())?, nth)));
                let (place, path) = find.await.map_err(|error| error.to_string())?.map_err(say)?.ok_or_else(|| say(Problem::gone()))?;
                let own = small.of(here.at(&place, &path).map_err(say)?, Shape::Square).await.map_err(say)?;
                return Source::open(&own, from, upto).await.map_err(|error| say(error.into()));
            }
            if let Some(face) = face {
                let find = spawn_blocking(move || Ok(recognition.everyone()?.face(&face).map(|(shot, part, face)| (shot.clone(), part, face))));
                let (shot, part, face) = find.await.map_err(|error| error.to_string())?.map_err(say)?.ok_or_else(|| say(Problem::gone()))?;
                let shape = Shape::Face(face, part);
                let own = small.of(here.at(&shot.place, &shot.path).map_err(say)?, shape).await.map_err(say)?;
                return Source::open(&own, from, upto).await.map_err(|error| say(error.into()));
            }
            if let Some((text, kept)) = kept {
                let text = words(&text);
                let list = move || {
                    let mut rows = here.all_of(&kept)?;
                    rows.retain(|row| has(row.name(), &text));
                    dress(&mut rows, "", &marks);
                    Ok(rows)
                };
                return Ok(listing(None, changed, lang.clone(), Arc::new(list)));
            }
            let place = place.map_err(say)?;
            match what.as_str() {
                LIST | FOLDERS => {
                    let full = place.at(&path).map_err(say)?;
                    let list = move || {
                        let mut rows = place.list(&path)?;
                        rows.retain(|row| what == LIST || row.kind == FileKind::Folder);
                        dress(&mut rows, &id, &marks);
                        Ok(rows)
                    };
                    Ok(listing(Some(full), changed, lang.clone(), Arc::new(list)))
                }
                words::TRASH => {
                    // It goes by its ID, and its name after that is for whoever says something of it
                    let row = move |row: FileRow| FileRow {
                        path: format!("{}/{}", row.path, row.name()),
                        place: way(&title, row.place.trim_start_matches('/')),
                        name: None,
                        ..row
                    };
                    let watched = Some(place.root().into());
                    let list = move || Ok(place.list_trash("")?.into_iter().map(&row).collect());
                    Ok(listing(watched, changed, lang.clone(), Arc::new(list)))
                }
                words::FILE => {
                    let full = place.at(&path).map_err(say)?;
                    Source::open(&full, from, upto).await.map_err(|error| say(Problem::from(error).of(split(&path).1)))
                }
                FACTS => {
                    let lang = lang.clone();
                    let find = spawn_blocking(move || {
                        // It says the rest of itself either way
                        let who = recognition.everyone().map(|own| own.names(&id, &path)).unwrap_or_else(|why| {
                            eprintln!("who's in a photo can't be said: {}", why.say("en"));
                            Vec::new()
                        });
                        serde_json::to_vec(&all_photos.facts(&id, &path, &who, &lang))
                    });
                    let facts = find.await.map_err(|error| error.to_string())?.map_err(|error| error.to_string())?;
                    Ok(Source::made(FileInfo::default(), move |mut out| async move { out.write_all(&facts).await.map_err(|error| error.to_string()) }))
                }
                SMALL | SQUARE | DRAWN => {
                    let shape = match what.as_str() {
                        SQUARE => Shape::Square,
                        DRAWN => Shape::Large,
                        _ => Shape::Whole,
                    };
                    let own = small.of(place.at(&path).map_err(say)?, shape).await.map_err(say)?;
                    Source::open(&own, from, upto).await.map_err(|error| say(error.into()))
                }
                ZIP => {
                    let paths = serde_json::from_str(&path).map_err(|_| say(Problem::gone()))?;
                    Ok(zip(place, paths, lang.clone()))
                }
                TREE => {
                    let lang = lang.clone();
                    Ok(Source::made(FileInfo::default(), move |mut out| async move {
                        let (send, mut lines) = mpsc::channel(64);
                        let walk = spawn_blocking(move || {
                            place.pieces(&path, &mut |piece| {
                                let line = serde_json::to_string(&piece).expect("a piece is JSON") + "\n";
                                send.blocking_send(line).map_err(|_| folders::problem("stopped"))
                            })
                        });
                        while let Some(line) = lines.recv().await {
                            out.write_all(line.as_bytes()).await.map_err(|error| error.to_string())?;
                        }
                        walk.await.map_err(|error| error.to_string())?.map_err(|why| why.say(&lang))
                    }))
                }
                _ => Err(say(Problem::gone())),
            }
        }
    }

    /// Does this. `News::Did` says how it went.
    pub fn apply(&mut self, Change { lang, to }: Change, own: &str, ticket: Ticket) {
        if let Err(why) = self.start(to, &lang, own, ticket) {
            self.did(ticket, Err(why.say(&lang)));
        }
    }

    /// Does what a block asks for, or has done it. `News` says how it went, as for a page.
    pub fn take(&mut self, step: Step, lang: String, own: &str, ticket: Ticket) {
        match step {
            Step::To(to) => self.apply(Change { lang, to }, own, ticket),
            Step::Done(value) => self.did(ticket, Ok(value)),
        }
    }

    /// Finds out what has to be done first.
    pub fn after(&self, find: impl Future<Output = Result<Step, Why>> + Send + 'static, lang: String, ticket: Ticket) {
        let news = self.news.clone();
        tokio::spawn(async move {
            // quiet: the panel is ending
            let _ = news.send(match find.await {
                Ok(Step::To(to)) => News::Next(ticket, Box::new(Change { lang, to })),
                Ok(Step::Done(value)) => News::Did(ticket, Ok(value)),
                Err(why) => News::Did(ticket, Err(why)),
            });
        });
    }

    pub fn back_up_now(&mut self, id: String, lang: String, ticket: Ticket) {
        if let Err(why) = self.guard.back_up(id, lang.clone(), ticket) {
            self.did(ticket, Err(why.say(&lang)));
        }
    }

    /// Why this brought nothing. Whoever asks says so, and it isn't among what's on its way anymore.
    pub fn failed(&mut self, ticket: Ticket) -> Option<Why> {
        let at = self.jobs.iter().position(|own| own.ticket == ticket)?;
        self.jobs.remove(at).shown.failed
    }

    /// Watches the places that scripts want to hear of, by where they are.
    pub fn watch(&mut self, is_heard: impl Fn(&str) -> bool) {
        let here = |own: &Spot| self.found.get(&own.id).is_some_and(|found| found.folder.is_some());
        let wanted: HashMap<_, _> = self.spots().into_iter().filter(|own| here(own) && is_heard(&shown(&own.root))).map(|own| (own.id, own.root)).collect();
        self.watches.retain(|id, _| {
            let stays = wanted.contains_key(id);
            if !stays {
                self.reports.fixed(&format!("watch/{id}"));
            }
            stays
        });
        for (id, root) in wanted {
            let (news, place) = (self.news.clone(), id.clone());
            self.watches.entry(id).or_insert_with(|| {
                Watch::new(root, self.home.clone(), move |told| {
                    // quiet: the panel is ending
                    let _ = news.send(News::Files(place.clone(), told));
                })
            });
        }
    }

    fn did(&self, ticket: Ticket, went: Result<Value, Why>) {
        // quiet: the panel is ending
        let _ = self.news.send(News::Did(ticket, went));
    }

    fn start(&mut self, to: To, lang: &str, own: &str, ticket: Ticket) -> Result<()> {
        // Files can be on a slow disk, so none of it happens here
        let work = |place: &str, work: Work| -> Result<()> {
            let (place, news, lang) = (self.place(place)?, self.news.clone(), lang.to_string());
            spawn_blocking(move || {
                let went = work(&place).map_err(|why| why.say(&lang));
                // quiet: the panel is ending
                let _ = news.send(News::Did(ticket, went));
            });
            Ok(())
        };
        let (asked, noted, guarded, albums) = (lang.to_string(), self.noted.clone(), self.guard.saved(), self.albums.clone());
        match to {
            To::Make { place, folder, name } => work(&place, Box::new(move |own| own.make(&folder, &name).map(Value::from))),
            To::Rename { place, path, name } => work(&place.clone(), {
                let disk = self.disk_under(&place);
                Box::new(move |own| {
                    let to = own.rename(&path, &name)?;
                    noted.follow(|own| own.moved((&place, &path), (&place, &to)));
                    follows(guard::moved(&guarded, (&place, &path), (&place, &to), &disk));
                    Ok(to.into())
                })
            }),
            To::Trash { place, paths } => work(
                &place.clone(),
                Box::new(move |own| match own.trash(&paths) {
                    Err(why @ Problem { key: "noTrash" | "noTrashFor", .. }) => Ok(json!({ "cannot": why.say(&asked) })),
                    Err(why) => Err(why),
                    Ok(ids) => {
                        let items: Vec<_> = outermost(&paths).into_iter().zip(&ids).collect();
                        noted.follow(|own| own.trashed(&place, &items));
                        Ok(ids.into())
                    }
                }),
            ),
            To::PutBack { place, ids } => {
                work(&place.clone(), Box::new(move |own| own.put_back(&ids, |id, path| noted.follow(|own| own.put_back(&place, id, path))).map(Value::from)))
            }
            To::Empty { place, ids } => work(
                &place.clone(),
                Box::new(move |own| {
                    let went = own.empty_trash(ids.as_deref());
                    noted.left_in_trash(&place, own);
                    went.map(|()| Value::Null)
                }),
            ),
            To::Delete { place, paths } => work(
                &place.clone(),
                Box::new(move |own| {
                    own.delete(&paths)?;
                    noted.follow(|own| own.deleted(&place, &paths));
                    Ok(Value::Null)
                }),
            ),
            To::Leave { place, paths, was } => work(
                &place.clone(),
                Box::new(move |own| {
                    let starred = noted.stars.under(&place, &paths)?.into_iter().map(|own| own.path).collect();
                    let mut were: BTreeMap<_, Vec<_>> = BTreeMap::new();
                    noted.albums.under(&place, &paths)?.into_iter().for_each(|own| were.entry(own.album).or_default().push(own.path));
                    let infos = albums.all()?;
                    let info = |id: Option<String>| infos.iter().find(|own| Some(&own.id) == id.as_ref()).cloned();
                    let left = Left { starred, albums: were.into_iter().filter_map(|(id, paths)| Some((info(id)?, paths))).collect() };
                    folders::leave(own, &paths, &was)?;
                    noted.follow(|own| own.deleted(&place, &paths));
                    Ok(json!(left))
                }),
            ),
            To::Opened { place, path } => {
                // It's open either way
                if let Err(why) = self.recent.opened(&place, &[path]) {
                    eprintln!("what was opened isn't among the recent files: {}", why.say("en"));
                }
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::Star { place, paths, on } => {
                self.noted.stars.set(None, &place, &paths, on)?;
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::PutInAlbum { album, place, paths } => {
                self.set_album(&album)?;
                if self.albums.all()?.iter().any(|own| own.id == album.id && own.deleted) {
                    return Err(problem("albumDeleted").of(album.name));
                }
                self.noted.albums.set(Some(&album.id), &place, &paths, true)?;
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::TakeFromAlbum { album, place, paths } => {
                self.noted.albums.set(Some(&album), &place, &paths, false)?;
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::SetAlbum(album) => {
                self.set_album(&album)?;
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::Recognize { on, changed } => {
                self.recognition.set(on, changed, asked)?;
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::LookAgain => {
                self.recognition.try_again();
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::SetPerson(person) => {
                self.recognition.set_person(&person)?;
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            // It's known by where their faces are
            To::NotThem { place, paths, person } => {
                let (recognition, news) = (self.recognition.clone(), self.news.clone());
                spawn_blocking(move || {
                    let went = recognition.not(&place, &paths, &person).map(|()| Value::Null).map_err(|why| why.say(&asked));
                    // quiet: the panel is ending
                    let _ = news.send(News::Did(ticket, went));
                });
                Ok(())
            }
            To::End { job } => {
                self.stop(|own| own.id == job);
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::Link { folder, sync } => {
                self.may_link()?;
                let (home, root, news) = (self.home.clone(), self.root.clone(), self.news.clone());
                spawn_blocking(move || {
                    let went = host::linkable(&folder, &home, &root).map_err(|why| why.say(&asked));
                    // quiet: the panel is ending
                    let _ = news.send(News::Link(ticket, asked, sync, went));
                });
                Ok(())
            }
            To::Sync { place, sync } => {
                self.may_link()?;
                match sync {
                    Some(sync) => self.sync(&place, sync)?,
                    None => self.stop_sync(&place)?,
                }
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::MakeOn { folder, name } => {
                let (home, root, news) = (self.home.clone(), self.root.clone(), self.news.clone());
                spawn_blocking(move || {
                    let went = host::make(&folder, &name, &home, &root).map(Value::from).map_err(|why| why.say(&asked));
                    // quiet: the panel is ending
                    let _ = news.send(News::Did(ticket, went));
                });
                Ok(())
            }
            To::Unlink { place } => {
                self.may_link()?;
                if self.linked.iter().any(|own| own.id == place && own.sync.is_some()) {
                    self.stop_sync(&place)?;
                }
                let rest: Vec<_> = self.linked.iter().filter(|own| own.id != place).cloned().collect();
                self.keep(rest)?;
                self.stop(|own| own.place == place);
                // Its backups are still there, and can be looked at
                self.guard.stop_place(&place)?;
                let photos = self.photos.clone();
                spawn_blocking(move || photos.forget(&place));
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::SetIcon { place, icon } => {
                self.may_link()?;
                let mut linked = self.linked.clone();
                linked.iter_mut().find(|own| own.id == place).ok_or(problem("placeGone"))?.icon = icon;
                self.keep(linked)?;
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::Eject { place } => {
                let disk = self.disks.iter().find(|disk| place_of(disk) == place).cloned().ok_or(problem("placeGone"))?;
                let on_it: Vec<_> = self.spots().into_iter().filter(|own| own.root.starts_with(&disk.root)).map(|own| own.id).collect();
                if self.jobs.iter().any(|own| own.shown.failed.is_none() && on_it.contains(&own.shown.place)) {
                    return Err(problem("diskBusy"));
                }
                self.leaving.insert(disk.id.clone());
                let news = self.news.clone();
                tokio::spawn(async move {
                    let went = disks::eject(&disk).await.map_err(|why| stays(why).say(&asked));
                    // quiet: the panel is ending
                    let _ = news.send(News::Ejected(ticket, disk.id, went));
                });
                Ok(())
            }
            To::Guard { place, path, every_hours, keep, at } => {
                self.place(&place)?.at(&path)?;
                let disk = self.disk_under(&place);
                self.guard.guard(Guarded { place, path, disk, every_hours, keep, lang: asked, ..Default::default() }, at, ticket)
            }
            To::Change { id, what } => self.guard.change(id, what, asked, ticket),
            To::RemoveBackup(at) => self.guard.remove(at, asked, ticket),
            To::Bring { place, folder, what: What::Was { at, folder: was_in, paths }, taken } if paths.is_empty() => {
                let (past, news) = (self.past.clone(), self.news.clone());
                tokio::spawn(async move {
                    // quiet: the panel is ending
                    let _ = news.send(match past.names(at.clone(), was_in.clone(), &asked).await {
                        Ok(paths) if paths.is_empty() => News::Did(ticket, Err(problem("nothingThen").say(&asked))),
                        Ok(paths) => {
                            let what = What::Was { at, folder: was_in, paths };
                            News::Next(ticket, Box::new(Change { lang: asked, to: To::Bring { place, folder, what, taken } }))
                        }
                        Err(why) => News::Did(ticket, Err(why)),
                    });
                });
                Ok(())
            }
            To::Bring { place, folder, what, taken } => {
                let into = self.place(&place)?;
                if matches!(what, What::Was { .. }) {
                    // It may have been deleted since
                    into.make_all(&folder)?;
                }
                let source = if let What::Files { place, .. } = &what { Some(place.clone()) } else { None };
                let (from, keep) = match what {
                    What::Files { computer, place, paths, keep } if computer == own => (From::Here { place: self.place(&place)?, paths }, keep),
                    What::Files { computer, place, paths, keep } => {
                        (From::There { computer, trees: format!("{TREE}/{place}"), files: format!("{FILE}/{place}"), paths }, keep)
                    }
                    What::Offered { computer, view, offered } => (From::Window { computer, view, offered }, true),
                    What::Was { at, paths, .. } => (From::Was { backups: self.past.backups.clone(), at, paths }, true),
                };
                let names = from.names();
                if taken.is_none() && !matches!(from, From::Window { .. }) {
                    let taken = into.taken(&folder, &names)?;
                    if !taken.is_empty() {
                        self.did(ticket, Ok(json!(Brought::Taken(taken))));
                        return Ok(());
                    }
                }
                self.last_job += 1;
                let id = self.last_job;
                let effect = match (&from, keep) {
                    (From::Window { .. }, _) => Effect::Upload,
                    (From::Was { .. }, _) => Effect::Restore,
                    (_, true) => Effect::Copy,
                    (_, false) => Effect::Move,
                };
                let was = match &from {
                    From::Here { .. } => source.unwrap_or_default(),
                    _ => String::new(),
                };
                let (at, disk) = (place.clone(), self.disk_under(&place));
                let moved = Arc::new(move |from: &str, to: &str| {
                    noted.follow(|own| own.moved((&was, from), (&at, to)));
                    follows(guard::moved(&guarded, (&was, from), (&at, to), &disk));
                });
                let shown = Job { id, place, effect, name: names.first().cloned().unwrap_or_default(), count: names.len() as u32, ..Default::default() };
                let going = Arc::new(Going::default());
                let bring = Bring {
                    from,
                    keep,
                    into,
                    folder,
                    taken: taken.unwrap_or_default(),
                    lang: lang.into(),
                    fetcher: self.fetcher.clone(),
                    going: going.clone(),
                    moved,
                };
                let news = self.news.clone();
                let task = tokio::spawn(async move {
                    let run = bring.run();
                    tokio::pin!(run);
                    let mut tick = interval(NEWS);
                    let went = loop {
                        tokio::select! {
                            went = &mut run => break went,
                            _ = tick.tick() => drop(news.send(News::Job(id, JobNews::Going))),
                        }
                    };
                    // quiet: the panel is ending
                    let _ = news.send(News::Job(id, JobNews::Ended(went)));
                });
                self.jobs.push(Running { shown, going, task, ticket });
                Ok(())
            }
        }
    }

    /// This is what an album is now, unless a later change is known.
    fn set_album(&self, album: &AlbumInfo) -> Result<()> {
        self.albums.change(|all| match all.iter_mut().find(|own| own.id == album.id) {
            Some(own) if own.changed >= album.changed => {}
            Some(own) => own.clone_from(album),
            None => all.push(album.clone()),
        })?;
        if album.deleted { self.noted.albums.end_album(&album.id) } else { Ok(()) }
    }

    /// Which are linked can't be changed while it isn't known, or the rest would be lost.
    fn may_link(&self) -> Result<()> {
        self.trouble.as_ref().map_or(Ok(()), |error| Err(problem("placesUnreadable").with("error", error)))
    }

    fn keep(&mut self, linked: Vec<Linked>) -> Result<()> {
        store::save(&self.kept, &json!({ "folders": linked }))?;
        self.linked = linked;
        self.look();
        Ok(())
    }

    fn link(&mut self, path: PathBuf, sync: Option<String>) -> Result<Value> {
        let known = self.linked.iter().find(|own| own.path == path && sync.is_some()).map(|own| own.id.clone());
        let id = match known {
            Some(id) => id,
            None => {
                is_new(&path, &self.disks, &self.linked)?;
                if sync.is_some() {
                    may_sync(&path, sync.as_deref(), &self.linked)?;
                }
                let own = Linked { id: format!("folder-{}", random(6)?), path, icon: None, sync: None, rest: Map::new() };
                let id = own.id.clone();
                self.keep(self.linked.iter().cloned().chain([own]).collect())?;
                id
            }
        };
        if let Some(sync) = sync {
            self.sync(&id, sync)?;
        }
        Ok(id.into())
    }

    fn stop(&mut self, which: impl Fn(&Job) -> bool) {
        for own in self.jobs.extract_if(.., |own| which(&own.shown)).collect::<Vec<_>>() {
            own.going.stop.store(true, Relaxed);
            own.task.abort();
            if own.shown.failed.is_none() {
                self.did(own.ticket, Ok(json!(Brought::Not)));
            }
        }
    }

    /// Returns how something that was asked for went.
    pub fn on_news(&mut self, news: News) -> Option<(Ticket, Result<Value, Why>)> {
        match news {
            News::Did(ticket, went) => {
                self.changed.send_replace(());
                // The trash may be empty now, or not anymore
                self.look();
                return Some((ticket, went));
            }
            News::Job(id, JobNews::Ended(went)) => {
                self.changed.send_replace(());
                self.look();
                // One that was stopped has been answered
                let at = self.jobs.iter().position(|own| own.shown.id == id)?;
                let (ticket, brought) = match went {
                    Ok(brought) => {
                        let job = self.jobs.remove(at);
                        if job.shown.effect == Effect::Upload
                            && let Brought::Here { paths, .. } = &brought
                            && let Err(why) = self.recent.opened(&job.shown.place, paths)
                        {
                            eprintln!("what came in isn't among the recent files: {}", why.say("en"));
                        }
                        (job.ticket, brought)
                    }
                    Err(why) => {
                        self.jobs[at].shown.failed = Some(why);
                        (self.jobs[at].ticket, Brought::Not)
                    }
                };
                return Some((ticket, Ok(json!(brought))));
            }
            News::Job(_, JobNews::Going) | News::Recognizing => {}
            News::Link(ticket, lang, sync, went) => return Some((ticket, went.and_then(|path| self.link(path, sync).map_err(|why| why.say(&lang))))),
            News::Ejected(ticket, id, went) => {
                if went.is_err() {
                    self.leaving.remove(&id);
                }
                self.look();
                return Some((ticket, went.map(|()| Value::Null)));
            }
            News::Looked(found, disks) => {
                // Those that are there when Drive starts weren't plugged in just now
                if !self.found.is_empty() {
                    let event = |id, disk: &Disk| (id, json!({ "name": disk.name, "folder": shown(&disk.root) }));
                    let only_in =
                        |all: &[Disk], other: &[Disk]| -> Vec<Disk> { all.iter().filter(|disk| !other.iter().any(|own| own.id == disk.id)).cloned().collect() };
                    self.happened.extend(only_in(&self.disks, &disks).iter().map(|disk| event("disk-unplugged", disk)));
                    self.happened.extend(only_in(&disks, &self.disks).iter().map(|disk| event("disk-plugged-in", disk)));
                }
                for gone in self.disks.iter().filter(|disk| !disks.iter().any(|now| now.id == disk.id)) {
                    self.reports.fixed(&format!("trash/{}", place_of(gone)));
                    if !self.leaving.remove(&gone.id) {
                        self.pulled = Pulled { count: self.pulled.count + 1, name: gone.name.clone() };
                    }
                }
                (self.found, self.disks) = (found, disks);
                let here: HashMap<_, _> =
                    self.spots().into_iter().filter_map(|own| Some((own.id.clone(), (own.name, self.found.get(&own.id)?.folder.clone()?)))).collect();
                let mut known = self.here.write().unwrap_or_else(PoisonError::into_inner);
                // What's kept of a place shows and goes with it
                let same = known.len() == here.len() && known.iter().all(|(id, (name, _))| here.get(id).is_some_and(|own| own.0 == *name));
                *known = here;
                drop(known);
                if !same {
                    self.changed.send_replace(());
                    // Other photos are here, also while nobody looks for any
                    self.photos.say();
                }
                if self.looking.take() == Some(true) {
                    self.look();
                }
            }
            News::Linkable(look, why) => {
                if let Some(own) = self.linkable.get_mut(&look) {
                    *own = Some(why);
                }
            }
            News::Seen(look, seen) => {
                if let Some(own) = self.followed.get_mut(&look) {
                    own.1 = Some(seen);
                }
            }
            News::Guard(news) => return self.guard.on_news(news),
            News::Next(ticket, change) => self.apply(*change, "", ticket),
            News::Files(place, told) => {
                let Spot { kind, root, name, .. } = self.spots().into_iter().find(|own| own.id == place)?;
                let key = format!("watch/{place}");
                match told {
                    Ok(all) => {
                        self.reports.fixed(&key);
                        self.happened.extend(all.into_iter().map(|(became, path)| file_event(kind, &root, became, &path)));
                    }
                    Err(why) => self.reports.wrong(&key, &problem("cantWatch").of(name), &Problem::system(why)),
                }
            }
            News::Synced(place, status, troubles) => {
                let own = self.linked.iter().find(|own| own.id == place && own.sync.is_some())?;
                let (key, name, is_paused) = (format!("sync/{place}"), name_of(&own.path), status == Status::Paused);
                match troubles.first_key_value() {
                    None => self.reports.fixed(&key),
                    Some((_, first)) => {
                        let why = match troubles.len() - 1 {
                            0 => first.clone(),
                            more => problem("andMore").because("first", first.clone()).with("count", more),
                        };
                        self.reports.wrong(&key, &problem(if is_paused { "syncPaused" } else { "notAllSynced" }).of(name), &why);
                    }
                }
                if let Some(own) = self.synced.get_mut(&place) {
                    own.1 = status;
                }
            }
            News::Tick => self.look(),
        }
        None
    }
}
