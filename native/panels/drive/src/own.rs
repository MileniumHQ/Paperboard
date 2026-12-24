//! The places of this computer, and what's done in them.
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, atomic::Ordering::Relaxed},
    time::{Duration, Instant},
};

use paper::{
    FileInfo,
    files::{Fetcher, Source, Why},
    panel::Panel,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::{
    io::AsyncWriteExt,
    sync::{mpsc, watch},
    task::{JoinHandle, spawn_blocking},
    time::interval,
};

use crate::{
    WORDS,
    folder::{Folder, shown, split, sweep_all},
    listing::listing,
    moving::{Bring, From, Going},
    problem::{Problem, Result},
    small::{self, Small},
    words::{self, Brought, Change, Effect, Job, Kind, LIST, OWN, Place, SMALL, State, TREE, To, What, ZIP},
    zip::zip,
};

/// How often windows hear how far something is.
const NEWS: Duration = Duration::from_millis(250);
/// How often the linked folders are looked for, and how full the disks are.
const LOOK: Duration = Duration::from_secs(10);
/// How often what's been in the trash for too long is let go.
const TIDY: Duration = Duration::from_secs(60 * 60);

type Work = Box<dyn FnOnce(&Folder) -> Result<Value> + Send>;

/// Says how something that was asked for went.
pub type Ticket = u64;

pub enum News {
    /// Something was done, with its answer.
    Did(Ticket, Result<Value, Why>),
    Job(u64, JobNews),
    Looked(HashMap<String, Found>),
    Tick,
}

pub enum JobNews {
    Going,
    Ended(Result<Vec<String>, Why>),
}

/// How a place is now. Its folder is `None` when it isn't there.
pub struct Found {
    folder: Option<Arc<Folder>>,
    free: Option<u64>,
}

/// A linked folder, as v0.5 keeps it.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Linked {
    id: String,
    path: PathBuf,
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
    linked: Vec<Linked>,
    trouble: Option<String>,
    found: HashMap<String, Found>,
    jobs: Vec<Running>,
    /// When the trash was last looked through.
    tidied: Option<Instant>,
    last_job: u64,
    /// Drive changed something itself, so whoever lists a folder reads it again.
    changed: watch::Sender<()>,
    news: mpsc::UnboundedSender<News>,
    fetcher: Fetcher,
    small: Small,
}

fn name_of(root: &Path) -> String {
    root.file_name().map_or_else(|| shown(root), |name| name.to_string_lossy().into_owned())
}

impl Own {
    pub fn load(panel: &Panel, news: mpsc::UnboundedSender<News>, lang: &str) -> std::io::Result<Self> {
        let data = Panel::data();
        let root = data.join("files");
        std::fs::create_dir_all(&root)?;
        // Its data is in `files/<panel>`
        let home = data.ancestors().nth(2).unwrap_or(&data).to_path_buf();
        let (linked, trouble) = match paper::store::load::<Value>(&data.join("places.json")) {
            Ok(saved) => match saved.map(|saved| serde_json::from_value::<Vec<Linked>>(saved["folders"].clone())).transpose() {
                Ok(linked) => (linked.unwrap_or_default(), None),
                Err(error) => (Vec::new(), Some(error.to_string())),
            },
            Err(error) => (Vec::new(), Some(format!("{error:#}"))),
        };
        let trouble = trouble.map(|error| WORDS.get(lang, "errors.placesUnreadable", &[("error", &error)]));
        let own = Self {
            home,
            root,
            linked,
            trouble,
            found: HashMap::new(),
            jobs: Vec::new(),
            tidied: None,
            last_job: 0,
            changed: watch::channel(()).0,
            news,
            fetcher: panel.fetcher(),
            small: Small::new(data.join("small")),
        };
        let root = own.root.clone();
        spawn_blocking(move || sweep_all(&root));
        let news = own.news.clone();
        tokio::spawn(async move {
            let mut tick = interval(LOOK);
            while news.send(News::Tick).is_ok() {
                tick.tick().await;
            }
        });
        Ok(own)
    }

    fn roots(&self) -> Vec<(String, PathBuf)> {
        let linked = self.linked.iter().map(|own| (own.id.clone(), own.path.clone()));
        [(OWN.into(), self.root.clone())].into_iter().chain(linked).collect()
    }

