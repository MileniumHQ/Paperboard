//! A terminal's screen: an emulator reads what its program prints, and this draws it and sends
//! back what's typed.
use std::{cell::RefCell, ops::Range, rc::Rc, time::Duration};

use alacritty_terminal::{
    Term,
    event::{Event, EventListener, WindowSize},
    grid::{Dimensions, Scroll},
    index::{Column, Direction, Point as Cell, Side},
    selection::{Selection, SelectionType},
    term::{
        ClipboardType, TermMode,
        cell::Flags,
        point_to_viewport,
        search::{Match, RegexIter, RegexSearch},
        viewport_to_point,
    },
    vte::ansi::{Color, CursorShape, NamedColor, Processor, Rgb},
};
use gpui::*;
use paper::{Action, FlexDirection, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    FONT_CODE, Out, PaperView, WORDS, input, keys,
    tokens::{self as t, Theme},
    view::Send,
};

mod lines;
mod marks;

const PADDING: f32 = t::UIGAP;
const BAR: f32 = 6.;
const BLINK: Duration = Duration::from_millis(530);
/// The cursor stays on once nothing has been typed for this many blinks.
const BLINKS: u32 = 40;

/// What's done with a terminal's own menu, question and find bar.
#[derive(Serialize, Deserialize)]
enum Own {
    Copy,
    CopyOutput,
    PreviousPrompt,
    NextPrompt,
    Paste,
    /// Pastes what was asked about.
    PasteSure,
    Find,
    Typed,
    Next,
    Previous,
    CloseFind,
    Close,
    /// One of the panel's, from the menu.
    Theirs(Action),
}

/// What the emulator says while it reads.
#[derive(Clone, Default)]
struct Heard(Rc<RefCell<Vec<Event>>>);

