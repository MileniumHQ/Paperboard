//! How things move in a window, by PaperUI's times and eases (`motion/motion.css`). GPUI can't make a part of a window
//! smaller, so what PaperUI has growing as it comes in only fades and rises here.
use std::{
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui::{App, Div, ElementId, MouseButton, Stateful, Styled, Window, prelude::*, px};

use crate::{Theme, is_still, mix, tint, tokens::SHORT_TRANSITION};

/// CSS's `cubic-bezier`.
#[derive(Clone, Copy)]
pub struct Ease(pub f32, pub f32, pub f32, pub f32);

impl Ease {
    pub fn at(self, along: f32) -> f32 {
        let curve = |a: f32, b: f32, at: f32| 3. * (1. - at) * (1. - at) * at * a + 3. * (1. - at) * at * at * b + at * at * at;
        let (mut low, mut high) = (0., 1.);
        for _ in 0..16 {
            let middle = (low + high) / 2.;
            if curve(self.0, self.2, middle) < along { low = middle } else { high = middle }
        }
        curve(self.1, self.3, low)
    }
}

/// CSS's `ease`, which PaperUI's transitions have where they name none.
pub const EASE: Ease = Ease(0.25, 0.1, 0.25, 1.);

/// A number on its way to another one.
#[derive(Clone, Copy)]
struct Going {
    from: f32,
    to: f32,
    /// None once it doesn't move.
    since: Option<Instant>,
}

impl Going {
    fn turn(&mut self, to: f32, time: Duration, ease: Ease, cx: &App) {
        if self.to != to {
            *self = Self { from: self.now(time, ease), to, since: (!is_still(cx)).then(Instant::now) };
        }
    }

    fn moves(&self, time: Duration) -> bool {
        self.since.is_some_and(|since| since.elapsed() < time)
    }

    fn now(&self, time: Duration, ease: Ease) -> f32 {
        match self.since {
            Some(since) if self.moves(time) => self.from + (self.to - self.from) * ease.at(since.elapsed().as_secs_f32() / time.as_secs_f32()),
            _ => self.to,
        }
    }
}

/// Where a number is on its way to `to`, for as long as it's asked for in every frame. It begins at `first`.
pub fn toward(id: impl Into<ElementId>, first: f32, to: f32, time: Duration, ease: Ease, window: &mut Window, cx: &mut App) -> f32 {
    let going = window.use_keyed_state(id, cx, |_, _| Going { from: first, to: first, since: None });
    let going = going.update(cx, |own, cx| {
        own.turn(to, time, ease, cx);
        *own
    });
    if going.moves(time) {
        window.request_animation_frame();
    }
    going.now(time, ease)
}

/// Has something fade in as it rises from this far below, by how much of it has come.
pub fn risen<E: Styled>(own: E, share: f32, from: f32) -> E {
    if share < 1. { own.top(px(from * (1. - share))).opacity(share) } else { own }
}

/// What a press makes of something layered, whose front is lifted by a third of its depth under the pointer.
pub const SINKS: f32 = -3.;

/// What the pointer is on, and what it has just left: those change over a moment.
#[derive(Clone)]
pub struct Touch {
    all: Rc<RefCell<HashMap<ElementId, (Going, bool)>>>,
    ease: Ease,
}

impl Default for Touch {
    fn default() -> Self {
        Self::by(EASE)
    }
}

impl Touch {
    pub fn by(ease: Ease) -> Self {
        Self { all: Rc::default(), ease }
    }

    /// 1 for what's under the pointer, `pressed` for what's held down, and 0 for the rest.
    pub fn share(&self, id: &ElementId, window: &Window) -> f32 {
        let mut all = self.all.borrow_mut();
        let Some((going, seen)) = all.get_mut(id) else { return 0. };
        *seen = true;
        if going.moves(SHORT_TRANSITION) {
            window.request_animation_frame();
        }
        going.now(SHORT_TRANSITION, self.ease)
    }

    /// How much of it shows that the pointer is on it, which it goes on showing while it's held down.
    pub fn over(&self, id: &ElementId, window: &Window) -> f32 {
        let share = self.share(id, window);
        let is_held = self.all.borrow().get(id).is_some_and(|(going, _)| going.to < 0. || going.from < 0. && going.to > 0.);
        if is_held { 1. } else { share.clamp(0., 1.) }
    }

    /// Has the pointer on it change how it looks, by how much of that has come.
    pub fn warms<E: IntoElement + StatefulInteractiveElement>(&self, own: E, id: impl Into<ElementId>, window: &Window, by: impl FnOnce(E, f32) -> E) -> E {
        let id = id.into();
        let own = by(own, self.over(&id, window));
        self.follow(own, &id, 1., window)
    }

    /// PaperUI's small text button, which has no ground until it's touched, and brightens then.
    pub fn tints(&self, own: Stateful<Div>, id: impl Into<ElementId>, theme: Theme, window: &Window) -> Stateful<Div> {
        let id = id.into();
        let own = own.text_color(mix(theme.text, self.over(&id, window), theme.text_subtle)).bg(tint(theme.contrast, 0.08 * self.share(&id, window)));
        self.follow(own, &id, 0.14 / 0.08, window)
    }

    pub fn follow<E: IntoElement + StatefulInteractiveElement>(&self, own: E, id: &ElementId, pressed: f32, window: &Window) -> E {
        let (all, ease, id, view) = (self.all.clone(), self.ease, id.clone(), window.current_view());
        let turn = move |to: f32, cx: &mut App| {
            let going = Going { from: 0., to: 0., since: None };
            all.borrow_mut().entry(id.clone()).or_insert((going, true)).0.turn(to, SHORT_TRANSITION, ease, cx);
            cx.notify(view);
        };
        let (press, lift) = (turn.clone(), turn.clone());
        own.on_hover(move |is_over, _, cx| turn(f32::from(u8::from(*is_over)), cx))
            .on_mouse_down(MouseButton::Left, move |_, _, cx| press(pressed, cx))
            // Before the click, which may keep the event to itself
            .capture_any_mouse_up(move |event, _, cx| {
                if event.button == MouseButton::Left {
                    lift(1., cx);
                }
            })
    }

    /// Something else is there now, which the pointer may be on, but which nobody has pressed.
    pub fn replaced(&self, id: &ElementId) {
        if let Some((going, _)) = self.all.borrow_mut().get_mut(id) {
            let over = f32::from(u8::from(going.to != 0.));
            *going = Going { from: over, to: over, since: None };
        }
    }

    /// Forgets those that weren't drawn since the last time, which nothing leaves anymore.
    pub fn settle(&self) {
        self.all.borrow_mut().retain(|_, (going, seen)| std::mem::take(seen) && (going.to != 0. || going.moves(SHORT_TRANSITION)));
    }
}

#[cfg(test)]
mod tests {
    use crate::tokens::{EASE_EMPHASIZED, EASE_STANDARD, EASE_SYMMETRIC};

    #[test]
    fn eases_begin_and_end_where_they_should() {
        for ease in [EASE_STANDARD, EASE_EMPHASIZED, EASE_SYMMETRIC] {
            assert!(ease.at(0.).abs() < 0.001 && (ease.at(1.) - 1.).abs() < 0.001);
            assert!(ease.at(0.5) > 0.5, "it's quick at first");
        }
    }
}
