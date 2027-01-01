//! How a server is set. While it runs it keeps its files in mind, and may write them anew at any
//! time. So whatever is set then is held in the panel's settings, and written once it has stopped.
use super::*;
use crate::words::Seen;

pub const HELD: &str = "pendingOptions";
/// What it's told once it's ready, which v0.5 calls the same.
const UNTOLD: &str = "pendingProperties";
/// How often its files are read again while someone looks.
const AGAIN: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Options {
    all: Map<String, Value>,
    trouble: Option<String>,
    read: Option<Instant>,
}

impl Options {
    pub fn stale(&mut self) {
        self.read = None;
    }
}

impl Server {
    fn part(&self, key: &str) -> Map<String, Value> {
        self.saved.settings.get(key).and_then(Value::as_object).cloned().unwrap_or_default()
    }

    pub(super) fn hold(&mut self, key: &str, id: &str, value: Value) {
        let mut part = self.part(key);
        part.insert(id.into(), value);
        self.saved.settings.insert(key.into(), part.into());
    }

    /// How it's set, with what's held.
    pub(super) fn options(&self, runs: &dyn Runs) -> Result<Map<String, Value>> {
        let mut all = runs.options(&self.saved, &self.folder, self.live.moved)?;
        all.extend(self.part(HELD));
        let secrets =
            runs.fields(self.saved.text("software"), self.saved.text("version")).into_iter().filter(|field| matches!(field.kind, Kind::Secret { .. }));
        all.extend(secrets.map(|field| (field.id.into(), self.secrets.contains_key(field.id).into())));
        Ok(all)
    }

    /// The same for a running server, with what its secrets are.
    fn as_told(&self, runs: &dyn Runs) -> Result<Map<String, Value>> {
        let mut all = self.options(runs)?;
        all.extend(self.secrets.iter().map(|(id, own)| (id.to_string(), own.clone().into())));
        Ok(all)
    }

    /// Returns whether that's done by now. If it isn't, `answers` has this ticket once it is.
    pub fn set(&mut self, panel: &mut Panel, id: &str, value: &Value, ticket: u64) -> Result<bool> {
        let runs = self.runs().filter(|_| self.saved.is_set_up()).context("it isn't set up")?;
        let field = runs
            .fields(self.saved.text("software"), self.saved.text("version"))
            .into_iter()
            .find(|field| field.id == id)
            .with_context(|| format!("no option {id}"))?;
        let value = field.kind.fit(value).with_context(|| format!("{id} can't be {value}"))?;
        self.options.read = None;
        let mut all = self.options(runs)?;
        all.insert(id.into(), value.clone());
        runs.check(&self.its(), &all)?;
        if let Some(order) = runs.order(id, &value) {
            return self.order(panel, order, ticket);
        }
        if !self.is_offline() && !runs.sets_while_running() && !matches!(field.kind, Kind::Message) {
            bail!(self.word("options.runningMessage", &[]));
        }
        if let Kind::Secret { name } = field.kind {
            panel.keep_secret(&self.secret(name), value.as_str().filter(|own| !own.is_empty()));
            self.look(panel);
        } else if self.is_offline() {
            runs.set(&mut self.saved, &self.folder, &Map::from_iter([(id.into(), value.clone())]))?;
            self.look(panel);
        } else {
            self.hold(HELD, id, value.clone());
            self.look(panel);
        }
        let commands = runs.commands(self.saved.text("version"), id, &self.as_told(runs)?);
        if self.live.status == Status::Online {
            commands.iter().for_each(|command| self.say_to_it(command));
        } else if !commands.is_empty() {
            // Only which one it is matters, and what a secret is stays one
            let value = if matches!(field.kind, Kind::Secret { .. }) { Value::Null } else { value };
            self.hold(UNTOLD, id, value);
        }
        if !self.is_offline() {
            runs.rewrite(&self.its(), &self.options(runs)?)?;
        }
        Ok(true)
    }

    /// Sets these at once, for the next time that it starts.
    pub(super) fn set_for_next(&mut self, all: Map<String, Value>) -> Result<()> {
        let runs = self.runs().context("no such game")?;
        self.options.read = None;
        if self.is_offline() {
            return runs.set(&mut self.saved, &self.folder, &all);
        }
        all.into_iter().for_each(|(id, value)| self.hold(HELD, &id, value));
        Ok(())
    }

    pub(super) fn say_to_it(&mut self, command: &str) {
        self.console.add(ConsoleLineType::Command, &self.redacted(command));
        self.write(command);
    }

    /// It has stopped, so its files are its own again.
    pub(super) fn set_held(&mut self) -> Result<()> {
        let held = self.part(HELD);
        if let Some(runs) = self.runs().filter(|_| !held.is_empty()) {
            runs.set(&mut self.saved, &self.folder, &held)?;
        }
        self.saved.settings.remove(HELD);
        self.options.read = None;
        Ok(())
    }

    /// It's ready to hear what was set while it wasn't.
    pub(super) fn tell_untold(&mut self) {
        let Some(runs) = self.runs() else { return };
        let Some(Value::Object(untold)) = self.saved.settings.remove(UNTOLD) else { return };
        match self.as_told(runs) {
            Ok(all) => {
                let commands: Vec<String> = untold.keys().flat_map(|id| runs.commands(self.saved.text("version"), id, &all)).collect();
                commands.iter().for_each(|command| self.say_to_it(command));
            }
            Err(error) => self.console.add(ConsoleLineType::Error, &format!("{error:#}")),
        }
    }

    /// Someone looks at them. Returns when to do so again.
    pub fn watch_options(&mut self) -> Option<Duration> {
        let runs = self.runs()?;
        if let Some(ago) = self.options.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        let (all, trouble) = match self.options(runs) {
            Ok(all) => (all, None),
            Err(error) => (std::mem::take(&mut self.options.all), Some(format!("{error:#}"))),
        };
        self.known.news |= self.options.read.is_none() || (&all, &trouble) != (&self.options.all, &self.options.trouble);
        self.options = Options { all, trouble, read: Some(Instant::now()) };
        Some(AGAIN)
    }

    pub(super) fn seen_options(&self) -> Option<Seen> {
        self.options.read?;
        Some(Seen::Options { all: self.options.all.clone(), trouble: self.options.trouble.clone() })
    }
}
