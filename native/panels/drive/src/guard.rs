//! The folders that are backed up: when the next backup of each is due, and how the last one went. The
//! daemon makes them. One runs at a time, and one whose disk isn't here waits for it.
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    sync::Arc,
    time::SystemTime,
};

use paper::{
    BackupAt, BackupNews, BackupPlace, BackupStep, BackupWant,
    backups::{Backups, NoBackup},
    files::Why,
};
use serde_json::Value;
use tokio::{
    sync::mpsc::UnboundedSender,
    task::{JoinHandle, spawn_blocking},
};

use crate::{
    folder::{Folder, TRASH, milliseconds, random, split},
    kept::under,
    own::{News, Ticket},
    problem::{Problem, Result, problem},
    saved::Saved,
    words::{Backing, Guarded, Guarding, Last, OnDisk, Version, Versions},
};

/// How often one can be made, in hours.
pub const HOURS: [u32; 6] = [1, 3, 6, 12, 24, 168];
/// The most that are kept.
pub const MOST: u32 = 100;
/// What tells a backup that was due from one that someone made, which isn't removed for being old. v0.5's own.
pub const SCHEDULED: &str = "Scheduled";

const HOUR: u64 = 60 * 60 * 1000;
/// One that failed is tried again this soon, in milliseconds.
const AGAIN: u64 = 15 * 60 * 1000;

pub enum GuardNews {
    Going(Backing),
    Ended {
        id: String,
        went: Result<usize, Why>,
    },
    Found {
        look: Look,
        number: u64,
        versions: Versions,
    },
    /// Something was done, and this one is guarded from now on.
    Guarded(Ticket, Box<Guarded>),
    /// Something was done with the backups of this one, and whether it has none now.
    Did {
        ticket: Ticket,
        went: Result<(), Why>,
        id: String,
        none: bool,
    },
}

/// What's needed to back one up now.
pub struct Here {
    pub place: Arc<Folder>,
    pub name: String,
}

/// What someone looks back at, and in which language.
type Look = (String, String);

struct Looked {
    /// Of the last time it was asked for. An older answer doesn't count.
    number: u64,
    versions: Option<Versions>,
}

pub struct Guard {
    all: Arc<Saved<Guarded>>,
    backups: Backups,
    news: UnboundedSender<News>,
    going: Option<(Backing, JoinHandle<()>)>,
    /// Those that someone wants a backup of now.
    asked: VecDeque<String>,
    /// When each last ended, for when that can't be saved.
    ended: HashMap<String, u64>,
    looked: HashMap<Look, Looked>,
    last: u64,
    places: Vec<BackupPlace>,
    kept_at: BTreeMap<String, String>,
}

pub fn now() -> u64 {
    milliseconds(SystemTime::now())
}

impl Guarded {
    /// One further off than its schedule was set by a clock that was wrong.
    fn is_due(&self, now: u64) -> bool {
        !self.stopped && (self.next <= now || self.next - now > u64::from(self.every_hours) * HOUR)
    }

    /// It's this folder, or that's in it.
    pub fn has(&self, place: &str, path: &str) -> bool {
        self.place == place && (self.path.is_empty() || under(path, &self.path).is_some())
    }

    /// What a path in its place is called in its backups.
    pub fn inside(&self, path: &str) -> String {
        path.strip_prefix(&self.path).unwrap_or(path).trim_start_matches('/').into()
    }
}

/// Which one has the backups of this: the innermost that's still backed up, or else that was.
pub fn guards<'a>(all: &'a [Guarded], place: &str, path: &str) -> Option<&'a Guarded> {
    all.iter().filter(|own| own.has(place, path)).max_by_key(|own| (!own.stopped, own.path.len()))
}

/// Follows what was moved. These are the place and the path, and the disk it's on now.
pub fn moved(all: &Saved<Guarded>, from: (&str, &str), to: (&str, &str), disk: &Option<OnDisk>) -> Result<()> {
    all.change(|all| {
        for own in all.iter_mut().filter(|own| own.place == from.0) {
            if let Some(rest) = under(&own.path, from.1) {
                (own.path, own.place, own.disk) = (format!("{}{rest}", to.1), to.0.into(), disk.clone());
            }
        }
    })
}

impl Guard {
    pub fn new(all: Saved<Guarded>, backups: Backups, news: UnboundedSender<News>) -> Self {
        Self {
            all: Arc::new(all),
            backups,
            news,
            going: None,
            asked: VecDeque::new(),
            ended: HashMap::new(),
            looked: HashMap::new(),
            last: 0,
            places: Vec::new(),
            kept_at: BTreeMap::new(),
        }
    }

