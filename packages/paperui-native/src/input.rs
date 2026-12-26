//! Text being typed: a line of it, a few whose words have looks, or a whole file.
use std::{
    collections::VecDeque,
    ops::Range,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui::{prelude::FluentBuilder, *};
use paper::{
    Action, ControlSize, InputType, PaperInput, PaperStyledInput, StyledFormat, ViewMessage,
    styled::{Ink, Look, Styled as Words},
};
use serde::{Deserialize, Serialize};
use unicode_segmentation::UnicodeSegmentation;

use crate::{
    FONT_CODE, FONT_ROUNDED, Out, PaperView,
    draw::{
        edge, icon,
        name::{Edge, name},
        styled::part,
    },
    files::Language,
    finding::{Acts, Went, bar as bar_of, places},
    lines::{Edit, indent, new_line},
    mix,
    motion::{EASE, risen, toward},
    scroll::{Scrolled, bar, rolls},
    styled::highlight,
    tint,
    tokens::{self as t, Theme},
};

actions!(
    input,
    [
        Backspace,
        Delete,
        DeleteWord,
        DeleteNextWord,
        Left,
        Right,
        WordLeft,
        WordRight,
        Home,
        End,
        SelectLeft,
        SelectRight,
        SelectWordLeft,
        SelectWordRight,
        SelectHome,
        SelectEnd,
        SelectAll,
        Copy,
        Cut,
        Paste,
        Undo,
        Redo,
        Submit,
        Up,
        Down,
        SelectUp,
        SelectDown,
        NewLine,
        PageUp,
        PageDown,
        Top,
        Bottom,
        SelectTop,
        SelectBottom,
        Indent,
        Outdent,
        Bold,
        Italic,
        Underline,
        Find,
    ]
);

/// The key that goes by words, with another.
macro_rules! word {
    ($key:literal) => {
        if cfg!(target_os = "macos") { concat!("alt-", $key) } else { concat!("ctrl-", $key) }
    };
}

/// The key most shortcuts have, with another.
macro_rules! main {
    ($key:literal) => {
        if cfg!(target_os = "macos") { concat!("cmd-", $key) } else { concat!("ctrl-", $key) }
    };
}

/// The key that goes to an end of all of it: with the first of these on a Mac, and the second elsewhere.
macro_rules! whole {
    ($mac:literal $other:literal) => {
        if cfg!(target_os = "macos") { concat!("cmd-", $mac) } else { concat!("ctrl-", $other) }
    };
}

pub fn bind_keys(cx: &mut App) {
    let on = Some("Input");
    cx.bind_keys([
        KeyBinding::new("backspace", Backspace, on),
        KeyBinding::new("shift-backspace", Backspace, on),
        KeyBinding::new("delete", Delete, on),
        KeyBinding::new(word!("backspace"), DeleteWord, on),
        KeyBinding::new(word!("delete"), DeleteNextWord, on),
        KeyBinding::new("left", Left, on),
        KeyBinding::new("right", Right, on),
        KeyBinding::new(word!("left"), WordLeft, on),
        KeyBinding::new(word!("right"), WordRight, on),
        KeyBinding::new("home", Home, on),
        KeyBinding::new("end", End, on),
        KeyBinding::new("shift-left", SelectLeft, on),
        KeyBinding::new("shift-right", SelectRight, on),
        KeyBinding::new(word!("shift-left"), SelectWordLeft, on),
        KeyBinding::new(word!("shift-right"), SelectWordRight, on),
        KeyBinding::new("shift-home", SelectHome, on),
        KeyBinding::new("shift-end", SelectEnd, on),
        KeyBinding::new(main!("a"), SelectAll, on),
        KeyBinding::new(main!("c"), Copy, on),
        KeyBinding::new(main!("x"), Cut, on),
        KeyBinding::new(main!("v"), Paste, on),
        KeyBinding::new(main!("z"), Undo, on),
        KeyBinding::new(main!("shift-z"), Redo, on),
        KeyBinding::new("enter", Submit, on),
    ]);
    let on = Some("Input && lines");
    cx.bind_keys([
        KeyBinding::new("up", Up, on),
        KeyBinding::new("down", Down, on),
        KeyBinding::new("shift-up", SelectUp, on),
        KeyBinding::new("shift-down", SelectDown, on),
        KeyBinding::new("enter", NewLine, on),
        KeyBinding::new("shift-enter", NewLine, on),
        KeyBinding::new("pageup", PageUp, on),
        KeyBinding::new("pagedown", PageDown, on),
        KeyBinding::new(whole!("up" "home"), Top, on),
        KeyBinding::new(whole!("down" "end"), Bottom, on),
        KeyBinding::new(whole!("shift-up" "shift-home"), SelectTop, on),
        KeyBinding::new(whole!("shift-down" "shift-end"), SelectBottom, on),
    ]);
    let on = Some("Input && code");
    cx.bind_keys([KeyBinding::new("tab", Indent, on), KeyBinding::new("shift-tab", Outdent, on)]);
    cx.bind_keys([KeyBinding::new(main!("f"), Find, Some("Input && file"))]);
    let on = Some("Input && styled");
    cx.bind_keys([KeyBinding::new(main!("b"), Bold, on), KeyBinding::new(main!("i"), Italic, on), KeyBinding::new(main!("u"), Underline, on)]);
    let on = Some("Input");
    if cfg!(target_os = "macos") {
        cx.bind_keys([
            KeyBinding::new("cmd-left", Home, on),
            KeyBinding::new("cmd-right", End, on),
            KeyBinding::new("cmd-shift-left", SelectHome, on),
            KeyBinding::new("cmd-shift-right", SelectEnd, on),
        ]);
    } else {
        cx.bind_keys([KeyBinding::new("ctrl-y", Redo, on)]);
    }
}

/// How tall a line of a file is, for the size of its letters.
pub const LINE: f32 = 1.55;
/// How many lines of a file that was just opened are laid out before it's drawn.
const AT_ONCE: usize = 1000;
/// How many changes can be undone.
const UNDONE: usize = 100;
/// And how much text there may be in them.
const UNDONE_BYTES: usize = 32 * 1024 * 1024;
/// How many letters the panel can be behind.
const UNHEARD: usize = 200;
/// The width of the caret.
const CARET: Pixels = px(2.);
/// How long it's there, and then how long it isn't.
const BLINK: Duration = Duration::from_millis(500);

pub enum Typed {
    Changed,
    Submitted,
    /// It isn't what it was, and that's how it's to stay.
    Done,
    /// The keyboard went somewhere else.
    Left,
}

/// The words of a `PaperStyledInput`.
struct Looks {
    own: PaperStyledInput,
    /// Of each byte.
    of: Vec<Look>,
    /// What's typed next has this one, while the caret stays.
    next: Option<Look>,
}

/// How it was before a change.
struct Before {
    text: String,
    looks: Vec<Look>,
    from: usize,
    caret: usize,
}

/// A file that's written in.
struct Code {
    /// What has colors in it.
    language: Option<Language>,
    /// A line that's too long goes on below. Otherwise it can be scrolled to.
    wraps: bool,
    /// Its lines have their numbers beside them.
    numbered: bool,
    /// How wide the numbers of its lines are, with what's around them.
    gutter: Pixels,
    laid: Option<Laid>,
}

/// What's looked for in a file.
struct Finds {
    words: String,
    /// Where those are, one after the other.
    all: Vec<Range<usize>>,
    bar: Entity<PaperView>,
}

/// What's done with its bar.
#[derive(Serialize, Deserialize)]
enum Does {
    Typed,
    Next,
    Previous,
    Close,
}

/// Its lines, for as long as they're the same.
struct Laid {
    text: SharedString,
    count: usize,
    /// Where its lines are wrapped.
    width: Option<Pixels>,
    ink: Hsla,
    /// Where what isn't laid out yet begins, and how that looks.
    rest: Option<(usize, Vec<TextRun>)>,
}

/// Lines that are laid out, one after the other.
#[derive(Default)]
struct Rows {
    all: Vec<WrappedLine>,
    /// Where each begins: in the text, and from the top.
    starts: Vec<(usize, Pixels)>,
    /// Where the next one would.
    end: (usize, Pixels),
    wide: Pixels,
}

impl Rows {
    fn new(lines: Vec<WrappedLine>, height: Pixels) -> Self {
        let mut own = Self::default();
        own.add(lines, height);
        own
    }

    /// `height` is that of one that isn't wrapped.
    fn add(&mut self, lines: Vec<WrappedLine>, height: Pixels) {
        for line in lines {
            self.starts.push(self.end);
            self.end = (self.end.0 + line.len() + 1, self.end.1 + line.size(height).height);
            self.wide = self.wide.max(line.width());
            self.all.push(line);
        }
    }

    /// The last that begins no later than this, and where.
    fn last(&self, begins: impl Fn(&(usize, Pixels)) -> bool) -> Option<(&WrappedLine, usize, Pixels)> {
        let place = self.starts.partition_point(begins).saturating_sub(1);
        self.all.get(place).map(|line| (line, self.starts[place].0, self.starts[place].1))
    }
}

/// The looks of the first so many bytes, and of what comes after them.
fn split_runs(runs: Vec<TextRun>, mut length: usize) -> (Vec<TextRun>, Vec<TextRun>) {
    let (mut first, mut rest) = (Vec::new(), Vec::new());
    for run in runs {
        let own = run.len.min(length);
        length -= own;
        for (len, into) in [(own, &mut first), (run.len - own, &mut rest)] {
            if len > 0 {
                into.push(TextRun { len, ..run.clone() });
            }
        }
    }
    (first, rest)
}

pub struct Input {
    pub own: PaperInput,
    looks: Option<Looks>,
    code: Option<Code>,
    finds: Option<Finds>,
    lang: SharedString,
    /// How far one with several lines is scrolled.
    page: ScrollHandle,
    /// The caret has moved, and is to be in view.
    follow: bool,
    /// Since when it's at this place in a text this long, and what turns it off and on.
    rests: (Instant, usize, usize),
    blinks: Option<Task<()>>,
    /// Without a border: the first line of a menu, which it searches.
    pub is_strip: bool,
    /// What it's for, as far as something around it says so.
    pub name: String,
    pub text: String,
    /// What it was when that was last said.
    said: String,
    /// What the panel was told. When it says one of these, it has only heard so far.
    told: VecDeque<String>,
    /// Where the selection was started, and where it is now: the caret.
    from: usize,
    caret: usize,
    /// Being composed by an input method, and not yet typed.
    marked: Option<Range<usize>>,
    focus: FocusHandle,
    undo: Vec<Before>,
    redo: Vec<Before>,
    /// Where the word ends that's being typed. All of it is undone at once.
    typing: Option<usize>,
    lines: Rc<Rows>,
    line_height: Pixels,
    bounds: Bounds<Pixels>,
    /// How far a line too long for the field has moved.
    scroll: Pixels,
    selecting: bool,
    /// What had it instead has closed.
    wants_keyboard: bool,
    /// After Escape, Tab leaves code instead of moving it.
    tab_leaves: bool,
    /// It had the keyboard when it was last drawn.
    used: bool,
}

impl EventEmitter<Typed> for Input {}

impl Input {
    pub fn new(own: &PaperInput, cx: &mut Context<Self>) -> Self {
        let text = own.value.clone();
        Self {
            own: own.clone(),
            looks: None,
            code: None,
            finds: None,
            lang: SharedString::default(),
            page: ScrollHandle::new(),
            follow: false,
            rests: (Instant::now(), 0, 0),
            blinks: None,
            is_strip: false,
            name: String::new(),
            said: text.clone(),
            told: VecDeque::new(),
            from: 0,
            caret: text.len(),
            text,
            marked: None,
            focus: cx.focus_handle().tab_stop(true),
            undo: Vec::new(),
            redo: Vec::new(),
            typing: None,
            lines: Rc::default(),
            line_height: px(0.),
            bounds: Bounds::default(),
            scroll: px(0.),
            selecting: false,
            wants_keyboard: false,
            tab_leaves: false,
            used: false,
        }
    }

    /// It has one line, and says what's wrong with it once it's left.
    pub fn is_field(&self) -> bool {
        self.looks.is_none() && self.code.is_none() && self.own.rows.is_none()
    }

    /// What's told to the panel now.
    pub fn tell(&mut self) -> String {
        let written = self.written();
        if self.told.back() != Some(&written) {
            self.told.push_back(written.clone());
            if self.told.len() > UNHEARD {
                self.told.pop_front();
            }
        }
        written
    }

    fn is_echo(&mut self, value: &str) -> bool {
        let place = self.told.iter().position(|told| told == value);
        self.told.drain(..place.map_or(0, |place| place + 1));
        place.is_some()
    }

    pub fn styled(own: &PaperStyledInput, cx: &mut Context<Self>) -> Self {
        let mut input = Self::new(&PaperInput::default(), cx);
        input.looks = Some(Looks { own: own.clone(), of: Vec::new(), next: None });
        input.write(&own.value);
        input
    }

    /// All of a file. `name` says what kind it is.
    pub fn code(name: &str, text: String, lang: SharedString, cx: &mut Context<Self>) -> Self {
        let mut input = Self::new(&PaperInput::default(), cx);
        input.code = Some(Code { language: Language::of(name), wraps: true, numbered: true, gutter: px(0.), laid: None });
        (input.name, input.lang) = (name.into(), lang);
        input.put(text, Vec::new());
        (input.from, input.caret) = (0, 0);
        input
    }

    /// Nobody writes in it. It's there to be read, and copied from.
    pub fn only_read(&mut self) {
        self.own.disabled = true;
    }

    /// How the lines of a file are shown.
    pub fn arrange(&mut self, wraps: bool, numbered: bool, cx: &mut Context<Self>) {
        if let Some(code) = self.code.as_mut().filter(|own| (own.wraps, own.numbered) != (wraps, numbered)) {
            (code.wraps, code.numbered, code.laid) = (wraps, numbered, None);
            cx.notify();
        }
    }

    /// The line and the letter that the caret is at, counted from 1.
    pub fn line_and_letter(&self) -> (usize, usize) {
        let above = &self.text[..self.caret];
        (above.matches('\n').count() + 1, above[self.start()..].encode_utf16().count() + 1)
    }

    /// Other text for a file, with the caret about where it was.
    pub fn renew(&mut self, text: String, cx: &mut Context<Self>) {
        let line = self.text[..self.caret].matches('\n').count();
        self.put(text, Vec::new());
        let at = self.text.split_inclusive('\n').take(line).map(str::len).sum();
        (self.from, self.caret) = (at, at);
        cx.notify();
    }

    pub fn describe(&mut self, own: &PaperInput) {
        if own.value != self.own.value && !self.is_echo(&own.value) {
            self.said.clone_from(&own.value);
            if own.value != self.text {
                self.put(own.value.clone(), Vec::new());
            }
        }
        if own != &self.own {
            self.own.clone_from(own);
        }
    }

    pub fn describe_styled(&mut self, own: &PaperStyledInput) {
        let news = self.looks.as_ref().is_some_and(|looks| looks.own.value != own.value);
        let news = news && !self.is_echo(&own.value) && self.written() != own.value;
        if let Some(looks) = self.looks.as_mut().filter(|looks| looks.own != *own) {
            looks.own.clone_from(own);
        }
        if news {
            self.write(&own.value);
        }
    }

    /// What it had is sent. The panel saying so must not empty it again, with what's written by then.
    pub fn clear(&mut self, cx: &mut Context<Self>) {
        self.set(String::new(), cx);
        self.said.clear();
        self.tell();
    }

    pub fn set(&mut self, text: String, cx: &mut Context<Self>) {
        self.put(text, Vec::new());
        cx.notify();
    }

    /// Text that nobody typed, so there's nothing to undo.
    fn put(&mut self, text: String, looks: Vec<Look>) {
        (self.from, self.caret, self.marked, self.typing) = (text.len(), text.len(), None, None);
        self.text = text;
        self.undo.clear();
        self.redo.clear();
        self.unlay();
        if let Some(own) = &mut self.looks {
            (own.of, own.next) = (looks, None);
        }
    }

    fn write(&mut self, written: &str) {
        let styled = Words::read(written);
        let looks = styled.runs().flat_map(|(range, look)| std::iter::repeat_n(look, range.len())).collect();
        self.put(styled.text, looks);
    }

    /// The text with its looks, as they are said to a panel.
    pub fn written(&self) -> String {
        let Some(looks) = &self.looks else { return self.text.clone() };
        let mut styled = Words::default();
        for (at, c) in self.text.char_indices() {
            styled.push(&self.text[at..at + c.len_utf8()], looks.of[at]);
        }
        styled.to_string()
    }

    pub fn on_styled(&self) -> Option<Action> {
        self.looks.as_ref().map(|looks| looks.own.on_input.clone())
    }

    /// The look of what would be typed now, or that all of what's selected has.
    pub fn look(&self) -> Look {
        let Some(looks) = &self.looks else { return Look::default() };
        let words: Vec<Look> = self.selection().filter(|at| self.text.as_bytes()[*at] != b'\n').map(|at| looks.of[at]).collect();
        let Some(first) = words.first() else {
            let near = |at: Option<usize>| at.filter(|at| self.text.as_bytes().get(*at).is_some_and(|byte| *byte != b'\n')).map(|at| looks.of[at]);
            return looks.next.or_else(|| near(self.caret.checked_sub(1))).or_else(|| near(Some(self.caret))).unwrap_or_default();
        };
        words.iter().fold(*first, |all, own| Look {
            bold: all.bold && own.bold,
            italic: all.italic && own.italic,
            underline: all.underline && own.underline,
            strikethrough: all.strikethrough && own.strikethrough,
            hidden: all.hidden && own.hidden,
            ink: all.ink.filter(|_| all.ink == own.ink),
            paper: all.paper.filter(|_| all.paper == own.paper),
        })
    }

    /// Changes how what's selected looks, or what's typed next.
    pub fn turn(&mut self, change: impl Fn(&mut Look), window: &Window, cx: &mut Context<Self>) {
        let (range, mut look) = (self.selection(), self.look());
        if range.is_empty() {
            change(&mut look);
            if let Some(looks) = &mut self.looks {
                looks.next = Some(look);
            }
            cx.notify();
            return;
        }
        self.remember();
        if let Some(looks) = &mut self.looks {
            looks.of[range].iter_mut().for_each(&change);
        }
        self.changed(window, cx);
    }

    fn turn_on(&mut self, format: StyledFormat, window: &Window, cx: &mut Context<Self>) {
        if self.looks.as_ref().is_some_and(|looks| looks.own.formats.contains(&format)) {
            let on = !*part(&mut self.look(), format);
            self.turn(|look| *part(look, format) = on, window, cx);
        }
    }

    fn before_now(&self) -> Before {
        let looks = self.looks.as_ref().map(|own| own.of.clone()).unwrap_or_default();
        Before { text: self.text.clone(), looks, from: self.from, caret: self.caret }
    }

    /// So that what's about to change can be undone.
    fn remember(&mut self) {
        self.typing = None;
        self.redo.clear();
        self.undo.push(self.before_now());
        while self.undo.len() > UNDONE || self.undo.len() > 1 && self.undo.iter().map(|own| own.text.len()).sum::<usize>() > UNDONE_BYTES {
            self.undo.remove(0);
        }
    }

    fn unlay(&mut self) {
        if let Some(code) = &mut self.code {
            code.laid = None;
        }
    }

    fn undo(&mut self, back: bool, window: &Window, cx: &mut Context<Self>) {
        let now = self.before_now();
        let (from, to) = if back { (&mut self.undo, &mut self.redo) } else { (&mut self.redo, &mut self.undo) };
        let Some(before) = from.pop() else { return };
        to.push(now);
        (self.text, self.from, self.caret, self.marked, self.typing) = (before.text, before.from, before.caret, None, None);
        if let Some(own) = &mut self.looks {
            (own.of, own.next) = (before.looks, None);
        }
        self.changed(window, cx);
    }

    pub fn is_finding(&self) -> bool {
        self.finds.is_some()
    }

    /// Has a bar over the text that finds words in it, beginning with those that are selected.
    pub fn open_find(&mut self, cx: &mut Context<Self>) {
        if self.code.is_none() {
            return;
        }
        let selected = &self.text[self.selection()];
        let words = Some(selected).filter(|own| !own.is_empty() && !own.contains('\n')).map(String::from);
        if self.finds.is_none() {
            let own = cx.weak_entity();
            let done = move |out, cx: &mut App| {
                if let Out::Say(ViewMessage::Act { on, value }) = out {
                    // Later, as it changes the bar that says it. quiet: the file has closed
                    let own = own.clone();
                    cx.defer(move |cx| drop(own.update(cx, |own, cx| own.on_find(on, &value, cx))));
                }
            };
            let bar = cx.new(|cx| PaperView::over(self.lang.clone(), done, cx));
            self.finds = Some(Finds { words: String::new(), all: Vec::new(), bar });
        }
        if let (Some(finds), Some(words)) = (&mut self.finds, words) {
            finds.words = words;
        }
        self.find(cx);
    }

    fn on_find(&mut self, on: Action, value: &serde_json::Value, cx: &mut Context<Self>) {
        let Some(finds) = &mut self.finds else { return };
        match on.read() {
            Ok(Does::Typed) => {
                finds.words = value.as_str().unwrap_or_default().into();
                self.find(cx);
                // From where it was begun, so that more letters stay at the same one
                let from = self.selection().start;
                self.go_to_found(from, false, cx);
            }
            Ok(Does::Next) => self.go_to_found(self.selection().end, false, cx),
            Ok(Does::Previous) => self.go_to_found(self.selection().start, true, cx),
            Ok(Does::Close) => self.close_find(cx),
            Err(error) => eprintln!("a bar that finds words said something else: {error}"),
        }
    }

    fn close_find(&mut self, cx: &mut Context<Self>) {
        self.finds = None;
        self.wants_keyboard = true;
        cx.notify();
    }

    /// Looks again, as the words or the text are other ones.
    fn find(&mut self, cx: &mut Context<Self>) {
        let Some(finds) = &mut self.finds else { return };
        finds.all = places(&self.text, &finds.words);
        self.show_find(cx);
    }

    fn show_find(&mut self, cx: &mut Context<Self>) {
        let selection = self.selection();
        let Some(finds) = &self.finds else { return };
        let went = match finds.all.iter().position(|own| *own == selection) {
            _ if finds.words.is_empty() => Went::Unsaid,
            _ if finds.all.is_empty() => Went::Missed,
            // The one that comes next, when it's at none
            None => Went::At(finds.all.iter().position(|own| own.start >= selection.start).unwrap_or_default() + 1, finds.all.len()),
            Some(place) => Went::At(place + 1, finds.all.len()),
        };
        let [typed, next, previous, close] = [Does::Typed, Does::Next, Does::Previous, Does::Close].map(Action::new);
        let root = bar_of(&self.lang, &finds.words, &went, Acts { typed, next, previous, close });
        finds.bar.update(cx, |own, cx| own.show(root, cx));
        cx.notify();
    }

    /// Selects the nearest one from there. After the last comes the first.
    fn go_to_found(&mut self, from: usize, back: bool, cx: &mut Context<Self>) {
        let Some(finds) = &self.finds else { return };
        let to = match back {
            true => finds.all.iter().rfind(|own| own.end <= from).or(finds.all.last()),
            false => finds.all.iter().find(|own| own.start >= from).or(finds.all.first()),
        };
        if let Some(to) = to.cloned() {
            self.select(to);
            self.follow = true;
        }
        self.show_find(cx);
    }

    fn changed(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.unlay();
        self.find(cx);
        self.follow = true;
        window.notify_text_input_changed(&self.focus);
        cx.emit(Typed::Changed);
        cx.notify();
    }

    fn done(&mut self, cx: &mut Context<Self>) {
        if self.text != self.said {
            self.said.clone_from(&self.text);
            cx.emit(Typed::Done);
        }
    }

    pub fn select_all(&mut self) {
        self.select(0..self.text.len());
    }

    pub fn select(&mut self, range: Range<usize>) {
        (self.from, self.caret) = (range.start, range.end);
    }

    fn selection(&self) -> Range<usize> {
        self.from.min(self.caret)..self.from.max(self.caret)
    }

    fn go(&mut self, to: usize, selecting: bool, window: &Window, cx: &mut Context<Self>) {
        self.caret = to;
        if !selecting {
            self.from = to;
        }
        if let Some(looks) = &mut self.looks {
            looks.next = None;
        }
        self.follow = true;
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn replace(&mut self, range: Range<usize>, with: &str, window: &Window, cx: &mut Context<Self>) {
        if self.own.disabled {
            return;
        }
        let look = if range.is_empty() { self.look() } else { self.looks.as_ref().map(|own| own.of[range.start]).unwrap_or_default() };
        let with = self.fitting(range.clone(), with);
        let typed = range.is_empty() && self.typing == Some(range.start) && !with.ends_with(char::is_whitespace);
        if !typed && self.marked.is_none() {
            self.remember();
        }
        self.text.replace_range(range.clone(), &with);
        if let Some(looks) = &mut self.looks {
            looks.of.splice(range.clone(), std::iter::repeat_n(look, with.len()));
            looks.next = None;
        }
        self.caret = range.start + with.len();
        self.from = self.caret;
        self.marked = None;
        self.typing = (!with.is_empty()).then_some(self.caret);
        self.changed(window, cx);
    }

    /// As much of it as may take the place of what's there.
    fn fitting(&self, range: Range<usize>, with: &str) -> String {
        let with = with.replace("\r\n", "\n").replace('\r', "\n");
        if self.code.is_some() {
            return with;
        }
        let stays = self.text.chars().count() - self.text[range.clone()].chars().count();
        let Some(looks) = &self.looks else {
            let room = self.own.max_length.map_or(usize::MAX, |most| most as usize).saturating_sub(stays);
            let with = if self.own.rows.is_some() { with } else { with.replace('\n', " ") };
            return with.chars().take(room).collect();
        };
        let breaks = self.text.matches('\n').count();
        let gone = self.text[range].matches('\n').count();
        let mut lines = looks.own.lines.map_or(usize::MAX, |most| most.max(1) as usize - 1).saturating_sub(breaks - gone);
        let mut room = looks.own.max_length.map_or(usize::MAX, |most| most as usize).saturating_sub(stays - (breaks - gone));
        let fits = |c: char| {
            if c == '\n' && lines > 0 {
                lines -= 1;
                return Some(c);
            }
            room = room.checked_sub(1)?;
            Some(if c == '\n' { ' ' } else { c })
        };
        with.chars().filter_map(fits).collect()
    }

    fn edit(&mut self, own: Edit, window: &Window, cx: &mut Context<Self>) {
        self.replace(own.range, &own.with, window, cx);
        (self.from, self.caret) = (own.select.start, own.select.end);
    }

    /// Deletes what's selected, or up to `to` when nothing is.
    fn delete(&mut self, to: usize, window: &Window, cx: &mut Context<Self>) {
        let range = if self.from == self.caret { to.min(self.caret)..to.max(self.caret) } else { self.selection() };
        if !range.is_empty() {
            self.replace(range, "", window, cx);
        }
    }

    fn before(&self) -> usize {
        self.text[..self.caret].grapheme_indices(true).next_back().map_or(0, |(at, _)| at)
    }

    fn after(&self) -> usize {
        self.text[self.caret..].graphemes(true).next().map_or(self.caret, |next| self.caret + next.len())
    }

    /// The start of the word before the caret. A password has none: its words aren't to be known.
    fn word_before(&self) -> usize {
        if self.own.r#type == InputType::Password {
            return 0;
        }
        self.text[..self.caret].unicode_word_indices().next_back().map_or(0, |(at, _)| at)
    }

    fn word_after(&self) -> usize {
        if self.own.r#type == InputType::Password {
            return self.text.len();
        }
        self.text[self.caret..].unicode_word_indices().next().map_or(self.text.len(), |(at, word)| self.caret + at + word.len())
    }

    fn copy(&self, cx: &mut App) {
        if self.from != self.caret && self.own.r#type != InputType::Password {
            cx.write_to_clipboard(ClipboardItem::new_string(self.text[self.selection()].into()));
        }
    }

    fn at(&self, position: Point<Pixels>) -> usize {
        self.near(position - self.bounds.origin + point(self.scroll, px(0.)))
    }

    /// What's nearest to a place in the text.
    fn near(&self, place: Point<Pixels>) -> usize {
        let Some((line, start, top)) = self.lines.last(|(_, top)| *top <= place.y) else { return 0 };
        let last = line.size(self.line_height).height - self.line_height / 2.;
        let within = point(place.x, (place.y - top).max(px(0.)).min(last));
        self.of_shown(start + line.closest_index_for_position(within, self.line_height).unwrap_or_else(|near| near))
    }

    /// Where something is in the text.
    fn place(&self, at: usize) -> Point<Pixels> {
        let at = if self.text.is_empty() { 0 } else { self.to_shown(at) };
        let Some((line, start, top)) = self.lines.last(|(start, _)| *start <= at) else { return Point::default() };
        let within = line.position_for_index(at - start, self.line_height).unwrap_or_default();
        point(within.x, top + within.y)
    }

    /// As many lines further down.
    fn by_lines(&self, lines: f32) -> usize {
        let place = self.place(self.caret);
        let to = place.y + self.line_height * (lines + 0.5);
        let all = self.lines.end.1;
        if to < px(0.) {
            return 0;
        }
        if to > all { self.text.len() } else { self.near(point(place.x, to)) }
    }

    fn up(&self) -> usize {
        self.by_lines(-1.)
    }

    fn down(&self) -> usize {
        self.by_lines(1.)
    }

    /// As many lines as are in view, but for one.
    fn page(&self) -> f32 {
        let height = if self.looks.is_some() { self.bounds.size.height } else { self.page.bounds().size.height };
        (height / self.line_height.max(px(1.)) - 1.).floor().max(1.)
    }

    fn page_up(&self) -> usize {
        self.by_lines(-self.page())
    }

    fn page_down(&self) -> usize {
        self.by_lines(self.page())
    }

    fn top(&self) -> usize {
        0
    }

    fn bottom(&self) -> usize {
        self.text.len()
    }

    /// What's drawn: a password is dots, of three bytes for each of its characters.
    fn shown(&self) -> SharedString {
        match self.own.r#type {
            InputType::Password => "•".repeat(self.text.chars().count()).into(),
            _ => self.text.clone().into(),
        }
    }

    fn to_shown(&self, at: usize) -> usize {
        match self.own.r#type {
            InputType::Password => self.text[..at].chars().count() * '•'.len_utf8(),
            _ => at,
        }
    }

    fn of_shown(&self, at: usize) -> usize {
        match self.own.r#type {
            InputType::Password => self.text.char_indices().nth(at / '•'.len_utf8()).map_or(self.text.len(), |(at, _)| at),
            _ => at.min(self.text.len()),
        }
    }

    #[expect(clippy::wrong_self_convention, reason = "it's the range that converts")]
    fn from_utf16(&self, range: &Range<usize>) -> Range<usize> {
        let find = |wanted: usize| {
            let mut units = 0;
            for (at, char) in self.text.char_indices() {
                if units >= wanted {
                    return at;
                }
                units += char.len_utf16();
            }
            self.text.len()
        };
        find(range.start)..find(range.end)
    }

    fn to_utf16(&self, range: Range<usize>) -> Range<usize> {
        let count = |at: usize| self.text[..at].encode_utf16().count();
        count(range.start)..count(range.end)
    }

    fn on_mouse_down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.own.disabled && self.code.is_none() {
            return;
        }
        window.focus(&self.focus, cx);
        window.request_virtual_keyboard();
        let at = self.at(event.position);
        match event.click_count {
            1 => {
                self.selecting = true;
                self.go(at, event.modifiers.shift, window, cx);
            }
            2 if self.own.r#type != InputType::Password => {
                self.caret = at;
                // Past the end it's the last one
                let word = self.text.split_word_bound_indices().find(|(start, word)| at < start + word.len() || start + word.len() == self.text.len());
                if let Some((start, word)) = word {
                    (self.from, self.caret) = (start, start + word.len());
                }
                cx.notify();
            }
            3 if self.code.is_some() => {
                self.go(at, false, window, cx);
                self.select(self.start()..(self.end() + 1).min(self.text.len()));
                cx.notify();
            }
            _ => {
                self.select_all();
                cx.notify();
            }
        }
    }
}

