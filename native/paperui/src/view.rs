//! A tree of components in a window, and what only the window knows about it: focus, scrolling,
//! text being typed, terminals.
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
    time::Duration,
};

use gpui::{prelude::FluentBuilder, *};
use paper::{Action, Node, ViewMessage};
use serde_json::Value;

use crate::{FONT, FocusNext, FocusPrevious, Theme, WORDS, input::Input, terminal::Terminal};

/// What a view says to whoever described it.
#[expect(clippy::large_enum_variant, reason = "it's handed over once and never kept")]
pub enum Out {
    Say(ViewMessage),
    /// Typed into a terminal.
    Stream(u32, Vec<u8>),
}

pub(crate) type Send = Rc<dyn Fn(Out, &mut App)>;

pub struct PaperView {
    root: Option<Node>,
    lang: SharedString,
    send: Send,
    pub(crate) focus: FocusHandle,
    pub(crate) scrolls: HashMap<ElementId, ScrollHandle>,
    pub(crate) inputs: HashMap<ElementId, Entity<Input>>,
    pub(crate) terminals: HashMap<u32, Entity<Terminal>>,
    /// Where each component with a key is, for the menus that open under one.
    pub(crate) places: Rc<std::cell::RefCell<HashMap<String, Bounds<Pixels>>>>,
    /// Where the last context menu was asked for.
    pub(crate) pointer: Point<Pixels>,
    /// What had the keyboard before a menu or dialog took it.
    before: Option<FocusHandle>,
    /// It's drawn over something else, so it has no background and is as large as what's in it.
    over: bool,
    /// Terminals are about to say how much they drew.
    telling: bool,
}

impl PaperView {
    pub fn new(lang: impl Into<SharedString>, send: impl Fn(Out, &mut App) + 'static, cx: &mut Context<Self>) -> Self {
        cx.observe_global::<Theme>(|_, cx| cx.notify()).detach();
        Self {
            root: None,
            lang: lang.into(),
            send: Rc::new(send),
            focus: cx.focus_handle(),
            scrolls: HashMap::new(),
            inputs: HashMap::new(),
            terminals: HashMap::new(),
            places: Rc::default(),
            pointer: Point::default(),
            before: None,
            over: false,
            telling: false,
        }
    }

    /// One over something else, such as a menu.
    pub(crate) fn over(lang: impl Into<SharedString>, send: impl Fn(Out, &mut App) + 'static, cx: &mut Context<Self>) -> Self {
        Self { over: true, ..Self::new(lang, send, cx) }
    }

    pub fn show(&mut self, root: Node, cx: &mut Context<Self>) {
        self.root = Some(root);
        cx.notify();
    }

    /// Nothing has been shown yet.
    pub fn is_empty(&self) -> bool {
        self.root.is_none()
    }

    pub fn screen(&mut self, stream: u32, cols: u16, rows: u16, past: bool, cx: &mut Context<Self>) {
        self.terminal(stream, cx).update(cx, |terminal, cx| terminal.screen(cols, rows, past, cx));
    }

    /// Bytes for a terminal. None at all means it has ended.
    pub fn stream(&mut self, stream: u32, bytes: &[u8], cx: &mut Context<Self>) {
        if bytes.is_empty() {
            self.terminals.remove(&stream);
            return;
        }
        self.terminal(stream, cx).update(cx, |terminal, cx| terminal.print(bytes, cx));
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
        for (stream, terminal) in &self.terminals {
            let bytes = terminal.update(cx, |terminal, _| std::mem::take(&mut terminal.undrawn));
            if bytes > 0 {
                (self.send)(Out::Say(ViewMessage::Drawn { stream: *stream, bytes }), cx);
            }
        }
    }

    pub(crate) fn terminal(&mut self, stream: u32, cx: &mut Context<Self>) -> Entity<Terminal> {
        let (send, lang) = (self.send.clone(), self.lang.clone());
        self.terminals.entry(stream).or_insert_with(|| cx.new(|cx| Terminal::new(stream, lang, send, cx))).clone()
    }

    /// Gives the keyboard to a menu or dialog that opens, and back when it closes.
    pub(crate) fn lend_keyboard(&mut self, layered: bool, window: &mut Window, cx: &mut Context<Self>) {
        if layered && self.before.is_none() {
            self.before = window.focused(cx);
        } else if !layered && let Some(before) = self.before.take() {
            window.focus(&before, cx);
        }
    }

    /// Forgets what the window knew of components that are gone.
    pub(crate) fn keep(&mut self, seen: &HashSet<ElementId>, streams: &HashSet<u32>, cx: &mut Context<Self>) {
        self.scrolls.retain(|id, _| seen.contains(id));
        self.inputs.retain(|id, _| seen.contains(id));
        for (stream, terminal) in &self.terminals {
            if !streams.contains(stream) {
                terminal.update(cx, |terminal, _| terminal.hide());
            }
        }
    }

    pub(crate) fn act(&self) -> Act {
        Act(self.send.clone())
    }

    pub(crate) fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }
}

/// Sends what was done with a component.
#[derive(Clone)]
pub(crate) struct Act(Send);

impl Act {
    pub fn send(&self, on: &Action, value: impl Into<Value>, cx: &mut App) {
        if !on.is_none() {
            (self.0)(Out::Say(ViewMessage::Act { on: on.clone(), value: value.into() }), cx);
        }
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
        let drawn = root.as_ref().map(|root| self.draw(root, window, cx));
        self.root = root;
        let over = self.over;
        div()
            .id("paper")
            .key_context("Paper")
            .track_focus(&self.focus)
            // A press on nothing leaves the keyboard with whatever has it
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|view, _, window, cx| {
                    if view.focus.contains_focused(window, cx) {
                        window.prevent_default();
                    }
                }),
            )
            .on_action(|_: &FocusNext, window, cx| window.focus_next(cx))
            .on_action(|_: &FocusPrevious, window, cx| window.focus_prev(cx))
            .flex()
            .flex_col()
            .font_family(FONT)
            .text_size(px(16.))
            .line_height(relative(1.364))
            .text_color(theme.text)
            .when(!over, |own| own.size_full().bg(theme.surface_app))
            .children(drawn)
    }
}
