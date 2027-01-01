//! A server's backups. One that runs goes on meanwhile: it writes its world to the disk, and nothing more there
//! until its files are copied.
use anyhow::anyhow;
use paper::{BackupAt, BackupNews, BackupStep, BackupWant, backups::NoBackup};
use serde_json::json;
use tokio::sync::mpsc::UnboundedSender;

use super::*;
use crate::{
    restore::{Journal, Restoring, not_its_own},
    words::{Backing, BackingStep},
};

/// The answer to whoever wanted something that someone stopped.
pub const CALLED_OFF: Value = Value::Bool(false);
/// How often a server's files are copied that it writes meanwhile, before it's stopped for that.
const TRIES: u32 = 3;
/// What tells those that were due from those that someone made, which stay. v0.5's own.
pub const ROUTINE: &str = "Routine backup";

/// How many files are named that couldn't be backed up.
const NAMED: usize = 3;

/// The backup that's made, or put back.
pub struct Under {
    /// What's heard of an earlier one doesn't count.
    number: u32,
    step: BackingStep,
    percent: Option<u8>,
    /// It ends when this goes.
    job: JoinSet<()>,
    /// Whoever wanted it.
    tickets: Vec<u64>,
    what: Doing,
    /// Once it has stopped for this, it starts again.
    starts: bool,
    /// How often its files were written while they were copied.
    tries: u32,
}

/// One that's made by itself.
#[derive(Clone)]
pub struct Routine {
    /// So many are kept at this place.
    pub keep: u32,
    pub at: String,
    pub lang: String,
}

impl Under {
    pub fn percent(&self) -> Option<u8> {
        self.percent
    }

    pub fn starts(&self) -> bool {
        self.starts
    }
}

enum Doing {
    Make {
        what: Copied,
        /// It writes nothing to the disk by itself anymore, or wrote all it has as it stopped.
        quiet: bool,
        /// And its files are copied while it runs.
        runs: bool,
        /// Those of them that it writes when it saves, as they were then.
        were: Vec<Option<(SystemTime, u64)>>,
    },
    Restore {
        brought: Option<Box<Brought>>,
    },
    /// This world is on its way here.
    Add(String),
    /// Files are.
    Bring,
    /// The game makes this world, and is to run it.
    Create {
        name: String,
        how: Map<String, Value>,
    },
}

/// What a server's files are copied for.
enum Copied {
    Backup {
        routine: Option<Routine>,
        place: words::Place,
        label: Option<String>,
    },
    /// For someone who wants this one of its worlds.
    World(String),
}

pub struct Brought {
    saved: Saved,
    /// Where its files are in what was brought.
    from: String,
}

pub enum Backed {
    Going(BackupStep, Option<u8>),
    /// The same of what the daemon has no part in.
    Share(Option<u8>),
    Step(BackingStep),
    Copied,
    /// It should have written its world by now.
    Unwritten,
    Made(Result<BackupInfo, NoBackup>),
    Brought(Result<Box<Brought>, String>),
    /// A world came or is ready to go, or files came.
    Passed(Result<Value, String>),
    Put(Result<Box<(Restoring, Journal)>, String>),
}

/// How a backup of a server ended.
pub struct Ended {
    pub routine: bool,
    pub went: Result<(), NoBackup>,
}

fn percent(done: u64, of: u64) -> Option<u8> {
    games::share(done, Some(of))
}

impl Server {
    pub fn backing(&self) -> Option<Backing> {
        let own = self.under.as_ref()?;
        let world = match &own.what {
            Doing::Add(name) | Doing::Make { what: Copied::World(name), .. } => name.clone(),
            _ => String::new(),
        };
        Some(Backing { step: own.step, percent: own.percent, world })
    }

