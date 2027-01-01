//! What agents and scripts have done with servers, and what they hear of them. All that there is is in `offer.rs`.
//!
//! Most of it takes a while and needs several things in turn. So each has a future of its own, which has the panel do
//! things by sending `Wish`es, and sees in `Hand::states` how the servers are.
mod of_games;

use std::{collections::HashMap, fmt::Display, ops::Deref, sync::Arc};

use folders::Folder;
use paper::{
    BackupInfo, FileKind,
    backups::{Backups, Version, Versions},
    blocks::{Call, Choice, Does, Inputs, Said},
    console::Console,
    files::{Fetcher, natural},
    problem::Problem,
};
use serde_json::{Map, Value, json};
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::spawn_blocking,
};

use crate::{
    GameServer, WORDS,
    catalog::{Answer, Query},
    games::{
        self, Endpoints, Game, Runs,
        options::{Field, Kind, Page, text},
    },
    list::new_name,
    offer::{instead, offer, shape, status},
    server::{CALLED_OFF, Happened, Over, explain, place_of, text_in, text_of},
    window::Window,
    words::{BackingStep, Change, Choice as Software, Filing, Look, NewIcon, Seen, Server, Setup, State, Status, To},
};

/// How many of its last lines are told of one that stopped, and how much of a crash report.
const LAST_LINES: usize = 40;
const REPORT_MOST: usize = 6000;

/// What a call comes to, or why it doesn't.
type Went<T = Value> = Result<T, String>;
type Asks<T> = oneshot::Sender<Went<T>>;

/// What a script needs of the panel.
pub enum Wish {
    Change(Change, Asks<Value>),
    /// How this is now.
    See(Look, Asks<Seen>),
    Find(Query, String, Asks<Answer>),
    /// Someone doesn't wait for theirs anymore.
    Gone,
}

/// Those that go on.
pub struct Waiting {
    wishes: mpsc::UnboundedSender<Wish>,
    states: watch::Sender<State>,
    /// By their ticket.
    changes: HashMap<u64, Asks<Value>>,
    looks: Vec<(Look, Asks<Seen>)>,
    queries: Vec<(Query, String, Asks<Answer>)>,
}

impl Waiting {
    pub fn new(wishes: mpsc::UnboundedSender<Wish>) -> Self {
        Self { wishes, states: watch::Sender::default(), changes: HashMap::new(), looks: Vec::new(), queries: Vec::new() }
    }

    pub fn looks(&self) -> impl Iterator<Item = &Look> {
        self.looks.iter().map(|(look, _)| look)
    }

    /// Each with the language of whoever asks.
    pub fn queries(&self) -> impl Iterator<Item = (Query, String)> {
        self.queries.iter().map(|(query, lang, _)| (query.clone(), lang.clone()))
    }

    /// How something went that one may wait for.
    pub fn answer(&mut self, ticket: u64, went: Went) {
        if let Some(asks) = self.changes.remove(&ticket) {
            // quiet: nobody waits for it anymore
            let _ = asks.send(went);
        }
    }
}

/// What there's to say in what was seen, or why it couldn't be read.
fn sure(seen: Seen) -> Went<Seen> {
    match seen {
        Seen::Players { trouble: Some(why), .. }
        | Seen::Options { trouble: Some(why), .. }
        | Seen::Rules { trouble: Some(why), .. }
        | Seen::Worlds { trouble: Some(why), .. }
        | Seen::Levels { trouble: Some(why), .. }
        | Seen::Logs { trouble: Some(why), .. }
        | Seen::Mods { trouble: Some(why), .. }
        | Seen::Shop(Err(why))
        | Seen::Project(Err(why)) => Err(why),
        Seen::Addons(own) if own.trouble.is_some() => Err(own.trouble.unwrap_or_default()),
        Seen::Crossplay(own) if own.trouble.is_some() => Err(own.trouble.unwrap_or_default()),
        seen => Ok(seen),
    }
}

