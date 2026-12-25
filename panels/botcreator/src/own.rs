//! This computer's bots: which there are, how each one does, and what's done with them.
use std::{
    collections::{HashSet, VecDeque},
    time::Duration,
};

use botcreator::{
    WORDS,
    bots::{Bot, Bots, MOST_BOTS, is_id, is_stray, token_name},
    commands::{self, Command},
    discord::{self, Discord},
    life::{self, Identity, Life, News, Place, Recent, Session, Tells, Told, Used, now},
    platform::Platform,
    uses::Uses,
};
use paper::{
    as_is,
    blocks::Reply,
    everywhere::Asker,
    panel::Panel,
    problem::{Problem, Result},
};
use serde_json::{Value, json};
use tokio::{task::JoinHandle, time::timeout};

use crate::{
    BotCreator, blocks,
    offer::offer,
    pictures,
    window::Then,
    words::{Change, Channel, Look, Member, Members, Overview, Refusal, Role, Seen, ServerPage, Shown, Standing, State},
};

/// How many messages a bot's page shows, and members that a search finds.
const RECENT: usize = 10;
const MEMBERS: usize = 25;
/// More than a server can have.
const CHANNELS: usize = 500;
const ROLES: usize = 250;

/// Whoever wants something done.
pub enum Who {
    Page(Asker<Then>),
    /// It's said in this language.
    Flow(Reply, String),
}

/// Why it isn't online, and until it tries again, if it does.
struct Trouble {
    why: Problem,
    again: Option<Duration>,
}

/// How one of them does.
#[derive(Default)]
pub struct Live {
    /// Which life it's in. News of one before aren't its own.
    number: u64,
    life: Option<Life>,
    /// The life before, until it has ended.
    before: Option<JoinHandle<()>>,
    pub standing: Standing,
    trouble: Option<Trouble>,
    /// What its platform said to its commands, and which time that was.
    commands_trouble: Vec<Problem>,
    asked: u64,
    tag: String,
    since: Option<u64>,
    used: u64,
    pub uses: Uses,
    pub places: Vec<Place>,
    recent: VecDeque<Recent>,
}

impl Live {
    /// What it does things with, while it's online.
    pub fn session(&self) -> Result<&Session> {
        let life = self.life.as_ref().filter(|_| self.standing == Standing::Online);
        life.map(|own| &own.session).ok_or_else(|| Problem::new(&WORDS, "notConnected"))
    }

    pub fn discord(&self) -> Result<&std::sync::Arc<Discord>> {
        match self.session()? {
            Session::Discord(own) => Ok(own),
            _ => Err(Problem::new(&WORDS, "notConnected")),
        }
    }

    /// Why it isn't online, as its card says it.
    pub fn trouble(&self, platform: Platform, lang: &str) -> Option<String> {
        self.trouble.as_ref().map(|own| say_trouble(platform, own, lang))
    }

    /// In milliseconds.
    pub fn uptime(&self) -> u64 {
        self.since.map_or(0, |since| now().saturating_sub(since))
    }

    /// It's off, for whatever reason.
    fn leave(&mut self) {
        self.standing = Standing::Offline;
        self.since = None;
        self.used = 0;
        self.places.clear();
    }
}

