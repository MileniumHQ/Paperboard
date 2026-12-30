//! Commands that someone keeps, to run them from the panel, Home or a script. The list is the same on every computer, and
//! each has its own runs of them.
mod list;
mod run;
pub mod widget;
mod window;

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::Result;
use paper::{
    blocks::Reply,
    keep::{Ask, Found, Heard, Hearing, Kept, Tell},
    panel::Panel,
    problem::Problem,
    store,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{sync::mpsc::UnboundedSender, time::sleep};

pub use self::{
    list::{LONGEST, LONGEST_NAME, Saved, forget, keep, list},
    run::{How, Run},
    window::{Draft, Shown},
};
use crate::{WORDS, now, shell, tail};

/// What the keepers of runs are called: this, the command's ID and when it began, as in v0.5.
pub const RUN: &str = "pinned_";
const MOST_RUNS: usize = 4;
const PATIENCE: Duration = Duration::from_secs(600);
/// How long one that's to stop has for that, in seconds.
const GRACE: u32 = 5;
/// How much of what it printed is at hand for its last lines.
const PRINTED: usize = 32 * 1024;
const VERSION: u32 = 1;

pub enum News {
    /// The run that has this name ended with this code, or it never started. And its last lines.
    Ended {
        name: String,
        went: Result<u32, String>,
        printed: String,
    },
    Late(String),
}

struct Running {
    name: String,
    id: String,
    began: u64,
    kept: Kept,
    /// It was made to end.
    why: Option<How>,
    waiting: Vec<Reply>,
}

/// `saved-commands.json`, as v0.5 has it too.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    version: u32,
    /// The list isn't in here.
    #[serde(default)]
    shared: bool,
    /// What was, before all computers had the same.
    #[serde(default, skip_serializing_if = "Value::is_null")]
    commands: Value,
    #[serde(default)]
    last_runs: BTreeMap<String, Value>,
}

/// This computer's runs.
pub struct Runs {
    file: PathBuf,
    commands: Value,
    /// Nothing is run then, and nothing is written over it.
    pub unreadable: Option<Problem>,
    last: BTreeMap<String, Run>,
    running: Vec<Running>,
    news: UnboundedSender<News>,
}

impl Runs {
    pub async fn load(data: &Path, news: UnboundedSender<News>, panel: &mut Panel) -> Result<Self> {
        let file = data.join("saved-commands.json");
        let mut own = Self { file, commands: Value::Null, unreadable: None, last: BTreeMap::new(), running: Vec::new(), news };
        own.read(panel);
        for name in Kept::names()? {
            let Some((id, began)) = name.strip_prefix(RUN).and_then(|rest| rest.rsplit_once('_')) else { continue };
            // v0.5 wrote it with letters too. TODO(remove after v0.7)
            let (id, began) = (id.to_string(), began.parse().or_else(|_| u64::from_str_radix(began, 36)).unwrap_or_default());
            let is_known = list(panel).iter().any(|own| own.id == id);
            match Kept::find(&name).await? {
                Found::Runs(kept, hearing) if is_known => {
                    let left = PATIENCE.saturating_sub(Duration::from_millis(now().saturating_sub(began)));
                    own.follow(name, id, began, kept, hearing, left);
                }
                // It was removed while it ran
                Found::Runs(kept, _) => kept.ask(&Ask::End { within: GRACE }),
                Found::Lost(_) if is_known => {
                    let error = Problem::new(&WORDS, "restartedUnseen").to_string();
                    own.last.insert(id, Run { state: How::Failed, started_at: began, ended_at: now(), error, ..Default::default() });
                }
                Found::Lost(_) | Found::Nothing => {}
            }
        }
        Ok(own)
    }

    /// Reads the file, also again after it couldn't be.
    pub fn read(&mut self, panel: &mut Panel) {
        let wrong = |why: Problem| Problem::new(&WORDS, "savedUnreadable").because("error", why);
        self.unreadable = None;
        let saved = match store::load::<File>(&self.file) {
            Ok(None) => return,
            Ok(Some(file)) if file.version == VERSION => file,
            Ok(Some(file)) => {
                self.unreadable = Some(wrong(Problem::new(&WORDS, "fileVersion").with("version", file.version).with("expected", VERSION)));
                return;
            }
            Err(error) => {
                self.unreadable = Some(wrong(error.into()));
                return;
            }
        };
        self.commands = saved.commands;
        self.last = saved.last_runs.into_iter().filter_map(|(id, run)| Some((id, serde_json::from_value(run).ok()?))).collect();
        if !saved.shared {
            list::take_over(panel, &self.commands);
            self.save(panel);
        }
    }