fn removed(lang: &str) -> String {
    WORDS.get(lang, "blocks.errors.serverRemoved", &[])
}

/// All that's told of one.
fn server_value(own: &Server) -> Value {
    let some = |text: &str| Some(text.to_string()).filter(|own| !own.is_empty());
    json!({
        "id": own.id,
        "name": own.name,
        "game": own.game,
        "status": status(own),
        // As the inputs take them
        "software": some(&own.facts.software).and(some(&own.choice.software)),
        "version": some(&own.facts.version),
        "players": own.live.players,
        "most-players": own.live.max_players.or(own.facts.most),
        "trouble": own.trouble,
    })
}

fn servers_value(all: &[Server]) -> Value {
    all.iter().filter(|own| !own.arriving).map(server_value).collect()
}

fn backup_value(own: &BackupInfo) -> Value {
    json!({ "id": own.id, "name": own.label, "created": own.made, "size": own.size })
}

/// What there's to choose from for this, with what each is called. Nothing for one that's typed.
fn can_be(kind: &Kind, name: impl Fn(&str) -> String) -> Value {
    match kind {
        Kind::Pick { of, .. } => choices(of.iter().map(|id| (name(id), id.to_string()))),
        Kind::Switch { .. } => choices([true, false].map(|on| (on.to_string(), on.to_string()))),
        _ => json!([]),
    }
}

fn choices(all: impl IntoIterator<Item = (String, String)>) -> Value {
    all.into_iter().map(|(label, value)| json!(Choice { label, value: value.into() })).collect()
}

impl GameServer {
    pub async fn on_blocks(&mut self, said: Said) {
        let servers = &self.all.computers()[0].state.servers;
        let Some(call) = self.blocks.hear(said, |lang| offer(servers, lang)) else { return };
        let Call { does, id, inputs, lang, reply, .. } = call;
        let server = inputs.text("server").to_string();
        let its = servers.iter().find(|own| own.id == server && !own.arriving);
        if let Some((name, others)) = its.and_then(|own| Some((&own.name, instead(servers, own, &id)?))) {
            return reply.fail(WORDS.get(&lang, "blocks.errors.notThisOne", &[("server", name), ("block", &id), ("others", &others)]));
        }
        self.own.heed(&mut self.panel, &lang, &server).await;
        let own = self.own.find(&server).filter(|own| !own.arriving);
        let place = own.map(|own| Place { files: own.files(), console: own.console().clone(), kept: own.saved.backed_up_to.clone(), over: own.over });
        let (wishes, states) = (self.waiting.wishes.clone(), self.waiting.states.subscribe());
        let (backups, fetcher, endpoints) = (self.panel.backups(), self.panel.fetcher(), self.panel.endpoints().clone());
        let here = self.panel.own().id.clone();
        reply.going(move |far| async move {
            let hand = Hand { lang, here, wishes, states, far, backups, fetcher, endpoints };
            if matches!(id.as_str(), "servers" | "create-server" | "create-server-from-backup") {
                return hand.run(does, &id, &inputs).await;
            }
            let place = place.ok_or_else(|| removed(&hand.lang))?;
            OnServer { id: server, place, hand }.run(does, &id, &inputs).await
        });
    }

    pub fn on_wish(&mut self, wish: Wish) {
        match wish {
            Wish::Change(mut change, asks) => {
                if let To::BackUp { place, .. } | To::Routine { on: Some(_), place } = &mut change.to {
                    // As someone would see it in the window
                    let computer = &self.all.computers()[0];
                    *place = computer.state.servers.iter().find(|own| own.id == change.server).and_then(|own| Window::place_of(computer, own).1);
                }
                self.last_ticket += 1;
                match self.own.apply(&mut self.panel, change, self.last_ticket) {
                    Ok(false) => drop(self.waiting.changes.insert(self.last_ticket, asks)),
                    went => {
                        // How it is now is known first
                        self.settle();
                        // quiet: nobody waits for it anymore
                        let _ = asks.send(went.map(|_| Value::Null).map_err(|error| format!("{error:#}")));
                    }
                }
            }
            Wish::See(look, asks) => {
                if let Some(server) = self.own.find(look.server()) {
                    server.stale(&look);
                }
                self.waiting.looks.push((look, asks));
            }
            Wish::Find(query, lang, asks) => {
                self.catalog.forget_failures();
                self.waiting.queries.push((query, lang, asks));
            }
            Wish::Gone => {
                for (ticket, _) in self.waiting.changes.extract_if(|_, asks| asks.is_closed()) {
                    self.own.find_all().for_each(|server| server.call_off(ticket));
                }
            }
        }
    }