/// One that's kept once it has logged in.
pub struct Adding {
    bot: Bot,
    token: String,
    who: Who,
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

fn say_trouble(platform: Platform, Trouble { why, again }: &Trouble, lang: &str) -> String {
    let (Some(again), Some(error)) = (again, why.named("error").filter(|_| why.key == "platforms.unreachable")) else { return why.say(lang) };
    let seconds = again.as_secs();
    let (key, count) = if seconds < 60 { ("inSeconds", seconds) } else { ("inMinutes", seconds.div_ceil(60)) };
    let when = WORDS.get(lang, &format!("errors.life.{key}"), &[("count", &count)]);
    let mut detail: String = error.chars().take(1).flat_map(char::to_uppercase).chain(error.chars().skip(1)).collect();
    if !detail.ends_with(['.', '!', '?']) {
        detail.push('.');
    }
    WORDS.get(lang, "errors.life.unreachableWhy", &[("platform", &platform.name()), ("when", &when), ("detail", &detail)])
}

/// What a platform said, as one.
fn all_of(problems: Vec<Problem>) -> Problem {
    let both = |first, second| problem("life.both").because("first", first).because("second", second);
    problems.into_iter().reduce(both).unwrap_or_else(|| problem("notConnected"))
}

impl BotCreator {
    /// Reads the saved bots, and has those that are on log in.
    pub fn open(&mut self) -> Result<()> {
        match Bots::load(&Panel::settings(), &self.all.lang) {
            Ok(bots) => (self.bots, self.unreadable) = (bots, None),
            Err(why) => {
                eprintln!("the saved bots can't be read: {why}");
                self.unreadable = Some(why.clone());
                return Err(why);
            }
        }
        let strays: Vec<String> = self.panel.secrets().into_iter().flat_map(|own| own.keys()).filter(|own| is_stray(own, &self.bots.list)).cloned().collect();
        strays.iter().for_each(|own| self.panel.keep_secret(own, None));
        for bot in self.bots.list.clone() {
            self.live.insert(bot.id.clone(), Live::default());
            if bot.enabled {
                self.start(&bot.id);
            }
        }
        Ok(())
    }

    fn readable(&self) -> Result<()> {
        match &self.unreadable {
            Some(why) => Err(problem("life.unreadable").because("error", why.clone())),
            None => Ok(()),
        }
    }

    pub fn bot(&self, id: &str) -> Result<&Bot> {
        let none = || problem(if is_id(id) { "life.botDeleted" } else { "life.pickBot" });
        self.bots.get(id).ok_or_else(none)
    }

    /// How a bot that's there does.
    pub fn live(&self, id: &str) -> &Live {
        &self.live[id]
    }

    fn save(&self) -> Result<()> {
        self.bots.save(&Panel::settings())
    }

    /// Changes the list and saves it, or leaves it as it was.
    fn edit<T>(&mut self, change: impl FnOnce(&mut Vec<Bot>) -> Result<T>) -> Result<T> {
        self.readable()?;
        let before = self.bots.list.clone();
        let went = change(&mut self.bots.list).and_then(|done| self.save().map(|()| done));
        if went.is_err() {
            self.bots.list = before;
        }
        went
    }

    fn edit_bot<T>(&mut self, id: &str, change: impl FnOnce(&mut Bot) -> Result<T>) -> Result<T> {
        self.bot(id)?;
        self.edit(|list| change(list.iter_mut().find(|own| own.id == id).expect("it was found")))
    }

    fn root(&self, platform: Platform) -> String {
        self.panel.endpoints().get(platform.id()).cloned().unwrap_or_default()
    }

    fn token(&self, id: &str) -> Result<Option<String>> {
        let secrets = self.panel.secrets().map_err(|error| problem("life.tokenUnreadable").with("error", error))?;
        Ok(secrets.get(&token_name(id)).cloned())
    }

    /// Logs a saved bot in, also when it already is.
    fn start(&mut self, id: &str) {
        let Some(platform) = self.bots.get(id).map(|own| own.platform) else { return };
        let began = match self.token(id) {
            Ok(Some(token)) => self.begin(id, platform, &token),
            Ok(None) => Err(problem("life.noTokenSaved")),
            Err(why) => Err(why),
        };
        if let Err(why) = began {
            self.end(id);
            self.live.entry(id.into()).or_default().trouble = Some(Trouble { why, again: None });
        }
    }

    fn begin(&mut self, id: &str, platform: Platform, token: &str) -> Result<()> {
        self.end(id);
        self.lives += 1;
        let tells = Tells::new(id, self.lives, self.tell.clone());
        let session = Session::new(platform, &self.root(platform), token, tells)?;
        let live = self.live.entry(id.into()).or_default();
        live.number = self.lives;
        live.trouble = None;
        live.standing = Standing::Connecting;
        live.life = Some(Life::start(session, live.before.take()));
        Ok(())
    }

