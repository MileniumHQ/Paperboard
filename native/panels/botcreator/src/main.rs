//! The Bot Creator panel: every computer's bots for Discord, Telegram and Slack, and what flows do with them.
mod blocks;
mod offer;
mod own;
mod pictures;
mod window;
mod words;

use std::{
    collections::{HashMap, HashSet},
    process::ExitCode,
    time::{Duration, Instant},
};

use anyhow::Result;
use botcreator::{WORDS, bots::Bots, life::Told};
use paper::{
    blocks::Blocks,
    everywhere::{Everywhere, News},
    images::Images,
    panel::{Event, Panel},
    problem::{self, Problem},
};
use serde_json::Value;
use tokio::{
    sync::mpsc,
    task::JoinSet,
    time::{sleep, sleep_until},
};

use crate::{
    offer::offer,
    own::{Adding, Live, Who},
    window::{Then, Window},
    words::{Change, Look, Member, State},
};

/// How soon someone sees what happens all the time, such as messages, and what changes with time.
const SOON: Duration = Duration::from_millis(250);
const TICK: Duration = Duration::from_secs(10);

/// What comes after something that took a while.
type Next = Box<dyn FnOnce(&mut BotCreator) + Send>;

struct BotCreator {
    panel: Panel,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    blocks: Blocks,
    bots: Bots,
    /// Why they can't be read. Nothing is written over them meanwhile.
    unreadable: Option<Problem>,
    /// Each of them, and those that are being added.
    live: HashMap<String, Live>,
    adding: HashMap<String, Adding>,
    /// How many lives there were.
    lives: u64,
    tell: mpsc::UnboundedSender<Told>,
    work: JoinSet<Next>,
    pictures: Images,
    /// What was found for those who look for members, or nothing yet.
    searches: HashMap<Look, Option<problem::Result<Vec<Member>>>>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    let (tell, mut heard) = mpsc::unbounded_channel();
    let (found, mut looks) = mpsc::unbounded_channel();
    let panel = Panel::connect().await?;
    let mut own = BotCreator {
        all: Everywhere::new(&panel, "Bot Creator", &WORDS),
        panel,
        windows: HashMap::new(),
        blocks: Blocks::default(),
        bots: Bots::default(),
        unreadable: None,
        live: HashMap::new(),
        adding: HashMap::new(),
        lives: 0,
        tell,
        work: JoinSet::new(),
        pictures: Images::new(found),
        searches: HashMap::new(),
    };
    // quiet: every window says why they can't be read
    let _ = own.open();
    own.settle();
    let mut due = None;
    loop {
        let watched = !own.all.looks().is_empty();
        let changed = tokio::select! {
            event = own.panel.next() => match event {
                Some(event) => own.on_event(event),
                None => break,
            },
            Some(told) = heard.recv() => own.on_told(told),
            Some(next) = own.work.join_next() => {
                next?(&mut own);
                true
            }
            Some(found) = looks.recv() => {
                own.pictures.hear(&mut own.panel, found);
                true
            }
            () = sleep_until(due.unwrap_or_else(Instant::now).into()), if due.is_some() => true,
            () = sleep(TICK), if watched => true,
        };
        if changed {
            due = None;
            own.settle();
        } else if watched && due.is_none() {
            due = Some(Instant::now() + SOON);
        }
    }
    own.end_all().await;
    Ok(())
}

impl BotCreator {
    /// True when windows may have something else to show.
    fn on_event(&mut self, event: Event) -> bool {
        match self.all.hear(&mut self.panel, event) {
            News::Changed | News::State { .. } | News::Event(Event::Shared) => {}
            News::Do { asker, change } => self.change(Who::Page(asker), change),
            News::Done { view, then, said } => self.done(view, then, said),
            News::Event(Event::Opened { view, lang }) => {
                self.windows.entry(view).or_default().lang = lang;
            }
            News::Event(Event::Closed { view }) => drop(self.windows.remove(&view)),
            News::Event(Event::Blocks(said)) => {
                let (blocks, bots) = (&mut self.blocks, &self.bots.list);
                let Some(call) = blocks.hear(said, |lang| offer(bots, lang)) else { return false };
                self.answer(call);
            }
            News::Event(Event::SecretNotKept { name, why }) => {
                eprintln!("{name} isn't kept: {why}");
                self.windows.keys().for_each(|view| self.all.toast(&self.panel, *view, "errors.life.tokenNotKept", why.clone()));
            }
            _ => return false,
        }
        true
    }

    /// Something may be different, so everyone who shows it hears so.
    fn settle(&mut self) {
        let state = self.state();
        if let Some(was) = self.all.own_is(&self.panel, state) {
            self.note_changes(&was);
            self.blocks.changed_offer(|lang| offer(&self.bots.list, lang));
        }
        let looks = self.all.looks();
        self.searches.retain(|look, _| looks.contains(look));
        for look in looks {
            let seen = self.seen(&look);
            self.all.seen_is(&self.panel, look, seen);
        }
        let used: HashSet<String> = self.used_pictures();
        self.pictures.tidy(&mut self.panel, &used);
        self.panel.keep_running(self.bots.list.iter().any(|own| own.enabled));
    }

    fn done(&mut self, view: u64, then: Then, _said: Value) {
        let Some(_window) = self.windows.get_mut(&view) else { return };
        match then {
            Then::Nothing => {}
        }
    }
}
