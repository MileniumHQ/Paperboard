//! The panels that all of the computers have: got from Paperboard's registry, kept at the newest version, and taken
//! away with the last mention of them. One that's linked, from a folder that someone works on, is left as it is.
//!
//! The group's list says which there are (`panel/<id>`), so adding one here adds it everywhere, and so does removing
//! it. It also says which version runs somewhere (`runs/<id>`), and whoever hears of a newer one looks for it.
//!
//! One that someone added from a file or folder of their own (`own_panels`) is on this computer only: that list doesn't
//! have it, and only the same person's next file replaces it.
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};

use anyhow::{Context, Result};
use paper::{
    Loss, PackageState, PanelInfo, Report, Words, is_own,
    lang::Strings,
    place,
    problem::{self, Problem},
    strings,
};
use serde_json::{Value, json};
use tokio::{
    select,
    sync::{mpsc, oneshot, watch},
    task::spawn_local,
    time::{Instant, sleep, sleep_until},
};

use crate::{
    endpoints,
    group::{Peers, Version, is_panel_id},
    hub::Event,
    keep,
    newer::Own,
    own_panels,
    packages::{self, Offer},
    panels::{self, Found, Panel},
    ports,
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// How long after the start newer versions are looked for, and then how often.
const FIRST_LOOK: Duration = Duration::from_secs(20);
const LOOK: Duration = Duration::from_secs(6 * 60 * 60);
const LAST_WORDS: Duration = Duration::from_secs(1);
/// How long until what failed is tried again. Each time takes twice as long as the one before.
const AGAIN: Duration = Duration::from_secs(60);
const MOST: Duration = Duration::from_secs(60 * 60);

/// Beside the panels: one on its way here, and what a new version replaces until it has started.
pub const GETTING: &str = ".getting-";
const OLD: &str = ".old-";

pub fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// Panels of v0.5 that this version doesn't have, with the words for what became of what people had in them.
/// TODO(remove after v0.7)
const RETIRED: [(&str, &str); 3] = [
    ("dev.paperboard.agents", "library.retired.agents"),
    ("dev.paperboard.blocks", "library.retired.blocks"),
    ("dev.paperboard.botcreator", "library.retired.botCreator"),
];

/// Whether there's no newer version of it, and never will be.
pub fn is_retired(id: &str) -> bool {
    RETIRED.iter().any(|own| own.0 == id)
}

/// What the panels here are told apart by.
pub struct Here {
    pub panels: Vec<Panel>,
    /// The folder that panels are put in.
    folder: PathBuf,
    /// The IDs of those that someone works on.
    linked: BTreeSet<String>,
    /// And of those that someone added themselves.
    uploaded: BTreeSet<String>,
    /// Those from before v0.6, by what they're called. They need another program to run.
    older: BTreeMap<String, String>,
    /// Papercrane, when it's to keep itself at the newest version too.
    pub own: Option<Own>,
}

/// All panels: Paperboard's own, those in `linked`, and those that were installed.
pub fn here(home: &Path, linked: Option<&Path>) -> Result<Here> {
    let folder = home.join("panels");
    let mut here =
        Here { panels: panels::own().collect(), folder: folder.clone(), linked: BTreeSet::new(), uploaded: BTreeSet::new(), older: BTreeMap::new(), own: None };
    let mut add = |found: Found, is_linked: bool| match found {
        Found::Older { id, name } if !is_linked => drop(here.older.insert(id, name)),
        Found::Older { id, .. } => eprintln!("papercrane: {id} is linked, and is made for an older version of Paperboard"),
        Found::Panel(panel) => {
            if here.panels.iter().all(|own| own.info.id != panel.info.id) {
                if is_linked {
                    here.linked.insert(panel.info.id.clone());
                }
                here.panels.push(*panel);
            }
        }
    };
    for found in linked.map(panels::find).transpose()?.unwrap_or_default() {
        add(found, true);
    }
    let is_same = linked.is_some_and(|linked| same_file::is_same_file(linked, &folder).unwrap_or(false));
    if folder.is_dir() && !is_same {
        tidy(&folder).with_context(|| format!("can't clear up {}", folder.display()))?;
        for found in panels::find(&folder)? {
            let id = match &found {
                Found::Panel(panel) => &panel.info.id,
                Found::Older { id, .. } => id,
            };
            let is_linked = folder.join(id).is_symlink();
            add(found, is_linked);
        }
    }
    let uploaded = home.join(own_panels::FOLDER);
    if uploaded.is_dir() {
        tidy(&uploaded).with_context(|| format!("can't clear up {}", uploaded.display()))?;
        for found in panels::find(&uploaded)? {
            let Found::Panel(mut panel) = found else { continue };
            // Linking the same one is how someone works on it
            if here.panels.iter().all(|own| own.info.id != panel.info.id) {
                panel.info.uploaded = true;
                here.uploaded.insert(panel.info.id.clone());
                here.panels.push(*panel);
            }
        }
    }
    here.older.retain(|id, _| !here.linked.contains(id));
    Ok(here)
}

/// Undoes what a papercrane that ended was in the middle of.
fn tidy(folder: &Path) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(GETTING) {
            fs::remove_dir_all(entry.path())?;
        } else if let Some(id) = name.strip_prefix(OLD) {
            if folder.join(id).exists() { fs::remove_dir_all(entry.path())? } else { fs::rename(entry.path(), folder.join(id))? }
        }
    }
    Ok(())
}