impl EventListener for Heard {
    fn send_event(&self, event: Event) {
        self.0.borrow_mut().push(event);
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Fit {
    cols: u16,
    rows: u16,
}

impl Dimensions for Fit {
    fn total_lines(&self) -> usize {
        self.rows.into()
    }

    fn screen_lines(&self) -> usize {
        self.rows.into()
    }

    fn columns(&self) -> usize {
        self.cols.into()
    }
}

/// What the pressed mouse button is doing.
#[derive(Clone, Copy, PartialEq)]
enum Held {
    Nothing,
    Selecting,
    /// The program hears about it.
    Theirs(u8),
    /// On the scroll bar, this far down its thumb.
    Bar(Pixels),
}

#[derive(Default)]
struct Find {
    words: String,
    search: Option<RegexSearch>,
    at: Option<Match>,
}

pub struct Terminal {
    stream: u32,
    lang: SharedString,
    send: Send,
    own: PaperTerminal,
    term: Term<Heard>,
    parser: Processor,
    marks: marks::Marks,
    lines: lines::Lines,
    heard: Heard,
    /// What's shown happened before this window looked.
    past: bool,
    pub undrawn: u64,
    focus: FocusHandle,
    focused: bool,
    wants_keyboard: bool,
    cell: Size<Pixels>,
    bounds: Bounds<Pixels>,
    asked: Option<Fit>,
    /// Being composed by an input method.
    marked: String,
    wheel: f32,
    held: Held,
    /// Where the program last heard the pointer is.
    told: Option<Cell>,
    link: Option<(String, Match)>,
    /// Draws the menu, the question and the find bar.
    over: Entity<PaperView>,
    menu: bool,
    /// The window is as narrow as one.
    on_phone: bool,
    asking: Option<String>,
    find: Option<Find>,
    lit: bool,
    blinking: Option<Task<()>>,
    /// Shows a frame its program began and didn't end.
    late: Option<Task<()>>,
}

impl Terminal {
    pub fn new(stream: u32, lang: SharedString, send: Send, cx: &mut Context<Self>) -> Self {
        let own = cx.weak_entity();
        let heard = Heard::default();
        let done = move |out, cx: &mut App| {
            if let Out::Say(ViewMessage::Act { on, value }) = out {
                // Later, as it changes the view that says it
                let own = own.clone();
                cx.defer(move |cx| {
                    // quiet: the terminal has closed, and what was over it with it
                    let _ = own.update(cx, |own, cx| own.act(on, value, cx));
                });
            }
        };
        Self {
            stream,
            over: cx.new(|cx| PaperView::over(lang.clone(), done, cx)),
            lang,
            send,
            own: PaperTerminal::default(),
            term: marks::new_term(&Fit { cols: 80, rows: 24 }, heard.clone()),
            parser: Processor::new(),
            marks: Default::default(),
            lines: Default::default(),
            heard,
            past: false,
            undrawn: 0,
            focus: cx.focus_handle().tab_stop(true),
            focused: false,
            wants_keyboard: false,
            cell: size(px(8.), px(18.)),
            bounds: Bounds::default(),
            asked: None,
            marked: String::new(),
            wheel: 0.,
            held: Held::Nothing,
            told: None,
            link: None,
            menu: false,
            on_phone: false,
            asking: None,
            find: None,
            lit: true,
            blinking: None,
            late: None,
        }
    }

    pub fn describe(&mut self, own: &PaperTerminal) {
        self.wants_keyboard |= own.focused && !self.own.focused;
        if own != &self.own {
            self.own.clone_from(own);
        }
    }

    /// It's out of view, so that it takes the keyboard again when it's back.
    pub fn hide(&mut self) {
        self.own.focused = false;
    }

    pub fn screen(&mut self, cols: u16, rows: u16, past: bool, cx: &mut Context<Self>) {
        let fit = Fit { cols: cols.max(2), rows: rows.max(1) };
        if past && !self.past {
            self.term = marks::new_term(&fit, self.heard.clone());
            self.parser = Processor::new();
            self.marks = Default::default();
            self.find = self.find.take().map(|find| Find { at: None, ..find });
        } else {
            self.marks.resize(&mut self.term, fit);
        }
        self.past = past;
        self.link = None;
        cx.notify();
    }

    pub fn print(&mut self, bytes: &[u8], cx: &mut Context<Self>) {
        self.undrawn += bytes.len() as u64;
        self.marks.print(&mut self.term, &mut self.parser, bytes);
        self.late = self.parser.sync_timeout().sync_timeout().map(|until| {
            cx.spawn(async move |own, cx| {
                cx.background_executor().timer(until.saturating_duration_since(std::time::Instant::now())).await;
                // quiet: the terminal has closed
                let _ = own.update(cx, |own, cx| {
                    own.parser.stop_sync(&mut own.term);
                    own.hear(cx);
                });
            })
        });
        self.hear(cx);
    }

    /// Does what the program asked for while it printed.
    fn hear(&mut self, cx: &mut Context<Self>) {
        cx.notify();
        for event in self.heard.0.take() {
            if self.past {
                continue;
            }
            let answer = match event {
                Event::PtyWrite(text) => text,
                Event::ColorRequest(index, answer) => answer(self.asked_color(index, &Theme::now(cx))),
                Event::TextAreaSizeRequest(answer) => answer(WindowSize {
                    num_lines: self.term.screen_lines() as u16,
                    num_cols: self.term.columns() as u16,
                    cell_width: f32::from(self.cell.width) as u16,
                    cell_height: f32::from(self.cell.height) as u16,
                }),
                Event::ClipboardStore(ClipboardType::Clipboard, text) => {
                    cx.write_to_clipboard(ClipboardItem::new_string(text));
                    continue;
                }
                _ => continue,
            };
            (self.send)(Out::Say(ViewMessage::Answer { stream: self.stream, text: answer }), cx);
        }
    }

    fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    fn mode(&self) -> TermMode {
        *self.term.mode()
    }

    /// Tells the panel that this is the one being used.
    fn used(&mut self, cx: &mut Context<Self>) {
        if !self.own.focused && !self.own.on_focus.is_none() {
            self.own.focused = true;
            (self.send)(Out::Say(ViewMessage::Act { on: self.own.on_focus.clone(), value: Value::Null }), cx);
        }
    }

    /// What was typed goes to the program, and the end of the screen into view.
    fn type_in(&mut self, bytes: impl Into<Vec<u8>>, cx: &mut Context<Self>) {
        self.used(cx);
        self.term.scroll_display(Scroll::Bottom);
        self.term.selection = None;
        self.blink(cx);
        (self.send)(Out::Stream(self.stream, bytes.into()), cx);
        cx.notify();
    }

    fn copy(&self, cx: &mut App) {
        match self.term.selection_to_string().filter(|text| !text.is_empty()) {
            Some(text) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
            None => self.failed("terminal.copyFailed", "terminal.nothingSelected", cx),
        }
    }

    fn copy_output(&self, cx: &mut App) {
        match self.marks.output(&self.term) {
            Some(text) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
            None => self.failed("terminal.copyOutputFailed", "terminal.noOutput", cx),
        }
    }

    fn failed(&self, title: &str, why: &str, cx: &mut App) {
        (self.send)(Out::Toast(Toast { title: self.say(title), message: self.say(why), variant: ToastVariant::Danger, ..Default::default() }), cx);
    }

    /// How a key that a terminal's own menu shows is pressed.
    fn shortcut(&self, key: &str) -> String {
        if cfg!(target_os = "macos") { format!("⌘{key}") } else { WORDS.get(&self.lang, "shortcut", &[("key", &key)]) }
    }

    fn paste(&mut self, text: Option<String>, cx: &mut Context<Self>) {
        // With an escape in it, a paste could say it has ended, and what follows would run
        let text: String = text.unwrap_or_default().chars().filter(|char| !char.is_control() || matches!(char, '\t' | '\r' | '\n')).collect();
        if text.is_empty() {
            return;
        }
        if self.own.confirm_paste && !self.mode().contains(TermMode::BRACKETED_PASTE) && text.contains(['\r', '\n']) {
            self.asking = Some(text);
            return self.show_over(cx);
        }
        self.paste_sure(&text, cx);
    }

    fn paste_sure(&mut self, text: &str, cx: &mut Context<Self>) {
        let text = text.replace("\r\n", "\r").replace('\n', "\r");
        self.type_in(if self.mode().contains(TermMode::BRACKETED_PASTE) { format!("\x1b[200~{text}\x1b[201~") } else { text }, cx);
    }

    fn act(&mut self, on: Action, value: Value, cx: &mut Context<Self>) {
        self.menu = false;
        // Written by `show_over`, so it can always be read
        let Ok(act) = on.read::<Own>() else { return };
        match act {
            Own::Copy => self.copy(cx),
            Own::CopyOutput => self.copy_output(cx),
            Own::PreviousPrompt => self.marks.jump(&mut self.term, true),
            Own::NextPrompt => self.marks.jump(&mut self.term, false),
            Own::Paste => self.paste(cx.read_from_clipboard().and_then(|item| item.text()), cx),
            Own::PasteSure => {
                if let Some(text) = self.asking.take() {
                    self.paste_sure(&text, cx);
                }
            }
            Own::Close => self.asking = None,
            Own::Find => self.open_find(cx),
            Own::Typed => {
                let words = value.as_str().unwrap_or_default().to_string();
                self.find = Some(Find { search: RegexSearch::new(&escape(&words)).ok().filter(|_| !words.is_empty()), words, at: None });
                self.find_next(Direction::Right, cx);
            }
            Own::Next => self.find_next(Direction::Right, cx),
            Own::Previous => self.find_next(Direction::Left, cx),
            Own::CloseFind => {
                self.find = None;
                self.term.selection = None;
                self.wants_keyboard = true;
            }
            Own::Theirs(on) => (self.send)(Out::Say(ViewMessage::Act { on, value }), cx),
        }
        self.show_over(cx);
    }

    fn open_find(&mut self, cx: &mut Context<Self>) {
        self.find.get_or_insert_default();
        self.show_over(cx);
    }

    fn find_next(&mut self, direction: Direction, cx: &mut Context<Self>) {
        let Some(Find { search: Some(search), at, .. }) = &mut self.find else { return };
        // Its line can have gone since
        at.take_if(|at| at.start().line < self.term.topmost_line());
        let from = match (at.as_ref(), direction) {
            (Some(at), Direction::Right) => at.end().add(&self.term, alacritty_terminal::index::Boundary::None, 1),
            (Some(at), Direction::Left) => at.start().sub(&self.term, alacritty_terminal::index::Boundary::None, 1),
            (None, Direction::Right) => Cell::new(self.term.topmost_line(), Column(0)),
            (None, Direction::Left) => Cell::new(self.term.bottommost_line(), self.term.last_column()),
        };
        *at = self.term.search_next(search, from, direction, if direction == Direction::Left { Side::Right } else { Side::Left }, None);
        if let Some(at) = at.clone() {
            self.term.scroll_to_point(*at.start());
        }
        cx.notify();
    }

    fn show_over(&mut self, cx: &mut Context<Self>) {
        let icon = |symbol: &str| PaperIcon { symbol: symbol.into(), ..Default::default() };
        let mut children = Vec::new();
        if let Some(find) = &self.find {
            let button = |symbol: &str, title: &str, act: Own| PaperButton {
                size: ControlSize::Tiny,
                icon: true,
                title: self.say(title),
                on_click: Action::new(act),
                children: nodes![icon(symbol)],
                ..Default::default()
            };
            let missed = !find.words.is_empty() && find.at.is_none();
            let input = PaperInput {
                key: "find".into(),
                icon: "search".into(),
                value: find.words.clone(),
                placeholder: self.say("find.placeholder"),
                invalid: missed,
                size: ControlSize::Small,
                full_width: true,
                auto_focus: true,
                on_input: Action::new(Own::Typed),
                on_submit: Action::new(Own::Next),
                ..Default::default()
            };
            let mut line = nodes![PaperFlex { grow: true, children: nodes![input], ..Default::default() }];
            if missed {
                line.extend(nodes![PaperText {
                    size: Some(1),
                    color: Some(PaperColor::TextSubtle),
                    truncate: true,
                    children: self.say("find.noMatches"),
                    ..Default::default()
                }]);
            }
            line.extend(nodes![
                button("keyboard_arrow_up", "find.previous", Own::Previous),
                button("keyboard_arrow_down", "find.next", Own::Next),
                button("close", "find.close", Own::CloseFind),
            ]);
            children.extend(nodes![PaperFlex {
                direction: FlexDirection::Row,
                align: Align::Center,
                gap: PaperSpacing::Half,
                padding: PaperSpacing::Half,
                children: line,
                ..Default::default()
            }]);
        }
        if self.menu {
            let item = |symbol: &str, words: &str, key: &str, act: Own| PaperContextMenuItem {
                icon: symbol.into(),
                keybind: if self.on_phone || key.is_empty() { String::new() } else { self.shortcut(key) },
                on_click: Action::new(act),
                children: self.say(words),
                ..Default::default()
            };
            let mut items = nodes![
                item("content_copy", "terminal.copy", "C", Own::Copy),
                item("content_paste", "terminal.paste", "V", Own::Paste),
                item("output", "terminal.copyOutput", "", Own::CopyOutput),
                item("search", "terminal.find", "F", Own::Find),
                item("keyboard_arrow_up", "terminal.previousPrompt", "↑", Own::PreviousPrompt),
                item("keyboard_arrow_down", "terminal.nextPrompt", "↓", Own::NextPrompt),
            ];
            items.extend(self.own.menu.iter().cloned().map(|node| match node {
                Node::PaperContextMenuItem(item) => PaperContextMenuItem { on_click: Action::new(Own::Theirs(item.on_click)), ..item }.into(),
                other => other,
            }));
            children.extend(nodes![PaperContextMenu { key: "menu".into(), on_close: Action::new(Own::Close), children: items, ..Default::default() }]);
        }
        if let Some(text) = &self.asking {
            let count = text.trim_end().replace("\r\n", "\n").split(['\r', '\n']).count();
            let words = |key: &str| WORDS.get(&self.lang, key, &[("count", &count)]);
            let button = |variant, words: &str, act: Own| PaperButton {
                variant,
                auto_focus: variant == PaperButtonVariant::Primary,
                on_click: Action::new(act),
                children: nodes![self.say(words)],
                ..Default::default()
            };
            const MOST: usize = 12;
            let shown: Vec<_> = text.lines().take(MOST).collect();
            let shown = shown.join("\n") + if text.lines().count() > MOST { "\n…" } else { "" };
            let said = nodes![
                PaperText { preset: PaperTextPreset::Body, children: words("paste.body"), ..Default::default() },
                PaperCode { children: shown, ..Default::default() }
            ];
            children.extend(nodes![PaperModal {
                key: "paste".into(),
                title: words("paste.title"),
                size: ModalSize::Small,
                on_close: Action::new(Own::Close),
                children: nodes![PaperFlex { gap: PaperSpacing::Half, children: said, ..Default::default() }],
                footer: nodes![
                    button(PaperButtonVariant::Text, "terminal.cancel", Own::Close),
                    button(PaperButtonVariant::Primary, "terminal.paste", Own::PasteSure)
                ],
                ..Default::default()
            }]);
        }
        let root = PaperFlex { children, ..Default::default() }.into();
        self.over.update(cx, |over, cx| over.show(root, cx));
        cx.notify();
    }

    fn blink(&mut self, cx: &mut Context<Self>) {
        self.lit = true;
        self.blinking = self.focused.then(|| {
            cx.spawn(async move |own, cx| {
                for _ in 0..BLINKS {
                    cx.background_executor().timer(BLINK).await;
                    let turned = own.update(cx, |own, cx| {
                        own.lit = !own.lit;
                        cx.notify();
                    });
                    if turned.is_err() {
                        break;
                    }
                }
            })
        });
    }

    /// The cell at a place in the window, and which half of it.
    fn at(&self, position: Point<Pixels>) -> (Cell, Side) {
        let inside = position - self.bounds.origin;
        let col = (inside.x / self.cell.width).max(0.);
        let row = ((inside.y / self.cell.height).max(0.) as usize).min(self.term.screen_lines() - 1);
        let side = if col.fract() < 0.5 { Side::Left } else { Side::Right };
        let last = self.term.columns() - 1;
        let cell = Cell::new(row, Column((col as usize).min(last)));
        (viewport_to_point(self.term.grid().display_offset(), cell), if col as usize > last { Side::Right } else { side })
    }

    /// Tells the program about the mouse, in the way it asked to hear it.
    fn report(&mut self, button: u8, pressed: bool, at: Cell, on: Modifiers, cx: &mut Context<Self>) {
        let code = button + 4 * u8::from(on.shift) + 8 * u8::from(on.alt) + 16 * u8::from(on.control);
        let (col, row) = (at.column.0 + 1, at.line.0.max(0) as usize + 1);
        let bytes = if self.mode().contains(TermMode::SGR_MOUSE) {
            format!("\x1b[<{code};{col};{row}{}", if pressed { 'M' } else { 'm' }).into_bytes()
        } else if col < 224 && row < 224 {
            vec![0x1b, b'[', b'M', 32 + if pressed { code } else { code | 3 }, 32 + col as u8, 32 + row as u8]
        } else {
            return;
        };
        (self.send)(Out::Stream(self.stream, bytes), cx);
    }

    /// Shift keeps the mouse for selecting.
    fn is_theirs(&self, on: Modifiers) -> bool {
        self.mode().intersects(TermMode::MOUSE_MODE) && !on.shift
    }

    fn on_mouse_down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        window.request_virtual_keyboard();
        self.used(cx);
        let (cell, side) = self.at(event.position);
        if event.button == MouseButton::Left
            && let Some(thumb) = self.thumb().filter(|_| event.position.x >= self.bounds.right() + px(PADDING - BAR * 2.))
        {
            let inside = event.position.y - thumb.top();
            self.held = Held::Bar(if (px(0.)..thumb.size.height).contains(&inside) { inside } else { thumb.size.height / 2. });
            self.drag_bar(event.position.y);
            return cx.notify();
        }
        let button = match event.button {
            MouseButton::Left => 0,
            MouseButton::Middle => 1,
            MouseButton::Right => 2,
            MouseButton::Navigate(_) => return,
        };
        if self.is_theirs(event.modifiers) {
            self.held = Held::Theirs(button);
            self.told = Some(cell);
            return self.report(button, true, cell, event.modifiers, cx);
        }
        match event.button {
            MouseButton::Left if event.modifiers.shift && self.term.selection.is_some() => {
                self.term.selection.iter_mut().for_each(|selection| selection.update(cell, side));
                self.held = Held::Selecting;
            }
            MouseButton::Left => {
                let kind = match event.click_count {
                    1 if event.modifiers.alt => SelectionType::Block,
                    1 => SelectionType::Simple,
                    2 => SelectionType::Semantic,
                    _ => SelectionType::Lines,
                };
                self.term.selection = Some(Selection::new(kind, cell, side));
                self.held = Held::Selecting;
            }
            #[cfg(any(target_os = "linux", target_os = "freebsd"))]
            MouseButton::Middle => self.paste(cx.read_from_primary().and_then(|item| item.text()), cx),
            MouseButton::Right => {
                self.menu = true;
                self.over.update(cx, |over, _| over.pointer = event.position);
                self.show_over(cx);
            }
            _ => {}
        }
        cx.notify();
    }

    fn on_mouse_move(&mut self, event: &MouseMoveEvent, hovered: bool, cx: &mut Context<Self>) {
        let (cell, side) = self.at(event.position);
        match self.held {
            Held::Bar(_) => {
                self.drag_bar(event.position.y);
                cx.notify();
            }
            Held::Selecting => {
                let lines = if event.position.y < self.bounds.top() { 1 } else { -i32::from(event.position.y > self.bounds.bottom()) };
                self.term.scroll_display(Scroll::Delta(lines));
                self.term.selection.iter_mut().for_each(|selection| selection.update(cell, side));
                cx.notify();
            }
            Held::Nothing | Held::Theirs(_) => {
                let button = if let Held::Theirs(button) = self.held { button } else { 3 };
                let hears = if button == 3 { TermMode::MOUSE_MOTION } else { TermMode::MOUSE_MOTION | TermMode::MOUSE_DRAG };
                if self.mode().intersects(hears) && self.is_theirs(event.modifiers) && (hovered || button != 3) && self.told != Some(cell) {
                    self.told = Some(cell);
                    self.report(button + 32, true, cell, event.modifiers, cx);
                }
                let link = if hovered { self.link_at(cell) } else { None };
                if self.link != link {
                    self.link = link;
                    cx.notify();
                }
            }
        }
    }

    fn on_mouse_up(&mut self, event: &MouseUpEvent, cx: &mut Context<Self>) {
        match std::mem::replace(&mut self.held, Held::Nothing) {
            Held::Theirs(button) => {
                let (cell, _) = self.at(event.position);
                self.report(button, false, cell, event.modifiers, cx);
            }
            Held::Selecting => {
                if self.term.selection.as_ref().is_none_or(Selection::is_empty) {
                    self.term.selection = None;
                    if let Some((url, _)) = self.link_at(self.at(event.position).0) {
                        cx.open_url(&url);
                    }
                } else {
                    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
                    if let Some(text) = self.term.selection_to_string() {
                        cx.write_to_primary(ClipboardItem::new_string(text));
                    }
                }
                cx.notify();
            }
            Held::Bar(_) | Held::Nothing => {}
        }
    }

    fn on_wheel(&mut self, event: &ScrollEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.wheel += match event.delta {
            ScrollDelta::Lines(lines) => lines.y,
            ScrollDelta::Pixels(pixels) => pixels.y / self.cell.height,
        };
        let lines = self.wheel.trunc() as i32;
        self.wheel -= lines as f32;
        if lines == 0 {
            return;
        }
        let mode = self.mode();
        if self.is_theirs(event.modifiers) {
            let (cell, _) = self.at(event.position);
            for _ in 0..lines.unsigned_abs() {
                self.report(if lines > 0 { 64 } else { 65 }, true, cell, event.modifiers, cx);
            }
        } else if mode.contains(TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL) {
            let arrow = match (lines > 0, mode.contains(TermMode::APP_CURSOR)) {
                (true, true) => "\x1bOA",
                (true, false) => "\x1b[A",
                (false, true) => "\x1bOB",
                (false, false) => "\x1b[B",
            };
            (self.send)(Out::Stream(self.stream, arrow.repeat(lines.unsigned_abs() as usize).into()), cx);
        } else {
            self.term.scroll_display(Scroll::Delta(lines));
            cx.notify();
        }
    }

    fn on_key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let (key, on) = (event.keystroke.key.as_str(), event.keystroke.modifiers);
        let ours = if cfg!(target_os = "macos") { on.platform && !on.control && !on.alt } else { on.control && on.shift && !on.alt };
        let page = on.shift && !on.control && !on.alt && !self.mode().contains(TermMode::ALT_SCREEN);
        match key {
            "c" if ours => self.copy(cx),
            "v" if ours => self.paste(cx.read_from_clipboard().and_then(|item| item.text()), cx),
            "f" if ours => self.open_find(cx),
            "up" if ours => self.marks.jump(&mut self.term, true),
            "down" if ours => self.marks.jump(&mut self.term, false),
            "insert" if on.control && !on.shift => self.copy(cx),
            "insert" if on.shift && !on.control => self.paste(cx.read_from_clipboard().and_then(|item| item.text()), cx),
            "pageup" if page => self.term.scroll_display(Scroll::PageUp),
            "pagedown" if page => self.term.scroll_display(Scroll::PageDown),
            "home" if page => self.term.scroll_display(Scroll::Top),
            "end" if page => self.term.scroll_display(Scroll::Bottom),
            _ => match keys::bytes(&event.keystroke, self.mode().contains(TermMode::APP_CURSOR)) {
                Some(bytes) => self.type_in(bytes, cx),
                None => return,
            },
        }
        cx.stop_propagation();
        cx.notify();
    }