    /// Tells scripts what's different, and what happened since the last time.
    pub fn tell_waiting(&mut self) {
        let now = self.all.computers()[0].state.clone();
        let was = self.waiting.states.send_replace(now.clone());
        if shape(&was.servers) != shape(&now.servers) {
            self.blocks.changed_offer(|lang| offer(&now.servers, lang));
        }
        if servers_value(&was.servers) != servers_value(&now.servers) {
            self.blocks.changed("servers");
        }
        for server in self.own.find_all() {
            let id = &server.saved.id;
            for own in std::mem::take(&mut server.happened) {
                let (event, mut values) = match own {
                    Happened::Started => ("server-started", json!({})),
                    Happened::Stopped => ("server-stopped", json!({})),
                    Happened::Crashed => ("server-crashed", json!({})),
                    Happened::Joined(name) => ("player-joined", json!({ "player": name })),
                    Happened::Left(name) => ("player-left", json!({ "player": name })),
                    Happened::Chat { who, words } => ("chat-message", json!({ "player": who, "message": words })),
                    Happened::BackedUp(own) => ("backup-finished", json!({ "backup": backup_value(&own) })),
                    Happened::NotBackedUp(why) => ("backup-failed", json!({ "error": why })),
                };
                values["server"] = id.as_str().into();
                self.blocks.happened(event, &values);
            }
        }
    }

    /// Gives scripts what they wait to see, once it's known.
    pub fn show_waiting(&mut self) {
        let own = &mut self.own;
        for (look, asks) in std::mem::take(&mut self.waiting.looks) {
            let Some(server) = own.find(look.server()) else {
                // quiet: nobody waits for it anymore, here and below
                let _ = asks.send(Err(removed(&own.lang)));
                continue;
            };
            let seen = if !server.saved.is_set_up() && !matches!(look, Look::Steam { .. }) {
                Err(WORDS.get(&server.lang, "launch.notSetUp", &[("name", &server.saved.name)]))
            } else if let Some(seen) = server.is_fresh(&look).then(|| own.seen(&look, false)).flatten() {
                sure(seen)
            } else {
                self.waiting.looks.extend((!asks.is_closed()).then_some((look, asks)));
                continue;
            };
            let _ = asks.send(seen);
        }
        for (query, lang, asks) in std::mem::take(&mut self.waiting.queries) {
            match self.catalog.of(&query) {
                Some(Ok(found)) => drop(asks.send(Ok(found.clone()))),
                Some(Err(error)) => drop(asks.send(Err(explain(error, &lang)))),
                None => self.waiting.queries.extend((!asks.is_closed()).then_some((query, lang, asks))),
            }
        }
    }
}

/// What a script does things with.
struct Hand {
    lang: String,
    /// This computer's ID.
    here: String,
    wishes: mpsc::UnboundedSender<Wish>,
    states: watch::Receiver<State>,
    /// Hears how far it is.
    far: watch::Sender<f64>,
    backups: Backups,
    fetcher: Fetcher,
    endpoints: Endpoints,
}

/// Has the panel see that nobody waits anymore, when it goes too soon.
struct Waits<'a>(&'a mpsc::UnboundedSender<Wish>);

impl Drop for Waits<'_> {
    fn drop(&mut self) {
        // quiet: the panel is ending
        let _ = self.0.send(Wish::Gone);
    }
}

