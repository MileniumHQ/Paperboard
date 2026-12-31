//! A tree of components in a window, and what only the window knows about it: focus, scrolling,
//! text being typed, terminals.
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    rc::Rc,
    time::{Duration, Instant},
};

use futures_channel::oneshot;
use gpui::{prelude::FluentBuilder, *};
use paper::{Action, FileInfo, FileKind, FileRef, Node, ViewMessage};
use serde_json::Value;

use crate::{
    FONT, FocusNext, FocusPrevious, Picture, Theme, WORDS,
    canvas::{Canvas, Rise},
    console::Console,
    draw::{
        Layer,
        beside::{Place, Turn},
    },
    files::{Fetches, FileBrowser, FileView, Handed},
    input::Input,
    is_still,
    map::AreaMap,
    motion::Touch,
    terminal::Terminal,
};

/// What a view says to whoever described it.
#[expect(clippy::large_enum_variant, reason = "it's handed over once and never kept")]
pub enum Out {
    Say(ViewMessage),
    /// Typed into a terminal.
    Stream(u32, Vec<u8>),
    /// Has the panel get files from this window, and says so with this action: `FilesOffered`, or
    /// `FilesPut` when they're for a folder.
    Offer {
        on: Action,
        put: Option<String>,
        files: Handed,
    },
    /// Has the panel put `now` in a file that had `was` in it, with this action and a `FileSaved`. `done` hears how
    /// that went: why it didn't is empty when that was said elsewhere.
    Save {
        on: Action,
        file: FileRef,
        now: Vec<u8>,
        was: Vec<u8>,
        done: oneshot::Sender<Result<(), String>>,
    },
    /// Gets this file, and opens it with whatever this computer has for such a one.
    Open(String),
    /// A passing note about something only this window did.
    Toast(paper::Toast),
    /// Where someone is in it is another place now (`PaperView::places`).
    Moved,
}

/// How many small pictures are kept that aren't in view.
const TILES: usize = 100;

struct Tile {
    /// `None` while it's on its way, or when there's none after all.
    picture: Option<Picture>,
    /// When it was last in view.
    seen: Instant,
}

pub(crate) type Send = Rc<dyn Fn(Out, &mut App)>;

pub struct PaperView {
    root: Option<Node>,
    lang: SharedString,
    send: Send,
    /// The same, but it doesn't ask about changes first.
    pub(crate) says: Send,
    pub(crate) focus: FocusHandle,
    pub(crate) scrolls: HashMap<ElementId, ScrollHandle>,
    /// What was at the end of those that stay there, and the number they last went back there for.
    pub(crate) ends: HashMap<ElementId, (u32, String)>,
    /// How much of its room the first of two panes has, where someone dragged the line between them.
    pub(crate) shares: HashMap<ElementId, f32>,
    pub(crate) inputs: HashMap<ElementId, Entity<Input>>,
    pub(crate) terminals: HashMap<u32, Entity<Terminal>>,
    /// By their key.
    consoles: HashMap<String, Entity<Console>>,
    pub(crate) files: HashMap<ElementId, Entity<FileView>>,
    pub(crate) browsers: HashMap<ElementId, Entity<FileBrowser>>,
    pub(crate) maps: HashMap<ElementId, Entity<AreaMap>>,
    /// Where Home's widgets are, in the view that has those.
    pub(crate) canvas: Canvas,
    /// The one of them that may have changes, which would be lost with what's shown.
    written: Rc<RefCell<Option<WeakEntity<FileBrowser>>>>,
    pub(crate) fetches: Fetches,
    /// By name. `None` for one that was asked for and hasn't come.
    pictures: HashMap<String, Option<Picture>>,
    /// Small pictures of files, by what they're fetched by.
    tiles: HashMap<String, Tile>,
    /// Where each component with a key is, for the menus that open under one.
    pub(crate) places: Rc<RefCell<HashMap<String, Bounds<Pixels>>>>,
    /// Where the last context menu was asked for.
    pub(crate) pointer: Point<Pixels>,
    /// What had the keyboard before a menu or dialog took it.
    before: Option<FocusHandle>,
    stands: Vec<Place>,
    /// A menu or dialog is open.
    pub(crate) layered: bool,
    /// Those that were drawn last, some of which may be fading away by now.
    pub(crate) overs: Vec<Layer>,
    /// The page that someone just came from.
    pub(crate) turn: Option<Turn>,
    pub(crate) touch: Touch,
    /// How much of the window is above it, which its dialogs leave in reach.
    pub top: Pixels,
    /// It's drawn over something else, so it's as large as what's in it.
    over: bool,
    /// Terminals are about to say how much they drew.
    telling: bool,
    /// Tab was just pressed.
    pub(crate) tabbed: bool,
}