    fn managed(&self) -> &'static [&'static str] {
        self.runs().map(|runs| runs.managed()).unwrap_or_default()
    }

    /// What's in its folder of the others, when it's the one that has none for itself.
    pub(super) fn not_its_own(&self) -> Vec<String> {
        if self.saved.directory.is_empty() { not_its_own(&self.servers) } else { Vec::new() }
    }

    /// Its files have to stay as they are, so it can't start yet.
    pub fn is_held(&self) -> bool {
        self.under.as_ref().is_some_and(|own| match own.step {
            BackingStep::Copying => matches!(own.what, Doing::Make { runs: false, .. }),
            step => matches!(step, BackingStep::Replacing | BackingStep::Making),
        })
    }

    fn begin_under(&mut self, step: BackingStep, what: Doing, ticket: Option<u64>) {
        self.backed += 1;
        self.under =
            Some(Under { number: self.backed, step, percent: None, job: JoinSet::new(), tickets: ticket.into_iter().collect(), what, starts: false, tries: 0 });
    }

    /// Runs this as part of what's under way.
    pub(super) fn work<F: Future<Output = ()> + Send + 'static>(&mut self, work: impl FnOnce(UnboundedSender<Backed>) -> F) {
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        let Some(under) = &mut self.under else { return };
        let (tell, mut told) = mpsc::unbounded_channel();
        let (work, number) = (work(tell), under.number);
        let pass = async move {
            while let Some(own) = told.recv().await {
                if news.send(News { server: server.clone(), run, what: What::Backup(number, own) }).await.is_err() {
                    return;
                }
            }
        };
        under.job = JoinSet::new();
        under.job.spawn(async move {
            tokio::join!(work, pass);
        });
    }

    /// Makes a backup once it can. `answers` has this ticket when that's done.
    pub fn back_up(&mut self, routine: Option<Routine>, place: words::Place, label: Option<String>, ticket: Option<u64>) -> Result<()> {
        match &mut self.under {
            Some(under) if matches!(under.what, Doing::Make { what: Copied::Backup { .. }, .. }) => under.tickets.extend(ticket),
            Some(_) => bail!(self.word("backups.busy", &[])),
            None => self.begin_under(
                BackingStep::Waiting,
                Doing::Make { what: Copied::Backup { routine, place, label }, quiet: false, runs: false, were: Vec::new() },
                ticket,
            ),
        }
        Ok(())
    }

    /// The same, but for a zip of this world.
    pub(super) fn begin_packing(&mut self, name: String, ticket: u64) {
        self.begin_under(BackingStep::Waiting, Doing::Make { what: Copied::World(name), quiet: false, runs: false, were: Vec::new() }, Some(ticket));
    }

    pub(super) fn begin_adding(&mut self, name: String, ticket: u64) {
        self.begin_under(BackingStep::Uploading, Doing::Add(name), Some(ticket));
    }

    pub(super) fn begin_making(&mut self, name: String, how: Map<String, Value>, ticket: u64) {
        self.begin_under(BackingStep::Making, Doing::Create { name, how }, Some(ticket));
    }

    pub(super) fn begin_bringing(&mut self, ticket: u64) {
        self.begin_under(BackingStep::Uploading, Doing::Bring, Some(ticket));
    }

    /// Puts a backup back. It goes on until its files are here.
    pub fn restore(&mut self, at: BackupAt, ticket: Option<u64>) -> Result<()> {
        if self.under.is_some() || self.is_busy() {
            bail!(self.word("backups.busy", &[]));
        }
        self.begin_under(BackingStep::Loading, Doing::Restore { brought: None }, ticket);
        let into = Restoring::of(&self.saved.id).begin();
        let (backups, saved, lang) = (self.backups.clone(), self.saved.clone(), self.lang.clone());
        self.work(|tell| async move {
            let going = |news| tell_of(&tell, news);
            let went = async {
                let into = into.map_err(|error| format!("{error:#}"))?;
                let brought = backups.bring(at, Vec::new(), into.to_string_lossy().into_owned(), &lang, going).await.map_err(|no| no.why)?;
                brought_for(saved, brought, &lang).map(Box::new).map_err(|error| format!("{error:#}"))
            };
            let went = went.await;
            // quiet: nobody wants it anymore
            let _ = tell.send(Backed::Brought(went));
        });
        Ok(())
    }

    /// Goes on with what's under way, as far as the server is ready for it.
    pub fn advance(&mut self) {
        let (status, busy) = (self.live.status, self.is_busy() && (self.starts.is_none() || self.wanted.is_some()) && !self.backs_up_to_move());
        let has_commands = self.runs().is_none_or(|runs| runs.has_commands());
        let pauses = self.runs().is_none_or(|runs| !runs.pause().is_empty());
        let Some(under) = &mut self.under else { return };
        match (under.step, &mut under.what) {
            // It stopped in the middle, so what was copied can be half of something
            (BackingStep::Pausing, _) | (BackingStep::Copying, Doing::Make { runs: true, .. }) if status != Status::Online => {
                (under.job, under.step, under.percent) = (JoinSet::new(), BackingStep::Waiting, None);
                self.live.paused = false;
                self.advance();
            }
            (BackingStep::Waiting, Doing::Make { .. }) if status == Status::Offline && !busy => self.copy(false),
            (BackingStep::Waiting, Doing::Make { quiet, .. }) if status == Status::Online && (!has_commands || under.tries >= TRIES) => {
                // One that's told to stop writes everything first, and one that isn't says so
                (under.step, *quiet) = (BackingStep::Halting, has_commands);
                if let Some(Ok(line)) = self.runs().filter(|_| has_commands).map(|runs| runs.tell(&self.word("backups.willBeBack", &[]))) {
                    self.say_to_it(&line);
                }
                self.stop(false);
                self.under.iter_mut().for_each(|own| own.starts = true);
            }
            (BackingStep::Halting, Doing::Make { quiet, .. }) if status == Status::Offline => {
                if *quiet {
                    self.copy(false);
                } else {
                    let number = under.number;
                    self.later(Duration::ZERO, What::Backup(number, Backed::Unwritten));
                }
            }
            // Someone started it again meanwhile
            (BackingStep::Halting, _) if matches!(status, Status::Starting | Status::Online) => under.step = BackingStep::Waiting,
            // Its files are whole at any time
            (BackingStep::Waiting, Doing::Make { .. }) if status == Status::Online && !pauses => self.copy(true),
            (BackingStep::Waiting, Doing::Make { quiet, .. }) if status == Status::Online && !self.saving => {
                (under.step, *quiet) = (BackingStep::Pausing, false);
                let number = under.number;
                self.live.paused = true;
                for command in self.runs().iter().flat_map(|runs| runs.pause()) {
                    self.write(command);
                }
                self.later(SAVING, What::Backup(number, Backed::Unwritten));
            }
            (BackingStep::Stopping, Doing::Restore { brought }) if status == Status::Offline && !busy => {
                under.step = BackingStep::Replacing;
                let Some(brought) = brought.take() else { return };
                let Brought { saved, from } = *brought;
                let (own, starts) = (Restoring::of(&saved.id), under.starts);
                let stays = self.managed().iter().map(ToString::to_string).chain(self.not_its_own()).collect::<Vec<_>>();
                self.work(|tell| async move {
                    let went = spawn_blocking(move || own.put(saved, &from, &stays, starts).map(|journal| Box::new((own, journal)))).await;
                    let went = went.map_err(Error::from).flatten().map_err(|error| format!("{error:#}"));
                    // quiet: the panel is ending, and it's finished at its next start
                    let _ = tell.send(Backed::Put(went));
                });
            }
            (BackingStep::Stopping, _) if status != Status::Offline && status != Status::Stopping => {
                under.starts = true;
                self.stop(false);
            }
            _ => {}
        }
    }

    /// When the files were written last that a save writes bit by bit, and how large they are.
    fn rewritten(&self) -> Vec<Option<(SystemTime, u64)>> {
        let all = self.runs().map(|runs| runs.rewrites(&self.its())).unwrap_or_default();
        let how = |path: PathBuf| path.metadata().ok().and_then(|own| Some((own.modified().ok()?, own.len())));
        all.into_iter().map(how).collect()
    }

    /// It saved while its files were copied, so they're copied again.
    fn copies_again(&mut self) -> bool {
        let now = self.rewritten();
        let Some(Under { step, percent, job, tries, what: Doing::Make { runs: true, were, .. }, .. }) = &mut self.under else { return false };
        if *were == now {
            return false;
        }
        (*job, *step, *percent, *tries) = (JoinSet::new(), BackingStep::Waiting, None, *tries + 1);
        self.unpause();
        true
    }

    /// Whatever writes to its files waits, and so does this for what's been written.
    fn copy(&mut self, runs: bool) {
        let now = self.rewritten();
        let Some(Under { step, percent, what: Doing::Make { what, runs: own, were, .. }, .. }) = &mut self.under else { return };
        (*step, *percent, *own, *were) = (BackingStep::Copying, None, runs, now);
        let (routine, place, label) = match what {
            Copied::World(name) => {
                let name = name.clone();
                return self.pack(name);
            }
            Copied::Backup { routine, place, label } => (routine.clone(), place.clone(), label.clone()),
        };
        let own = Path::new(&self.saved.directory);
        let managed = self.managed().iter().map(|name| own.join(name).to_string_lossy().into_owned());
        let exclude = managed.chain(self.not_its_own()).collect();
        let id = self.saved.id.clone();
        let want = BackupWant::Make {
            target: Some(id.clone()),
            name: Some(self.saved.name.clone()),
            label: routine.as_ref().map(|_| ROUTINE.into()).or(label),
            root: None,
            paths: vec![self.saved.directory.clone()],
            exclude,
            skip: self.runs().iter().flat_map(|runs| runs.not_backed_up()).map(ToString::to_string).collect(),
            data: json!({ "game": self.saved.game, "settings": self.saved.settings }),
        };
        let lang = routine.as_ref().map(|own| own.lang.clone()).filter(|lang| !lang.is_empty()).unwrap_or_else(|| self.lang.clone());
        let backups = self.backups.clone();
        // What comes next can change all of it
        let is_whole = self.backs_up_to_move();
        self.work(|tell| async move {
            let went = async {
                if let Some(place) = place {
                    backups.keep_at(Some(id.clone()), place, &lang).await?;
                }
                let (made, left_out) = backups.make(want, &lang, |news| tell_of(&tell, news)).await?;
                if is_whole && !left_out.is_empty() {
                    let files = left_out.iter().take(NAMED).map(String::as_str).collect::<Vec<_>>().join(", ");
                    return Err(NoBackup { why: WORDS.get(&lang, "backups.notWhole", &[("files", &files)]), away: false });
                }
                if let Some(Routine { keep, at, .. }) = routine {
                    let why = |no: NoBackup| WORDS.get(&lang, "backups.notPruned", &[("error", &no.why)]);
                    backups.prune(&id, &at, ROUTINE, keep, &lang).await.map_err(|no| NoBackup { why: why(no), away: false })?;
                }
                Ok(made)
            };
            let went = went.await;
            // quiet: nobody wants it anymore
            let _ = tell.send(Backed::Made(went));
        });
    }

    pub(super) fn is_pausing(&self) -> bool {
        self.under.as_ref().is_some_and(|own| own.step == BackingStep::Pausing)
    }

    /// What it says about writing its world, which a backup waits for.
    pub(super) fn heard_paused(&mut self, saved: bool) {
        if let Some(Under { step: BackingStep::Halting, what: Doing::Make { quiet, .. }, .. }) = &mut self.under {
            return *quiet |= saved;
        }
        let Some(Under { step: BackingStep::Pausing, what: Doing::Make { quiet, .. }, .. }) = &mut self.under else { return };
        // It can also have saved it for someone else before
        if !saved {
            *quiet = true;
        } else if *quiet {
            self.copy(true);
        }
    }

    /// It writes to the disk by itself again.
    pub(super) fn unpause(&mut self) {
        if std::mem::take(&mut self.live.paused)
            && self.live.status == Status::Online
            && let Some(command) = self.runs().and_then(|runs| runs.unpause())
        {
            self.write(command);
        }
    }

    /// It starts again when it stopped to be copied.
    fn back_on(&mut self) {
        let Some(under) = self.under.as_mut().filter(|own| matches!(own.what, Doing::Make { .. })) else { return };
        if !std::mem::take(&mut under.starts) {
            return;
        }
        self.come_back();
    }

    /// Someone stopped it for good.
    pub(super) fn stay_stopped(&mut self) {
        self.under.iter_mut().filter(|own| matches!(own.what, Doing::Make { .. })).for_each(|own| own.starts = false);
    }

    pub fn stop_backup(&mut self) -> Result<()> {
        // Then it's as good as done
        if self.under.as_ref().is_some_and(|own| own.step == BackingStep::Replacing) {
            bail!(self.word("backups.busy", &[]));
        }
        self.end_under(Ok(CALLED_OFF));
        Ok(())
    }

    /// Whoever wanted this doesn't anymore. A backup that nobody else wants isn't made then.
    pub fn call_off(&mut self, ticket: u64) {
        if self.packs == Some(ticket) {
            return self.stop(false);
        }
        let Some(under) = &mut self.under else { return };
        let wanted = under.tickets.len();
        under.tickets.retain(|own| *own != ticket);
        let is_routine = matches!(under.what, Doing::Make { what: Copied::Backup { routine: Some(_), .. }, .. });
        if under.tickets.len() < wanted && under.tickets.is_empty() && !is_routine && !matches!(under.what, Doing::Restore { .. }) {
            self.end_under(Ok(CALLED_OFF));
        }
    }

    /// Nothing is under way anymore, and whoever wanted it hears how it went.
    pub(super) fn end_under(&mut self, went: Result<Value, String>) -> Option<Under> {
        self.unpause();
        self.back_on();
        let mut under = self.under.take()?;
        self.answers.extend(under.tickets.drain(..).map(|ticket| (ticket, went.clone())));
        Some(under)
    }

    pub(super) fn backed(&mut self, number: u32, news: Backed) -> Next {
        let is_so = self.under.as_ref().is_some_and(|own| own.number == number);
        if !is_so || (matches!(news, Backed::Passed(_) | Backed::Copied) && self.copies_again()) {
            return Next::Nothing;
        }
        let Some(under) = &mut self.under else { return Next::Nothing };
        match news {
            Backed::Going(step, percent) => {
                let its = [(BackupStep::Packing, BackingStep::Copying), (BackupStep::Saving, BackingStep::Saving), (BackupStep::Loading, BackingStep::Loading)];
                if its.contains(&(step, under.step)) {
                    under.percent = percent;
                }
            }
            Backed::Share(percent) => under.percent = percent,
            Backed::Step(step) => (under.step, under.percent) = (step, None),
            Backed::Passed(mut went) => {
                if let (Doing::Create { name, how }, Ok(_)) = (&mut under.what, &went) {
                    let (name, how) = (std::mem::take(name), std::mem::take(how));
                    let chosen = self.worlds().and_then(|worlds| self.choose_world(worlds, name, Some(how)));
                    went = chosen.map(|()| Value::Null).map_err(|error| format!("{error:#}"));
                }
                self.changed();
                self.end_under(went);
            }
            Backed::Copied => {
                (under.step, under.percent) = (BackingStep::Saving, None);
                self.unpause();
                self.back_on();
            }
            Backed::Unwritten if matches!(under.step, BackingStep::Pausing | BackingStep::Halting) => {
                let why = self.word("backups.unwritten", &[]);
                return self.made(Err(NoBackup { why, away: false }));
            }
            Backed::Unwritten => {}
            Backed::Made(went) => return self.made(went),
            Backed::Brought(Ok(own)) => {
                under.what = Doing::Restore { brought: Some(own) };
                (under.step, under.percent) = (BackingStep::Stopping, None);
            }
            Backed::Brought(Err(why)) => return self.unrestored(why),
            Backed::Put(Ok(own)) => {
                self.end_under(Ok(Value::Null));
                return Next::Restored(own);
            }
            Backed::Put(Err(why)) => return self.unrestored(why),
        }
        Next::Nothing
    }

    fn made(&mut self, went: Result<BackupInfo, NoBackup>) -> Next {
        let answer = went.as_ref().map(|made| json!(made)).map_err(|no| no.why.clone());
        let Some(Under { what: Doing::Make { what: Copied::Backup { routine, .. }, .. }, .. }) = self.end_under(answer) else { return Next::Nothing };
        self.happened.push(match &went {
            Ok(made) => Happened::BackedUp(made.clone()),
            Err(no) => Happened::NotBackedUp(no.why.clone()),
        });
        self.moves_after(went.as_ref().map(drop).map_err(|no| no.why.clone()));
        Next::BackedUp(Ended { routine: routine.is_some(), went: went.map(drop) })
    }

    fn unrestored(&mut self, why: String) -> Next {
        if self.arriving {
            self.fail(true, why.clone());
        }
        if self.end_under(Err(why)).is_some_and(|under| under.starts) { Next::Start } else { Next::Nothing }
    }
}