    fn save(&mut self, panel: &Panel) {
        let list = list(panel);
        self.last.retain(|id, _| list.iter().any(|own| own.id == *id));
        let last_runs = self.last.iter().map(|(id, run)| (id.clone(), json!(run))).collect();
        match store::save(&self.file, &File { version: VERSION, shared: true, commands: self.commands.clone(), last_runs }) {
            Ok(()) => panel.reports().fixed("last-run"),
            Err(error) => panel.reports().wrong("last-run", &Problem::new(&WORDS, "lastRunNotSaved"), &Problem::from(error)),
        }
    }

    /// The last run of each command, or the one that goes on.
    pub fn all(&self) -> BTreeMap<String, Run> {
        let running = self.running.iter().map(|own| (own.id.clone(), Run { started_at: own.began, ..Default::default() }));
        self.last.iter().map(|(id, run)| (id.clone(), run.clone())).chain(running).collect()
    }

    pub fn start(&mut self, saved: &Saved) -> Result<(), Problem> {
        if let Some(why) = &self.unreadable {
            return Err(why.clone());
        }
        if self.running.iter().any(|own| own.id == saved.id) {
            return Err(Problem::new(&WORDS, "alreadyRunning").with("command", &saved.label));
        }
        if self.running.len() >= MOST_RUNS {
            return Err(Problem::new(&WORDS, "tooManyRuns").with("max", MOST_RUNS));
        }
        let began = now();
        let name = format!("{RUN}{}_{began}", saved.id);
        let failed = |error| Problem::new(&WORDS, "couldNotStart").with("command", &saved.label).with("error", error);
        let (kept, hearing) = Kept::start(&name, &shell::one_shot(&saved.command), None).map_err(failed)?;
        self.follow(name, saved.id.clone(), began, kept, hearing, PATIENCE);
        Ok(())
    }

    fn follow(&mut self, name: String, id: String, began: u64, kept: Kept, mut hearing: Hearing, left: Duration) {
        let news = self.news.clone();
        self.running.push(Running { name: name.clone(), id, began, kept, why: None, waiting: Vec::new() });
        tokio::spawn(async move {
            let mut printed = Vec::new();
            let late = sleep(left);
            tokio::pin!(late);
            let mut is_late = false;
            let went = loop {
                let heard = tokio::select! {
                    heard = hearing.next() => heard,
                    () = &mut late, if !is_late => {
                        is_late = true;
                        // quiet: fails only when the panel ends
                        let _ = news.send(News::Late(name.clone()));
                        continue;
                    }
                };
                match heard {
                    Some(Heard::Printed(bytes)) => {
                        printed.extend(bytes);
                        printed.drain(..printed.len().saturating_sub(PRINTED));
                    }
                    Some(Heard::Told(Tell::Ended { code })) => break Ok(code),
                    Some(Heard::Told(_)) => {}
                    Some(Heard::Failed(why)) => break Err(why),
                    None => break Err("its keeper is gone".into()),
                }
            };
            let printed = tail(&String::from_utf8_lossy(&printed));
            // quiet: the same
            let _ = news.send(News::Ended { name, went, printed });
        });
    }

    pub fn of(&self, id: &str) -> Option<Run> {
        self.all().remove(id)
    }

    /// Makes it end. Whoever asked hears once it has.
    pub fn stop(&mut self, saved: &Saved, lang: &str, reply: Reply) {
        match self.running.iter_mut().find(|own| own.id == saved.id) {
            Some(own) => {
                own.waiting.push(reply);
                own.end(How::Stopped);
            }
            None => {
                reply.fail(Problem::new(&WORDS, "notRunning").with("command", &saved.label).say(lang));
            }
        }
    }

    /// Returns the command whose run is over, how that went, and who waited for it.
    pub fn hear(&mut self, panel: &Panel, news: News) -> Option<(String, Run, Vec<Reply>)> {
        let (name, went, printed) = match news {
            News::Ended { name, went, printed } => (name, went, printed),
            News::Late(name) => {
                self.running.iter_mut().filter(|own| own.name == name).for_each(|own| own.end(How::TimedOut));
                return None;
            }
        };
        let own = self.running.remove(self.running.iter().position(|own| own.name == name)?);
        let run = Run { started_at: own.began, ended_at: now(), output: printed, ..Default::default() };
        let run = match (own.why, went) {
            (Some(state), Ok(_)) => Run { state, ..run },
            (None, Ok(code)) => Run { state: How::Exited, exit_code: Some(code.into()), ..run },
            (_, Err(error)) => Run { state: How::Failed, error, ..run },
        };
        self.last.insert(own.id.clone(), run.clone());
        if self.unreadable.is_none() {
            self.save(panel);
        }
        Some((own.id, run, own.waiting))
    }
}

impl Running {
    fn end(&mut self, why: How) {
        if self.why.is_none() {
            self.why = Some(why);
            self.kept.ask(&Ask::End { within: GRACE });
        }
    }
}