impl PaperView {
    /// Its own words are in this language from now on. The panel sees to the others.
    pub fn speak(&mut self, lang: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.lang = lang.into();
        cx.notify();
    }

    pub fn new(lang: impl Into<SharedString>, send: impl Fn(Out, &mut App) + 'static, cx: &mut Context<Self>) -> Self {
        cx.observe_global::<Theme>(|_, cx| cx.notify()).detach();
        let (lang, says): (SharedString, Send) = (lang.into(), Rc::new(send));
        let written = Rc::<RefCell<Option<WeakEntity<FileBrowser>>>>::default();
        let send: Send = Rc::new({
            let (says, written) = (says.clone(), written.clone());
            move |out, cx| {
                let writes = written.borrow().as_ref().and_then(WeakEntity::upgrade);
                match (out, writes) {
                    // What a panel shows next may be without it
                    (Out::Say(ViewMessage::Act { on, value }), Some(own)) => {
                        let says = says.clone();
                        let then = move |cx: &mut App| says(Out::Say(ViewMessage::Act { on: on.clone(), value: value.clone() }), cx);
                        cx.defer(move |cx| own.update(cx, |own, cx| own.leave(Rc::new(then), cx)));
                    }
                    (out, _) => says(out, cx),
                }
            }
        });
        Self {
            root: None,
            fetches: Fetches::new(send.clone(), lang.clone()),
            lang,
            send,
            says,
            focus: cx.focus_handle(),
            scrolls: HashMap::new(),
            shares: HashMap::new(),
            ends: HashMap::new(),
            inputs: HashMap::new(),
            terminals: HashMap::new(),
            consoles: HashMap::new(),
            files: HashMap::new(),
            browsers: HashMap::new(),
            maps: HashMap::new(),
            canvas: Canvas::default(),
            written,
            pictures: HashMap::new(),
            tiles: HashMap::new(),
            places: Rc::default(),
            pointer: Point::default(),
            before: None,
            stands: Vec::new(),
            layered: false,
            overs: Vec::new(),
            turn: None,
            touch: Touch::default(),
            top: px(0.),
            over: false,
            telling: false,
            tabbed: false,
        }
    }

    /// One over something else, such as a menu.
    pub(crate) fn over(lang: impl Into<SharedString>, send: impl Fn(Out, &mut App) + 'static, cx: &mut Context<Self>) -> Self {
        Self { over: true, ..Self::new(lang, send, cx) }
    }

    /// A menu that isn't at anything opens here.
    pub fn point_at(&mut self, place: Point<Pixels>) {
        self.pointer = place;
    }

    pub fn show(&mut self, root: Node, cx: &mut Context<Self>) {
        let mut stay = HashSet::new();
        root.each(&mut |node| {
            if let Node::PaperConsole(own) = node {
                stay.insert(own.key.as_str());
            }
        });
        self.consoles.retain(|key, own| {
            let stays = stay.contains(key.as_str());
            if !stays {
                own.update(cx, |own, cx| own.let_go(cx));
            }
            stays
        });
        if let Some(turn) = self.root.as_ref().filter(|_| !is_still(cx)).and_then(|before| Turn::between(before, &root)) {
            self.turn = Some(turn);
        }
        self.root = Some(root);
        cx.notify();
    }

    /// Shows the same but for the part at this place.
    pub fn change(&mut self, at: &str, to: Value, cx: &mut Context<Self>) -> Result<(), String> {
        let mut root = self.root.clone().ok_or("nothing is shown yet")?;
        root.change(at, to)?;
        self.show(root, cx);
        Ok(())
    }

    /// Something is written in it that isn't saved.
    pub fn has_changes(&self, cx: &App) -> bool {
        self.browsers.values().any(|own| own.read(cx).is_dirty(cx))
    }

    /// Asks what to do about changes before this is done.
    pub fn leave(&self, then: impl Fn(&mut App) + 'static, cx: &mut Context<Self>) {
        match self.browsers.values().next() {
            Some(own) => own.update(cx, |own, cx| own.leave(Rc::new(then), cx)),
            None => cx.defer(then),
        }
    }

