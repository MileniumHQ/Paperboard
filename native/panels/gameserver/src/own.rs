//! The servers of this computer.
use std::{collections::HashSet, path::PathBuf, time::Duration};

use anyhow::{Context, Result, bail};
use paper::{
    ViewMessage,
    everywhere::Watcher,
    keep::{Ask, Kept},
    panel::Panel,
};
use serde_json::{Map, Value};
use tokio::sync::mpsc;

use crate::{
    WORDS,
    faces::{self, Faces},
    games,
    list::{List, NAME_MAX},
    server::{News, Next, Server},
    words::{Change, Choice, Look, Seen, State, To},
};

/// How many players' faces are looked up for a server.
const FACES: usize = 100;

pub struct Own {
    list: List,
    unreadable: Option<String>,
    /// Those of the list, and those that were taken off it and are still stopping.
    servers: Vec<Server>,
    faces: Faces,
    news: mpsc::Sender<News>,
    pub lang: String,
}

impl Own {
    pub async fn load(panel: &mut Panel, news: mpsc::Sender<News>, faces: Faces) -> Result<Self> {
        let mut own = Self { list: List::default(), unreadable: None, servers: Vec::new(), faces, news, lang: "en".into() };
        own.read(panel).await;
        // Whatever runs of one that's gone would otherwise run forever
        for name in Kept::names()?.iter().filter(|name| own.unreadable.is_none() && own.servers.iter().all(|server| server.saved.id != **name)) {
            eprintln!("{name} still runs, but isn't a server here anymore");
            if let Some((kept, mut hearing)) = Kept::find(name).await? {
                kept.ask(&Ask::End { within: 60 });
                tokio::spawn(async move {
                    let _open = kept;
                    while hearing.next().await.is_some() {}
                });
            }
        }
        Ok(own)
    }

    async fn read(&mut self, panel: &mut Panel) {
        match List::load(&Panel::settings(), &self.lang) {
            Ok(list) => (self.list, self.unreadable) = (list, None),
            Err(error) => return self.unreadable = Some(format!("{error:#}")),
        }
        for saved in &self.list.servers {
            let mut server = Server::new(saved.clone(), folder(&saved.directory), self.news.clone(), &self.lang);
            if let Err(error) = server.go_on().await {
                eprintln!("{} can't go on: {error:#}", saved.id);
            } else if server.runs().is_some()
                && server.is_offline()
                && let Err(error) = server.settle()
            {
                server.fail(true, format!("{error:#}"));
            }
            server.look(panel);
            self.servers.push(server);
        }
        for id in self.list.servers.iter().map(|own| own.id.clone()).collect::<Vec<_>>() {
            self.keep(&id);
        }
    }

    /// Writes down what a server changed in its settings by itself.
    fn keep(&mut self, id: &str) {
        let Some(server) = self.servers.iter().find(|own| own.saved.id == id) else { return };
        let settings = &server.saved.settings;
        if self.list.servers.iter().any(|own| own.id == id && own.settings != *settings)
            && let Err(error) = self.list.edit(&Panel::settings(), id, |own| own.settings.clone_from(settings))
        {
            eprintln!("{id}'s settings weren't saved: {error:#}");
        }
    }

    /// Someone looks, in this language. Files may have changed since the last time.
    pub async fn refresh(&mut self, panel: &mut Panel, lang: &str) {
        self.lang = lang.into();
        if self.unreadable.is_some() {
            self.read(panel).await;
        }
        for server in &mut self.servers {
            server.lang = lang.into();
            if server.is_offline() {
                server.look(panel);
            }
        }
    }

    pub fn state(&mut self, panel: &Panel) -> State {
        self.servers.iter_mut().for_each(Server::note);
        State { servers: self.servers.iter().map(Server::state).collect(), unreadable: self.unreadable.clone(), address: panel.own().address.clone() }
    }

    fn find(&mut self, id: &str) -> Option<&mut Server> {
        self.servers.iter_mut().find(|server| server.saved.id == id)
    }

