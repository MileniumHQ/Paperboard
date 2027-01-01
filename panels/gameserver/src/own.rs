//! The servers of this computer.
use std::{collections::HashSet, sync::Arc, time::Duration};

use anyhow::{Context, Error, Result, bail, ensure};
use folders::{listing, split, zip};
use jiff::{SignedDuration, Timestamp};
use paper::{
    BackupAt, BackupPlace, FileInfo, HeldPort, as_is,
    backups::{Backups, HOURS, Looked, MOST, NoBackup, Versions},
    console,
    files::{Source, Why},
    images::{Found as Pictured, Images, Looking},
    keep::{Ask, Found, Kept},
    panel::Panel,
    problem::Problem,
    styled::Styled,
};
use serde_json::{Map, Value, json};
use tokio::{
    io::AsyncWriteExt,
    sync::{Semaphore, mpsc, watch},
    task::{JoinSet, spawn_blocking},
};

use crate::{
    WORDS, files,
    games::{self, Pending, swap},
    list::{Last, List, NAME_MAX, PACK, Saved, Schedule, settings_of},
    older,
    restore::{self, Journal, Restoring},
    server::{self, Ended, LOG, MAP, News, Next, Routine, Server},
    words::{Change, Lock, Look, Seen, State, To},
    world_files, worlds,
};

/// How many players' faces are looked up for a server.
const FACES: usize = 100;
/// A backup that failed is made again this soon.
const AGAIN: SignedDuration = SignedDuration::from_mins(15);
const PAINTERS: usize = 2;
/// How long to wait at most, as the clock can be set or the computer sleep meanwhile.
const LONGEST: Duration = Duration::from_secs(3600);
/// The server that all backups are looked up for, whichever they're of.
const ALL: &str = "";

pub struct Own {
    list: List,
    unreadable: Option<String>,
    /// Those of the list, and those that were taken off it and are still stopping.
    servers: Vec<Server>,
    pub images: Images,
    news: mpsc::Sender<News>,
    backups: Backups,
    looked: Looked<(String, String)>,
    heard: mpsc::UnboundedSender<OfBackups>,
    /// How what was done with backups went, by the ticket.
    done: Vec<(u64, Result<Value, String>)>,
    places: Vec<BackupPlace>,
    /// As many pictures of maps as this are made at once.
    painters: Arc<Semaphore>,
    /// Those who list files hear of it when this changes.
    changed: watch::Sender<()>,
    pub lang: String,
}

pub enum OfBackups {
    /// Those that someone looks at: whose and in which language, the number of the look, and what there is.
    Found((String, String), u64, Versions),
    Done(u64, Result<(), String>),
}

/// A picture on its way, with why it couldn't be had in words.
pub fn looking(own: Pending<Option<Vec<u8>>>, lang: String) -> Looking {
    Box::pin(async move { own.await.map_err(|error| server::explain(&error, &lang)) })
}

impl Own {
    pub async fn load(panel: &mut Panel, news: mpsc::Sender<News>, images: Images, heard: mpsc::UnboundedSender<OfBackups>) -> Result<Self> {
        world_files::forget_all();
        let mut own = Self {
            list: List::default(),
            unreadable: None,
            servers: Vec::new(),
            images,
            news,
            backups: panel.backups(),
            looked: Looked::default(),
            heard,
            done: Vec::new(),
            places: Vec::new(),
            painters: Arc::new(Semaphore::new(PAINTERS)),
            changed: watch::Sender::new(()),
            lang: "en".into(),
        };
        own.read(panel).await;
        // Whatever runs of one that's gone would otherwise run forever
        for name in Kept::names()?
            .iter()
            .filter(|name| own.unreadable.is_none() && own.servers.iter().all(|server| server.saved.id != **name && !older::is_named(&server.saved, name)))
        {
            if let Found::Runs(kept, mut hearing) = Kept::find(name).await? {
                eprintln!("{name} still runs, but isn't a server here anymore");
                kept.ask(&Ask::End { within: 60 });
                tokio::spawn(async move {
                    let _open = kept;
                    while hearing.next().await.is_some() {}
                });
            }
        }
        Ok(own)
    }

    async fn read(&mut self, panel: &mut Panel) {
        self.read_all(panel).await;
        match &self.unreadable {
            Some(why) => {
                let title = Problem::new(&WORDS, "unreadableOn").with("computer", &panel.own().name);
                panel.reports().wrong("servers", &title, as_is(why));
            }
            None => panel.reports().fixed("servers"),
        }
    }

