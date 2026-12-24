//! The servers of this computer.
use std::{collections::HashSet, path::PathBuf};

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
    WORDS, games,
    list::{List, NAME_MAX},
    server::{News, Next, Server},
    words::{Change, Choice, State, To},
};

pub struct Own {
    list: List,
    unreadable: Option<String>,
    /// Those of the list, and those that were taken off it and are still stopping.
    servers: Vec<Server>,
    news: mpsc::Sender<News>,
    pub lang: String,
}

impl Own {
    pub async fn load(panel: &mut Panel, news: mpsc::Sender<News>) -> Result<Self> {
        let mut own = Self { list: List::default(), unreadable: None, servers: Vec::new(), news, lang: "en".into() };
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
            }
            server.look(panel);
            self.servers.push(server);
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

    pub fn apply(&mut self, panel: &mut Panel, Change { server: id, to }: Change) -> Result<()> {
        let missing = || format!("no server {id}");
        match to {
            To::Start { agree } => return self.start(panel, &id, agree),
            To::Create { name, game, choice } => return self.create(panel, &id, &name, &game, choice),
            _ => {}
        }
        let server = self.find(&id).with_context(missing)?;
        match to {
            To::Create { .. } | To::Start { .. } => {}
            To::SetUp(choice) => {
                if server.saved.is_set_up() {
                    return Ok(());
                }
                let mut settings = server.saved.settings.clone();
                settings.extend(settings_of(choice));
                self.list.edit(&Panel::settings(), &id, |own| own.settings.clone_from(&settings))?;
                let server = self.find(&id).with_context(missing)?;
                server.saved.settings = settings;
                server.set_up(panel)?;
            }
            To::Stop => server.stop(panel, false),
            To::Restart => server.stop(panel, true),
            To::Save => server.save()?,
            To::Command(typed) => server.command(panel, &typed)?,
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
        Ok(())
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

    /// Its game was installed for the first time.
    fn was_set_up(&mut self, panel: &mut Panel, id: &str, new: Map<String, Value>) -> Result<()> {
        let taken = self.servers.iter().filter_map(Server::port).collect();
        let server = self.find(id).with_context(|| format!("no server {id}"))?;
        let runs = games::find(&server.saved.game).and_then(|game| game.runs).context("no such game")?;
        let mut settings = runs.settle(&folder(&server.saved.directory), &taken)?;
        settings.extend(server.saved.settings.clone());
        settings.extend(new);
        self.list.edit(&Panel::settings(), id, |own| own.settings.clone_from(&settings))?;
        let server = self.find(id).with_context(|| format!("no server {id}"))?;
        server.saved.settings = settings;
        server.look(panel);
        Ok(())
    }

    fn start(&mut self, panel: &mut Panel, id: &str, agree: bool) -> Result<()> {
        let taken: HashSet<u16> = self.servers.iter().filter(|server| server.saved.id != id).flat_map(Server::ports).collect();
        self.find(id).with_context(|| format!("no server {id}"))?.start(panel, agree, &taken)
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
            Next::SetUp(settings) => {
                if let Err(error) = self.was_set_up(panel, &id, settings)
                    && let Some(server) = self.find(&id)
                {
                    server.fail(format!("{error:#}"));
                }
            }
            Next::Start => {
                if let Err(error) = self.start(panel, &id, false) {
                    // Its console has it too
                    eprintln!("{id} didn't start again: {error:#}");
                }
            }
        }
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