    /// What's needed for those who look at something here. Returns when to do this again.
    pub fn watch(&mut self, panel: &Panel, looks: &HashSet<Look>) -> Option<Duration> {
        let mut next: Option<Duration> = None;
        for server in &mut self.servers {
            let own: Vec<&Look> = looks.iter().filter(|look| look.server() == server.saved.id).collect();
            let (options, players): (Vec<&Look>, _) = own.iter().partition(|look| matches!(look, Look::Options { .. }));
            let again = if options.is_empty() { None } else { server.watch_options() };
            next = next.into_iter().chain(again).chain(server.watch(&players)).min();
            if let Some(runs) = server.runs().filter(|_| server.known.news && !own.is_empty()) {
                server.first(FACES).for_each(|id| self.faces.want(panel, runs.players(), id));
            }
        }
        next
    }

    /// What there is to know of this, when that's different from what whoever looks `knows`.
    pub fn seen(&self, look: &Look, knows: bool) -> Option<Seen> {
        let server = self.servers.iter().find(|own| own.saved.id == look.server()).filter(|own| own.known.news || !knows)?;
        server.seen(look, |id| self.faces.of(id))
    }

    /// Whoever looks at something here knows all of it now.
    pub fn told(&mut self) {
        self.servers.iter_mut().for_each(|server| server.known.news = false);
    }

    pub fn on_face(&mut self, panel: &mut Panel, found: faces::Found) {
        self.faces.hear(panel, found);
        self.servers.iter_mut().for_each(|server| server.known.news = true);
    }

    /// How orders went since the last time, by their ticket.
    pub fn answers(&mut self) -> Vec<(u64, Result<(), String>)> {
        self.servers.iter_mut().flat_map(|server| std::mem::take(&mut server.answers)).collect()
    }

    /// Returns whether it's done by now. If it isn't, `answers` has this ticket once it is.
    pub fn apply(&mut self, panel: &mut Panel, Change { server: id, to }: Change, ticket: u64) -> Result<bool> {
        let missing = || format!("no server {id}");
        match to {
            To::Start { agree } => return self.start(panel, &id, agree).map(|()| true),
            To::Create { name, game, choice } => return self.create(panel, &id, &name, &game, choice).map(|()| true),
            _ => {}
        }
        let server = self.find(&id).with_context(missing)?;
        match to {
            To::Create { .. } | To::Start { .. } => {}
            To::SetUp(choice) => {
                if server.saved.is_set_up() {
                    return Ok(true);
                }
                let mut settings = server.saved.settings.clone();
                settings.extend(settings_of(choice));
                self.list.edit(&Panel::settings(), &id, |own| own.settings.clone_from(&settings))?;
                let server = self.find(&id).with_context(missing)?;
                server.saved.settings = settings;
                server.set_up(panel)?;
            }
            To::Change(choice) => server.change(panel, choice)?,
            To::Stop => server.stop(panel, false),
            To::Restart => server.stop(panel, true),
            To::Save => server.save()?,
            To::Command(typed) => server.command(panel, &typed)?,
            To::Order(order) => return server.order(panel, order, ticket),
            To::Set { option, value } => {
                let done = server.set(panel, &option, &value, ticket)?;
                let settings = server.saved.settings.clone();
                self.list.edit(&Panel::settings(), &id, |own| own.settings.clone_from(&settings))?;
                return Ok(done);
            }
            To::Rename(name) => {
                let name = self.name(&name)?;
                self.list.edit(&Panel::settings(), &id, |own| own.name.clone_from(&name))?;
                self.find(&id).with_context(missing)?.saved.name = name;
            }
            To::Remove => {
                self.list.change(&Panel::settings(), |list| list.servers.retain(|own| own.id != id))?;
                self.find(&id).with_context(missing)?.stop(panel, false);
                self.forget();
            }
        }
        Ok(true)
    }

    /// One that's fit for a server.
    fn name(&self, typed: &str) -> Result<String> {
        let name = typed.trim();
        if !(1..=NAME_MAX).contains(&name.chars().count()) {
            bail!(WORDS.get(&self.lang, "errors.nameLength", &[("max", &NAME_MAX)]));
        }
        Ok(name.into())
    }

