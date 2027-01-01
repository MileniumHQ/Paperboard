//! Keeps a folder the same as on the other computers, for as long as it's there.
//!
//! Each computer that has the folder says all it knows of it, and then what's different, in lines that go on for as
//! long as there's a way between the two. Files are fetched by whoever lacks them.
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::{Arc, atomic::Ordering::Relaxed},
    thread,
    time::Duration,
};

use notify::{
    Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode},
};
use paper::{
    FileInfo,
    files::{Fetcher, Source, Why},
};
use serde::{Deserialize, Serialize};
use tokio::{
    io::AsyncWriteExt,
    sync::{Notify, mpsc, watch},
    task::{JoinHandle, spawn_blocking},
    time::{Instant, sleep, sleep_until, timeout},
};

use super::{Entries, Entry, Synced, Went};
use crate::{Problem, problem};

/// A file isn't taken for whole before nothing was written to it for this long, nor for deleted before it was gone for it.
const QUIET: Duration = Duration::from_secs(2);
/// How long looking through the folder rests, and how often it's done though the system says nothing. Both are longer
/// where it takes long.
const REST: Duration = Duration::from_secs(1);
const ANYWAY: Duration = Duration::from_secs(60);
/// After this long, what was changed here meanwhile has its turn before more files come.
const ROUND: Duration = Duration::from_secs(10);
/// How soon a computer that's away is tried again. One that doesn't have the folder may only just get it, so it's tried
/// soon at first, and then this often.
const AWAY: Duration = Duration::from_secs(5);
const STRANGER: Duration = Duration::from_secs(32);
/// How often something is said, so that a computer that went without a word is missed.
const BEAT: Duration = Duration::from_secs(20);
/// What couldn't be done is tried again this much later, at most.
const LATER: Duration = Duration::from_secs(30);
/// How many lines go out at once.
const LINES: usize = 2000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Line {
    /// What was said before doesn't count.
    Start,
    Has(String, Entry),
    /// That was all there is for now.
    All,
    Beat,
}

/// The computers that could have the folder.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Group {
    /// What this one is called.
    pub name: String,
    /// The IDs of the others.
    pub others: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// It's being looked through.
    #[default]
    Checking,
    /// No other computer that has it is there.
    Waiting,
    /// So many files aren't the same yet.
    Syncing(usize),
    Same,
    /// It can't be synced now.
    Paused,
}

/// Goes on for as long as someone has it.
pub struct Running {
    synced: Arc<Synced>,
    group: watch::Sender<Group>,
    /// It was looked through, so what's known of it can be said.
    ready: watch::Receiver<bool>,
    /// Another computer asked for it, so that one is there now.
    called: Arc<Notify>,
    stop: Arc<Notify>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.synced.stop.store(true, Relaxed);
        self.stop.notify_one();
    }
}

enum News {
    Has(String, Vec<(String, Entry)>, bool),
    Gone(String),
    Changed,
}