impl EntityInputHandler for Input {
    fn text_for_range(&mut self, range: Range<usize>, actual: &mut Option<Range<usize>>, _: &mut Window, _: &mut Context<Self>) -> Option<String> {
        let range = self.from_utf16(&range);
        actual.replace(self.to_utf16(range.clone()));
        Some(self.text[range].into())
    }

    fn selected_text_range(&mut self, _: bool, _: &mut Window, _: &mut Context<Self>) -> Option<UTF16Selection> {
        Some(UTF16Selection { range: self.to_utf16(self.selection()), reversed: self.caret < self.from })
    }

    fn set_selected_text_range(&mut self, range: Range<usize>, window: &mut Window, cx: &mut Context<Self>) {
        let range = self.from_utf16(&range);
        self.from = range.start;
        self.go(range.end, true, window, cx);
    }

    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.text.encode_utf16().count())
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked.clone().map(|range| self.to_utf16(range))
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        self.unlay();
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    fn replace_text_in_range(&mut self, range: Option<Range<usize>>, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        let range = range.map(|range| self.from_utf16(&range)).or_else(|| self.marked.clone()).unwrap_or(self.selection());
        self.replace(range, text, window, cx);
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range.map(|range| self.from_utf16(&range)).or_else(|| self.marked.clone()).unwrap_or(self.selection());
        let start = range.start;
        self.replace(range, text, window, cx);
        self.marked = (self.caret > start).then_some(start..self.caret);
        self.unlay();
        if let Some(selected) = selected {
            let base = self.to_utf16(0..start).end;
            let selected = self.from_utf16(&(base + selected.start..base + selected.end));
            (self.from, self.caret) = (selected.start, selected.end);
        }
    }

    fn bounds_for_range(&mut self, range: Range<usize>, _: Bounds<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let range = self.from_utf16(&range);
        let place = |at: usize| self.bounds.origin + self.place(at) - point(self.scroll, px(0.));
        Some(Bounds::from_corners(place(range.start), place(range.end) + point(px(0.), self.line_height)))
    }

    fn character_index_for_point(&mut self, point: Point<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        let at = self.at(point);
        Some(self.to_utf16(0..at).end)
    }

    fn accepts_text_input(&self, _: &mut Window, _: &mut Context<Self>) -> bool {
        !self.own.disabled
    }
}