pub enum Ask {
    /// It says how far it is on its way, from 0 to 1.
    Add(String, watch::Sender<f64>, oneshot::Sender<problem::Result<()>>),
    /// The one in this folder or archive. Its ID is told.
    Import(PathBuf, oneshot::Sender<problem::Result<String>>),
    /// With all it keeps on this computer, if that's true.
    Remove(String, bool, oneshot::Sender<problem::Result<()>>),
    /// The newest version of this one.
    Update(String, watch::Sender<f64>, oneshot::Sender<problem::Result<()>>),
    /// Someone wants the newest of everything now.
    Look(oneshot::Sender<Outcome>),
    /// Something about the group changed, or a window closed a panel.
    Changed,
}

/// Keeps the packages that panels use at the newest version too.
async fn renew(home: PathBuf) {
    let packages = home.join("packages");
    let went = async {
        packages::renew(&packages, &endpoints::registry(&home)?, &packages::key()).await?;
        packages::settle(&packages, &home.join("keep")).await
    };
    if let Err(error) = went.await {
        eprintln!("papercrane: packages can't be updated: {error:#}");
    }
}

/// What looking for newer versions came to.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Outcome {
    pub updated: u32,
    /// They wait until no window shows them.
    pub held: u32,
    pub linked: u32,
    pub failed: u32,
    /// The first that failed, and why.
    pub why: Option<Problem>,
}

impl Outcome {
    /// As `update-all` gives it.
    pub fn told(&self, lang: &str) -> Value {
        let why = self.why.as_ref().map(|why| why.say(lang));
        json!({ "updated": self.updated, "held": self.held, "linked": self.linked, "failed": self.failed, "why": why })
    }
}

enum Went {
    Updated,
    UpToDate,
    Held,
}

/// Something that failed, or found nothing.
struct Waiting {
    until: Instant,
    times: u32,
    /// Nothing went wrong when there's none.
    why: Option<Problem>,
}

/// A new version, unpacked.
struct Ready {
    folder: PathBuf,
    version: Version,
}

struct Library {
    home: PathBuf,
    folder: PathBuf,
    peers: Peers,
    events: mpsc::UnboundedSender<Event>,
    /// Those that were installed, by ID, with their names.
    installed: BTreeMap<String, (Version, String)>,
    linked: BTreeSet<String>,
    uploaded: BTreeSet<String>,
    older: BTreeMap<String, String>,
    held: BTreeMap<String, Ready>,
    /// Papercrane itself, which goes first: a panel may need the newer one. None when it's not for this one to do.
    own: Option<Own>,
    is_renewed: bool,
    /// Versions that didn't start, or need a newer Paperboard, which this one won't become.
    refused: BTreeMap<String, (Version, Problem)>,
    waiting: BTreeMap<String, Waiting>,
    /// Whoever wants to know how far something is on its way.
    far: Option<watch::Sender<f64>>,
}

