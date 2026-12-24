//! The files that a server's software keeps its own settings in, while someone looks at them.
use std::path::Path;

use super::*;
use crate::{
    games::config::{File, Setting},
    words::{ConfigFile, Seen},
};

/// How often they're read again.
const AGAIN: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Configs {
    pub all: Vec<ConfigFile>,
    read: Option<Instant>,
}

impl Configs {
    pub fn stale(&mut self) {
        self.read = None;
    }

    /// Returns when to do so again, and whether there's news.
    pub fn watch(&mut self, files: &[File], folder: &Path, world: &str) -> (Duration, bool) {
        if let Some(ago) = self.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return (AGAIN - ago, false);
        }
        let all = files.iter().map(|own| own.read(folder, world)).collect();
        let news = self.read.is_none() || all != self.all;
        *self = Self { all, read: Some(Instant::now()) };
        (AGAIN, news)
    }
}

impl Server {
    fn configs(&self) -> &'static [File] {
        let software = self.saved.choice().software;
        self.runs().filter(|_| self.saved.is_set_up()).and_then(|runs| runs.loader(&software)).unwrap_or_default()
    }

    /// Someone looks at them. Returns when to do so again.
    pub fn watch_configs(&mut self) -> Option<Duration> {
        let (next, news) = self.configs.watch(self.configs(), &self.folder, &self.facts.world);
        self.known.news |= news;
        Some(next)
    }

    pub(super) fn seen_configs(&self) -> Option<Seen> {
        self.configs.read?;
        Some(Seen::Config(self.configs.all.clone()))
    }

    /// Its software reads this at its next start.
    pub fn configure(&mut self, id: &str, value: &Value) -> Result<()> {
        let is = |own: &&Setting| own.id == id;
        let crossplay = self.crossplay();
        let files = self.configs().iter().chain(crossplay.map(|own| own.files()).unwrap_or_default());
        let found = files.into_iter().find_map(|file| Some((file, file.settings.iter().find(is)?)));
        let (file, setting) = found.with_context(|| format!("no setting {id}"))?;
        let value = setting.kind.fit(value).with_context(|| format!("{id} can't be {value}"))?;
        if let Some(own) = crossplay {
            own.check(&self.folder, self.facts.port, id, &value, &self.lang)?;
        }
        self.configs.stale();
        self.crossing.stale();
        match file.set(&self.folder, &self.facts.world, setting, &value)? {
            Some(()) => Ok(()),
            None => bail!(self.word("loader.notYet", &[("file", &file.called(&self.lang))])),
        }
    }
}
