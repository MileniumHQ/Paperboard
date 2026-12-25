//! The Bot Creator panel: every computer's bots for Discord, Telegram and Slack, and what flows do with them.
mod blocks;
mod offer;
mod own;
mod pages;
mod pictures;
mod widgets;
mod window;
mod words;

use std::{
    collections::{HashMap, HashSet},
    process::ExitCode,
    time::{Duration, Instant},
};

use anyhow::Result;
use botcreator::{WORDS, bots::Bots, life::Told};
use paper::{
    Toast, ToastVariant, ViewMessage,
    blocks::Blocks,
    everywhere::{Asked, Everywhere, News, key, place_of},
    images::Images,
    panel::{Event, Panel},
    problem::{self, Problem},
    widget::Shown,
};
use serde_json::Value;
use tokio::{
    sync::mpsc,
    task::JoinSet,
    time::{sleep, sleep_until},
};

use crate::{
    offer::offer,
    own::{Adding, Live, Who},
    pages::{commands::Draft, servers, setup::Setup},
    widgets::Tile,
    window::{Act, Art, Dialog, Page, Then, Window, find, overview},
    words::{Change, Look, Member, Refusal, Standing, State, Token},
};

/// How soon someone sees what happens all the time, such as messages, and what changes with time.
const SOON: Duration = Duration::from_millis(250);
const TICK: Duration = Duration::from_secs(10);

/// What comes after something that took a while.
type Next = Box<dyn FnOnce(&mut BotCreator) + Send>;

struct BotCreator {
    panel: Panel,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    /// On Home, here or on another computer.
    tiles: HashMap<u64, Tile>,
    art: Art,
    blocks: Blocks,
    bots: Bots,
    /// Why they can't be read. Nothing is written over them meanwhile.
    unreadable: Option<Problem>,
    /// Each of them, and those that are being added.
    live: HashMap<String, Live>,
    adding: HashMap<String, Adding>,
    /// How many lives there were.
    lives: u64,
    tell: mpsc::UnboundedSender<Told>,
    work: JoinSet<Next>,
    pictures: Images,
    /// What was found for those who look for members, or nothing yet.
    searches: HashMap<Look, Option<problem::Result<Vec<Member>>>>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    let (tell, mut heard) = mpsc::unbounded_channel();
    let (found, mut looks) = mpsc::unbounded_channel();
    let mut panel = Panel::connect().await?;
    let art = Art::new(&mut panel);
    let mut own = BotCreator {
        all: Everywhere::new(&panel, "Bot Creator", &WORDS),
        panel,
        windows: HashMap::new(),
        tiles: HashMap::new(),
        art,
        blocks: Blocks::default(),
        bots: Bots::default(),
        unreadable: None,
        live: HashMap::new(),
        adding: HashMap::new(),
        lives: 0,
        tell,
        work: JoinSet::new(),
        pictures: Images::new(found),
        searches: HashMap::new(),
    };
    // quiet: every window says why they can't be read
    let _ = own.open();
    own.settle();
    let mut due = None;
    loop {
        let watched = !own.all.looks().is_empty() || !own.tiles.is_empty();
        let changed = tokio::select! {
            event = own.panel.next() => match event {
                Some(event) => own.on_event(event),
                None => break,
            },
            Some(told) = heard.recv() => own.on_told(told),
            Some(next) = own.work.join_next() => {
                next?(&mut own);
                true
            }
            Some(found) = looks.recv() => {
                own.pictures.hear(&mut own.panel, found);
                true
            }
            () = sleep_until(due.unwrap_or_else(Instant::now).into()), if due.is_some() => true,
            () = sleep(TICK), if watched => true,
        };
        if changed {
            due = None;
            own.settle();
        } else if watched && due.is_none() {
            due = Some(Instant::now() + SOON);
        }
    }
    own.end_all().await;
    Ok(())
}