    pub fn saved(&self) -> Arc<Saved<Guarded>> {
        self.all.clone()
    }

    pub fn all(&self) -> Result<Vec<Guarded>> {
        self.all.all()
    }

    pub fn backing(&self) -> Option<Backing> {
        self.going.as_ref().map(|(backing, _)| backing.clone())
    }

    /// Whether there's anything to do without a window.
    pub fn has_work(&self) -> bool {
        // One that can't be read may
        self.all().map_or(true, |all| all.iter().any(|own| !own.stopped))
    }

    /// Where backups can be kept is different.
    pub fn places_are(&mut self, places: &[BackupPlace], kept_at: &BTreeMap<String, String>) -> Result<()> {
        let is_back = |own: &BackupPlace| own.here && self.places.iter().any(|was| was.id == own.id && !was.here);
        let back: HashSet<_> = places.iter().filter(|own| is_back(own)).map(|own| own.id.clone()).collect();
        (self.places, self.kept_at) = (places.into(), kept_at.clone());
        self.look_again();
        // What failed for want of one goes on at once
        let waits = |own: &Guarded| own.last.as_ref().is_some_and(|last| last.error.is_some()) && self.kept_at(&own.id).is_some_and(|at| back.contains(at));
        self.all.change(|all| all.iter_mut().filter(|own| waits(own)).for_each(|own| own.next = 0))
    }

    /// Where its next backup goes: one that has no place of its own goes where Drive's do.
    fn kept_at(&self, id: &str) -> Option<&String> {
        self.kept_at.get(id).or_else(|| self.kept_at.get(""))
    }

    fn find(&self, id: &str) -> Result<Guarded> {
        self.all()?.into_iter().find(|own| own.id == id).ok_or(problem("notGuarded"))
    }

    fn set(&self, id: &str, how: impl FnOnce(&mut Guarded)) -> Result<()> {
        self.all.change(|all| {
            if let Some(own) = all.iter_mut().find(|own| own.id == id) {
                how(own);
            }
        })
    }

    // Making them

    /// Begins the next one that's due, unless one is under way. `here` says where it is, when its disk is there.
    pub fn advance(&mut self, here: impl Fn(&Guarded) -> Option<Here>) {
        if self.going.is_some() {
            return;
        }
        // quiet: the windows say that they can't be read
        let Ok(all) = self.all() else { return };
        let asked = std::iter::from_fn(|| self.asked.pop_front()).find_map(|id| all.iter().find(|own| own.id == id));
        let (now, by_hand) = (now(), asked.is_some());
        let rests = |own: &Guarded| self.ended.get(&own.id).is_some_and(|ended| (*ended..ended + AGAIN.min(HOUR)).contains(&now) && own.next <= *ended);
        let due = || all.iter().filter(|own| own.is_due(now) && !rests(own)).find_map(|own| Some((own, here(own)?)));
        let Some((own, here)) = asked.and_then(|own| Some((own, here(own)?))).or_else(due) else { return };
        let (own, backups, news, at) = (own.clone(), self.backups.clone(), self.news.clone(), self.kept_at(&own.id).cloned());
        let backing = Backing { id: own.id.clone(), percent: None };
        let mut shown = backing.clone();
        let task = tokio::spawn(async move {
            let going = |heard: BackupNews| {
                if let BackupNews::Going { step: BackupStep::Packing, done, of } = heard {
                    let percent = Some((done * 100).checked_div(of).unwrap_or_default().min(100) as u8);
                    if percent > shown.percent {
                        shown.percent = percent;
                        // quiet: the panel is ending
                        let _ = news.send(News::Guard(GuardNews::Going(shown.clone())));
                    }
                }
            };
            let went = back_up(&backups, &own, here, by_hand, at, going).await;
            // quiet: the panel is ending
            let _ = news.send(News::Guard(GuardNews::Ended { id: own.id, went }));
        });
        self.going = Some((backing, task));
    }

    fn end(&mut self, id: &str) {
        if let Some((_, task)) = self.going.take_if(|(own, _)| own.id == id) {
            task.abort();
        }
        self.asked.retain(|own| own != id);
    }

    // What's asked for