impl Hand {
    fn say(&self, key: &str, values: &[(&str, &dyn Display)]) -> String {
        WORDS.get(&self.lang, &format!("blocks.errors.{key}"), values)
    }

    async fn ask<T>(&self, wish: impl FnOnce(Asks<T>) -> Wish) -> Went<T> {
        let (asks, went) = oneshot::channel();
        // quiet: the panel is ending, which the answer that doesn't come says too
        let _ = self.wishes.send(wish(asks));
        let waits = Waits(&self.wishes);
        let went = went.await.unwrap_or_else(|_| Err(removed(&self.lang)));
        std::mem::forget(waits);
        went
    }

    async fn change(&self, server: &str, to: To) -> Went {
        if matches!(to, To::BackUp { .. } | To::Routine { on: Some(_), .. }) {
            // Where it goes is chosen from these, which a panel that just started hasn't heard yet
            // quiet: the panel is ending, which is said below
            let _ = self.states.clone().wait_for(|state| !state.keeps.is_empty()).await;
        }
        match self.ask(|asks| Wish::Change(Change { server: server.into(), to }, asks)).await? {
            CALLED_OFF => Err(self.say("calledOff", &[])),
            done => Ok(done),
        }
    }

    /// Waits until this is so of a server, or it's gone.
    async fn wait(&self, server: &str, is: impl Fn(&Server) -> bool) -> Option<Server> {
        let find = |state: &State| state.servers.iter().find(|own| own.id == server).cloned();
        let mut states = self.states.clone();
        let state = states.wait_for(|state| find(state).is_none_or(|own| is(&own))).await.ok()?;
        find(&state)
    }

    /// Every server's newest backup, by whose it is.
    async fn backed_up(&self) -> Vec<(String, Version)> {
        let mut found: Vec<(String, Version)> = Vec::new();
        for own in self.backups.versions(None, &[], &self.lang).await.all {
            // The last one is first
            if let Some(of) = own.info.target.clone().filter(|of| !own.info.damaged && !found.iter().any(|(id, _)| id == of)) {
                found.push((of, own));
            }
        }
        found
    }

    /// Does what the panel itself has.
    async fn run(self, does: Does, id: &str, own: &Inputs) -> Went {
        let server = own.text("server");
        if let Does::Choices(_) = does {
            let label = |own: &BackupInfo| match (&own.name, &own.computer) {
                (Some(name), Some(computer)) => format!("{name} ({computer})"),
                (name, _) => name.clone().unwrap_or_else(|| own.id.clone()),
            };
            return Ok(choices(self.backed_up().await.into_iter().map(|(id, own)| (label(&own.info), id))));
        }
        match id {
            "servers" => Ok(servers_value(&self.states.borrow().servers)),
            "create-server" => {
                let id = format!("s-{}", new_name());
                self.change(&id, To::Create { name: own.text("name").into(), game: own.text("game").into() }).await?;
                // It has no files yet
                let place = Place { files: Err(Problem::gone()), console: Console::default(), kept: Vec::new(), over: None };
                let new = OnServer { id: id.clone(), place, hand: self };
                if let Err(why) = new.install_newest(own.text("software"), own.text("version").trim()).await {
                    new.have(To::Remove).await?;
                    return Err(why);
                }
                Ok(id.into())
            }
            "create-server-from-backup" => {
                let of = self.backed_up().await.into_iter().find(|(id, _)| id == server);
                let (_, of) = of.ok_or_else(|| self.say("noBackups", &[]))?;
                let id = format!("s-{}", new_name());
                self.change(&id, To::Adopt { name: own.text("name").into(), at: of.at() }).await?;
                let arrives = |own: &Server| !own.arriving || matches!(own.setup, Some(Setup::Failed { .. }));
                match self.wait(&id, arrives).await {
                    None => Err(self.say("calledOff", &[])),
                    Some(Server { arriving: true, setup: Some(Setup::Failed { why, .. }), .. }) => {
                        self.change(&id, To::Remove).await?;
                        Err(why)
                    }
                    Some(_) => Ok(id.into()),
                }
            }
            _ => unreachable!("{id} isn't one of the panel's"),
        }
    }
}

