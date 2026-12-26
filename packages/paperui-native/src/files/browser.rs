//! All folders of something as a tree, and the file of them that's open, in which text is written. Everything around
//! the tree is drawn by the view that it's in.
use std::{collections::HashSet, rc::Rc};

use futures_channel::oneshot;
use gpui::{prelude::FluentBuilder, *};
use paper::{Action, FileKind, FileRef, FileRow, FilesPut, Node, PaperFileBrowser, ViewMessage};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    Carried, Handed, SPRING,
    fetch::Fetches,
    listing::{Branch, Listing},
    preview::{
        photo::{Photo, Read},
        writing::{AGAIN, Contents},
    },
};
use crate::{
    Out, WORDS,
    draw::{chevron, drop_ring, icon, loader},
    input::{Input, Typed},
    motion::toward,
    tint,
    tokens::{self as t, Theme},
    view::{Act, Send},
};

/// The largest file that's shown, in bytes.
const MOST: u64 = 2 * 1024 * 1024;

/// What's done with what's drawn around the tree.
#[derive(Serialize, Deserialize)]
pub enum Does {
    Refresh,
    Save,
    Revert,
    /// Reads the file again.
    Reload,
    Wrap,
    Number,
    CopyPath,
    /// The file's own menu.
    Menu,
    CloseMenu,
    /// Something in the menu of what's in the tree, or a button over it, which the panel does.
    Theirs(Action),
    // What someone may answer when there are changes
    Stay,
    Discard,
    SaveFirst,
}

/// What someone wanted to do when they were asked about their changes.
#[derive(Clone)]
enum Then {
    Open(String),
    Reload,
    Leave(Rc<dyn Fn(&mut App)>),
}

/// The menu that's open.
#[derive(Clone, PartialEq)]
pub enum Menu {
    File,
    /// Of this one in the tree, or of the tree itself.
    Tree(Option<FileRef>),
}

pub struct Notice {
    pub words: String,
    pub is_bad: bool,
    /// The file is something else than what's written here, so it can be read again.
    pub reloads: bool,
}

pub enum Shown {
    Loading,
    Failed(String),
    Unavailable(String),
    Photo(Entity<Photo>),
    Text(Text),
}

pub struct Text {
    pub input: Entity<Input>,
    file: Contents,
    pub saving: bool,
    _hears: [Subscription; 2],
}

/// The file that's open.
pub struct Open {
    pub path: String,
    pub shown: Shown,
    /// How it was listed when it was read.
    listed: Option<(Option<u64>, Option<u64>)>,
    /// It's read again, or was just now.
    checking: Option<Task<()>>,
    /// Reads it, or saves it.
    doing: Task<()>,
}

pub struct FileBrowser {
    pub own: PaperFileBrowser,
    lang: SharedString,
    send: Send,
    /// Asks about changes before it tells the panel something.
    act: Act,
    fetches: Fetches,
    listing: Listing,
    rows: Vec<Branch>,
    /// They aren't what the listing says anymore.
    stale: bool,
    list: ListState,
    /// The folders that are open in the tree, also in ones that aren't.
    folders: HashSet<String>,
    chosen: Option<String>,
    /// The one that the keys are on.
    lead: String,
    pub open: Option<Open>,
    pub wraps: bool,
    pub numbered: bool,
    pub notice: Option<Notice>,
    pub menu: Option<Menu>,
    pub pointer: Point<Pixels>,
    /// The folder that something dragged would go to.
    over: Option<String>,
    /// Opens that one when it's held there.
    spring: Option<Task<()>>,
    then: Option<Then>,
    focus: FocusHandle,
    /// It's as high as what's in it, when there's room for more.
    is_short: bool,
}

/// What's drawn before a file's name.
fn symbol(name: &str) -> &'static str {
    let name = name.to_lowercase();
    match name.rsplit_once('.').filter(|(own, _)| !own.is_empty()).map_or("", |(_, ending)| ending) {
        "yml" | "yaml" | "toml" | "properties" | "conf" | "cfg" | "ini" | "hocon" => "settings",
        "json" | "json5" | "mcmeta" => "data_object",
        "txt" | "md" => "description",
        "log" => "article",
        "js" | "mjs" | "ts" | "java" | "kt" | "py" | "lua" | "sk" => "code",
        "html" | "xml" => "html",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" => "image",
        "jar" | "zip" | "gz" | "mrpack" => "folder_zip",
        "db" | "sqlite" | "dat" | "nbt" | "mca" | "mcr" => "database",
        "sh" | "bat" | "cmd" | "ps1" => "terminal",
        "lock" => "lock",
        _ => "draft",
    }
}