impl Focusable for Input {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

macro_rules! moves {
    ($field:expr, $cx:expr, $($action:ident: $to:ident $selects:literal,)*) => {
        $field$(.on_action($cx.listener(|own, _: &$action, window, cx| own.go(own.$to(), $selects, window, cx))))*
    };
}

impl Input {
    /// Of the line.
    fn start(&self) -> usize {
        self.text[..self.caret].rfind('\n').map_or(0, |end| end + 1)
    }

    fn end(&self) -> usize {
        self.text[self.caret..].find('\n').map_or(self.text.len(), |length| self.caret + length)
    }

    /// One to the left, or the start of what's selected.
    fn left(&self) -> usize {
        if self.from == self.caret { self.before() } else { self.selection().start }
    }

    fn right(&self) -> usize {
        if self.from == self.caret { self.after() } else { self.selection().end }
    }
}

impl Input {
    fn draw_code(&self, code: &Code, theme: Theme, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let own = div()
            .id("field")
            .role(Role::MultilineTextInput)
            .aria_label(self.name.clone())
            .key_context(if self.tab_leaves { "Input lines file" } else { "Input lines file code" })
            .on_action(cx.listener(|own, _: &Find, _, cx| own.open_find(cx)))
            .on_key_down(cx.listener(|own, event: &KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" && own.finds.is_some() {
                    cx.stop_propagation();
                    return own.close_find(cx);
                }
                own.tab_leaves = event.keystroke.key == "escape";
                cx.notify();
            }))
            .track_focus(&self.focus)
            .size_full()
            // So that it's as wide as its longest line
            .flex()
            .items_start()
            .cursor(CursorStyle::IBeam)
            .font_family(FONT_CODE)
            .font_weight(FontWeight(t::WEIGHT_MEDIUM))
            .line_height(relative(LINE))
            .text_size(px(t::TEXT_SIZE_2))
            .text_color(theme.text)
            .child(Line(cx.entity()));
        let across = (!code.wraps).then(|| bar(Scrolled::Part(self.page.clone()), Axis::Horizontal, "bar across", window, cx).1);
        rolls(own.children(across), Axis::Vertical, &self.page, "bar", window, cx).when(!code.wraps, |own| own.overflow_x_scroll())
    }

    fn draw_styled(&self, label: &str, focused: bool, theme: Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        div()
            .id("field")
            .role(Role::MultilineTextInput)
            .aria_label(if self.name.is_empty() { label.to_string() } else { self.name.clone() })
            .key_context("Input lines styled")
            .track_focus(&self.focus)
            .w_full()
            .px(px(t::UIGAP_HALF))
            .py(px(t::UIGAP_ONEFOURTH))
            .border_1()
            .border_color(theme.border)
            .rounded(px(t::BORDER_RADIUS_HALF))
            .when(focused, |field| {
                field.shadow(vec![BoxShadow {
                    color: theme.primary.into(),
                    offset: point(px(0.), px(0.)),
                    blur_radius: px(0.),
                    spread_radius: px(t::THICK_BORDER_WIDTH),
                    inset: false,
                }])
            })
            .bg(theme.surface_raised)
            .font_family(FONT_CODE)
            .text_size(px(t::TEXT_SIZE_3))
            .line_height(relative(1.5))
            .cursor(CursorStyle::IBeam)
            .child(Line(cx.entity()))
    }

    fn draw(&self, focused: bool, theme: Theme, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let own = &self.own;
        let (height, size) = match own.size {
            ControlSize::Tiny | ControlSize::Small => (t::FIELD_SIZE_SMALL, t::TEXT_SIZE_2),
            ControlSize::Medium => (t::FIELD_SIZE_MEDIUM, t::TEXT_SIZE_3),
            ControlSize::Large => (t::FIELD_SIZE_LARGE, t::TEXT_SIZE_4),
        };
        let is_small = size == t::TEXT_SIZE_2;
        let wrong = own.invalid || !own.error.is_empty();
        if let Some(looks) = &self.looks {
            return self.draw_styled(&looks.own.label, focused, theme, cx);
        }
        let used = f32::from(u8::from(focused));
        if self.is_strip {
            let below = mix(theme.primary, toward("line", used, used, t::SHORT_TRANSITION, EASE, window, cx), theme.border);
            let own = div().id("field").role(Role::SearchInput).aria_label(own.placeholder.clone()).key_context("Input").track_focus(&self.focus);
            let own = own.w_full().px(px(t::UIGAP_THREEFOURTHS)).py(px(t::UIGAP_HALF)).border_b_1().border_color(below);
            return own.text_size(px(t::TEXT_SIZE_2)).cursor(CursorStyle::IBeam).child(Line(cx.entity()));
        }
        let lines = own.rows.map(|rows| {
            let page = div().id("page").relative().w_full().h(px(f32::from(rows) * size * t::LEADING_NORMAL)).child(Line(cx.entity()));
            rolls(page, Axis::Vertical, &self.page, "bar", window, cx)
        });
        let edges = toward("edges", used, used, t::MEDIUM_TRANSITION, EASE, window, cx);
        let line = toward("line", used, used, t::SHORT_TRANSITION, EASE, window, cx);
        // An icon stands nearer to the edge, which counts from outside the border
        let (padding, before) = if is_small { (t::UIGAP_THREEFOURTHS, t::UIGAP_HALF) } else { (t::UIGAP, t::UIGAP_THREEFOURTHS) };
        let fill = if own.disabled { theme.surface_inset } else { theme.field };
        div()
            .id("field")
            .role(match own.r#type {
                InputType::Password => Role::PasswordInput,
                _ if own.rows.is_some() => Role::MultilineTextInput,
                _ => Role::TextInput,
            })
            .aria_label([&self.name, &own.label, &own.placeholder].into_iter().find(|name| !name.is_empty()).cloned().unwrap_or_default())
            .key_context(if own.rows.is_some() { "Input lines" } else { "Input" })
            .track_focus(&self.focus)
            .relative()
            .flex()
            .items_center()
            .gap(px(t::UIGAP_ONEFOURTH + t::BORDER_WIDTH))
            .w_full()
            .map(|field| match own.rows {
                Some(_) => field.items_start().py(px(t::UIGAP_THREEFOURTHS)),
                None => field.h(px(height)),
            })
            .px(px(padding))
            .when(!own.icon.is_empty(), |field| field.pl(px(before - t::BORDER_WIDTH)))
            .rounded(px(t::CONTROL_RADIUS))
            .border_1()
            .map(|field| {
                if own.label.is_empty() {
                    let color = if wrong { theme.danger.into() } else { mix(theme.border_emphasis, edges, theme.border) };
                    return field.border_color(color).bg(fill);
                }
                let edge = if wrong { Edge::Wrong } else { Edge::Used(edges) };
                field.border_color(transparent_black()).children(name(&own.label, edge, t::CONTROL_RADIUS, fill, theme))
            })
            .text_size(px(size))
            .map(|field| match own.disabled {
                true => field.text_color(theme.text_faint).cursor_not_allowed(),
                false => field.when(wrong, |field| field.text_color(theme.danger_ink)).cursor(CursorStyle::IBeam),
            })
            .when(!own.icon.is_empty(), |field| {
                field.child(icon(own.icon.clone(), if is_small { t::ICON_SIZE_SMALL } else { t::ICON_SIZE_MEDIUM }).text_color(theme.text_faint))
            })
            .child(match lines {
                Some(lines) => div().flex_1().min_w_0().child(lines),
                None => div().flex_1().min_w_0().child(Line(cx.entity())),
            })
            .when(line > 0. && own.label.is_empty() && !own.disabled, |field| {
                let height = line * if is_small { t::THICK_BORDER_WIDTH } else { t::THICKEST_BORDER_WIDTH };
                let color = if wrong { theme.danger } else { theme.primary };
                field.child(edge(Axis::Horizontal, height, |_, _| Corners::all(px(t::CONTROL_RADIUS - t::BORDER_WIDTH)), color))
            })
    }
}

