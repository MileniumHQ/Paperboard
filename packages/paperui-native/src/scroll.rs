//! Scrolling as a browser has it: the wheel glides, what's scrolled has a bar, and one gesture stays with what it began on.
use std::time::{Duration, Instant};

use gpui::{
    Along, AnyElement, App, Axis, BorderStyle, Bounds, Div, ElementId, Global, Hitbox, HitboxBehavior, IntoElement, ListState, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, Pixels, PlatformInput, Point, ScrollDelta, ScrollEvent, ScrollHandle, Size, Stateful, Window, canvas, point, prelude::*, px,
    quad, size, transparent_black,
};

use crate::{Theme, is_still, motion::Ease, tint, tokens as t};

/// How far a line of the wheel goes. Most wheels turn three at once.
const LINE: Pixels = px(40.);
/// How long a turn of the wheel takes to get there, and how.
const GLIDE: Duration = Duration::from_millis(200);
const EASE: Ease = Ease(0.42, 0., 0.58, 1.);
/// What comes within this long of the last is the same gesture.
const GESTURE: Duration = Duration::from_millis(150);
/// The room that a bar takes, and how far its thumb is from the edges of that.
pub(crate) const GUTTER: f32 = 15.;
const INSET: f32 = 3.;

/// The turns of the wheel that haven't got there yet.
#[derive(Default)]
struct Wheel {
    turns: Vec<Turn>,
    last: ScrollEvent,
    glides: bool,
    /// What the gesture scrolls, and when it last did.
    on: Option<(ElementId, Instant)>,
}

struct Turn {
    by: Point<Pixels>,
    since: Instant,
    done: f32,
}

impl Global for Wheel {}

/// Has the wheel glide everywhere in a window. It's the first thing in there.
pub fn wheel() -> impl IntoElement {
    let paint = |_, (), window: &mut Window, _: &mut App| {
        window.on_mouse_event(|event: &ScrollEvent, phase, window, cx| {
            let ScrollDelta::Lines(lines) = event.delta else { return };
            // With that it zooms, step by step
            if phase.capture() && !event.modifiers.control && !event.modifiers.platform {
                cx.stop_propagation();
                glide(lines.map(|own| LINE * own), event.clone(), window, cx);
            }
        });
    };
    canvas(|_, _, _| {}, paint).absolute()
}

/// How many turns of the wheel this is, when it isn't a trackpad's.
pub fn turned(event: &ScrollEvent, cx: &App) -> Option<f32> {
    match event.delta {
        ScrollDelta::Lines(by) => Some(by.y / 3.),
        ScrollDelta::Pixels(by) => cx.try_global::<Wheel>().filter(|own| own.glides).map(|_| by.y / (LINE * 3.)),
    }
}

fn glide(by: Point<Pixels>, event: ScrollEvent, window: &mut Window, cx: &mut App) {
    if is_still(cx) {
        let event = PlatformInput::Scroll(ScrollEvent { delta: ScrollDelta::Pixels(by), ..event });
        return window.on_next_frame(move |window, cx| _ = window.dispatch_event(event, cx));
    }
    let wheel = cx.default_global::<Wheel>();
    wheel.last = event;
    wheel.turns.push(Turn { by, since: Instant::now(), done: 0. });
    if wheel.turns.len() == 1 {
        window.on_next_frame(turn);
    }
}

fn turn(window: &mut Window, cx: &mut App) {
    let wheel = cx.default_global::<Wheel>();
    let mut by = Point::default();
    for turn in &mut wheel.turns {
        let done = EASE.at((turn.since.elapsed().as_secs_f32() / GLIDE.as_secs_f32()).min(1.));
        by += turn.by * (done - turn.done);
        turn.done = done;
    }
    wheel.turns.retain(|turn| turn.since.elapsed() < GLIDE);
    let (goes_on, event) = (!wheel.turns.is_empty(), ScrollEvent { delta: ScrollDelta::Pixels(by), ..wheel.last.clone() });
    wheel.glides = true;
    window.dispatch_event(PlatformInput::Scroll(event), cx);
    cx.default_global::<Wheel>().glides = false;
    if goes_on {
        window.on_next_frame(turn);
    }
}

/// What a bar shows the place of.
#[derive(Clone)]
pub enum Scrolled {
    Part(ScrollHandle),
    Lines(ListState),
}