    /// Where the scroll bar's thumb is, when there's something to scroll to.
    fn thumb(&self) -> Option<Bounds<Pixels>> {
        let (history, rows) = (self.term.history_size(), self.term.screen_lines());
        if history == 0 {
            return None;
        }
        let all = self.bounds.size.height;
        let height = (all * (rows as f32 / (rows + history) as f32)).max(px(t::UIGAP_DOUBLE));
        let share = 1. - self.term.grid().display_offset() as f32 / history as f32;
        let corner = point(self.bounds.right() + px(PADDING - BAR - 2.), self.bounds.top() + (all - height) * share);
        Some(Bounds::new(corner, size(px(BAR), height)))
    }

    fn drag_bar(&mut self, y: Pixels) {
        let (Held::Bar(inside), Some(thumb)) = (self.held, self.thumb()) else { return };
        let room = self.bounds.size.height - thumb.size.height;
        let share = 1. - ((y - inside - self.bounds.top()) / room.max(px(1.))).clamp(0., 1.);
        let wanted = (share * self.term.history_size() as f32).round() as i32;
        self.term.scroll_display(Scroll::Delta(wanted - self.term.grid().display_offset() as i32));
    }

    /// The address at a cell: one a program printed as a link, or as text.
    fn link_at(&self, at: Cell) -> Option<(String, Match)> {
        let grid = self.term.grid();
        let (start, end) = (self.term.line_search_left(at), self.term.line_search_right(at));
        let cells = || grid.iter_from(start).take_while(|cell| cell.point <= end);
        let first = Some(grid[start].clone()).map(|cell| (start, cell));
        let cells: Vec<_> = first.into_iter().chain(cells().map(|cell| (cell.point, cell.cell.clone()))).collect();
        let place = cells.iter().position(|(point, _)| *point == at)?;
        if let Some(link) = cells[place].1.hyperlink() {
            let same = |(_, cell): &(Cell, alacritty_terminal::term::cell::Cell)| cell.hyperlink().as_ref() == Some(&link);
            let before = cells[..place].iter().rev().take_while(|cell| same(cell)).count();
            let after = cells[place..].iter().take_while(|cell| same(cell)).count();
            return opens(link.uri()).then(|| (link.uri().into(), cells[place - before].0..=cells[place + after - 1].0));
        }
        let text: Vec<char> = cells.iter().map(|(_, cell)| cell.c).collect();
        let found = address(&text, place)?;
        let url: String = text[found.clone()].iter().collect();
        opens(&url).then(|| (url, cells[found.start].0..=cells[found.end - 1].0))
    }