/// What there is of a server that isn't in its state.
struct Place {
    files: Result<Arc<Folder>, Problem>,
    console: Console,
    /// Where backups of it were kept.
    kept: Vec<String>,
    over: Option<Over>,
}

/// A script does something with one server.
struct OnServer {
    id: String,
    place: Place,
    hand: Hand,
}

impl Deref for OnServer {
    type Target = Hand;

    fn deref(&self) -> &Hand {
        &self.hand
    }
}

impl OnServer {
    fn server(&self) -> Went<Server> {
        self.states.borrow().servers.iter().find(|own| own.id == self.id).cloned().ok_or_else(|| removed(&self.lang))
    }

    fn game(&self) -> Went<(&'static Game, &'static dyn Runs)> {
        // There are blocks only for those that this version runs
        games::find(&self.server()?.game).and_then(|own| Some((own, own.runs?))).ok_or_else(|| removed(&self.lang))
    }

    async fn have(&self, to: To) -> Went {
        self.change(&self.id, to).await
    }

    async fn until(&self, is: impl Fn(&Server) -> bool) -> Went<Server> {
        self.wait(&self.id, is).await.ok_or_else(|| removed(&self.lang))
    }

    async fn see(&self, look: Look) -> Went<Seen> {
        self.ask(|asks| Wish::See(look, asks)).await
    }