    fn create(&mut self, panel: &mut Panel, id: &str, name: &str, game: &str, choice: Choice) -> Result<()> {
        if let Some(why) = &self.unreadable {
            bail!(why.clone());
        }
        // Someone pressed twice
        if self.find(id).is_some() {
            return Ok(());
        }
        let name = self.name(name)?;
        games::find(game).and_then(|own| own.runs).with_context(|| format!("no game {game}"))?;
        let saved = self.list.add(&Panel::settings(), (id, &name, game), settings_of(choice))?;
        let folder = folder(&saved.directory);
        let mut server = Server::new(saved, folder, self.news.clone(), &self.lang);
        server.set_up(panel)?;
        self.servers.push(server);
        Ok(())
    }

    /// Puts the software that was made for one in its place.
    fn take_in(&mut self, panel: &mut Panel, id: &str, new: Map<String, Value>) -> Result<()> {
        let missing = || format!("no server {id}");
        let taken = self.servers.iter().filter_map(Server::port).collect();
        let server = self.find(id).with_context(missing)?;
        let runs = server.runs().context("no such game")?;
        let (saved, folder) = (server.saved.clone(), folder(&server.saved.directory));
        let mut settings = if saved.is_set_up() { Map::new() } else { runs.first(&folder, &taken)? };
        settings.extend(saved.settings.clone());
        settings.extend(new.clone());
        runs.put(&saved, &folder, &new)?;
        let kept = self.list.edit(&Panel::settings(), id, |own| own.settings.clone_from(&settings));
        let server = self.find(id).with_context(missing)?;
        if kept.is_ok() {
            server.saved.settings = settings;
        }
        // It's as it was when that couldn't be written down
        server.settle()?;
        server.look(panel);
        kept
    }

    fn start(&mut self, panel: &mut Panel, id: &str, agree: bool) -> Result<()> {
        let taken: HashSet<u16> = self.servers.iter().filter(|server| server.saved.id != id).flat_map(Server::ports).collect();
        let went = self.find(id).with_context(|| format!("no server {id}"))?.start(panel, agree, &taken);
        self.keep(id);
        went
    }

    /// Lets go of those that were taken off the list and have stopped.
    fn forget(&mut self) {
        let listed: HashSet<&str> = self.list.servers.iter().map(|own| own.id.as_str()).collect();
        self.servers.retain(|server| listed.contains(server.saved.id.as_str()) || !server.is_offline());
    }

    pub fn on_news(&mut self, panel: &mut Panel, news: News) {
        let id = news.server.clone();
        let Some(server) = self.find(&id) else { return };
        match server.on_news(panel, news) {
            Next::Nothing => {}
            Next::Over => self.forget(),
            Next::Made(settings) => {
                if let Err(error) = self.take_in(panel, &id, settings)
                    && let Some(server) = self.find(&id)
                {
                    server.fail(true, format!("{error:#}"));
                }
            }
            Next::Start => {
                if let Err(error) = self.start(panel, &id, false) {
                    // Its console has it too
                    eprintln!("{id} didn't start again: {error:#}");
                }
            }
        }
        self.keep(&id);
    }

    pub fn hear(&mut self, panel: &Panel, id: &str, by: Watcher, message: &ViewMessage) {
        let Some(server) = self.find(id) else { return };
        match message {
            ViewMessage::Watch { .. } => server.console().watch(panel, by),
            ViewMessage::Drawn { bytes, .. } => server.console().drawn(panel, by, *bytes),
            _ => {}
        }
    }

    pub fn unwatch(&mut self, gone: impl Fn(Watcher) -> bool) {
        self.servers.iter_mut().for_each(|server| server.console().unwatch(&gone));
    }
}

fn settings_of(Choice { software, version }: Choice) -> Map<String, Value> {
    Map::from_iter([("software".into(), software.into()), ("version".into(), version.into())])
}

/// Where a server's files are.
fn folder(directory: &str) -> PathBuf {
    let data = Panel::data();
    if directory.is_empty() { data } else { data.join(directory) }
}