/// Keeps them for as long as the daemon runs.
pub fn keep(home: &Path, here: &Here, peers: Peers, events: mpsc::UnboundedSender<Event>) -> mpsc::UnboundedSender<Ask> {
    let (asks, mut asked) = mpsc::unbounded_channel();
    let was_installed = |panel: &&Panel| !is_own(&panel.info.id) && !panel.info.uploaded && !here.linked.contains(&panel.info.id);
    let mut library = Library {
        home: home.into(),
        folder: here.folder.clone(),
        peers,
        events,
        installed: here.panels.iter().filter(was_installed).map(|own| (own.info.id.clone(), known(own))).collect(),
        linked: here.linked.clone(),
        uploaded: here.uploaded.clone(),
        older: here.older.clone(),
        held: BTreeMap::new(),
        own: here.own.clone(),
        is_renewed: false,
        refused: BTreeMap::new(),
        waiting: BTreeMap::new(),
        far: None,
    };
    // Said until someone dismisses it, which takes away the panel and none of what they had in it
    for (id, why) in RETIRED {
        if let Some(name) = library.older.get(id) {
            let title = (&problem("library.retired.title").with("name", name)).into();
            library.tell(Event::PanelTrouble(id.into(), Some(Report { title, why: (&problem(why)).into() })));
        }
    }
    spawn_local(async move {
        let mut look = Instant::now() + FIRST_LOOK;
        loop {
            library.far = None;
            if library.is_renewed {
                // Whoever asked hears of it first
                sleep(LAST_WORDS).await;
                // The next one does the rest
                return library.tell(Event::Renewed);
            }
            library.settle().await;
            let again = library.waiting.values().map(|own| own.until).min().map_or(look, |until| until.min(look));
            select! {
                ask = asked.recv() => match ask {
                    None => return,
                    // quiet: whoever asked may have gone
                    Some(Ask::Add(id, far, told)) => {
                        library.far = Some(far);
                        let _ = told.send(library.add(&id).await);
                    }
                    Some(Ask::Import(from, told)) => drop(told.send(library.import(from).await)),
                    Some(Ask::Remove(id, data, told)) => drop(told.send(library.remove_everywhere(&id, data).await)),
                    Some(Ask::Update(id, far, told)) => {
                        library.far = Some(far);
                        let _ = told.send(library.update(&id).await);
                    }
                    Some(Ask::Look(told)) => drop(told.send(library.look().await)),
                    Some(Ask::Changed) => library.waiting.retain(|id, own| own.why.is_some() || !library.held.contains_key(id)),
                },
                () = sleep_until(again) => {
                    if Instant::now() >= look {
                        library.look().await;
                        spawn_local(renew(library.home.clone()));
                        look = Instant::now() + LOOK;
                    }
                }
            }
        }
    });
    asks
}

fn known(panel: &Panel) -> (Version, String) {
    (Version::read(&panel.info.version).unwrap_or_default(), panel.info.name_in("en").into())
}

enum Due {
    Get(String),
    Place(String),
    Remove(String),
}

impl Library {
    /// Does what the group's list says, one panel after the other. What fails waits.
    async fn settle(&mut self) {
        loop {
            let due = match self.due() {
                Ok(Some(due)) => due,
                Ok(None) => return,
                Err(error) => return eprintln!("papercrane: which panels there are isn't written down: {error:#}"),
            };
            let (id, went) = match due {
                Due::Get(id) => (id.clone(), self.get(&id).await),
                Due::Place(id) => (id.clone(), self.place(&id).await),
                Due::Remove(id) => (id.clone(), self.remove(&id, false).await.map(|()| Went::Updated)),
            };
            match went {
                Ok(Went::Updated) => self.done(&id),
                // Another computer runs one that the registry doesn't have for this one yet
                Ok(Went::UpToDate) => self.wait(&id, None),
                Ok(Went::Held) => self.hold(&id),
                Err(why) => self.wait(&id, Some(why)),
            }
        }
    }

    /// Nothing is done to it until `Ask::Changed`.
    fn hold(&mut self, id: &str) {
        self.done(id);
        self.waiting.insert(id.into(), Waiting { until: Instant::now() + LOOK, times: 0, why: None });
    }