    /// Does this with its files.
    async fn with_files<T: Send + 'static>(&self, work: impl FnOnce(&Folder) -> Result<T, Problem> + Send + 'static) -> Went<T> {
        let place = self.place.files.clone().map_err(|why| why.say(&self.lang))?;
        spawn_blocking(move || work(&place)).await.map_err(|error| error.to_string())?.map_err(|why| why.say(&self.lang))
    }

    /// Shows how far a backup is meanwhile, which never goes back.
    async fn showing<T>(&self, work: impl Future<Output = T>) -> T {
        tokio::pin!(work);
        let (mut states, mut most) = (self.states.clone(), 0.);
        loop {
            let backing = states.borrow_and_update().servers.iter().find(|own| own.id == self.id).and_then(|own| own.backing.clone());
            let far = backing.and_then(|own| {
                let share = f64::from(own.percent?) / 100.;
                match own.step {
                    BackingStep::Copying => Some(share / 2.),
                    BackingStep::Saving => Some(0.5 + share / 2.),
                    BackingStep::Loading => Some(share),
                    _ => None,
                }
            });
            if let Some(far) = far.filter(|far| *far > most) {
                most = far;
                self.far.send_replace(far);
            }
            tokio::select! {
                went = &mut work => return went,
                Ok(()) = states.changed() => {}
            }
        }
    }

    async fn run(self, does: Does, id: &str, own: &Inputs) -> Went {
        match does {
            Does::Choices(input) => self.choices(id, &input, own).await,
            Does::Run => self.command(id, own).await,
            _ => self.read(id, own).await,
        }
    }

    async fn choices(&self, id: &str, input: &str, own: &Inputs) -> Went {
        let game = self.server()?.game;
        Ok(match (id, input) {
            ("set-option", "option") => choices(self.fields()?.into_iter().map(|own| (self.name_of(&game, &own), own.id.into()))),
            ("set-option", _) => {
                let field = self.option(own.text("option"))?;
                let name = |id: &str| games::words(&self.lang, "options", &game, &format!("{}.{id}", field.id), &[]).unwrap_or_else(|| id.into());
                can_be(&field.kind, name)
            }
            _ => return self.game_choices(id, input, own).await,
        })
    }

    async fn command(&self, id: &str, own: &Inputs) -> Went {
        match id {
            "start-server" => return self.start().await,
            "stop-server" => {
                self.have(To::Stop).await?;
                self.wait(&self.id, |own| own.live.status == Status::Offline).await;
            }
            "restart-server" => {
                if self.server()?.live.status != Status::Online {
                    return Err(self.say("notOnlineRestart", &[]));
                }
                return self.have(To::Restart).await;
            }
            "save-world" => return self.have(To::Save).await,
            // With this before it, it's none of the console's own
            "run-command" => return self.have(To::Command(format!("/{}", own.text("command").trim().trim_start_matches('/')))).await,
            "say" => return self.have(To::Say(own.text("message").into())).await,
            "back-up" => {
                self.until(|own| own.backing.is_none()).await?;
                let label = Some(own.text("name").trim()).filter(|name| !name.is_empty()).map(String::from);
                let made = self.showing(self.have(To::BackUp { place: None, label })).await?;
                return serde_json::from_value(made).map(|made| backup_value(&made)).map_err(|error| error.to_string());
            }
            "restore-backup" => {
                let of = self.backup(own).await?;
                self.showing(self.have(To::Restore(of.at()))).await?;
                return Ok(backup_value(&of.info));
            }
            "delete-backup" => return self.have(To::RemoveBackup(self.backup(own).await?.at())).await,
            "set-routine-backups" => {
                let number = |key: &str| own.number(key).unwrap_or_default() as u32;
                return self.have(To::Routine { on: Some((number("hours"), number("keep"))), place: None }).await;
            }
            "stop-routine-backups" => return self.have(To::Routine { on: None, place: None }).await,
            "set-automation" => {
                let game = self.game()?;
                if own.get("automatic-updates").is_some() && !game.1.updates() {
                    return Err(self.say("noUpdates", &[("game", &game.0.name)]));
                }
                if own.get("restart-after-crash").is_some() {
                    self.have(To::RestartAfterCrash(own.flag("restart-after-crash"))).await?;
                }
                let typed = own.text("daily-restart");
                let hour = typed.strip_suffix(":00").and_then(|hour| hour.parse().ok()).filter(|hour| *hour < 24);
                if !matches!(typed, "" | "never") && hour.is_none() {
                    return Err(self.say("badValue", &[("option", &"daily-restart"), ("value", &typed)]));
                }
                if !typed.is_empty() {
                    self.have(To::DailyRestart(hour)).await?;
                }
                if own.get("automatic-updates").is_some() {
                    self.have(To::UpdateItself(own.flag("automatic-updates"))).await?;
                }
            }
            "rename-server" => return self.have(To::Rename(own.text("name").into())).await,
            "remove-server" => {
                self.have(To::Remove).await?;
                // It stops first
                self.wait(&self.id, |_| false).await;
            }
            "install-software" => return self.install_newest(own.text("software"), own.text("version").trim()).await,
            "set-option" => {
                let (field, value) = (self.option(own.text("option"))?, own.get("value").cloned().unwrap_or_default());
                let name = self.name_of(&self.server()?.game, &field);
                let value = field.kind.fit(&value).ok_or_else(|| self.say("badValue", &[("option", &name), ("value", &text(&value))]))?;
                // What a message looks like is written another way in each game
                if self.game()?.1.listing().is_some_and(|own| own.option == field.id) {
                    let message = self.game()?.1.read_message(&text(&value)).to_string();
                    return self.have(To::List { message: Some(message), icon: NewIcon::Stay }).await;
                }
                return self.have(To::Set { option: field.id.into(), value }).await;
            }
            "write-file" => return self.have(To::Files(Filing::Write { path: path_in(own.text("file")), text: own.text("text").into() })).await,
            _ => return self.game_command(id, own).await,
        }
        Ok(Value::Null)
    }

    async fn read(&self, id: &str, own: &Inputs) -> Went {
        let server = self.server()?;
        Ok(match id {
            "why-stopped" => self.why_stopped().await?,
            "backups" => self.backups().await?.all.iter().map(|own| backup_value(&own.info)).collect(),
            "routine-backups" => self.routine()?,
            "automation" => json!({
                "restart-after-crash": server.automation.restart_after_crash,
                "daily-restart": server.automation.daily_restart.map(|hour| format!("{hour:02}:00")),
                "automatic-updates": self.game()?.1.updates() && server.automation.auto_update,
                "time-zone": self.states.borrow().time_zone,
            }),
            "options" => {
                let Seen::Options { mut all, .. } = self.see(Look::Options { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                let known = self.fields()?;
                all.retain(|id, _| known.iter().any(|own| own.id == id));
                all.into()
            }
            "files" => {
                let folder = path_in(own.text("folder"));
                let mut rows = self.with_files(move |place| place.list(&folder)).await?;
                rows.sort_by_cached_key(|own| (own.kind != FileKind::Folder, natural(&own.path)));
                rows.into_iter().map(|own| if own.kind == FileKind::Folder { format!("{}/", own.path) } else { own.path }).collect()
            }
            "file-text" => {
                let path = path_in(own.text("file"));
                self.with_files(move |place| text_in(place, &path)).await?.into()
            }
            "log-files" => {
                let Seen::Logs { all, .. } = self.see(Look::Logs { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                all.iter().map(|own| json!({ "name": own.name, "size": own.size, "modified": own.modified })).collect()
            }
            "log" => {
                let (folder, _) = self.game()?.1.logs(&self.server()?.choice.version).ok_or_else(|| Problem::gone().say(&self.lang))?;
                let path = place_of(folder, own.text("file"));
                self.with_files(move |place| Ok(text_of(&place.at(&path)?)?)).await?.into()
            }
            "console-output" => self.place.console.last_words(own.number("lines").unwrap_or_default() as usize).into(),
            _ => return self.game_read(id, own).await,
        })
    }

    async fn why_stopped(&self) -> Went {
        let mut all = json!({ "last-lines": self.place.console.last_words(LAST_LINES) });
        if let Some(own) = self.place.over {
            (all["crashed"], all["exit-code"], all["stopped"]) = (own.crashed.into(), own.code.into(), own.at.into());
        }
        if let Some((folder, ending)) = self.game()?.1.crash_reports() {
            let newest = self.with_files(move |place| {
                let rows = if place.list("")?.iter().any(|own| own.path == folder) { place.list(folder)? } else { Vec::new() };
                let newest = rows.into_iter().filter(|own| own.path.ends_with(ending)).max_by_key(|own| own.modified);
                newest.map(|own| Ok((text_in(place, &own.path)?, own))).transpose()
            });
            if let Some((text, own)) = newest.await? {
                // What went wrong is at its start
                let text: String = text.chars().take(REPORT_MOST).collect();
                all["crash-report"] = json!({ "file": own.path, "modified": own.modified, "text": text });
            }
        }
        Ok(all)
    }

    /// Done once it's online. One that ends before that would have a script go on with a server that isn't there.
    async fn start(&self) -> Went {
        let (own, (_, runs)) = (self.server()?, self.game()?);
        if !own.is_set_up {
            return Err(WORDS.get(&self.lang, "launch.notSetUp", &[("name", &own.name)]));
        }
        if let Some(agreement) = runs.agreement().filter(|_| !own.facts.agreed) {
            return Err(self.say("notAccepted", &[("server", &own.name), ("agreement", &agreement.name), ("address", &agreement.url)]));
        }
        self.until(|own| own.live.status != Status::Stopping).await?;
        self.have(To::Start { agree: false }).await?;
        let is_over = |own: &Server| match own.live.status {
            Status::Online => true,
            Status::Offline => !matches!(own.setup, Some(Setup::Going { .. })),
            _ => false,
        };
        let own = self.until(is_over).await?;
        match own.setup {
            _ if own.live.status == Status::Online => Ok(Value::Null),
            Some(Setup::Failed { why, .. }) => Err(why),
            _ => Err(self.say("stoppedBeforeOnline", &[("server", &own.name)])),
        }
    }

    /// Gives it this version of this software, or the newest of what it has or its game usually runs on.
    async fn install_newest(&self, software: &str, version: &str) -> Went {
        let (own, (game, runs)) = (self.server()?.choice.software, self.game()?);
        let all = runs.software();
        let software = match (software, own.as_str()) {
            ("", "") => all.iter().find(|own| own.recommended).unwrap_or(&all[0]).id,
            ("", own) => own,
            (given, _) => given,
        };
        if !all.iter().any(|own| own.id == software) {
            let all = all.iter().map(|own| own.id).collect::<Vec<_>>().join(", ");
            return Err(self.say("noSoftware", &[("game", &game.name), ("software", &software), ("all", &all)]));
        }
        // Steam has only the newest
        let version = match version {
            given if !given.is_empty() && runs.steam().is_none() => given.into(),
            given => {
                let newest = self.newest(software).await?;
                if !given.is_empty() && given != newest {
                    return Err(self.no_version(game.name, given));
                }
                newest
            }
        };
        self.install(Software { software: software.into(), version, pack: None }).await
    }

    /// Gives it this software, and is done once it has it. It's not made for a script that has stopped.
    async fn install(&self, choice: Software) -> Went {
        struct Stops<'a>(&'a OnServer);
        impl Drop for Stops<'_> {
            fn drop(&mut self) {
                let change = Change { server: self.0.id.clone(), to: To::Stop };
                // quiet: the panel is ending
                let _ = self.0.wishes.send(Wish::Change(change, oneshot::channel().0));
            }
        }
        let to = if self.server()?.is_set_up { To::Change(choice.clone()) } else { To::SetUp(choice.clone()) };
        self.have(to).await?;
        let stops = Stops(self);
        let own = self.until(|own| !matches!(own.setup, Some(Setup::Going { .. }))).await;
        std::mem::forget(stops);
        let own = own?;
        // One from Steam says its own version once it runs, and only its build is what was asked for
        let is_it = if self.game()?.1.steam().is_some() { own.facts.build == choice.version } else { own.choice.is(&choice) };
        match own.setup {
            Some(Setup::Failed { why, .. }) => Err(why),
            _ if own.is_set_up && is_it => Ok(Value::Null),
            _ => Err(self.say("calledOff", &[])),
        }
    }

    async fn backups(&self) -> Went<Versions> {
        let found = self.backups.versions(Some(self.id.clone()), &self.place.kept, &self.lang).await;
        if found.all.is_empty() && !found.unread.is_empty() { Err(self.say("noBackups", &[])) } else { Ok(found) }
    }

    async fn backup(&self, own: &Inputs) -> Went<Version> {
        let id = own.text("backup");
        self.backups().await?.all.into_iter().find(|own| own.info.id == id).ok_or_else(|| self.say("giveBackup", &[]))
    }

    fn routine(&self) -> Went {
        let schedule = self.server()?.schedule;
        Ok(schedule.map(|own| json!({ "every-hours": own.every_hours, "keep": own.keep, "next": own.next.as_millisecond() })).into())
    }

    /// Those that blocks can change.
    fn fields(&self) -> Went<Vec<Field>> {
        let choice = self.server()?.choice;
        let mut all = self.game()?.1.fields(&choice.software, &choice.version);
        all.retain(|own| matches!(own.page, Page::Options | Page::Advanced | Page::Overview));
        Ok(all)
    }

    fn option(&self, id: &str) -> Went<Field> {
        let game = self.game()?.0.name;
        self.fields()?.into_iter().find(|own| own.id == id).ok_or_else(|| self.say("noOption", &[("game", &game), ("option", &id)]))
    }

    fn name_of(&self, game: &str, field: &Field) -> String {
        games::words(&self.lang, "options", game, &format!("{}.name", field.id), &[]).unwrap_or_else(|| field.id.into())
    }
}

/// A path as someone wrote it. Folders can end with a slash, as they do in the list of files.
fn path_in(typed: &str) -> String {
    typed.trim_matches('/').into()
}