    /// Backs up a folder from now on.
    pub fn guard(&self, own: Guarded, at: String, ticket: Ticket) -> Result<()> {
        check(own.every_hours, own.keep)?;
        let was = self.all()?.into_iter().find(|was| (&was.place, &was.path) == (&own.place, &own.path));
        // It goes on with the backups it had
        let (id, kept) = match was {
            Some(was) if !was.stopped => return Err(problem("guardedAlready")),
            Some(was) => (was.id, was.kept),
            None => (random(8)?, Vec::new()),
        };
        let own = Guarded { id, kept, next: 0, ..own };
        let (backups, news) = (self.backups.clone(), self.news.clone());
        tokio::spawn(async move {
            // quiet: the panel is ending
            let _ = news.send(match backups.keep_at(Some(own.id.clone()), at, &own.lang).await {
                Ok(()) => News::Guard(GuardNews::Guarded(ticket, Box::new(own))),
                Err(no) => News::Did(ticket, Err(no.why)),
            });
        });
        Ok(())
    }

    /// Changes one. `News` answers.
    pub fn change(&mut self, id: String, what: Guarding, lang: String, ticket: Ticket) -> Result<()> {
        let (own, backups) = (self.find(&id)?, self.backups.clone());
        match what {
            Guarding::Every(hours) => {
                check(hours, own.keep)?;
                self.set(&id, |own| {
                    // One that failed is tried again when it would have been
                    if let Some(Last { at, error: None, .. }) = own.last {
                        own.next = at + u64::from(hours) * HOUR;
                    }
                    (own.every_hours, own.lang) = (hours, lang);
                })?;
            }
            Guarding::Keep(keep) => {
                check(own.every_hours, keep)?;
                self.set(&id, |own| (own.keep, own.lang) = (keep, lang))?;
            }
            Guarding::Now => {
                self.set(&id, |own| own.lang = lang)?;
                if !self.asked.contains(&id) && self.backing().is_none_or(|own| own.id != id) {
                    self.asked.push_back(id);
                }
            }
            Guarding::At(place) => {
                self.with(ticket, id.clone(), async move { backups.keep_at(Some(id), place, &lang).await.map(|()| false).map_err(|no| no.why) });
                return Ok(());
            }
            Guarding::Stop => {
                self.set(&id, |own| own.stopped = true)?;
                self.end(&id);
                self.with(ticket, id, async move { Ok(has_none(&backups, &own, &lang).await) });
                return Ok(());
            }
            Guarding::Forget => {
                if !own.stopped {
                    return Err(problem("stillGuarded"));
                }
                self.with(ticket, id, async move {
                    let versions = find(&backups, &own, &lang).await;
                    for version in &versions.all {
                        backups.remove(own.at(version), &lang).await.map_err(|no| no.why)?;
                    }
                    match versions.unread.into_iter().next() {
                        Some((_, why)) => Err(why),
                        None => Ok(true),
                    }
                });
                return Ok(());
            }
        }
        // quiet: the panel is ending
        let _ = self.news.send(News::Did(ticket, Ok(Value::Null)));
        Ok(())
    }

    pub fn remove(&self, at: BackupAt, lang: String, ticket: Ticket) -> Result<()> {
        let (own, backups) = (self.find(at.target.as_deref().unwrap_or_default())?, self.backups.clone());
        self.with(ticket, own.id.clone(), async move {
            backups.remove(at, &lang).await.map_err(|no| no.why)?;
            Ok(has_none(&backups, &own, &lang).await)
        });
        Ok(())
    }

    /// Does something with the backups of one. It says whether there are none anymore.
    fn with(&self, ticket: Ticket, id: String, work: impl Future<Output = Result<bool, Why>> + Send + 'static) {
        let news = self.news.clone();
        tokio::spawn(async move {
            let went = work.await;
            let none = went == Ok(true);
            // quiet: the panel is ending
            let _ = news.send(News::Guard(GuardNews::Did { ticket, went: went.map(drop), id, none }));
        });
    }

    /// This place isn't in Drive anymore.
    pub fn stop_place(&mut self, place: &str) -> Result<()> {
        let gone: Vec<_> = self.all()?.into_iter().filter(|own| own.place == place).map(|own| own.id).collect();
        gone.iter().for_each(|id| self.end(id));
        self.all.change(|all| all.iter_mut().filter(|own| own.place == place).for_each(|own| own.stopped = true))
    }

    // Looking back

    /// These are all that windows look at now.
    pub fn look(&mut self, looks: HashSet<Look>) {
        self.looked.retain(|look, _| looks.contains(look));
        for look in looks {
            if !self.looked.contains_key(&look) {
                self.looked.insert(look.clone(), Looked { number: 0, versions: None });
                self.find_versions(look);
            }
        }
    }

