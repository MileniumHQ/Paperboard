//! The Drive panel: the files of every computer, the same in every window.
mod blocks;
mod found;
mod guard;
mod guarding;
mod host;
mod kept;
mod own;
mod past;
mod photos;
mod problem;
mod saved;
mod small;
mod watch;
mod window;
mod words;

use std::{
    cell::Cell,
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    process::ExitCode,
    rc::Rc,
    sync::LazyLock,
    time::SystemTime,
};

use folders::{Brought, Taken, outermost, split};
use paper::{
    BackupAt, FileKind, FileNamed, FileRef, FileSort, FileSortKey, FilesOffered, FilesPut, ToastVariant, ViewMessage,
    blocks::Blocks,
    everywhere::{Asked, Asker, Everywhere, News, key, place_of},
    lang::Strings,
    panel::{Event, Panel},
    store, strings,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::{
    blocks::For,
    own::{Own, Ticket},
    photos::AlbumInfo,
    window::{Act, Back, Clip, Dialog, Finding, Liking, Past, Then, Window, place_in, settled},
    words::{Change, FILE, Guarding, Left, State, TRASH, To, WAS, WAS_ZIP, What, ZIP, in_past},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

struct Drive {
    panel: Panel,
    own: Own,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    /// Whoever wants something that isn't done yet, by its ticket.
    asked: HashMap<Ticket, For>,
    blocks: Blocks,
    last_ticket: Ticket,
    /// How many disks were pulled out of each computer, as far as the windows have heard.
    pulled: HashMap<String, u32>,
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
        asked: HashMap::new(),
        blocks: Blocks::default(),
        last_ticket: 0,
        pulled: HashMap::new(),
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
                        Some(For::Flow(reply, answer)) => reply.answer(answer.of(went, &mut drive.own, ticket)),
                        None => {}
                    }
                }
                for (event, values) in std::mem::take(&mut drive.own.happened) {
                    drive.blocks.happened("", event, &values);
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
            News::Event(Event::Opened { view, lang }) => {
                // One that was here before is as it was
                self.windows.entry(view).or_insert_with(|| Window { lang, liking: self.liking.clone(), ..Default::default() });
            }
            News::Event(Event::Closed { view }) => drop(self.windows.remove(&view)),
            News::Event(Event::Blocks(said)) => {
                if let Some(call) = self.blocks.hear(said, blocks::offer) {
                    self.answer(call);
                }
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
        for (view, window) in &self.windows {
            let looks = window.looks(self.all.computers());
            self.all.look(&self.panel, *view, looks);
        }
        self.own.hears(&self.panel, self.all.looks());
        self.own.watch(|place| {
            ["event.file-added", "event.file-changed", "event.file-removed"].iter().any(|event| self.blocks.heard("", event, &json!({ "place": place })))
        });
        self.all.own_is(&self.panel, self.own.state());
        for (look, seen) in self.own.seen() {
            self.all.seen_is(&self.panel, look, seen);
        }
        self.panel.keep_running(self.own.guard.has_work());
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
                self.panel.say(*view, &ViewMessage::Toast { title, message: own.say("places.pulledNote"), variant: ToastVariant::Warning });
            }
        }
        for (view, window) in &mut self.windows {
            let root = window.draw(self.all.computers());
            self.panel.show(*view, root);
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
        // Whatever is chosen in a menu closes it
        window.menu = None;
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
            Act::Go | Act::Up => {
                let to: String = if act == Act::Up { split(&folder).0.into() } else { read(value) };
                // Where someone comes from is chosen there
                let rest = folder.strip_prefix(&to).map(|rest| rest.trim_start_matches('/')).and_then(|rest| rest.split('/').next());
                let from = rest.filter(|name| !name.is_empty()).map(|name| folders::join(&to, name));
                window.go(place, to, from.into_iter().collect());
            }
            Act::Open => {
                let Some(file) = first(value) else { return };
                let place = place_in(&file.list);
                if file.kind == FileKind::Folder {
                    return window.go(place, file.path, Vec::new());
                }
                let (computer, id) = place_of(&place);
                self.change(view, computer, "failed.open", To::Opened { place: id.into(), path: file.path }, Then::Nothing);
            }
            Act::Reveal => {
                if let Some(file) = first(value) {
                    window.go(place_in(&file.list), split(&file.path).0.into(), vec![file.path]);
                }
            }
            Act::Star(on) => {
                for (place, paths) in by_place(files(value)) {
                    let (computer, id) = place_of(&place);
                    self.change(view, computer, "failed.star", To::Star { place: id.into(), paths, on }, Then::Nothing);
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
                self.change(view, computer, "failed.rename", to, then);
            }
            Act::New => {
                let to = To::Make { place: id.into(), folder, name: window.say("files.newFolder") };
                self.change(view, computer, "failed.make", to, Then::Made { place: place.clone() });
            }
            Act::Trash => self.trash(view, files(value)),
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
                let files = files(value);
                let one = files.len() == 1 && files[0].kind == FileKind::File;
                for (place, paths) in by_place(files) {
                    let (computer, id) = place_of(&place);
                    let file = if one { format!("{FILE}/{id}/{}", paths[0]) } else { format!("{ZIP}/{id}/{}", json!(paths)) };
                    self.panel.say(view, &ViewMessage::Save { file: key(computer, &file) });
                }
            }
            Act::Undo => {
                if let Some(Back { computer, to }) = window.done.pop() {
                    for to in to {
                        self.change(view, &computer, "failed.undo", to.clone(), Then::Back { computer: computer.clone(), to });
                    }
                }
            }
            Act::Mode(mode) => window.show_as(mode),
            Act::Sort => window.sort_by(read(value)),
            Act::SortBy(by) => {
                // The newest and the largest come first
                let FileSort { by: was, down } = window.sort();
                window.sort_by(FileSort { by, down: if was == by { down } else { matches!(by, FileSortKey::Modified | FileSortKey::Size) } });
            }
            Act::SortDown(down) => window.sort_by(FileSort { down, ..window.sort() }),
            Act::Find => window.finding = Some(Finding { words: String::new(), everywhere: true }),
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
            Act::PhotosGo => window.photos.go_to(&read::<String>(value)),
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
                        Err(problem) => return self.all.toast(&self.panel, view, "failed.album", problem.say(&window.lang)),
                    },
                };
                let files = files.clone();
                window.dialogs.pop_front();
                window.photos.choose(false, false);
                let all = Rc::default();
                for (place, paths) in by_place(files) {
                    let (computer, id) = place_of(&place);
                    let then = Then::InAlbum { name: album.name.clone(), count: paths.len(), all: Rc::clone(&all) };
                    self.change(view, computer, "failed.album", To::PutInAlbum { album: album.clone(), place: id.into(), paths }, then);
                }
            }
            Act::TakeOut(album) => {
                let Some(album) = window.photos.album(&album) else { return };
                for (place, paths) in by_place(files(value)) {
                    let (computer, id) = place_of(&place);
                    let back = To::PutInAlbum { album: album.clone(), place: id.into(), paths: paths.clone() };
                    let to = To::TakeFromAlbum { album: album.id.clone(), place: id.into(), paths };
                    self.change(view, computer, "failed.album", to, Then::OutOfAlbum { computer: computer.into(), to: back });
                }
            }
            Act::AskRenameAlbum(album) => window.dialogs.push_back(Dialog::RenameAlbum { name: album.name.clone(), album }),
            Act::AskDeleteAlbum(album) => window.dialogs.push_back(Dialog::DeleteAlbum(album)),
            Act::RenameAlbum => {
                if let Some(Dialog::RenameAlbum { album, name }) = window.dialogs.front()
                    && !name.trim().is_empty()
                {
                    let album = AlbumInfo { name: name.trim().into(), ..album.clone() };
                    window.dialogs.pop_front();
                    self.set_album(view, album);
                }
            }
            Act::Menu(menu) => window.menu = Some(menu),
            Act::End(computer, job) => self.change(view, &computer, "failed.stop", To::End { job }, Then::Nothing),
            Act::Taken(what) => {
                if let Some(Dialog::Taken { computer, mut to, .. }) = window.dialogs.pop_front() {
                    if let To::Bring { taken, .. } = &mut to {
                        *taken = Some(what);
                    }
                    self.change(view, &computer, "failed.copy", to.clone(), Then::Brought { computer: computer.clone(), to });
                }
            }
            Act::Delete => match window.dialogs.pop_front() {
                Some(Dialog::Delete { place, paths, .. }) => {
                    let (computer, id) = place_of(&place);
                    self.change(view, computer, "failed.delete", To::Delete { place: id.into(), paths }, Then::Nothing);
                }
                Some(Dialog::DeleteAlbum(album)) => self.set_album(view, AlbumInfo { deleted: true, ..album }),
                Some(Dialog::Empty(files)) if files.is_empty() => {
                    for computer in self.all.computers().iter().filter(|own| own.away.is_none()).map(|own| own.info.id.clone()).collect::<Vec<_>>() {
                        let place = self.all.place_of(&computer).unwrap_or_default();
                        let places: Vec<_> = self.all.computers()[place].state.places.iter().filter(|own| own.available).map(|own| own.id.clone()).collect();
                        for place in places {
                            self.change(view, &computer, "failed.delete", To::Empty { place, ids: None }, Then::Nothing);
                        }
                    }
                }
                Some(Dialog::Empty(files)) => {
                    for (place, ids) in by_place(files) {
                        let (computer, id) = place_of(&place);
                        self.change(view, computer, "failed.delete", To::Empty { place: id.into(), ids: Some(ids) }, Then::Nothing);
                    }
                }
                _ => {}
            },
            Act::PutBack => {
                for (place, ids) in by_place(read(value)) {
                    let (computer, id) = place_of(&place);
                    self.change(view, computer, "failed.putBack", To::PutBack { place: id.into(), ids }, Then::Nothing);
                }
            }
            Act::AskEmpty => window.dialogs.push_back(Dialog::Empty(if value.is_array() { read(value) } else { Vec::new() })),
            Act::Unlink(place) => {
                let (computer, id) = place_of(&place);
                let own = self.all.computers().iter().find(|own| own.info.id == computer).and_then(|own| own.state.places.iter().find(|own| own.id == id));
                let then = Then::Unlinked { computer: computer.into(), name: own.map(|own| own.name.clone()).unwrap_or_default() };
                self.change(view, computer, "failed.unlink", To::Unlink { place: id.into() }, then);
            }
            Act::Eject(place) => {
                let (computer, id) = place_of(&place);
                let own = self.all.computers().iter().find(|own| own.info.id == computer).and_then(|own| own.state.places.iter().find(|own| own.id == id));
                let then = Then::Ejected { name: own.map(|own| own.name.clone()).unwrap_or_default() };
                self.change(view, computer, "failed.eject", To::Eject { place: id.into() }, then);
            }
            Act::LinkGo(_) | Act::LinkOpen | Act::LinkUp | Act::LinkChoose => {
                let Some(Dialog::Link { at, chosen }) = window.dialogs.front_mut() else { return };
                *at = match act {
                    Act::LinkChoose => {
                        *chosen = read(value);
                        return;
                    }
                    Act::LinkGo(Some(to)) => to,
                    Act::LinkOpen => key(place_of(at).0, &first(value).map(|file| file.path).unwrap_or_default()),
                    Act::LinkUp => match place_of(at) {
                        // The computers are above their folders
                        (_, "") if self.all.computers().len() > 1 => String::new(),
                        (computer, path) => key(computer, split(path).0),
                    },
                    _ => read(value),
                };
                chosen.clear();
            }
            Act::Link => {
                let Some(Dialog::Link { at, chosen }) = window.dialogs.front() else { return };
                let (computer, here) = place_of(at);
                let folders = if chosen.is_empty() { vec![here.to_string()] } else { paths(chosen) };
                let computer = computer.to_string();
                for folder in folders {
                    self.change(view, &computer, "failed.link", To::Link { folder }, Then::Linked { computer: computer.clone() });
                }
            }
            Act::CloseMenu => {}
            Act::AskGuard(at) => {
                let (place, path) = match at {
                    Some(at) => at,
                    None => first(value).map(|file| (place_in(&file.list), file.path)).unwrap_or_default(),
                };
                window.ask_guard(self.all.computers(), place, path);
            }
            Act::Every | Act::Kept | Act::KeptIn => {
                let Some(Dialog::Guard { place, path, every_hours, keep, at }) = window.dialogs.front_mut() else { return };
                let value: String = read(value);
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
                    self.change(view, &computer, "failed.guard", To::Change { id, what }, Then::Changed);
                }
            }
            Act::Folder(place, folder) => window.go(place, folder, Vec::new()),
            Act::Guard => {
                let Some(Dialog::Guard { place, path, every_hours, keep, at }) = window.dialogs.pop_front() else { return };
                let (computer, id) = place_of(&place);
                let name = window.name_of(self.all.computers(), &place, &path);
                let to = To::Guard { place: id.into(), path, every_hours, keep, at };
                self.change(view, computer, "failed.guard", to, Then::Guarded { name });
            }
            Act::Change(computer, id, what) => {
                let own = self.all.computers().iter().find(|own| own.info.id == computer).and_then(|own| own.state.guarded.iter().find(|own| own.id == id));
                let then = match own.filter(|_| what == Guarding::Stop) {
                    Some(own) => {
                        window.dialogs.retain(|own| !matches!(own, Dialog::Guard { .. }));
                        Then::Stopped { name: window.name_of(self.all.computers(), &key(&computer, &own.place), &own.path) }
                    }
                    None => Then::Nothing,
                };
                window.dialogs.retain(|own| !matches!(own, Dialog::Forget { .. }));
                self.change(view, &computer, "failed.guard", To::Change { id, what }, then);
            }
            Act::AskForget(computer, id) => window.dialogs.push_back(Dialog::Forget { computer, id }),
            Act::Versions(at) => {
                let at = match at {
                    Some(at) => at,
                    None => first(value).map(|file| (place_in(&file.list), file.path)).unwrap_or_default(),
                };
                window.dialogs.clear();
                window.look_back(self.all.computers(), &at.0, &at.1);
            }
            Act::VersionsOf(at) => {
                let (computer, target) = place_of(&at);
                window.dialogs.clear();
                window.past = Some(Past { computer: computer.into(), target: target.into(), ..Default::default() });
            }
            // These are for a window that looks back
            Act::At | Act::Choose | Act::Restore | Act::AskRemove(_) | Act::Remove => {}
            Act::CloseDialog => drop(window.dialogs.pop_front()),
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
                let at: String = read(value.clone());
                if at.is_empty() {
                    let (computer, target) = (past.computer.clone(), past.target.clone());
                    let own = computers.iter().find(|own| own.info.id == computer).and_then(|own| own.state.guarded.iter().find(|own| own.id == target));
                    match own {
                        Some(own) => {
                            let inside = past.folder.clone();
                            window.go(key(&computer, &own.place), [own.path.as_str(), &inside].join("/").trim_matches('/').into(), Vec::new());
                        }
                        None => window.past = None,
                    }
                } else {
                    // Those that were there too stay chosen
                    window.chosen = std::mem::take(&mut past.chosen);
                    past.at = Some(at);
                }
            }
            Act::Go | Act::Up => {
                past.folder = if *act == Act::Up { split(&past.folder).0.into() } else { read(value.clone()) };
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
            Act::Restore => {
                let Some((at, own)) = shown else { return true };
                let (computer, place, top) = (past.computer.clone(), own.place.clone(), own.path.clone());
                // From a menu they're said, and beside the files they're those that are chosen
                let chosen = if value.is_null() { past.chosen.clone() } else { paths(&files(value.clone())) };
                let mut folders: BTreeMap<String, Vec<String>> = BTreeMap::new();
                for path in outermost(&chosen) {
                    folders.entry(split(path).0.into()).or_default().push(path.into());
                }
                if folders.is_empty() {
                    folders.insert(past.folder.clone(), Vec::new());
                }
                for (was_in, paths) in folders {
                    let folder = [top.as_str(), &was_in].join("/").trim_matches('/').to_string();
                    let to = To::Bring { place: place.clone(), folder, what: What::Was { at: at.clone(), folder: was_in, paths }, taken: None };
                    self.change(view, &computer, "failed.restore", to.clone(), Then::Brought { computer: computer.clone(), to });
                }
            }
            Act::AskRemove(at) => window.dialogs.push_back(Dialog::Remove { at: at.clone() }),
            Act::Remove => {
                let Some(Dialog::Remove { at }) = window.dialogs.pop_front() else { return true };
                let (computer, target) = (past.computer.clone(), past.target.clone());
                let (place, id) = place_of(&at);
                let to = To::RemoveBackup(BackupAt { place: place.into(), target: Some(target), id: id.into() });
                self.change(view, &computer, "failed.remove", to, Then::Nothing);
            }
            _ => return false,
        }
        true
    }

    /// An album can have photos on any computer, so all that are here hear what became of it.
    fn set_album(&mut self, view: u64, album: AlbumInfo) {
        // The last change counts, also when a clock is behind
        let album = AlbumInfo { changed: now().max(album.changed + 1), ..album };
        for computer in self.all.computers().iter().filter(|own| own.away.is_none()).map(|own| own.info.id.clone()).collect::<Vec<_>>() {
            self.change(view, &computer, "failed.album", To::SetAlbum(album.clone()), Then::Nothing);
        }
    }

    /// Says how many photos are in an album now, once all that go there at once are.
    fn say_added(&self, view: u64, name: &str, count: usize, all: Rc<Cell<usize>>) {
        all.set(all.get() + count);
        if let Some(window) = self.windows.get(&view)
            && let Some(all) = Rc::into_inner(all).map(Cell::into_inner).filter(|own| *own > 0)
        {
            self.panel.say(view, &ViewMessage::Toast { title: window.added(all, name), message: String::new(), variant: ToastVariant::Success });
        }
    }

    fn trash(&mut self, view: u64, files: Vec<FileRef>) {
        for (place, paths) in by_place(files) {
            let (computer, id) = place_of(&place);
            let to = To::Trash { place: id.into(), paths: paths.clone() };
            self.change(view, computer, "failed.trash", to, Then::Trashed { place: place.clone(), paths });
        }
    }

    fn upload(&mut self, view: u64, place: &str, folder: String, offered: FilesOffered) {
        let own = self.all.computers()[0].info.id.clone();
        let (computer, id) = place_of(place);
        let then = Then::Uploaded { offer: offered.offer.clone() };
        let what = What::Offered { computer: own, view, offered };
        self.change(view, computer, "failed.upload", To::Bring { place: id.into(), folder, what, taken: None }, then);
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
        let title = if keep { "failed.copy" } else { "failed.move" };
        self.change(view, computer, title, to.clone(), Then::Brought { computer: computer.into(), to });
    }

    /// Has something done on one of the computers.
    fn change(&mut self, view: u64, computer: &str, title: &'static str, to: To, then: Then) {
        let Some(place) = self.all.place_of(computer) else { return self.undone(view, then) };
        let lang = self.windows.get(&view).map(|window| window.lang.clone()).unwrap_or_default();
        if let Some((asker, change)) = self.all.ask(&self.panel, place, Change { lang, to }, Asked { view, title, then }) {
            self.carry_out(asker, change);
        }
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
            Then::Uploaded { offer } => self.panel.say(view, &ViewMessage::Taken { offer, undone: false, why: String::new() }),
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
                    window.keep(Back { computer, to: vec![To::Trash { place, paths }] });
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
        self.change(view, from, "failed.leave", To::Leave { place: place.clone(), paths: were.clone(), was: was.clone() }, then);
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
            self.change(view, computer, "failed.star", To::Star { place: place.clone(), paths, on: true }, Then::Nothing);
        }
        for (album, paths) in left.albums {
            let to = To::PutInAlbum { album, place: place.clone(), paths: paths.iter().filter_map(now).collect() };
            self.change(view, computer, "failed.album", to, Then::Nothing);
        }
    }

    fn done(&mut self, view: u64, then: Then, said: Value) {
        // These go on without the window
        match &then {
            Then::Brought { computer, to } | Then::Back { computer, to } => {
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
            Then::OutOfAlbum { computer, to } => window.keep(Back { computer, to: vec![to] }),
            Then::Uploaded { offer } => self.panel.say(view, &ViewMessage::Taken { offer, undone: false, why: String::new() }),
            Then::Made { place } => {
                let path: String = read(said);
                let (computer, id) = place_of(&place);
                window.keep(Back { computer: computer.into(), to: vec![To::Trash { place: id.into(), paths: vec![path.clone()] }] });
                if window.liking.place == place {
                    (window.chosen, window.renaming) = (vec![path], true);
                }
            }
            Then::Renamed { place, was } => {
                let path: String = read(said);
                let (computer, id) = place_of(&place);
                window.keep(Back { computer: computer.into(), to: vec![To::Rename { place: id.into(), path: path.clone(), name: was }] });
                if window.liking.place == place {
                    (window.chosen, window.renaming) = (vec![path], false);
                }
            }
            Then::Back { .. } => {
                // Nothing deletes for good by taking something back
                if let Some(why) = said["cannot"].as_str() {
                    self.all.toast(&self.panel, view, "failed.undo", why.into());
                }
            }
            Then::Linked { computer } => {
                window.dialogs.retain(|own| !matches!(own, Dialog::Link { .. }));
                window.go(key(&computer, &read::<String>(said)), String::new(), Vec::new());
            }
            Then::Unlinked { computer, name } => {
                let computers = self.all.computers();
                let title = WORDS.get(&window.lang, "places.unlinked", &[("name", &name)]);
                let message = match computers.iter().find(|own| own.info.id == computer).filter(|_| computers.len() > 1) {
                    Some(own) => WORDS.get(&window.lang, "places.stillOn", &[("computer", &own.info.name)]),
                    None => window.say("places.stillHere"),
                };
                self.panel.say(view, &ViewMessage::Toast { title, message, variant: ToastVariant::Success });
            }
            Then::Guarded { name } => {
                let title = WORDS.get(&window.lang, "guard.begun", &[("name", &name)]);
                self.panel.say(view, &ViewMessage::Toast { title, message: String::new(), variant: ToastVariant::Success });
            }
            Then::Stopped { name } => {
                let title = WORDS.get(&window.lang, "guard.stopped", &[("name", &name)]);
                self.panel.say(view, &ViewMessage::Toast { title, message: window.say("guard.stoppedNote"), variant: ToastVariant::Success });
            }
            Then::Ejected { name } => {
                let title = WORDS.get(&window.lang, "places.ejected", &[("name", &name)]);
                self.panel.say(view, &ViewMessage::Toast { title, message: String::new(), variant: ToastVariant::Success });
            }
            Then::Trashed { place, paths } => match said["cannot"].as_str() {
                Some(why) => window.dialogs.push_back(Dialog::Delete { place, paths, why: why.into() }),
                None => {
                    let (computer, id) = place_of(&place);
                    window.keep(Back { computer: computer.into(), to: vec![To::PutBack { place: id.into(), ids: read(said) }] });
                }
            },
            Then::Left { computer, to, paths, back: can } => {
                if can {
                    window.keep(back(computer, to, paths));
                }
            }
            Then::Brought { computer, to } => match serde_json::from_value(said) {
                Ok(Brought::Taken(names)) => window.dialogs.push_back(Dialog::Taken { computer, to, names }),
                Ok(Brought::Here { paths, .. }) => {
                    // They're chosen where they are again
                    if let (Some(_), To::Bring { place, folder, what: What::Was { .. }, .. }) = (&window.past, &to) {
                        window.go(key(&computer, place), folder.clone(), paths.clone());
                    }
                    window.keep(back(computer, to, paths));
                }
                Ok(Brought::Not) => {}
                Err(error) => eprintln!("not how bringing files goes: {error}"),
            },
        }
    }
}