    fn end(&mut self, id: &str) {
        let Some(live) = self.live.get_mut(id) else { return };
        live.leave();
        live.trouble = None;
        live.number = 0;
        if let Some(life) = live.life.take() {
            live.before = Some(life.end());
        }
    }

    /// Ends all of them, and waits until their platforms know.
    pub async fn end_all(&mut self) {
        for live in std::mem::take(&mut self.live).into_values() {
            if let Some(ending) = live.life.map(Life::end).or(live.before) {
                // quiet: their platforms notice by themselves when they're gone
                let _ = timeout(life::GOODBYE, ending).await;
            }
        }
    }

    /// Does this, and what comes after it once it's done.
    pub fn later<T: Send + 'static>(&mut self, work: impl Future<Output = T> + Send + 'static, next: impl FnOnce(&mut Self, T) + Send + 'static) {
        self.work.spawn(async move {
            let done = work.await;
            Box::new(move |own: &mut Self| next(own, done)) as crate::Next
        });
    }

    /// Tells whoever wanted something how that went.
    pub fn went(&mut self, who: Who, went: Result<Value>) {
        // How it is now is said first
        self.settle();
        match who {
            Who::Flow(reply, lang) => reply.answer(went.map_err(|why| why.say(&lang))),
            Who::Page(asker) => {
                let went = went.map_err(|why| why.say(&self.all.lang));
                if let Some((view, then, said)) = self.all.did(&self.panel, asker, went) {
                    self.done(view, then, said);
                }
            }
        }
    }

    /// The same when a page has more to say about why it can't be.
    fn refuse(&mut self, who: Who, why: Problem) {
        match who {
            Who::Flow(..) => self.went(who, Err(why)),
            Who::Page(_) => {
                let refused = why.say(&self.all.lang);
                self.went(who, Ok(json!(Refusal { refused })));
            }
        }
    }

    pub fn change(&mut self, who: Who, change: Change) {
        let went = match change {
            Change::Add { bot, platform, token } => return self.add(who, bot, platform, token.0),
            Change::ReplaceToken { bot, token } => return self.replace_token(who, bot, token.0),
            Change::Delete { bot, anyway } => return self.delete(who, bot, anyway),
            Change::AddCommand { bot, command } => return self.add_command(who, bot, command),
            Change::RemoveCommand { bot, id } => return self.remove_command(who, bot, &id),
            Change::Send { bot, channel, content } => match self.bot(&bot).and_then(|own| self.live(&own.id).session().cloned()) {
                Ok(session) => {
                    let sent = async move { session.send(&channel, &content).await };
                    return self.later(sent, |own, went| own.went(who, went.map(Value::from)));
                }
                Err(why) => Err(why),
            },
            Change::SetEnabled { bot, on } => self.set_enabled(&bot, on),
            Change::Restart { bot } => self.restart(&bot),
            Change::ReadAgain if self.unreadable.is_none() => Ok(()),
            Change::ReadAgain => self.open(),
        };
        self.went(who, went.map(|()| Value::Null));
    }

    fn add(&mut self, who: Who, id: String, platform: Platform, token: String) {
        let checked = || {
            self.readable()?;
            if !is_id(&id) || self.live.contains_key(&id) {
                return Err(problem("life.alreadyAdded"));
            }
            let application_id = platform.bot_of(&token).ok_or_else(|| problem("life.notBotToken").with("platform", platform.name()))?;
            let is_twin = |own: &&Bot| own.platform == platform && own.application_id == application_id;
            if let Some(twin) = self.bots.list.iter().find(is_twin) {
                return Err(problem("life.twin").with("name", &twin.name));
            }
            if self.adding.values().map(|own| &own.bot).any(|own| is_twin(&own)) {
                return Err(problem("life.twin").because("name", problem("life.anotherBeingAdded")));
            }
            if self.bots.list.len() + self.adding.len() >= MOST_BOTS {
                return Err(problem("life.tooMany").with("max", MOST_BOTS));
            }
            Ok(application_id)
        };
        let began = checked().and_then(|application_id| self.begin(&id, platform, &token).map(|()| application_id));
        match began {
            Ok(application_id) => {
                let name = platform.bot_name(&self.all.lang);
                let bot = Bot { id: id.clone(), platform, name, avatar: String::new(), application_id, enabled: true, commands: Vec::new(), created_at: now() };
                self.adding.insert(id, Adding { bot, token, who });
            }
            Err(why) => self.refuse(who, why),
        }
    }

