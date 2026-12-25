//! The maps that a server can play, while someone looks at them.
use super::*;
use crate::{
    games::{Endpoints, Levels},
    words::{Level, Seen},
};

/// How often its files are looked at again.
const AGAIN: Duration = Duration::from_secs(10);

#[derive(Default)]
pub struct Stage {
    all: Vec<Level>,
    trouble: Option<String>,
    /// They were read at all.
    known: bool,
    read: Option<Instant>,
    reading: bool,
    /// Something changed since that began.
    outdated: bool,
}

impl Stage {
    pub fn stale(&mut self) {
        (self.read, self.outdated) = (None, self.reading);
    }

    pub fn is_fresh(&self) -> bool {
        self.read.is_some() && !self.reading
    }
}

/// What the picture of one is called among those of all servers.
fn key(server: &str, name: &str) -> String {
    format!("level {server} {name}")
}

impl Server {
    fn levels(&self) -> Option<&'static dyn Levels> {
        self.runs().filter(|_| self.saved.is_set_up())?.levels()
    }

    /// Someone looks at them. Returns when to do so again.
    pub fn watch_levels(&mut self) -> Option<Duration> {
        let levels = self.levels()?;
        if self.stage.reading {
            return None;
        }
        if let Some(ago) = self.stage.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        (self.stage.reading, self.stage.outdated) = (true, false);
        let (saved, folder, secrets, lang) = (self.saved.clone(), self.folder.clone(), self.secrets.clone(), self.lang.clone());
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            let read = move || levels.read(&Its { saved: &saved, folder: &folder, secrets: &secrets, lang: &lang });
            let went = spawn_blocking(read).await.map_err(Error::from).flatten();
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Levels(went) }).await;
        });
        None
    }

    pub(super) fn staged(&mut self, went: Result<Vec<Level>>) {
        let own = &mut self.stage;
        let (all, trouble) = match went {
            Ok(all) => (all, None),
            Err(error) => (std::mem::take(&mut own.all), Some(format!("{error:#}"))),
        };
        self.known.news |= !own.known || (&all, &trouble) != (&own.all, &own.trouble);
        let read = (!own.outdated).then(Instant::now);
        *own = Stage { all, trouble, known: true, read, reading: false, outdated: false };
    }

    /// Their pictures, by what each is called, with what looks it up.
    pub fn stills(&self, endpoints: &Endpoints) -> impl Iterator<Item = (String, impl FnOnce() -> Option<Pending<Option<Vec<u8>>>>)> {
        let levels = self.levels();
        self.stage.all.iter().map(move |own| (key(&self.saved.id, &own.name), move || levels?.picture(&self.folder, &own.name, endpoints)))
    }

    /// What those are called.
    pub fn stills_named(&self) -> impl Iterator<Item = String> {
        self.stage.all.iter().map(|own| key(&self.saved.id, &own.name))
    }

    pub(super) fn seen_levels(&self, images: &Images) -> Option<Seen> {
        let pictured = |own: &Level| {
            let key = key(&self.saved.id, &own.name);
            Level { picture: images.of(&key), waits: images.waits(&key), lost: images.lost(&key).map(String::from), ..own.clone() }
        };
        self.stage.known.then(|| Seen::Levels { all: self.stage.all.iter().map(pictured).collect(), trouble: self.stage.trouble.clone() })
    }
}