    async fn read_all(&mut self, panel: &mut Panel) {
        match List::load(&Panel::settings(), &self.lang) {
            Ok(list) => (self.list, self.unreadable) = (list, None),
            Err(error) => return self.unreadable = Some(format!("{error:#}")),
        }
        let ran = match self.finish_restoring() {
            Ok(ran) => ran,
            Err(error) => return self.unreadable = Some(WORDS.get(&self.lang, "backups.unfinished", &[("error", &format!("{error:#}"))])),
        };
        for saved in &self.list.servers {
            let mut server = Server::new(saved.clone(), &self.list.servers_directory, self.news.clone(), self.backups.clone(), &self.lang);
            if let Err(error) = server.go_on(panel).await {
                panel.reports().wrong(&format!("runs/{}", saved.id), as_is(&saved.name), as_is(&format!("{error:#}")));
            } else if server.runs().is_some()
                && server.is_offline()
                && let Err(error) = server.settle()
            {
                server.fail(true, format!("{error:#}"));
            }
            if saved.comes_back || ran.contains(&server.saved.id) {
                server.come_back();
            }
            server.look(panel);
            self.servers.push(server);
        }
        for id in self.list.servers.iter().map(|own| own.id.clone()).collect::<Vec<_>>() {
            self.keep(&id);
        }
    }

    /// Writes down what a server changed in its settings by itself.
    fn keep(&mut self, id: &str) {
        let Some(server) = self.servers.iter().find(|own| own.saved.id == id) else { return };
        let settings = &server.saved.settings;
        if self.list.servers.iter().any(|own| own.id == id && own.settings != *settings)
            && let Err(error) = self.list.edit(&Panel::settings(), id, |own| own.settings.clone_from(settings))
        {
            eprintln!("{id}'s settings weren't saved: {error:#}");
        }
    }

    /// Someone looks, in this language. Files may have changed since the last time.
    pub async fn refresh(&mut self, panel: &mut Panel, lang: &str) {
        self.lang = lang.into();
        if self.unreadable.is_some() {
            self.read(panel).await;
        }
        for server in &mut self.servers {
            server.lang = lang.into();
            if server.is_offline() {
                server.look(panel);
            }
        }
    }

    /// Someone does something with one of them, in this language.
    pub async fn heed(&mut self, panel: &mut Panel, lang: &str, id: &str) {
        if self.unreadable.is_some() {
            return self.refresh(panel, lang).await;
        }
        self.lang = lang.into();
        self.servers.iter_mut().for_each(|server| server.lang = lang.into());
        if let Some(server) = self.find(id).filter(|own| own.is_offline()) {
            server.look(panel);
        }
    }

    pub fn state(&mut self, panel: &Panel) -> State {
        self.servers.iter_mut().for_each(Server::note);
        State {
            servers: self.servers.iter().map(Server::state).collect(),
            unreadable: self.unreadable.clone(),
            address: panel.own().address.clone(),
            time_zone: jiff::tz::TimeZone::system().iana_name().unwrap_or("UTC").into(),
            system: std::env::consts::OS.into(),
            processor: std::env::consts::ARCH.into(),
            keeps: panel.backup_places().into(),
            kept_at: panel.backups_at().clone(),
        }
    }

    /// Whether there's anything to do without a window: a server that crashes is started again, too.
    pub fn has_work(&self) -> bool {
        self.unreadable.is_some()
            || self
                .servers
                .iter()
                .any(|own| !own.is_offline() || own.backing().is_some() || own.is_busy() || own.comes_back() || own.saved.backup_schedule.is_some())
    }

    pub fn holds(&self) -> Vec<HeldPort> {
        self.servers.iter().flat_map(Server::holds).cloned().collect()
    }

    // Backups

    /// Returns the servers that ran before.
    fn finish_restoring(&mut self) -> Result<Vec<String>> {
        let mut ran = Vec::new();
        for (own, Journal { saved, starts, .. }) in restore::unfinished()? {
            // Its name and what's backed up can have changed meanwhile
            let id = saved.id.clone();
            let was = self.list.servers.iter().find(|own| own.id == saved.id).cloned().unwrap_or_else(|| saved.clone());
            self.list.put(&Panel::settings(), &Saved { game: saved.game, settings: saved.settings, ..was })?;
            own.end()?;
            ran.extend(starts.then_some(id));
        }
        Ok(ran)
    }