    /// One that's being added couldn't log in, or can't be kept.
    fn forget(&mut self, id: &str, why: Problem) {
        self.end(id);
        self.live.remove(id);
        if let Some(Adding { who, .. }) = self.adding.remove(id) {
            self.refuse(who, why);
        }
    }

    /// One that's being added has logged in.
    fn keep(&mut self, id: &str) {
        let Some(Adding { bot, token, who }) = self.adding.remove(id) else { return };
        match self.edit(|list| {
            list.push(bot.clone());
            Ok(())
        }) {
            Ok(()) => {
                self.panel.keep_secret(&token_name(id), Some(&token));
                self.blocks.changed_offer(|lang| offer(&self.bots.list, lang));
                self.blocks.happened("", "bot-added", &json!({ "bot": id }));
                self.blocks.changed("", "bots");
                self.went(who, Ok(id.into()));
            }
            Err(why) => {
                self.adding.insert(id.into(), Adding { bot, token, who });
                self.forget(id, why);
            }
        }
    }

    fn set_enabled(&mut self, id: &str, on: bool) -> Result<()> {
        if self.bot(id)?.enabled == on {
            return Ok(());
        }
        self.edit_bot(id, |own| {
            own.enabled = on;
            Ok(())
        })?;
        if on {
            self.start(id)
        } else {
            self.end(id)
        }
        Ok(())
    }

    /// Turns it on, or has it log in again when it already is on.
    pub fn connect(&mut self, id: &str) -> Result<()> {
        if self.bot(id)?.enabled { self.restart(id) } else { self.set_enabled(id, true) }
    }

    fn restart(&mut self, id: &str) -> Result<()> {
        let bot = self.bot(id)?;
        if !bot.enabled {
            return Err(problem("life.isOff").with("name", &bot.name));
        }
        self.start(id);
        Ok(())
    }

    fn replace_token(&mut self, who: Who, id: String, token: String) {
        let checked = || {
            self.readable()?;
            let bot = self.bot(&id)?;
            let named = bot.platform.bot_of(&token).ok_or_else(|| problem("life.notBotToken").with("platform", bot.platform.name()))?;
            // Another bot's would quietly turn this one into that
            if !bot.application_id.is_empty() && bot.application_id != named { Err(problem("life.differentBot")) } else { Ok(bot.platform) }
        };
        let platform = match checked() {
            Ok(platform) => platform,
            Err(why) => return self.refuse(who, why),
        };
        let (root, given) = (self.root(platform), token.clone());
        let asked = async move { life::check(platform, &root, &given).await };
        self.later(asked, move |own, went| {
            let kept = went.map_err(|why| problem("life.refusedNewToken").with("platform", platform.name()).because("error", why)).and_then(|whose| {
                // It may have been deleted meanwhile
                let bot = own.bot(&id)?;
                if !bot.application_id.is_empty() && bot.application_id != whose { Err(problem("life.differentBot")) } else { Ok(bot.enabled) }
            });
            match kept {
                Ok(enabled) => {
                    own.panel.keep_secret(&token_name(&id), Some(&token));
                    if enabled {
                        own.start(&id)
                    } else {
                        own.end(&id)
                    }
                    own.went(who, Ok(Value::Null));
                }
                Err(why) => own.refuse(who, why),
            }
        });
    }

