//! Pictures from the web that a panel shows: what people look like, or things to choose from. The panel gets
//! them, never a window.
use std::{
    collections::{HashMap, HashSet},
    pin::Pin,
    sync::Arc,
    time::{Duration, Instant},
};

use tokio::sync::{Semaphore, mpsc};

use crate::panel::Panel;

/// How long one is good for, and how long to wait after one couldn't be looked up.
const FRESH: Duration = Duration::from_secs(3600);
const TROUBLE: Duration = Duration::from_secs(300);
/// How many are looked up at once.
const AT_ONCE: usize = 4;
/// Those that nobody looks at are kept until there are so many.
const MANY: usize = 500;

/// Finds a picture, or that there is none, or why it can't be found.
pub type Looking = Pin<Box<dyn Future<Output = Result<Option<Vec<u8>>, String>> + Send>>;

struct Image {
    /// Its name, or nothing for one that isn't there.
    picture: String,
    /// There may be one, and this is why it couldn't be had.
    lost: Option<String>,
    /// When to look it up again. Never while that's going on.
    again: Option<Instant>,
}

/// By what they're of: a player's ID, or an address.
pub struct Images {
    known: HashMap<String, Image>,
    turns: Arc<Semaphore>,
    news: mpsc::UnboundedSender<Found>,
}

/// For `Images::hear`.
pub struct Found(String, Result<Option<Vec<u8>>, String>);

impl Images {
    pub fn new(news: mpsc::UnboundedSender<Found>) -> Self {
        Self { known: HashMap::new(), turns: Arc::new(Semaphore::new(AT_ONCE)), news }
    }

    /// The name to show it by, once it's here.
    pub fn of(&self, id: &str) -> String {
        self.known.get(id).map(|own| own.picture.clone()).unwrap_or_default()
    }

    /// Why it couldn't be had, unless one that was here before is shown.
    pub fn lost(&self, id: &str) -> Option<&str> {
        self.known.get(id).filter(|own| own.picture.is_empty())?.lost.as_deref()
    }

    /// Whether it's still being looked up for the first time.
    pub fn waits(&self, id: &str) -> bool {
        self.known.get(id).is_some_and(|own| own.again.is_none() && own.picture.is_empty())
    }

    /// Has those looked up again that couldn't be had, once someone wants them.
    pub fn again(&mut self) {
        for own in self.known.values_mut().filter(|own| own.lost.is_some() && own.again.is_some()) {
            (own.lost, own.again) = (None, Some(Instant::now()));
        }
    }

    /// Looks one up, unless that's known. `look` says how, when there's something to look up.
    pub fn want(&mut self, id: &str, look: impl FnOnce() -> Option<Looking>) {
        if self.known.get(id).is_some_and(|own| own.again.is_none_or(|again| again > Instant::now())) {
            return;
        }
        let Some(looking) = look() else { return };
        self.known.entry(id.into()).or_insert_with(|| Image { picture: String::new(), lost: None, again: None }).again = None;
        let (news, turns, id) = (self.news.clone(), self.turns.clone(), id.to_string());
        tokio::spawn(async move {
            let _turn = turns.acquire().await;
            // quiet: fails only when this program is ending
            let _ = news.send(Found(id, looking.await));
        });
    }

    /// Lets go of those that aren't among these, once there are many.
    pub fn tidy(&mut self, panel: &mut Panel, used: &HashSet<String>) {
        if self.known.len() <= MANY {
            return;
        }
        let gone: Vec<Image> = self.known.extract_if(|id, own| own.again.is_some() && !used.contains(id)).map(|(_, own)| own).collect();
        for own in gone.iter().filter(|own| self.known.values().all(|other| other.picture != own.picture)) {
            panel.forget_picture(&own.picture);
        }
    }

    pub fn hear(&mut self, panel: &mut Panel, Found(id, went): Found) {
        let Some(own) = self.known.get_mut(&id) else { return };
        own.again = Some(Instant::now() + if went.is_ok() { FRESH } else { TROUBLE });
        own.lost = went.as_ref().err().cloned();
        match went {
            Ok(file) => own.picture = file.map(|file| panel.picture(file)).unwrap_or_default(),
            // What stands for those without a picture stands for this one
            Err(error) => eprintln!("there's no picture of {id}: {error}"),
        }
    }
}
