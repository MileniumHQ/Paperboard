//! A server that gets the newest of its software by itself: before each start, and by restarting for it.
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use paper::{ConsoleLineType, panel::Panel};

use super::{News, Server, What, explain};
use crate::{
    games::{Pending, steam::Steam},
    words::{Choice, Setup, Status, Step},
};

/// How often one that runs asks for it.
const EVERY: Duration = Duration::from_secs(3600);
/// How many minutes players have before it restarts.
const WARNING: u64 = 5;

#[derive(Default)]
pub struct Updates {
    /// It starts once this is known, with whether its agreement was accepted.
    before: Option<bool>,
    /// It's known, so the next start is with what's there.
    known: bool,
    next: Option<Instant>,
    /// When it restarts, as there's something newer.
    restarts: Option<Instant>,
}

impl Updates {
    /// Whether what it's getting is an update.
    pub fn is_known(&self) -> bool {
        self.known
    }
}

impl Server {
    /// What there is instead of what it has. `None` when it's not to look for that.
    fn newest(&self, panel: &Panel) -> Option<Pending<Option<Choice>>> {
        let runs = self.runs().filter(|own| own.updates() && self.saved.is_set_up() && self.saved.automation().auto_update)?;
        let has = self.saved.choice();
        if let Some(app) = runs.steam() {
            let (packages, lang, build) = (panel.packages(), self.lang.clone(), self.facts.build.clone());
            return Some(Box::pin(async move {
                let newest = Steam::get(&packages, &lang).await?.newest(app).await?.build;
                Ok((newest != build).then_some(Choice { version: newest, ..has }))
            }));
        }
        let all = runs.versions(&has.software, panel.endpoints());
        Some(Box::pin(async move {
            let newest = all.await?.into_iter().find(|own| !own.early).context("there are no versions")?;
            Ok((newest.id != has.version).then_some(Choice { version: newest.id, pack: None, ..has }))
        }))
    }

    /// Whether it looks for something newer first. Then it starts once it has that.
    pub fn updates_first(&mut self, panel: &Panel, agree: bool) -> bool {
        if std::mem::take(&mut self.updates.known) {
            return false;
        }
        let Some(newest) = self.newest(panel) else { return false };
        self.run += 1;
        self.updates.before = Some(agree);
        self.setup = Some(Setup::Going { step: Step::Looking, share: None, of: None });
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        self.job.spawn(async move {
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Newest(newest.await) }).await;
        });
        true
    }

    pub fn newest_is(&mut self, panel: &Panel, went: Result<Option<Choice>>) {
        let Some(agree) = self.updates.before.take() else { return self.newest_meanwhile(went) };
        (self.setup, self.starts, self.updates.known) = (None, Some(agree), true);
        match went {
            Ok(None) => {}
            Ok(Some(choice)) => {
                self.say(ConsoleLineType::Info, "console.updatesFirst", &[("version", &choice.version)]);
                if let Err(error) = self.install(panel, choice, None) {
                    self.say(ConsoleLineType::Error, "console.failed", &[("error", &format!("{error:#}"))]);
                    self.fail(true, format!("{error:#}"));
                }
            }
            Err(error) => self.say(ConsoleLineType::Error, "console.updateUnknownFirst", &[("error", &explain(&error, &self.lang))]),
        }
    }

    fn newest_meanwhile(&mut self, went: Result<Option<Choice>>) {
        match went {
            Ok(None) => {}
            Ok(Some(choice)) => {
                self.say(ConsoleLineType::Info, "console.updateIsOut", &[("version", &choice.version)]);
                let warned = !self.live.players.is_empty();
                if warned {
                    self.tell_players("automation.updateWarning", WARNING);
                }
                self.updates.restarts = Some(Instant::now() + Duration::from_secs(if warned { WARNING * 60 } else { 0 }));
            }
            Err(error) => self.say(ConsoleLineType::Error, "console.updateUnknown", &[("error", &explain(&error, &self.lang))]),
        }
    }

    /// Returns when to look again.
    pub fn stay_new(&mut self, panel: &Panel) -> Option<Duration> {
        let newest = if self.live.status == Status::Online { self.newest(panel) } else { None };
        let Some(newest) = newest else {
            (self.updates.next, self.updates.restarts) = (None, None);
            return None;
        };
        let now = Instant::now();
        if let Some(at) = self.updates.restarts {
            if at > now {
                return Some(at - now);
            }
            // Its files may be being copied, and it's done after that
            if self.under.is_none() {
                self.say(ConsoleLineType::Info, "console.updateRestart", &[]);
                self.stop(true);
            }
            return None;
        }
        let next = *self.updates.next.get_or_insert(now + EVERY);
        if next > now {
            return Some(next - now);
        }
        self.updates.next = Some(now + EVERY);
        self.hear_of(async { What::Newest(newest.await) });
        Some(EVERY)
    }
}