impl Scrolled {
    fn bounds(&self) -> Bounds<Pixels> {
        match self {
            Self::Part(own) => own.bounds(),
            Self::Lines(own) => own.viewport_bounds(),
        }
    }

    /// How far it is, and how far it goes.
    fn place(&self, axis: Axis) -> (Pixels, Pixels) {
        let (at, most) = match self {
            Self::Part(own) => (own.offset(), own.max_offset()),
            Self::Lines(own) => (own.scroll_px_offset_for_scrollbar(), own.max_offset_for_scrollbar()),
        };
        (-at.along(axis), most.along(axis))
    }

    fn go(&self, to: Pixels, axis: Axis) {
        let to = -to.clamp(px(0.), self.place(axis).1);
        match self {
            Self::Part(own) => own.set_offset(own.offset().apply_along(axis, |_| to)),
            Self::Lines(own) => own.set_offset_from_scrollbar(point(px(0.), to)),
        }
    }
}

#[derive(Default)]
struct Bar {
    /// It has a bar, which what's in it makes room for.
    is_there: bool,
    /// The size that it had when it last went away, and when that was.
    gone: Option<(Size<Pixels>, Instant)>,
    /// At this size it only fits while no room is made for a bar, so that stays.
    stays: Option<Size<Pixels>>,
    /// How far down its thumb it's held.
    held: Option<Pixels>,
}

/// Scrolls it that way, with a bar that what's in it makes room for. It comes after everything that's in there.
pub fn rolls(own: Stateful<Div>, axis: Axis, scroll: &ScrollHandle, id: impl Into<ElementId>, window: &mut Window, cx: &mut App) -> Stateful<Div> {
    let (gutter, bar) = bar(Scrolled::Part(scroll.clone()), axis, id, window, cx);
    let own = own.track_scroll(scroll).child(bar);
    let mut own = match axis {
        Axis::Vertical => own.overflow_y_scroll(),
        // What it's in goes on scrolling under it
        Axis::Horizontal => own.overflow_x_scroll().restrict_scroll_to_axis(),
    };
    if gutter > px(0.) {
        let room = &mut own.style().padding;
        let room = if axis == Axis::Vertical { &mut room.right } else { &mut room.bottom };
        let before = room.map_or(px(0.), |own| own.to_pixels(px(0.).into(), window.rem_size()));
        *room = Some((before + gutter).into());
    }
    own
}

