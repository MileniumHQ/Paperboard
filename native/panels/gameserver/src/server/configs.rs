//! The files that a server's software keeps its own settings in, while someone looks at them.
use super::*;
use crate::{
    games::config::{File, Setting},
    words::{ConfigFile, Seen},
};

/// How often they're read again.
const AGAIN: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Configs {
    all: Vec<ConfigFile>,
    read: Option<Instant>,
}

impl Configs {
    pub fn stale(&mut self) {
        self.read = None;
    }
}

impl Server {
    fn configs(&self) -> &'static [File] {
        let software = self.saved.choice().software;
        self.runs().filter(|_| self.saved.is_set_up()).and_then(|runs| runs.loader(&software)).unwrap_or_default()
    }

    /// Someone looks at them. Returns when to do so again.
    pub fn watch_configs(&mut self) -> Option<Duration> {
        if let Some(ago) = self.configs.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        let all = self.configs().iter().map(|own| own.read(&self.folder, &self.facts.world)).collect();
        self.known.news |= self.configs.read.is_none() || all != self.configs.all;
        self.configs = Configs { all, read: Some(Instant::now()) };
        Some(AGAIN)
    }

    pub(super) fn seen_configs(&self) -> Option<Seen> {
        self.configs.read?;
        Some(Seen::Config(self.configs.all.clone()))
    }

    /// Its software reads this at its next start.
    pub fn configure(&mut self, id: &str, value: &Value) -> Result<()> {
        let is = |own: &&Setting| own.id == id;
        let found = self.configs().iter().find_map(|file| Some((file, file.settings.iter().find(is)?)));
        let (file, setting) = found.with_context(|| format!("no setting {id}"))?;
        let value = setting.kind.fit(value).with_context(|| format!("{id} can't be {value}"))?;
        self.configs.stale();
        match file.set(&self.folder, &self.facts.world, setting, &value)? {
            Some(()) => Ok(()),
            None => bail!(self.word("loader.notYet", &[("file", &file.called(&self.lang))])),
        }
    }
}