impl Input {
    /// The caret goes off and on while it's left where it is.
    fn blink(&mut self, focused: bool, window: &Window, cx: &mut Context<Self>) {
        if self.rests.1 != self.caret || self.rests.2 != self.text.len() || !focused {
            self.rests = (Instant::now(), self.caret, self.text.len());
        }
        let turns = focused && window.is_window_active();
        self.blinks = turns.then(|| {
            let left = BLINK.as_millis() - self.rests.0.elapsed().as_millis() % BLINK.as_millis();
            cx.spawn(async move |own, cx| {
                cx.background_executor().timer(Duration::from_millis(left as u64)).await;
                // quiet: the field is gone by now
                let _ = own.update(cx, |_, cx| cx.notify());
            })
        });
    }
}

impl Render for Input {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        if std::mem::take(&mut self.wants_keyboard) {
            window.focus(&self.focus, cx);
        }
        let focused = self.focus.is_focused(window);
        if std::mem::replace(&mut self.used, focused) && !focused {
            self.tab_leaves = false;
            self.done(cx);
            cx.emit(Typed::Left);
        }
        self.blink(focused, window, cx);
        let field = match &self.code {
            Some(code) => self.draw_code(code, theme, window, cx),
            None => self.draw(focused, theme, window, cx),
        };
        let field = moves!(field, cx,
            Left: left false, Right: right false, WordLeft: word_before false, WordRight: word_after false, Home: start false, End: end false,
            SelectLeft: before true, SelectRight: after true, SelectWordLeft: word_before true, SelectWordRight: word_after true,
            SelectHome: start true, SelectEnd: end true, Up: up false, Down: down false, SelectUp: up true, SelectDown: down true,
            PageUp: page_up false, PageDown: page_down false, Top: top false, Bottom: bottom false, SelectTop: top true, SelectBottom: bottom true,
        );
        let field = field
            .on_action(cx.listener(|own, _: &Backspace, window, cx| own.delete(own.before(), window, cx)))
            .on_action(cx.listener(|own, _: &Delete, window, cx| own.delete(own.after(), window, cx)))
            .on_action(cx.listener(|own, _: &DeleteWord, window, cx| own.delete(own.word_before(), window, cx)))
            .on_action(cx.listener(|own, _: &DeleteNextWord, window, cx| own.delete(own.word_after(), window, cx)))
            .on_action(cx.listener(|own, _: &SelectAll, _, cx| {
                own.select_all();
                cx.notify();
            }))
            .on_action(cx.listener(|own, _: &Copy, _, cx| own.copy(cx)))
            .on_action(cx.listener(|own, _: &Cut, window, cx| {
                own.copy(cx);
                if own.own.r#type != InputType::Password {
                    own.delete(own.caret, window, cx);
                }
            }))
            .on_action(cx.listener(|own, _: &Paste, window, cx| {
                if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
                    let text = if own.code.is_some() { &text } else { text.trim_end_matches(['\r', '\n']) };
                    own.replace_text_in_range(None, text, window, cx);
                }
            }))
            .on_action(cx.listener(|own, _: &Undo, window, cx| own.undo(true, window, cx)))
            .on_action(cx.listener(|own, _: &Redo, window, cx| own.undo(false, window, cx)))
            .on_action(cx.listener(|own, _: &Bold, window, cx| own.turn_on(StyledFormat::Bold, window, cx)))
            .on_action(cx.listener(|own, _: &Italic, window, cx| own.turn_on(StyledFormat::Italic, window, cx)))
            .on_action(cx.listener(|own, _: &Underline, window, cx| own.turn_on(StyledFormat::Underline, window, cx)))
            .on_action(cx.listener(|own, _: &Indent, window, cx| {
                if let Some(edit) = indent(&own.text, own.selection(), false) {
                    own.edit(edit, window, cx);
                }
            }))
            .on_action(cx.listener(|own, _: &Outdent, window, cx| {
                if let Some(edit) = indent(&own.text, own.selection(), true) {
                    own.edit(edit, window, cx);
                }
            }))
            .on_action(cx.listener(|own, _: &NewLine, window, cx| {
                if let Some(code) = &own.code {
                    return own.edit(new_line(&own.text, own.selection(), code.language == Some(Language::Yaml)), window, cx);
                }
                if own.fitting(own.selection(), "\n") == "\n" {
                    own.replace(own.selection(), "\n", window, cx);
                }
            }))
            .on_action(cx.listener(|own, _: &Submit, _, cx| {
                cx.emit(Typed::Submitted);
                own.done(cx);
            }))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            // What's pressed doesn't take the keyboard, but may take this away
            .on_mouse_down_out(cx.listener(|own, _, _, cx| own.done(cx)))
            .on_mouse_move(cx.listener(|own, event: &MouseMoveEvent, window, cx| {
                if own.selecting && event.dragging() {
                    own.go(own.at(event.position), true, window, cx);
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(|own, _, _, _| own.selecting = false))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|own, _, _, _| own.selecting = false));
        let Some(finds) = &self.finds else { return field.into_any_element() };
        // Beside the text and not in it, as its keys aren't the text's
        let over = div().flex_none().w_full().bg(theme.surface_raised).border_b_1().border_color(theme.border_subtle).child(finds.bar.clone());
        let over = over.on_key_down(cx.listener(|own, event: &KeyDownEvent, _, cx| {
            match event.keystroke.key.as_str() {
                "escape" => own.close_find(cx),
                "enter" if event.keystroke.modifiers.shift => own.go_to_found(own.selection().start, true, cx),
                _ => return,
            }
            cx.stop_propagation();
        }));
        let share = toward("finds", 0., 1., t::SHORT_TRANSITION, t::EASE_EMPHASIZED, window, cx);
        let over = risen(over.relative(), share, -t::UIGAP_HALF);
        div().size_full().flex().flex_col().child(over).child(div().flex_1().min_h_0().w_full().child(field)).into_any_element()
    }
}