    /// Looks which places are there, and how full they are.
    fn look(&mut self) {
        let tidy = self.tidied.is_none_or(|last| last.elapsed() >= TIDY);
        if tidy {
            self.tidied = Some(Instant::now());
        }
        let (roots, home, news) = (self.roots(), self.home.clone(), self.news.clone());
        spawn_blocking(move || {
            let find = |root: &Path| Found { folder: Folder::open(root, &home).ok().map(Arc::new), free: fs4::available_space(root).ok() };
            let found: HashMap<_, _> = roots.into_iter().map(|(id, root)| (id, find(&root))).collect();
            let old: Vec<_> = if tidy { found.values().filter_map(|own| own.folder.clone()).collect() } else { Vec::new() };
            // quiet: the panel is ending
            let _ = news.send(News::Looked(found));
            for place in old {
                if let Err(why) = place.tidy_trash() {
                    eprintln!("what's old in the trash of {} can't be let go: {}", place.root().display(), why.say("en"));
                }
            }
        });
    }

    pub fn state(&self) -> State {
        let places = self.roots().into_iter().map(|(id, root)| {
            let found = self.found.get(&id);
            let kind = if id == OWN { Kind::Own } else { Kind::Folder };
            Place {
                kind,
                name: name_of(&root),
                location: shown(&root),
                // Until it's known, nobody is told that it's gone
                available: found.is_none_or(|found| found.folder.is_some()),
                free: found.and_then(|found| found.free),
                id,
            }
        });
        let jobs = self.jobs.iter().map(|own| {
            let total = own.going.total.load(Relaxed);
            Job { done: own.going.done.load(Relaxed), total: (total > 0).then_some(total), ..own.shown.clone() }
        });
        State { places: places.collect(), jobs: jobs.collect(), trouble: self.trouble.clone() }
    }

    fn place(&self, id: &str) -> Result<Arc<Folder>> {
        let found = self.found.get(id).and_then(|found| found.folder.clone());
        if let Some(folder) = found {
            return Ok(folder);
        }
        // Drive has only just started
        let (_, root) = self.roots().into_iter().find(|(own, _)| own == id).ok_or(Problem::new("placeGone"))?;
        Ok(Arc::new(Folder::open(&root, &self.home).map_err(|_| Problem::new("placeAway").of(shown(&root)))?))
    }

    /// What someone fetches. `<what>/<place>/<path>` Drive's own folder is called `title`, if anything.
    pub fn source(
        &self,
        file: &str,
        from: u64,
        upto: Option<u64>,
        lang: String,
        title: Option<String>,
    ) -> impl Future<Output = Result<Source, Why>> + Send + use<> {
        let mut parts = file.splitn(3, '/').map(String::from);
        let (what, place, path) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
        let title = match self.linked.iter().find(|own| own.id == place) {
            Some(linked) => name_of(&linked.path),
            None => title.unwrap_or_else(|| WORDS.get(&lang, "places.own", &[])),
        };
        let (id, place) = (place.clone(), self.place(&place));
        let (changed, small) = (self.changed.subscribe(), self.small.clone());
        async move {
            let say = |why: Problem| why.say(&lang);
            let place = place.map_err(say)?;
            match what.as_str() {
                LIST => {
                    let full = place.at(&path).map_err(say)?;
                    let list = move || {
                        let mut rows = place.list(&path)?;
                        for row in rows.iter_mut().filter(|row| row.size.is_some_and(|size| small::has(row.name(), size))) {
                            row.picture = format!("{SMALL}/{id}/{}", row.path);
                        }
                        Ok(rows)
                    };
                    Ok(listing(full, changed, lang.clone(), Arc::new(list)))
                }
                words::TRASH => Ok(listing(place.root().into(), changed, lang.clone(), Arc::new(move || place.list_trash(&title)))),
                words::FILE => {
                    let full = place.at(&path).map_err(say)?;
                    Source::open(&full, from, upto).await.map_err(|error| say(Problem::from(error).of(split(&path).1)))
                }
                SMALL => {
                    let own = small.of(place.at(&path).map_err(say)?).await.map_err(say)?;
                    Source::open(&own, from, upto).await.map_err(|error| say(error.into()))
                }
                ZIP => {
                    let paths = serde_json::from_str(&path).map_err(|_| say(Problem::new("gone")))?;
                    Ok(zip(place, paths, lang.clone()))
                }
                TREE => {
                    let lang = lang.clone();
                    Ok(Source::made(FileInfo::default(), move |mut out| async move {
                        let (send, mut lines) = mpsc::channel(64);
                        let walk = spawn_blocking(move || {
                            place.pieces(&path, &mut |piece| {
                                let line = serde_json::to_string(&piece).expect("a piece is JSON") + "\n";
                                send.blocking_send(line).map_err(|_| Problem::new("stopped"))
                            })
                        });
                        while let Some(line) = lines.recv().await {
                            out.write_all(line.as_bytes()).await.map_err(|error| error.to_string())?;
                        }
                        walk.await.map_err(|error| error.to_string())?.map_err(|why| why.say(&lang))
                    }))
                }
                _ => Err(say(Problem::new("gone"))),
            }
        }
    }

