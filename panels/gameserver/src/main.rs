//! The Game Server panel: every computer's servers, the same in every window.
mod addons;
mod automation;
mod blocks;
mod catalog;
mod chat;
mod choosing;
mod configs;
mod crossplay;
mod files;
mod games;
mod ground;
mod keeping;
mod levels;
mod list;
mod listing;
mod logs;
mod map;
mod modpacks;
mod mods;
mod offer;
mod older;
mod own;
mod plain;
mod playing;
mod releases;
mod restore;
mod roster;
mod rotation;
mod server;
mod setup;
mod steam;
mod versions;
mod widgets;
mod window;
mod words;
mod world_files;
mod worlds;

use std::{collections::HashMap, env, process::ExitCode, sync::LazyLock, time::Duration};

use anyhow::Result;
use paper::{
    FilesOffered, Toast, ToastVariant, ViewMessage,
    blocks::Blocks,
    everywhere::{self, Asked, Asker, Everywhere, News, place_of},
    files::Fetcher,
    images::Images,
    lang::Strings,
    panel::{Event, Panel},
    strings,
    widget::{self, Shown},
};
use serde_json::Value;
use tokio::{sync::mpsc, time::sleep};

use crate::{
    addons::{Browsing, Doing},
    blocks::Waiting,
    catalog::{Catalog, Found, MANY, SOME},
    choosing::Choosing,
    listing::{icon_of, without_codes},
    map::Looking,
    own::{OfBackups, Own, looking},
    server::CALLED_OFF,
    setup::{At, Draft},
    widgets::{CONSOLE, LINES_SHOWN, Tile},
    window::{Act, Art, Dialog, Notice, Page, Tab, Then, Window},
    words::{Change, Deed, Errand, Given, NewIcon, Order, Staging, State, To, Updated, Who, World},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// What's in a file that someone picked, or why nobody can tell.
enum Opened {
    Icon(Result<Vec<u8>, String>),
    World(Result<World, String>),
}

/// With the view it was picked in, all that was picked there, and the server it's for.
type Picked = (u64, FilesOffered, String, Opened);

struct GameServer {
    panel: Panel,
    own: Own,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    /// On Home, here or on another computer.
    tiles: HashMap<u64, Tile>,
    art: Art,
    catalog: Catalog,
    /// Whoever wants something that isn't done yet, by its ticket.
    asked: HashMap<u64, Asker<Then>>,
    last_ticket: u64,
    blocks: Blocks,
    waiting: Waiting,
    /// Hears of what was in files that someone picked.
    picked: mpsc::UnboundedSender<Picked>,
    /// When to find out again what someone looks at.
    due: Option<Duration>,
}

fn main() -> ExitCode {
    let mut words = env::args().skip(1);
    if words.next().is_some_and(|own| own == linux::COMMAND) {
        return linux::main(words);
    }
    serve()
}

#[tokio::main(flavor = "current_thread")]
async fn serve() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    // As many as this wait here. A server that prints more waits itself
    let (news, mut heard) = mpsc::channel(64);
    let mut panel = Panel::connect().await?;
    let (images, mut looks) = mpsc::unbounded_channel();
    let (heard_of, mut backups) = mpsc::unbounded_channel::<OfBackups>();
    let own = Own::load(&mut panel, news, Images::new(images), heard_of).await?;
    let all = Everywhere::new(&panel, "Game Server", &WORDS);
    let art = Art::new(&mut panel);
    let (found, mut lists) = mpsc::unbounded_channel::<Found>();
    let (opened, mut picked) = mpsc::unbounded_channel();
    let (wishes, mut wished) = mpsc::unbounded_channel();
    let mut own = GameServer {
        panel,
        own,
        all,
        picked: opened,
        windows: HashMap::new(),
        tiles: HashMap::new(),
        art,
        catalog: Catalog::new(found),
        asked: HashMap::new(),
        last_ticket: 0,
        blocks: Blocks::default(),
        waiting: Waiting::new(wishes),
        due: None,
    };
    // Whoever asks first finds the servers too
    own.settle();
    loop {
        let tick = own.next_tick();
        tokio::select! {
            event = own.panel.next() => match event {
                Some(event) => own.on_event(event).await,
                None => break,
            },
            Some(news) = heard.recv() => own.own.on_news(&mut own.panel, news),
            Some(found) = lists.recv() => own.catalog.hear(found),
            Some(heard) = backups.recv() => own.own.hear_backups(heard),
            Some(own_file) = picked.recv() => own.on_picked(own_file),
            Some(wish) = wished.recv() => own.on_wish(wish),
            Some(found) = looks.recv() => own.own.on_image(&mut own.panel, found, own.catalog.icons()),
            () = sleep(tick.unwrap_or_default()), if tick.is_some() => {}
        }
        own.settle();
        let answers = own.own.answers();
        if !answers.is_empty() {
            for (ticket, went) in answers {
                match own.asked.remove(&ticket) {
                    Some(asker) => own.went(asker, went),
                    None => own.waiting.answer(ticket, went),
                }
            }
            own.settle();
        }
    }
    world_files::forget_all();
    // The servers go on, for this panel's next start
    Ok(())
}

/// The key of the words for when this can't be done.
fn order_failed(order: &Order) -> &'static str {
    match order {
        Order::Whitelist(true) => "errors.whitelistOn",
        Order::Whitelist(false) => "errors.whitelistOff",
        Order::Allow { .. } | Order::Operator { .. } => "errors.permission",
        Order::Kick { .. } => "errors.kick",
        Order::Ban { .. } => "errors.ban",
        Order::Pardon(_) => "errors.pardon",
        Order::Kill(_) => "errors.kill",
        Order::Forget(_) => "errors.forget",
    }
}

