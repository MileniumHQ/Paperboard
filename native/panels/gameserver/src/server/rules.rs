//! The rules of a server's world, while someone looks at them. The world's files say how they are
//! when it was last written, and the server says when one changes.
use std::collections::BTreeMap;

use super::*;
use crate::{
    games::{Rules, options::text},
    words::{Rule, Seen},
};

/// What it's told once it's ready, which v0.5 calls the same.
pub(super) const HELD: &str = "pendingGamerules";
/// How often the files are read again.
const AGAIN: Duration = Duration::from_secs(10);
/// How long a server may take to say that it was done.
const ANSWER: Duration = Duration::from_secs(15);

#[derive(Default)]
pub struct Book {
    all: Vec<Rule>,
    trouble: Option<String>,
    read: Option<Instant>,
    reading: bool,
    /// Something changed since that began.
    outdated: bool,
    /// What it said of them in this run.
    heard: BTreeMap<String, Value>,
    /// Whoever set one, by their ticket.
    waiting: Vec<(u64, String)>,
}

/// What's found out about them.
pub enum Learned {
    Read(Result<Vec<Rule>>),
    /// It should have answered this by now.
    Overdue(u64),
}

impl Book {
    pub fn stale(&mut self) {
        (self.read, self.outdated) = (None, self.reading);
    }

    pub fn is_fresh(&self) -> bool {
        self.read.is_some() && !self.reading
    }

    /// It has stopped, so all of it is in its files.
    pub fn over(&mut self) -> Vec<u64> {
        self.stale();
        self.heard.clear();
        self.waiting.drain(..).map(|(ticket, _)| ticket).collect()
    }
}

impl Server {
    fn rules(&self) -> Option<&'static dyn Rules> {
        self.runs()?.rules()
    }

    /// Returns whether that's done by now. If it isn't, `answers` has this ticket once it is.
    pub fn set_rule(&mut self, id: &str, value: &Value, ticket: u64) -> Result<bool> {
        let rules = self.rules().context("this game has no rules")?;
        if !self.book.all.iter().any(|own| own.id == id) || text(value).contains(char::is_control) {
            bail!("no rule {id} that's {value}");
        }
        if self.live.status != Status::Online {
            self.hold(HELD, id, text(value).into());
            self.known.news = true;
            return Ok(true);
        }
        self.book.waiting.push((ticket, id.into()));
        self.tell_rule(rules, id, value);
        self.later(ANSWER, What::Rules(Learned::Overdue(ticket)));
        Ok(false)
    }

    fn tell_rule(&mut self, rules: &dyn Rules, id: &str, value: &Value) {
        let commands = rules.commands(&self.saved, &self.folder, &self.facts.world, id, value);
        commands.iter().for_each(|command| self.say_to_it(command));
    }

    /// It's ready to hear what was set while it wasn't.
    pub(super) fn tell_rules(&mut self) {
        let Some(rules) = self.rules() else { return };
        if let Some(Value::Object(held)) = self.saved.settings.remove(HELD) {
            held.iter().filter(|(id, value)| ![*id, &text(value)].iter().any(|own| own.contains(char::is_control))).for_each(|(id, value)| {
                self.tell_rule(rules, id, value);
            });
        }
    }

    pub(super) fn hear_rule(&mut self, line: &str) {
        let Some((id, value)) = self.rules().and_then(|rules| rules.heard(line)) else { return };
        let done = self.book.waiting.extract_if(.., |(_, own)| *own == id).map(|(ticket, _)| (ticket, Ok(Value::Null)));
        self.answers.extend(done);
        self.book.heard.insert(id, value);
        self.known.news = true;
    }

    pub(super) fn learned(&mut self, learned: Learned) {
        let book = &mut self.book;
        match learned {
            Learned::Read(went) => {
                book.reading = false;
                book.read = (!std::mem::take(&mut book.outdated)).then(Instant::now);
                let (all, trouble) = match went {
                    Ok(all) => (all, None),
                    Err(error) => (std::mem::take(&mut book.all), Some(format!("{error:#}"))),
                };
                self.known.news |= (&all, &trouble) != (&book.all, &book.trouble);
                (book.all, book.trouble) = (all, trouble);
            }
            Learned::Overdue(ticket) => {
                let late = self.word("players.noAnswer", &[]);
                let overdue = self.book.waiting.extract_if(.., |(own, _)| *own == ticket).map(|_| (ticket, Err(late.clone())));
                self.answers.extend(overdue);
            }
        }
    }

    fn learn(&self, learning: impl Future<Output = Learned> + Send + 'static) {
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Rules(learning.await) }).await;
        });
    }

    /// Someone looks at them. Returns when to do so again.
    pub fn watch_rules(&mut self) -> Option<Duration> {
        let rules = self.rules()?;
        match self.book.read.map(|at| at.elapsed()) {
            _ if self.book.reading => {}
            Some(ago) if ago < AGAIN => return Some(AGAIN - ago),
            _ => {
                self.book.reading = true;
                let (saved, folder, world) = (self.saved.clone(), self.folder.clone(), self.facts.world.clone());
                self.learn(async move {
                    let went = spawn_blocking(move || rules.read(&saved, &folder, &world)).await;
                    Learned::Read(went.unwrap_or_else(|error| Err(error.into())))
                });
            }
        }
        Some(AGAIN)
    }

    pub(super) fn seen_rules(&self) -> Option<Seen> {
        self.book.read?;
        let held = self.saved.settings.get(HELD);
        let rule = |own: &Rule| {
            let id = &own.id;
            let held = held.and_then(|held| held.get(id)).map(|own| own.as_str().and_then(|own| serde_json::from_str(own).ok()).unwrap_or_else(|| own.clone()));
            Rule { value: held.or_else(|| self.book.heard.get(id).cloned()).unwrap_or_else(|| own.value.clone()), ..own.clone() }
        };
        Some(Seen::Rules { all: self.book.all.iter().map(rule).collect(), trouble: self.book.trouble.clone() })
    }
}