/// The text itself, with its caret and selection.
struct Line(Entity<Input>);

/// What's to be laid out.
#[derive(Clone)]
struct Said {
    text: SharedString,
    runs: Vec<TextRun>,
    size: Pixels,
    line_height: Pixels,
}

impl Said {
    fn new(input: &Input, window: &Window, cx: &App) -> Self {
        let (theme, style) = (Theme::now(cx), window.text_style());
        let (size, line_height) = (style.font_size.to_pixels(window.rem_size()), window.line_height());
        if input.text.is_empty() {
            let text = SharedString::from(&input.own.placeholder);
            let style = TextStyle { color: theme.text_faint.into(), font_family: FONT_ROUNDED.into(), font_weight: FontWeight::BOLD, ..style };
            return Self { runs: vec![style.to_run(text.len())], text, size, line_height };
        }
        if let Some(code) = input.code.as_ref().filter(|_| input.marked.is_none()) {
            let text = code.laid.as_ref().map_or_else(|| input.shown(), |laid| laid.text.clone());
            return Self { runs: vec![style.to_run(text.len())], text, size, line_height };
        }
        let text = input.shown();
        let marked = input.marked.clone().map_or(0..0, |range| input.to_shown(range.start)..input.to_shown(range.end));
        let (shades, plain) = input.looks.as_ref().map(|looks| (looks.own.colors.as_slice(), Ink::from_hex(&looks.own.default_color))).unwrap_or_default();
        let look = |at: usize| (input.looks.as_ref().map(|looks| looks.of[at]).unwrap_or_default(), marked.contains(&at));
        let mut runs: Vec<TextRun> = Vec::new();
        let mut last = None;
        for (at, c) in text.char_indices() {
            let own = look(at);
            match runs.last_mut().filter(|_| last == Some(own)) {
                Some(run) => run.len += c.len_utf8(),
                None => {
                    let mut style = style.clone().highlight(highlight(Look { ink: own.0.ink.or(plain), ..own.0 }, shades, &theme));
                    if own.0.hidden {
                        style.color.fade_out(0.6);
                    }
                    if own.1 {
                        style.underline = Some(UnderlineStyle { color: None, thickness: px(1.), wavy: false });
                    }
                    runs.push(style.to_run(c.len_utf8()));
                }
            }
            last = Some(own);
        }
        Self { text, runs, size, line_height }
    }