    /// Goes on with backups, and begins the next that's due. Returns when to do so again.
    pub fn go_on(&mut self, panel: &mut Panel) -> Option<Duration> {
        if self.places != panel.backup_places() {
            self.places = panel.backup_places().into();
            self.look_again();
        }
        let now = Timestamp::now();
        let mut next: Option<Duration> = None;
        let is_free = self.servers.iter().all(|own| own.backing().is_none());
        let mut due = Vec::new();
        for (index, server) in self.servers.iter().enumerate() {
            let Some(own) = server.saved.backup_schedule.as_ref().filter(|_| server.saved.is_set_up() && !server.arriving && !server.is_moving()) else {
                continue;
            };
            let Some(place) = kept_at(panel, &server.saved.id) else { continue };
            // One whose place isn't here waits for that
            if own.waiting.is_some() && !self.places.iter().any(|own| own.id == *place && own.here) {
                continue;
            }
            let left = own.next.duration_since(now);
            // One further off than its schedule was set by a clock that was wrong
            if own.waiting.is_some() || left <= SignedDuration::ZERO || left > SignedDuration::from_hours(own.every_hours.into()) {
                due.push((own.next, index, Routine { keep: own.keep, at: place.clone(), lang: own.lang.clone() }));
            } else {
                next = next.into_iter().chain([left.unsigned_abs().min(LONGEST)]).min();
            }
        }
        if let Some((_, index, own)) = due.into_iter().min_by_key(|own| own.0).filter(|_| is_free)
            && let Err(error) = self.servers[index].back_up(Some(own), None, None, None)
        {
            eprintln!("{} isn't backed up: {error:#}", self.servers[index].saved.id);
        }
        let mut starts = Vec::new();
        for server in &mut self.servers {
            server.move_on(panel);
            server.advance();
            next = next.into_iter().chain(server.restart_daily()).chain(server.stay_new(panel)).min();
            if !server.is_held() && !server.is_installing() {
                starts.extend(server.starts.take().map(|agree| (server.saved.id.clone(), agree)));
            }
        }
        for (id, agree) in starts {
            self.start_after(panel, &id, agree);
        }
        for (id, comes_back) in self.servers.iter().map(|own| (own.saved.id.clone(), own.comes_back())).collect::<Vec<_>>() {
            if self.list.servers.iter().any(|own| own.id == id && own.comes_back != comes_back)
                && let Err(error) = self.schedule(&id, |own| own.comes_back = comes_back)
            {
                self.report(panel, &id, &error);
            }
        }
        next
    }

    fn start_after(&mut self, panel: &mut Panel, id: &str, agree: bool) {
        if let Some(server) = self.find(id) {
            server.setup = None;
        }
        if let Err(error) = self.start(panel, id, agree) {
            self.report(panel, id, &error);
        }
    }

    /// Nobody may be looking at the server when this goes wrong.
    fn report(&mut self, panel: &mut Panel, id: &str, error: &Error) {
        let name = self.find(id).map(|own| own.saved.name.clone()).unwrap_or_default();
        panel.reports().wrong(&format!("runs/{id}"), as_is(&name), as_is(&format!("{error:#}")));
    }

    fn look_again(&mut self) {
        let find = Finds { servers: &self.servers, backups: &self.backups, heard: &self.heard };
        self.looked.again(|look, number| find.versions(look, number));
    }

    pub fn hear_backups(&mut self, heard: OfBackups) {
        match heard {
            OfBackups::Found(look, number, versions) => _ = self.looked.heard(&look, number, versions),
            OfBackups::Done(ticket, went) => {
                self.done.push((ticket, went.map(|()| Value::Null)));
                self.look_again();
            }
        }
    }

    /// Writes down what's different about what it does by itself.
    fn schedule(&mut self, id: &str, how: impl Fn(&mut Saved)) -> Result<()> {
        self.list.edit(&Panel::settings(), id, &how)?;
        how(&mut self.find(id).context("no such server")?.saved);
        Ok(())
    }

    fn backed_up(&mut self, panel: &Panel, id: &str, Ended { routine, went }: Ended) {
        let (now, at) = (Timestamp::now(), kept_at(panel, id).cloned());
        let key = format!("backup/{id}");
        match &went {
            Ok(()) => panel.reports().fixed(&key),
            // Whoever made it by hand hears why
            Err(no) if routine && !no.away => {
                let name = self.find(id).map(|own| own.saved.name.clone()).unwrap_or_default();
                panel.reports().wrong(&key, &Problem::new(&WORDS, "routineBackUp").of(name), as_is(&no.why));
            }
            Err(_) => {}
        }
        let saved = self.schedule(id, |own| {
            // Also one that failed, which can have got there all the same
            if let Some(at) = at.iter().find(|at| !own.backed_up_to.contains(at)) {
                own.backed_up_to.push(at.clone());
            }
            let Some(own) = own.backup_schedule.as_mut().filter(|_| routine) else { return };
            own.waiting = went.as_ref().err().filter(|no| no.away).map(|no| no.why.clone());
            if own.waiting.is_none() {
                let hours = SignedDuration::from_hours(own.every_hours.into());
                own.next = now + if went.is_ok() { hours } else { hours.min(AGAIN) };
                own.last = Some(Last { at: now, ok: went.is_ok(), message: went.as_ref().err().map(|no| no.why.clone()) });
            }
        });
        if let Err(error) = saved {
            eprintln!("how a backup of {id} went isn't written down: {error:#}");
        }
        self.look_again();
    }