    /// Where someone is in it, from the top.
    pub fn places(&self) -> &[Place] {
        &self.stands
    }

    pub(crate) fn stand(&mut self, now: Vec<Place>, cx: &mut Context<Self>) {
        let known = |own: &[Place]| own.iter().map(|place| (place.title.clone(), place.back.is_some())).collect::<Vec<_>>();
        let moved = known(&self.stands) != known(&now);
        self.stands = now;
        if moved {
            (self.send)(Out::Moved, cx);
        }
    }

    /// How far its widgets have risen over the launcher, under a title bar this tall.
    pub fn rises(&mut self, rise: Rise, strip: f32) {
        if self.canvas.rise.is_up && !rise.is_up {
            self.canvas.scroll.set_offset(Point::default());
        }
        (self.canvas.rise, self.canvas.strip) = (rise, strip);
    }

    /// Shows nothing anymore, once its dialog has faded away.
    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.root = None;
        cx.notify();
    }

    pub fn is_gone(&self) -> bool {
        self.root.is_none() && self.overs.is_empty()
    }

    /// Nothing has been shown yet.
    pub fn is_empty(&self) -> bool {
        self.root.is_none()
    }

    pub fn screen(&mut self, stream: u32, cols: u16, rows: u16, past: bool, cx: &mut Context<Self>) {
        self.terminal(stream, cx).update(cx, |terminal, cx| terminal.screen(cols, rows, past, cx));
    }

    /// What a file is that something here asked for. False when nothing did.
    pub fn file(&mut self, stream: u32, info: &FileInfo, cx: &mut Context<Self>) -> bool {
        // It's told apart by its stream, and there's nothing else to know of it
        self.fetches.has(stream)
            || self.consoles.values().any(|own| own.update(cx, |own, _| own.begin(stream)))
            || info.live && self.files.values().any(|own| own.update(cx, |own, cx| own.hear(|listing| listing.begin(stream), cx)))
            || info.live && self.browsers.values().any(|own| own.update(cx, |own, cx| own.hear(|listing| listing.begin(stream), cx)))
    }

    /// Why there isn't one.
    pub fn no_file(&mut self, stream: u32, why: &str, cx: &mut Context<Self>) -> bool {
        self.fetches.fail(stream, why)
            || self.consoles.values().any(|own| own.update(cx, |own, cx| own.fail(stream, why, cx)))
            || self.files.values().any(|own| own.update(cx, |own, cx| own.hear(|listing| listing.fail(stream, why.into()), cx)))
            || self.browsers.values().any(|own| own.update(cx, |own, cx| own.hear(|listing| listing.fail(stream, why.into()), cx)))
    }

    /// Bytes of one. False when nothing here asked for it.
    pub fn file_bytes(&mut self, stream: u32, bytes: &[u8], cx: &mut Context<Self>) -> bool {
        let read = self.fetches.read(stream, bytes, cx)
            || self.consoles.values().any(|own| own.update(cx, |own, cx| own.read(stream, bytes, cx)))
            || self.files.values().any(|own| own.update(cx, |own, cx| own.hear(|listing| listing.read(stream, bytes), cx)))
            || self.browsers.values().any(|own| own.update(cx, |own, cx| own.hear(|listing| listing.read(stream, bytes), cx)));
        if read && !bytes.is_empty() {
            (self.send)(Out::Say(ViewMessage::Drawn { stream, bytes: bytes.len() as u64 }), cx);
        }
        read
    }

    /// Bytes for a terminal. None at all means it has ended.
    pub fn stream(&mut self, stream: u32, bytes: &[u8], cx: &mut Context<Self>) {
        if bytes.is_empty() {
            self.terminals.remove(&stream);
            return;
        }
        // It was on its way to one that has left
        let Some(terminal) = self.terminals.get(&stream) else { return };
        terminal.update(cx, |terminal, cx| terminal.print(bytes, cx));
        if !std::mem::replace(&mut self.telling, true) {
            // Once a frame, so that a flood is sent no faster than it's shown
            cx.spawn(async move |view, cx| {
                cx.background_executor().timer(Duration::from_millis(8)).await;
                // quiet: fails only when the window has closed
                let _ = view.update(cx, |view, cx| view.tell_drawn(cx));
            })
            .detach();
        }
    }

    fn tell_drawn(&mut self, cx: &mut Context<Self>) {
        self.telling = false;
        let terminals = self.terminals.iter().map(|(stream, own)| (*stream, own.update(cx, |own, _| std::mem::take(&mut own.undrawn))));
        let drawn: Vec<_> = terminals.collect();
        for (stream, bytes) in drawn.into_iter().filter(|(_, bytes)| *bytes > 0) {
            (self.send)(Out::Say(ViewMessage::Drawn { stream, bytes }), cx);
        }
    }

    pub(crate) fn console(&mut self, key: &str, cx: &mut Context<Self>) -> Entity<Console> {
        let (send, lang, fetches) = (self.send.clone(), self.lang.clone(), self.fetches.clone());
        self.consoles.entry(key.into()).or_insert_with(|| cx.new(|cx| Console::new(lang, send, fetches, cx))).clone()
    }

    /// What was asked for with `ViewMessage::AskPicture`.
    pub fn picture(&mut self, name: String, file: Vec<u8>, cx: &mut Context<Self>) {
        let read = cx.background_executor().spawn(async move { Picture::read(&file) });
        cx.spawn(async move |own, cx| {
            let read = read.await;
            // quiet: the view may be gone by now
            let _ = own.update(cx, |own, cx| match read {
                Ok(picture) => {
                    own.pictures.insert(name, Some(picture));
                    cx.notify();
                }
                Err(error) => eprintln!("paperboard: {name} isn't a picture: {error}"),
            });
        })
        .detach();
    }

    /// A picture by its name, once it's here.
    pub(crate) fn picture_of(&mut self, name: &str, cx: &mut Context<Self>) -> Option<Picture> {
        if name.is_empty() {
            return None;
        }
        if let Some(known) = self.pictures.get(name) {
            return known.clone();
        }
        self.pictures.insert(name.into(), None);
        let (send, name) = (self.send.clone(), name.to_string());
        cx.defer(move |cx| send(Out::Say(ViewMessage::AskPicture { name }), cx));
        None
    }

    /// A small picture of a file, which is this wide and in view now.
    pub(crate) fn tile(&mut self, name: &str, width: Pixels, cx: &mut Context<Self>) -> Option<Picture> {
        let seen = Instant::now();
        if let Some(own) = self.tiles.get_mut(name) {
            own.seen = seen;
            return own.picture.clone();
        }
        if self.tiles.len() >= TILES {
            // Those that were in view in the last frame may still be
            self.tiles.retain(|_, own| own.seen.elapsed() < Duration::from_secs(5));
        }
        self.tiles.insert(name.into(), Tile { picture: None, seen });
        let (got, reads, name) = (self.fetches.whole(name.into(), None, cx), cx.background_executor().clone(), name.to_string());
        cx.spawn(async move |own, cx| {
            let made = match got.await {
                Ok(file) => reads.spawn(async move { Picture::read(&file).map(|own| own.at_most(width)) }).await.map_err(|error| error.to_string()),
                Err(why) => Err(why),
            };
            // quiet: the view may be gone by now
            let _ = own.update(cx, |own, cx| match made {
                Ok(made) => {
                    if let Some(own) = own.tiles.get_mut(&name) {
                        own.picture = Some(made);
                        cx.notify();
                    }
                }
                Err(why) => eprintln!("paperboard: there's no small picture of {name}: {why}"),
            });
        })
        .detach();
        None
    }

    pub(crate) fn terminal(&mut self, stream: u32, cx: &mut Context<Self>) -> Entity<Terminal> {
        let (send, lang) = (self.send.clone(), self.lang.clone());
        self.terminals.entry(stream).or_insert_with(|| cx.new(|cx| Terminal::new(stream, lang, send, cx))).clone()
    }

    /// Gives the keyboard to a menu or dialog that opens, and back when it closes.
    pub(crate) fn lend_keyboard(&mut self, layered: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.layered = layered;
        if layered && self.before.is_none() {
            self.before = window.focused(cx);
        } else if !layered && let Some(before) = self.before.take() {
            window.focus(&before, cx);
        }
    }

    /// A field of one line has the keyboard.
    pub(crate) fn is_in_field(&self, window: &Window, cx: &App) -> bool {
        let consoles = self.consoles.values().map(|own| &own.read(cx).input);
        self.inputs.values().chain(consoles).map(|own| own.read(cx)).any(|own| own.is_field() && own.focus_handle(cx).is_focused(window))
    }

    /// Something else has the keyboard now, so what had it before doesn't get it back.
    pub(crate) fn forget_keyboard(&mut self) {
        self.before = None;
    }

    /// Keys that nothing had a use for are for the files in view, wherever the keyboard is.
    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let typing = || window.context_stack().iter().any(|own| own.contains("Input") || own.contains("Terminal"));
        if self.layered || typing() {
            return;
        }
        if self.files.values().any(|own| own.update(cx, |own, cx| own.key(event, false, window, cx))) {
            cx.stop_propagation();
        }
    }

    /// Forgets what the window knew of components that are gone.
    pub(crate) fn keep(&mut self, seen: &HashSet<ElementId>, streams: &HashSet<u32>, window: &mut Window, cx: &mut Context<Self>) {
        self.scrolls.retain(|id, _| seen.contains(id));
        self.ends.retain(|id, _| seen.contains(id));
        self.maps.retain(|id, _| seen.contains(id));
        let typed_in = |own: &Entity<Input>, cx: &App| own.focus_handle(cx).is_focused(window);
        let left = self.inputs.iter().any(|(id, own)| !seen.contains(id) && typed_in(own, cx));
        self.inputs.retain(|id, _| seen.contains(id));
        self.files.retain(|id, own| {
            let stays = seen.contains(id);
            if !stays {
                own.update(cx, |own, cx| own.close(cx));
            }
            stays
        });
        self.browsers.retain(|id, own| {
            let stays = seen.contains(id);
            if !stays {
                own.update(cx, |own, cx| own.close(cx));
            }
            stays
        });
        *self.written.borrow_mut() = self.browsers.values().next().map(Entity::downgrade);
        if left {
            // The keys go on working without a field that was typed in
            let focus = self.files.values().next().map_or_else(|| self.focus.clone(), |own| own.read(cx).focus.clone());
            window.focus(&focus, cx);
        }
        for (stream, terminal) in &self.terminals {
            if !streams.contains(stream) {
                terminal.update(cx, |terminal, _| terminal.hide());
            }
        }
    }

    pub(crate) fn act(&self) -> Act {
        Act(self.send.clone())
    }

    pub(crate) fn lang(&self) -> SharedString {
        self.lang.clone()
    }

    pub(crate) fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }
}