impl GameServer {
    async fn on_event(&mut self, event: Event) {
        match self.all.hear(&mut self.panel, event) {
            News::Nothing | News::Changed | News::State { .. } | News::Typed { .. } | News::Said { .. } | News::Unwatched { .. } => {}
            News::Do { asker, change } => self.carry_out(asker, change),
            News::Done { view, then, said } => self.done(view, then, &said),
            News::Event(Event::Opened { view, lang, .. }) => {
                self.own.refresh(&mut self.panel, &lang).await;
                // One that was here before is as it was, but for its language
                self.windows.entry(view).or_default().lang = lang;
            }
            News::Event(Event::Closed { view }) => {
                self.windows.remove(&view);
                self.tiles.remove(&view);
            }
            News::Event(Event::Widget { view, lang, widget }) => {
                let tile = Tile::new(Shown { lang, ask: widget });
                self.own.heed(&mut self.panel, &tile.shown.lang, tile.server()).await;
                self.tiles.insert(view, tile);
            }
            News::Event(Event::Said { view, message }) => {
                if let ViewMessage::Act { on, value } = *message {
                    if self.tiles.contains_key(&view) {
                        match on.read() {
                            Ok(act) => self.act_in_tile(view, &act).await,
                            Err(error) => eprintln!("not something to do in a widget: {error}"),
                        }
                        return;
                    }
                    match on.read() {
                        Ok(act) => self.act(view, act, value),
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            News::Fetch { by, file, from, upto, lang } => {
                let source = self.own.source(&file, from, upto, lang);
                self.all.serve(&self.panel, by, source);
            }
            News::Event(Event::Blocks(said)) => self.on_blocks(said).await,
            News::Event(Event::SecretNotKept { name, why }) => {
                eprintln!("{name} isn't kept: {why}");
                self.windows.keys().for_each(|view| self.all.toast(&self.panel, *view, "errors.option", why.clone()));
            }
            News::Event(_) => {}
        }
    }

    /// Sets up what's shown where there's nothing to choose, once it's known what that is.
    fn set_up_shown(&mut self) {
        let all = self.windows.iter_mut();
        let all: Vec<_> = all.filter_map(|(view, window)| Some((*view, window.sets_up(self.all.computers(), &self.catalog)?))).collect();
        for (view, (server, to)) in all {
            self.change(view, &server, "errors.setUp", to, Then::SetUp);
        }
    }

    /// Something may be different, so everyone who shows it hears so.
    fn settle(&mut self) {
        self.set_up_shown();
        for (view, then, why) in self.all.undone() {
            match (then, self.windows.get_mut(&view)) {
                // Unless something else is being written by now
                (Then::Spoken(words), Some(window)) if window.writing.words.is_empty() => window.writing.words = words,
                (Then::Set(id, number), Some(window)) => window.choosing.over(&id, number),
                (own, Some(window)) if own.closes() => window.waits = false,
                (Then::Joined(_), Some(window)) => window.waits = false,
                (Then::SetUp, Some(window)) if !window.has_one_choice(self.all.computers()) => window.draft.at = At::Version,
                (Then::Switching, Some(window)) => drop(window.dialog.take_if(|own| matches!(own, Dialog::Switching { .. }))),
                (Then::Packed(own), window) => {
                    window.into_iter().for_each(|window| window.not_packed(&why));
                    self.let_go(view, own.offer, Some(String::new()));
                }
                (Then::AddonsUpdated { .. } | Then::Linked | Then::Say(Notice::Reloading(_)), Some(window)) => window.browsing.doing = None,
                (Then::AddonsAdded { offer, .. }, window) => {
                    window.into_iter().for_each(|window| window.browsing.doing = None);
                    self.let_go(view, Some(offer), Some(String::new()));
                }
                (Then::Added(offer), _) => self.let_go(view, Some(offer), Some(String::new())),
                (Then::Files(after), _) => self.let_go(view, after.offer(), Some(why)),
                _ => {}
            }
        }
        let due = self.own.go_on(&mut self.panel);
        self.panel.keep_running(self.own.has_work());
        self.panel.hold_ports(self.own.holds());
        let state = self.own.state(&self.panel);
        self.all.own_is(&self.panel, state);
        self.tell_waiting();
        for (view, window) in &self.windows {
            self.all.look(&self.panel, *view, window.looks(self.all.computers()));
        }
        let here = self.panel.own().id.clone();
        self.tiles.iter().for_each(|(view, tile)| self.all.look(&self.panel, *view, tile.looks(&here)));
        let looks = self.all.looks();
        let wanted = looks.iter().chain(self.waiting.looks()).cloned().collect();
        self.due = self.own.watch(&self.panel, &wanted).into_iter().chain(due).min();
        for look in looks {
            if let Some(seen) = self.own.seen(&look, self.all.computers()[0].seen(&look).is_some()) {
                self.all.seen_is(&self.panel, look, seen);
            }
        }
        self.own.told();
        let queries = self.windows.values().flat_map(|window| window.queries(self.all.computers()).into_iter().map(|own| (own, window.lang.clone())));
        self.catalog.want(&self.panel, queries.chain(self.waiting.queries()));
        self.show_waiting();
        self.catalog.icons().for_each(|own| self.own.images.want(own, || Some(looking(server::icon(own.into()), self.own.lang.clone()))));
        self.art.web = self.catalog.icons().map(|own| (own.into(), self.own.images.of(own))).collect();
        for (view, window) in &mut self.windows {
            let root = window.draw(self.all.computers(), &self.art, &self.catalog);
            self.panel.show(*view, root);
        }
        for (view, tile) in &mut self.tiles {
            let own = (tile.shown.ask.id == CONSOLE).then(|| self.own.find(tile.server())).flatten();
            let lines = own.map(|own| own.console().last(LINES_SHOWN)).unwrap_or_default();
            let root = tile.draw(&self.all.computers()[0], lines);
            self.panel.show(*view, root);
        }
    }

    async fn act_in_tile(&mut self, view: u64, act: &widgets::Act) {
        if let widgets::Act::Open = act {
            return self.panel.say(view, &widget::open());
        }
        let Some(tile) = self.tiles.get_mut(&view) else { return };
        let (lang, server) = (tile.shown.lang.clone(), tile.server().to_string());
        let Some(to) = tile.act(act, &self.all.computers()[0].state.servers) else { return };
        self.own.heed(&mut self.panel, &lang, &server).await;
        self.last_ticket += 1;
        if let Err(error) = self.own.apply(&mut self.panel, Change { server, to }, self.last_ticket) {
            tile.fail(act, format!("{error:#}"));
        }
    }

    /// When a window's clock says something else.
    fn next_tick(&self) -> Option<Duration> {
        self.windows.values().filter_map(|window| window.next_tick(self.all.computers())).chain(self.due).min()
    }

    fn act(&mut self, view: u64, act: Act, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        // Whatever is chosen in a menu closes it
        window.menu = None;
        let text = || value.as_str().unwrap_or_default().to_string();
        match act {
            Act::Show(server) => {
                self.catalog.forget_failures();
                self.open(view, server);
            }
            Act::Back => window.page = Page::All,
            Act::New => window.dialog = Some(Dialog::NewGame),
            Act::Game(game) => (window.draft, window.dialog) = (Draft::new(self.all.computers(), game), Some(Dialog::NewServer)),
            Act::Name => window.draft.name = text(),
            Act::Computer => (window.draft.computer, window.draft.of) = (text(), String::new()),
            // It stays at the version that's chosen, for software that has it too
            Act::Software => window.draft.software = text(),
            Act::Version => window.draft.version = text(),
            Act::Early => window.draft.early = value == true,
            Act::SeekVersion => window.draft.typed = text(),
            Act::Releases => window.draft.releases = value == true,
            Act::Again => self.catalog.forget_failures(),
            Act::Create => {
                let (server, name, game) = (window.draft.key(), window.draft.name.clone(), window.draft.game.clone());
                self.change(view, &server, "errors.create", To::Create { name, game }, Then::Show(server.clone()));
            }
            Act::Next => {
                let Page::Server(server) = &window.page else { return };
                match window.draft.at {
                    At::Software | At::Pack => window.draft.at = At::Version,
                    At::Version => {
                        let Some(choice) = window.draft.chosen(&self.catalog) else { return };
                        window.draft.at = At::Install;
                        let server = server.clone();
                        self.change(view, &server, "errors.setUp", To::SetUp(choice), Then::SetUp);
                    }
                    At::Install if window.asks_what_to_play(self.all.computers()) => window.draft.at = At::Mode,
                    At::Install => {
                        let server = server.clone();
                        self.open(view, server);
                    }
                    At::Mode => (window.draft.at, window.draft.finding) = (At::Level, Default::default()),
                    At::Level => {
                        let (server, map) = (server.clone(), window.draft.map.clone());
                        let staging = Staging::Play { mode: window.draft.mode.clone().filter(|own| !own.is_empty()), map };
                        self.change(view, &server, "levels.finishFailed", To::Levels(staging), Then::Ready);
                    }
                }
            }
            Act::SetUp(server, choice) => {
                window.dialog = None;
                self.change(view, &server, "errors.setUp", To::SetUp(choice), Then::Nothing);
            }
            Act::OtherSetup => window.draft.at = At::Software,
            Act::Before => window.draft.at = if window.draft.at == At::Pack { At::Version } else { At::Mode },
            Act::ToPacks => (window.draft.at, window.browsing) = (At::Pack, Browsing::default()),
            Act::Switch(server, choice) => {
                let Some(to) = window.switch(self.all.computers(), server.clone(), choice) else { return };
                self.change(view, &server, "errors.change", to, Then::Switching);
            }
            Act::UninstallAll(server) => self.change(view, &server, "", To::Addon(Errand::RemoveAll), Then::CloseDialog),
            Act::Tab => self.go_to(view, Tab::named(&text())),
            Act::GoTo(tab) => self.go_to(view, tab),
            // The page says itself why it didn't
            Act::Draw(server) => self.change(view, &server, "", To::Draw, Then::Nothing),
            Act::WipeLearned => {
                if let Some(Dialog::Wipe { learned, .. }) = &mut window.dialog {
                    *learned = value == true;
                }
            }
            Act::Wipe => {
                let Some((server, to)) = window.wipes() else { return };
                let title = window.say(&ground::wipe_failed(window::find(self.all.computers(), &server)));
                window.notice = None;
                self.change_or_say(view, &server, title, to, Then::Wiped);
            }
            Act::Land => window.show_land(text()),
            Act::GoToPlayer => window.go_to_player(self.all.computers(), text()),
            Act::Dismiss => (window.notice, window.map.explained) = (None, true),
            Act::Search => window.roster.search = text(),
            Act::Sort => window.roster.sort = serde_json::from_value(value).unwrap_or_default(),
            Act::Filter(filter) => window.roster.filter = filter,
            Act::Player => (window.roster.open, window.roster.covers) = (Some(text()), true),
            Act::Uncover => window.roster.covers = false,
            Act::Order(server, order) => {
                window.dialog = None;
                self.order(view, &server, order);
            }
            Act::Log => window.log.name = text(),
            Act::FindInLog => window.log.find = text(),
            Act::ReadLogAgain => window.log_reads += 1,
            Act::Find => window.choosing.search = text(),
            Act::PickLevel(_) if window.waits => {}
            Act::PickLevel(picked) => {
                if let Some(Dialog::Level { name, .. }) = &mut window.dialog {
                    *name = picked;
                } else {
                    window.draft.map = picked;
                }
            }
            Act::FindLevel => window.finding().words = text(),
            Act::LevelMode => window.finding().mode = text(),
            Act::Levels(act) => {
                let Some((server, title, staging, then)) = window.arrange(self.all.computers(), act, value) else { return };
                self.change_or_say(view, &server, title, To::Levels(staging), then);
            }
            Act::PlayMode(mode) => window.plays(self.all.computers(), mode),
            Act::ChangeLevel => {
                let Some(Dialog::Level { server, name, .. }) = &window.dialog else { return };
                let levels = window::find(self.all.computers(), server).and_then(|(_, own)| Window::levels_of(own));
                let (Some(levels), server, value) = (levels, server.clone(), name.as_str().into()) else { return };
                self.change(view, &server, "levels.changeFailed", To::Set { option: levels.option().into(), value }, Then::CloseDialog);
            }
            Act::Set(server, id) => {
                if let Some((to, then)) = window.set(self.all.computers(), &server, id, value) {
                    self.change(view, &server, "errors.option", to, then);
                }
            }
            Act::Configure(server, id) => {
                if let Some((to, then)) = window.configure(self.all.computers(), &server, id, &value) {
                    self.change(view, &server, "errors.setting", to, then);
                }
            }
            Act::Mods(server, act) => {
                let Some((title, to, then)) = window.modify(self.all.computers(), view, &server, act, value) else { return };
                self.change_or_say(view, &server, title, to, then);
            }
            Act::Crossplay(server) => {
                if let Some((to, then)) = window.let_in(&value) {
                    self.change(view, &server, "errors.crossplay", to, then);
                }
            }
            Act::SetRule(server, id) => {
                if let Some((to, then)) = window.set_rule(self.all.computers(), &server, id, value) {
                    self.change(view, &server, "errors.rule", to, then);
                }
            }
            Act::UploadWorld(server) => {
                let Ok(offered) = serde_json::from_value::<FilesOffered>(value) else { return };
                match Window::opens_worlds(self.all.computers(), &server) {
                    Some(opens) => self.open_picked(view, server, offered, move |fetcher, file, lang| async move {
                        Opened::World(worlds::opened(fetcher, file, opens, lang).await)
                    }),
                    None => window.upload_world(self.all.computers(), server, offered, None),
                }
            }
            Act::NewWorldIs(id) => window.new_world_is(self.all.computers(), id, &value),
            Act::MakeWorld => {
                let Some((server, to)) = window.make_world(self.all.computers()) else { return };
                self.change(view, &server, "errors.world.create", to, Then::CloseDialog);
            }
            Act::AddWorld => {
                let Some((server, to)) = window.add_world(self.all.computers(), view) else { return };
                let Some(Dialog::AddWorld { offered, .. }) = window.dialog.take() else { return };
                self.change(view, &server, "errors.world.add", to, Then::Added(offered.offer));
            }
            Act::DownloadWorld(server, name) => {
                let then = Then::Save(worlds::file_of(self.all.computers(), &server, &name));
                self.change(view, &server, "errors.world.pack", To::World(Deed::Pack(name)), then);
            }
            Act::UploadAddons(server, kind) => {
                let Ok(what) = serde_json::from_value::<FilesOffered>(value) else { return };
                let (then, computer) =
                    (Then::AddonsAdded { offer: what.offer.clone(), server: server.clone(), kind: kind.clone() }, self.all.computers()[0].info.id.clone());
                (window.browsing.doing, window.notice) = (Some(Doing::Uploading), None);
                self.change(view, &server, "", To::Addon(Errand::Add { kind, given: Given::Window { computer, view, what } }), then);
            }
            Act::UpdateAddons(server, kind, file) => {
                window.dialog = None;
                if window.tab != Tab::Addons(kind.clone()) {
                    self.go_to(view, Tab::Addons(kind.clone()));
                }
                let Some(window) = self.windows.get_mut(&view) else { return };
                (window.browsing.doing, window.notice) = (Some(Doing::Updating), None);
                let then = Then::AddonsUpdated { server: server.clone(), kind: kind.clone() };
                self.change(view, &server, "", To::Addon(Errand::Update { kind, file }), then);
            }
            Act::ReloadAddons(server, kind) => {
                let Some(command) = window.reload_of(self.all.computers(), &server, &kind) else { return };
                (window.browsing.doing, window.notice) = (Some(Doing::Reloading), None);
                self.change(view, &server, "addons.failed.reload", To::Command(command.into()), Then::Say(Notice::Reloading(kind)));
            }
            Act::Seek => (window.browsing.typed, window.browsing.many) = (text(), SOME),
            Act::MoreOffers => window.browsing.many = (window.browsing.many + SOME).min(MANY),
            Act::LinkTo => window.browsing.url = text(),
            Act::Link(server, kind) => {
                let url = window.browsing.url.trim().to_string();
                if !url.is_empty() && window.browsing.doing.is_none() {
                    window.browsing.doing = Some(Doing::Linking);
                    self.change(view, &server, "", To::Addon(Errand::Link { kind, url }), Then::Linked);
                }
            }
            Act::Release => match &mut window.dialog {
                Some(Dialog::InstallAddon(own)) => own.release = text(),
                Some(Dialog::Pack(own)) => own.release = text(),
                _ => {}
            },
            Act::AddonToo(project) => {
                if let Some(Dialog::InstallAddon(own)) = &mut window.dialog {
                    own.too.retain(|own| *own != project);
                    own.too.extend((value == true).then_some(project));
                }
            }
            Act::GetAddon => {
                let Some((server, to)) = window.get_addon(self.all.computers()) else { return };
                let kind = if let Some(Dialog::InstallAddon(own)) = &window.dialog { own.shown.kind.clone() } else { String::new() };
                self.change(view, &server.clone(), "", to, Then::AddonsGot { server, kind });
            }
            Act::RemoveAddon => {
                let Some((server, to)) = window.remove_addon(self.all.computers()) else { return };
                self.change(view, &server, "", to, Then::CloseDialog);
            }
            Act::RemoveStranded(file) => {
                let Some(Dialog::Updates { server, kind, updated }) = &window.dialog else { return };
                let files: Vec<String> = file.map_or_else(|| updated.stranded.iter().map(|(file, ..)| file.clone()).collect(), |file| vec![file]);
                let (server, errand) = (server.clone(), Errand::Remove { kind: kind.clone(), files: files.clone() });
                self.change(view, &server, "", To::Addon(errand), Then::StrandedGone(files));
            }
            Act::ChangePack => {
                if let Some((server, choice)) = window.begins_with(self.all.computers(), &self.catalog) {
                    (window.dialog, window.draft.at) = (None, At::Install);
                    return self.change(view, &server, "errors.setUp", To::SetUp(choice), Then::SetUp);
                }
                let Some((title, new, then)) = window.change_pack(self.all.computers(), &self.catalog, view) else { return };
                self.change(view, &then.server.clone(), title, To::Pack(new), Then::Packed(then));
            }
            Act::UploadPack(server) => {
                if let Ok(offered) = serde_json::from_value(value) {
                    (window.dialog, window.notice) = (Some(Dialog::AddPack { server, offered }), None);
                }
            }
            Act::Files(act) => self.on_files(view, act, value),
            Act::Allow => {
                if let Some(Dialog::Allow { server, name, crosses, wrong }) = &mut window.dialog {
                    let players = window::find(self.all.computers(), server).and_then(|(_, own)| Some(Window::game(own)?.runs?.players()));
                    let naming = Window::naming(self.all.computers(), server).filter(|_| *crosses);
                    // They may have typed what they're called here
                    let typed = naming.map_or(name.trim(), |own| name.trim().strip_prefix(&own.prefix).unwrap_or(name.trim()));
                    let name = naming.map_or_else(|| typed.into(), |own| own.name_of(typed));
                    *wrong = typed.is_empty() || players.is_some_and(|own| if *crosses { !own.is_name(&name) } else { !own.is_account(&name, None) });
                    if *wrong {
                        return;
                    }
                    let (server, who) = (server.clone(), Who { id: String::new(), name });
                    let then = Then::Player(who.name.clone());
                    self.change(view, &server, "errors.allow", To::Order(Order::Allow { who, on: true }), then);
                }
            }
            Act::Edition => {
                if let Some(Dialog::Allow { crosses, wrong, .. }) = &mut window.dialog {
                    (*crosses, *wrong) = (value == window::BEDROCK, false);
                }
            }
            Act::Send => {
                if let Some(Dialog::Send { server, who, ban, why }) = window.dialog.take() {
                    let order = if ban { Order::Ban { who, why } } else { Order::Kick { who, why } };
                    self.order(view, &server, order);
                }
            }
            Act::Change => {
                if let (Page::Server(server), Some(choice)) = (&window.page, window.chosen(self.all.computers(), &self.catalog)) {
                    window.dialog = Some(Dialog::Change { server: server.clone(), choice, back_up: true });
                }
            }
            Act::BackUpFirst => {
                if let Some(Dialog::Change { back_up, .. }) = &mut window.dialog {
                    *back_up = value == true;
                }
            }
            Act::Menu(menu) => window.menu = Some(menu),
            Act::CloseMenu => {}
            Act::CloseDialog => {
                let offer = match window.close_dialog() {
                    Some(Dialog::NewServer) => {
                        window.dialog = Some(Dialog::NewGame);
                        None
                    }
                    Some(Dialog::AddWorld { offered, .. } | Dialog::AddPack { offered, .. }) => Some(offered.offer),
                    Some(Dialog::TakenFiles { offer, .. }) => offer,
                    _ => None,
                };
                self.let_go(view, offer, Some(String::new()));
            }
            Act::Ask(dialog) => window.dialog = Some(dialog),
            Act::Typed => {
                if let Some(
                    Dialog::Rename { name: typed, .. }
                    | Dialog::NameFile { name: typed, .. }
                    | Dialog::Send { why: typed, .. }
                    | Dialog::AddWorld { name: typed, .. }
                    | Dialog::NewWorld(worlds::Draft { name: typed, .. }),
                ) = &mut window.dialog
                {
                    *typed = text();
                }
                if let Some(Dialog::Allow { name, wrong, .. }) = &mut window.dialog {
                    (*name, *wrong) = (text(), false);
                }
                if let Some(Dialog::Message { server, message }) = &mut window.dialog {
                    let runs = window::find(self.all.computers(), server).and_then(|(_, own)| Window::game(own)?.runs);
                    *message = runs.map(|runs| without_codes(runs, text()));
                }
            }
            Act::PickIcon(server) => self.pick_icon(view, server, value),
            Act::Message => {
                if let Some(Dialog::Message { server, message }) = &window.dialog {
                    let (server, to) = (server.clone(), To::List { message: message.clone(), icon: NewIcon::Stay });
                    let own = window::find(self.all.computers(), &server);
                    if own.is_some_and(|(_, own)| window.is_same_message(own, message.as_deref())) {
                        return;
                    }
                    let then = own.map_or(Then::CloseDialog, |(_, own)| window.after_message(own, message.as_deref()));
                    let failed = own.map_or_else(|| window.say("errors.message"), |(_, own)| window.message_failed(own));
                    self.change_or_say(view, &server, failed, to, then);
                }
            }
            Act::Rename => {
                if let Some(Dialog::Rename { server, name }) = &window.dialog {
                    let (server, name) = (server.clone(), name.clone());
                    self.change(view, &server, "errors.rename", To::Rename(name), Then::CloseDialog);
                }
            }
            Act::Do(server, to) => {
                let title = match to {
                    To::Save => "errors.save",
                    To::Free | To::LeaveLocked => "errors.free",
                    To::Survey => "map.unreadable",
                    // These have acts of their own
                    To::Draw | To::Wipe { .. } => "",
                    To::AskFaces => "players.facesLost",
                    To::AskSteam => "errors.askSteam",
                    To::Measure => "server.healthFailed",
                    To::Command(_) => "errors.command",
                    To::Say(_) => "chat.sendFailed",
                    To::Rename(_) => "errors.rename",
                    To::List { .. } => "errors.noIcon",
                    To::Remove => "errors.remove",
                    To::Create { .. } => "errors.create",
                    To::SetUp(_) => "errors.setUp",
                    To::Change(_) | To::Switch { .. } | To::Pack(_) => "errors.change",
                    To::Order(ref order) => order_failed(order),
                    To::Set { .. } => "errors.option",
                    To::World(ref deed) => worlds::failed(deed),
                    To::Levels(_) => "levels.changeCycleFailed",
                    To::Addon(_) => "",
                    To::Mods(_) => "errors.option",
                    To::Files(ref filing) => files::failed(filing),
                    To::Configure { .. } => "errors.setting",
                    To::Rule { .. } => "errors.rule",
                    To::Restore(_) | To::Adopt { .. } => "errors.restore",
                    To::RemoveBackup(_) => "errors.removeBackup",
                    To::BackUp { .. } | To::StopBackup => "errors.backUp",
                    To::RestartAfterCrash(_) | To::DailyRestart(_) | To::UpdateItself(_) => "errors.automation",
                    To::KeepAt(_) | To::Routine { .. } => "errors.schedule",
                    To::Start { .. } | To::Agree | To::Stop | To::Stay | To::Restart => "errors.start",
                };
                let then = match (&to, &window.dialog) {
                    (To::Restore(_), Some(Dialog::Backup { made, .. })) => Then::Say(Notice::Restored(*made)),
                    (To::RemoveBackup(_), _) => Then::Say(Notice::Deleted),
                    _ => Then::Nothing,
                };
                // Pictures are looked up again right where they're missing
                window.dialog.take_if(|_| to != To::AskFaces);
                self.change(view, &server, title, to, then);
            }
            Act::BackUp(server) => {
                let Some(to) = window.back_up_now(self.all.computers(), &server) else { return };
                self.back_up(view, server, to, false);
            }
            Act::PickPlace => {
                if let Some(Dialog::KeepAt { at, .. }) = &mut window.dialog {
                    *at = text();
                }
            }
            Act::KeptIn => {
                let Some(Dialog::KeepAt { server, at, then }) = window.dialog.take() else { return };
                match then {
                    Some(To::BackUp { .. }) => return self.back_up(view, server, To::BackUp { place: Some(at), label: None }, true),
                    Some(To::Routine { on, .. }) => return self.back_up(view, server, To::Routine { on, place: Some(at) }, true),
                    _ => {}
                }
                let Some((computer, own)) = window::find(self.all.computers(), &server) else { return };
                let first = Window::place_of(computer, own).1.is_some();
                let name = computer.state.keeps.iter().find(|own| own.id == at).map(|own| own.name.clone()).unwrap_or_default();
                window.notice = None;
                self.change(view, &server, "errors.schedule", To::KeepAt(at), Then::Say(Notice::KeptAt(name, !first)));
            }
            Act::Routine(ref server) | Act::Every(ref server) | Act::Keep(ref server) => {
                let number = text().parse().ok();
                let how = |(hours, keep)| match act {
                    Act::Routine(_) => (value == true).then_some((hours, keep)),
                    Act::Every(_) => Some((number.unwrap_or(hours), keep)),
                    _ => Some((hours, number.unwrap_or(keep))),
                };
                let Some(to) = window.routine(self.all.computers(), server, how) else { return };
                self.back_up(view, server.clone(), to, false);
            }
            Act::AfterCrash(server) => self.change(view, &server, "errors.automation", To::RestartAfterCrash(value == true), Then::Nothing),
            Act::UpdateItself(server) => self.change(view, &server, "errors.automation", To::UpdateItself(value == true), Then::Nothing),
            Act::Daily(server) => self.change(view, &server, "errors.automation", To::DailyRestart(text().parse().ok()), Then::Nothing),
            Act::FromBackup => {
                (window.draft, window.dialog) = (Draft::new(self.all.computers(), String::new()), Some(Dialog::FromBackup));
            }
            Act::Of => window.choose_backed_up(self.all.computers(), text()),
            Act::Which => window.draft.backup = text(),
            Act::Adopt => {
                let Some(at) = window.chosen_backup(self.all.computers()).map(|own| own.at()) else { return };
                let (server, name) = (window.draft.key(), window.draft.name.clone());
                self.change(view, &server, "errors.restore", To::Adopt { name, at }, Then::Adopted);
            }
            Act::Write => window.writing.words = text(),
            Act::Speak(server) => {
                let words = std::mem::take(&mut window.writing.words);
                if words.trim().is_empty() {
                    return;
                }
                window.writing.sent += 1;
                self.change(view, &server, "chat.sendFailed", To::Say(words.clone()), Then::Spoken(words));
            }
            Act::Command(server) => {
                let own = window::find(self.all.computers(), &server).and_then(|(_, own)| Window::game(own)?.runs);
                let (failed, to) = match own {
                    Some(runs) if runs.broadcasts() => ("chat.sendFailed", To::Say(text())),
                    _ => ("errors.command", To::Command(text())),
                };
                self.change(view, &server, failed, to, Then::Nothing);
            }
        }
    }

    /// Backs a server up, now or from now on. The first time, someone chooses where to.
    fn back_up(&mut self, view: u64, server: String, to: To, chosen: bool) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        window.notice = None;
        if let (To::BackUp { place: Some(at), .. } | To::Routine { place: Some(at), .. }, false) = (&to, chosen) {
            window.dialog = Some(Dialog::KeepAt { server, at: at.clone(), then: Some(to) });
            return;
        }
        match to {
            To::BackUp { .. } => self.change(view, &server, "errors.backUp", to, Then::Say(Notice::BackedUp)),
            _ => self.change(view, &server, "errors.schedule", to, Then::Nothing),
        }
    }

    fn go_to(&mut self, view: u64, tab: Tab) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        if tab == Tab::Versions {
            self.catalog.forget_failures();
            window.draft = window.draft_of_shown(self.all.computers()).unwrap_or_default();
        }
        (window.tab, window.choosing) = (tab, Choosing::default());
        (window.browsing, window.notice, window.map) = (Browsing::default(), None, Looking::default());
    }

    /// Makes the icon here, where the window with the picture is.
    fn pick_icon(&mut self, view: u64, server: String, value: Value) {
        let listing = window::find(self.all.computers(), &server).and_then(|(_, own)| Window::game(own)?.runs?.listing()?.icon);
        let offered: Option<FilesOffered> = serde_json::from_value(value).ok();
        let Some((offered, (side, _))) = offered.zip(listing) else { return };
        self.open_picked(view, server, offered, move |fetcher, file, lang| async move { Opened::Icon(icon_of(fetcher, file, side, lang).await) });
    }

    /// Has a look at the first of these.
    fn open_picked<F: Future<Output = Opened> + Send + 'static>(
        &mut self,
        view: u64,
        server: String,
        offered: FilesOffered,
        opens: impl FnOnce(Fetcher, String, String) -> F,
    ) {
        let Some(Window { lang, .. }) = self.windows.get(&view) else { return };
        let Some(file) = offered.files.first().map(|own| everywhere::offered(&self.all.computers()[0].info.id, view, &own.file)) else { return };
        let (opening, picked) = (opens(self.panel.fetcher(), file, lang.clone()), self.picked.clone());
        tokio::spawn(async move {
            // quiet: fails only when this program is ending
            let _ = picked.send((view, offered, server, opening.await));
        });
    }