    fn lay_out(&self, width: Option<Pixels>, window: &Window) -> Vec<WrappedLine> {
        let width = width.map(|width| (width - CARET).max(self.size));
        let lines = window.text_system().shape_text(self.text.clone(), self.size, &self.runs, width, None);
        lines.map(|lines| lines.into_vec()).unwrap_or_else(|error| {
            eprintln!("text wasn't laid out: {error:#}");
            Vec::new()
        })
    }
}

impl Input {
    /// How much room there is before its lines, for as many numbers as there are.
    fn number_lines(&mut self, said: &Said, window: &Window) {
        let count = self.code.as_ref().and_then(|own| own.laid.as_ref()).map_or_else(|| said.text.matches('\n').count() + 1, |laid| laid.count);
        let Some(code) = &mut self.code else { return };
        if !code.numbered {
            code.gutter = px(0.);
            return;
        }
        let digits = "0".repeat(count.to_string().len());
        let run = said.runs.first().map(|run| TextRun { len: digits.len(), ..run.clone() });
        let (digits, width) = (digits.len(), window.text_system().shape_line(digits.into(), said.size, run.as_slice(), None).width());
        code.gutter = (width + px(t::UIGAP + t::UIGAP_THREEFOURTHS)).max(width / digits as f32 * 4.);
    }

