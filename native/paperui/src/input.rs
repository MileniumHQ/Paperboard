//! A line of text being typed.
use std::ops::Range;

use gpui::{prelude::FluentBuilder, *};
use paper::{ControlSize, InputType, PaperInput};
use unicode_segmentation::UnicodeSegmentation;

use crate::{
    FONT_ROUNDED,
    draw::{
        icon,
        name::{Edge, name},
    },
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
        Submit,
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
        KeyBinding::new("enter", Submit, on),
    ]);
    if cfg!(target_os = "macos") {
        cx.bind_keys([
            KeyBinding::new("cmd-left", Home, on),
            KeyBinding::new("cmd-right", End, on),
            KeyBinding::new("cmd-shift-left", SelectHome, on),
            KeyBinding::new("cmd-shift-right", SelectEnd, on),
        ]);
    }
}

pub enum Typed {
    Changed,
    Submitted,
    /// It isn't what it was, and that's how it's to stay.
    Done,
}

pub struct Input {
    pub own: PaperInput,
    /// What it's for, as far as something around it says so.
    pub name: String,
    pub text: String,
    /// What it was when that was last said.
    said: String,
    /// Where the selection was started, and where it is now: the caret.
    from: usize,
    caret: usize,
    /// Being composed by an input method, and not yet typed.
    marked: Option<Range<usize>>,
    focus: FocusHandle,
    line: Option<ShapedLine>,
    bounds: Bounds<Pixels>,
    /// How far a line too long for the field has moved.
    scroll: Pixels,
    selecting: bool,
    /// It had the keyboard when it was last drawn.
    used: bool,
}

impl EventEmitter<Typed> for Input {}

impl Input {
    pub fn new(own: &PaperInput, cx: &mut Context<Self>) -> Self {
        let text = own.value.clone();
        Self {
            own: own.clone(),
            name: String::new(),
            said: text.clone(),
            from: 0,
            caret: text.len(),
            text,
            marked: None,
            focus: cx.focus_handle().tab_stop(true),
            line: None,
            bounds: Bounds::default(),
            scroll: px(0.),
            selecting: false,
            used: false,
        }
    }

    pub fn describe(&mut self, own: &PaperInput) {
        if own.value != self.own.value {
            self.said.clone_from(&own.value);
            if own.value != self.text {
                self.text.clone_from(&own.value);
                self.marked = None;
                (self.from, self.caret) = (self.text.len(), self.text.len());
            }
        }
        if own != &self.own {
            self.own.clone_from(own);
        }
    }