    fn delete(&mut self, who: Who, id: String, anyway: bool) {
        let bot = match self.readable().and_then(|()| self.bot(&id)) {
            Ok(bot) => bot,
            Err(why) => return self.went(who, Err(why)),
        };
        let token = match self.token(&id) {
            // Without one there's nothing left to reach its platform with
            Ok(Some(token)) if !anyway => token,
            Err(why) if !anyway => return self.went(who, Err(why)),
            _ => return self.remove(who, &id),
        };
        let (platform, root) = (bot.platform, self.root(bot.platform));
        let scopes: Vec<String> = bot.commands.iter().map(|own| own.scope.clone()).collect();
        let cleared = async move { life::set_commands(platform, &root, &token, &[], &scopes).await };
        self.later(cleared, move |own, went| match went {
            Ok(()) => own.remove(who, &id),
            Err(why) => own.refuse(who, problem("life.keptBecauseRefused").because("refused", all_of(why))),
        });
    }

    fn remove(&mut self, who: Who, id: &str) {
        let name = self.bots.get(id).map(|own| own.name.clone()).unwrap_or_default();
        let went = self.bot(id).map(|_| ()).and_then(|()| {
            let gone = self.edit(|list| {
                list.retain(|own| own.id != id);
                Ok(())
            });
            gone.map_err(|why| problem("life.cantSaveList").because("error", why))
        });
        if went.is_ok() {
            self.end(id);
            self.live.remove(id);
            self.panel.keep_secret(&token_name(id), None);
            self.panel.reports().fixed(id);
            self.blocks.changed_offer(|lang| offer(&self.bots.list, lang));
            self.blocks.happened("", "bot-deleted", &json!({ "name": name }));
            self.blocks.changed("", "bots");
        }
        self.went(who, went.map(|()| Value::Null));
    }

    fn add_command(&mut self, who: Who, id: String, command: Command) {
        let added = self.edit_bot(&id, |own| commands::add(&mut own.commands, command, own.platform));
        let command = match added {
            Ok(command) => command,
            Err(why) => return self.went(who, Err(why)),
        };
        let done = blocks::command_value(&id, &command);
        self.tell_of(who, &id, &command, Vec::new(), done);
    }

    fn remove_command(&mut self, who: Who, id: String, command: &str) {
        let removed = self.edit_bot(&id, |own| {
            let at = own.commands.iter().position(|own| own.id == command).ok_or_else(|| problem("command.notStored").with("id", command))?;
            Ok((own.commands.remove(at), own.platform, own.commands.clone()))
        });
        let (command, platform, commands) = match removed {
            Ok(removed) => removed,
            Err(why) => return self.went(who, Err(why)),
        };
        let without = vec![command.scope.clone()];
        if self.live(&id).session().is_ok() {
            return self.tell_of(who, &id, &command, without, Value::Null);
        }
        let token = self.token(&id).and_then(|own| own.ok_or_else(|| problem("command.noToken")));
        let root = self.root(platform);
        let told = async move { life::set_commands(platform, &root, &token?, &commands, &without).await.map_err(all_of) };
        self.later(told, move |own, went| match went {
            Ok(()) => own.went(who, Ok(Value::Null)),
            // Its page doesn't say this while it's off
            Err(why) => own.refuse(who, problem("command.staysOn").because("error", why).with("name", command.name).with("platform", platform.name())),
        });
    }

    /// Has a bot's platform know about this one. A page says by itself what that thinks of it.
    fn tell_of(&mut self, who: Who, id: &str, command: &Command, without: Vec<String>, done: Value) {
        if let Who::Page(_) = who {
            self.went(who, Ok(done));
            return self.tell_platform(id, without, |_, _| {});
        }
        let what = format!("/{}", command.name);
        self.tell_platform(id, without, move |own, went| {
            let saved = |why| problem("life.isSavedButItsPlatform").with("what", what).because("syncError", all_of(why));
            own.went(who, went.map(|()| done).map_err(saved));
        });
    }