    /// Lays out a file, unless it's laid out like that already. Returns how large it is.
    fn lay(&mut self, said: &Said, width: Pixels, window: &Window, theme: &Theme) -> Size<Pixels> {
        let Some(code) = &mut self.code else { return Size::default() };
        let around = code.gutter + px(t::UIGAP_HALF + t::UIGAP);
        let (width, ink) = (code.wraps.then_some(width - around), said.runs.first().map(|run| run.color).unwrap_or_default());
        if code.laid.as_ref().is_none_or(|laid| (laid.width, laid.ink) != (width, ink)) {
            let runs = code.language.zip(said.runs.first()).filter(|_| !said.text.is_empty());
            let runs = runs.map_or_else(|| said.runs.clone(), |(own, plain)| own.runs(&said.text, plain, theme));
            code.laid = Some(Laid { text: said.text.clone(), count: said.text.matches('\n').count() + 1, width, ink, rest: Some((0, runs)) });
            self.lines = Rc::default();
        }
        // A long file that was just opened is there at once, and the rest of it a little later
        let is_new = self.caret == 0 && self.finds.is_none() && self.page.offset().y >= px(-1.);
        let count = code.laid.as_ref().map_or(1, |laid| laid.count);
        if let Some((from, runs)) = code.laid.as_mut().and_then(|laid| laid.rest.take()) {
            let rest = &said.text[from..];
            let end = rest.match_indices('\n').nth(AT_ONCE).map(|(end, _)| end).filter(|_| is_new);
            let length = end.unwrap_or(rest.len());
            let (runs, mut after) = split_runs(runs, length);
            let lines = Said { text: SharedString::from(rest[..length].to_string()), runs, ..said.clone() }.lay_out(width, window);
            // Nobody else has them while they're laid out
            if let Some(own) = Rc::get_mut(&mut self.lines) {
                own.add(lines, said.line_height);
            }
            if end.is_some() {
                after = split_runs(after, 1).1;
                if let Some(laid) = &mut code.laid {
                    laid.rest = Some((from + length + 1, after));
                }
                window.on_next_frame(|window, _| window.refresh());
            }
        }
        self.line_height = said.line_height;
        let waits = said.line_height * (count.saturating_sub(self.lines.all.len())) as f32;
        size(around + self.lines.wide, (self.lines.end.1 + waits).max(said.line_height) + px(t::UIGAP_HALF + t::UIGAP_DOUBLE))
    }

    /// Scrolls to where the caret is, if it has moved out of view.
    fn show_caret(&mut self, window: &mut Window) {
        let (place, start, top) = (self.place(self.caret), self.bounds.origin.x, self.bounds.origin.y);
        let caret = place.y;
        if !std::mem::take(&mut self.follow) {
            return;
        }
        let (view, room) = (self.page.bounds(), if self.code.is_some() { px(t::UIGAP_HALF) } else { px(0.) });
        let (above, below) = (view.top() + room - (top + caret), top + caret + self.line_height + room - view.bottom());
        let by = if above > px(0.) { above } else { -below.max(px(0.)) };
        let aside = self.code.as_ref().filter(|own| !own.wraps).map_or(px(0.), |code| {
            let (left, right) = (view.left() + code.gutter + room - (start + place.x), start + place.x + CARET + px(t::UIGAP) - view.right());
            if left > px(0.) { left } else { -right.max(px(0.)) }
        });
        if by != px(0.) || aside != px(0.) {
            let at = self.page.offset();
            self.page.set_offset(point((at.x + aside).min(px(0.)), (at.y + by).min(px(0.))));
            window.on_next_frame(|window, _| window.refresh());
        }
    }
}

