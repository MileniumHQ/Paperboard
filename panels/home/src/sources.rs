//! What there is to know of each computer: its panels and their widgets, and how busy it is. It's asked for on lines to
//! their blocks, for as long as a window shows Home.
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    time::Duration,
};

use paper::{
    HOME, Loss, Opening,
    blocks::{BlockAnswer, BlockAsk, BlockNews, BlockWant, Offer, PAPERBOARD},
    panel::Panel,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Map, Value};
use tokio::time::Instant;

/// How often a computer is asked how busy it is, and how often once it couldn't say.
const EACH: Duration = Duration::from_secs(2);
const AFTER_TROUBLE: Duration = Duration::from_secs(15);
/// So many of its answers are kept.
pub const HISTORY: usize = 60;

/// A computer and one of its panels, by their IDs.
pub type Place = (String, String);

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "kebab-case")]
pub struct Usage {
    /// Out of 100. Like the two below, it's `None` on a computer that doesn't say.
    pub cpu: Option<f64>,
    pub cores: u64,
    pub memory_used: u64,
    pub memory_total: u64,
    pub disk_used: Option<u64>,
    pub disk_total: Option<u64>,
    /// Bytes in a second.
    pub received: Option<u64>,
    pub sent: Option<u64>,
    /// In milliseconds.
    pub uptime: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct PanelUsage {
    /// Empty for Paperboard itself.
    pub panel: String,
    pub cpu: Option<f64>,
    pub memory: u64,
}

enum Asked {
    Offer(String),
    Usage,
    Panels,
}

#[derive(Default)]
pub struct Source {
    /// It's open, or on its way there.
    line: Option<u64>,
    is_up: bool,
    pub lost: Option<Loss>,
    asked: HashMap<u32, Asked>,
    asks: u32,
    /// What it has, by the language that's in.
    offers: HashMap<String, Offer>,
    /// The latest is the last.
    pub usage: VecDeque<Usage>,
    pub panels: Option<Vec<PanelUsage>>,
    /// Why it couldn't say how busy it is, last time.
    pub trouble: Option<String>,
    next: Option<Instant>,
}

impl Source {
    pub fn offer(&self, lang: &str) -> Option<&Offer> {
        self.offers.get(lang)
    }

    /// The same in every language that was asked for.
    pub fn offers(&self) -> impl Iterator<Item = &Offer> {
        self.offers.values()
    }

    fn ask(&mut self, panel: &Panel, asked: Asked, lang: &str) {
        let Some(line) = self.line else { return };
        self.asks += 1;
        let read = |block: &str| BlockWant::Read { block: block.into(), inputs: Map::new() };
        let want = match &asked {
            Asked::Offer(_) => BlockWant::List,
            Asked::Usage => read("system-usage"),
            Asked::Panels => read("usage-by-panel"),
        };
        panel.tell(line, &BlockAsk { ask: self.asks, lang: lang.into(), want });
        self.asked.insert(self.asks, asked);
    }

    /// Everything that isn't known yet, or not anymore.
    fn ask_offers(&mut self, panel: &Panel, langs: &BTreeSet<String>) {
        if self.is_up {
            for lang in langs {
                if !self.asked.values().any(|asked| matches!(asked, Asked::Offer(own) if own == lang)) {
                    self.ask(panel, Asked::Offer(lang.clone()), lang);
                }
            }
        }
    }
}

fn read<T: DeserializeOwned>(value: Value) -> Option<T> {
    serde_json::from_value(value).inspect_err(|error| eprintln!("not what a computer says of itself: {error}")).ok()
}

/// Whose usage is wanted.
#[derive(Default)]
pub struct Wanted {
    pub places: BTreeSet<Place>,
    pub langs: BTreeSet<String>,
    /// By computer, and whether that of its panels too.
    pub usage: BTreeMap<String, bool>,
}

#[derive(Default)]
pub struct Sources(BTreeMap<Place, Source>);

impl Sources {
    pub fn get(&self, computer: &str, panel: &str) -> Option<&Source> {
        self.0.get(&(computer.to_string(), panel.to_string()))
    }