    fn look_again(&mut self) {
        self.looked.keys().cloned().collect::<Vec<_>>().into_iter().for_each(|look| self.find_versions(look));
    }

    fn find_versions(&mut self, look: Look) {
        self.last += 1;
        let number = self.last;
        if let Some(looked) = self.looked.get_mut(&look) {
            looked.number = number;
        }
        // One that isn't here anymore has none
        let own = self.find(&look.0).unwrap_or_else(|_| Guarded { id: look.0.clone(), ..Default::default() });
        let (backups, news) = (self.backups.clone(), self.news.clone());
        tokio::spawn(async move {
            let versions = find(&backups, &own, &look.1).await;
            // quiet: the panel is ending
            let _ = news.send(News::Guard(GuardNews::Found { look, number, versions }));
        });
    }

    pub fn versions(&self) -> impl Iterator<Item = (&Look, &Versions)> {
        self.looked.iter().filter_map(|(look, own)| Some((look, own.versions.as_ref()?)))
    }

    /// Returns what's to be said to whoever asked for something.
    pub fn on_news(&mut self, news: GuardNews) -> Option<(Ticket, Result<Value, Why>)> {
        match news {
            GuardNews::Going(backing) => {
                if let Some((own, _)) = self.going.as_mut().filter(|(own, _)| own.id == backing.id) {
                    *own = backing;
                }
            }
            GuardNews::Ended { id, went } => {
                // One that was stopped just before isn't it
                self.going.take_if(|(own, _)| own.id == id)?;
                let (now, at) = (now(), self.kept_at(&id).cloned());
                self.ended.insert(id.clone(), now);
                let saved = self.set(&id, |own| {
                    let hours = u64::from(own.every_hours) * HOUR;
                    own.next = now + if went.is_err() { hours.min(AGAIN) } else { hours };
                    // Also one that failed, which can have got there all the same
                    if let Some(at) = at.filter(|at| !own.kept.contains(at)) {
                        own.kept.push(at);
                    }
                    let (left_out, error) = went.map_or_else(|why| (0, Some(why)), |left_out| (left_out, None));
                    own.last = Some(Last { at: now, error, left_out });
                });
                if let Err(why) = saved {
                    eprintln!("how a backup went can't be kept: {}", why.say("en"));
                }
                self.look_again();
            }
            GuardNews::Found { look, number, versions } => {
                if let Some(looked) = self.looked.get_mut(&look).filter(|own| own.number == number) {
                    looked.versions = Some(versions);
                }
            }
            GuardNews::Guarded(ticket, own) => {
                let lang = own.lang.clone();
                let saved = self.all.change(|all| {
                    all.retain(|was| was.id != own.id);
                    all.push(*own);
                });
                return Some((ticket, saved.map(|()| Value::Null).map_err(|why| why.say(&lang))));
            }
            GuardNews::Did { ticket, went, id, none } => {
                if none && let Err(why) = self.all.change(|all| all.retain(|own| own.id != id || !own.stopped)) {
                    eprintln!("a folder without backups stays among those that have some: {}", why.say("en"));
                }
                self.look_again();
                return Some((ticket, went.map(|()| Value::Null)));
            }
        }
        None
    }
}

impl Guarded {
    pub fn at(&self, version: &Version) -> BackupAt {
        BackupAt { place: version.place.clone(), target: Some(self.id.clone()), id: version.info.id.clone() }
    }
}

fn check(every_hours: u32, keep: u32) -> Result<()> {
    if HOURS.contains(&every_hours) && (1..=MOST).contains(&keep) { Ok(()) } else { Err(Problem::gone()) }
}

/// Its backups, wherever they are.
async fn find(backups: &Backups, own: &Guarded, lang: &str) -> Versions {
    let mut found = Versions::default();
    let went = backups
        .list(Some(own.id.clone()), lang, |(place, all)| match all {
            Ok(all) => found.all.extend(all.into_iter().map(|info| Version { place: place.clone(), info })),
            Err(why) => found.unread.push((place, why)),
        })
        .await;
    if let Err(no) = went {
        found.unread.push((String::new(), no.why));
    }
    // What was never kept there isn't missing. v0.5 doesn't say where it was
    found.unread.retain(|(place, _)| own.kept.is_empty() || place.is_empty() || own.kept.contains(place));
    found.all.sort_by(|a, b| (b.info.made, &b.info.id).cmp(&(a.info.made, &a.info.id)));
    found
}

