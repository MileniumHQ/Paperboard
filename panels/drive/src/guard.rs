//! The folders that are backed up: when the next backup of each is due, and how the last one went. The
//! daemon makes them. One runs at a time, and one whose disk isn't here waits for it.
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    sync::Arc,
    time::SystemTime,
};

use folders::{Folder, TRASH, milliseconds, random, split};
use paper::{
    BackupAt, BackupNews, BackupPlace, BackupStep, BackupWant, as_is,
    backups::{Backups, HOURS, Looked, MOST, NoBackup, Versions},
    files::Why,
    panel::{Panel, Reports},
};
use serde_json::Value;
use tokio::{
    sync::mpsc::UnboundedSender,
    task::{JoinHandle, spawn_blocking},
};

use crate::{
    kept::under,
    own::{News, Ticket},
    problem::{Problem, Result, problem},
    saved::Saved,
    words::{Backing, Guarded, Guarding, Last, OnDisk},
};

/// What tells a backup that was due from one that someone made, which isn't removed for being old. v0.5's own.
pub const SCHEDULED: &str = "Scheduled";

const HOUR: u64 = 60 * 60 * 1000;
/// One that failed is tried again this soon, in milliseconds.
const AGAIN: u64 = 15 * 60 * 1000;

pub enum GuardNews {
    Going(Backing),
    Ended {
        id: String,
        name: String,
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

pub struct Guard {
    all: Arc<Saved<Guarded>>,
    backups: Backups,
    reports: Reports,
    news: UnboundedSender<News>,
    going: Option<(Backing, JoinHandle<()>)>,
    /// Those that someone wants a backup of now.
    asked: VecDeque<String>,
    /// Whoever waits until there's one of this folder, and their language.
    waiting: Vec<(String, Ticket, String)>,
    /// When each last ended, for when that can't be saved.
    ended: HashMap<String, u64>,
    looked: Looked<Look>,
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
    pub fn new(all: Saved<Guarded>, panel: &Panel, news: UnboundedSender<News>) -> Self {
        Self {
            all: Arc::new(all),
            backups: panel.backups(),
            reports: panel.reports(),
            news,
            going: None,
            asked: VecDeque::new(),
            waiting: Vec::new(),
            ended: HashMap::new(),
            looked: Looked::default(),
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
        // One that begins before it's known where backups go would leave its old ones there
        if self.going.is_some() || self.places.is_empty() {
            return;
        }
        // quiet: the windows say that they can't be read
        let Ok(all) = self.all() else { return };
        // One whose disk isn't here waits for it
        let asked = self.asked.iter().find_map(|id| all.iter().find(|own| own.id == *id).and_then(|own| Some((own, here(own)?))));
        let (now, by_hand) = (now(), asked.is_some());
        let rests = |own: &Guarded| self.ended.get(&own.id).is_some_and(|ended| (*ended..ended + AGAIN.min(HOUR)).contains(&now) && own.next <= *ended);
        let due = || all.iter().filter(|own| own.is_due(now) && !rests(own)).find_map(|own| Some((own, here(own)?)));
        let Some((own, here)) = asked.or_else(due) else { return };
        self.asked.retain(|id| *id != own.id);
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
            let name = here.name.clone();
            let went = back_up(&backups, &own, here, by_hand, at, going).await;
            // quiet: the panel is ending
            let _ = news.send(News::Guard(GuardNews::Ended { id: own.id, name, went }));
        });
        self.going = Some((backing, task));
    }

    fn end(&mut self, id: &str) {
        if let Some((_, task)) = self.going.take_if(|(own, _)| own.id == id) {
            task.abort();
        }
        self.asked.retain(|own| own != id);
        self.reports.fixed(&format!("backup/{id}"));
        self.tell_waiting(id, |lang| Err(folders::problem("stopped").say(lang)));
    }

    fn tell_waiting(&mut self, id: &str, how: impl Fn(&str) -> Result<Value, Why>) {
        for (_, ticket, lang) in self.waiting.extract_if(.., |own| own.0 == id) {
            // quiet: the panel is ending
            let _ = self.news.send(News::Did(ticket, how(&lang)));
        }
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

    /// The one that's of just this folder, and is still backed up.
    pub fn of(&self, place: &str, path: &str) -> Result<Option<Guarded>> {
        Ok(self.all()?.into_iter().find(|own| !own.stopped && (own.place.as_str(), own.path.as_str()) == (place, path)))
    }

    /// Makes a backup of this one now, or waits for the one that's being made. `News` says when it's there.
    pub fn back_up(&mut self, id: String, lang: String, ticket: Ticket) -> Result<()> {
        self.ask(&id, lang.clone())?;
        self.waiting.push((id, ticket, lang));
        Ok(())
    }

    fn ask(&mut self, id: &str, lang: String) -> Result<()> {
        self.set(id, |own| own.lang = lang)?;
        if !self.asked.iter().any(|own| own == id) && self.backing().is_none_or(|own| own.id != id) {
            self.asked.push_back(id.into());
        }
        Ok(())
    }

    /// How often it's backed up, and how many are kept.
    pub fn schedule(&self, id: &str, every_hours: u32, keep: u32, lang: String) -> Result<()> {
        check(every_hours, keep)?;
        self.set(id, |own| {
            // One that failed is tried again when it would have been
            if let Some(Last { at, error: None, .. }) = own.last {
                own.next = at + u64::from(every_hours) * HOUR;
            }
            (own.every_hours, own.keep, own.lang) = (every_hours, keep, lang);
        })
    }

    /// Changes one. `News` answers.
    pub fn change(&mut self, id: String, what: Guarding, lang: String, ticket: Ticket) -> Result<()> {
        let (own, backups) = (self.find(&id)?, self.backups.clone());
        match what {
            Guarding::Every(hours) => self.schedule(&id, hours, own.keep, lang)?,
            Guarding::Keep(keep) => self.schedule(&id, own.every_hours, keep, lang)?,
            Guarding::Now => self.ask(&id, lang)?,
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
                    let versions = backups.versions(Some(own.id), &own.kept, &lang).await;
                    for version in &versions.all {
                        backups.remove(version.at(), &lang).await.map_err(|no| no.why)?;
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
        let find = Finds { all: &self.all, backups: &self.backups, news: &self.news };
        self.looked.look(looks, |look, number| find.versions(look, number));
    }

    fn look_again(&mut self) {
        let find = Finds { all: &self.all, backups: &self.backups, news: &self.news };
        self.looked.again(|look, number| find.versions(look, number));
    }

    pub fn versions(&self) -> impl Iterator<Item = (&Look, &Versions)> {
        self.looked.iter()
    }

    /// Returns what's to be said to whoever asked for something.
    pub fn on_news(&mut self, news: GuardNews) -> Option<(Ticket, Result<Value, Why>)> {
        match news {
            GuardNews::Going(backing) => {
                if let Some((own, _)) = self.going.as_mut().filter(|(own, _)| own.id == backing.id) {
                    *own = backing;
                }
            }
            GuardNews::Ended { id, name, went } => {
                // One that was stopped just before isn't it
                self.going.take_if(|(own, _)| own.id == id)?;
                self.tell_waiting(&id, |_| went.clone().map(|_| Value::Null));
                let key = format!("backup/{id}");
                match &went {
                    Ok(_) => self.reports.fixed(&key),
                    Err(why) => self.reports.wrong(&key, &problem("backupFailed").of(name), as_is(why)),
                }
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
                self.looked.heard(&look, number, versions);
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

/// Finds the backups that someone looks at.
struct Finds<'a> {
    all: &'a Saved<Guarded>,
    backups: &'a Backups,
    news: &'a UnboundedSender<News>,
}

impl Finds<'_> {
    fn versions(&self, look: &Look, number: u64) {
        // One that isn't here anymore has none
        let kept = self.all.all().unwrap_or_default().into_iter().find(|own| own.id == look.0).map(|own| own.kept).unwrap_or_default();
        let (backups, news, look) = (self.backups.clone(), self.news.clone(), look.clone());
        tokio::spawn(async move {
            let versions = backups.versions(Some(look.0.clone()), &kept, &look.1).await;
            // quiet: the panel is ending
            let _ = news.send(News::Guard(GuardNews::Found { look, number, versions }));
        });
    }
}

fn check(every_hours: u32, keep: u32) -> Result<()> {
    if !HOURS.contains(&every_hours) {
        return Err(problem("backupHours").with("hours", HOURS.map(|hours| hours.to_string()).join(", ")));
    }
    if (1..=MOST).contains(&keep) { Ok(()) } else { Err(problem("keepRange").with("max", MOST)) }
}

async fn has_none(backups: &Backups, own: &Guarded, lang: &str) -> bool {
    let found = backups.versions(Some(own.id.clone()), &own.kept, lang).await;
    found.all.is_empty() && found.unread.is_empty()
}

/// Returns how many files couldn't be read.
async fn back_up(backups: &Backups, own: &Guarded, here: Here, by_hand: bool, at: Option<String>, news: impl FnMut(BackupNews)) -> Result<usize, Why> {
    let say = |why: Problem| why.say(&own.lang);
    let (path, name) = (own.path.clone(), here.name.clone());
    let folder = spawn_blocking(move || {
        let folder = here.place.at(&path).ok().filter(|folder| folder.is_dir()).ok_or_else(|| Problem::gone().of(&here.name))?;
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
    if let Some(at) = at.filter(|_| !by_hand) {
        backups.prune(&own.id, &at, SCHEDULED, own.keep, &own.lang).await.map_err(|no| say(problem("notPruned").with("error", no.why)))?;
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