    fn on_picked(&mut self, (view, offered, server, opened): Picked) {
        let stays = matches!(opened, Opened::World(Ok(_)));
        if !stays {
            self.let_go(view, Some(offered.offer.clone()), None);
        }
        let Some(window) = self.windows.get_mut(&view) else { return };
        let (title, message) = match opened {
            Opened::Icon(Ok(png)) => {
                return self.change(view, &server, "errors.icon", To::List { message: None, icon: NewIcon::put(&png) }, Then::Nothing);
            }
            Opened::World(Ok(world)) => return window.upload_world(self.all.computers(), server, offered, Some(&world)),
            Opened::Icon(Err(why)) => ("errors.icon", why),
            Opened::World(Err(why)) => ("errors.world.upload", why),
        };
        let toast = ViewMessage::Toast(Toast { title: window.say(title), message, variant: ToastVariant::Danger, ..Default::default() });
        self.panel.say(view, &toast);
    }

    /// Shows a server.
    fn open(&mut self, view: u64, server: String) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        window.open(self.all.computers(), server);
    }

    fn order(&mut self, view: u64, server: &str, order: Order) {
        let Some(window) = self.windows.get(&view) else { return };
        let named = window::find(self.all.computers(), server).and_then(|(_, own)| window.order_failed(own, &order));
        let title = named.unwrap_or_else(|| window.say(order_failed(&order)));
        self.change_or_say(view, server, title, To::Order(order), Then::Nothing);
    }

    /// Has something done to a server, on its own computer.
    fn change(&mut self, view: u64, server: &str, title: &'static str, to: To, then: Then) {
        let title = match (self.windows.get(&view), &to) {
            (Some(window), To::Addon(errand)) => window.addon_failed(self.all.computers(), server, errand),
            (Some(window), _) if !title.is_empty() => window.say(title),
            _ => String::new(),
        };
        self.change_or_say(view, server, title, to, then);
    }

    /// `title` is what it says when that didn't work.
    fn change_or_say(&mut self, view: u64, server: &str, title: String, to: To, then: Then) {
        let (computer, id) = place_of(server);
        let Some(place) = self.all.place_of(computer) else { return };
        if let Some(window) = self.windows.get_mut(&view).filter(|_| then.closes()) {
            if window.waits {
                return;
            }
            window.waits = true;
        }
        let change = Change { server: id.into(), to };
        if let Some((asker, change)) = self.all.ask(&self.panel, place, change, Asked { view, title, then }) {
            self.carry_out(asker, change);
        }
    }

    fn carry_out(&mut self, asker: Asker<Then>, change: Change) {
        self.last_ticket += 1;
        match self.own.apply(&mut self.panel, change, self.last_ticket) {
            Ok(false) => drop(self.asked.insert(self.last_ticket, asker)),
            went => {
                // How it is now is said first
                self.settle();
                self.went(asker, went.map(|_| Value::Null).map_err(|error| format!("{error:#}")));
            }
        }
    }

    fn went(&mut self, asker: Asker<Then>, went: Result<Value, String>) {
        if let Some((view, then, said)) = self.all.did(&self.panel, asker, went) {
            self.done(view, then, &said);
        }
    }

    fn done(&mut self, view: u64, then: Then, said: &Value) {
        let called_off = *said == CALLED_OFF;
        match (then, self.windows.get_mut(&view)) {
            (Then::Added(offer), _) => self.let_go(view, Some(offer), called_off.then(String::new)),
            (Then::Packed(own), window) => {
                match window {
                    Some(window) if called_off => window.not_packed(""),
                    Some(window) => window.packed(self.all.computers(), &own),
                    None => {}
                }
                self.let_go(view, own.offer, called_off.then(String::new));
            }
            (Then::Files(after), _) => self.filed(view, after, said),
            (Then::Save(_) | Then::Say(_), _) if called_off => {}
            (Then::Save(file), _) => self.panel.say(view, &ViewMessage::Save { file }),
            // Whoever closed it may have opened another by now
            (Then::CloseDialog, Some(window)) if window.waits => drop(window.close_dialog()),
            (Then::AddonsGot { server, kind }, Some(window)) => {
                if window.waits {
                    window.close_dialog();
                }
                let (computers, names) = (self.all.computers(), serde_json::from_value(said.clone()).unwrap_or_default());
                let addons = window::find(computers, &server).and_then(|(_, own)| Window::addons_of(own));
                // The others are simply there now
                if addons.is_some_and(|(own, _)| own.notes().is_some()) {
                    window.notice = Some(Notice::Added { kind, names, installed: true, running: Window::runs_now(computers, &server) });
                }
            }
            (Then::MessageGone, Some(window)) => {
                if window.waits {
                    window.close_dialog();
                }
                window.notice = Some(Notice::MessageStays);
            }
            (Then::Wiped, Some(window)) => {
                if window.waits {
                    window.close_dialog();
                }
                window.notice = Some(Notice::Wiped { trashed: said["trashed"] == true });
            }
            (Then::Linked, Some(window)) => window.browsing = Browsing { typed: std::mem::take(&mut window.browsing.typed), ..Default::default() },
            (Then::AddonsAdded { offer, server, kind }, window) => {
                if let Some(window) = window {
                    window.browsing.doing = None;
                    let running = Window::runs_now(self.all.computers(), &server);
                    let added = |names| Notice::Added { kind, names, installed: false, running };
                    window.notice = serde_json::from_value(said.clone()).ok().map(added);
                }
                self.let_go(view, Some(offer), None);
            }
            (Then::AddonsUpdated { server, kind }, Some(window)) => {
                window.browsing.doing = None;
                let updated = serde_json::from_value::<Updated>(said.clone()).unwrap_or_default();
                match updated.is_whole() {
                    true => {
                        let running = Window::runs_now(self.all.computers(), &server);
                        window.notice = Some(Notice::Updated { kind, all: updated.all, done: updated.done, running });
                    }
                    // Someone may be about something else by now
                    false if window.dialog.is_some() => {}
                    false => window.dialog = Some(Dialog::Updates { server, kind, updated }),
                }
            }
            (Then::StrandedGone(files), Some(window)) => {
                window.waits = false;
                if let Some(Dialog::Updates { updated, .. }) = &mut window.dialog {
                    updated.stranded.retain(|(file, ..)| !files.contains(file));
                    if updated.is_whole() {
                        window.dialog = None;
                    }
                }
            }
            (Then::Player(name), Some(window)) => {
                (window.dialog, window.roster.open, window.roster.covers) = (None, Some(name), true);
                window.tab = Tab::Players;
            }
            (Then::Set(id, number), Some(window)) => window.choosing.over(&id, number),
            (Then::Joined(title), Some(window)) => window.joined(title),
            (Then::Ready, Some(Window { page: Page::Server(server), .. })) => {
                let server = server.clone();
                self.open(view, server);
            }
            (Then::Say(notice), Some(window)) => {
                window.browsing.doing = None;
                window.notice = Some(notice);
            }
            (Then::Show(server), Some(window)) if window.is_new() => self.open(view, server),
            (Then::Adopted, Some(window)) => window.waits = false,
            // It may be over before anyone heard that it began
            (Then::Switching, Some(window)) => window.switches(),
            (Then::Nothing | Then::CloseDialog | Then::Spoken(_) | Then::Show(_) | Then::SetUp | Then::Ready, _) | (_, None) => {}
        }
    }
}
