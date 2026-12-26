//! What a program says, a line at a time, and the field to answer it. Also what a text is read in.
use std::{collections::HashMap, ops::Range};

use gpui::{prelude::FluentBuilder, *};
use paper::{
    Action, CONSOLE_LINES, ConsoleLine, ConsoleLineType, ControlSize, PaperConsole, PaperContextMenu, PaperContextMenuItem, PaperInput, ViewMessage, nodes,
};
use serde::{Deserialize, Serialize};

use crate::{
    FONT, FONT_CODE, Out, PaperView, WORDS,
    draw::icon,
    files::Fetches,
    input::{Copy, Input, Typed},
    scroll::{Scrolled, bar},
    styled, tint,
    tokens::{self as t, Theme},
    view::{Act, Send},
};

/// How many of what was typed can be had back.
const REMEMBERED: usize = 100;
const LINE: f32 = 1.45;
const MARK: f32 = t::TEXT_SIZE_1 * 1.15;

/// A line, and a place in its text.
type Spot = (usize, usize);

/// What's done with its own menu.
#[derive(Serialize, Deserialize)]
enum Own {
    Copy,
    SelectAll,
    Close,
}

struct Line {
    kind: ConsoleLineType,
    text: SharedString,
    /// The same with its looks, when it has any.
    written: Option<String>,
}

/// How high a line of a file is, which is as the font has it.
const PLAIN_LINE: f32 = 15.;

pub struct Console {
    own: PaperConsole,
    lang: SharedString,
    lines: Vec<Line>,
    /// It's a text, whose lines are only that.
    is_text: bool,
    list: ListState,
    /// The start of a line whose end hasn't come yet.
    rest: Vec<u8>,
    /// What the lines come on, until all of them have, and whether any did.
    stream: Option<u32>,
    pub is_known: bool,
    fetches: Fetches,
    focus: FocusHandle,
    pub input: Entity<Input>,
    /// What was typed, the one that's shown again, and what stood there before.
    typed: Vec<String>,
    again: Option<usize>,
    draft: String,
    /// Where the selection was started, and where it is now.
    selected: Option<(Spot, Spot)>,
    selecting: bool,
    /// The lines drawn last.
    drawn: HashMap<usize, TextLayout>,
    menu: Entity<PaperView>,
}

impl Console {
    pub fn new(lang: SharedString, send: Send, fetches: Fetches, cx: &mut Context<Self>) -> Self {
        let input = cx.new(|cx| Input::new(&PaperInput::default(), cx));
        cx.subscribe(&input, move |own, _, typed, cx| {
            if matches!(typed, Typed::Submitted) {
                own.submit(&send, cx);
            }
        })
        .detach();
        let console = cx.weak_entity();
        let act = move |out, cx: &mut App| {
            if let Out::Say(ViewMessage::Act { on, .. }) = out {
                let console = console.clone();
                // It's drawn by the console, which is still at it
                cx.defer(move |cx| drop(console.update(cx, |own, cx| own.act(on, cx))));
            }
        };
        let menu = cx.new(|cx| PaperView::over(lang.clone(), act, cx));
        let list = ListState::new(0, ListAlignment::Top, px(200.));
        list.set_follow_mode(FollowMode::Tail);
        Self {
            own: PaperConsole::default(),
            lang,
            lines: Vec::new(),
            is_text: false,
            list,
            rest: Vec::new(),
            stream: None,
            is_known: false,
            fetches,
            focus: cx.focus_handle(),
            input,
            typed: Vec::new(),
            again: None,
            draft: String::new(),
            selected: None,
            selecting: false,
            drawn: HashMap::new(),
            menu,
        }
    }

    pub fn describe(&mut self, own: &PaperConsole, cx: &mut Context<Self>) {
        if self.own == *own {
            return;
        }
        let is_other = own.file != self.own.file;
        self.own.clone_from(own);
        if is_other {
            self.let_go(cx);
            let stream = self.fetches.number();
            self.stream = Some(stream);
            self.fetches.say(ViewMessage::Fetch { stream, file: own.file.clone(), from: 0, upto: None, lang: self.lang.to_string() }, cx);
        }
        let field = PaperInput { placeholder: own.placeholder.clone(), icon: own.prompt.clone(), size: ControlSize::Small, ..Default::default() };
        self.input.update(cx, |input, _| input.own = field);
    }

    pub fn let_go(&mut self, cx: &mut App) {
        if let Some(stream) = self.stream.take() {
            self.fetches.say(ViewMessage::Unwatch { stream }, cx);
        }
        self.rest.clear();
    }