    fn due(&mut self) -> Result<Option<Due>> {
        let has = |id: &String| self.installed.contains_key(id) || self.linked.contains(id) || self.uploaded.contains(id);
        // Those from before there was such a list, and versions that are news to it
        for id in self.installed.keys().chain(self.older.keys()).filter(|id| !is_retired(id)) {
            self.peers.name_panel(id, false)?;
        }
        for (id, (version, _)) in &self.installed {
            self.peers.raise(id, *version)?;
        }
        let (panels, runs) = (self.peers.panels(), self.peers.runs());
        let now = Instant::now();
        let is_free = |id: &String| self.waiting.get(id).is_none_or(|own| own.until <= now);
        for (id, is_there) in panels.iter().filter(|(id, _)| is_free(id)) {
            if !is_there && (self.installed.contains_key(id) || self.older.contains_key(id)) {
                return Ok(Some(Due::Remove(id.clone())));
            }
            if *is_there && !has(id) && !is_retired(id) {
                return Ok(Some(Due::Get(id.clone())));
            }
        }
        if let Some(id) = self.held.keys().find(|id| is_free(id)) {
            return Ok(Some(Due::Place(id.clone())));
        }
        let is_behind = |id: &String, own: Version| {
            let newest = self.held.get(id).map(|own| own.version).into_iter().chain(self.refused.get(id).map(|own| own.0)).fold(own, Version::max);
            runs.get(id).is_some_and(|there| *there > newest)
        };
        let behind = self.installed.iter().find(|(id, (own, _))| is_free(id) && is_behind(id, *own));
        Ok(behind.map(|(id, _)| Due::Get(id.clone())))
    }

    fn done(&mut self, id: &str) {
        if self.waiting.remove(id).is_some_and(|own| own.why.is_some()) {
            self.tell(Event::PanelTrouble(id.into(), None));
        }
    }

    fn wait(&mut self, id: &str, why: Option<Problem>) {
        let before = self.waiting.remove(id);
        let times = before.as_ref().map_or(0, |own| own.times);
        if let Some(why) = &why
            && before.and_then(|own| own.why).as_ref() != Some(why)
        {
            eprintln!("papercrane: {id} isn't as it should be: {why}");
            self.tell(Event::PanelTrouble(id.into(), Some(self.report(id, why))));
        }
        self.waiting.insert(id.into(), Waiting { until: Instant::now() + MOST.min(AGAIN * 2u32.pow(times.min(6))), times: times + 1, why });
    }

    fn report(&self, id: &str, why: &Problem) -> Report {
        let name = self.installed.get(id).map(|own| &own.1).or_else(|| self.older.get(id));
        let key = if self.peers.panels().get(id) == Some(&false) {
            "library.notRemoved"
        } else if self.installed.contains_key(id) {
            "library.notUpdated"
        } else {
            "library.notAdded"
        };
        let title: Words = (&problem(key).with("name", name.map_or(id, String::as_str))).into();
        Report { title, why: why.into() }
    }

    /// Looks for newer versions of all that were installed.
    async fn look(&mut self) -> Outcome {
        let mut all = Outcome { linked: self.linked.len() as u32, ..Default::default() };
        if let Some(own) = &self.own {
            let went = async { own.look(&endpoints::registry(&self.home)?).await };
            match went.await {
                Ok(true) => {
                    self.is_renewed = true;
                    return Outcome { updated: 1, ..all };
                }
                Ok(false) => {}
                Err(error) => {
                    eprintln!("papercrane: Paperboard can't be updated: {error:#}");
                    (all.failed, all.why) = (1, Some(packages::problem(&error)));
                }
            }
        }
        for id in self.installed.keys().cloned().collect::<Vec<_>>() {
            match self.get(&id).await {
                Ok(Went::Updated) => {
                    all.updated += 1;
                    self.done(&id);
                }
                Ok(Went::Held) => {
                    all.held += 1;
                    self.hold(&id);
                }
                Ok(Went::UpToDate) => self.done(&id),
                Err(why) => {
                    all.failed += 1;
                    self.wait(&id, Some(why.clone()));
                    all.why.get_or_insert(why);
                }
            }
        }
        all
    }