    fn color(&self, color: Color, bold: bool, theme: &Theme) -> Hsla {
        let index = match color {
            Color::Spec(Rgb { r, g, b }) => return rgb_of(r, g, b).into(),
            Color::Indexed(index) => usize::from(index),
            Color::Named(name) => name as usize,
        };
        // Bold text is bright, as terminals have had it since they had 16 colors
        let index = if bold && index < 8 { index + 8 } else { index };
        match self.term.colors()[index] {
            Some(Rgb { r, g, b }) => rgb_of(r, g, b).into(),
            None => theme_color(index, theme),
        }
    }

    fn asked_color(&self, index: usize, theme: &Theme) -> Rgb {
        let set = self.term.colors()[index];
        set.unwrap_or_else(|| {
            let color = Rgba::from(theme_color(index, theme));
            let part = |part: f32| (part * 255.).round() as u8;
            Rgb { r: part(color.r), g: part(color.g), b: part(color.b) }
        })
    }

    /// Takes the room there is, and asks for a screen of that size.
    fn fit(&mut self, bounds: Bounds<Pixels>, cell: Size<Pixels>, cx: &mut App) {
        self.cell = cell;
        self.bounds = bounds;
        let fit = Fit { cols: (bounds.size.width / cell.width).max(0.) as u16, rows: (bounds.size.height / cell.height).max(0.) as u16 };
        if fit.cols >= 2 && fit.rows >= 1 && self.asked != Some(fit) {
            self.asked = Some(fit);
            (self.send)(Out::Say(ViewMessage::Resize { stream: self.stream, cols: fit.cols, rows: fit.rows }), cx);
        }
    }