/// The bar alone, and the room that it needs. It's for the last place in something that's `relative`.
pub fn bar(own: Scrolled, axis: Axis, id: impl Into<ElementId>, window: &mut Window, cx: &mut App) -> (Pixels, AnyElement) {
    let id = id.into();
    let state = window.use_keyed_state(id.clone(), cx, |_, _| Bar::default());
    let is_there = state.read(cx).is_there;
    let (before, sees) = (own.clone(), state.clone());
    let find = move |_: Bounds<Pixels>, window: &mut Window, cx: &mut App| {
        let (bounds, (at, most)) = (before.bounds(), before.place(axis));
        let needs = most > px(0.5);
        let turns = sees.update(cx, |own, _| {
            if own.is_there == needs || own.stays == Some(bounds.size) {
                return false;
            }
            match own.gone {
                Some((size, since)) if needs && size == bounds.size && since.elapsed() < GESTURE => own.stays = Some(size),
                _ if !needs => own.gone = Some((bounds.size, Instant::now())),
                _ => own.stays = None,
            }
            own.is_there = needs;
            true
        });
        if turns {
            window.request_animation_frame();
        }
        let whole = window.insert_hitbox(bounds, HitboxBehavior::Normal);
        let thumb = needs.then(|| {
            let across = axis.invert();
            let track = Bounds {
                origin: bounds.origin.apply_along(across, |from| from + bounds.size.along(across) - px(GUTTER)),
                size: bounds.size.apply_along(across, |_| px(GUTTER)),
            };
            let room = track.size.along(axis);
            let length = (room * (room / (room + most))).max(px(t::UIGAP_DOUBLE)).min(room);
            let from = track.origin.along(axis) + (room - length) * (at / most).clamp(0., 1.);
            let thumb = Bounds {
                origin: track.origin.apply_along(axis, |_| from + px(INSET)).apply_along(across, |own| own + px(INSET)),
                size: size(px(GUTTER - INSET * 2.), px(GUTTER - INSET * 2.)).apply_along(axis, |_| length - px(INSET * 2.)),
            };
            (window.insert_hitbox(track, HitboxBehavior::BlockMouseExceptScroll), thumb)
        });
        (whole, thumb)
    };
    let paint = move |_, (whole, thumb): (Hitbox, Option<(Hitbox, Bounds<Pixels>)>), window: &mut Window, cx: &mut App| {
        if let Scrolled::Part(scroll) = &own {
            follow(id, scroll.clone(), whole, axis, window);
        }
        let Some((track, thumb)) = thumb else { return };
        let (held, view, theme) = (state.read(cx).held, window.current_view(), Theme::now(cx));
        let over = thumb.contains(&window.mouse_position()) && track.is_hovered(window);
        let share = if held.is_some() { 0.45 } else { 0.2 + 0.12 * f32::from(u8::from(over)) };
        window.paint_quad(quad(thumb, px(GUTTER / 2. - INSET), tint(theme.contrast, share), px(0.), transparent_black(), BorderStyle::default()));

        let (presses, on) = (state.clone(), own.clone());
        let blocks = track.clone();
        window.on_mouse_event(move |event: &MouseDownEvent, phase, window, cx| {
            if !phase.capture() || event.button != MouseButton::Left || !blocks.is_hovered(window) {
                return;
            }
            cx.stop_propagation();
            window.prevent_default();
            let inside = event.position.along(axis) - thumb.origin.along(axis);
            if (px(0.)..thumb.size.along(axis)).contains(&inside) {
                presses.update(cx, |own, _| own.held = Some(inside));
            } else {
                // A page that way
                let page = track_page(&on, axis);
                let by = Point::default().apply_along(axis, |_: Pixels| if inside < px(0.) { page } else { -page });
                glide(by, ScrollEvent { position: event.position, ..Default::default() }, window, cx);
            }
            cx.notify(view);
        });
        let (moves, on) = (state.clone(), own.clone());
        window.on_mouse_event(move |event: &MouseMoveEvent, phase, window, cx| {
            if !phase.capture() {
                return;
            }
            if let Some(inside) = moves.read(cx).held {
                let track = on.bounds();
                let room = track.size.along(axis) - thumb.size.along(axis) - px(INSET * 2.);
                let along = event.position.along(axis) - inside - track.origin.along(axis) - px(INSET);
                on.go(on.place(axis).1 * (along / room.max(px(1.))), axis);
                cx.stop_propagation();
                cx.notify(view);
            } else if over != (thumb.contains(&event.position) && track.is_hovered(window)) {
                cx.notify(view);
            }
        });
        window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
            if phase.capture() && state.read(cx).held.is_some() {
                state.update(cx, |own, _| own.held = None);
                cx.stop_propagation();
                cx.notify(view);
            }
        });
    };
    // Without a place of its own it's where the content begins, so padding isn't counted twice
    (px(if is_there { GUTTER } else { 0. }), canvas(find, paint).absolute().into_any_element())
}

/// How far a press beside the thumb goes: a little less than what's in view.
fn track_page(own: &Scrolled, axis: Axis) -> Pixels {
    own.bounds().size.along(axis) * 0.875
}

/// Has a gesture scroll only what it began on. GPUI has it scroll whatever is under the pointer, all at once.
fn follow(id: ElementId, scroll: ScrollHandle, whole: Hitbox, axis: Axis, window: &mut Window) {
    let view = window.current_view();
    window.on_mouse_event(move |event: &ScrollEvent, phase, window, cx| {
        let by = event.delta.pixel_delta(LINE);
        let along = by.along(axis);
        if !phase.bubble() || event.modifiers.control || along.abs() < by.along(axis.invert()).abs() || !whole.should_handle_scroll(window) {
            return;
        }
        let (at, most) = (scroll.offset(), scroll.max_offset().along(axis));
        let to = (at.along(axis) + along).clamp(-most, px(0.));
        let (wheel, moves) = (cx.default_global::<Wheel>(), to != at.along(axis));
        let own = wheel.on.as_ref().filter(|(_, last)| last.elapsed() < GESTURE).map(|(own, _)| *own == id);
        if own == Some(false) || own.is_none() && !moves {
            return;
        }
        wheel.on = Some((id.clone(), Instant::now()));
        scroll.set_offset(at.apply_along(axis, |_| to));
        cx.stop_propagation();
        if moves {
            cx.notify(view);
        }
    });
}