impl Running {
    /// The others are asked for `sync/<id>`, and for what comes after it: a file's path. `tell` hears how it goes, and
    /// what's wrong: why it's paused, or the files that can't be synced and why.
    pub fn start(synced: Synced, group: Group, fetcher: Fetcher, tell: impl FnMut(Status, BTreeMap<String, Problem>) + Send + 'static) -> Self {
        let (synced, group) = (Arc::new(synced), watch::channel(group).0);
        let (say_ready, ready) = watch::channel(false);
        let (called, stop) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
        let run = Run { synced: synced.clone(), group: group.subscribe(), ready: say_ready, called: called.clone(), fetcher, tell, told: None };
        let stopped = stop.clone();
        // Reading and writing a whole folder would hold up everything else
        thread::spawn(move || match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(runtime) => runtime.block_on(async {
                tokio::select! { () = run.run() => {}, () = stopped.notified() => {} }
            }),
            Err(error) => eprintln!("a folder isn't synced: {error}"),
        });
        Self { synced, group, ready, called, stop }
    }

    pub fn group_is(&self, group: Group) {
        self.group.send_if_modified(|own| std::mem::replace(own, group.clone()) != group);
    }

    /// What another computer asks for: all that's known of the folder, or the file at `path`.
    pub fn source(&self, path: &str, from: u64, upto: Option<u64>, lang: String) -> impl Future<Output = Result<Source, Why>> + Send + use<> {
        let (synced, ready, called, path) = (self.synced.clone(), self.ready.clone(), self.called.clone(), path.to_string());
        async move {
            let say = |why: Problem| why.say(&lang);
            if !*ready.borrow() {
                return Err(say(problem("notSynced")));
            }
            if path.is_empty() {
                called.notify_waiters();
                let info = FileInfo { live: true, ..Default::default() };
                return Ok(Source::made(info, |out| serve(synced, ready, out)));
            }
            let full = synced.folder().and_then(|folder| folder.at(&path)).map_err(say)?;
            Source::open(&full, from, upto).await.map_err(|error| say(Problem::from(error).of(crate::split(&path).1)))
        }
    }
}

/// Says what's known, and then what's different, until it can't be known anymore.
async fn serve(synced: Arc<Synced>, mut ready: watch::Receiver<bool>, mut out: tokio::io::DuplexStream) -> Result<(), Why> {
    let text = |lines: &[Line]| -> Result<String, Why> {
        lines.iter().map(|line| serde_json::to_string(line).map(|line| line + "\n").map_err(|error| error.to_string())).collect()
    };
    let (mut news, mut said) = (synced.news(), None);
    // What came before could have been cut off within a line
    out.write_all(format!("\n{}", text(&[Line::Start])?).as_bytes()).await.map_err(|error| error.to_string())?;
    loop {
        news.mark_unchanged();
        let (own, since) = (synced.clone(), said);
        let read = spawn_blocking(move || {
            let index = own.index();
            let is_new = |turn: u64| since.is_none_or(|since| turn > since);
            let lines = index.all().iter().filter(|(_, own)| is_new(own.turn)).map(|(path, own)| Line::Has(path.clone(), own.entry.clone()));
            (lines.collect::<Vec<_>>(), index.turn())
        });
        let (mut lines, turn) = read.await.map_err(|error| error.to_string())?;
        said = Some(turn);
        lines.push(Line::All);
        for some in lines.chunks(LINES) {
            out.write_all(text(some)?.as_bytes()).await.map_err(|error| error.to_string())?;
        }
        loop {
            tokio::select! {
                changed = news.changed() => match changed {
                    Ok(()) => break,
                    Err(_) => return Ok(()),
                },
                () = async { let _ = ready.wait_for(|own| !own).await; } => return Ok(()),
                () = sleep(BEAT) => out.write_all(text(&[Line::Beat])?.as_bytes()).await.map_err(|error| error.to_string())?,
            }
        }
    }
}

/// Hears what another computer has of it, over and over.
async fn listen(computer: String, id: String, fetcher: Fetcher, called: Arc<Notify>, news: mpsc::UnboundedSender<News>) {
    let mut wait = REST;
    loop {
        let mut was_there = false;
        let heard = async {
            let mut incoming = fetcher.get(format!("{computer}/sync/{id}"), "en").await?;
            let (mut rest, mut some, mut is_first, mut begun) = (Vec::new(), Vec::new(), true, false);
            while let Some(bytes) = incoming.next().await? {
                rest.extend(bytes);
                let Some(end) = rest.iter().rposition(|byte| *byte == b'\n') else { continue };
                let whole: Vec<u8> = rest.drain(..=end).collect();
                for line in whole.split(|byte| *byte == b'\n').filter(|line| !line.is_empty()) {
                    match serde_json::from_slice(line) {
                        Ok(Line::Start) => (some, is_first, begun) = (Vec::new(), true, true),
                        Ok(Line::Has(path, entry)) if begun => some.push((path, entry)),
                        Ok(Line::All) if begun => {
                            was_there = true;
                            // quiet: it isn't synced anymore
                            let _ = news.send(News::Has(computer.clone(), std::mem::take(&mut some), is_first));
                            is_first = false;
                        }
                        Ok(_) => {}
                        // It was cut off, and all of it comes again after that
                        Err(_) => begun = false,
                    }
                }
            }
            Ok::<_, Why>(())
        };
        if let Err(why) = heard.await
            && was_there
        {
            eprintln!("a synced folder isn't heard of from another computer for now: {why}");
        }
        if was_there && news.send(News::Gone(computer.clone())).is_err() {
            return;
        }
        // quiet: it's tried again either way
        let _ = timeout(if was_there { AWAY } else { wait }, called.notified()).await;
        wait = if was_there { REST } else { STRANGER.min(wait * 2) };
    }
}