fn is_picture(name: &str) -> bool {
    [".png", ".jpg", ".jpeg", ".gif", ".webp"].iter().any(|own| name.to_lowercase().ends_with(own))
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or_default()
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

impl FileBrowser {
    pub fn new(own: &PaperFileBrowser, lang: SharedString, send: Send, act: Act, fetches: Fetches, cx: &mut Context<Self>) -> Self {
        Self {
            listing: Listing::new(vec![own.list.clone()], String::new(), &lang, fetches.clone(), cx).telling(),
            own: own.clone(),
            lang,
            send,
            act,
            fetches,
            rows: Vec::new(),
            stale: true,
            list: ListState::new(0, ListAlignment::Top, px(200.)),
            folders: HashSet::new(),
            chosen: None,
            lead: String::new(),
            open: None,
            wraps: false,
            numbered: true,
            notice: None,
            menu: None,
            pointer: Point::default(),
            over: None,
            spring: None,
            then: None,
            focus: cx.focus_handle().tab_stop(true),
            is_short: false,
        }
    }

    pub fn say(&self, key: &str) -> String {
        self.say_of(key, &[])
    }

    fn say_of(&self, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.lang, &format!("files.browser.{key}"), values)
    }

    /// Something about a stream. False when it's of something else.
    pub fn hear(&mut self, news: impl Fn(&mut Listing) -> bool, cx: &mut Context<Self>) -> bool {
        let is_own = news(&mut self.listing);
        if is_own {
            self.stale = true;
            cx.notify();
        }
        is_own
    }

    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.listing.close(cx);
    }

    /// Takes in what's new, once a frame at most.
    pub fn settle(&mut self, own: &PaperFileBrowser, is_short: bool, cx: &mut Context<Self>) {
        self.own.clone_from(own);
        self.is_short = is_short;
        // What was there stays until there's something else
        if !self.stale || !self.listing.is_known() && !self.rows.is_empty() {
            return;
        }
        self.stale = false;
        let rows = self.listing.tree();
        let same = self.rows.iter().zip(&rows).take_while(|(old, new)| old == new).count();
        let (old, new) = (&self.rows[same..], &rows[same..]);
        let after = old.iter().rev().zip(new.iter().rev()).take_while(|(old, new)| old == new).count();
        self.list.splice(same..self.rows.len() - after, new.len() - after);
        self.rows = rows;
        let (listed, first) = (self.listed(&self.lead).is_some(), self.files().next().map(|row| row.path.clone()));
        if !listed {
            self.lead = first.unwrap_or_default();
        }
        let now = self.open.as_ref().and_then(|open| Some((open.listed, self.listed(&open.path)?)));
        if now.is_some_and(|(then, now)| then != Some(now)) {
            self.check(cx);
        }
    }

    fn files(&self) -> impl Iterator<Item = &Rc<FileRow>> {
        self.rows.iter().filter_map(|row| if let Branch::File { row, .. } = row { Some(row) } else { None })
    }

    fn listed(&self, path: &str) -> Option<(Option<u64>, Option<u64>)> {
        self.files().find(|row| row.path == path).map(|row| (row.size, row.modified))
    }

    fn turn(&mut self, folder: &str, open: bool, cx: &mut Context<Self>) {
        if open {
            self.folders.insert(folder.into());
            // Those in it that were open are again
            let inside = format!("{folder}/");
            let mut again: Vec<String> = self.folders.iter().filter(|own| own.starts_with(&inside)).cloned().collect();
            again.sort();
            self.listing.open((0, folder.into()), cx);
            for own in again {
                if self.listing.is_open(&(0, parent(&own).into())) {
                    self.listing.open((0, own), cx);
                }
            }
        } else {
            self.folders.remove(folder);
            self.listing.shut(&(0, folder.into()), cx);
        }
        self.stale = true;
        cx.notify();
    }

    fn press(&mut self, path: &str, kind: FileKind, cx: &mut Context<Self>) {
        self.lead = path.into();
        self.chosen = Some(path.into());
        match kind {
            FileKind::Folder => self.turn(path, !self.folders.contains(path), cx),
            FileKind::File => {
                let is_there = self.open.as_ref().is_some_and(|own| own.path == path && !matches!(own.shown, Shown::Failed(_)));
                if !is_there {
                    self.ask(Then::Open(path.into()), cx);
                }
            }
        }
        cx.notify();
    }

    // ---------- the file that's open ----------

    fn load(&mut self, path: String, cx: &mut Context<Self>) {
        self.notice = None;
        let (listed, name) = (self.listed(&path), file_name(&path).to_string());
        let too_large = listed.and_then(|own| own.0).is_some_and(|size| size > MOST);
        let shown = if too_large { Shown::Unavailable(self.say_of("tooLarge", &[("name", &name)])) } else { Shown::Loading };
        let doing = if too_large { Task::ready(()) } else { self.read(&path, name, cx) };
        self.open = Some(Open { path, shown, listed, checking: None, doing });
        cx.notify();
    }

    fn read(&self, path: &str, name: String, cx: &mut Context<Self>) -> Task<()> {
        let got = self.fetches.whole(format!("{}/{path}", self.own.source), None, cx);
        let lang = self.lang.clone();
        cx.spawn(async move |own, cx| {
            let shown = match got.await {
                Err(why) => Err(why),
                Ok(file) if is_picture(&name) => {
                    let read = cx.background_executor().spawn(async move { Read::photo(&file).map_err(|error| error.to_string()) }).await;
                    read.map(|read| Shown::Photo(cx.new(|_| Photo::new(read, lang))))
                }
                Ok(file) => Ok(Contents::read(file).map_or_else(
                    || Shown::Unavailable(WORDS.get(&lang, "files.browser.notText", &[("name", &name)])),
                    |file| {
                        let input = cx.new(|cx| Input::code(&name, file.text.clone(), lang.clone(), cx));
                        Shown::Text(Text { _hears: [Subscription::new(|| {}), Subscription::new(|| {})], input, file, saving: false })
                    },
                )),
            };
            // quiet: it isn't in view anymore
            let _ = own.update(cx, |own, cx| own.arrive(shown.unwrap_or_else(Shown::Failed), cx));
        })
    }

    fn arrive(&mut self, mut shown: Shown, cx: &mut Context<Self>) {
        if let Shown::Text(text) = &mut shown {
            text.input.update(cx, |own, cx| own.arrange(self.wraps, self.numbered, cx));
            let changed = cx.subscribe(&text.input, |own, _, typed, _| {
                // It isn't what was saved anymore
                if matches!(typed, Typed::Changed) && own.notice.as_ref().is_some_and(|own| !own.is_bad) {
                    own.notice = None;
                }
            });
            text._hears = [changed, cx.observe(&text.input, |_, _, cx| cx.notify())];
        }
        if let Some(open) = &mut self.open {
            open.shown = shown;
        }
        cx.notify();
    }

    pub fn text(&self) -> Option<&Text> {
        self.open.as_ref().and_then(|open| if let Shown::Text(text) = &open.shown { Some(text) } else { None })
    }

    fn text_mut(&mut self) -> Option<&mut Text> {
        self.open.as_mut().and_then(|open| if let Shown::Text(text) = &mut open.shown { Some(text) } else { None })
    }

    pub fn is_dirty(&self, cx: &App) -> bool {
        self.text().is_some_and(|text| text.input.read(cx).text != text.file.text)
    }

    pub fn is_saving(&self) -> bool {
        self.text().is_some_and(|text| text.saving)
    }

    /// The list says something else of the open file, so it's read again, but not all the time.
    fn check(&mut self, cx: &mut Context<Self>) {
        let listed = self.open.as_ref().and_then(|open| self.listed(&open.path));
        let Some(open) = self.open.as_mut().filter(|open| open.checking.is_none()) else { return };
        open.listed = listed;
        let Shown::Text(text) = &open.shown else {
            if !matches!(open.shown, Shown::Loading) {
                let path = open.path.clone();
                self.load(path, cx);
            }
            return;
        };
        if text.saving {
            return;
        }
        let got = self.fetches.whole(format!("{}/{}", self.own.source, open.path), None, cx);
        open.checking = Some(cx.spawn(async move |own, cx| {
            // quiet: opening or saving it says what's wrong
            if let Ok(file) = got.await {
                // quiet: it isn't in view anymore
                let _ = own.update(cx, |own, cx| own.is_now(file, cx));
            }
            cx.background_executor().timer(AGAIN).await;
            // quiet: the same
            let _ = own.update(cx, |own, cx| {
                if let Some(open) = &mut own.open {
                    open.checking = None;
                }
                own.stale = true;
                cx.notify();
            });
        }));
    }

    fn is_now(&mut self, file: Vec<u8>, cx: &mut Context<Self>) {
        let is_dirty = self.is_dirty(cx);
        let Some(text) = self.text_mut().filter(|text| !text.saving) else { return };
        let now = Contents::read(file);
        match now {
            Some(now) if now.text == text.file.text => text.file = now,
            _ if is_dirty => {
                let name = self.name().to_string();
                self.notice = Some(Notice { words: self.say_of("changedElsewhere", &[("name", &name)]), is_bad: true, reloads: true });
            }
            Some(now) => {
                text.input.update(cx, |own, cx| own.renew(now.text.clone(), cx));
                text.file = now;
                self.notice = None;
            }
            None => self.reload(cx),
        }
        cx.notify();
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        if let Some(path) = self.open.as_ref().map(|open| open.path.clone()) {
            self.load(path, cx);
        }
    }

    pub fn name(&self) -> &str {
        self.open.as_ref().map_or("", |open| file_name(&open.path))
    }

    /// What it's written in.
    pub fn language(&self) -> String {
        let name = self.name().to_lowercase();
        let own = match name.rsplit_once('.').map_or("", |(_, ending)| ending) {
            "yml" | "yaml" => "YAML",
            "toml" => "TOML",
            "ini" => "INI",
            "json" | "mcmeta" => "JSON",
            "json5" => "JSON5",
            "md" => "Markdown",
            "js" | "mjs" => "JavaScript",
            "ts" => "TypeScript",
            "html" => "HTML",
            "xml" => "XML",
            "svg" => "SVG",
            "css" => "CSS",
            "sk" => "Skript",
            "properties" => return self.say("languages.properties"),
            "sh" => return self.say("languages.shell"),
            "conf" | "cfg" => return self.say("languages.config"),
            "log" => return self.say("languages.log"),
            _ => return self.say("languages.plainText"),
        };
        own.into()
    }

    /// Where the file is, or what's chosen in the tree when none is open.
    pub fn way(&self) -> Vec<String> {
        let path = self.open.as_ref().map(|open| &open.path).or(self.chosen.as_ref());
        let steps = path.into_iter().flat_map(|path| path.split('/')).map(String::from);
        std::iter::once(self.own.root_label.clone()).chain(steps).collect()
    }

    /// The name of the folder that's chosen, if it is one.
    pub fn folder(&self) -> Option<&str> {
        self.chosen.as_ref().filter(|path| self.folders.contains(*path)).map(|path| file_name(path))
    }

    /// Where something new goes: the folder that's chosen, or the one that the chosen file is in.
    fn aim(&self) -> &str {
        let chosen = self.chosen.as_ref().and_then(|path| self.files().find(|row| row.path == *path));
        chosen.map_or("", |row| if row.kind == FileKind::Folder { &row.path } else { parent(&row.path) })
    }

    fn folder_ref(&self, path: &str) -> FileRef {
        FileRef { list: self.own.list.clone(), path: path.into(), kind: FileKind::Folder }
    }

    /// `then` is done once it's saved, if that's still all there is.
    fn save(&mut self, then: Option<Then>, cx: &mut Context<Self>) {
        let (on, list, not_saved) = (self.own.on_save.clone(), self.own.list.clone(), self.say("notSaved"));
        let (send, saved, is_dirty) = (self.send.clone(), self.own.saved.clone(), self.is_dirty(cx));
        let Some(open) = &mut self.open else { return };
        let Shown::Text(text) = &mut open.shown else { return };
        if text.saving || !is_dirty {
            return;
        }
        text.saving = true;
        let now = text.file.with(&text.input.read(cx).text);
        let (done, went) = oneshot::channel();
        let file = FileRef { list, path: open.path.clone(), kind: FileKind::File };
        send(Out::Save { on, file, now: now.bytes.clone(), was: text.file.bytes.clone(), done }, cx);
        open.doing = cx.spawn(async move |own, cx| {
            // Nobody says anything once the panel is gone
            let went = went.await.unwrap_or_else(|_| Err(String::new()));
            // quiet: it isn't in view anymore
            let _ = own.update(cx, |own, cx| {
                let is_saved = went.is_ok();
                if let Some(text) = own.text_mut() {
                    text.saving = false;
                    if is_saved {
                        text.file = now;
                    }
                }
                own.notice = Some(match went {
                    Ok(()) => Notice { words: saved, is_bad: false, reloads: false },
                    Err(why) => Notice { words: if why.is_empty() { not_saved } else { why }, is_bad: true, reloads: true },
                });
                if let Some(then) = then.filter(|_| is_saved && !own.is_dirty(cx)) {
                    own.go(then, cx);
                }
                cx.notify();
            });
        });
        self.notice = None;
        cx.notify();
    }

    fn revert(&mut self, cx: &mut Context<Self>) {
        if let Some(text) = self.text() {
            let was = text.file.text.clone();
            text.input.update(cx, |own, cx| own.renew(was, cx));
        }
        self.notice = None;
    }

    // ---------- leaving it ----------

    /// Does it, unless there are changes: then it's asked first what to do about those.
    fn ask(&mut self, then: Then, cx: &mut Context<Self>) {
        if self.is_dirty(cx) {
            self.then = Some(then);
            cx.notify();
        } else {
            self.go(then, cx);
        }
    }

    pub fn leave(&mut self, then: Rc<dyn Fn(&mut App)>, cx: &mut Context<Self>) {
        self.ask(Then::Leave(then), cx);
    }

    /// The tree is all there is again.
    pub fn close_file(&mut self, cx: &mut Context<Self>) {
        (self.open, self.notice) = (None, None);
        cx.notify();
    }

    pub fn is_asking(&self) -> bool {
        self.then.is_some()
    }

    fn go(&mut self, then: Then, cx: &mut Context<Self>) {
        match then {
            Then::Open(path) => self.load(path, cx),
            Then::Reload => self.reload(cx),
            // Later, as it can be about what this is in
            Then::Leave(then) => cx.defer(move |cx| then(cx)),
        }
        cx.notify();
    }

    /// What was done with something around the tree.
    pub fn on_own(&mut self, out: Out, cx: &mut Context<Self>) {
        let menu = self.menu.take();
        cx.notify();
        let on = match &out {
            Out::Say(ViewMessage::Act { on, .. }) | Out::Offer { on, .. } => on.clone(),
            _ => return,
        };
        let does = match on.read() {
            Ok(does) => does,
            Err(error) => return eprintln!("paperboard: something around files said something else: {error}"),
        };
        match does {
            Does::Refresh => {
                self.listing.again(cx);
                self.stale = true;
            }
            Does::Save => self.save(None, cx),
            Does::Revert => self.revert(cx),
            Does::Reload => self.ask(Then::Reload, cx),
            Does::Wrap | Does::Number => {
                (self.wraps, self.numbered) = (self.wraps != matches!(does, Does::Wrap), self.numbered != matches!(does, Does::Number));
                if let Some(text) = self.text() {
                    text.input.update(cx, |own, cx| own.arrange(self.wraps, self.numbered, cx));
                }
            }
            Does::CopyPath => {
                if let Some(open) = &self.open {
                    cx.write_to_clipboard(ClipboardItem::new_string(open.path.clone()));
                    self.notice = Some(Notice { words: self.say("pathCopied"), is_bad: false, reloads: false });
                }
            }
            Does::Menu => self.menu = (menu != Some(Menu::File)).then_some(Menu::File),
            Does::CloseMenu => {}
            Does::Theirs(on) => {
                let about = match menu {
                    Some(Menu::Tree(about)) => about,
                    _ => {
                        let folder = self.aim().to_string();
                        if !folder.is_empty() {
                            self.turn(&folder, true, cx);
                        }
                        Some(self.folder_ref(&folder))
                    }
                };
                match out {
                    Out::Offer { files, .. } => {
                        (self.send)(Out::Offer { on, put: Some(about.map(|file| file.path).unwrap_or_default()), files }, cx);
                    }
                    _ => self.act.send(&on, json!(about.into_iter().collect::<Vec<_>>()), cx),
                }
            }
            Does::Stay => self.then = None,
            Does::Discard => {
                self.revert(cx);
                self.then.take().into_iter().for_each(|then| self.go(then, cx));
            }
            Does::SaveFirst => {
                let then = self.then.take();
                self.save(then, cx);
            }
        }
    }

    /// What's in the menu of the tree that's open.
    pub fn tree_menu(&self) -> Option<&[Node]> {
        Some(match self.menu.as_ref()? {
            Menu::File => return None,
            Menu::Tree(None) => &self.own.space_menu,
            Menu::Tree(Some(file)) if file.kind == FileKind::Folder => &self.own.folder_menu,
            Menu::Tree(Some(_)) => &self.own.file_menu,
        })
    }

    /// Keys while someone writes.
    pub fn typing_key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let held = event.keystroke.modifiers;
        if event.keystroke.key == "s" && if cfg!(target_os = "macos") { held.platform } else { held.control } {
            cx.stop_propagation();
            self.save(None, cx);
        }
    }

    // ---------- the tree ----------

    fn key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() {
            return;
        }
        let all: Vec<(Rc<FileRow>, usize)> =
            self.rows.iter().filter_map(|row| if let Branch::File { row, depth, .. } = row { Some((row.clone(), *depth)) } else { None }).collect();
        let Some(at) = all.iter().position(|(row, _)| row.path == self.lead) else { return };
        let (row, depth) = &all[at];
        let (is_folder, is_open) = (row.kind == FileKind::Folder, self.folders.contains(&row.path));
        let to = match event.keystroke.key.as_str() {
            "down" => at + 1,
            "up" => at.saturating_sub(1),
            "home" => 0,
            "end" => all.len() - 1,
            "right" if is_folder && !is_open => {
                self.turn(&row.path, true, cx);
                at
            }
            "right" if is_folder && all.get(at + 1).is_some_and(|own| own.1 > *depth) => at + 1,
            "left" if is_folder && is_open => {
                self.turn(&row.path, false, cx);
                at
            }
            "left" => all.iter().position(|(own, _)| own.path == parent(&row.path)).unwrap_or(at),
            "right" => at,
            "enter" | "space" => {
                self.press(&row.path, row.kind, cx);
                at
            }
            _ => return,
        };
        cx.stop_propagation();
        self.lead.clone_from(&all[to.min(all.len() - 1)].0.path);
        let place = self.rows.iter().position(|row| matches!(row, Branch::File { row, .. } if row.path == self.lead));
        place.into_iter().for_each(|place| self.list.scroll_to_reveal_item(place));
        cx.notify();
    }

    // ---------- dragging ----------

    /// The folder that something let go here would go to, and whether that would copy it. Beside a file it's the one
    /// that this is in.
    fn target(&self, at: Point<Pixels>, carried: Option<&Carried>, held: Modifiers) -> Option<(String, bool)> {
        let place = (0..self.rows.len()).find(|place| self.list.bounds_for_item(*place).is_some_and(|own| own.contains(&at)));
        let above = place.and_then(|place| self.rows[..=place].iter().rev().find_map(|row| if let Branch::File { row, .. } = row { Some(row) } else { None }));
        let folder = above.map_or("", |row| if row.kind == FileKind::Folder { &row.path } else { parent(&row.path) });
        let copies = carried.map_or(Some(true), |own| own.copies(folder, Some(&self.own.list), true, held))?;
        Some((folder.into(), copies))
    }

    fn drag_over(&mut self, is_in: bool, at: Point<Pixels>, carried: Option<&Carried>, window: &mut Window, cx: &mut Context<Self>) {
        let target = if is_in { self.target(at, carried, window.modifiers()) } else { None };
        let cursor = target.as_ref().map(|(_, copies)| if *copies { CursorStyle::DragCopy } else { CursorStyle::ClosedHand });
        let over = target.map(|(folder, _)| folder);
        if (over.is_some() || self.over.is_some()) && cx.active_drag_cursor_style() != cursor {
            cx.set_active_drag_cursor_style(cursor.unwrap_or(CursorStyle::Arrow), window);
        }
        if over == self.over {
            return;
        }
        self.spring = over.clone().filter(|folder| !folder.is_empty() && !self.folders.contains(folder)).map(|folder| {
            cx.spawn(async move |own, cx| {
                cx.background_executor().timer(SPRING).await;
                // quiet: it isn't in view anymore
                let _ = own.update(cx, |own, cx| own.turn(&folder, true, cx));
            })
        });
        self.over = over;
        cx.notify();
    }

    fn drop(&mut self, carried: Option<&Carried>, paths: Option<&ExternalPaths>, window: &Window, cx: &mut Context<Self>) {
        let target = self.target(window.mouse_position(), carried, window.modifiers());
        (self.over, self.spring) = (None, None);
        cx.notify();
        let Some((folder, copy)) = target else { return };
        let on = self.own.on_put.clone();
        if let Some(own) = carried {
            self.act.send(&on, json!(FilesPut { folder, files: own.files.to_vec(), copy, ..Default::default() }), cx);
        } else if let Some(paths) = paths {
            (self.send)(Out::Offer { on, put: Some(folder), files: Handed::Paths(paths.paths().to_vec()) }, cx);
        }
    }

    fn draw_row(&mut self, place: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let theme = Theme::now(cx);
        let Some(row) = self.rows.get(place) else { return Empty.into_any_element() };
        let line = |depth: usize| {
            div()
                .flex()
                .items_center()
                .w_full()
                .gap(px(t::UIGAP_ONEFOURTH))
                .min_h(px(t::CONTROL_SIZE_TINY))
                .pr(px(t::UIGAP_HALF))
                .pl(px(t::UIGAP_HALF + depth as f32 * t::UIGAP))
                .text_size(px(t::TEXT_SIZE_2))
        };
        let said = |depth: usize, front: Option<AnyElement>, words: String| {
            let own = line(depth).pl(px(t::UIGAP_HALF + depth as f32 * t::UIGAP + t::ICON_SIZE_SMALL)).text_color(theme.text_faint).italic();
            own.children(front).child(div().flex_1().min_w_0().child(words))
        };
        let (row, depth, is_open) = match row {
            Branch::File { row, depth, is_open } => (row.clone(), *depth, *is_open),
            Branch::Loading(depth) => {
                let own = loader(("loading", place).into(), paper::LoaderStatus::Indeterminate, t::ICON_SIZE_SMALL, None, theme, window, cx);
                return said(*depth, Some(own), self.say("loading")).into_any_element();
            }
            Branch::Empty(depth) => return said(*depth, Some(icon("folder_off", t::TEXT_SIZE_2).into_any_element()), self.say("empty")).into_any_element(),
            Branch::Note(depth, words) => return said(*depth, None, words.clone()).into_any_element(),
            Branch::Failed { folder, depth, why } => {
                let folder = folder.clone();
                let again = div()
                    .id(("again", place))
                    .role(Role::Button)
                    .flex_none()
                    .px(px(t::UIGAP_THREEFOURTHS))
                    .rounded(px(t::CONTROL_RADIUS))
                    .text_color(theme.text)
                    .font_weight(FontWeight(t::WEIGHT_SEMIBOLD))
                    .cursor_pointer()
                    .hover(move |style| style.bg(tint(theme.contrast, 0.06)))
                    .on_click(cx.listener(move |own, _, _, cx| {
                        own.listing.open((0, folder.clone()), cx);
                        own.stale = true;
                        cx.notify();
                    }))
                    .child(WORDS.get(&self.lang, "files.tryAgain", &[]));
                let own = said(*depth, Some(icon("error", t::TEXT_SIZE_2).into_any_element()), why.clone()).not_italic();
                return own.text_color(theme.danger_ink).child(again).into_any_element();
            }
        };
        let is_folder = row.kind == FileKind::Folder;
        let chosen = self.chosen.as_ref() == Some(&row.path);
        let led = self.lead == row.path && self.focus.is_focused(window) && window.last_input_was_keyboard();
        let dirty = self.open.as_ref().is_some_and(|open| open.path == row.path) && self.is_dirty(cx);
        let glyph = match (is_folder, is_open) {
            (true, true) => "folder_open",
            (true, false) => "folder",
            _ => symbol(row.name()),
        };
        let to = f32::from(u8::from(is_open));
        let turned = toward(SharedString::from(format!("turns {}", row.path)), to, to, t::SHORT_TRANSITION, t::EASE_STANDARD, window, cx);
        let front = div().flex().flex_none().w(px(t::ICON_SIZE_SMALL)).justify_center().text_color(theme.text_faint);
        let front = front.when(is_folder, |own| own.child(chevron(t::ICON_SIZE_SMALL, turned, theme.text_faint)));
        let (path, kind) = (row.path.clone(), row.kind);
        let about = FileRef { list: self.own.list.clone(), path: path.clone(), kind };
        let carried = Carried { files: [about.clone()].into(), words: row.name().to_string().into(), at: Point::default() };
        let over = is_folder && cx.has_active_drag() && self.over.as_ref() == Some(&row.path);
        line(depth)
            .id(("row", place))
            .role(Role::TreeItem)
            .aria_label(row.name().to_string())
            .aria_selected(chosen)
            .when(is_folder, |own| own.aria_expanded(is_open))
            .relative()
            .text_color(theme.text)
            .cursor_pointer()
            .when(!chosen, |own| own.hover(move |style| style.bg(tint(theme.contrast, 0.04))))
            .when(chosen, |own| {
                let edge = div().absolute().left_0().top_0().bottom_0().w(px(t::THICK_BORDER_WIDTH)).bg(theme.primary);
                own.bg(tint(theme.primary, 0.14)).child(edge)
            })
            .when(over, |own| own.bg(theme.selection).shadow(vec![drop_ring(theme)]))
            .when(!self.own.on_put.is_none(), |own| own.on_drag(carried, |carried, at, _, cx| cx.new(|_| Carried { at, ..carried.clone() })))
            .when(led, |own| own.child(div().absolute().inset_0().border(px(t::THICK_BORDER_WIDTH)).border_color(theme.primary)))
            .on_click(cx.listener(move |own, _, _, cx| own.press(&path, kind, cx)))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |own, event: &MouseDownEvent, window, cx| {
                    cx.stop_propagation();
                    own.show_menu(Some(about.clone()), event, window, cx);
                }),
            )
            .child(front)
            .child(icon(glyph, t::ICON_SIZE_SMALL).text_color(if is_folder { theme.primary } else { theme.text_muted }))
            .child(div().flex_1().min_w_0().truncate().child(row.name().to_string()))
            .when(dirty, |own| own.child(dot(theme)))
            .into_any_element()
    }

    fn show_menu(&mut self, about: Option<FileRef>, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.prevent_default();
        self.menu = Some(Menu::Tree(about));
        self.pointer = event.position;
        if self.tree_menu().is_none_or(<[Node]>::is_empty) {
            self.menu = None;
        }
        cx.notify();
    }
}