/// The server a backup was brought for, as it's to be from then on.
fn brought_for(saved: Saved, (info, data): (BackupInfo, Value), lang: &str) -> Result<Brought> {
    let say = |words: &str| anyhow!(WORDS.get(lang, words, &[]));
    let (game, settings) = match data.get("settings") {
        Some(settings) => (data["game"].as_str(), settings),
        // Those from before v0.5 only had the settings
        None => (None, &data),
    };
    let settings = settings.as_object().with_context(|| say("backups.noServer"))?.clone();
    let game = match game {
        Some(game) if saved.game.is_empty() || saved.game == game => game.into(),
        Some(_) => return Err(say("backups.otherGame")),
        None if saved.game.is_empty() => return Err(say("backups.tooOld")),
        None => saved.game.clone(),
    };
    let from = info.paths.into_iter().next().unwrap_or_default();
    Ok(Brought { saved: Saved { game, settings, ..saved }, from })
}

fn tell_of(tell: &UnboundedSender<Backed>, news: BackupNews) {
    // quiet: nobody wants it anymore
    let _ = match news {
        BackupNews::Going { step, done, of } => tell.send(Backed::Going(step, percent(done, of))),
        BackupNews::Copied => tell.send(Backed::Copied),
        _ => Ok(()),
    };
}