    fn lay_out(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &App) -> Drawn {
        let theme = Theme::now(cx);
        let (offset, rows, cell) = (self.term.grid().display_offset(), self.term.screen_lines(), self.cell);
        let (first, last) = (viewport_to_point(offset, Cell::new(0, Column(0))), viewport_to_point(offset, Cell::new(rows - 1, self.term.last_column())));
        let matches: Vec<Match> = match &mut self.find {
            Some(Find { search: Some(search), .. }) => {
                RegexIter::new(self.term.line_search_left(first), self.term.line_search_right(last), Direction::Right, &self.term, search).collect()
            }
            _ => Vec::new(),
        };
        let found = self.find.as_ref().and_then(|find| find.at.as_ref());
        let content = self.term.renderable_content();
        let place = |row: usize, col: usize| bounds.origin + point(cell.width * col as f32, cell.height * row as f32);
        let cursor = point_to_viewport(offset, content.cursor.point).filter(|cursor| cursor.line < rows && self.marked.is_empty());
        let shape = match content.cursor.shape {
            CursorShape::Hidden => None,
            _ if !self.focused => Some(CursorShape::HollowBlock),
            shape => (self.lit || !self.term.cursor_style().blinking).then_some(shape),
        };
        let mut drawn = Drawn::default();
        let (mut words, mut blocks) = (Words::default(), Vec::new());
        let mut back: Option<(usize, Range<usize>, Hsla)> = None;
        let put_back = |drawn: &mut Drawn, back: Option<(usize, Range<usize>, Hsla)>| {
            if let Some((row, cols, color)) = back {
                drawn.quads.push(fill(Bounds::new(place(row, cols.start), size(cell.width * cols.len() as f32, cell.height)), color));
            }
        };
        for shown in content.display_iter {
            let Some(at) = point_to_viewport(offset, shown.point) else { continue };
            let (row, col, flags) = (at.line, at.column.0, shown.flags);
            let mut ink = self.color(shown.fg, flags.contains(Flags::BOLD), &theme);
            let mut paper = (shown.bg != Color::Named(NamedColor::Background)).then(|| self.color(shown.bg, false, &theme));
            if flags.contains(Flags::INVERSE) {
                (ink, paper) = (paper.unwrap_or(theme.surface_raised.into()), Some(ink));
            }
            if flags.contains(Flags::DIM) {
                ink.a *= t::OPACITY_MUTED;
            }
            if matches.iter().any(|found| found.contains(&shown.point)) {
                paper = Some(if found.is_some_and(|found| found.contains(&shown.point)) { theme.warning } else { theme.selection }.into());
            }
            if content.selection.is_some_and(|selection| selection.contains(shown.point)) {
                paper = Some(theme.selection.into());
            }
            if cursor == Some(at) && shape == Some(CursorShape::Block) {
                (ink, paper) = (theme.surface_raised.into(), Some(theme.primary.into()));
            }
            match &mut back {
                Some((of, cols, color)) if *of == row && cols.end == col && Some(*color) == paper => cols.end += 1,
                _ => put_back(&mut drawn, std::mem::replace(&mut back, paper.map(|paper| (row, col..col + 1, paper)))),
            }
            if flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) {
                continue;
            }
            let linked = self.link.as_ref().is_some_and(|(_, link)| link.contains(&shown.point));
            let lined = linked || flags.intersects(Flags::ALL_UNDERLINES);
            let run = TextRun {
                len: 0,
                font: Font { weight: if flags.contains(Flags::BOLD) { FontWeight::BOLD } else { FontWeight::NORMAL }, ..font(FONT_CODE) },
                color: ink,
                background_color: None,
                underline: lined.then(|| UnderlineStyle {
                    color: shown.underline_color().map(|color| self.color(color, false, &theme)),
                    thickness: px(1.),
                    wavy: flags.contains(Flags::UNDERCURL),
                }),
                strikethrough: flags.contains(Flags::STRIKEOUT).then(|| StrikethroughStyle { thickness: px(1.), color: None }),
            };
            if let Some((parts, share)) = block(shown.c).filter(|_| !flags.contains(Flags::HIDDEN)) {
                let (corner, ink) = (place(row, col), ink.opacity(share));
                blocks.extend(parts.map(|[x, y, wide, high]| {
                    let part = size(cell.width * (wide / 8.), cell.height * (high / 8.));
                    fill(Bounds::new(corner + point(cell.width * (x / 8.), cell.height * (y / 8.)), part), ink)
                }));
                continue;
            }
            if !flags.contains(Flags::HIDDEN)
                && let Some(line) = self.lines.quads(shown.c, place(row, col), cell, ink, window.scale_factor())
            {
                blocks.extend(line);
                continue;
            }
            let char = if flags.contains(Flags::HIDDEN) || shown.c == '\t' { ' ' } else { shown.c };
            let blank = char == ' ' && run.underline.is_none() && run.strikethrough.is_none();
            let wide = flags.contains(Flags::WIDE_CHAR);
            if words.next != Some((row, col)) || wide {
                drawn.lines.extend(words.shape(place, cell.width, window));
            }
            if blank && words.text.is_empty() {
                continue;
            }
            if words.text.is_empty() {
                words.at = (row, col);
            }
            words.push(char, shown.zerowidth().unwrap_or_default(), run);
            // A wide one stands alone, as it's as wide as two
            words.next = (!wide).then_some((row, col + 1));
        }
        put_back(&mut drawn, back);
        drawn.quads.extend(blocks);
        drawn.lines.extend(words.shape(place, cell.width, window));
        if let Some(cursor) = cursor {
            let corner = place(cursor.line, cursor.column.0);
            let line = px(t::THICK_BORDER_WIDTH);
            drawn.quads.extend(match shape {
                Some(CursorShape::Underline) => Some(fill(Bounds::new(corner + point(px(0.), cell.height - line), size(cell.width, line)), theme.primary)),
                Some(CursorShape::Beam) => Some(fill(Bounds::new(corner, size(line, cell.height)), theme.primary)),
                Some(CursorShape::HollowBlock) => Some(outline(Bounds::new(corner, cell), theme.primary, BorderStyle::Solid)),
                _ => None,
            });
        }
        if !self.marked.is_empty()
            && let Some(at) = point_to_viewport(offset, self.term.grid().cursor.point)
        {
            let run = TextRun {
                len: self.marked.len(),
                font: font(FONT_CODE),
                color: theme.text.into(),
                background_color: Some(theme.surface_raised.into()),
                underline: Some(UnderlineStyle { color: None, thickness: px(1.), wavy: false }),
                strikethrough: None,
            };
            let line = window.text_system().shape_line(self.marked.clone().into(), px(t::TEXT_SIZE_2), &[run], None);
            drawn.lines.push((place(at.line, at.column.0), line));
        }
        drawn.quads.extend(self.thumb().map(|thumb| fill(thumb, theme.border_strong).corner_radii(px(BAR / 2.))));
        drawn
    }
}

