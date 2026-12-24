//! What players look like, as far as the game's makers tell.
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::Result;
use paper::panel::Panel;
use tokio::sync::{Semaphore, mpsc};

use crate::games::Players;

/// How long one is good for, and how long to wait after one couldn't be looked up.
const FRESH: Duration = Duration::from_secs(3600);
const TROUBLE: Duration = Duration::from_secs(300);
/// How many are looked up at once.
const AT_ONCE: usize = 4;

struct Face {
    /// Its name, or nothing for one that isn't known.
    picture: String,
    /// When to look it up again. Never while that's going on.
    again: Option<Instant>,
}

/// By the player's ID.
pub struct Faces {
    known: HashMap<String, Face>,
    turns: Arc<Semaphore>,
    news: mpsc::UnboundedSender<Found>,
}

pub struct Found(String, Result<Option<Vec<u8>>>);

impl Faces {
    pub fn new(news: mpsc::UnboundedSender<Found>) -> Self {
        Self { known: HashMap::new(), turns: Arc::new(Semaphore::new(AT_ONCE)), news }
    }

    pub fn of(&self, id: &str) -> String {
        self.known.get(id).map(|own| own.picture.clone()).unwrap_or_default()
    }

    /// Looks one up, unless that's known.
    pub fn want(&mut self, panel: &Panel, players: &dyn Players, id: &str) {
        if self.known.get(id).is_some_and(|own| own.again.is_none_or(|again| again > Instant::now())) {
            return;
        }
        let Some(looking) = players.face(id, panel.endpoints()) else { return };
        self.known.entry(id.into()).or_insert_with(|| Face { picture: String::new(), again: None }).again = None;
        let (news, turns, id) = (self.news.clone(), self.turns.clone(), id.to_string());
        tokio::spawn(async move {
            let _turn = turns.acquire().await;
            // quiet: fails only when this program is ending
            let _ = news.send(Found(id, looking.await));
        });
    }

    pub fn hear(&mut self, panel: &mut Panel, Found(id, went): Found) {
        let Some(own) = self.known.get_mut(&id) else { return };
        own.again = Some(Instant::now() + if went.is_ok() { FRESH } else { TROUBLE });
        match went {
            Ok(face) => own.picture = face.map(|file| panel.picture(file)).unwrap_or_default(),
            // The picture that stands for everyone without a face stands for them
            Err(error) => eprintln!("the face of {id} can't be looked up: {error:#}"),
        }
    }
}