    /// The file begins, at first or anew. False when it isn't this one's.
    pub fn begin(&mut self, stream: u32) -> bool {
        let is_own = self.stream == Some(stream);
        if is_own {
            self.rest.clear();
            // What was there stays until something comes
            self.is_known = false;
        }
        is_own
    }

    pub fn fail(&mut self, stream: u32, why: &str, cx: &mut Context<Self>) -> bool {
        let is_own = self.stream == Some(stream);
        if is_own {
            self.stream = None;
            self.hear(vec![ConsoleLine { r#type: ConsoleLineType::Error, content: why.into() }], cx);
        }
        is_own
    }

    /// Bytes of the file, and none at its end.
    pub fn read(&mut self, stream: u32, bytes: &[u8], cx: &mut Context<Self>) -> bool {
        if self.stream != Some(stream) {
            return false;
        }
        if bytes.is_empty() {
            self.stream = None;
        }
        self.rest.extend(bytes);
        let end = self.rest.iter().rposition(|byte| *byte == b'\n').map_or(0, |end| end + 1);
        let whole: Vec<u8> = self.rest.drain(..end).collect();
        let read = |line: &[u8]| serde_json::from_slice(line).inspect_err(|error| eprintln!("paperboard: not a line for a console: {error}")).ok();
        let lines: Vec<ConsoleLine> = whole.split(|byte| *byte == b'\n').filter(|line| !line.is_empty()).filter_map(read).collect();
        if bytes.is_empty() || !lines.is_empty() {
            self.hear(lines, cx);
        }
        true
    }

    /// Has it hold this text, from the top.
    pub fn fill(&mut self, text: &str) {
        // As wide as four spaces, which is what a tab is to most
        self.lines = text.lines().map(|line| Line { kind: ConsoleLineType::Output, text: line.replace('\t', "    ").into(), written: None }).collect();
        self.list = ListState::new(self.lines.len(), ListAlignment::Top, px(200.));
        self.is_text = true;
    }

    pub fn count(&self) -> usize {
        self.lines.len()
    }

    /// How high a line is that isn't wrapped.
    pub fn line(&self) -> Pixels {
        px(t::TEXT_SIZE_2 * LINE)
    }

    pub fn whole(&self) -> String {
        self.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join("\n")
    }

    pub fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    fn hear(&mut self, lines: Vec<ConsoleLine>, cx: &mut Context<Self>) {
        if !std::mem::replace(&mut self.is_known, true) {
            self.clear();
        }
        for line in lines {
            if line.r#type == ConsoleLineType::Clear {
                self.clear();
                continue;
            }
            let (text, looks) = styled::shown(&line.content, &[], &Theme::now(cx));
            self.lines.push(Line { kind: line.r#type, text, written: (!looks.is_empty()).then_some(line.content) });
            self.list.splice(self.lines.len() - 1..self.lines.len() - 1, 1);
        }
        let over = self.lines.len().saturating_sub(CONSOLE_LINES);
        if over > 0 {
            self.lines.drain(..over);
            self.list.splice(0..over, 0);
            self.selected = self.selected.and_then(|(from, to)| Some(((from.0.checked_sub(over)?, from.1), (to.0.checked_sub(over)?, to.1))));
        }
        cx.notify();
    }

    fn clear(&mut self) {
        self.list.splice(0..self.lines.len(), 0);
        self.lines.clear();
        self.selected = None;
        self.list.set_follow_mode(FollowMode::Tail);
    }

    fn submit(&mut self, send: &Send, cx: &mut Context<Self>) {
        let line = self.input.read(cx).text.trim().to_string();
        if line.is_empty() {
            return;
        }
        Act(send.clone()).send(&self.own.on_command.clone(), line.clone(), cx);
        self.typed.retain(|own| *own != line);
        self.typed.push(line);
        let over = self.typed.len().saturating_sub(REMEMBERED);
        self.typed.drain(..over);
        self.again = None;
        self.input.update(cx, |input, cx| input.set(String::new(), cx));
        self.list.scroll_to_end();
        self.list.set_follow_mode(FollowMode::Tail);
        cx.notify();
    }

    /// Up and down go through what was typed before.
    pub fn recall(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let last = self.typed.len();
        let now = self.again.unwrap_or(last);
        let next = match event.keystroke.key.as_str() {
            "up" if now > 0 => now - 1,
            "down" if now < last => now + 1,
            _ => return,
        };
        cx.stop_propagation();
        if self.again.is_none() {
            self.draft.clone_from(&self.input.read(cx).text);
        }
        self.again = (next < last).then_some(next);
        let text = self.typed.get(next).unwrap_or(&self.draft).clone();
        self.input.update(cx, |input, cx| input.set(text, cx));
    }

    fn act(&mut self, on: Action, cx: &mut Context<Self>) {
        match on.read() {
            Ok(Own::Copy) => self.copy(cx),
            Ok(Own::SelectAll) => self.select_all(),
            Ok(Own::Close) => {}
            Err(error) => eprintln!("paperboard: a console's menu said something else: {error}"),
        }
        self.show_menu(false, cx);
        cx.notify();
    }

    fn show_menu(&self, open: bool, cx: &mut Context<Self>) {
        let item = |symbol: &str, words: &str, key: &str, disabled, act: Own| PaperContextMenuItem {
            icon: symbol.into(),
            keybind: if cfg!(target_os = "macos") { format!("⌘{key}") } else { format!("Ctrl+{key}") },
            disabled,
            on_click: Action::new(act),
            children: WORDS.get(&self.lang, words, &[]),
            ..Default::default()
        };
        let items = nodes![
            item("content_copy", "terminal.copy", "C", self.selection().is_none(), Own::Copy),
            item("select_all", "console.selectAll", "A", false, Own::SelectAll),
        ];
        let menu = PaperContextMenu { key: "menu".into(), on_close: Action::new(Own::Close), children: items, ..Default::default() };
        let root = paper::PaperFlex { children: if open { nodes![menu] } else { Vec::new() }, ..Default::default() };
        self.menu.update(cx, |over, cx| over.show(root.into(), cx));
    }

    /// The first and the last place that's selected.
    fn selection(&self) -> Option<Range<Spot>> {
        let (from, to) = self.selected.filter(|(from, to)| from != to)?;
        Some(from.min(to)..from.max(to))
    }

    fn select_all(&mut self) {
        if let Some(last) = self.lines.last() {
            self.selected = Some(((0, 0), (self.lines.len() - 1, last.text.len())));
        }
    }

    /// What's selected of one line.
    fn selected_in(&self, line: usize) -> Option<Range<usize>> {
        let Range { start, end } = self.selection()?;
        let length = self.lines[line].text.len();
        let part = if line == start.0 { start.1 } else { 0 }..if line == end.0 { end.1 } else { length };
        (start.0..=end.0).contains(&line).then_some(part)
    }

    fn copy(&self, cx: &mut App) {
        let Some(selection) = self.selection() else { return };
        let lines = (selection.start.0..=selection.end.0).filter_map(|line| self.lines[line].text.get(self.selected_in(line)?));
        cx.write_to_clipboard(ClipboardItem::new_string(lines.collect::<Vec<_>>().join("\n")));
    }

    fn at(&self, position: Point<Pixels>) -> Option<Spot> {
        let view = self.list.viewport_bounds();
        let position = point(position.x, position.y.clamp(view.top(), (view.bottom() - px(1.)).max(view.top())));
        let is_there = |line: &usize| self.list.bounds_for_item(*line).is_some_and(|own| (own.top()..own.bottom()).contains(&position.y));
        match self.drawn.iter().find(|(line, _)| is_there(line)) {
            Some((line, text)) => Some((*line, text.index_for_position(position).unwrap_or_else(|near| near).min(self.lines.get(*line)?.text.len()))),
            None => self.lines.last().map(|last| (self.lines.len() - 1, last.text.len())),
        }
    }

    fn on_mouse_down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        let Some(at) = self.at(event.position) else { return };
        if event.button == MouseButton::Right {
            window.prevent_default();
            self.menu.update(cx, |menu, _| menu.pointer = event.position);
            self.show_menu(true, cx);
        } else if event.button == MouseButton::Left {
            self.selecting = event.click_count == 1;
            self.selected = Some(match event.click_count {
                1 if event.modifiers.shift => (self.selected.map_or(at, |(from, _)| from), at),
                1 => (at, at),
                _ => ((at.0, 0), (at.0, self.lines[at.0].text.len())),
            });
        }
        cx.notify();
    }

    fn on_mouse_move(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if !self.selecting || !event.dragging() {
            return;
        }
        let view = self.list.viewport_bounds();
        // Past an edge, there's more to select
        let past = (event.position.y - view.bottom()).max(px(0.)) - (view.top() - event.position.y).max(px(0.));
        if past != px(0.) {
            self.list.scroll_by(past);
        }
        if let (Some((from, _)), Some(at)) = (self.selected, self.at(event.position)) {
            self.selected = Some((from, at));
            cx.notify();
        }
    }

    fn on_mouse_up(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // A press that selected nothing was meant for the field
        if std::mem::take(&mut self.selecting) && self.selection().is_none() && self.own.show_input {
            let field = self.input.focus_handle(cx);
            window.focus(&field, cx);
        }
    }

    fn row(&mut self, line: usize, _: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let theme = Theme::now(cx);
        let Line { kind, text, written } = &self.lines[line];
        let (kind, text) = (*kind, text.clone());
        let looks = written.as_ref().map(|written| styled::shown(written, &[], &theme).1).unwrap_or_default();
        let marked = self.selected_in(line).filter(|range| !range.is_empty() && text.is_char_boundary(range.start) && text.is_char_boundary(range.end));
        let mark = HighlightStyle { background_color: Some(theme.selection.into()), ..Default::default() };
        let words = StyledText::new(text).with_highlights(combine_highlights(looks, marked.map(|range| (range, mark))));
        self.drawn.insert(line, words.layout().clone());
        if self.is_text {
            // One without anything in it is as high
            return div().w_full().min_h(self.line()).text_color(theme.text).child(words).into_any_element();
        }
        if self.own.plain {
            return div().w_full().line_height(px(PLAIN_LINE)).min_h(px(PLAIN_LINE)).text_color(theme.text).child(words).into_any_element();
        }
        let (symbol, ink, bar) = match kind {
            ConsoleLineType::Command => (Some("chevron_right"), theme.text, None),
            ConsoleLineType::Info => (Some("info"), theme.primary, None),
            ConsoleLineType::Warn => (Some("warning"), theme.warning, Some(theme.warning)),
            ConsoleLineType::Error => (Some("cancel"), theme.danger_ink, Some(theme.danger)),
            ConsoleLineType::Output | ConsoleLineType::Clear => (None, theme.text, None),
        };
        let glyph = |symbol| {
            let color = if kind == ConsoleLineType::Command { theme.primary } else { ink };
            icon(symbol, MARK).text_color(color).mt(px((t::TEXT_SIZE_1 * LINE - MARK) / 2.))
        };
        div()
            .w_full()
            .flex()
            .items_start()
            .gap(px(t::UIGAP_HALF))
            .py(px(t::UIGAP_ONEFOURTH))
            .text_color(ink)
            .when(line > 0, |own| own.border_t_1().border_color(theme.border))
            .when_some(bar, |own, bar| {
                let side = div().absolute().left_0().top_0().bottom_0().w(px(t::UIGAP_ONEFOURTH)).bg(bar);
                own.relative().bg(tint(bar, 0.12)).pl(px(t::UIGAP_HALF)).child(side)
            })
            .map(|own| match symbol {
                Some(symbol) => own.child(glyph(symbol)),
                None => own.pl(px(MARK + t::UIGAP_HALF)),
            })
            .child(div().flex_1().min_w_0().child(words))
            .into_any_element()
    }
}

impl Render for Console {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.drawn.clear();
        let (gutter, bar) = bar(Scrolled::Lines(self.list.clone()), Axis::Vertical, "bar", window, cx);
        let lines = list(self.list.clone(), cx.processor(Self::row)).size_full();
        div()
            .id("lines")
            .relative()
            .pr(gutter)
            .key_context("Console")
            .track_focus(&self.focus)
            .size_full()
            .overflow_hidden()
            .font_family(FONT_CODE)
            .text_size(px(if self.is_text { t::TEXT_SIZE_2 } else { t::TEXT_SIZE_1 }))
            .line_height(relative(LINE))
            .cursor(CursorStyle::IBeam)
            .on_any_mouse_down(cx.listener(Self::on_mouse_down))
            .on_mouse_move(cx.listener(Self::on_mouse_move))
            .on_mouse_up(MouseButton::Left, cx.listener(|own, _, window, cx| own.on_mouse_up(window, cx)))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|own, _, _, _| own.selecting = false))
            .on_action(cx.listener(|own, _: &Copy, _, cx| own.copy(cx)))
            .on_key_down(cx.listener(|own, event: &KeyDownEvent, _, cx| {
                match event.keystroke.key.as_str() {
                    "c" if event.keystroke.modifiers.secondary(cx) => own.copy(cx),
                    "a" if event.keystroke.modifiers.secondary(cx) => own.select_all(),
                    _ => return,
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .child(lines)
            .child(bar)
            .child(div().absolute().font_family(FONT).child(self.menu.clone()))
    }
}
