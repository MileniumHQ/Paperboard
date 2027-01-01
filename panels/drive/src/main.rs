//! The Drive panel: the files of every computer, the same in every window.
mod adding;
mod asking;
mod blocks;
mod found;
mod guard;
mod guarding;
mod host;
mod kept;
mod own;
mod pages;
mod past;
mod photos;
mod problem;
mod recognize;
mod saved;
mod side;
mod small;
mod versions;
mod watch;
mod widgets;
mod window;
mod words;

use std::{
    cell::Cell,
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    process::ExitCode,
    rc::Rc,
    sync::LazyLock,
    time::SystemTime,
};

use folders::{Brought, Taken, outermost, short, split, sync::Group};
use paper::{
    Action, BackupAt, FileKind, FileNamed, FileRef, FileSort, FileSortKey, FilesOffered, FilesPut, Toast, ToastVariant, ViewMessage,
    blocks::Blocks,
    everywhere::{Asked, Asker, Everywhere, News, keep_places, key, place_of},
    lang::Strings,
    panel::{Event, Panel},
    store, strings,
    widget::{self, Shown},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::{
    adding::Adding,
    blocks::For,
    own::{Own, Ticket},
    photos::{AlbumInfo, Which, setting},
    recognize::{Person, Step},
    window::{Act, Back, Clip, Computer, Dialog, Finding, Liking, Past, Then, Window, find, home_of, place_in, places_synced_by, settled, synced_by},
    words::{Change, FILE, Guarding, Left, State, TRASH, To, WAS, WAS_ZIP, What, ZIP, in_past},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// What the Drives of all computers share: the order of the linked folders.
const ORDER: &str = "placeOrder/order";

struct Drive {
    panel: Panel,
    own: Own,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    /// What Home shows.
    tiles: HashMap<u64, Shown>,
    /// Whoever wants something that isn't done yet, by its ticket.
    asked: HashMap<Ticket, For>,
    blocks: Blocks,
    last_ticket: Ticket,
    /// How many disks were pulled out of each computer, as far as the windows have heard.
    pulled: HashMap<String, u32>,
    /// Who was told what's last known of someone, or whether photos are recognized, when it had missed that: the
    /// computer, the person's ID if it's one, and when it was said.
    told: HashSet<(String, String, u64)>,
    /// How the last window looks that someone changed.
    liking: Liking,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> std::io::Result<()> {
    let (news, mut heard) = mpsc::unbounded_channel();
    let panel = Panel::connect().await?;
    let own = Own::load(&panel, news)?;
    let all = Everywhere::new(&panel, "Drive", &WORDS);
    let liking = store::load(&liking_file()).unwrap_or_else(|error| {
        eprintln!("how Drive looked is forgotten: {error}");
        None
    });
    let mut drive = Drive {
        panel,
        own,
        all,
        windows: HashMap::new(),
        tiles: HashMap::new(),
        asked: HashMap::new(),
        blocks: Blocks::default(),
        last_ticket: 0,
        pulled: HashMap::new(),
        told: HashSet::new(),
        liking: liking.unwrap_or_default(),
    };
    loop {
        tokio::select! {
            event = drive.panel.next() => match event {
                Some(event) => drive.on_event(event),
                None => return Ok(()),
            },
            Some(news) = heard.recv() => {
                if let Some((ticket, went)) = drive.own.on_news(news) {
                    drive.settle();
                    match drive.asked.remove(&ticket) {
                        Some(For::Page(asker)) => {
                            if let Some((view, then, said)) = drive.all.did(&drive.panel, asker, went) {
                                drive.done(view, then, said);
                            }
                        }
                        Some(For::Block(reply, answer)) => reply.answer(answer.of(went, &mut drive.own, ticket)),
                        None => {}
                    }
                }
                for (event, values) in std::mem::take(&mut drive.own.happened) {
                    drive.blocks.happened(event, &values);
                }
            }
        }
        drive.settle();
        // A move that was wanted here isn't done before the other computer let go of it
        let busy = !drive.asked.is_empty();
        drive.all.is_busy(&mut drive.panel, busy);
    }
}

fn read<T: DeserializeOwned + Default>(value: Value) -> T {
    serde_json::from_value(value).unwrap_or_else(|error| {
        eprintln!("not what's sent with that: {error}");
        T::default()
    })
}

fn liking_file() -> PathBuf {
    Panel::data().join("liking.json")
}

fn paths(files: &[FileRef]) -> Vec<String> {
    files.iter().map(|file| file.path.clone()).collect()
}

impl Drive {
    fn on_event(&mut self, event: Event) {
        match self.all.hear(&mut self.panel, event) {
            News::Do { asker, change } => self.carry_out(asker, change),
            News::Done { view, then, said } => self.done(view, then, said),
            News::Fetch { by, file, from, upto, lang } => {
                let computers = self.all.computers();
                let title = (computers.len() > 1).then(|| computers[0].info.name.clone());
                let source = self.own.source(&file, from, upto, lang, title);
                self.all.serve(&self.panel, by, source);
            }
            News::Event(Event::Opened { view, lang, .. }) => {
                // One that was here before is as it was, but for its language
                self.windows.entry(view).or_insert_with(|| Window { liking: self.liking.clone(), ..Default::default() }).lang = lang;
            }
            News::Event(Event::Widget { view, lang, widget }) => {
                self.all.shows(&mut self.panel, view, &lang);
                self.tiles.insert(view, Shown { lang, ask: widget });
            }
            News::Event(Event::Closed { view }) => {
                self.windows.remove(&view);
                self.tiles.remove(&view);
            }
            News::Event(Event::Blocks(said)) => {
                let (places, computers) = (self.own.state().places, self.all.computers().iter().map(|own| own.info.clone()).collect::<Vec<_>>());
                if let Some(call) = self.blocks.hear(said, |lang| blocks::offer(lang, &places, &computers)) {
                    self.answer(call);
                }
            }
            News::Event(Event::NotShared { why, .. }) => {
                for (view, window) in &self.windows {
                    Everywhere::<State, Change, Then>::say_failed(&self.panel, *view, window.say("failed.reorder"), why.clone());
                }
            }
            News::Event(Event::Said { view, message }) if self.tiles.contains_key(&view) => {
                if let ViewMessage::Act { on, value } = *message {
                    match on.read() {
                        Ok(widgets::Act::Open) => self.panel.say(view, &widget::open()),
                        Ok(widgets::Act::Offer) => {
                            let on = Action::new(Act::AskAdd(self.all.computers()[0].info.id.clone()));
                            self.panel.say(view, &ViewMessage::Open { panel: String::new(), at: String::new(), with: Some((on, read(value))) });
                        }
                        Err(error) => eprintln!("not something to do in a widget: {error}"),
                    }
                }
            }
            News::Event(Event::Said { view, message }) if *message == ViewMessage::Left => {
                let Some(window) = self.windows.get_mut(&view) else { return };
                let mut offers = Vec::new();
                window.dialogs.retain(|own| {
                    let Dialog::Add(adding) = own else { return true };
                    offers.push(adding.offered.offer.clone());
                    false
                });
                offers.into_iter().for_each(|offer| let_go(&self.panel, view, offer));
            }
            News::Event(Event::Said { view, message }) => {
                if let ViewMessage::Act { on, value } = *message {
                    match on.read() {
                        Ok(act) => {
                            self.act(view, act, value);
                            self.keep_liking(view);
                        }
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            _ => {}
        }
    }

    /// Something may be different, so everyone who shows it hears so.
    fn settle(&mut self) {
        for (view, then, _) in self.all.undone() {
            self.undone(view, then);
        }
        self.look();
        self.own.watch(|place| ["file-added", "file-changed", "file-removed"].iter().any(|event| self.blocks.heard(event, &json!({ "place": place }))));
        self.all.own_is(&self.panel, self.own.state());
        for (look, seen) in self.own.seen() {
            self.all.seen_is(&self.panel, look, seen);
        }
        let computers = self.all.computers();
        let others = computers[1..].iter().map(|own| own.info.id.clone()).collect();
        self.own.group_is(Group { name: computers[0].info.name.clone(), others });
        self.panel.keep_running(self.own.has_work());
        let computers = self.all.computers();
        for computer in computers.iter().filter(|own| own.away.is_none()) {
            let pulled = &computer.state.pulled;
            let known = self.pulled.insert(computer.info.id.clone(), pulled.count);
            if known.is_none_or(|known| known >= pulled.count) {
                continue;
            }
            for (view, own) in &self.windows {
                let key = if computers.len() > 1 { "places.pulledFrom" } else { "places.pulled" };
                let title = WORDS.get(&own.lang, key, &[("name", &pulled.name), ("computer", &computer.info.name)]);
                let toast =
                    Toast { title, message: own.say("places.pulledNote"), variant: ToastVariant::Warning, icon: "usb_off".into(), ..Default::default() };
                self.panel.say(*view, &ViewMessage::Toast(toast));
            }
        }
        let order = self.order();
        for (view, window) in &mut self.windows {
            window.order.clone_from(&order);
            let root = window.draw(self.all.computers());
            self.panel.show(*view, root);
        }
        for (view, shown) in &self.tiles {
            self.panel.show(*view, widgets::draw(shown, self.all.computers()));
        }
        // What's searched for is read as it's drawn, and what was said of people is known then
        self.look();
        self.catch_up();
    }

    /// Of the linked folders of all computers.
    fn order(&self) -> Vec<String> {
        // quiet: an order that makes no sense is none
        self.panel.shared().get(ORDER).and_then(|order| serde_json::from_value(order.clone()).ok()).unwrap_or_default()
    }

    /// Finds out what's shown in windows and widgets.
    fn look(&mut self) {
        for (view, window) in &self.windows {
            let looks = window.looks(self.all.computers());
            self.all.look(&self.panel, *view, looks);
        }
        for (view, shown) in &self.tiles {
            let looks = widgets::looks(shown, self.all.computers());
            self.all.look(&self.panel, *view, looks);
        }
        self.own.hears(&self.panel, self.all.looks());
    }

    /// Tells the computers that are here what they missed: whether photos are recognized, and who is in them.
    fn catch_up(&mut self) {
        let computers = self.all.computers();
        let here = |id: &str| computers.iter().any(|own| own.info.id == id && own.away.is_none());
        self.told.retain(|own| here(&own.0));
        let Some((view, window)) = self.windows.iter().next() else { return };
        let last = setting(computers);
        let is_behind = |own: &&Computer| own.away.is_none() && own.state.recognition.changed < last.changed;
        let setting = To::Recognize { on: last.on, changed: last.changed };
        let title = window.say(if last.on { "recognize.onFailed" } else { "recognize.offFailed" });
        let to = computers.iter().filter(is_behind).map(|own| (*view, (own.info.id.clone(), String::new(), last.changed), title.clone(), setting.clone()));
        let of_people = |(view, window): (&u64, &Window)| {
            let is_on = |id: &str| computers.iter().any(|own| own.info.id == id && own.away.is_none() && own.state.recognition.on);
            let (view, title) = (*view, window.say("people.saveFailed"));
            let some = window.photos.behind().iter().filter(|own| is_on(&own.0));
            some.map(|(id, own)| (view, (id.clone(), own.id.clone(), own.changed), title.clone(), To::SetPerson(own.clone()))).collect::<Vec<_>>()
        };
        let all: Vec<_> = to.chain(self.windows.iter().flat_map(of_people)).collect();
        for (view, what, title, to) in all {
            if self.told.insert(what.clone()) {
                self.change(view, &what.0, title, to, Then::Nothing);
            }
        }
    }

    fn keep_liking(&mut self, view: u64) {
        let Some(window) = self.windows.get(&view).filter(|own| own.liking != self.liking) else { return };
        self.liking.clone_from(&window.liking);
        if let Err(error) = store::save(&liking_file(), &self.liking) {
            eprintln!("how Drive looks isn't remembered: {error}");
        }
    }

    fn act(&mut self, view: u64, act: Act, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        // What's there by itself leaves the rest as it is
        if let Act::Known(of) = act {
            window.known = (of, read(value));
            return;
        }
        // Whatever is chosen in a menu closes it
        (window.menu, window.year) = (None, None);
        if window.past.is_some() && self.act_in_past(view, &act, &value) {
            return;
        }
        let Some(window) = self.windows.get_mut(&view) else { return };
        // Once they're chosen, what's chosen is up to whoever uses the window
        (window.chosen, window.renaming) = (Vec::new(), false);
        let (place, folder) = (window.liking.place.clone(), window.folder().to_string());
        let (computer, id) = place_of(&place);
        match act {
            Act::Show => {
                (window.liking.place, window.finding, window.past) = (read(value), None, None);
                window.photos.show(window.photos.collections);
            }
            Act::AskLink => window.ask_link(self.all.computers()),
            Act::Go | Act::Up(_) => {
                let to = if let Act::Up(to) = act { to } else { read(value) };
                // Where someone comes from is chosen there
                let rest = folder.strip_prefix(&to).map(|rest| rest.trim_start_matches('/')).and_then(|rest| rest.split('/').next());
                let from = rest.filter(|name| !name.is_empty()).map(|name| folders::join(&to, name));
                window.go(place, to, from.into_iter().collect());
            }
            Act::ShowTrash => (window.liking.place, window.finding) = (TRASH.into(), None),
            Act::Open if window.shows() == TRASH => {
                let Some(file) = first(value) else { return };
                let toast = Toast {
                    title: WORDS.get(&window.lang, "trash.openTitle", &[("name", &short(split(&file.path).1))]),
                    message: window.say("trash.openNote"),
                    icon: "delete".into(),
                    action: Some((window.say("trash.putBack"), Action::new(Act::PutThose(vec![file])))),
                    ..Default::default()
                };
                self.panel.say(view, &ViewMessage::Toast(toast));
            }
            Act::Open => {
                let Some(file) = first(value) else { return };
                let place = place_in(&file.list);
                if file.kind == FileKind::Folder {
                    return window.go(place, file.path, Vec::new());
                }
                let (computer, id) = place_of(&place);
                self.change(view, computer, String::new(), To::Opened { place: id.into(), path: file.path }, Then::Nothing);
            }
            Act::Reveal => {
                if let Some(file) = first(value) {
                    window.go(place_in(&file.list), split(&file.path).0.into(), vec![file.path]);
                }
            }
            Act::Star(on) => {
                for (place, paths) in by_place(files(value)) {
                    let (computer, id) = place_of(&place);
                    let title = self.what(view, if on { "failed.star" } else { "failed.unstar" }, &paths);
                    self.change(view, computer, title, To::Star { place: id.into(), paths, on }, Then::Nothing);
                }
            }
            Act::Rename => {
                if let Some(file) = first(value) {
                    (window.chosen, window.renaming) = (vec![file.path], true);
                }
            }
            Act::Name => {
                let FileNamed { file, name } = read(value);
                let to = To::Rename { place: id.into(), path: file.path.clone(), name };
                let then = Then::Renamed { place: place.clone(), was: split(&file.path).1.into() };
                let title = self.named(view, "failed.rename", split(&file.path).1);
                self.change(view, computer, title, to, then);
            }
            Act::New => {
                let to = To::Make { place: id.into(), folder, name: window.say("files.newFolder") };
                let title = window.say("failed.make");
                self.change(view, computer, title, to, Then::Made { place: place.clone() });
            }
            Act::Trash => {
                window.photos.choose(false, false);
                self.trash(view, files(value));
            }
            Act::PutOn(to) if to == TRASH => self.trash(view, read::<FilesPut>(value).files.into_iter().map(settled).collect()),
            Act::Copy | Act::Cut => {
                let files = files(value);
                if !files.is_empty() {
                    window.clip = Some(Clip { files, cut: act == Act::Cut });
                }
            }
            Act::Paste => {
                if let Some(clip) = window.clip.take() {
                    // What's cut is there once, and a copy as often as someone likes
                    if !clip.cut {
                        window.clip = Some(clip.clone());
                    }
                    for (from, paths) in by_place(clip.files) {
                        self.bring(view, &place, folder.clone(), &from, paths, !clip.cut);
                    }
                }
            }
            Act::Duplicate => {
                let mut folders: BTreeMap<String, Vec<String>> = BTreeMap::new();
                for path in outermost(&paths(&files(value))) {
                    folders.entry(split(path).0.into()).or_default().push(path.into());
                }
                for (folder, paths) in folders {
                    self.bring(view, &place, folder, &place, paths, true);
                }
            }
            Act::Upload => self.upload(view, &place, folder, read(value)),
            Act::Put | Act::PutOn(_) => {
                let put: FilesPut = read(value);
                let (to, folder) = match act {
                    Act::PutOn(to) => (to, String::new()),
                    _ => (place, put.folder),
                };
                if let Some(offered) = put.offered {
                    self.upload(view, &to, folder.clone(), offered);
                }
                for (from, paths) in by_place(put.files.into_iter().map(settled).collect()) {
                    self.bring(view, &to, folder.clone(), &from, paths, put.copy);
                }
            }
            Act::Download => {
                window.photos.choose(false, false);
                let files = files(value);
                let one = files.len() == 1 && files[0].kind == FileKind::File;
                for (place, paths) in by_place(files) {
                    let (computer, id) = place_of(&place);
                    let file = if one { format!("{FILE}/{id}/{}", paths[0]) } else { format!("{ZIP}/{id}/{}", json!(paths)) };
                    self.panel.say(view, &ViewMessage::Save { file: key(computer, &file) });
                }
            }
            Act::Undo(which) => {
                let at = which.map_or(window.done.len().checked_sub(1), |own| window.done.iter().position(|(number, _)| *number == own));
                if let Some((_, Back { computer, to, title })) = at.map(|at| window.done.remove(at)) {
                    for to in to {
                        self.change(view, &computer, title.clone(), to.clone(), Then::Back { computer: computer.clone(), to, title: title.clone() });
                    }
                }
            }
            Act::Mode => window.show_as(read(value)),
            Act::Sort => window.sort_by(read(value)),
            Act::SortBy(by) => {
                // The newest and the largest come first
                let FileSort { by: was, down } = window.sort(window.in_front());
                window.sort_by(FileSort { by, down: if was == by { down } else { matches!(by, FileSortKey::Modified | FileSortKey::Size) } });
            }
            Act::SortDown(down) => window.sort_by(FileSort { down, ..window.sort(window.in_front()) }),
            Act::Find => window.finding = Some(Finding { words: String::new(), everywhere: !window.gathers() }),
            Act::StopFinding => window.finding = None,
            Act::Words | Act::Idea(_) | Act::Everywhere(_) => {
                let Some(finding) = &mut window.finding else { return };
                match act {
                    Act::Idea(words) => finding.words = words + " ",
                    Act::Everywhere(everywhere) => finding.everywhere = everywhere,
                    _ => finding.words = read(value),
                }
            }
            Act::Choosing(on) => window.photos.choose(on, false),
            Act::ChooseExtra => window.photos.choose(true, true),
            Act::Counted => window.photos.counted(read(value)),
            Act::Collections(on) => window.photos.show(on),
            Act::Section(section) => window.photos.show_section(section),
            Act::Photos(which) => {
                window.finding = None;
                window.photos.open(which);
            }
            Act::PhotosUp => window.photos.up(),
            Act::Year(year) => window.year = Some(year),
            Act::Known(_) => {}
            Act::AskAlbum => {
                let files = files(value);
                if !files.is_empty() {
                    window.dialogs.push_back(Dialog::ToAlbum { files, name: String::new() });
                }
            }
            Act::AlbumName => {
                if let Some(Dialog::ToAlbum { name, .. } | Dialog::RenameAlbum { name, .. }) = window.dialogs.front_mut() {
                    *name = read(value);
                }
            }
            Act::MakeAlbum | Act::PutIn(_) => {
                let Some(Dialog::ToAlbum { files, name }) = window.dialogs.front() else { return };
                let album = match act {
                    Act::PutIn(album) => album,
                    _ if name.trim().is_empty() => return,
                    _ => match folders::random(16) {
                        Ok(id) => AlbumInfo { id, name: name.trim().into(), changed: now(), deleted: false },
                        Err(problem) => {
                            let title = window.say_of("failed.addToAlbum", &short(name.trim()));
                            return Everywhere::<State, Change, Then>::say_failed(&self.panel, view, title, problem.say(&window.lang));
                        }
                    },
                };
                let files = files.clone();
                window.dialogs.pop_front();
                window.photos.choose(false, false);
                let all = Rc::default();
                for (place, paths) in by_place(files) {
                    let (computer, id) = place_of(&place);
                    let then = Then::InAlbum { name: album.name.clone(), count: paths.len(), all: Rc::clone(&all) };
                    let title = self.named(view, "failed.addToAlbum", &album.name);
                    self.change(view, computer, title, To::PutInAlbum { album: album.clone(), place: id.into(), paths }, then);
                }
            }
            Act::TakeOut(album) => {
                let Some(album) = window.photos.album(&album) else { return };
                for (place, paths) in by_place(files(value)) {
                    let (computer, id) = place_of(&place);
                    let back = To::PutInAlbum { album: album.clone(), place: id.into(), paths: paths.clone() };
                    let to = To::TakeFromAlbum { album: album.id.clone(), place: id.into(), paths };
                    let title = self.named(view, "failed.takeFromAlbum", &album.name);
                    self.change(view, computer, title, to, Then::OutOfAlbum { computer: computer.into(), to: back });
                }
            }
            Act::AskRenameAlbum(album) => window.dialogs.push_back(Dialog::RenameAlbum { name: album.name.clone(), album }),
            Act::AskDeleteAlbum(album) => window.dialogs.push_back(Dialog::DeleteAlbum(album)),
            Act::RenameAlbum => {
                if let Some(Dialog::RenameAlbum { album, name }) = window.dialogs.front()
                    && !name.trim().is_empty()
                {
                    let (was, album) = (album.name.clone(), AlbumInfo { name: name.trim().into(), ..album.clone() });
                    window.dialogs.pop_front();
                    self.set_album(view, "failed.renameAlbum", &was, album);
                }
            }
            Act::Menu(menu) => window.menu = Some(menu),
            Act::AskTurnOff => window.dialogs.push_back(Dialog::TurnOff),
            Act::AskHidden => window.dialogs.push_back(Dialog::Hidden),
            Act::Recognize(on) => {
                window.dialogs.retain(|own| *own != Dialog::TurnOff);
                let changed = now().max(setting(self.all.computers()).changed + 1);
                let title = window.say(if on { "recognize.onFailed" } else { "recognize.offFailed" });
                // The others are told once this one knows
                let own = self.all.computers()[0].info.id.clone();
                self.change(view, &own, title, To::Recognize { on, changed }, Then::Nothing);
            }
            Act::LookAgain => {
                let title = window.say("recognize.failed");
                let failed = self.all.computers().iter().filter(|own| own.away.is_none() && own.state.recognition.step == Step::Failed);
                for computer in failed.map(|own| own.info.id.clone()).collect::<Vec<_>>() {
                    self.change(view, &computer, title.clone(), To::LookAgain, Then::Nothing);
                }
            }
            Act::AskWho(which) => {
                let Some(name) = window.photos.someone(&which).map(|own| own.name().into()) else { return };
                window.dialogs.push_back(Dialog::Who { which, name });
            }
            Act::WhoName => {
                if let Some(Dialog::Who { name, .. }) = window.dialogs.front_mut() {
                    *name = read(value);
                }
            }
            Act::SaveWho | Act::SameAs(_) => {
                let Some(Dialog::Who { which, name }) = window.dialogs.front() else { return };
                let (which, name) = (which.clone(), name.trim().to_string());
                let into = if let Act::SameAs(into) = act { Some(into) } else { window.photos.with_name(&which, &name) };
                if into.is_none() && name.is_empty() {
                    return;
                }
                window.dialogs.pop_front();
                let went = match into {
                    Some(into) => window.photos.merge(&which, &into),
                    None if window.photos.someone(&which).is_none_or(|own| own.name() == name) => return,
                    None => window.photos.say_of(&which, |own| Person { name, ..own }),
                };
                self.said(view, went);
            }
            Act::Unname(which) => {
                let went = window.photos.say_of(&which, |own| Person { deleted: true, ..own });
                self.said(view, went);
            }
            Act::Hide(which, hidden) => {
                let went = window.photos.say_of(&which, |own| Person { hidden, ..own });
                self.said(view, went);
            }
            Act::NotThem(person) => {
                let title = window.photos.someone(&Which::Person(person.clone())).map(|own| window.say_of("people.notFailed", &short(own.name())));
                for (place, paths) in by_place(files(value)) {
                    let (computer, id) = place_of(&place);
                    let to = To::NotThem { place: id.into(), paths, person: person.clone() };
                    self.change(view, computer, title.clone().unwrap_or_default(), to, Then::Nothing);
                }
            }
            Act::End(computer, job) => {
                let all = self.all.computers().iter().find(|own| own.info.id == computer).map(|own| own.state.jobs.as_slice()).unwrap_or_default();
                let what = all.iter().find(|own| own.id == job).map(|own| match own.count {
                    1 => window.named(&own.name),
                    count => folders::items(&window.lang, count as usize),
                });
                let title = WORDS.get(&window.lang, "failed.stop", &[("what", &what.unwrap_or_default())]);
                self.change(view, &computer, title, To::End { job }, Then::Nothing);
            }
            Act::Taken(what) => {
                if let Some(Dialog::Taken { computer, mut to, .. }) = window.dialogs.pop_front() {
                    if let To::Bring { taken, .. } = &mut to {
                        *taken = Some(what);
                    }
                    let title = self.title_of(view, &to);
                    self.change(view, &computer, title, to.clone(), Then::Brought { computer: computer.clone(), to });
                }
            }
            Act::Delete => match window.dialogs.pop_front() {
                Some(Dialog::Delete { place, paths, .. }) => {
                    let (computer, id) = place_of(&place);
                    let title = self.what(view, "failed.delete", &paths);
                    self.change(view, computer, title, To::Delete { place: id.into(), paths }, Then::Nothing);
                }
                Some(Dialog::DeleteAlbum(album)) => {
                    let name = album.name.clone();
                    self.set_album(view, "failed.deleteAlbum", &name, AlbumInfo { deleted: true, ..album });
                }
                Some(Dialog::Empty(files)) if files.is_empty() => {
                    let what = folders::items(&window.lang, window.total(TRASH).count);
                    let title = WORDS.get(&window.lang, "failed.delete", &[("what", &what)]);
                    for computer in self.all.computers().iter().filter(|own| own.away.is_none()).map(|own| own.info.id.clone()).collect::<Vec<_>>() {
                        let place = self.all.place_of(&computer).unwrap_or_default();
                        let places: Vec<_> = self.all.computers()[place].state.places.iter().filter(|own| own.available).map(|own| own.id.clone()).collect();
                        for place in places {
                            self.change(view, &computer, title.clone(), To::Empty { place, ids: None }, Then::Nothing);
                        }
                    }
                }
                Some(Dialog::Empty(files)) => {
                    for (place, paths) in by_place(files) {
                        let (computer, id) = place_of(&place);
                        let title = self.what(view, "failed.delete", &paths);
                        self.change(view, computer, title, To::Empty { place: id.into(), ids: Some(ids(&paths)) }, Then::Nothing);
                    }
                }
                _ => {}
            },
            Act::PutBack => self.put_back(view, read(value)),
            Act::PutThose(files) => self.put_back(view, files),
            Act::AskEmpty => window.dialogs.push_back(Dialog::Empty(if value.is_array() { read(value) } else { Vec::new() })),
            Act::AskUnlink(_) | Act::Unlink(_) => {
                let place = match act {
                    Act::Unlink(place) => {
                        window.dialogs.retain(|own| !matches!(own, Dialog::Unlink(_)));
                        Some(place)
                    }
                    Act::AskUnlink(place) => window.ask_unlink(self.all.computers(), place),
                    _ => None,
                };
                let Some(place) = place else { return };
                let name = Window::place_name(self.all.computers(), &place);
                let (title, (computer, id)) = (window.say_of("failed.unlink", &name), place_of(&place));
                self.change(view, computer, title, To::Unlink { place: id.into() }, Then::Unlinked { computer: computer.into(), name });
            }
            Act::AskIcon(place) => window.dialogs.push_back(Dialog::Icon(place)),
            Act::Icon(_) | Act::NoIcon(_) => {
                let (place, icon) = match act {
                    Act::Icon(place) => (place, Some(read(value))),
                    Act::NoIcon(place) => (place, None),
                    _ => return,
                };
                let title = window.say_of("failed.icon", &Window::place_name(self.all.computers(), &place));
                let (computer, id) = place_of(&place);
                self.change(view, computer, title, To::SetIcon { place: id.into(), icon }, Then::Nothing);
            }
            Act::Reorder => {
                // A computer that hasn't been heard keeps its folders' places
                let unheard = |key: &str| self.all.computers().iter().any(|own| own.state.places.is_empty() && own.info.id == place_of(key).0);
                let order = keep_places(read(value), &self.order(), unheard);
                self.panel.share(ORDER, json!(order));
            }
            Act::Eject(place) => {
                let name = Window::place_name(self.all.computers(), &place);
                let (title, (computer, id)) = (window.say_of("failed.eject", &name), place_of(&place));
                self.change(view, computer, title, To::Eject { place: id.into() }, Then::Ejected { name });
            }
            Act::LinkGo(_) | Act::LinkStep | Act::LinkOpen | Act::LinkChoose => {
                let computers = self.all.computers();
                let Some(Dialog::Link { at, chosen, .. }) = window.dialogs.front_mut() else { return };
                *at = match act {
                    Act::LinkChoose => {
                        *chosen = read(value);
                        return;
                    }
                    Act::LinkGo(to) => to,
                    Act::LinkStep => Window::link_step(computers, at, read(value)),
                    _ => match (first(value), place_of(at).0) {
                        (None, _) => return,
                        // A computer opens at its home folder
                        (Some(file), "") => computers.iter().find(|own| own.info.id == file.path).map(home_of).unwrap_or_default(),
                        (Some(file), computer) => key(computer, &file.path),
                    },
                };
                chosen.clear();
            }
            Act::Link => {
                let Some(Dialog::Link { at, chosen, sync, with }) = window.dialogs.front() else { return };
                let (computer, here) = place_of(at);
                let folders = if chosen.is_empty() { vec![here.to_string()] } else { paths(chosen) };
                let (computer, sync) = (computer.to_string(), *sync && folders.len() == 1);
                if let Some(place) = with.clone() {
                    let Some(folder) = folders.into_iter().next() else { return };
                    return self.sync(view, place, computer, folder);
                }
                for folder in folders {
                    let title = self.named(view, "failed.link", split(&folder).1);
                    self.change(view, &computer, title, To::Link { folder, sync: None }, Then::Linked { computer: computer.clone(), sync });
                }
            }
            Act::LinkSync => {
                if let Some(Dialog::Link { sync, .. }) = window.dialogs.front_mut() {
                    *sync = read(value);
                }
            }
            Act::LinkNew => {
                let Some(Dialog::Link { at, with: Some(place), .. }) = window.dialogs.front() else { return };
                let (computer, folder) = place_of(at);
                let (name, title) = (find(self.all.computers(), place).map(|(_, own)| own.name).unwrap_or_default(), window.say("failed.make"));
                let (computer, folder) = (computer.to_string(), folder.to_string());
                self.change(view, &computer, title, To::MakeOn { folder, name }, Then::MadeOn { computer: computer.clone() });
            }
            Act::AskSync(place) => window.ask_sync(self.all.computers(), place),
            Act::StopSync(place) => {
                let computers = self.all.computers();
                let Some(sync) = find(computers, &place).and_then(|(_, own)| own.sync) else { return };
                let title = window.say_of("failed.stopSync", &Window::place_name(computers, &place));
                // One alone has nothing to sync with
                let is_last = synced_by(computers, &sync.id).count() <= 2;
                let places = if is_last { places_synced_by(computers, &sync.id) } else { vec![place] };
                for place in places {
                    let (computer, id) = place_of(&place);
                    self.change(view, computer, title.clone(), To::Sync { place: id.into(), sync: None }, Then::Nothing);
                }
            }
            Act::AskAdd(computer) => window.dialogs.push_back(Dialog::Add(Adding::new(read(value), &computer))),
            Act::AddStep(_) | Act::AddOpen | Act::AddChoose => {
                let Some(Dialog::Add(adding)) = window.dialogs.front_mut() else { return };
                match act {
                    Act::AddStep(step) => adding.back_to(step.unwrap_or_else(|| read(value))),
                    Act::AddChoose => adding.chosen = paths(&files(value)),
                    _ => {
                        if let Some(file) = first(value) {
                            adding.open(file.path);
                        }
                    }
                }
            }
            Act::Add => {
                let Some(Dialog::Add(adding)) = window.dialogs.pop_front() else { return };
                let (place, folder) = adding.target();
                window.go(place.clone(), folder.clone(), Vec::new());
                self.upload(view, &place, folder, adding.offered);
            }
            Act::CloseMenu => {}
            Act::AskGuard(at) => {
                let (place, path) = match at {
                    Some(at) => at,
                    None => first(value).map(|file| (place_in(&file.list), file.path)).unwrap_or_default(),
                };
                window.ask_guard(self.all.computers(), place, path);
            }
            Act::AskWhere => window.ask_where(self.all.computers(), false),
            Act::PickPlace => {
                if let Some(Dialog::Where { at, .. }) = window.dialogs.front_mut() {
                    *at = read(value);
                }
            }
            Act::Every | Act::Kept | Act::KeptIn => {
                let (value, begin) = match act {
                    Act::KeptIn => {
                        let Some(Dialog::Where { at, begin }) = window.dialogs.pop_front() else { return };
                        (at, begin)
                    }
                    _ => (read(value), false),
                };
                let Some(Dialog::Guard { place, path, every_hours, keep, at }) = window.dialogs.front_mut() else { return };
                let words = if act == Act::KeptIn { "failed.guardPlace" } else { "failed.guardChange" };
                let what = match act {
                    Act::Every => {
                        *every_hours = value.parse().unwrap_or(*every_hours);
                        Guarding::Every(*every_hours)
                    }
                    Act::Kept => {
                        *keep = value.parse().unwrap_or(*keep);
                        Guarding::Keep(*keep)
                    }
                    _ => {
                        at.clone_from(&value);
                        Guarding::At(value)
                    }
                };
                // One that's backed up already is changed right away
                if let Some(own) = guarding::guarded(self.all.computers(), place, path) {
                    let (computer, id) = (place_of(place).0.to_string(), own.id.clone());
                    let title = window.say(words);
                    self.change(view, &computer, title, To::Change { id, what }, Then::Changed);
                } else if begin {
                    self.guard(view);
                }
            }
            Act::Folder(place, folder) => window.go(place, folder, Vec::new()),
            Act::Guard => match window.dialogs.front() {
                // The first one needs somewhere to go
                Some(Dialog::Guard { at, .. }) if at.is_empty() => window.ask_where(self.all.computers(), true),
                _ => self.guard(view),
            },
            Act::AskStop => window.dialogs.push_front(Dialog::Stop),
            Act::Stop => {
                window.dialogs.retain(|own| !matches!(own, Dialog::Stop));
                let Some(Dialog::Guard { place, path, .. }) = window.dialogs.pop_front() else { return };
                let name = short(&window.name_of(self.all.computers(), &place, &path));
                let Some(id) = guarding::guarded(self.all.computers(), &place, &path).map(|own| own.id.clone()) else { return };
                let title = window.say_of("failed.guardStop", &name);
                self.change(view, place_of(&place).0, title, To::Change { id, what: Guarding::Stop }, Then::Stopped { name });
            }
            Act::Change(computer, id, what) => {
                window.dialogs.retain(|own| !matches!(own, Dialog::Forget { .. }));
                let Some((_, own)) = guarding::of(self.all.computers(), &computer, &id) else { return };
                let name = short(&window.name_of(self.all.computers(), &key(&computer, &own.place), &own.path));
                let title = window.say_of(if what == Guarding::Forget { "failed.remove" } else { "failed.guard" }, &name);
                self.change(view, &computer, title, To::Change { id, what }, Then::Nothing);
            }
            Act::AskForget(computer, id) => window.dialogs.push_back(Dialog::Forget { computer, id }),
            Act::Versions(at) => {
                let (place, path, is_folder) = match at {
                    Some((place, path)) => (place, path, true),
                    None => first(value).map(|file| (place_in(&file.list), file.path, file.kind == FileKind::Folder)).unwrap_or_default(),
                };
                window.dialogs.clear();
                window.look_back(self.all.computers(), &place, &path, is_folder);
            }
            Act::VersionsOf(at) => {
                let (computer, target) = place_of(&at);
                window.dialogs.clear();
                window.past = Some(Past { computer: computer.into(), target: target.into(), ..Default::default() });
            }
            // These are for a window that looks back
            Act::At | Act::Choose | Act::Restore(_) | Act::AskRemove(_) | Act::Remove | Act::CloseVersions => {}
            Act::CloseDialog => {
                if let Some(Dialog::Add(adding)) = window.dialogs.pop_front() {
                    let_go(&self.panel, view, adding.offered.offer);
                }
            }
        }
    }

    /// What's done where a folder is shown as it was. Returns false for what's the same everywhere.
    fn act_in_past(&mut self, view: u64, act: &Act, value: &Value) -> bool {
        let computers = self.all.computers();
        let Some(window) = self.windows.get_mut(&view) else { return true };
        let shown = window.version(computers);
        let Some(past) = &mut window.past else { return false };
        match act {
            Act::At => {
                past.at = Some(read(value.clone()));
                past.chosen.clear();
            }
            Act::Go | Act::Up(_) => {
                past.folder = if let Act::Up(to) = act { to.clone() } else { read(value.clone()) };
                past.chosen.clear();
            }
            Act::Open => {
                if let Some(file) = first(value.clone()).filter(|file| file.kind == FileKind::Folder) {
                    (past.folder, past.chosen) = (file.path, Vec::new());
                }
            }
            Act::Choose => past.chosen = files(value.clone()).into_iter().map(|file| file.path).collect(),
            Act::Download => {
                let (Some((at, _)), files) = (shown, files(value.clone())) else { return true };
                let file = match files.as_slice() {
                    [] => return true,
                    [file] if file.kind == FileKind::File => format!("{}/{}", in_past(WAS, &at), file.path),
                    files => format!("{}/{}", in_past(WAS_ZIP, &at), json!(paths(files))),
                };
                self.panel.say(view, &ViewMessage::Save { file: key(&past.computer, &file) });
            }
            Act::CloseVersions => window.past = None,
            Act::Restore(how) => {
                let Some((at, own)) = shown else { return true };
                let (computer, place, top) = (past.computer.clone(), own.place.clone(), own.path.clone());
                let chosen = std::mem::take(&mut past.chosen);
                let mut folders: BTreeMap<String, Vec<String>> = BTreeMap::new();
                for path in outermost(&chosen) {
                    folders.entry(split(path).0.into()).or_default().push(path.into());
                }
                if folders.is_empty() {
                    folders.insert(past.folder.clone(), Vec::new());
                }
                window.past = None;
                for (was_in, paths) in folders {
                    let folder = [top.as_str(), &was_in].join("/").trim_matches('/').to_string();
                    let to = To::Bring { place: place.clone(), folder, what: What::Was { at: at.clone(), folder: was_in, paths }, taken: Some(*how) };
                    let title = self.title_of(view, &to);
                    self.change(view, &computer, title, to.clone(), Then::Brought { computer: computer.clone(), to });
                }
            }
            Act::AskRemove(at) => window.dialogs.push_back(Dialog::Remove { at: at.clone() }),
            Act::Remove => {
                let Some(Dialog::Remove { at }) = window.dialogs.pop_front() else { return true };
                let (computer, target) = (past.computer.clone(), past.target.clone());
                let name = window.version_name(computers, &at).map(|(name, _)| name).unwrap_or_default();
                let (place, id) = place_of(&at);
                let to = To::RemoveBackup(BackupAt { place: place.into(), target: Some(target), id: id.into() });
                let title = self.named(view, "failed.remove", &name);
                self.change(view, &computer, title, to, Then::Nothing);
            }
            _ => return false,
        }
        true
    }

    /// An album can have photos on any computer, so all that are here hear what became of it.
    fn set_album(&mut self, view: u64, failed: &str, name: &str, album: AlbumInfo) {
        let title = self.named(view, failed, name);
        // The last change counts, also when a clock is behind
        let album = AlbumInfo { changed: now().max(album.changed + 1), ..album };
        for computer in self.all.computers().iter().filter(|own| own.away.is_none()).map(|own| own.info.id.clone()).collect::<Vec<_>>() {
            self.change(view, &computer, title.clone(), To::SetAlbum(album.clone()), Then::Nothing);
        }
    }

    /// What's said of people is told to every computer that doesn't know it. This is when there's nothing to tell.
    fn said(&self, view: u64, went: problem::Result<()>) {
        if let (Err(why), Some(window)) = (went, self.windows.get(&view)) {
            Everywhere::<State, Change, Then>::say_failed(&self.panel, view, window.say("people.saveFailed"), why.say(&window.lang));
        }
    }

    /// Says how many photos are in an album now, once all that go there at once are.
    fn say_added(&self, view: u64, name: &str, count: usize, all: Rc<Cell<usize>>) {
        all.set(all.get() + count);
        if let Some(window) = self.windows.get(&view)
            && let Some(all) = Rc::into_inner(all).map(Cell::into_inner).filter(|own| *own > 0)
        {
            say_done(&self.panel, view, "photo_album", window.added(all, name), String::new());
        }
    }

    fn trash(&mut self, view: u64, files: Vec<FileRef>) {
        for (place, paths) in by_place(files) {
            let (computer, id) = place_of(&place);
            let to = To::Trash { place: id.into(), paths: paths.clone() };
            let title = self.what(view, "failed.delete", &paths);
            self.change(view, computer, title, to, Then::Trashed { place: place.clone(), paths });
        }
    }

    fn put_back(&mut self, view: u64, files: Vec<FileRef>) {
        for (place, paths) in by_place(files) {
            let (computer, id) = place_of(&place);
            let title = self.what(view, "failed.putBack", &paths);
            let then = Then::PutBack { paths: paths.clone() };
            self.change(view, computer, title, To::PutBack { place: id.into(), ids: ids(&paths) }, then);
        }
    }

    /// Backs up what a window asks about, as it's said there. Its dialog goes on with how that's going.
    fn guard(&mut self, view: u64) {
        let Some(window) = self.windows.get(&view) else { return };
        let Some(Dialog::Guard { place, path, every_hours, keep, at }) = window.dialogs.front() else { return };
        let (computer, id) = place_of(place);
        let name = short(&window.name_of(self.all.computers(), place, path));
        let to = To::Guard { place: id.into(), path: path.clone(), every_hours: *every_hours, keep: *keep, at: at.clone() };
        let (computer, title) = (computer.to_string(), window.say_of("failed.guard", &name));
        self.change(view, &computer, title, to, Then::Guarded { name });
    }

    /// Words about "photo.jpg", or about how many they are.
    fn what(&self, view: u64, words: &str, paths: &[String]) -> String {
        self.windows.get(&view).map(|window| window.say_what(words, paths)).unwrap_or_default()
    }

    /// Words about something with this name.
    fn named(&self, view: u64, words: &str, name: &str) -> String {
        self.windows.get(&view).map(|window| window.say_of(words, &short(name))).unwrap_or_default()
    }

    /// What a window says when these can't be brought somewhere.
    fn title_of(&self, view: u64, to: &To) -> String {
        let To::Bring { what, folder, .. } = to else { return String::new() };
        match what {
            What::Files { paths, keep, .. } => self.what(view, if *keep { "failed.copy" } else { "failed.move" }, paths),
            What::Offered { offered, .. } if offered.folders.is_empty() && offered.files.len() == 1 => {
                self.named(view, "failed.upload", &offered.files[0].path)
            }
            What::Offered { .. } => self.windows.get(&view).map(|window| window.say("failed.uploadMany")).unwrap_or_default(),
            What::Was { paths, .. } if paths.is_empty() => self.what(view, "failed.restore", std::slice::from_ref(folder)),
            What::Was { paths, .. } => self.what(view, "failed.restore", paths),
        }
    }

    fn upload(&mut self, view: u64, place: &str, folder: String, offered: FilesOffered) {
        let own = self.all.computers()[0].info.id.clone();
        let (computer, id) = place_of(place);
        let then = Then::Uploaded { offer: offered.offer.clone(), count: offered.files.len() };
        let to = To::Bring { place: id.into(), folder, what: What::Offered { computer: own, view, offered }, taken: None };
        let title = self.title_of(view, &to);
        self.change(view, computer, title, to, then);
    }

    /// Copies or moves files of one place into a folder of another, or of the same.
    fn bring(&mut self, view: u64, to: &str, folder: String, from: &str, paths: Vec<String>, keep: bool) {
        let ((computer, place), (source, at)) = (place_of(to), place_of(from));
        // What's there already stays, and a copy beside its original is another one
        let beside = to == from && paths.iter().all(|path| split(path).0 == folder);
        if beside && !keep {
            return;
        }
        let what = What::Files { computer: source.into(), place: at.into(), paths, keep };
        let to = To::Bring { place: place.into(), folder, what, taken: beside.then_some(Taken::Both) };
        let title = self.title_of(view, &to);
        self.change(view, computer, title, to.clone(), Then::Brought { computer: computer.into(), to });
    }

    /// Has something done on one of the computers.
    fn change(&mut self, view: u64, computer: &str, title: String, to: To, then: Then) {
        let Some(place) = self.all.place_of(computer) else { return self.undone(view, then) };
        let lang = self.windows.get(&view).map(|window| window.lang.clone()).unwrap_or_default();
        if let Some((asker, change)) = self.all.ask(&self.panel, place, Change { lang, to }, Asked { view, title, then }) {
            self.carry_out(asker, change);
        }
    }

    /// Syncs a place with this folder of another computer, first on the place's own.
    fn sync(&mut self, view: u64, place: String, computer: String, folder: String) {
        let Some((_, own)) = find(self.all.computers(), &place) else { return };
        let title = self.named(view, "failed.sync", &own.name);
        if let Some(sync) = own.sync {
            let then = Then::Synced { place, computer: computer.clone() };
            return self.change(view, &computer, title, To::Link { folder, sync: Some(sync.id) }, then);
        }
        let sync = match folders::random(16) {
            Ok(sync) => sync,
            Err(why) => return self.all.toast(&self.panel, view, "failed.syncing", why.say(&self.all.lang)),
        };
        let (on, id) = (place_of(&place).0.to_string(), place_of(&place).1.to_string());
        let to = To::Sync { place: id, sync: Some(sync.clone()) };
        self.change(view, &on, title, to, Then::SyncWith { place, sync, computer, folder });
    }

    fn carry_out(&mut self, asker: Asker<Then>, change: Change) {
        let ticket = self.ticket(For::Page(asker));
        self.own.apply(change, &self.all.computers()[0].info.id, ticket);
    }

    fn ticket(&mut self, of: For) -> Ticket {
        self.last_ticket += 1;
        self.asked.insert(self.last_ticket, of);
        self.last_ticket
    }

    fn undone(&mut self, view: u64, then: Then) {
        match then {
            Then::Uploaded { offer, .. } => let_go(&self.panel, view, offer),
            Then::Changed => {
                if let Some(window) = self.windows.get_mut(&view)
                    && let Some(Dialog::Guard { place, path, .. }) = window.dialogs.front()
                {
                    let (place, path) = (place.clone(), path.clone());
                    window.dialogs.pop_front();
                    window.ask_guard(self.all.computers(), place, path);
                }
            }
            Then::InAlbum { name, all, .. } => self.say_added(view, &name, 0, all),
            // The originals are still there, so it's a copy
            Then::Left { computer, to: To::Bring { place, .. }, paths, back: true } => {
                if let Some(window) = self.windows.get_mut(&view) {
                    let title = window.say_what("undo.copy", &paths);
                    window.keep(Back { computer, to: vec![To::Trash { place, paths }], title });
                }
            }
            _ => {}
        }
    }

    /// What was brought to a computer is there. Returns false if another one has to let go of it first.
    fn is_here(&mut self, view: u64, computer: &str, to: &To, brought: &Brought, back: bool) -> bool {
        let Brought::Here { paths, was: Some(was) } = brought else { return true };
        let To::Bring { what: What::Files { computer: from, place, paths: were, .. }, .. } = to else { return true };
        let then = Then::Left { computer: computer.into(), to: to.clone(), paths: paths.clone(), back };
        let title = self.windows.get(&view).map(|window| window.say("failed.leave")).unwrap_or_default();
        self.change(view, from, title, To::Leave { place: place.clone(), paths: were.clone(), was: was.clone() }, then);
        false
    }

    /// They have a star where they are now if they had one where they came from, and are in the same albums.
    fn keep(&mut self, view: u64, computer: &str, to: &To, paths: &[String], left: Left) {
        let To::Bring { place, what: What::Files { paths: were, .. }, .. } = to else { return };
        let moved = outermost(were).into_iter().zip(paths);
        let now = |own: &String| {
            moved
                .clone()
                .find_map(|(was, now)| own.strip_prefix(was).filter(|rest| rest.is_empty() || rest.starts_with('/')).map(|rest| format!("{now}{rest}")))
        };
        let paths: Vec<_> = left.starred.iter().filter_map(now).collect();
        if !paths.is_empty() {
            let title = self.what(view, "failed.star", &paths);
            self.change(view, computer, title, To::Star { place: place.clone(), paths, on: true }, Then::Nothing);
        }
        for (album, paths) in left.albums {
            let title = self.named(view, "failed.addToAlbum", &album.name);
            let to = To::PutInAlbum { album, place: place.clone(), paths: paths.iter().filter_map(now).collect() };
            self.change(view, computer, title, to, Then::Nothing);
        }
    }

    fn done(&mut self, view: u64, then: Then, said: Value) {
        // These go on without the window
        match &then {
            Then::Brought { computer, to } | Then::Back { computer, to, .. } => {
                if let Ok(brought) = Brought::deserialize(&said)
                    && !self.is_here(view, computer, to, &brought, matches!(then, Then::Brought { .. }))
                {
                    return;
                }
            }
            Then::Left { computer, to, paths, .. } => self.keep(view, computer, to, paths, read(said.clone())),
            _ => {}
        }
        let Some(window) = self.windows.get_mut(&view) else { return };
        match then {
            Then::Nothing | Then::Changed => {}
            Then::InAlbum { name, count, all } => self.say_added(view, &name, count, all),
            Then::OutOfAlbum { computer, to } => {
                let title = match &to {
                    To::PutInAlbum { album, .. } => window.say_of("failed.addToAlbum", &short(&album.name)),
                    _ => String::new(),
                };
                window.keep(Back { computer, to: vec![to], title });
            }
            Then::Uploaded { offer, count } => {
                let_go(&self.panel, view, offer);
                if count > 0 {
                    say_done(&self.panel, view, "cloud_done", WORDS.get(&window.lang, "files.uploaded", &[("count", &count)]), String::new());
                }
            }
            Then::Made { place } => {
                let path: String = read(said);
                let (computer, id) = place_of(&place);
                let title = window.say_of("undo.make", &short(split(&path).1));
                window.keep(Back { computer: computer.into(), to: vec![To::Trash { place: id.into(), paths: vec![path.clone()] }], title });
                if window.liking.place == place {
                    (window.chosen, window.renaming) = (vec![path], true);
                }
            }
            Then::Renamed { place, was } => {
                let path: String = read(said);
                let (computer, id) = place_of(&place);
                let title = window.say_of("undo.rename", &short(&was));
                window.keep(Back { computer: computer.into(), to: vec![To::Rename { place: id.into(), path: path.clone(), name: was }], title });
                if window.liking.place == place {
                    (window.chosen, window.renaming) = (vec![path], false);
                }
            }
            Then::Back { title, .. } => {
                // Nothing deletes for good by taking something back
                if let Some(why) = said["cannot"].as_str() {
                    let why = WORDS.get(&window.lang, "undo.cannotTrash", &[("why", &why)]);
                    Everywhere::<State, Change, Then>::say_failed(&self.panel, view, title, why);
                }
            }
            Then::Linked { computer, sync } => {
                window.dialogs.retain(|own| !matches!(own, Dialog::Link { .. }));
                let place = key(&computer, &read::<String>(said));
                window.go(place.clone(), String::new(), Vec::new());
                if sync {
                    window.ask_sync(self.all.computers(), place);
                }
            }
            Then::MadeOn { computer } => {
                if let Some(Dialog::Link { at, chosen, .. }) = window.dialogs.front_mut() {
                    (*at, *chosen) = (key(&computer, &read::<String>(said)), Vec::new());
                }
            }
            Then::SyncWith { place, sync, computer, folder } => {
                let title = window.say_of("failed.sync", &Window::place_name(self.all.computers(), &place));
                let then = Then::Synced { place, computer: computer.clone() };
                self.change(view, &computer, title, To::Link { folder, sync: Some(sync) }, then);
            }
            Then::Synced { place, computer } => {
                window.dialogs.retain(|own| !matches!(own, Dialog::Link { .. }));
                let computers = self.all.computers();
                let name = Window::place_name(computers, &place);
                let other = computers.iter().find(|own| own.info.id == computer).map(|own| own.info.name.clone()).unwrap_or_default();
                let title = WORDS.get(&window.lang, "sync.begun", &[("name", &name), ("computer", &other)]);
                say_done(&self.panel, view, "sync", title, String::new());
            }
            Then::Unlinked { computer, name } => {
                let computers = self.all.computers();
                let title = WORDS.get(&window.lang, "places.unlinked", &[("name", &name)]);
                let message = match computers.iter().find(|own| own.info.id == computer).filter(|_| computers.len() > 1) {
                    Some(own) => WORDS.get(&window.lang, "places.stillOn", &[("computer", &own.info.name)]),
                    None => window.say("places.stillHere"),
                };
                self.panel.say(view, &ViewMessage::Toast(Toast { title, message, icon: "link_off".into(), ..Default::default() }));
            }
            Then::Guarded { name } => say_done(&self.panel, view, "shield", window.say_of("guard.begun", &name), String::new()),
            Then::PutBack { paths } => {
                let back = read::<Vec<Value>>(said).len();
                let title = match paths.as_slice() {
                    [path] if back == 1 => window.say_of("trash.wentBackNamed", &short(split(path).1)),
                    _ => WORDS.get(&window.lang, "trash.wentBack", &[("count", &back)]),
                };
                if back > 0 {
                    say_done(&self.panel, view, "undo", title, String::new());
                }
            }
            Then::Stopped { name } => {
                let (title, message) = (window.say_of("guard.stopped", &name), window.say("guard.stoppedNote"));
                self.panel.say(view, &ViewMessage::Toast(Toast { title, message, icon: "remove_moderator".into(), ..Default::default() }));
            }
            Then::Ejected { name } => say_done(&self.panel, view, "eject", window.say_of("places.ejected", &name), String::new()),
            Then::Trashed { place, paths } => match said["cannot"].as_str() {
                Some(why) => window.dialogs.push_back(Dialog::Delete { place, paths, why: why.into() }),
                None => {
                    let (computer, id) = place_of(&place);
                    let to = vec![To::PutBack { place: id.into(), ids: read(said) }];
                    let number = window.keep(Back { computer: computer.into(), to, title: window.say_what("undo.trash", &paths) });
                    let toast = Toast {
                        title: window.say_what("files.trashed", &paths),
                        icon: "delete".into(),
                        action: Some((window.say("common.undo"), Action::new(Act::Undo(Some(number))))),
                        ..Default::default()
                    };
                    self.panel.say(view, &ViewMessage::Toast(toast));
                }
            },
            Then::Left { computer, to, paths, back: can } => {
                if can {
                    let title = window.say_what("undo.move", &paths);
                    window.keep(back(computer, to, paths, title));
                }
            }
            Then::Brought { computer, to } => match serde_json::from_value(said) {
                Ok(Brought::Taken(names)) => window.dialogs.push_back(Dialog::Taken { computer, to, names }),
                Ok(Brought::Here { paths, .. }) => {
                    let copied = if let To::Bring { place, folder, what: What::Was { paths: were, .. }, taken } = &to {
                        if paths.is_empty() {
                            let toast = Toast { title: window.say("errors.nothingThen"), ..Default::default() };
                            return self.panel.say(view, &ViewMessage::Toast(toast));
                        }
                        // They're chosen where they are again
                        if window.liking.place == key(&computer, place) && window.folder() == folder {
                            window.chosen.clone_from(&paths);
                        }
                        let what = if were.is_empty() { std::slice::from_ref(folder) } else { were };
                        let message = if *taken == Some(Taken::Replace) { window.say("files.restoredKept") } else { String::new() };
                        say_done(&self.panel, view, "history", window.say_what("files.restored", what), message);
                        true
                    } else {
                        !matches!(&to, To::Bring { what: What::Files { keep: false, .. }, .. })
                    };
                    let title = window.say_what(if copied { "undo.copy" } else { "undo.move" }, &paths);
                    window.keep(back(computer, to, paths, title));
                }
                Ok(Brought::Not) => {}
                Err(error) => eprintln!("not how bringing files goes: {error}"),
            },
        }
    }
}

/// What takes back that these were brought to a computer.
fn back(computer: String, to: To, paths: Vec<String>, title: String) -> Back {
    let To::Bring { place, what, .. } = to else { return Back { computer, to: Vec::new(), title } };
    let What::Files { computer: from, place: was_in, paths: were, keep: false } = what else {
        return Back { computer, to: vec![To::Trash { place, paths }], title };
    };
    // Each goes to the folder it was in
    let mut folders: BTreeMap<String, Vec<String>> = BTreeMap::new();
    outermost(&were).into_iter().zip(paths).for_each(|(was, path)| folders.entry(split(was).0.into()).or_default().push(path));
    let what = |paths| What::Files { computer: computer.clone(), place: place.clone(), paths, keep: false };
    let to = folders.into_iter().map(|(folder, paths)| To::Bring { place: was_in.clone(), folder, what: what(paths), taken: Some(Taken::Both) });
    Back { to: to.collect(), computer: from, title }
}

/// Milliseconds since 1970.
fn now() -> u64 {
    folders::milliseconds(SystemTime::now())
}

/// Nobody needs what the window offered anymore.
fn let_go(panel: &Panel, view: u64, offer: String) {
    panel.say(view, &ViewMessage::Taken { offer, undone: false, why: String::new() });
}

fn say_done(panel: &Panel, view: u64, icon: &str, title: String, message: String) {
    let toast = Toast { title, message, variant: ToastVariant::Success, icon: icon.into(), ..Default::default() };
    panel.say(view, &ViewMessage::Toast(toast));
}

/// A view says one file, or all that are chosen.
fn files(value: Value) -> Vec<FileRef> {
    let files = if value.is_array() { read(value) } else { vec![read(value)] };
    files.into_iter().map(settled).collect()
}

fn first(value: Value) -> Option<FileRef> {
    files(value).into_iter().next()
}

/// The IDs of these in the trash. Each has its name after that.
fn ids(paths: &[String]) -> Vec<String> {
    paths.iter().map(|path| split(path).0.to_string()).collect()
}

fn by_place(files: Vec<FileRef>) -> BTreeMap<String, Vec<String>> {
    let mut all: BTreeMap<String, Vec<String>> = BTreeMap::new();
    files.into_iter().for_each(|file| all.entry(place_in(&file.list)).or_default().push(file.path));
    all
}