    /// Opens the lines that are wanted, ends the others, and asks for what's due. Returns when to do that again.
    pub fn settle(&mut self, panel: &mut Panel, wanted: &Wanted) -> Option<Instant> {
        for (place, source) in &mut self.0 {
            if !wanted.places.contains(place) {
                source.close(panel);
            }
        }
        for place in &wanted.places {
            let source = self.0.entry(place.clone()).or_default();
            if source.line.is_none() {
                source.line = Some(panel.open_line(line_to(panel, place)));
            }
            source.ask_offers(panel, &wanted.langs);
        }
        let mut again: Option<Instant> = None;
        for (computer, of_panels) in &wanted.usage {
            let Some(source) = self.0.get_mut(&(computer.clone(), PAPERBOARD.to_string())).filter(|own| own.is_up) else { continue };
            // Its answer comes here again by itself
            if source.asked.values().any(|asked| !matches!(asked, Asked::Offer(_))) {
                continue;
            }
            if source.next.is_none_or(|next| next <= Instant::now()) {
                let lang = wanted.langs.first().cloned().unwrap_or_default();
                source.ask(panel, Asked::Usage, &lang);
                if *of_panels {
                    source.ask(panel, Asked::Panels, &lang);
                }
                source.next = Some(Instant::now() + EACH);
            } else {
                again = again.into_iter().chain(source.next).min();
            }
        }
        again
    }

    /// Someone wants to try again what couldn't be read.
    pub fn again(&mut self, computer: &str) {
        if let Some(source) = self.0.get_mut(&(computer.to_string(), PAPERBOARD.to_string())) {
            (source.trouble, source.next) = (None, None);
        }
    }

    fn on(&mut self, line: u64) -> Option<&mut Source> {
        self.0.values_mut().find(|source| source.line == Some(line))
    }

    /// Whether it's one of these. What was asked on it before is asked again by `settle`.
    pub fn is_up(&mut self, line: u64) -> bool {
        let Some(source) = self.on(line) else { return false };
        (source.is_up, source.lost) = (true, None);
        source.asked.clear();
        true
    }

    pub fn lost(&mut self, line: u64, why: &Loss) -> bool {
        let Some(source) = self.on(line) else { return false };
        (source.is_up, source.lost) = (false, Some(why.clone()));
        source.asked.clear();
        true
    }

    pub fn hear(&mut self, line: u64, message: &Value) -> bool {
        let Some(source) = self.on(line) else { return false };
        let Ok(BlockAnswer { ask, news }) = BlockAnswer::deserialize(message) else { return true };
        match (source.asked.get(&ask), news) {
            (Some(Asked::Offer(lang)), BlockNews::Happened { value }) => {
                if let Some(offer) = read(value) {
                    source.offers.insert(lang.clone(), offer);
                }
                return true;
            }
            (Some(Asked::Usage), BlockNews::Done { value }) => {
                if let Some(usage) = read(value) {
                    source.trouble = None;
                    source.usage.drain(..(source.usage.len() + 1).saturating_sub(HISTORY));
                    source.usage.push_back(usage);
                }
            }
            (Some(Asked::Panels), BlockNews::Done { value }) => source.panels = read(value).or(source.panels.take()),
            (Some(Asked::Usage | Asked::Panels), BlockNews::Failed { why }) => {
                (source.trouble, source.next) = (Some(why), Some(Instant::now() + AFTER_TROUBLE));
            }
            _ => return true,
        }
        source.asked.remove(&ask);
        true
    }
}

impl Source {
    /// What it said is kept, and shown until it says something else.
    fn close(&mut self, panel: &mut Panel) {
        if let Some(line) = self.line.take() {
            panel.hang_up(line);
        }
        self.is_up = false;
        self.asked.clear();
    }
}

fn line_to(panel: &Panel, (computer, of): &Place) -> Opening {
    let computer = if *computer == panel.own().id { "" } else { computer };
    Opening { panel: of.clone(), computer: computer.into(), by: HOME.into(), ..Default::default() }
}