    async fn update(&mut self, id: &str) -> problem::Result<()> {
        if !self.installed.contains_key(id) {
            return Ok(());
        }
        match self.get(id).await? {
            Went::Held => {
                self.hold(id);
                Err(problem("library.held"))
            }
            Went::Updated | Went::UpToDate => {
                self.done(id);
                Ok(())
            }
        }
    }

    async fn add(&mut self, id: &str) -> problem::Result<()> {
        if !is_panel_id(id) {
            return Err(problem("library.notYet"));
        }
        if self.uploaded.contains(id) {
            return Err(problem("own.inTheWay"));
        }
        if !self.installed.contains_key(id) && !self.linked.contains(id) {
            self.get(id).await?;
            self.done(id);
        }
        // Once it's here, so that one that can't be got isn't asked of every computer
        self.peers.name_panel(id, true).map_err(|error| Problem::system(format!("{error:#}")))
    }

    async fn remove_everywhere(&mut self, id: &str, data: bool) -> problem::Result<()> {
        if self.linked.contains(id) {
            return Err(problem("library.linked"));
        }
        if !is_panel_id(id) {
            return Err(problem("library.notYet"));
        }
        if self.uploaded.contains(id) {
            return self.remove(id, data).await;
        }
        self.peers.end_panel(id).map_err(|error| Problem::system(format!("{error:#}")))?;
        let went = self.remove(id, data).await;
        match &went {
            Ok(()) => self.done(id),
            Err(why) => self.wait(id, Some(why.clone())),
        }
        went
    }

    /// Gets the newest version of one, if there's a newer one than what's here, and puts it in its place.
    async fn get(&mut self, id: &str) -> problem::Result<Went> {
        let own = self.installed.get(id).map(|own| own.0);
        let ready = self.bring(id, own).await.map_err(|error| packages::problem(&error))?;
        if let Some(ready) = ready {
            self.held.insert(id.into(), ready);
        }
        if self.held.contains_key(id) { self.place(id).await } else { Ok(Went::UpToDate) }
    }

    async fn bring(&mut self, id: &str, own: Option<Version>) -> Result<Option<Ready>> {
        let registry = endpoints::registry(&self.home)?;
        let offer = Offer::find(&registry, &packages::key(), id).await.map_err(|error| match error.downcast_ref() {
            Some(fetch::Trouble::Refused { status: 404, .. }) => problem("library.notYet").into(),
            _ => error,
        })?;
        let version = Version::read(&offer.version).with_context(|| format!("{} isn't a version", offer.version))?;
        if let Some((refused, why)) = self.refused.get(id)
            && *refused >= version
        {
            return Err(why.clone().into());
        }
        if own.max(self.held.get(id).map(|own| own.version)).is_some_and(|own| own >= version) {
            return Ok(None);
        }
        let getting = self.folder.join(format!("{GETTING}{id}"));
        let went = async {
            let folder = offer
                .bring(&getting, |news| {
                    if let (Some(far), PackageState::Getting { bytes, of: Some(of @ 1..) }) = (&self.far, news) {
                        far.send_replace(bytes as f64 / of as f64);
                    }
                })
                .await?;
            let Found::Panel(panel) = panels::read(&folder, Some(id))? else { return Err(problem("library.notYet").into()) };
            anyhow::ensure!(panel.info.version == offer.version, "it says it's version {}, and was signed as {}", panel.info.version, offer.version);
            Ok((folder, panel.needs))
        };
        let (folder, needs) = match went.await {
            Ok(went) => went,
            Err(error) => {
                clear(&getting)?;
                return Err(error);
            }
        };
        if let Some(needs) = needs.filter(|needs| *needs > Version::own()) {
            clear(&getting)?;
            let why = problem("library.needsNewer").with("needed", needs).with("running", Version::own());
            self.refused.insert(id.into(), (version, why.clone()));
            return Err(why.into());
        }
        Ok(Some(Ready { folder, version }))
    }