    /// Has a bot's platform know its commands, if it's online.
    fn tell_platform(&mut self, id: &str, without: Vec<String>, then: impl FnOnce(&mut Self, Result<(), Vec<Problem>>) + Send + 'static) {
        let (Some(bot), Some(live)) = (self.bots.get(id), self.live.get_mut(id)) else { return };
        let Ok(session) = live.session().cloned() else { return then(self, Ok(())) };
        let (id, commands) = (bot.id.clone(), bot.commands.clone());
        live.asked += 1;
        let number = live.asked;
        self.later(async move { session.set_commands(&commands, &without).await }, move |own, went| {
            if let Some(live) = own.live.get_mut(&id).filter(|live| live.asked == number) {
                live.commands_trouble = went.as_ref().err().cloned().unwrap_or_default();
            }
            then(own, went);
        });
    }

    /// Looks for members, unless that's been done for this.
    fn find_members(&mut self, look: &Look, id: &str, server: &str, name: &str) -> Members {
        match self.searches.get(look) {
            Some(Some(Ok(found))) => {
                let mut found = found.clone();
                for member in &mut found {
                    pictures::want(&mut self.pictures, &member.picture);
                    member.picture = self.pictures.of(&member.picture);
                }
                return Members { found: Some(found), trouble: None };
            }
            Some(Some(Err(why))) => return Members { found: None, trouble: Some(why.say(&self.all.lang)) },
            Some(None) => return Members::default(),
            None => {}
        }
        self.searches.insert(look.clone(), None);
        let (discord, server, name) = (self.live(id).discord().cloned(), server.to_string(), name.trim().to_string());
        let search = async move {
            let discord = discord?;
            let found = discord.members(&server, &name, MEMBERS).await?;
            Ok(found.iter().map(|own| member(&discord, own)).collect())
        };
        let look = look.clone();
        self.later(search, move |own, went| {
            // Nobody may be looking anymore
            own.searches.entry(look).and_modify(|own| *own = Some(went));
        });
        Members::default()
    }

    /// A bot told something. Returns whether everyone who shows it has to hear so at once.
    pub fn on_told(&mut self, Told { bot: id, life, news }: Told) -> bool {
        let Some(live) = self.live.get_mut(&id).filter(|own| own.number == life) else { return false };
        match news {
            News::Connecting => live.standing = Standing::Connecting,
            News::Online(me) => {
                let is_new = live.standing != Standing::Online;
                live.standing = Standing::Online;
                live.trouble = None;
                live.tag.clone_from(&me.tag);
                if is_new {
                    live.since = Some(now());
                }
                if let Some(Adding { bot, .. }) = self.adding.get_mut(&id) {
                    (bot.name, bot.avatar, bot.application_id) = (me.name, me.avatar, me.id);
                    self.keep(&id);
                } else {
                    self.note_identity(&id, me);
                }
                if is_new && self.bots.get(&id).is_some() {
                    self.blocks.happened("", "bot-online", &json!({ "bot": id }));
                    self.tell_platform(&id, Vec::new(), |_, _| {});
                }
            }
            News::Offline { why, again, is_new } => {
                eprintln!("{id} isn't online: {why}");
                let was_online = live.standing == Standing::Online;
                live.leave();
                if self.adding.contains_key(&id) {
                    self.forget(&id, why);
                    return true;
                }
                if is_new {
                    let error = why.say(&self.all.lang);
                    if was_online {
                        self.blocks.happened("", "bot-offline", &json!({ "bot": id, "error": error }));
                    }
                    self.blocks.happened("", "bot-connection-failed", &json!({ "bot": id, "error": error }));
                    self.blocks.happened(&id, "connection-failed", &json!({ "error": error }));
                }
                live.trouble = Some(Trouble { why, again });
            }
            News::Places(places) => {
                let ids = |own: &[Place]| own.iter().map(|own| own.id.clone()).collect::<Vec<_>>();
                let (was, is) = (ids(&live.places), ids(&places));
                live.places = places;
                if was != is {
                    self.blocks.changed(&id, "servers");
                }
                if was.len() != is.len() {
                    self.blocks.changed(&id, "server-count");
                }
            }
            News::Heard(recent) => {
                live.recent.push_back(recent);
                if live.recent.len() > RECENT {
                    live.recent.pop_front();
                }
                return false;
            }
            News::Happened(event, values) => {
                self.blocks.happened(&id, event, &values);
                return false;
            }
            News::Used(used) => {
                self.on_used(&id, used);
                return false;
            }
            News::Trouble(why) => {
                let name = self.bots.get(&id).map_or(id.as_str(), |own| &own.name);
                let key: String = why.say("en").chars().take(160).collect();
                self.panel.reports().wrong(&format!("{id}/{key}"), as_is(name), &why);
                return false;
            }
        }
        true
    }