/// Sends what was done with a component.
#[derive(Clone)]
pub(crate) struct Act(pub Send);

impl Act {
    pub fn send(&self, on: &Action, value: impl Into<Value>, cx: &mut App) {
        if !on.is_none() {
            (self.0)(Out::Say(ViewMessage::Act { on: on.clone(), value: value.into() }), cx);
        }
    }
}

impl Act {
    /// A press on something that may have files chosen first.
    pub fn press(&self, on: &Action, picks: Option<FileKind>, cx: &mut App) {
        match picks {
            Some(kind) => self.offer(on, None, Handed::Pick(kind), cx),
            None => self.send(on, Value::Null, cx),
        }
    }

    pub fn offer(&self, on: &Action, put: Option<String>, files: Handed, cx: &mut App) {
        (self.0)(Out::Offer { on: on.clone(), put, files }, cx);
    }
}

impl Focusable for PaperView {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for PaperView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        let root = self.root.take();
        let drawn = (!self.is_gone() || root.is_some()).then(|| self.draw(root.as_ref(), window, cx));
        self.root = root;
        let over = self.over;
        div()
            .id("paper")
            .key_context("Paper")
            .track_focus(&self.focus)
            // A press on nothing takes the keyboard from a field, and leaves it with anything else
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|view, _, window, cx| {
                    if view.focus.contains_focused(window, cx) && !view.is_in_field(window, cx) {
                        window.prevent_default();
                    }
                }),
            )
            .on_key_down(cx.listener(Self::key))
            .on_action(cx.listener(|own, _: &FocusNext, window, cx| {
                own.tabbed = true;
                window.focus_next(cx);
            }))
            .on_action(cx.listener(|own, _: &FocusPrevious, window, cx| {
                own.tabbed = true;
                window.focus_prev(cx);
            }))
            .flex()
            .flex_col()
            .font_family(FONT)
            .text_size(px(crate::TEXT_SIZE_2))
            .line_height(relative(crate::LEADING))
            .text_color(theme.text)
            .when(!over, |own| own.size_full())
            .children(drawn)
    }
}