/// Cells side by side, drawn as one line of text.
#[derive(Default)]
struct Words {
    at: (usize, usize),
    text: String,
    runs: Vec<TextRun>,
    /// Which cell would come next.
    next: Option<(usize, usize)>,
}

impl Words {
    fn push(&mut self, char: char, marks: &[char], run: TextRun) {
        let before = self.text.len();
        self.text.push(char);
        self.text.extend(marks);
        let len = self.text.len() - before;
        match self.runs.last_mut() {
            Some(last) if (TextRun { len: last.len, ..run.clone() }) == *last => last.len += len,
            _ => self.runs.push(TextRun { len, ..run }),
        }
    }

    fn shape(&mut self, place: impl Fn(usize, usize) -> Point<Pixels>, width: Pixels, window: &Window) -> Option<(Point<Pixels>, ShapedLine)> {
        let Self { at, text, runs, .. } = std::mem::take(self);
        (!text.is_empty()).then(|| (place(at.0, at.1), window.text_system().shape_line(text.into(), px(t::TEXT_SIZE_2), &runs, Some(width))))
    }
}

#[derive(Default)]
struct Drawn {
    quads: Vec<PaintQuad>,
    lines: Vec<(Point<Pixels>, ShapedLine)>,
}

/// The parts of a cell that a block character fills, in eighths from the top left, and how
/// strongly. Drawn here because a font's own leave gaps between lines.
fn block(char: char) -> Option<(impl Iterator<Item = [f32; 4]>, f32)> {
    let code = u32::from(char).checked_sub(0x2580)?;
    let (all, eighths) = ([0., 0., 8., 8.], |count: u32| count as f32);
    let one = match code {
        0x00 => [0., 0., 8., 4.],
        0x01..=0x08 => [0., 8. - eighths(code), 8., eighths(code)],
        0x09..=0x0f => [0., 0., eighths(0x10 - code), 8.],
        0x10 => [4., 0., 4., 8.],
        0x11..=0x13 => all,
        0x14 => [0., 0., 8., 1.],
        0x15 => [7., 0., 1., 8.],
        0x16..=0x1f => {
            // Which quarters: upper left, upper right, lower left, lower right
            let quarters = [0b0010, 0b0001, 0b1000, 0b1011, 0b1001, 0b1110, 0b1101, 0b0100, 0b0110, 0b0111][code as usize - 0x16];
            let corner = |at: usize| (quarters & (8 >> at) != 0).then_some([(at % 2) as f32 * 4., (at / 2) as f32 * 4., 4., 4.]);
            return Some(([corner(0), corner(1), corner(2), corner(3)].into_iter().flatten(), 1.));
        }
        _ => return None,
    };
    let share = if let 0x11..=0x13 = code { eighths(code - 0x10) / 4. } else { 1. };
    Some(([Some(one), None, None, None].into_iter().flatten(), share))
}

