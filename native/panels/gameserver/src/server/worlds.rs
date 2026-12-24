//! The worlds of a server, and which one it runs.
use paper::files::Fetcher;

use super::*;
use crate::{
    games::{Worlds, options::Page},
    words::{BackingStep, Deed, Seen, World},
    world_files::{self, Upload},
};

/// How often its folder is read again while someone looks.
const AGAIN: Duration = Duration::from_secs(30);
/// How long there's time to begin fetching a world that was packed.
const KEPT: Duration = Duration::from_secs(3600);
/// The rules that a world is told once it runs again, by its name. Those of the one that's next are in `rules::HELD`.
const RULES_OF: &str = "pendingGamerulesOf";

#[derive(Default)]
pub struct Atlas {
    all: Vec<World>,
    trouble: Option<String>,
    read: Option<Instant>,
    reading: bool,
    /// Something changed since that began.
    outdated: bool,
}

impl Atlas {
    pub fn stale(&mut self) {
        (self.read, self.outdated) = (None, self.reading);
    }
}

/// What came of what took a while.
pub enum Charted {
    Read(Result<Vec<World>>),
    Done(u64, Result<()>),
}

impl Server {
    fn worlds(&self) -> Result<&'static dyn Worlds> {
        self.runs().filter(|_| self.saved.is_set_up()).and_then(|runs| runs.worlds()).context("it has no worlds")
    }

    /// Whether a new world can have this name.
    fn check_name(&self, worlds: &dyn Worlds, name: &str) -> Result<()> {
        if !worlds.is_name(name) {
            bail!(self.word("worlds.badName", &[]));
        }
        if !world_files::is_free(worlds, &self.folder, name)? {
            bail!(self.word("worlds.taken", &[]));
        }
        Ok(())
    }

    /// Does something about its worlds. Returns whether that's done by now. If it isn't, `answers` has this ticket
    /// once it is.
    pub fn chart(&mut self, panel: &Panel, deed: Deed, ticket: u64) -> Result<bool> {
        let worlds = self.worlds()?;
        // Its files are being copied, or replaced
        let busy = self.backing().is_some() || self.is_busy();
        let free = || if busy { Err(Error::msg(self.word("backups.busy", &[]))) } else { Ok(()) };
        let stopped = || if self.is_offline() { free() } else { Err(Error::msg(self.word("worlds.stopFirst", &[]))) };
        match deed {
            Deed::Choose { name, new } => {
                free()?;
                match &new {
                    Some(_) => self.check_name(worlds, &name)?,
                    None if worlds.about(&self.folder, &name)?.is_none() => bail!(self.word("worlds.gone", &[])),
                    None => {}
                }
                self.choose_world(panel, worlds, name, new)?;
            }
            Deed::Delete(name) => {
                stopped()?;
                world_files::delete(worlds, &self.folder, &name)?;
                self.known.stale = true;
                self.book.stale();
            }
            Deed::PutBack { trash, name } => {
                stopped()?;
                if !world_files::is_free(worlds, &self.folder, &name)? {
                    bail!(self.word("worlds.taken", &[]));
                }
                world_files::put_back(worlds, &self.folder, &trash, &name)?;
                self.known.stale = true;
                self.book.stale();
            }
            Deed::Remove { trash, name } => {
                let folder = self.folder.clone();
                self.charts(async move {
                    let went = spawn_blocking(move || world_files::remove(worlds, &folder, &trash, &name)).await;
                    Charted::Done(ticket, went.map_err(Error::from).flatten())
                });
                return Ok(false);
            }
            Deed::Add { name, computer, view, what } => {
                free()?;
                self.check_name(worlds, &name)?;
                self.add_world(worlds, Upload { name, computer, view, what, lang: self.lang.clone() }, panel.fetcher(), ticket);
                return Ok(false);
            }
            Deed::Pack(name) => {
                free()?;
                if worlds.about(&self.folder, &name)?.is_none() {
                    bail!(self.word("worlds.gone", &[]));
                }
                self.begin_packing(name, ticket);
                return Ok(false);
            }
        }
        self.atlas.stale();
        Ok(true)
    }

    /// It runs this one from now on. If it's running, it starts again for that.
    fn choose_world(&mut self, panel: &Panel, worlds: &dyn Worlds, name: String, new: Option<Map<String, Value>>) -> Result<()> {
        let runs = self.runs().context("no such game")?;
        let mut all = Map::from_iter([(worlds.option().into(), name.clone().into())]);
        if let Some(new) = new {
            let fields = runs.fields(self.saved.text("version")).into_iter().filter(|field| field.page == Page::NewWorld && field.id != worlds.option());
            // Whatever isn't said is as usual, and not as the last new world was
            all.extend(fields.map(|field| (field.id.into(), new.get(field.id).and_then(|own| field.kind.fit(own)).unwrap_or_else(|| field.kind.usual()))));
        }
        if self.is_offline() {
            runs.set(&mut self.saved, &self.folder, &all)?;
        } else {
            all.into_iter().for_each(|(id, value)| self.hold(HELD, &id, value));
        }
        // What was set about the world before isn't for this one
        let settings = &mut self.saved.settings;
        let mut others = settings.remove(RULES_OF).and_then(|own| if let Value::Object(own) = own { Some(own) } else { None }).unwrap_or_default();
        if let Some(rules) = settings.remove(rules::HELD) {
            others.insert(self.facts.world.clone(), rules);
        }
        if let Some(rules) = others.remove(&name) {
            settings.insert(rules::HELD.into(), rules);
        }
        if !others.is_empty() {
            settings.insert(RULES_OF.into(), others.into());
        }
        self.facts.world = name;
        self.known.stale = true;
        self.book.stale();
        self.options.stale();
        if matches!(self.live.status, Status::Starting | Status::Online) {
            self.stop(panel, true);
        }
        Ok(())
    }

    fn add_world(&mut self, worlds: &'static dyn Worlds, own: Upload, fetcher: Fetcher, ticket: u64) {
        self.begin_adding(own.name.clone(), ticket);
        let (folder, server, lang) = (self.folder.clone(), self.saved.id.clone(), self.lang.clone());
        self.work(|tell| async move {
            let hears = tell.clone();
            // quiet: nobody wants it anymore
            let going = Arc::new(move |done, of| _ = hears.send(Backed::Share(games::share(done, Some(of)))));
            // quiet: the same
            let unpacks = || _ = tell.send(Backed::Step(BackingStep::Unpacking));
            let went = world_files::bring(worlds, folder, server, own, fetcher, going, unpacks).await;
            // quiet: the same
            let _ = tell.send(Backed::Passed(went.map(|()| Value::Null).map_err(|error| explain(&error, &lang))));
        });
    }

    /// Its files are here as they are now, and stay so until this is done.
    pub(super) fn pack(&mut self, name: String) {
        let Ok(worlds) = self.worlds() else { return };
        let (folder, server, lang) = (self.folder.clone(), self.saved.id.clone(), self.lang.clone());
        self.work(|tell| async move {
            let (hears, packed) = (tell.clone(), world_files::packed(&server, &name));
            // quiet: nobody wants it anymore
            let going: world_files::Going = Arc::new(move |done, of| _ = hears.send(Backed::Share(games::share(done, Some(of)))));
            let went = spawn_blocking(move || world_files::pack(worlds, (&folder, &server), &name, &lang, &going)).await;
            if matches!(went, Ok(Ok(()))) {
                tokio::spawn(async move {
                    sleep(KEPT).await;
                    // quiet: it was fetched again meanwhile, or it's gone. Whatever stays goes with the panel
                    let _ = tokio::fs::remove_file(packed).await;
                });
            }
            // quiet: the same
            let _ = tell.send(Backed::Passed(went.map_err(Error::from).flatten().map(|()| Value::Null).map_err(|error| format!("{error:#}"))));
        });
    }

    fn charts(&self, work: impl Future<Output = Charted> + Send + 'static) {
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Worlds(work.await) }).await;
        });
    }

    pub(super) fn charted(&mut self, charted: Charted) {
        let atlas = &mut self.atlas;
        match charted {
            Charted::Read(went) => {
                atlas.reading = false;
                atlas.read = (!std::mem::take(&mut atlas.outdated)).then(Instant::now);
                let (all, trouble) = match went {
                    Ok(all) => (all, None),
                    Err(error) => (std::mem::take(&mut atlas.all), Some(format!("{error:#}"))),
                };
                (atlas.all, atlas.trouble) = (all, trouble);
                self.known.news = true;
            }
            Charted::Done(ticket, went) => {
                atlas.stale();
                self.answers.push((ticket, went.map(|()| Value::Null).map_err(|error| format!("{error:#}"))));
            }
        }
    }

    /// Someone looks at them. Returns when to do so again.
    pub fn watch_worlds(&mut self) -> Option<Duration> {
        let worlds = self.worlds().ok()?;
        match self.atlas.read.map(|at| at.elapsed()) {
            _ if self.atlas.reading => {}
            Some(ago) if ago < AGAIN => return Some(AGAIN - ago),
            _ => {
                self.atlas.reading = true;
                let (folder, active) = (self.folder.clone(), self.facts.world.clone());
                self.charts(async move {
                    let went = spawn_blocking(move || world_files::read(worlds, &folder, &active)).await;
                    Charted::Read(went.map_err(Error::from).flatten())
                });
            }
        }
        Some(AGAIN)
    }

    pub(super) fn seen_worlds(&self) -> Option<Seen> {
        let Atlas { all, trouble, .. } = &self.atlas;
        // Once it was read there's at least the one it runs
        (!all.is_empty() || trouble.is_some()).then(|| Seen::Worlds { all: all.clone(), trouble: trouble.clone() })
    }
}