    /// Puts one that's ready in its place, unless a window shows the one that's there.
    async fn place(&mut self, id: &str) -> problem::Result<Went> {
        if !self.ask(|told| Event::Hold(id.into(), false, told)).await {
            return Ok(Went::Held);
        }
        let Some(ready) = self.held.remove(id) else { return Ok(Went::UpToDate) };
        if let Ok(known) = self.swap(id, &self.folder, &ready.folder, self.installed.contains_key(id)).await? {
            self.installed.insert(id.into(), known);
            self.older.remove(id);
            return Ok(Went::Updated);
        }
        let why = problem("library.didNotStart").with("version", ready.version);
        self.refused.insert(id.into(), (ready.version, why.clone()));
        Err(why)
    }

    /// Where a panel's folder is, or would be.
    fn shelf_of(&self, id: &str) -> PathBuf {
        if self.uploaded.contains(id) { self.home.join(own_panels::FOLDER) } else { self.folder.clone() }
    }

    /// Adds what someone made, or puts it in the place of what they added before. Windows that show that one lose it:
    /// whoever tries what they work on doesn't want the last one.
    async fn import(&mut self, from: PathBuf) -> problem::Result<String> {
        let shelf = self.home.join(own_panels::FOLDER);
        fs::create_dir_all(&shelf)?;
        let getting = tempfile::Builder::new().prefix(GETTING).tempdir_in(&shelf)?;
        let (folder, panel) = own_panels::bring(from, getting.path().join("panel")).await.map_err(|error| packages::problem(&error))?;
        let id = panel.info.id;
        let is_wanted = self.peers.panels().get(&id) == Some(&true);
        if is_wanted || self.installed.contains_key(&id) || self.linked.contains(&id) || self.older.contains_key(&id) {
            let name = self.installed.get(&id).map_or(&id, |own| &own.1);
            return Err(problem("own.taken").with("name", name).with("id", &id));
        }
        let log = self.home.join("logs").join(format!("{id}.log"));
        let before = fs::metadata(&log).map_or(0, |own| own.len());
        self.ask(|told| Event::Hold(id.clone(), true, told)).await;
        match self.swap(&id, &shelf, &folder, self.uploaded.contains(&id)).await? {
            Ok(_) => {
                self.uploaded.insert(id.clone());
                Ok(id)
            }
            Err(why) => {
                let said = [if let Loss::Failed { detail } = &why { detail } else { "" }, &own_panels::said_since(&log, before)].join("\n");
                let key = if why == Loss::Slow { "own.tooSlow" } else { "own.ended" };
                Err(match said.trim() {
                    "" => problem(key),
                    said => problem("own.said").because("why", problem(key)).with("said", said),
                })
            }
        }
    }

    /// Has the panel in `new` take the place of the one on this shelf, which nothing runs of, and starts it. One that
    /// doesn't start is taken back out, for the one before when there `was` one.
    async fn swap(&self, id: &str, shelf: &Path, new: &Path, was: bool) -> problem::Result<Result<(Version, String), Loss>> {
        let (to, old) = (shelf.join(id), shelf.join(format!("{OLD}{id}")));
        let put = || {
            clear(&old)?;
            if to.exists() {
                fs::rename(&to, &old)?;
            }
            fs::rename(new, &to).or_else(|error| {
                if old.exists() {
                    fs::rename(&old, &to)?;
                }
                Err(error)
            })?;
            clear(&shelf.join(format!("{GETTING}{id}")))
        };
        let put: io::Result<()> = put();
        if let Err(error) = put {
            self.tell(Event::Back(id.into()));
            return Err(error.into());
        }
        let read = |folder: &Path| -> Result<Panel> {
            let mut panel = read(folder, id)?;
            panel.info.uploaded = shelf != self.folder;
            Ok(panel)
        };
        let started = match read(&to) {
            Ok(panel) => {
                let known = known(&panel);
                self.ask(|told| Event::Put(Box::new(panel), told)).await.map(|()| known)
            }
            Err(why) => {
                eprintln!("papercrane: {id} can't be used: {why:#}");
                Err(Loss::Failed { detail: format!("{why:#}") })
            }
        };
        let why = match started {
            Ok(known) => {
                // quiet: it's cleared away at the next start, if not now
                let _ = clear(&old);
                return Ok(Ok(known));
            }
            Err(why) => why,
        };
        self.ask(|told| Event::Hold(id.into(), true, told)).await;
        clear(&to)?;
        if old.exists() {
            fs::rename(&old, &to)?;
        }
        if was {
            let panel = read(&to).map_err(|error| Problem::system(format!("{error:#}")))?;
            // quiet: it ran before, and says itself what's wrong when it doesn't now
            let _ = self.ask(|told| Event::Put(Box::new(panel), told)).await;
        } else {
            self.ask(|told| Event::Gone(id.into(), false, told)).await?;
        }
        Ok(Err(why))
    }