    pub fn set(&mut self, text: String, cx: &mut Context<Self>) {
        (self.from, self.caret, self.marked) = (text.len(), text.len(), None);
        self.text = text;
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
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn replace(&mut self, range: Range<usize>, with: &str, window: &Window, cx: &mut Context<Self>) {
        self.text.replace_range(range.clone(), with);
        self.caret = range.start + with.len();
        self.from = self.caret;
        window.notify_text_input_changed(&self.focus);
        cx.emit(Typed::Changed);
        cx.notify();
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
        let shown = self.line.as_ref().map_or(0, |line| line.closest_index_for_x(position.x - self.bounds.left() + self.scroll));
        self.of_shown(shown)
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
        if self.own.disabled {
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
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    fn replace_text_in_range(&mut self, range: Option<Range<usize>>, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        let range = range.map(|range| self.from_utf16(&range)).or(self.marked.take()).unwrap_or(self.selection());
        self.replace(range, &text.replace(['\n', '\r'], " "), window, cx);
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range.map(|range| self.from_utf16(&range)).or(self.marked.take()).unwrap_or(self.selection());
        let start = range.start;
        self.replace(range, text, window, cx);
        self.marked = (!text.is_empty()).then(|| start..start + text.len());
        if let Some(selected) = selected {
            let base = self.to_utf16(0..start).end;
            let selected = self.from_utf16(&(base + selected.start..base + selected.end));
            (self.from, self.caret) = (selected.start, selected.end);
        }
    }

    fn bounds_for_range(&mut self, range: Range<usize>, _: Bounds<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let (range, line) = (self.from_utf16(&range), self.line.as_ref()?);
        let x = |at: usize| self.bounds.left() + line.x_for_index(self.to_shown(at)) - self.scroll;
        Some(Bounds::from_corners(point(x(range.start), self.bounds.top()), point(x(range.end), self.bounds.bottom())))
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
    fn start(&self) -> usize {
        0
    }

    fn end(&self) -> usize {
        self.text.len()
    }

    /// One to the left, or the start of what's selected.
    fn left(&self) -> usize {
        if self.from == self.caret { self.before() } else { self.selection().start }
    }

    fn right(&self) -> usize {
        if self.from == self.caret { self.after() } else { self.selection().end }
    }
}

impl Render for Input {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        let focused = self.focus.is_focused(window);
        if std::mem::replace(&mut self.used, focused) && !focused {
            self.done(cx);
        }
        let own = &self.own;
        let (height, size) = match own.size {
            ControlSize::Tiny | ControlSize::Small => (t::FIELD_SIZE_SMALL, t::TEXT_SIZE_2),
            ControlSize::Medium => (t::FIELD_SIZE_MEDIUM, t::TEXT_SIZE_3),
            ControlSize::Large => (t::FIELD_SIZE_LARGE, t::TEXT_SIZE_4),
        };
        let is_small = size == t::TEXT_SIZE_2;
        let field = div()
            .id("field")
            .role(if own.r#type == InputType::Password { Role::PasswordInput } else { Role::TextInput })
            .aria_label([&self.name, &own.label, &own.placeholder].into_iter().find(|name| !name.is_empty()).cloned().unwrap_or_default())
            .key_context("Input")
            .track_focus(&self.focus)
            .relative()
            .flex()
            .items_center()
            .gap(px(t::UIGAP_ONEFOURTH))
            .w_full()
            .h(px(height))
            .px(px(t::UIGAP))
            .when(!own.icon.is_empty(), |field| field.pl(px(if is_small { t::UIGAP_HALF } else { t::UIGAP_THREEFOURTHS })))
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .map(|field| {
                let wrong = !own.error.is_empty();
                if own.label.is_empty() {
                    return field.border_color(if wrong { theme.danger } else { theme.border }).bg(theme.field);
                }
                let edge = if wrong {
                    Edge::Wrong
                } else if focused {
                    Edge::Used
                } else {
                    Edge::Plain
                };
                field.border_color(transparent_black()).children(name(&own.label, edge, t::BORDER_RADIUS, theme.field, theme))
            })
            .text_size(px(size))
            .when(own.disabled, |field| field.opacity(t::OPACITY_DISABLED).cursor_not_allowed())
            .when(!own.disabled, |field| field.cursor(CursorStyle::IBeam))
            .when(!own.icon.is_empty(), |field| {
                field.child(icon(own.icon.clone(), if is_small { t::ICON_SIZE_SMALL } else { t::ICON_SIZE_MEDIUM }).text_color(theme.text_faint))
            })
            .child(div().flex_1().min_w_0().child(Line(cx.entity())))
            .when(focused && own.label.is_empty(), |field| {
                // Its own shape, as rounded corners don't cut what's inside
                let line = div().absolute().inset(px(-1.)).rounded(px(t::BORDER_RADIUS)).border_b(px(t::THICKEST_BORDER_WIDTH));
                field.child(line.border_color(theme.primary))
            });
        let field = moves!(field, cx,
            Left: left false, Right: right false, WordLeft: word_before false, WordRight: word_after false, Home: start false, End: end false,
            SelectLeft: before true, SelectRight: after true, SelectWordLeft: word_before true, SelectWordRight: word_after true,
            SelectHome: start true, SelectEnd: end true,
        );
        field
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
                    own.replace_text_in_range(None, text.trim_end_matches(['\r', '\n']), window, cx);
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
            .on_mouse_up_out(MouseButton::Left, cx.listener(|own, _, _, _| own.selecting = false))
    }
}

/// The text itself, with its caret and selection.
struct Line(Entity<Input>);

impl Element for Line {
    type RequestLayoutState = ();
    type PrepaintState = ShapedLine;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        let style = Style { size: size(relative(1.).into(), window.line_height().into()), ..Default::default() };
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
    ) -> ShapedLine {
        let input = self.0.read(cx);
        let style = window.text_style();
        let mut run = TextRun { len: 0, font: style.font(), color: style.color, background_color: None, underline: None, strikethrough: None };
        let (text, marked) = match input.text.is_empty() {
            true => {
                run.color = Theme::now(cx).text_faint.into();
                run.font.family = FONT_ROUNDED.into();
                run.font.weight = FontWeight::BOLD;
                (SharedString::from(&input.own.placeholder), 0..0)
            }
            false => (input.shown(), input.marked.clone().map_or(0..0, |range| input.to_shown(range.start)..input.to_shown(range.end))),
        };
        let part = |range: Range<usize>, underline| TextRun { len: range.len(), underline, ..run.clone() };
        let line = Some(UnderlineStyle { color: Some(run.color), thickness: px(1.), wavy: false });
        let runs: Vec<_> =
            [part(0..marked.start, None), part(marked.clone(), line), part(marked.end..text.len(), None)].into_iter().filter(|run| run.len > 0).collect();
        let shaped = window.text_system().shape_line(text, style.font_size.to_pixels(window.rem_size()), &runs, None);
        let caret = shaped.x_for_index(input.to_shown(input.caret));
        let (typed, held) = (!input.text.is_empty(), input.scroll);
        // Keeps the caret in view, and no room free at the end while there's text out of view
        let most = if typed { (shaped.width() + px(2.) - bounds.size.width).max(px(0.)) } else { px(0.) };
        let scroll = held.max(caret + px(2.) - bounds.size.width).min(caret).min(most).max(px(0.));
        self.0.update(cx, |input, _| (input.scroll, input.bounds) = (scroll, bounds));
        shaped
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        line: &mut ShapedLine,
        window: &mut Window,
        cx: &mut App,
    ) {
        let input = self.0.read(cx);
        let (focus, scroll, theme) = (input.focus.clone(), input.scroll, Theme::now(cx));
        let (selection, caret, empty) = (input.selection(), input.to_shown(input.caret), input.text.is_empty());
        let selection = input.to_shown(selection.start)..input.to_shown(selection.end);
        let focused = focus.is_focused(window);
        window.handle_input(&focus, ElementInputHandler::new(bounds, self.0.clone()), cx);
        window.with_content_mask(Some(ContentMask { bounds }), |window| {
            let x = |at: usize| bounds.left() - scroll + if empty { px(0.) } else { line.x_for_index(at) };
            if focused && !selection.is_empty() {
                let marked = Bounds::from_corners(point(x(selection.start), bounds.top()), point(x(selection.end), bounds.bottom()));
                window.paint_quad(fill(marked, theme.selection));
            }
            if let Err(error) = line.paint(bounds.origin - point(scroll, px(0.)), window.line_height(), TextAlign::Left, None, window, cx) {
                eprintln!("text wasn't drawn: {error:#}");
            }
            if focused && selection.is_empty() {
                window.paint_quad(fill(Bounds::new(point(x(caret), bounds.top()), size(px(2.), bounds.size.height)), theme.primary));
            }
        });
        let line = line.clone();
        self.0.update(cx, |input, _| input.line = Some(line));
    }
}