impl Element for Line {
    type RequestLayoutState = Said;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, Said) {
        let input = self.0.read(cx);
        let said = Said::new(input, window, cx);
        if input.code.is_some() {
            self.0.update(cx, |input, _| input.number_lines(&said, window));
            let (own, input) = (said.clone(), self.0.clone());
            let whole = size(relative(1.).into(), relative(1.).into());
            let style = Style { min_size: whole, flex_shrink: 0., ..Default::default() };
            // As wide as its page at most, but as tall as it is, which is scrolled
            let wraps = input.read(cx).code.as_ref().is_some_and(|own| own.wraps);
            let style = Style { max_size: size(if wraps { relative(1.).into() } else { Length::Auto }, Length::Auto), ..style };
            let id = window.request_measured_layout(style, move |known, room, window, cx| {
                let width = known.width.or(if let AvailableSpace::Definite(width) = room.width { Some(width) } else { None });
                let theme = Theme::now(cx);
                input.update(cx, |input, _| match width {
                    Some(width) => input.lay(&own, width, window, &theme),
                    // How narrow it could be is asked first, which would have all of it laid out twice in every frame
                    None if wraps => size(px(0.), input.lines.end.1),
                    None => input.lay(&own, px(0.), window, &theme),
                })
            });
            return (id, said);
        }
        let rows = input.looks.as_ref().map(|looks| looks.own.lines.unwrap_or(3) as f32).or(input.own.rows.map(f32::from));
        let Some(rows) = rows else {
            let style = Style { size: size(relative(1.).into(), said.line_height.into()), ..Default::default() };
            return (window.request_layout(style, [], cx), said);
        };
        let (own, least) = (said.clone(), said.line_height * rows);
        let style = Style { size: size(relative(1.).into(), Length::Auto), ..Default::default() };
        let id = window.request_measured_layout(style, move |known, room, window, _| {
            let width = known.width.or(if let AvailableSpace::Definite(width) = room.width { Some(width) } else { None });
            let lines = own.lay_out(width, window);
            let height: Pixels = lines.iter().map(|line| line.size(own.line_height).height).sum();
            size(width.unwrap_or_default(), height.max(least))
        });
        (id, said)
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        said: &mut Said,
        window: &mut Window,
        cx: &mut App,
    ) {
        let theme = Theme::now(cx);
        self.0.update(cx, |input, _| {
            if let Some(code) = &input.code {
                let inside = point(code.gutter + px(t::UIGAP_HALF), px(t::UIGAP_HALF));
                input.lay(said, bounds.size.width, window, &theme);
                input.bounds = Bounds::from_corners(bounds.origin + inside, bounds.bottom_right());
                return input.show_caret(window);
            }
            let wraps = !input.is_field();
            input.lines = Rc::new(Rows::new(said.lay_out(wraps.then_some(bounds.size.width), window), said.line_height));
            (input.line_height, input.bounds) = (said.line_height, bounds);
            if input.own.rows.is_some() {
                input.show_caret(window);
            }
            // Keeps the caret in view, and no room free at the end while there's text out of view
            let (caret, width) = (input.place(input.caret).x, input.lines.all.first().map_or(px(0.), |line| line.width()));
            let most = if wraps || input.text.is_empty() { px(0.) } else { (width + CARET - bounds.size.width).max(px(0.)) };
            input.scroll = input.scroll.max(caret + CARET - bounds.size.width).min(caret).min(most).max(px(0.));
        });
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        whole: Bounds<Pixels>,
        said: &mut Said,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let input = self.0.read(cx);
        let (focus, lines, height, theme) = (input.focus.clone(), input.lines.clone(), input.line_height, Theme::now(cx));
        let (bounds, code) = (input.bounds, input.code.as_ref().map(|own| (own.gutter, own.numbered, input.page.bounds().left())));
        let marked = if code.is_some() { tint(theme.primary, 0.28) } else { theme.selection.into() };
        // The numbers stay while what's beside them is scrolled
        let shown = code.map_or(whole, |(gutter, _, left)| Bounds::from_corners(point(left + gutter, whole.top()), whole.bottom_right()));
        let numbers = code.filter(|own| own.1).map(|(gutter, _, left)| left + gutter - px(t::UIGAP_THREEFOURTHS));
        let origin = bounds.origin - point(input.scroll, px(0.));
        let writes = !input.own.disabled;
        let (selection, caret, rests) = (input.selection(), input.place(input.caret), input.rests.0);
        let (from, to) = (input.place(selection.start), input.place(selection.end));
        let found = input.finds.as_ref().map(|own| own.all.clone());
        let is_found = found.as_ref().is_some_and(|all| all.binary_search_by_key(&selection.start, |own| own.start).is_ok_and(|at| all[at] == selection));
        let marked = if is_found { tint(theme.warning, 0.5) } else { marked };
        let focused = focus.is_focused(window);
        // Of a long file, only what's in view
        let seen = |view: Bounds<Pixels>| {
            let first = lines.starts.partition_point(|own| own.1 <= view.top() - origin.y).saturating_sub(1);
            let all = lines.all[first..].iter().zip(&lines.starts[first..]).map(|(line, (start, below))| (line, *start, *below));
            all.take_while(move |own| origin.y + own.2 <= view.bottom())
        };
        window.handle_input(&focus, ElementInputHandler::new(bounds, self.0.clone()), cx);
        window.with_content_mask(Some(ContentMask { bounds: shown }), |window| {
            let view = window.content_mask().bounds;
            if (focused || found.is_some()) && !selection.is_empty() {
                let above = ((view.top() - origin.y - from.y) / height).floor().max(0.);
                let mut y = from.y + height * above;
                while y <= to.y && origin.y + y < view.bottom() {
                    let left = if y == from.y { from.x } else { px(0.) };
                    let right = if y == to.y { to.x } else { bounds.size.width };
                    window.paint_quad(fill(Bounds::from_corners(origin + point(left, y), origin + point(right, y + height)), marked));
                    y += height;
                }
            }
            for (line, start, below) in seen(view) {
                let (top, end) = (origin + point(px(0.), below), start + line.len());
                let within = found.iter().flat_map(|all| &all[all.partition_point(|own| own.end <= start)..]).take_while(|own| own.start < end);
                for own in within.filter(|own| **own != selection) {
                    let place = |at: usize| line.position_for_index(at.clamp(start, end) - start, height).unwrap_or_default();
                    let (from, to) = (place(own.start), place(own.end));
                    let mut y = from.y;
                    while y <= to.y {
                        let left = if y == from.y { from.x } else { px(0.) };
                        let right = if y == to.y { to.x } else { bounds.size.width };
                        window.paint_quad(fill(Bounds::from_corners(top + point(left, y), top + point(right, y + height)), tint(theme.warning, 0.3)));
                        y += height;
                    }
                }
                let drawn = line
                    .paint_background(top, height, TextAlign::Left, None, window, cx)
                    .and_then(|()| line.paint(top, height, TextAlign::Left, None, window, cx));
                if let Err(error) = drawn {
                    eprintln!("text wasn't drawn: {error:#}");
                }
            }
            if focused && writes && selection.is_empty() && (rests.elapsed().as_millis() / BLINK.as_millis()).is_multiple_of(2) {
                let (wide, ink) = if code.is_some() { (CARET / 2., theme.text) } else { (CARET, theme.primary) };
                window.paint_quad(fill(Bounds::new(origin + caret, size(wide, height)), ink));
            }
        });
        let Some(right) = numbers else { return };
        for (_, start, below) in seen(window.content_mask().bounds) {
            let place = lines.starts.partition_point(|own| own.0 < start);
            let (number, run) = ((place + 1).to_string(), said.runs.first());
            let run = run.map(|run| TextRun { len: number.len(), color: theme.text_faint.into(), ..run.clone() });
            let number = window.text_system().shape_line(number.into(), said.size, run.as_slice(), None);
            if let Err(error) = number.paint(point(right - number.width(), origin.y + below), height, TextAlign::Left, None, window, cx) {
                eprintln!("the number of a line wasn't drawn: {error:#}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use core::prelude::rust_2021::test;

    use super::*;

    #[test]
    fn looks_are_split_where_the_text_is() {
        let run = |len: usize, color: Hsla| TextRun { len, font: font("a"), color, background_color: None, underline: None, strikethrough: None };
        let (red, blue) = (red(), blue());
        let split = |at: usize| {
            let (first, rest) = split_runs(vec![run(3, red), run(4, blue)], at);
            [first, rest].map(|own| own.iter().map(|own| (own.len, own.color == red)).collect::<Vec<_>>())
        };
        assert_eq!(split(5), [vec![(3, true), (2, false)], vec![(2, false)]]);
        assert_eq!(split(3), [vec![(3, true)], vec![(4, false)]]);
        assert_eq!(split(0), [vec![], vec![(3, true), (4, false)]]);
    }
}
