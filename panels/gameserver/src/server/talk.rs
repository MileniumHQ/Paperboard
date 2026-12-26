//! Speaking with a server that takes its commands over the network. Whatever it's told goes that way then.
use super::*;
use crate::games::{
    Beside,
    talks::{Talk, Word},
};

/// How many bytes of chance are in a secret that nobody set.
const CHANCE: usize = 18;
/// The longest that Paperboard has a port called.
const LABEL: usize = 80;

pub struct Talking {
    pub tells: mpsc::UnboundedSender<String>,
    /// What it was started with. Others may be set by now.
    pub secrets: Secrets,
    pub measured: Option<Result<Value, String>>,
    /// It ends when this goes.
    _job: JoinSet<()>,
}

impl Server {
    pub(super) fn port_of(&self, own: &Beside) -> u16 {
        self.saved.settings.get(own.id).and_then(Value::as_u64).and_then(|port| u16::try_from(port).ok()).unwrap_or(own.usual)
    }

    /// Where it listens on all that this time, and where it would. `also` has the ports that are its own already.
    pub(super) fn beside(&self, runs: &dyn Runs, port: u16, also: &mut Vec<u16>, taken: &HashSet<u16>) -> Result<Vec<(&'static Beside, u16, u16)>> {
        let mut all = Vec::new();
        for own in runs.beside() {
            let from = self.port_of(own);
            let last = from.saturating_add(PORTS);
            let is_free = |to: &u16| *to != port && !also.contains(to) && !taken.contains(to) && is_free(*to, if own.udp { udp } else { tcp });
            let Some(to) = (from..=last).find(is_free) else { bail!(self.word("launch.noPort", &[("port", &from), ("count", &(last - from))])) };
            also.push(to);
            all.push((own, to, from));
        }
        Ok(all)
    }

    /// Those that it can't be without, unless they're set.
    pub(super) fn make_up(&mut self, panel: &mut Panel, runs: &dyn Runs) -> Result<()> {
        for field in runs.fields(self.saved.text("software"), self.saved.text("version")).into_iter().filter(|field| runs.makes_up().contains(&field.id)) {
            let Kind::Secret { name } = field.kind else { continue };
            let name = self.secret(name);
            if panel.secrets().map_err(|why| Error::msg(why.to_string()))?.get(&name).is_none_or(|own| own.is_empty()) {
                let mut chance = [0; CHANCE];
                getrandom::fill(&mut chance).map_err(|error| Error::msg(error.to_string()))?;
                panel.keep_secret(&name, Some(&chance.iter().map(|own| format!("{own:02x}")).collect::<String>()));
            }
        }
        Ok(())
    }

    /// The names of those as this run has them, in case another is set before it ends.
    fn running(&self, runs: &dyn Runs) -> Vec<(&'static str, String)> {
        let of = |field: games::options::Field| match field.kind {
            Kind::Secret { name } if runs.makes_up().contains(&field.id) => Some((field.id, format!("{}-running", self.secret(name)))),
            _ => None,
        };
        runs.fields(self.saved.text("software"), self.saved.text("version")).into_iter().filter_map(of).collect()
    }

    fn held(&self, runs: &dyn Runs) -> Vec<HeldPort> {
        let port = self.live.moved.map_or(self.facts.port, |moved| moved.to);
        let protocol = |udp| if udp { PortProtocol::Udp } else { PortProtocol::Tcp };
        let of_beside = |own: &Beside| {
            let port = self.live.own.get(own.id).and_then(Value::as_u64).and_then(|port| u16::try_from(port).ok())?;
            Some((self.word(own.label, &[]), protocol(own.udp), port, 1))
        };
        // quiet: it began with them, and only what they're called can't be read anymore
        let crossplay = self.crossplay().and_then(|own| own.listens(&self.folder, &self.lang).ok()).unwrap_or_default();
        let crossplay = crossplay.into_iter().filter(|own| self.live.also.contains(&own.port));
        let crossplay = crossplay.map(|own| (own.name.into(), if own.tcp { PortProtocol::Both } else { PortProtocol::Udp }, own.port, 1));
        [(self.game.map(|game| game.name).unwrap_or_default().into(), protocol(runs.is_udp()), port, runs.ports())]
            .into_iter()
            .chain(runs.beside().iter().filter_map(of_beside))
            .chain(crossplay)
            .enumerate()
            .map(|(place, (label, protocol, port, count))| HeldPort {
                panel_id: String::new(),
                name: format!("{}-{place}", self.saved.id),
                label: format!("{} · {label}", self.saved.name).chars().take(LABEL).collect(),
                protocol,
                port,
                count,
            })
            .collect()
    }

    /// `again` when it was on before this panel was.
    pub(super) fn begin_talk(&mut self, panel: &mut Panel, runs: &'static dyn Runs, again: bool) {
        self.holds = self.held(runs);
        let mut secrets = self.secrets.clone();
        for (id, name) in self.running(runs) {
            if !again {
                panel.keep_secret(&name, secrets.get(id).map(String::as_str));
            } else if let Some(own) = panel.secrets().ok().and_then(|all| all.get(&name)) {
                secrets.insert(id, own.clone());
            }
        }
        let (tells, told) = mpsc::unbounded_channel();
        let (say, mut said) = mpsc::unbounded_channel();
        // quiet: it ends just before the run does
        let hears = Box::new(move |word| drop(say.send(word)));
        let its = Its { secrets: &secrets, ..self.its() };
        let Some(talk) = runs.talks(&its, &self.live, Talk { told, tells: hears, again }) else { return };
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        let mut job = JoinSet::new();
        job.spawn(async move {
            let pass = async {
                while let Some(word) = said.recv().await {
                    if news.send(News { server: server.clone(), run, what: What::Told(word) }).await.is_err() {
                        return;
                    }
                }
            };
            tokio::join!(pass, talk);
        });
        self.talk = Some(Talking { tells, secrets, measured: None, _job: job });
    }

    pub(super) fn end_talk(&mut self, panel: &mut Panel) {
        if self.talk.take().is_some() {
            self.forget_running(panel);
        }
    }

    pub(super) fn forget_running(&self, panel: &mut Panel) {
        for (_, name) in self.runs().map(|runs| self.running(runs)).unwrap_or_default() {
            panel.keep_secret(&name, None);
        }
    }

    /// Finds out at once how it is.
    pub fn measure(&mut self) {
        if self.talk.is_some() {
            self.write("");
        }
    }

    pub(super) fn told(&mut self, word: Word) {
        let Some(runs) = self.runs() else { return };
        match word {
            Word::Said(said) => {
                self.answered(runs, "", &said);
                self.known.news |= self.chat.hear(&said);
                if let Some(then) = self.understand(runs, said, false) {
                    self.follow(then);
                }
            }
            Word::Printed(kind, text) => self.console.add(kind, &self.redacted(&text)),
            Word::Measured(went) => {
                let Some(talk) = &mut self.talk else { return };
                self.known.news |= talk.measured.as_ref() != Some(&went);
                talk.measured = Some(went);
            }
            Word::Did(command, went) => {
                let went = went.map_err(|why| self.redacted(&why));
                if self.drew(&command, &went) || self.did_as_told(&command, went.clone()) {
                    return;
                }
                let Err(why) = went else { return };
                self.console.add(ConsoleLineType::Error, &why);
                if command == runs.save() {
                    self.not_saved(&why);
                } else if command == runs.stop() {
                    self.end();
                }
            }
        }
    }
}
