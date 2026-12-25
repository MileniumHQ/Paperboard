//! Speaking with a running server that takes its commands over the network, instead of reading what's typed.
use std::{collections::BTreeMap, path::Path};

use anyhow::Result;
use paper::ConsoleLineType;
use serde_json::Value;
use tokio::sync::mpsc;

use super::{
    Said, Tile,
    accounts::{Book, Seen},
};
use crate::words::Player;

/// Between the panel and whatever speaks with one server, for as long as that runs.
pub struct Talk {
    /// What it's told, one after the other. Nothing at all asks how everything is now. It ends when the run does.
    pub told: mpsc::UnboundedReceiver<String>,
    pub tells: Tells,
    /// It was on before, so those who are on it didn't just join.
    pub again: bool,
}

pub type Tells = Box<dyn Fn(Word) + Send + Sync>;

/// What's heard of it that isn't in what it prints.
#[derive(Debug)]
pub enum Word {
    Said(Said),
    /// The console has this too.
    Printed(ConsoleLineType, String),
    /// How something went that it was told.
    Did(String, Result<(), String>),
    /// What was measured just now, or why it couldn't be.
    Measured(Result<Value, String>),
}

/// What a running server is measured by. What was found has names of its game's own, and those that blocks have.
pub trait Measures: Sync {
    /// What's shown beside its players and how long it's up, and whether that's good.
    fn tiles(&self, now: &Value, lang: &str) -> [(Tile, Option<paper::PaperRole>); 2];
    /// What's under the name of someone who's on. `now` is nothing until something was measured.
    fn playing(&self, player: &Player, now: &Value, lang: &str) -> String;
    /// What else there is to know of someone.
    fn rows(&self, player: &Player, now: &Value, lang: &str) -> Vec<[String; 2]>;
}

/// Where the measures have what's known of those who are on, by their account.
pub const PEOPLE: &str = "people";

/// What was measured of someone who's on.
pub fn of_player<'a>(player: &Player, now: &'a Value) -> Option<&'a Value> {
    now.get(PEOPLE)?.get(&player.who.id)
}

/// Those who are on, as it said the last time.
pub struct People {
    book: &'static Book,
    /// What each is called, by their account.
    on: BTreeMap<String, String>,
    /// Nobody knows yet who was on before.
    first: bool,
}

impl People {
    pub fn new(book: &'static Book, again: bool) -> Self {
        Self { book, on: BTreeMap::new(), first: again }
    }

    /// These are on now. Tells who came and who left, and writes down when.
    pub fn are(&mut self, folder: &Path, now: Vec<Seen>, tells: &Tells) -> Result<()> {
        let gone: Vec<String> = self.on.keys().filter(|id| now.iter().all(|own| own.id != **id)).cloned().collect();
        let names = self.book.note(folder, &now, &gone)?;
        let on: BTreeMap<String, String> = now.iter().map(|own| (own.id.clone(), names.of(&own.name, &own.id))).collect();
        for id in gone {
            tells(Word::Said(Said::Left(self.on.remove(&id).unwrap_or_default())));
        }
        // Someone else with the same name came or was seen, so more than that tells them apart now
        let stay: BTreeMap<&String, &String> = on.iter().filter(|(id, _)| self.first || self.on.contains_key(*id)).collect();
        if self.first || !stay.iter().map(|(id, name)| (*id, *name)).eq(&self.on) {
            tells(Word::Said(Said::Players { most: None, names: Some(stay.values().map(ToString::to_string).collect()) }));
        }
        for (_, name) in on.iter().filter(|(id, _)| !self.first && !self.on.contains_key(*id)) {
            tells(Word::Said(Said::Joined(name.clone())));
        }
        (self.on, self.first) = (on, false);
        Ok(())
    }
}