    fn on_used(&mut self, id: &str, used: Used) {
        let (Some(bot), Some(live)) = (self.bots.get(id), self.live.get_mut(id)) else { return };
        live.used += 1;
        let Some(command) = commands::used(&bot.commands, &used.name, used.server.as_deref()) else {
            match live.session() {
                Ok(Session::Discord(own)) => own.let_go(used.values["interaction"].as_str().unwrap_or_default()),
                Ok(Session::Slack(_)) => {}
                // Anyone can write that in Telegram
                _ => return,
            }
            let trouble = problem("life.someoneUsedWhichIsntOne").with("commandName", &used.name);
            return self.panel.reports().wrong(&format!("{id}/{}", used.name), as_is(&bot.name), &trouble);
        };
        live.uses.note(command, now());
        self.blocks.happened(id, &blocks::command_event(command), &blocks::command_values(command, used));
    }

    /// A bot is called like this on its platform, and looks like this.
    fn note_identity(&mut self, id: &str, me: Identity) {
        let known = self.bots.get(id).is_some_and(|own| (&own.name, &own.avatar, &own.application_id) == (&me.name, &me.avatar, &me.id));
        if known || self.bots.get(id).is_none() {
            return;
        }
        let name = me.name.clone();
        let went = self.edit_bot(id, |own| {
            (own.name, own.avatar, own.application_id) = (me.name, me.avatar, me.id);
            Ok(())
        });
        match went {
            Ok(()) => self.panel.reports().fixed(&format!("{id}/saving")),
            Err(why) => self.panel.reports().wrong(&format!("{id}/saving"), as_is(&name), &why),
        }
    }

    /// The oldest first.
    pub fn in_order(&self) -> Vec<&Bot> {
        let mut bots: Vec<&Bot> = self.bots.list.iter().collect();
        bots.sort_by(|a, b| (a.created_at, &a.name).cmp(&(b.created_at, &b.name)));
        bots
    }

    /// This computer's bots, for everyone who shows them.
    pub fn state(&mut self) -> State {
        let lang = self.all.lang.clone();
        let bots = self.in_order();
        let shown = |bot: &&Bot| {
            let live = &self.live[&bot.id];
            Shown {
                id: bot.id.clone(),
                platform: bot.platform,
                name: bot.name.clone(),
                has_picture: !bot.avatar.is_empty(),
                picture: self.pictures.of(&bot.avatar),
                picture_lost: self.pictures.lost(&bot.avatar).is_some(),
                application_id: bot.application_id.clone(),
                enabled: bot.enabled,
                has_token: self.panel.secrets().is_ok_and(|own| own.contains_key(&token_name(&bot.id))),
                standing: live.standing,
                trouble: live.trouble(bot.platform, &lang),
                places: live.places.len(),
                commands: bot.commands.clone(),
                commands_trouble: (!live.commands_trouble.is_empty()).then(|| all_of(live.commands_trouble.clone()).say(&lang)),
            }
        };
        let addresses: Vec<String> = bots.iter().map(|own| own.avatar.clone()).collect();
        let state = State { bots: bots.iter().map(shown).collect(), unreadable: self.unreadable.as_ref().map(|why| why.say(&lang)) };
        addresses.iter().for_each(|own| pictures::want(&mut self.pictures, own));
        state
    }