impl BotCreator {
    /// True when windows may have something else to show.
    fn on_event(&mut self, event: Event) -> bool {
        match self.all.hear(&mut self.panel, event) {
            News::Changed | News::State { .. } | News::Event(Event::Shared) => {}
            News::Do { asker, change } => self.change(Who::Page(asker), change),
            News::Done { view, then, said } => self.done(view, then, said),
            News::Event(Event::Opened { view, lang, .. }) => {
                self.windows.entry(view).or_default().lang = lang;
            }
            News::Event(Event::Widget { view, lang, widget }) => drop(self.tiles.insert(view, Tile::new(Shown { lang, ask: widget }))),
            News::Event(Event::Closed { view }) => drop((self.windows.remove(&view), self.tiles.remove(&view))),
            News::Event(Event::Said { view, message }) => {
                if let ViewMessage::Act { on, value } = *message {
                    if self.tiles.contains_key(&view) {
                        match on.read() {
                            Ok(act) => self.act_in_tile(view, &act),
                            Err(error) => eprintln!("not something to do in a widget: {error}"),
                        }
                        return true;
                    }
                    match on.read() {
                        Ok(act) => self.act(view, act, value),
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            News::Event(Event::Blocks(said)) => {
                let (blocks, bots) = (&mut self.blocks, &self.bots.list);
                let Some(call) = blocks.hear(said, |lang| offer(bots, lang)) else { return false };
                self.answer(call);
            }
            News::Event(Event::SecretNotKept { name, why }) => {
                eprintln!("{name} isn't kept: {why}");
                self.windows.keys().for_each(|view| self.all.toast(&self.panel, *view, "errors.life.tokenNotKept", why.clone()));
            }
            _ => return false,
        }
        true
    }

    /// Something may be different, so everyone who shows it hears so.
    fn settle(&mut self) {
        for (view, then, why) in self.all.undone() {
            self.undone(view, then, why);
        }
        let state = self.state();
        if let Some(was) = self.all.own_is(&self.panel, state) {
            self.note_changes(&was);
            self.blocks.changed_offer(|lang| offer(&self.bots.list, lang));
        }
        for (view, window) in &self.windows {
            self.all.look(&self.panel, *view, window.looks(self.all.computers()));
        }
        let looks = self.all.looks();
        self.searches.retain(|look, _| looks.contains(look));
        for look in looks {
            let seen = self.seen(&look);
            self.all.seen_is(&self.panel, look, seen);
        }
        let used: HashSet<String> = self.used_pictures();
        self.pictures.tidy(&mut self.panel, &used);
        self.panel.keep_running(self.bots.list.iter().any(|own| own.enabled));
        self.say_flips();
        for (view, window) in &mut self.windows {
            let root = window.draw(self.all.computers(), &self.art);
            self.panel.show(*view, root);
        }
        let known = &self.all.computers()[0].state;
        for (view, tile) in &mut self.tiles {
            let why = || known.unreadable.clone().unwrap_or_else(|| Problem::new(&WORDS, "life.botDeleted").say(&tile.shown.lang));
            let bot = known.bots.iter().find(|own| own.id == tile.bot()).map(|own| (own, &self.live[&own.id].uses)).ok_or_else(why);
            let root = tile.draw(bot, &self.art);
            self.panel.show(*view, root);
        }
    }

    fn act_in_tile(&mut self, view: u64, act: &widgets::Act) {
        let Some(bot) = self.tiles.get(&view).map(|own| own.bot().to_string()) else { return };
        match act {
            widgets::Act::Open => self.panel.say(view, &ViewMessage::Open { panel: String::new(), at: String::new() }),
            widgets::Act::Connect => {
                let went = self.connect(&bot);
                if let Some(tile) = self.tiles.get_mut(&view) {
                    tile.wanted = Some(went.err().map(|why| why.say(&tile.shown.lang)));
                }
            }
        }
    }

    /// Bots that were turned on and couldn't log in.
    fn say_flips(&mut self) {
        let computers = self.all.computers();
        for (view, window) in &mut self.windows {
            window.flips.retain(|(id, title)| {
                let Some((_, bot)) = find(computers, id).filter(|(_, own)| own.enabled && own.standing != Standing::Online) else { return false };
                let Some(why) = bot.trouble.as_ref().filter(|_| bot.standing == Standing::Offline) else { return true };
                Everywhere::<State, Change, Then>::say_failed(&self.panel, *view, title.clone(), why.clone());
                false
            });
        }
    }

    fn act(&mut self, view: u64, act: Act, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        // Whatever is chosen in a menu closes it
        window.menu = None;
        let text = || value.as_str().unwrap_or_default().to_string();
        let computers = self.all.computers();
        match act {
            Act::Open(bot) => window.open(bot),
            Act::Home => window.page = Page::All,
            Act::Tab => window.tab = serde_json::from_value(value).unwrap_or_default(),
            Act::New => window.ask(Dialog::Platforms),
            Act::Pick(platform) => (window.page, window.dialog) = (Page::Setup(Setup::new(platform)), None),
            Act::Enable(bot) => {
                let Some((_, own)) = find(computers, &bot) else { return };
                let on = value == true;
                let words = match &window.page {
                    Page::Bot(_) => "overview.toggleFailed",
                    _ if on => "home.cameOnlineFailed",
                    _ => "home.wentOfflineFailed",
                };
                let title = WORDS.get(&window.lang, words, &[("name", &own.name)]);
                window.flips.retain(|(other, _)| *other != bot);
                let then = Then::Flipped { bot: bot.clone(), on, title: title.clone() };
                self.ask_for(view, &bot, title, |bot| Change::SetEnabled { bot, on }, then);
            }
            Act::Menu(bot) => window.menu = Some(bot),
            Act::CloseMenu => {}
            Act::Ask(dialog) => window.ask(dialog),
            // What was asked can't be taken back, so the dialog stays for its answer
            Act::CloseDialog if window.waits => {}
            Act::CloseDialog => window.dialog = None,
            Act::ReadAgain(computer) => {
                let title = window.say("computers.readFailed");
                self.ask_for(view, &key(&computer, ""), title, |_| Change::ReadAgain, Then::Nothing);
            }
            Act::Token | Act::AppToken => {
                let own = if let Page::Setup(setup) = &mut window.page { &mut setup.credential } else { &mut window.credential };
                own.error.clear();
                *(if act == Act::Token { &mut own.token } else { &mut own.app }) = text();
            }
            Act::Replace => {
                let Some(Dialog::Replace(id)) = &window.dialog else { return };
                let Some((_, bot)) = find(computers, id).filter(|_| !window.waits) else { return };
                window.credential.asked = true;
                let whose = window.credential.bot(bot.platform);
                if whose.is_none_or(|whose| !bot.application_id.is_empty() && bot.application_id != whose) {
                    return;
                }
                let (id, token) = (id.clone(), Token(window.credential.value(bot.platform)));
                (window.waits, window.credential.error) = (true, String::new());
                self.ask_for(view, &id, String::new(), |bot| Change::ReplaceToken { bot, token }, Then::Replaced);
            }
            Act::Delete => {
                let Some(Dialog::Delete { bot, refused }) = window.dialog.clone().filter(|_| !window.waits) else { return };
                let name = find(computers, &bot).map(|(_, own)| own.name.clone()).unwrap_or_default();
                let title = WORDS.get(&window.lang, "deleteBot.failed", &[("name", &name)]);
                window.waits = true;
                self.ask_for(view, &bot, title, |bot| Change::Delete { bot, anyway: refused }, Then::Deleted);
            }
            Act::Back | Act::On | Act::Leave | Act::RunsOn | Act::SlackName | Act::NeedsName => self.set_up(view, act, text()),
            Act::NewCommand => {
                let Some((computer, bot)) = window.shown(computers) else { return };
                let servers = overview(computer, bot).map(|own| own.places.as_slice()).unwrap_or_default();
                window.draft = Draft::new(bot.platform, servers);
                window.ask(Dialog::NewCommand(key(&computer.info.id, &bot.id)));
            }
            Act::Set(field) => window.draft.set(field, value),
            Act::Touch(field) => window.draft.touch(field),
            Act::AddOption => window.draft.add_option(),
            Act::RemoveOption(id) => window.draft.remove_option(&id),
            Act::MoveOption(id, up) => window.draft.move_option(&id, up),
            Act::Create => {
                let Some(Dialog::NewCommand(id)) = &window.dialog else { return };
                let Some((_, bot)) = find(computers, id).filter(|_| !window.waits) else { return };
                if !window.draft.is_right(bot) {
                    return;
                }
                let (id, command, title) = (id.clone(), window.draft.own.clone(), window.say("commands.createFailed"));
                window.waits = true;
                self.ask_for(view, &id, title, |bot| Change::AddCommand { bot, command }, Then::Created);
            }
            Act::RemoveCommand => {
                let Some(Dialog::RemoveCommand { bot, id, name }) = window.dialog.take() else { return };
                let title = WORDS.get(&window.lang, "commands.deleteFailed", &[("name", &name)]);
                self.ask_for(view, &bot, title, |bot| Change::RemoveCommand { bot, id }, Then::Removed { bot: bot.clone(), name });
            }
            Act::Server(server) => window.visit.open(server),
            Act::LeaveServer => window.visit.server = None,
            // It's as it is now already
            Act::LookAgain => {}
            Act::Seek => window.visit.seek = text(),
            Act::Search => window.visit.search(),
            Act::Channel => window.visit.channel = text(),
            Act::Message => (window.visit.message, window.visit.missing) = (text(), false),
            Act::Send => self.send(view),
            Act::Permission(name) => {
                let mut allowed = window.allowed();
                allowed.retain(|own| *own != name);
                if value == true {
                    allowed.push(name);
                }
                window.permissions = Some(allowed);
            }
        }
    }

    /// Asks the computer that a bot is on for something.
    fn ask_for(&mut self, view: u64, bot: &str, title: String, change: impl FnOnce(String) -> Change, then: Then) {
        let (computer, id) = place_of(bot);
        let Some(place) = self.all.place_of(computer) else { return };
        if let Some((asker, change)) = self.all.ask(&self.panel, place, change(id.into()), Asked { view, title, then }) {
            self.change(Who::Page(asker), change);
        }
    }

    /// Something in the steps to a new bot.
    fn set_up(&mut self, view: u64, act: Act, text: String) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        let Page::Setup(setup) = &mut window.page else { return };
        match act {
            Act::Back => setup.back(),
            Act::Leave if !setup.waits => window.page = Page::All,
            Act::RunsOn => setup.runs_on = text,
            Act::SlackName => setup.slack_name = text,
            Act::NeedsName => setup.name_asked = true,
            Act::On if setup.on() => {
                let Some(computer) = setup.place(self.all.computers()) else { return };
                let bot = match botcreator::commands::new_id() {
                    Ok(bot) => bot,
                    Err(why) => return setup.credential.error = why.say(&window.lang),
                };
                (setup.waits, setup.credential.error) = (true, String::new());
                let (platform, token) = (setup.platform, Token(setup.credential.value(setup.platform)));
                self.ask_for(view, &key(&computer, &bot), String::new(), |bot| Change::Add { bot, platform, token }, Then::Added(computer.clone()));
            }
            _ => {}
        }
    }

    /// Says what was written in a server.
    fn send(&mut self, view: u64) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        let Some((computer, bot)) = window.shown(self.all.computers()) else { return };
        let page = window.visit.server.as_ref().and_then(|own| servers::server_page(computer, bot, own));
        let Some(channel) = page.and_then(|page| window.visit.sends_to(page)).filter(|_| !window.visit.sending) else { return };
        let content = window.visit.message.trim().to_string();
        if content.is_empty() {
            window.visit.missing = true;
            return;
        }
        let (id, title) = (key(&computer.info.id, &bot.id), window.say("servers.sendFailed"));
        let (name, channel) = (channel.name.clone(), channel.id.clone());
        window.visit.sending = true;
        self.ask_for(view, &id, title, |bot| Change::Send { bot, channel, content }, Then::Sent(name));
    }

    /// Something that a window wanted is done, or refused for a reason that it has a place for.
    fn done(&mut self, view: u64, then: Then, said: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        let id = said.as_str().unwrap_or_default().to_string();
        let refused = serde_json::from_value::<Refusal>(said).ok().map(|own| own.refused);
        match (then, refused) {
            (then @ (Then::Added(_) | Then::Replaced), Some(why)) => self.undone(view, then, why),
            (Then::Added(computer), None) => window.open(key(&computer, &id)),
            (Then::Replaced | Then::Deleted | Then::Created, None) => window.dialog = None,
            (Then::Deleted, Some(_)) => {
                window.waits = false;
                if let Some(Dialog::Delete { refused, .. }) = &mut window.dialog {
                    *refused = true;
                }
            }
            (Then::Flipped { bot, on: true, title }, _) => window.flips.push((bot, title)),
            (Then::Removed { .. }, None) => {}
            (Then::Removed { bot, name }, Some(why)) => {
                let platform = find(self.all.computers(), &bot).map(|(_, own)| own.platform).unwrap_or_default();
                let title = WORDS.get(&window.lang, "commands.stillOn", &[("name", &name), ("platform", &platform.name())]);
                Everywhere::<State, Change, Then>::say_failed(&self.panel, view, title, why);
            }
            (Then::Sent(channel), _) => {
                window.visit.sending = false;
                let (title, message) = (window.say("servers.sent"), WORDS.get(&window.lang, "servers.postedTo", &[("channel", &channel)]));
                self.panel.say(view, &ViewMessage::Toast(Toast { title, message, variant: ToastVariant::Success, ..Default::default() }));
            }
            (Then::Nothing | Then::Flipped { .. } | Then::Created, _) => {}
        }
    }

    /// It couldn't be done. The window has been told why, unless it has a place for that.
    fn undone(&mut self, view: u64, then: Then, why: String) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        match then {
            Then::Added(_) => {
                if let Page::Setup(setup) = &mut window.page {
                    (setup.waits, setup.credential.error) = (false, why);
                }
            }
            Then::Replaced => (window.waits, window.credential.error) = (false, why),
            Then::Deleted | Then::Created => window.waits = false,
            Then::Sent(_) => window.visit.sending = false,
            Then::Nothing | Then::Flipped { .. } | Then::Removed { .. } => {}
        }
    }
}