fn rgb_of(r: u8, g: u8, b: u8) -> Rgba {
    rgb(u32::from_be_bytes([0, r, g, b]))
}

/// The 256 colors: the theme's 16, a cube and a ramp of greys; then what text and cursor have.
pub fn theme_color(index: usize, theme: &Theme) -> Hsla {
    match index {
        0 => theme.surface_sunken,
        1 | 9 => theme.danger,
        2 | 10 => theme.success,
        3 | 11 => theme.warning,
        4 | 12 => theme.primary,
        5 | 13 => theme.extra_2,
        6 | 14 => theme.extra_1,
        8 => theme.text_subtle,
        16..=231 => {
            let level = |step: usize| if step == 0 { 0 } else { 55 + 40 * step as u8 };
            rgb_of(level((index - 16) / 36), level((index - 16) / 6 % 6), level((index - 16) % 6))
        }
        232..=255 => {
            let grey = 8 + 10 * (index - 232) as u8;
            rgb_of(grey, grey, grey)
        }
        // 256 is the text's
        257 => theme.surface_raised,
        258 => theme.primary,
        _ => theme.text,
    }
    .into()
}

/// Opened in a browser: anything secure, and what this computer serves itself.
pub fn opens(url: &str) -> bool {
    let host = url.strip_prefix("http://").map(|rest| rest.split(['/', '?', '#']).next().unwrap_or_default());
    let host = host.map(|host| host.rsplit_once(':').filter(|(_, port)| port.bytes().all(|byte| byte.is_ascii_digit())).map_or(host, |(name, _)| name));
    url.starts_with("https://") || matches!(host, Some("localhost" | "127.0.0.1" | "[::1]"))
}

/// Which characters around `at` are a web address.
fn address(text: &[char], at: usize) -> Option<Range<usize>> {
    let ends = |char: &char| char.is_whitespace() || char.is_control() || matches!(char, '"' | '\'' | '<' | '>' | '`' | '|');
    let start = text[..=at].iter().rposition(ends).map_or(0, |end| end + 1);
    let mut end = text[at..].iter().position(ends).map_or(text.len(), |end| at + end);
    let starts = |place: &usize| ["http://", "https://"].iter().any(|scheme| text[*place..end].iter().copied().take(scheme.len()).eq(scheme.chars()));
    let start = (start..=at.min(end.checked_sub(1)?)).rev().find(starts)?;
    // What closes a sentence or a bracket around it isn't part of it
    while let Some(last) = text[start..end].last() {
        let count = |wanted: char| text[start..end].iter().filter(|char| **char == wanted).count();
        let open = match last {
            '.' | ',' | ';' | ':' | '!' | '?' => None,
            ')' => Some('('),
            ']' => Some('['),
            '}' => Some('{'),
            _ => break,
        };
        if open.is_some_and(|open| count(open) >= count(*last)) {
            break;
        }
        end -= 1;
    }
    (at < end).then_some(start..end)
}

/// A pattern that finds just these words.
fn escape(words: &str) -> String {
    words.chars().flat_map(|char| (char.is_ascii_punctuation()).then_some('\\').into_iter().chain([char])).collect()
}

impl EntityInputHandler for Terminal {
    fn text_for_range(&mut self, _: Range<usize>, _: &mut Option<Range<usize>>, _: &mut Window, _: &mut Context<Self>) -> Option<String> {
        None
    }

    fn selected_text_range(&mut self, _: bool, _: &mut Window, _: &mut Context<Self>) -> Option<UTF16Selection> {
        Some(UTF16Selection { range: 0..0, reversed: false })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        (!self.marked.is_empty()).then(|| 0..self.marked.encode_utf16().count())
    }

    fn unmark_text(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        self.marked.clear();
        cx.notify();
    }

    fn replace_text_in_range(&mut self, _: Option<Range<usize>>, text: &str, _: &mut Window, cx: &mut Context<Self>) {
        self.marked.clear();
        if !text.is_empty() {
            self.type_in(text, cx);
        }
    }