/// Says that there are changes which aren't saved.
pub fn dot(theme: Theme) -> Div {
    div().flex_none().size(px(t::UIGAP_HALF)).rounded_full().bg(theme.warning)
}

impl Render for FileBrowser {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (theme, over) = (Theme::now(cx), cx.has_active_drag() && self.over.as_deref() == Some(""));
        let sizing = if self.is_short { ListSizingBehavior::Infer } else { ListSizingBehavior::Auto };
        let rows = list(self.list.clone(), cx.processor(Self::draw_row)).with_sizing_behavior(sizing).w_full().flex_grow(1.).min_h_0();
        div()
            .id("tree")
            .role(Role::Tree)
            .aria_label(self.say_of("tree", &[("root", &self.own.root_label)]))
            .key_context("Files")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key))
            .on_mouse_down(MouseButton::Right, cx.listener(|own, event: &MouseDownEvent, window, cx| own.show_menu(None, event, window, cx)))
            .flex()
            .flex_col()
            .w_full()
            .map(|own| if self.is_short { own.min_h_0() } else { own.size_full() })
            .py(px(t::UIGAP_ONEFOURTH))
            .when(!self.own.on_put.is_none(), |own| {
                own.on_drag_move(cx.listener(|own, event: &DragMoveEvent<Carried>, window, cx| {
                    let (at, carried) = (event.event.position, event.drag(cx).clone());
                    own.drag_over(event.bounds.contains(&at), at, Some(&carried), window, cx);
                }))
                .on_drag_move(cx.listener(|own, event: &DragMoveEvent<ExternalPaths>, window, cx| {
                    let at = event.event.position;
                    own.drag_over(event.bounds.contains(&at), at, None, window, cx);
                }))
                .on_drop(cx.listener(|own, carried: &Carried, window, cx| own.drop(Some(carried), None, window, cx)))
                .on_drop(cx.listener(|own, paths: &ExternalPaths, window, cx| own.drop(None, Some(paths), window, cx)))
            })
            .when(over, |own| own.bg(theme.selection))
            .child(rows)
    }
}