async fn has_none(backups: &Backups, own: &Guarded, lang: &str) -> bool {
    let found = find(backups, own, lang).await;
    found.all.is_empty() && found.unread.is_empty()
}

/// Returns how many files couldn't be read.
async fn back_up(backups: &Backups, own: &Guarded, here: Here, by_hand: bool, at: Option<String>, news: impl FnMut(BackupNews)) -> Result<usize, Why> {
    let say = |why: Problem| why.say(&own.lang);
    let (path, name) = (own.path.clone(), here.name.clone());
    let folder = spawn_blocking(move || {
        let folder = here.place.at(&path).ok().filter(|folder| folder.is_dir()).ok_or_else(|| problem("goneNow").of(&here.name))?;
        // A disk that isn't there can leave an empty folder, and backups of that would push out the good ones
        let is_empty = std::fs::read_dir(&folder)?.all(|entry| entry.is_ok_and(|entry| entry.file_name() == TRASH));
        if is_empty { Err(problem("emptyNow").of(&here.name)) } else { Ok(folder) }
    });
    let folder = folder.await.map_err(|error| error.to_string())?.map_err(say)?;
    let want = BackupWant::Make {
        target: Some(own.id.clone()),
        name: Some(name),
        label: (!by_hand).then(|| SCHEDULED.into()),
        root: Some(folder.to_string_lossy().into_owned()),
        paths: vec![String::new()],
        exclude: Vec::new(),
        skip: vec![TRASH.into()],
        data: Value::Null,
    };
    let (_, left_out) = backups.make(want, &own.lang, news).await.map_err(|NoBackup { why, .. }| why)?;
    if !by_hand {
        let found = find(backups, own, &own.lang).await;
        let old = found.all.iter().filter(|own| Some(&own.place) == at.as_ref() && own.info.label.as_deref() == Some(SCHEDULED) && !own.info.damaged);
        for version in old.skip(own.keep as usize) {
            backups.remove(own.at(version), &own.lang).await.map_err(|no| say(problem("notPruned").with("error", no.why)))?;
        }
    }
    Ok(left_out.len())
}

/// What a folder is called in its backups. A place that is one has its own name.
pub fn name_of(own: &Guarded, place: &str) -> String {
    if own.path.is_empty() { place.into() } else { split(&own.path).1.into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guarded(path: &str) -> Guarded {
        Guarded { id: path.into(), place: "drive".into(), path: path.into(), every_hours: 1, keep: 3, ..Default::default() }
    }

    #[test]
    fn what_v05_kept_goes_on() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("protected.json");
        let was = r#"[{"id":"00ff","place":"disk:x","path":"Trip/Photos","disk":{"id":"disk:x","name":"Stick"},"everyHours":24,"keep":14,"next":1766500000000,"last":{"at":1766413600000,"error":null},"later":1}]"#;
        std::fs::write(&file, was).unwrap();
        let all = Saved::new(file.clone());
        moved(&all, ("disk:x", "Trip"), ("drive", "Old/Trip"), &None).unwrap();
        // One whose name only begins the same stays
        moved(&all, ("drive", "Old/Tri"), ("drive", "No"), &None).unwrap();
        let now: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let mut wanted: Value = serde_json::from_str(was).unwrap();
        (wanted[0]["place"], wanted[0]["path"], wanted[0]["disk"], wanted[0]["lang"]) = ("drive".into(), "Old/Trip/Photos".into(), Value::Null, "".into());
        assert_eq!(now, wanted);
    }

    #[test]
    fn a_wrong_clock_does_not_put_one_off() {
        let due = |next: u64, stopped: bool| Guarded { next, stopped, ..guarded("a") }.is_due(100 * HOUR);
        assert_eq!([due(100 * HOUR, false), due(101 * HOUR, false), due(102 * HOUR, false), due(0, true)], [true, false, true, false]);
    }

    #[test]
    fn the_innermost_that_goes_on_has_the_versions() {
        let all = [guarded("a"), Guarded { stopped: true, ..guarded("a/b") }, guarded("a/c")];
        let found = |path: &str| guards(&all, "drive", path).map(|own| (own.id.as_str(), own.inside(path)));
        assert_eq!(found("a/b/x"), Some(("a", "b/x".into())));
        assert_eq!(found("a/c"), Some(("a/c", String::new())));
        assert_eq!(found("ab"), None);
        assert_eq!(guards(&all, "other", "a"), None);
    }
}