    fn replace_and_mark_text_in_range(&mut self, _: Option<Range<usize>>, text: &str, _: Option<Range<usize>>, _: &mut Window, cx: &mut Context<Self>) {
        self.marked = text.into();
        cx.notify();
    }

    fn bounds_for_range(&mut self, _: Range<usize>, _: Bounds<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let at = point_to_viewport(self.term.grid().display_offset(), self.term.grid().cursor.point)?;
        Some(Bounds::new(self.bounds.origin + point(self.cell.width * at.column.0 as f32, self.cell.height * at.line as f32), self.cell))
    }

    fn character_index_for_point(&mut self, _: Point<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        None
    }
}

impl Focusable for Terminal {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for Terminal {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.wants_keyboard) {
            window.focus(&self.focus, cx);
        }
        let focused = self.focus.is_focused(window) && window.is_window_active();
        if focused != self.focused {
            self.focused = focused;
            self.blink(cx);
            if self.mode().contains(TermMode::FOCUS_IN_OUT) {
                (self.send)(Out::Stream(self.stream, if focused { "\x1b[I" } else { "\x1b[O" }.into()), cx);
            }
            if focused {
                // Whoever looks at it last has it at their size
                self.asked = None;
            }
        }
        let theme = Theme::now(cx);
        let screen = div()
            .id("screen")
            .role(Role::Terminal)
            .key_context("Terminal")
            .track_focus(&self.focus)
            .flex_1()
            .min_h_0()
            .w_full()
            .p(px(PADDING))
            .child(crate::ground(theme.surface_raised))
            .cursor(if self.link.is_some() { CursorStyle::PointingHand } else { CursorStyle::IBeam })
            .on_key_down(cx.listener(Self::on_key))
            .on_action(cx.listener(|own, _: &input::Copy, _, cx| own.copy(cx)))
            .on_action(cx.listener(|own, _: &input::Paste, _, cx| own.paste(cx.read_from_clipboard().and_then(|item| item.text()), cx)))
            .on_any_mouse_down(cx.listener(Self::on_mouse_down))
            .on_scroll(cx.listener(Self::on_wheel))
            .child(Screen(cx.entity()));
        self.on_phone = crate::inside(window).size.width < px(crate::draw::beside::PANEL);
        // Always there, as it's what gives the keyboard back once its menu has closed
        let over = div().flex_none().w_full().child(self.over.clone());
        let over = over.on_key_down(cx.listener(|own, event: &KeyDownEvent, _, cx| {
            let act = match event.keystroke.key.as_str() {
                "escape" => Own::CloseFind,
                "enter" if event.keystroke.modifiers.shift => Own::Previous,
                _ => return,
            };
            cx.stop_propagation();
            own.act(Action::new(act), Value::Null, cx);
        }));
        div().flex().flex_col().size_full().overflow_hidden().child(over).child(screen)
    }
}

/// The cells.
struct Screen(Entity<Terminal>);

impl Element for Screen {
    type RequestLayoutState = ();
    type PrepaintState = (Drawn, Hitbox);

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        let style = Style { size: size(relative(1.).into(), relative(1.).into()), ..Default::default() };
        (window.request_layout(style, [], cx), ())
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) -> (Drawn, Hitbox) {
        let (text, code) = (window.text_system().clone(), px(t::TEXT_SIZE_2));
        let font = text.resolve_font(&font(FONT_CODE));
        let width = text.ch_advance(font, code).unwrap_or(px(8.));
        let cell = size(width, (text.ascent(font, code) + text.descent(font, code).abs()).ceil());
        let drawn = self.0.update(cx, |terminal, cx| {
            terminal.fit(bounds, cell, cx);
            terminal.lay_out(bounds, window, cx)
        });
        (drawn, window.insert_hitbox(bounds.dilate(px(PADDING)), HitboxBehavior::Normal))
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        (drawn, hitbox): &mut (Drawn, Hitbox),
        window: &mut Window,
        cx: &mut App,
    ) {
        let terminal = self.0.read(cx);
        let (focus, height) = (terminal.focus.clone(), terminal.cell.height);
        window.handle_input(&focus, ElementInputHandler::new(bounds, self.0.clone()), cx);
        for quad in drawn.quads.drain(..) {
            window.paint_quad(quad);
        }
        for (at, line) in &drawn.lines {
            if let Err(error) = line.paint(*at, height, TextAlign::Left, None, window, cx) {
                eprintln!("a terminal's line wasn't drawn: {error:#}");
            }
        }
        // Heard outside of it too, as a selection can be dragged past its edge
        let (own, hitbox) = (self.0.clone(), hitbox.clone());
        window.on_mouse_event({
            let own = own.clone();
            move |event: &MouseMoveEvent, phase, window, cx| {
                if phase.bubble() {
                    own.update(cx, |own, cx| own.on_mouse_move(event, hitbox.is_hovered(window), cx));
                }
            }
        });
        window.on_mouse_event(move |event: &MouseUpEvent, phase, _, cx| {
            if phase.bubble() {
                own.update(cx, |own, cx| own.on_mouse_up(event, cx));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    // Not `*`, as gpui has a `test` of its own
    use super::{address, opens};

    #[test]
    fn addresses_end_where_a_reader_sees_them_end() {
        let find = |text: &str, at: usize| {
            let text: Vec<char> = text.chars().collect();
            address(&text, at).map(|range| text[range].iter().collect::<String>())
        };
        assert_eq!(find("see https://a.dev/x_(y).", 10).as_deref(), Some("https://a.dev/x_(y)"));
        assert_eq!(find("(https://a.dev/x)", 5).as_deref(), Some("https://a.dev/x"));
        assert_eq!(find("see https://a.dev now", 1), None);
        assert_eq!(find("see https://a.dev.", 17), None);
    }

    #[test]
    fn only_safe_addresses_open() {
        for (url, expected) in [
            ("https://a.dev", true),
            ("http://a.dev", false),
            ("http://localhost:3000/x", true),
            ("http://[::1]:80", true),
            ("http://localhost.a.dev", false),
            ("http://localhost@a.dev", false),
            ("file:///etc/passwd", false),
        ] {
            assert_eq!(opens(url), expected, "{url}");
        }
    }
}