    /// Does this. `News::Did` says how it went.
    pub fn apply(&mut self, Change { lang, to }: Change, own: &str, ticket: Ticket) {
        if let Err(why) = self.start(to, &lang, own, ticket) {
            self.did(ticket, Err(why.say(&lang)));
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
        let asked = lang.to_string();
        match to {
            To::Make { place, folder, name } => work(&place, Box::new(move |own| own.make(&folder, &name).map(Value::from))),
            To::Rename { place, path, name } => work(&place, Box::new(move |own| own.rename(&path, &name).map(Value::from))),
            To::Trash { place, paths } => work(
                &place,
                Box::new(move |own| match own.trash(&paths) {
                    Err(why @ Problem { key: "noTrash" | "noTrashFor", .. }) => Ok(json!({ "cannot": why.say(&asked) })),
                    went => went.map(Value::from),
                }),
            ),
            To::PutBack { place, ids } => work(&place, Box::new(move |own| own.put_back(&ids).map(Value::from))),
            To::Empty { place, ids } => work(&place, Box::new(move |own| own.empty_trash(ids.as_deref()).map(|()| Value::Null))),
            To::Delete { place, paths } => work(&place, Box::new(move |own| own.delete(&paths).map(|()| Value::Null))),
            To::End { job } => {
                for own in self.jobs.extract_if(.., |own| own.shown.id == job).collect::<Vec<_>>() {
                    own.going.stop.store(true, Relaxed);
                    own.task.abort();
                    if own.shown.failed.is_none() {
                        self.did(own.ticket, Ok(json!(Brought::Not)));
                    }
                }
                self.did(ticket, Ok(Value::Null));
                Ok(())
            }
            To::Bring { place, folder, what, taken } => {
                let into = self.place(&place)?;
                let (from, keep) = match what {
                    What::Files { computer, place, paths, keep } if computer == own => (From::Here { place: self.place(&place)?, paths }, keep),
                    What::Files { computer, place, paths, .. } => (From::There { computer, place, paths }, true),
                    What::Offered { computer, view, offered } => (From::Window { computer, view, offered }, true),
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
                    (_, true) => Effect::Copy,
                    (_, false) => Effect::Move,
                };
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

    /// Returns how something that was asked for went.
    pub fn on_news(&mut self, news: News) -> Option<(Ticket, Result<Value, Why>)> {
        match news {
            News::Did(ticket, went) => {
                self.changed.send_replace(());
                return Some((ticket, went));
            }
            News::Job(id, JobNews::Ended(went)) => {
                self.changed.send_replace(());
                self.look();
                // One that was stopped has been answered
                let at = self.jobs.iter().position(|own| own.shown.id == id)?;
                let (ticket, brought) = match went {
                    Ok(paths) => (self.jobs.remove(at).ticket, Brought::Here(paths)),
                    Err(why) => {
                        self.jobs[at].shown.failed = Some(why);
                        (self.jobs[at].ticket, Brought::Not)
                    }
                };
                return Some((ticket, Ok(json!(brought))));
            }
            News::Job(_, JobNews::Going) => {}
            News::Looked(found) => self.found = found,
            News::Tick => self.look(),
        }
        None
    }
}
