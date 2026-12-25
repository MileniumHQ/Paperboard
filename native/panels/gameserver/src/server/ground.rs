//! The one map of a server that makes it from a few numbers: how it is, the picture that the server draws of it, and
//! starting over on another.
use super::*;
use crate::{
    games::Terrain,
    words::{Ground, Seen},
};

/// How often it's seen whether it's there by now.
const AGAIN: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Drawn {
    /// With what its picture goes by, which is another one once that was drawn again.
    known: Option<(Ground, String)>,
    /// Why it couldn't be read. What was read before is still there.
    trouble: Option<String>,
    read: Option<Instant>,
    /// What it was told to draw it.
    drawing: Option<String>,
    /// Why it didn't.
    failed: Option<String>,
    /// Whoever waits for that.
    waits: Vec<u64>,
}

impl Drawn {
    pub fn stale(&mut self) {
        self.read = None;
    }
}

impl Server {
    fn terrain(&self) -> Option<&'static dyn Terrain> {
        self.runs().filter(|_| self.saved.is_set_up())?.terrain()
    }

    /// Someone looks at it. One that has no picture yet gets one if it `draws`. Returns when to look again.
    pub fn watch_ground(&mut self, draws: bool) -> Option<Duration> {
        let terrain = self.terrain()?;
        if let Some(ago) = self.ground.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        let went = terrain.read(&self.saved, &self.folder).and_then(|own| {
            let Some(file) = &own.picture else { return Ok((own, String::new())) };
            let changed = fs::metadata(self.folder.join(file))?.modified()?.duration_since(UNIX_EPOCH)?.as_millis();
            let name = format!("{}/{changed}/{file}", self.saved.id);
            Ok((own, name))
        });
        let (known, trouble) = match went {
            Ok(own) => (Some(own), None),
            Err(error) => (self.ground.known.take(), Some(format!("{error:#}"))),
        };
        self.known.news |= self.ground.read.is_none() || (&known, &trouble) != (&self.ground.known, &self.ground.trouble);
        let has_none = known.as_ref().is_some_and(|(own, _)| own.picture.is_none());
        (self.ground.known, self.ground.trouble, self.ground.read) = (known, trouble, Some(Instant::now()));
        if draws && has_none && self.live.status == Status::Online && self.ground.failed.is_none() {
            self.draw_now(terrain);
        }
        Some(AGAIN)
    }

    fn draw_now(&mut self, terrain: &dyn Terrain) {
        if self.ground.drawing.is_none() {
            let command = terrain.draw(&self.saved);
            self.write(&command);
            (self.ground.drawing, self.ground.failed, self.known.news) = (Some(command), None, true);
        }
    }

    /// Has it draw its map. `answers` has the ticket once that's done.
    pub fn draw(&mut self, ticket: u64) -> Result<()> {
        let terrain = self.terrain().context("this game draws none")?;
        ensure!(self.live.status == Status::Online, self.word(&format!("{}.startToDraw", terrain.words()), &[]));
        self.draw_now(terrain);
        self.ground.waits.push(ticket);
        Ok(())
    }

    /// Returns whether that's what this was about.
    pub(super) fn drew(&mut self, command: &str, went: &Result<(), String>) -> bool {
        if self.ground.drawing.as_deref() != Some(command) {
            return false;
        }
        (self.ground.drawing, self.ground.failed, self.ground.read) = (None, went.as_ref().err().cloned(), None);
        self.known.news = true;
        let went = went.clone().map(|()| Value::Null);
        self.answers.extend(self.ground.waits.drain(..).map(|ticket| (ticket, went.clone())));
        true
    }

    /// It ended, so it draws nothing anymore. Returns those who wait for that.
    pub(super) fn undrawn(&mut self) -> Vec<u64> {
        (self.ground.drawing, self.ground.failed, self.ground.read) = (None, None, None);
        std::mem::take(&mut self.ground.waits)
    }

    /// Its next start makes another one. Returns whether there was one, which is in its trash now.
    pub fn wipe(&mut self, panel: &mut Panel, learned: bool) -> Result<bool> {
        let terrain = self.terrain().context("this game has none")?;
        ensure!(self.is_offline(), self.word(&format!("{}.stopToWipe", terrain.words()), &[]));
        ensure!(!self.is_busy() && !self.is_held(), self.word("backups.busy", &[]));
        let went = terrain.wipe(&mut self.saved, &self.folder, learned);
        self.changed();
        self.look(panel);
        went
    }

    /// What its picture goes by, and the file that's in.
    pub fn drawing(&self) -> Option<(&str, PathBuf)> {
        let (own, name) = self.ground.known.as_ref()?;
        Some((name, self.folder.join(own.picture.as_ref()?)))
    }

    pub(super) fn seen_ground(&self, images: &Images) -> Option<Seen> {
        self.ground.read?;
        let own = self.ground.known.as_ref();
        let name = own.map(|(_, name)| name.as_str()).unwrap_or_default();
        Some(Seen::Ground {
            own: own.map(|(own, _)| own.clone()),
            trouble: self.ground.trouble.clone(),
            picture: images.of(name),
            draws: self.ground.drawing.is_some(),
            failed: self.ground.failed.clone().or(images.lost(name).map(String::from)),
        })
    }
}
