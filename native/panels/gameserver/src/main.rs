//! The Game Server panel: every computer's servers, the same in every window.
mod addons;
mod automation;
mod choosing;
mod console;
mod files;
mod games;
mod images;
mod keeping;
mod list;
mod listing;
mod logs;
mod own;
mod restore;
mod roster;
mod server;
mod setup;
mod versions;
mod window;
mod words;
mod world_files;
mod worlds;

use std::{collections::HashMap, process::ExitCode, sync::LazyLock, time::Duration};

use anyhow::Result;
use paper::{
    FilesOffered, ToastVariant, ViewMessage,
    everywhere::{self, Asked, Asker, Everywhere, News, place_of},
    lang::Strings,
    panel::{Event, Panel},
    strings,
};
use serde_json::Value;
use tokio::{sync::mpsc, time::sleep};

use crate::{
    addons::Library,
    choosing::Choosing,
    images::Images,
    listing::{icon_of, without_codes},
    own::{OfBackups, Own},
    server::CALLED_OFF,
    setup::{Catalog, Draft, Found},
    window::{Act, Art, Dialog, Notice, Page, Tab, Then, Window},
    words::{Change, Deed, Errand, NewIcon, Order, State, To, Who},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// The window it's from, what that offered, the server, and the icon.
type Icon = (u64, String, String, Result<Vec<u8>, String>);

struct GameServer {
    panel: Panel,
    own: Own,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    art: Art,
    catalog: Catalog,
    /// Whoever wants something that isn't done yet, by its ticket.
    asked: HashMap<u64, Asker<Then>>,
    last_ticket: u64,
    /// Hears of the icons that are made for servers.
    icons: mpsc::UnboundedSender<Icon>,
    /// When to find out again what someone looks at.
    due: Option<Duration>,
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
    // As many as this wait here. A server that prints more waits itself
    let (news, mut heard) = mpsc::channel(64);
    let mut panel = Panel::connect().await?;
    let (images, mut looks) = mpsc::unbounded_channel();
    let (heard_of, mut backups) = mpsc::unbounded_channel::<OfBackups>();
    let own = Own::load(&mut panel, news, Images::new(images), heard_of).await?;
    let all = Everywhere::new(&panel, "Game Server", &WORDS);
    let art = Art::new(&mut panel);
    let (found, mut lists) = mpsc::unbounded_channel::<Found>();
    let (made, mut icons) = mpsc::unbounded_channel();
    let mut own = GameServer {
        panel,
        own,
        all,
        icons: made,
        windows: HashMap::new(),
        art,
        catalog: Catalog::new(found),
        asked: HashMap::new(),
        last_ticket: 0,
        due: None,
    };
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
            Some(icon) = icons.recv() => own.on_icon(icon),
            Some(found) = looks.recv() => own.own.on_image(&mut own.panel, found, own.catalog.icons()),
            () = sleep(tick.unwrap_or_default()), if tick.is_some() => {}
        }
        own.settle();
        let answers = own.own.answers();
        if !answers.is_empty() {
            for (ticket, went) in answers {
                if let Some(asker) = own.asked.remove(&ticket) {
                    own.went(asker, went);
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
            News::Event(Event::Opened { view, lang }) => {
                self.own.refresh(&mut self.panel, &lang).await;
                // One that was here before is as it was
                self.windows.entry(view).or_insert_with(|| Window { lang, ..Default::default() });
            }
            News::Event(Event::Closed { view }) => {
                self.windows.remove(&view);
            }
            News::Event(Event::Said { view, message }) => {
                if let ViewMessage::Act { on, value } = *message {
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
            News::Event(_) => {}
        }
    }

    /// Something may be different, so everyone who shows it hears so.
    fn settle(&mut self) {
        for (view, then) in self.all.undone() {
            match (then, self.windows.get_mut(&view)) {
                (Then::Set(id, number), Some(window)) => window.choosing.over(&id, number),
                (Then::CloseDialog | Then::Player(_), Some(window)) => window.waits = false,
                (Then::Added { offer, .. } | Then::Taken(offer), _) => self.let_go(view, Some(offer), true),
                (Then::Files(after), _) => self.let_go(view, after.offer(), true),
                _ => {}
            }
        }
        let due = self.own.go_on(&mut self.panel);
        self.panel.keep_running(self.own.has_work());
        let state = self.own.state(&self.panel);
        self.all.own_is(&self.panel, state);
        for (view, window) in &self.windows {
            self.all.look(&self.panel, *view, window.looks(self.all.computers()));
        }
        let looks = self.all.looks();
        self.due = self.own.watch(&self.panel, &looks).into_iter().chain(due).min();
        for look in looks {
            if let Some(seen) = self.own.seen(&look, self.all.computers()[0].seen(&look).is_some()) {
                self.all.seen_is(&self.panel, look, seen);
            }
        }
        self.own.told();
        let choosing = self.windows.values_mut().filter(|window| window.chooses(self.all.computers()));
        self.catalog.want(&self.panel, choosing.map(|window| (&mut window.draft, window.lang.as_str())));
        self.catalog.icons().for_each(|own| self.own.images.want(own, || Some(server::icon(own.into()))));
        self.art.web = self.catalog.icons().map(|own| (own.into(), self.own.images.of(own))).collect();
        for (view, window) in &mut self.windows {
            window.choose_last_backup(self.all.computers());
            let root = window.draw(self.all.computers(), &self.art, &self.catalog);
            self.panel.show(*view, root);
        }
    }

    /// When a window's clock says something else.
    fn next_tick(&self) -> Option<Duration> {
        self.windows.values().filter_map(|window| window.next_tick(self.all.computers())).chain(self.due).min()
    }

    fn act(&mut self, view: u64, act: Act, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        // Whatever is chosen in a menu closes it
        (window.menu, window.uploads) = (None, false);
        let text = || value.as_str().unwrap_or_default().to_string();
        match act {
            Act::Show(server) => {
                self.catalog.forget_failures();
                window.open(self.all.computers(), server);
            }
            Act::Back => window.page = Page::All,
            Act::New => {
                self.catalog.forget_failures();
                window.draft = Draft::new(self.all.computers(), &window.lang);
                window.page = Page::New;
            }
            Act::Name => window.draft.name = text(),
            Act::Computer => window.draft.computer = text(),
            Act::Software => window.draft.software = text(),
            Act::Version => window.draft.version = text(),
            Act::Early => window.draft.early = value == true,
            Act::SeekPack => window.draft.typed = text(),
            Act::MorePacks => window.draft.more(),
            Act::Pack(project) => window.draft.take(project),
            Act::Again => self.catalog.forget_failures(),
            Act::Create => {
                let Some(choice) = window.draft.chosen(&self.catalog) else { return };
                if let Page::Server(server) = &window.page {
                    let server = server.clone();
                    return self.change(view, &server, "errors.setUp", To::SetUp(choice), Then::Nothing);
                }
                let (server, name, game) = (window.draft.key(), window.draft.name.clone(), window.draft.game.clone());
                self.change(view, &server, "errors.create", To::Create { name, game, choice }, Then::Show(server.clone()));
            }
            Act::Tab => self.go_to(view, Tab::named(&text())),
            Act::GoTo(tab) => self.go_to(view, tab),
            Act::Search => window.roster.search = text(),
            Act::Sort => window.roster.sort = serde_json::from_value(value).unwrap_or_default(),
            Act::Filter(filter) => window.roster.filter = filter,
            Act::Player => (window.roster.open, window.roster.covers) = (Some(text()), true),
            Act::Uncover => window.roster.covers = false,
            Act::Order(server, order) => {
                window.dialog = None;
                self.change(view, &server, order_failed(&order), To::Order(order), Then::Nothing);
            }
            Act::Log => window.log.name = text(),
            Act::FindInLog => window.log.find = text(),
            Act::ReadLogAgain => window.log_reads += 1,
            Act::Find => window.choosing.search = text(),
            Act::Set(server, id) => {
                if let Some((to, then)) = window.set(self.all.computers(), &server, id, value) {
                    self.change(view, &server, "errors.option", to, then);
                }
            }
            Act::SetRule(server, id) => {
                if let Some((to, then)) = window.set_rule(self.all.computers(), &server, id, value) {
                    self.change(view, &server, "errors.rule", to, then);
                }
            }
            Act::UploadMenu => window.uploads = true,
            Act::UploadWorld(server) => {
                if let Ok(offered) = serde_json::from_value(value) {
                    window.upload_world(self.all.computers(), server, offered);
                }
            }
            Act::NewWorldIs(id) => window.new_world_is(self.all.computers(), id, &value),
            Act::MakeWorld => {
                let Some((server, to)) = window.make_world(self.all.computers()) else { return };
                self.change(view, &server, "errors.world.create", to, Then::CloseDialog);
            }
            Act::AddWorld => {
                let Some((server, name, to)) = window.add_world(self.all.computers(), view) else { return };
                let Some(Dialog::AddWorld { offered, .. }) = window.dialog.take() else { return };
                self.change(view, &server, "errors.world.add", to, Then::Added { offer: offered.offer, server: server.clone(), name });
            }
            Act::DownloadWorld(server, name) => {
                window.dialog = None;
                let then = Then::Save(worlds::file_of(&server, &name));
                self.change(view, &server, "errors.world.pack", To::World(Deed::Pack(name)), then);
            }
            Act::UploadAddons(server) => {
                let Ok(what) = serde_json::from_value::<FilesOffered>(value) else { return };
                let (then, computer) = (Then::Taken(what.offer.clone()), self.all.computers()[0].info.id.clone());
                self.change(view, &server, "errors.addon.add", To::Addon(Errand::Add { computer, view, what }), then);
            }
            Act::Library(kind) => {
                let typed = window.library.take().map(|own| own.typed).unwrap_or_default();
                window.library = Some(Library::of(kind, typed));
            }
            Act::LeaveLibrary => window.library = None,
            Act::Seek => {
                if let Some(library) = &mut window.library {
                    library.typed = text();
                }
            }
            Act::MoreOffers => {
                if let Some(library) = &mut window.library {
                    library.more();
                }
            }
            Act::AddonToo(project) => {
                if let Some(Dialog::Addon(shown)) = &mut window.dialog {
                    shown.too.retain(|own| *own != project);
                    shown.too.extend((value == true).then_some(project));
                }
            }
            Act::GetAddon => {
                let Some((server, to)) = window.get_addon(self.all.computers()) else { return };
                window.dialog = None;
                self.change(view, &server, "errors.addon.get", to, Then::Nothing);
            }
            Act::Link => {
                if let Some(Dialog::Link { server, kind, url }) = &window.dialog
                    && !url.trim().is_empty()
                {
                    let (server, errand) = (server.clone(), Errand::Link { kind: kind.clone(), url: url.clone() });
                    self.change(view, &server, "errors.addon.get", To::Addon(errand), Then::CloseDialog);
                }
            }
            Act::Files(act) => self.on_files(view, act, value),
            Act::Allow => {
                if let Some(Dialog::Allow { server, name }) = &window.dialog {
                    let (server, who) = (server.clone(), Who { id: String::new(), name: name.trim().into() });
                    let then = Then::Player(who.name.clone());
                    self.change(view, &server, "errors.allow", To::Order(Order::Allow { who, on: true }), then);
                }
            }
            Act::Send => {
                if let Some(Dialog::Send { server, who, ban, why }) = window.dialog.take() {
                    let order = if ban { Order::Ban { who, why } } else { Order::Kick { who, why } };
                    self.change(view, &server, order_failed(&order), To::Order(order), Then::Nothing);
                }
            }
            Act::Change => {
                if let (Page::Server(server), Some(choice)) = (&window.page, window.draft.chosen(&self.catalog)) {
                    window.dialog = Some(Dialog::Change { server: server.clone(), choice });
                }
            }
            Act::Menu(menu) => window.menu = Some(menu),
            Act::CloseMenu => {}
            Act::CloseDialog => {
                let offer = match window.dialog.take() {
                    Some(Dialog::AddWorld { offered, .. }) => Some(offered.offer),
                    Some(Dialog::TakenFiles { offer, .. }) => offer,
                    _ => None,
                };
                self.let_go(view, offer, true);
            }
            Act::Ask(dialog) => window.dialog = Some(dialog),
            Act::Typed => {
                if let Some(
                    Dialog::Rename { name: typed, .. }
                    | Dialog::Allow { name: typed, .. }
                    | Dialog::Send { why: typed, .. }
                    | Dialog::AddWorld { name: typed, .. }
                    | Dialog::Link { url: typed, .. }
                    | Dialog::NewWorld(worlds::Draft { name: typed, .. }),
                ) = &mut window.dialog
                {
                    *typed = text();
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
                    self.change(view, &server, "errors.message", to, Then::CloseDialog);
                }
            }
            Act::Rename => {
                if let Some(Dialog::Rename { server, name }) = &window.dialog {
                    let (server, name) = (server.clone(), name.clone());
                    self.change(view, &server, "errors.rename", To::Rename(name), Then::CloseDialog);
                }
            }
            Act::Do(server, to) => {
                // Another try at it, or a change after it, begins with what this has it get
                if let (To::Change(choice), Some(game)) = (&to, games::find(&window.draft.game)) {
                    window.draft = Draft::of(game, choice);
                }
                let title = match to {
                    To::Save => "errors.save",
                    To::Command(_) => "errors.command",
                    To::Rename(_) => "errors.rename",
                    To::List { .. } => "errors.noIcon",
                    To::Remove => "errors.remove",
                    To::Create { .. } => "errors.create",
                    To::SetUp(_) => "errors.setUp",
                    To::Change(_) => "errors.change",
                    To::Order(ref order) => order_failed(order),
                    To::Set { .. } => "errors.option",
                    To::World(ref deed) => worlds::failed(deed),
                    To::Addon(ref errand) => addons::failed(errand),
                    To::Files(ref filing) => files::failed(filing),
                    To::Rule { .. } => "errors.rule",
                    To::Restore(_) | To::Adopt { .. } => "errors.restore",
                    To::RemoveBackup(_) => "errors.removeBackup",
                    To::BackUp { .. } | To::StopBackup => "errors.backUp",
                    To::RestartAfterCrash(_) | To::DailyRestart(_) => "errors.automation",
                    To::KeepAt(_) | To::Routine { .. } => "errors.schedule",
                    To::Start { .. } | To::Stop | To::Restart => "errors.start",
                };
                let then = match (&to, &window.dialog) {
                    (To::Restore(_), Some(Dialog::Backup { made, .. })) => Then::Say(Notice::Restored(*made)),
                    (To::RemoveBackup(_), _) => Then::Say(Notice::Deleted),
                    _ => Then::Nothing,
                };
                window.dialog = None;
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
                    Some(To::BackUp { .. }) => return self.back_up(view, server, To::BackUp { place: Some(at) }, true),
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
            Act::Daily(server) => self.change(view, &server, "errors.automation", To::DailyRestart(text().parse().ok()), Then::Nothing),
            Act::FromBackup => {
                (window.draft.of, window.page) = (String::new(), Page::FromBackup);
            }
            Act::Of => window.choose_backed_up(self.all.computers(), text()),
            Act::Which => window.draft.backup = text(),
            Act::Adopt => {
                let Some(at) = window.chosen_backup(self.all.computers()).map(|own| own.at()) else { return };
                let (server, name) = (window.draft.key(), window.draft.name.clone());
                self.change(view, &server, "errors.restore", To::Adopt { name, at }, Then::Show(server.clone()));
            }
            Act::Command(server) => {
                self.change(view, &server, "errors.command", To::Command(text()), Then::Nothing);
            }
        }
    }

    /// Backs a server up, now or from now on. The first time, someone chooses where to.
    fn back_up(&mut self, view: u64, server: String, to: To, chosen: bool) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        window.notice = None;
        if let (To::BackUp { place: Some(at) } | To::Routine { place: Some(at), .. }, false) = (&to, chosen) {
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
    }

    /// Makes the icon here, where the window with the picture is.
    fn pick_icon(&mut self, view: u64, server: String, value: Value) {
        let Some(Window { lang, .. }) = self.windows.get(&view) else { return };
        let listing = window::find(self.all.computers(), &server).and_then(|(_, own)| Window::game(own)?.runs?.listing());
        let offered: Option<FilesOffered> = serde_json::from_value(value).ok();
        let Some((offered, listing)) = offered.zip(listing) else { return };
        let Some(file) = offered.files.first().map(|own| everywhere::offered(&self.all.computers()[0].info.id, view, &own.file)) else { return };
        let making = icon_of(self.panel.fetcher(), file, listing.icon, lang.clone());
        let icons = self.icons.clone();
        tokio::spawn(async move {
            // quiet: fails only when this program is ending
            let _ = icons.send((view, offered.offer, server, making.await));
        });
    }

    fn on_icon(&mut self, (view, offer, server, went): Icon) {
        self.let_go(view, Some(offer), false);
        let Some(window) = self.windows.get(&view) else { return };
        match went {
            Ok(png) => self.change(view, &server, "errors.icon", To::List { message: None, icon: NewIcon::put(&png) }, Then::Nothing),
            Err(message) => {
                let toast = ViewMessage::Toast { title: window.say("errors.icon"), message, variant: ToastVariant::Danger };
                self.panel.say(view, &toast);
            }
        }
    }

    /// Has something done to a server, on its own computer.
    fn change(&mut self, view: u64, server: &str, title: &'static str, to: To, then: Then) {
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
            (Then::Added { offer, server, name }, window) => {
                if let Some(window) = window.filter(|_| !called_off) {
                    window.added = Some((server, name));
                }
                self.let_go(view, Some(offer), called_off);
            }
            (Then::Files(after), _) => self.filed(view, after, said),
            (Then::Taken(offer), _) => self.let_go(view, Some(offer), false),
            (Then::Save(_) | Then::Say(_), _) if called_off => {}
            (Then::Save(file), _) => self.panel.say(view, &ViewMessage::Save { file }),
            // Whoever closed it may have opened another by now
            (Then::CloseDialog, Some(window)) => window.dialog = window.dialog.take().filter(|_| !window.waits),
            (Then::Player(name), Some(window)) => {
                (window.dialog, window.roster.open, window.roster.covers) = (None, Some(name), true);
                window.tab = Tab::Players;
            }
            (Then::Set(id, number), Some(window)) => window.choosing.over(&id, number),
            (Then::Say(notice), Some(window)) => window.notice = Some(notice),
            (Then::Show(server), Some(window)) if window.is_new() => window.open(self.all.computers(), server),
            (Then::Nothing | Then::Show(_), _) | (_, None) => {}
        }
    }
}