    /// What there is to know of what someone looks at.
    pub fn seen(&mut self, look: &Look) -> Seen {
        let id = match look {
            Look::Bot { bot } | Look::Server { bot, .. } | Look::Members { bot, .. } => bot,
        };
        if let Look::Members { server, name, .. } = look
            && self.live.contains_key(id)
        {
            return Seen::Members(self.find_members(look, id, server, name));
        }
        let Some(live) = self.live.get(id) else { return Seen::Nothing };
        match look {
            Look::Members { .. } => Seen::Nothing,
            Look::Bot { .. } => {
                let mut places = live.places.clone();
                for place in &mut places {
                    pictures::want(&mut self.pictures, &place.icon);
                    place.icon = self.pictures.of(&place.icon);
                }
                Seen::Bot(Overview {
                    tag: live.tag.clone(),
                    since: live.since,
                    used: live.used,
                    counts: live.session().map(Session::counts).unwrap_or_default(),
                    recent: live.recent.iter().cloned().collect(),
                    places,
                })
            }
            Look::Server { server, .. } => {
                let Some((own, icon)) = live.discord().ok().and_then(|own| own.known_server(server)) else { return Seen::Nothing };
                pictures::want(&mut self.pictures, &icon);
                Seen::Server(server_page(server, own, self.pictures.of(&icon)))
            }
        }
    }

    /// The addresses of the pictures that are still of something.
    pub fn used_pictures(&self) -> HashSet<String> {
        let places = self.live.values().flat_map(|own| own.places.iter().map(|own| own.icon.clone()));
        let found = self.searches.values().flatten().flatten().flatten().map(|own| own.picture.clone());
        self.bots.list.iter().map(|own| own.avatar.clone()).chain(places).chain(found).collect()
    }
}

fn server_page(id: &str, own: discord::Server, icon: String) -> ServerPage {
    let place = Place { id: id.into(), name: own.name, icon, members: own.members, channels: own.channels.len(), roles: own.roles.len() };
    let mut channels: Vec<_> = own.channels.into_values().collect();
    channels.sort_by(|a, b| (a.position, &a.name).cmp(&(b.position, &b.name)));
    let mut roles: Vec<_> = own.roles.into_values().collect();
    roles.sort_by(|a, b| (b.position, &a.name).cmp(&(a.position, &b.name)));
    let channel =
        |own: discord::Channel| Channel { kind: own.kind().into(), name: own.name.unwrap_or_else(|| own.id.clone()), id: own.id, parent: own.parent_id };
    let role = |own: discord::Role| Role { id: own.id, name: own.name, color: own.color, managed: own.managed };
    ServerPage {
        place,
        made: discord::made(id),
        channels: channels.into_iter().take(CHANNELS).map(channel).collect(),
        roles: roles.into_iter().take(ROLES).map(role).collect(),
    }
}

fn member(discord: &Discord, own: &Value) -> Member {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let user = &own["user"];
    let username = text(&user["username"]);
    let name = [&own["nick"], &user["global_name"]].into_iter().find_map(Value::as_str).unwrap_or(&username).to_string();
    Member {
        id: text(&user["id"]),
        name,
        picture: discord.avatar(user),
        joined: own["joined_at"].as_str().and_then(discord::moment),
        is_bot: user["bot"] == true,
        username,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_that_tries_again_says_when() {
        let why = problem("platforms.unreachable").with("platform", "Slack").with("error", "connection refused");
        let trouble = |seconds| Trouble { why: why.clone(), again: Some(Duration::from_secs(seconds)) };
        let say = |seconds, lang| say_trouble(Platform::Slack, &trouble(seconds), lang);
        assert_eq!(say(4, "en"), "Slack couldn't be reached, so Bot Creator tries again in 4 seconds. Connection refused.");
        assert!(say(61, "en").contains("in 2 minutes") && say(60, "fr-CA").contains("dans 1 minute."));
    }
}