struct Run<T> {
    synced: Arc<Synced>,
    group: watch::Receiver<Group>,
    ready: watch::Sender<bool>,
    called: Arc<Notify>,
    fetcher: Fetcher,
    tell: T,
    told: Option<(Status, BTreeMap<String, Problem>)>,
}

/// Another computer that has the folder.
struct Peer {
    has: Entries,
    /// It said something new since this folder was last made the same.
    is_new: bool,
}

/// Stops when it's let go of.
struct Task(JoinHandle<()>);

impl Drop for Task {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl<T: FnMut(Status, BTreeMap<String, Problem>)> Run<T> {
    fn say(&mut self, status: Status, troubles: BTreeMap<String, Problem>) {
        let now = (status, troubles);
        if self.told.as_ref() != Some(&now) {
            (self.tell)(now.0.clone(), now.1.clone());
            self.told = Some(now);
        }
    }

    fn watch(&self, news: mpsc::UnboundedSender<News>) -> notify::Result<RecommendedWatcher> {
        let hear = move |event: notify::Result<notify::Event>| {
            // Reading it is an event too
            let is_read = event.is_ok_and(|event| matches!(event.kind, EventKind::Access(kind) if kind != AccessKind::Close(AccessMode::Write)));
            if !is_read {
                // quiet: it isn't synced anymore
                let _ = news.send(News::Changed);
            }
        };
        let mut watcher = RecommendedWatcher::new(hear, Config::default().with_follow_symlinks(false))?;
        watcher.watch(self.synced.root(), RecursiveMode::Recursive)?;
        Ok(watcher)
    }