/// What takes back that these were brought to a computer.
fn back(computer: String, to: To, paths: Vec<String>) -> Back {
    let To::Bring { place, what, .. } = to else { return Back { computer, to: Vec::new() } };
    let What::Files { computer: from, place: was_in, paths: were, keep: false } = what else {
        return Back { computer, to: vec![To::Trash { place, paths }] };
    };
    // Each goes to the folder it was in
    let mut folders: BTreeMap<String, Vec<String>> = BTreeMap::new();
    outermost(&were).into_iter().zip(paths).for_each(|(was, path)| folders.entry(split(was).0.into()).or_default().push(path));
    let what = |paths| What::Files { computer: computer.clone(), place: place.clone(), paths, keep: false };
    let to = folders.into_iter().map(|(folder, paths)| To::Bring { place: was_in.clone(), folder, what: what(paths), taken: Some(Taken::Both) });
    Back { to: to.collect(), computer: from }
}

/// Milliseconds since 1970.
fn now() -> u64 {
    folders::milliseconds(SystemTime::now())
}

/// A view says one file, or all that are chosen.
fn files(value: Value) -> Vec<FileRef> {
    let files = if value.is_array() { read(value) } else { vec![read(value)] };
    files.into_iter().map(settled).collect()
}

fn first(value: Value) -> Option<FileRef> {
    files(value).into_iter().next()
}

fn by_place(files: Vec<FileRef>) -> BTreeMap<String, Vec<String>> {
    let mut all: BTreeMap<String, Vec<String>> = BTreeMap::new();
    files.into_iter().for_each(|file| all.entry(place_in(&file.list)).or_default().push(file.path));
    all
}