    /// Takes one away with what it runs, and with `data` all that it kept here too. Its backups stay.
    async fn remove(&mut self, id: &str, data: bool) -> problem::Result<()> {
        self.held.remove(id);
        self.ask(|told| Event::Hold(id.into(), true, told)).await;
        let went = self.clear_away(id, data).await;
        if went.is_ok() || !self.shelf_of(id).join(id).exists() {
            self.installed.remove(id);
            self.uploaded.remove(id);
            self.older.remove(id);
            self.ask(|told| Event::Gone(id.into(), data, told)).await?;
        } else {
            self.tell(Event::Back(id.into()));
        }
        went.map_err(|error| packages::problem(&error))
    }

    async fn clear_away(&self, id: &str, data: bool) -> Result<()> {
        keep::end_of(&self.home.join("keep").join(id)).await?;
        clear(&self.folder.join(format!("{GETTING}{id}")))?;
        clear(&self.folder.join(id))?;
        clear(&self.home.join(own_panels::FOLDER).join(id))?;
        ports::hold(&self.home, id, Vec::new())?;
        packages::let_go(&self.home.join("packages"), id, None)?;
        if data {
            clear(&self.home.join("keep").join(id))?;
            clear(&self.home.join("files").join(id))?;
            match fs::remove_file(self.home.join("configs").join(format!("{id}.json"))) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
                _ => {}
            }
        }
        Ok(())
    }

    fn tell(&self, event: Event) {
        // quiet: fails only when the daemon itself is ending
        let _ = self.events.send(event);
    }

    /// Has the hub do something, and waits for what comes of it.
    async fn ask<T>(&self, what: impl FnOnce(oneshot::Sender<T>) -> Event) -> T {
        let (told, answer) = oneshot::channel();
        self.tell(what(told));
        match answer.await {
            Ok(answer) => answer,
            // The daemon is ending, and this with it
            Err(_) => std::future::pending().await,
        }
    }
}

/// One that the registry has for this computer.
pub struct Listed {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
}

/// All that there are to add, by name.
pub async fn store(home: &Path) -> Result<Vec<Listed>> {
    let registry = endpoints::registry(home)?;
    let (panels, packages) = (format!("{registry}/panels/index.json"), format!("{registry}/package/index.json"));
    let (panels, packages) = tokio::try_join!(fetch::json::<BTreeMap<String, Value>>(&panels), fetch::json::<BTreeMap<String, Value>>(&packages))?;
    let text = |own: &Value, key: &str| own[key].as_str().unwrap_or_default().to_string();
    let mut all: Vec<Listed> = panels
        .into_iter()
        .filter_map(|(id, own)| {
            let package = packages.get(&id).filter(|package| package["platforms"][place::system()].is_object())?;
            Some(Listed { name: text(&own, "name"), description: text(&own, "description"), version: text(package, "version"), id })
        })
        .collect();
    all.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(all)
}

/// The version of a panel that could take the place of this one.
pub async fn newer(home: &Path, own: &PanelInfo) -> Result<Option<Version>> {
    let offer = Offer::find(&endpoints::registry(home)?, &packages::key(), &own.id).await;
    let offer = match offer {
        // One that someone works on may be nowhere else
        Err(error) if matches!(error.downcast_ref(), Some(fetch::Trouble::Refused { status: 404, .. })) => return Ok(None),
        offer => offer?,
    };
    Ok(Version::read(&offer.version).filter(|new| Version::read(&own.version).is_none_or(|own| *new > own)))
}

fn read(folder: &Path, id: &str) -> Result<Panel> {
    match panels::read(folder, Some(id))? {
        Found::Panel(panel) => Ok(*panel),
        Found::Older { .. } => Err(problem("library.notYet").into()),
    }
}

fn clear(folder: &Path) -> io::Result<()> {
    match fs::remove_dir_all(folder) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}