    /// Its files are those of a backup by now. The settings follow.
    fn restored(&mut self, panel: &mut Panel, id: &str, (own, journal): (Restoring, Journal)) {
        let went = (|| {
            let server = self.servers.iter_mut().find(|own| own.saved.id == id).context("no such server")?;
            let saved = Saved { game: journal.saved.game, settings: journal.saved.settings, ..server.saved.clone() };
            self.list.put(&Panel::settings(), &saved)?;
            own.end()?;
            server.become_other(panel, saved);
            server.settle()
        })();
        match went {
            Err(error) => {
                if let Some(server) = self.find(id) {
                    server.fail(true, format!("{error:#}"));
                }
            }
            Ok(()) if journal.starts => self.start_after(panel, id, false),
            Ok(()) => {}
        }
    }

    /// Does something with backups that takes a while. `answers` has the ticket then.
    fn with_backups<F: Future<Output = Result<(), NoBackup>> + Send + 'static>(&self, ticket: u64, work: impl FnOnce(Backups) -> F) {
        let (work, done) = (work(self.backups.clone()), self.heard.clone());
        tokio::spawn(async move {
            // quiet: the panel is ending
            let _ = done.send(OfBackups::Done(ticket, work.await.map_err(|no| no.why)));
        });
    }

    fn adopt(&mut self, id: &str, name: &str, at: BackupAt) -> Result<()> {
        if let Some(why) = &self.unreadable {
            bail!(why.clone());
        }
        // Someone pressed twice
        if self.find(id).is_some() {
            return Ok(());
        }
        let name = self.name(name)?;
        let saved = self.list.make(&Panel::settings(), (id, &name, ""), Map::new())?;
        let mut server = Server::new(saved, &self.list.servers_directory, self.news.clone(), self.backups.clone(), &self.lang);
        server.arriving = true;
        server.restore(at, None)?;
        self.servers.push(server);
        Ok(())
    }

    pub fn find_all(&mut self) -> impl Iterator<Item = &mut Server> {
        self.servers.iter_mut()
    }

    pub fn find(&mut self, id: &str) -> Option<&mut Server> {
        self.servers.iter_mut().find(|server| server.saved.id == id)
    }

    /// What's needed for those who look at something here. Returns when to do this again.
    pub fn watch(&mut self, panel: &Panel, looks: &HashSet<Look>) -> Option<Duration> {
        let mut next: Option<Duration> = None;
        for server in &mut self.servers {
            let own: Vec<&Look> = looks.iter().filter(|look| look.server() == server.saved.id && !matches!(look, Look::Backups { .. })).collect();
            let options = if own.iter().any(|look| matches!(look, Look::Options { .. })) { server.watch_options() } else { None };
            let configs = if own.iter().any(|look| matches!(look, Look::Config { .. })) { server.watch_configs() } else { None };
            let crossplay = if own.iter().any(|look| matches!(look, Look::Crossplay { .. })) { server.watch_crossplay() } else { None };
            let mods = if own.iter().any(|look| matches!(look, Look::Mods { .. })) { server.watch_mods() } else { None };
            let rules = if own.iter().any(|look| matches!(look, Look::Rules { .. })) { server.watch_rules() } else { None };
            let worlds = if own.iter().any(|look| matches!(look, Look::Worlds { .. })) { server.watch_worlds() } else { None };
            let levels = own.iter().copied().filter(|look| matches!(look, Look::Levels { .. } | Look::Shop { .. })).collect::<Vec<_>>();
            let levels = server.watch_levels(&levels, panel.endpoints());
            let shelf: Vec<&Look> = own
                .iter()
                .copied()
                .filter(|look| matches!(look, Look::Addons { .. } | Look::Crossplay { .. } | Look::Library { .. } | Look::Project { .. } | Look::Plan { .. }))
                .collect();
            let logs = if own.iter().any(|look| matches!(look, Look::Logs { .. })) { server.watch_logs() } else { None };
            let map = if own.iter().any(|look| matches!(look, Look::Map { .. })) {
                server.watch_map()
            } else {
                server.survey();
                None
            };
            let places = if own.iter().any(|look| matches!(look, Look::Places { .. })) { server.watch_places() } else { None };
            let ground =
                own.iter().filter_map(|look| if let Look::Ground { draws, .. } = look { Some(*draws) } else { None }).reduce(|one, other| one || other);
            let ground = ground.and_then(|draws| server.watch_ground(draws));
            server.watch_steam(panel, own.iter().find_map(|look| if let Look::Steam { lang, .. } = look { Some(lang.as_str()) } else { None }));
            let addons = server.watch_addons(panel, &shelf);
            let players: Vec<&Look> = own.iter().copied().filter(|look| matches!(look, Look::Players { .. } | Look::Player { .. })).collect();
            next = next
                .into_iter()
                .chain(options)
                .chain(configs)
                .chain(crossplay)
                .chain(mods)
                .chain(rules)
                .chain(worlds)
                .chain(levels)
                .chain(logs)
                .chain(map)
                .chain(places)
                .chain(ground)
                .chain(addons)
                .chain(server.watch(&players, panel.endpoints()))
                .min();
            if let Some(runs) = server.runs().filter(|_| server.known.news && !own.is_empty()) {
                let (endpoints, lang) = (panel.endpoints(), &self.lang);
                let say = |own| looking(own, lang.clone());
                server.first(FACES).for_each(|id| self.images.want(id, || runs.players().face(id, endpoints).map(say)));
                server.icons().for_each(|own| self.images.want(own, || Some(say(server::icon(own.into())))));
                server.pictures().for_each(|own| self.images.want(own, || Some(say(server::picture(own.into())))));
                if let Some((name, file)) = server.drawing() {
                    self.images.want(name, || Some(say(Box::pin(async move { Ok(Some(tokio::fs::read(file).await?)) }))));
                }
                server.stills(endpoints).for_each(|(own, look)| self.images.want(&own, || look().map(say)));
            }
        }
        let of_backups = looks.iter().filter_map(Look::of_backups).collect();
        let find = Finds { servers: &self.servers, backups: &self.backups, heard: &self.heard };
        self.looked.look(of_backups, |look, number| find.versions(look, number));
        next
    }

    /// What there is to know of this, when that's different from what whoever looks `knows`.
    pub fn seen(&self, look: &Look, knows: bool) -> Option<Seen> {
        if let Some(own) = look.of_backups() {
            return self.looked.iter().find(|(look, _)| **look == own).map(|(_, versions)| Seen::Backups(versions.clone()));
        }
        let server = self.servers.iter().find(|own| own.saved.id == look.server()).filter(|own| own.known.news || !knows)?;
        server.seen(look, &self.images)
    }

    /// Whoever looks at something here knows all of it now.
    pub fn told(&mut self) {
        self.servers.iter_mut().for_each(|server| server.known.news = false);
    }

    pub fn on_image<'a>(&mut self, panel: &mut Panel, found: Pictured, used: impl Iterator<Item = &'a str>) {
        self.images.hear(panel, found);
        let used = self
            .servers
            .iter()
            .flat_map(|own| own.first(FACES).chain(own.icons()).chain(own.pictures()).chain(own.drawing().map(|own| own.0)))
            .map(String::from)
            .chain(self.servers.iter().flat_map(|own| own.stills_named()))
            .chain(used.map(String::from))
            .collect();
        self.images.tidy(panel, &used);
        self.servers.iter_mut().for_each(|server| server.known.news = true);
    }

    /// How orders went since the last time, by their ticket.
    pub fn answers(&mut self) -> Vec<(u64, Result<Value, String>)> {
        self.servers.iter_mut().flat_map(|server| std::mem::take(&mut server.answers)).chain(std::mem::take(&mut self.done)).collect()
    }

    /// Returns whether it's done by now. If it isn't, `answers` has this ticket once it is.
    pub fn apply(&mut self, panel: &mut Panel, Change { server: id, to }: Change, ticket: u64) -> Result<bool> {
        let missing = || format!("no server {id}");
        match to {
            To::Start { agree } => return self.start(panel, &id, agree).map(|()| true),
            To::Adopt { name, at } => return self.adopt(&id, &name, at).map(|()| true),
            To::RestartAfterCrash(on) => return self.schedule(&id, |own| own.automate("restartAfterCrash", on.into())).map(|()| true),
            To::DailyRestart(hour) => {
                ensure!(hour.is_none_or(|hour| hour < 24), "no such hour");
                let time = hour.map(|hour| format!("{hour:02}:00"));
                return self.schedule(&id, |own| own.automate("dailyRestart", time.clone().into())).map(|()| true);
            }
            To::UpdateItself(on) => return self.schedule(&id, |own| own.automate("autoUpdate", on.into())).map(|()| true),
            To::KeepAt(place) => {
                let lang = self.lang.clone();
                self.with_backups(ticket, |backups| async move { backups.keep_at(Some(id), place, &lang).await });
                return Ok(false);
            }
            To::RemoveBackup(at) => {
                ensure!(at.target.as_ref() == Some(&id), "not of this server");
                let lang = self.lang.clone();
                self.with_backups(ticket, |backups| async move { backups.remove(at, &lang).await });
                return Ok(false);
            }
            To::Routine { on, place } => {
                let next = Timestamp::now();
                if let Some((every_hours, keep)) = on {
                    ensure!((HOURS.contains(&every_hours) || every_hours == 48) && (1..=MOST).contains(&keep), "no such schedule");
                    let lang = self.lang.clone();
                    self.schedule(&id, |own| {
                        let was = own.backup_schedule.take();
                        let next = was.as_ref().map_or(next, |was| {
                            // One that failed is tried again when it would have been
                            let last = was.last.as_ref().filter(|last| last.ok && was.every_hours != every_hours);
                            last.map_or(was.next, |last| last.at + SignedDuration::from_hours(every_hours.into()))
                        });
                        let (last, waiting) = was.map(|was| (was.last, was.waiting)).unwrap_or_default();
                        own.backup_schedule = Some(Schedule { every_hours, keep, next, last, waiting, lang: lang.clone() });
                    })?;
                } else {
                    panel.reports().fixed(&format!("backup/{id}"));
                    self.schedule(&id, |own| own.backup_schedule = None)?;
                }
                let Some(place) = place else { return Ok(true) };
                let lang = self.lang.clone();
                self.with_backups(ticket, |backups| async move { backups.keep_at(Some(id), place, &lang).await });
                return Ok(false);
            }
            To::Create { name, game } => return self.create(&id, &name, &game).map(|()| true),
            _ => {}
        }
        let server = self.find(&id).with_context(missing)?;
        match to {
            To::Create { .. }
            | To::Start { .. }
            | To::Adopt { .. }
            | To::KeepAt(_)
            | To::RemoveBackup(_)
            | To::Routine { .. }
            | To::RestartAfterCrash(_)
            | To::DailyRestart(_)
            | To::UpdateItself(_) => {}
            To::BackUp { place, label } => {
                server.back_up(None, place, label, Some(ticket))?;
                return Ok(false);
            }
            To::StopBackup => server.stop_backup()?,
            To::Restore(at) => {
                ensure!(at.target.as_ref() == Some(&id), "not of this server");
                server.restore(at, Some(ticket))?;
                return Ok(false);
            }
            To::SetUp(choice) => {
                if server.saved.is_set_up() {
                    return Ok(true);
                }
                let mut settings = server.saved.settings.clone();
                settings.remove(PACK);
                settings.extend(settings_of(choice));
                self.list.edit(&Panel::settings(), &id, |own| own.settings.clone_from(&settings))?;
                let server = self.find(&id).with_context(missing)?;
                server.saved.settings = settings;
                server.set_up(panel)?;
            }
            To::Change(choice) => server.change(panel, choice)?,
            To::Pack(new) => {
                server.repack(panel, new, ticket)?;
                return Ok(false);
            }
            To::Free => {
                server.free(ticket)?;
                return Ok(false);
            }
            To::LeaveLocked => server.lock = Lock::Free,
            To::Switch { choice, back_up, place } => server.move_to(choice, back_up.then_some(place))?,
            To::Stay => server.stay(),
            To::Stop => server.stop(false),
            To::Restart => server.stop(true),
            To::Survey => server.survey(),
            To::Wipe { learned } => {
                let had = server.wipe(panel, learned)?;
                let settings = server.saved.settings.clone();
                self.list.edit(&Panel::settings(), &id, |own| own.settings.clone_from(&settings))?;
                self.done.push((ticket, Ok(json!({ "trashed": had }))));
                return Ok(false);
            }
            To::Draw => {
                server.draw(ticket)?;
                return Ok(false);
            }
            To::Measure => server.measure(),
            To::AskFaces => {
                server.find_levels_again();
                self.images.again();
            }
            To::AskSteam => server.stale(&Look::Steam { server: id, lang: String::new() }),
            To::Save => {
                server.save(ticket)?;
                return Ok(false);
            }
            To::Agree => server.agree(panel)?,
            To::Command(typed) => server.command(&typed)?,
            To::Say(words) => server.tell(&words)?,
            To::Order(order) => return server.order(panel, order, ticket),
            To::Set { option, value } => {
                let done = server.set(panel, &option, &value, ticket)?;
                let settings = server.saved.settings.clone();
                self.list.edit(&Panel::settings(), &id, |own| own.settings.clone_from(&settings))?;
                return Ok(done);
            }
            To::Configure { id: setting, value } => server.configure(&setting, &value)?,
            To::Rule { id: rule, value } => {
                let done = server.set_rule(&rule, &value, ticket)?;
                self.keep(&id);
                return Ok(done);
            }
            To::World(deed) => {
                let done = server.chart(panel, deed, ticket);
                self.keep(&id);
                return done;
            }
            To::Levels(staging) => {
                let done = server.arrange(panel, staging, ticket);
                self.keep(&id);
                return done;
            }
            To::Addon(errand) => return server.shelve(panel, errand, ticket),
            To::Mods(modding) => {
                let done = server.modify(panel, modding, ticket);
                self.keep(&id);
                return done;
            }
            To::Files(filing) => {
                server.file(panel, filing, ticket)?;
                return Ok(false);
            }
            To::List { message, icon } => {
                let runs = server.runs().context("no such game")?;
                let listing = runs.listing().context("this game has no list")?;
                if let Some(message) = message {
                    let own = runs.write_message(&Styled::read(&message));
                    server.set(panel, listing.option, &own.into(), ticket)?;
                }
                if let Some(icon) = icon.read()? {
                    runs.put_icon(&server.folder, icon.as_deref())?;
                }
                server.look(panel);
                let settings = server.saved.settings.clone();
                self.list.edit(&Panel::settings(), &id, |own| own.settings.clone_from(&settings))?;
            }
            To::Rename(name) => {
                let name = self.name(&name)?;
                self.list.edit(&Panel::settings(), &id, |own| own.name.clone_from(&name))?;
                self.find(&id).with_context(missing)?.saved.name = name;
            }
            To::Remove => {
                server.stop_backup()?;
                server.arriving = false;
                self.list.change(&Panel::settings(), |list| list.servers.retain(|own| own.id != id))?;
                self.find(&id).with_context(missing)?.stop(false);
                ["runs", "backup"].iter().for_each(|what| panel.reports().fixed(&format!("{what}/{id}")));
                self.forget();
            }
        }
        Ok(true)
    }

    /// One that's fit for a server.
    fn name(&self, typed: &str) -> Result<String> {
        let name = typed.trim();
        if !(1..=NAME_MAX).contains(&name.chars().count()) {
            bail!(WORDS.get(&self.lang, "errors.nameLength", &[("max", &NAME_MAX)]));
        }
        Ok(name.into())
    }

    fn create(&mut self, id: &str, name: &str, game: &str) -> Result<()> {
        if let Some(why) = &self.unreadable {
            bail!(why.clone());
        }
        // Someone pressed twice
        if self.find(id).is_some() {
            return Ok(());
        }
        let name = self.name(name)?;
        games::find(game).and_then(|own| own.runs).with_context(|| format!("no game {game}"))?;
        let saved = self.list.make(&Panel::settings(), (id, &name, game), Map::new())?;
        self.list.put(&Panel::settings(), &saved)?;
        self.servers.push(Server::new(saved, &self.list.servers_directory, self.news.clone(), self.backups.clone(), &self.lang));
        Ok(())
    }

    /// Puts the software that was made for one in its place.
    fn take_in(&mut self, panel: &mut Panel, id: &str, new: Map<String, Value>) -> Result<()> {
        let missing = || format!("no server {id}");
        let taken = self.servers.iter().flat_map(Server::usual_ports).collect();
        let server = self.find(id).with_context(missing)?;
        let (runs, saved, folder) = (server.runs().context("no such game")?, server.saved.clone(), server.folder.clone());
        // What Steam gets is made where it stays
        if runs.steam().is_none() {
            swap::swap(&folder, swap::staging(&new))?;
        }
        // Where that is depends on the software
        let first = if saved.is_set_up() { Ok(Map::new()) } else { runs.first(&folder, &taken) };
        let kept = first.and_then(|mut settings| {
            settings.extend(saved.settings);
            settings.extend(new);
            self.list.edit(&Panel::settings(), id, |own| own.settings.clone_from(&settings))?;
            Ok(settings)
        });
        let server = self.find(id).with_context(missing)?;
        let kept = kept.map(|settings| server.saved.settings = settings);
        // It's as it was when that couldn't be written down
        server.settle()?;
        server.look(panel);
        kept
    }

    fn start(&mut self, panel: &mut Panel, id: &str, agree: bool) -> Result<()> {
        let taken: HashSet<u16> = self.servers.iter().filter(|server| server.saved.id != id).flat_map(Server::ports).collect();
        let went = self.find(id).with_context(|| format!("no server {id}"))?.start(panel, agree, &taken);
        if went.is_ok() {
            panel.reports().fixed(&format!("runs/{id}"));
        }
        self.keep(id);
        went
    }

    /// Lets go of those that were taken off the list and have stopped.
    fn forget(&mut self) {
        // Nobody hears from them later
        self.done.extend(self.servers.iter_mut().flat_map(|server| std::mem::take(&mut server.answers)));
        let listed: HashSet<&str> = self.list.servers.iter().map(|own| own.id.as_str()).collect();
        self.servers.retain(|server| listed.contains(server.saved.id.as_str()) || !server.is_offline() || server.arriving);
    }

    pub fn on_news(&mut self, panel: &mut Panel, news: News) {
        let id = news.server.clone();
        let Some(server) = self.find(&id) else { return };
        match server.on_news(panel, news) {
            Next::Nothing => {}
            Next::Over => self.forget(),
            Next::BackedUp(ended) => self.backed_up(panel, &id, ended),
            Next::Restored(own) => self.restored(panel, &id, *own),
            Next::Made(settings) => {
                let went = self.take_in(panel, &id, settings);
                if let Some(server) = self.find(&id) {
                    match went {
                        Ok(()) => {
                            server.packed(Ok(Value::Null));
                            server.moved();
                        }
                        Err(error) => server.fail(true, format!("{error:#}")),
                    }
                }
            }
            Next::Start => {
                if let Err(error) = self.start(panel, &id, false) {
                    self.report(panel, &id, &error);
                }
            }
        }
        self.keep(&id);
    }

    /// What someone fetches: a world that was packed, as `world/<server>/<name>`, something of its files,
    /// its console, or a log: `<what>/<server>/<path>`.
    pub fn source(&self, file: &str, from: u64, upto: Option<u64>, lang: String) -> impl Future<Output = Result<Source, Why>> + Send + use<> {
        let mut parts = file.splitn(3, '/').map(String::from);
        let (what, server, path) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
        let own = self.servers.iter().find(|own| own.saved.id == server);
        let printed = match what.as_str() {
            console::FILE => Some(own.map(|own| own.console().source()).ok_or_else(Problem::gone)),
            LOG => Some(own.ok_or_else(Problem::gone).and_then(|own| own.log(&path))),
            _ => None,
        };
        let place = own.map_or(Err(Problem::gone()), Server::files);
        let paints = own.filter(|_| what == MAP).and_then(|own| own.picture_of(&path, &lang));
        let few = self.painters.clone();
        // Its folder says when it's different
        let changed = self.changed.subscribe();
        async move {
            let say = |why: Problem| why.say(&lang);
            if let Some(printed) = printed {
                return printed.map_err(say);
            }
            if let Some(paint) = paints {
                // quiet: it's never closed
                let _one = few.acquire().await;
                let went = spawn_blocking(paint).await.map_err(Error::from).flatten();
                let own = went.map_err(|error| format!("{error:#}"))?.ok_or_else(|| say(Problem::gone()))?;
                let info = FileInfo { size: Some(own.len() as u64), ..Default::default() };
                return Ok(Source::made(info, |mut to| async move { to.write_all(&own).await.map_err(|error| error.to_string()) }));
            }
            let place = place.map_err(say)?;
            match what.as_str() {
                worlds::FILE if !path.contains(['/', '\\']) => {
                    Source::open(&world_files::packed(&server, &path), from, upto).await.map_err(|error| say(error.into()))
                }
                files::LIST => {
                    let full = place.at(&path).map_err(say)?;
                    Ok(listing(Some(full), changed, lang.clone(), Arc::new(move || place.list(&path))))
                }
                files::FILE => {
                    let full = place.at(&path).map_err(say)?;
                    Source::open(&full, from, upto).await.map_err(|error| say(Problem::from(error).of(split(&path).1)))
                }
                files::ZIP => {
                    let paths = serde_json::from_str(&path).map_err(|_| say(Problem::gone()))?;
                    Ok(zip(place, paths, lang.clone()))
                }
                _ => Err(say(Problem::gone())),
            }
        }
    }
}

/// Finds the backups that someone looks at.
struct Finds<'a> {
    servers: &'a [Server],
    backups: &'a Backups,
    heard: &'a mpsc::UnboundedSender<OfBackups>,
}

impl Finds<'_> {
    fn versions(&self, look: &(String, String), number: u64) -> JoinSet<()> {
        let (heard, look) = (self.heard.clone(), look.clone());
        let kept = self.servers.iter().find(|own| own.saved.id == look.0).map(|own| own.saved.backed_up_to.clone()).unwrap_or_default();
        let target = Some(look.0.clone()).filter(|id| id != ALL);
        self.backups.follow(target, kept, look.1.clone(), move |versions| {
            // quiet: the panel is ending
            let _ = heard.send(OfBackups::Found(look.clone(), number, versions));
        })
    }
}

/// Where the backups of a server are kept, once someone chose that.
fn kept_at<'a>(panel: &'a Panel, id: &str) -> Option<&'a String> {
    panel.backups_at().get(id).or_else(|| panel.backups_at().get(""))
}
