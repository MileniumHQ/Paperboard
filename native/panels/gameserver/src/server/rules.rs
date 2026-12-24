//! The rules of a server's world, while someone looks at them. The world's files say how they are
//! when it was last written, and the server says when one changes.
use std::collections::BTreeMap;

use super::*;
use crate::{
    games::{Names, Rules, options::text},
    words::{Rule, Seen},
};

/// What it's told once it's ready, which v0.5 calls the same.
pub(super) const HELD: &str = "pendingGamerules";
/// How often the files are read again.
const AGAIN: Duration = Duration::from_secs(10);
/// How long a server may take to say that it was done.
const ANSWER: Duration = Duration::from_secs(15);

/// What they're called in a language, and why not in that one.
type Named = (Names, Option<String>);

#[derive(Default)]
pub struct Book {
    all: Vec<(String, Value)>,
    trouble: Option<String>,
    read: Option<Instant>,
    reading: bool,
    /// What it said of them in this run.
    heard: BTreeMap<String, Value>,
    /// By the version and the language. `None` while that's looked up.
    names: HashMap<(String, String), Option<Named>>,
    /// Whoever set one, by their ticket.
    waiting: Vec<(u64, String)>,
    /// It was asked to write a world that it hasn't written yet.
    asked: bool,
}

/// What's found out about them.
pub enum Learned {
    Read(Result<Vec<(String, Value)>>),
    Names((String, String), Result<Named>),
    /// It should have answered this by now.
    Overdue(u64),
}

impl Book {
    pub fn stale(&mut self) {
        self.read = None;
    }

    /// It has stopped, so all of it is in its files.
    pub fn over(&mut self) -> Vec<u64> {
        self.stale();
        self.heard.clear();
        self.asked = false;
        self.waiting.drain(..).map(|(ticket, _)| ticket).collect()
    }
}

impl Server {
    fn rules(&self) -> Option<&'static dyn Rules> {
        self.runs()?.rules()
    }

    /// Returns whether that's done by now. If it isn't, `answers` has this ticket once it is.
    pub fn set_rule(&mut self, panel: &Panel, id: &str, value: &Value, ticket: u64) -> Result<bool> {
        let rules = self.rules().context("this game has no rules")?;
        if !self.book.all.iter().any(|(own, _)| own == id) || text(value).contains(char::is_control) {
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
        self.console.send(panel);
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
                (book.reading, book.read) = (false, Some(Instant::now()));
                let (all, trouble) = match went {
                    Ok(all) => (all, None),
                    Err(error) => (std::mem::take(&mut book.all), Some(format!("{error:#}"))),
                };
                self.known.news |= (&all, &trouble) != (&book.all, &book.trouble);
                (book.all, book.trouble) = (all, trouble);
            }
            Learned::Names(of, went) => {
                match went {
                    Ok(own) => drop(book.names.insert(of, Some(own))),
                    Err(error) => {
                        let why = explain(&error, &of.1);
                        book.names.insert(of, Some((Names::new(), Some(why))));
                    }
                }
                self.known.news = true;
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

    /// Someone looks at them, in these languages. Returns when to do so again.
    pub fn watch_rules(&mut self, panel: &Panel, langs: &HashSet<&String>) -> Option<Duration> {
        let rules = self.rules().filter(|_| !langs.is_empty())?;
        for lang in langs {
            let of = (self.facts.version.clone(), lang.to_string());
            // One that couldn't be looked up is, when someone comes back to it
            if !self.book.names.contains_key(&of) {
                self.book.names.insert(of.clone(), None);
                let names = rules.names(&self.saved, &self.folder, lang, panel.endpoints());
                self.learn(async move { Learned::Names(of, names.await) });
            }
        }
        if self.live.status == Status::Online && self.book.read.is_some() && self.book.all.is_empty() && !self.book.asked {
            // A new world is only in its files once it was saved
            self.book.asked = true;
            self.write(self.runs()?.save());
        }
        match self.book.read.map(|at| at.elapsed()) {
            _ if self.book.reading => {}
            Some(ago) if ago < AGAIN => return Some(AGAIN - ago),
            _ => {
                self.book.reading = true;
                let (folder, world) = (self.folder.clone(), self.facts.world.clone());
                self.learn(async move {
                    let went = spawn_blocking(move || rules.read(&folder, &world)).await;
                    Learned::Read(went.unwrap_or_else(|error| Err(error.into())))
                });
            }
        }
        Some(AGAIN)
    }

    /// Nobody looks at them in this language anymore. What couldn't be looked up is again, the next time.
    pub fn unwatch_rules(&mut self, langs: &HashSet<&String>) {
        self.book.names.retain(|(_, lang), own| langs.contains(lang) || own.as_ref().is_none_or(|(_, why)| why.is_none()));
    }

    pub(super) fn seen_rules(&self, lang: &str) -> Option<Seen> {
        self.book.read?;
        let (names, untranslated) = self.book.names.get(&(self.facts.version.clone(), lang.into()))?.as_ref()?;
        let held = self.saved.settings.get(HELD);
        let rule = |(id, value): &(String, Value)| {
            let held = held.and_then(|held| held.get(id)).map(|own| own.as_str().and_then(|own| serde_json::from_str(own).ok()).unwrap_or_else(|| own.clone()));
            let (name, about) = names.get(id).cloned().unwrap_or_else(|| (spelled(id), String::new()));
            Rule { id: id.clone(), name, about, value: held.or_else(|| self.book.heard.get(id).cloned()).unwrap_or_else(|| value.clone()) }
        };
        let mut all: Vec<Rule> = self.book.all.iter().map(rule).collect();
        all.sort_by_cached_key(|rule| rule.name.to_lowercase());
        Some(Seen::Rules { all, trouble: self.book.trouble.clone(), untranslated: untranslated.clone() })
    }
}

/// `doFireTick` or `some_mod:fire_tick` as words.
fn spelled(id: &str) -> String {
    let mut words = String::new();
    for letter in id.rsplit(':').next().unwrap_or(id).chars() {
        match letter {
            '_' | '.' | '-' => words.push(' '),
            _ if letter.is_uppercase() && !words.is_empty() => words.extend([' '].into_iter().chain(letter.to_lowercase())),
            _ if words.is_empty() => words.extend(letter.to_uppercase()),
            _ => words.push(letter),
        }
    }
    words
}