    async fn run(mut self) {
        let (say, mut heard) = mpsc::unbounded_channel();
        let (mut peers, mut tasks): (HashMap<String, Peer>, HashMap<String, Task>) = Default::default();
        let (mut watcher, mut is_unwatched) = (None, false);
        let (mut due, mut rests, mut fails) = (Instant::now(), Instant::now(), 0);
        let (mut here, mut there): (BTreeMap<_, _>, HashMap<String, BTreeMap<_, _>>) = Default::default();
        loop {
            if self.group.has_changed().unwrap_or(false) || tasks.is_empty() {
                let group = self.group.borrow_and_update().clone();
                self.synced.call(&group.name);
                tasks.retain(|id, _| group.others.contains(id));
                peers.retain(|id, _| group.others.contains(id));
                for id in group.others {
                    let listening = listen(id.clone(), self.synced.id().into(), self.fetcher.clone(), self.called.clone(), say.clone());
                    tasks.entry(id).or_insert_with(|| Task(tokio::spawn(listening)));
                }
            }
            let mut again = false;
            if due.max(rests) <= Instant::now() {
                if watcher.is_none() {
                    // Before it's looked through, so that nothing is missed in between
                    watcher = match self.watch(say.clone()) {
                        Ok(watcher) => Some(watcher),
                        Err(error) => {
                            if !std::mem::replace(&mut is_unwatched, true) {
                                eprintln!("{} is only looked through now and then: {error}", self.synced.root().display());
                            }
                            None
                        }
                    };
                }
                let since = Instant::now();
                match self.synced.scan(QUIET) {
                    Ok(went) => {
                        (here, again) = (went.troubles, went.again);
                        self.ready.send_if_modified(|own| !std::mem::replace(own, true));
                    }
                    Err(why) => {
                        // Another disk may be there next time
                        watcher = None;
                        self.ready.send_if_modified(|own| std::mem::replace(own, false));
                        self.say(Status::Paused, [(String::new(), why)].into());
                        sleep(AWAY).await;
                        continue;
                    }
                }
                let took = since.elapsed();
                (rests, due) = (Instant::now() + REST.max(took * 10), Instant::now() + ANYWAY.max(took * 50));
                // What couldn't be done is tried again too
                peers.values_mut().for_each(|peer| peer.is_new = true);
            }
            self.count(&peers, &here, &there);
            let mut is_behind = false;
            for (id, peer) in peers.iter_mut().filter(|(_, peer)| peer.is_new) {
                match self.pull(id, &peer.has).await {
                    Ok(went) => {
                        peer.is_new = false;
                        is_behind |= went.again;
                        there.insert(id.clone(), went.troubles);
                        // It had its turn
                        if went.done > 0 && went.again {
                            fails = 0;
                        }
                    }
                    // It's looked through again at once, which says why
                    Err(why) => {
                        eprintln!("{}: {why}", self.synced.root().display());
                        (due, again) = (Instant::now(), true);
                    }
                }
            }
            there.retain(|id, _| peers.contains_key(id));
            self.count(&peers, &here, &there);
            if is_behind {
                due = due.min(Instant::now() + LATER.min(REST * 2_u32.pow(fails)));
                fails = (fails + 1).min(5);
            } else {
                fails = 0;
            }
            if again {
                due = due.min(Instant::now() + REST);
            }
            tokio::select! {
                Some(news) = heard.recv() => {
                    let mut next = Some(news);
                    while let Some(news) = next {
                        match news {
                            News::Changed => due = due.min(Instant::now()),
                            News::Gone(id) => drop(peers.remove(&id)),
                            News::Has(id, some, is_first) => {
                                let peer = peers.entry(id).or_insert(Peer { has: Entries::new(), is_new: true });
                                if is_first {
                                    peer.has.clear();
                                }
                                peer.is_new |= is_first || !some.is_empty();
                                peer.has.extend(some);
                            }
                        }
                        next = heard.try_recv().ok();
                    }
                }
                () = sleep_until(due.max(rests)) => {}
                changed = self.group.changed() => if changed.is_err() { return },
            }
        }
    }

    async fn pull(&self, computer: &str, has: &Entries) -> crate::Result<Went> {
        let (id, fetcher) = (self.synced.id(), &self.fetcher);
        let get = |path: String, to: PathBuf| {
            let (file, fetcher) = (format!("{computer}/sync/{id}/{path}"), fetcher.clone());
            async move { fetcher.get(file, "en").await?.save(to, watch::channel(0).0).await }
        };
        self.synced.pull(has, get, std::time::Instant::now() + ROUND).await
    }

    fn count(&mut self, peers: &HashMap<String, Peer>, here: &BTreeMap<String, Problem>, there: &HashMap<String, BTreeMap<String, Problem>>) {
        let troubles: BTreeMap<_, _> = there.values().flatten().chain(here).map(|(path, why)| (path.clone(), why.clone())).collect();
        let left: usize = peers.values().map(|peer| self.synced.apart(&peer.has)).map(|(get, give)| get.max(give)).max().unwrap_or_default();
        let status = match left {
            _ if peers.is_empty() => Status::Waiting,
            // Those that can't be aren't on their way
            _ if left <= troubles.len() => Status::Same,
            _ => Status::Syncing(left),
        };
        self.say(status, troubles);
    }
}
