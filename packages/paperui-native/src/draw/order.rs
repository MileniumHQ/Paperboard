//! What someone does with a list's items besides pressing them: drags them to another place, and goes over them with the arrow
//! keys.
use std::cell::RefCell;

use super::*;

/// A press that moves less than this isn't a drag.
const SLIP: Pixels = px(6.);
/// How long the others take to make room.
const PARTS: Duration = Duration::from_millis(220);
/// How long it's waited for that the panel has the new order.
const SETTLES: Duration = Duration::from_millis(500);

#[derive(Default)]
pub(crate) struct Order {
    values: Vec<String>,
    /// Where each is while none is moved.
    places: Rc<RefCell<HashMap<usize, Bounds<Pixels>>>>,
    held: Option<Held>,
    /// One that was here has gone: its place, how much room it leaves, and since when.
    gone: Option<(usize, Pixels, Instant)>,
    /// One that has just come, and since when.
    came: Option<(String, Instant)>,
    /// Whether they lie side by side.
    across: bool,
    /// The press that's on, or has just ended, was a drag and no click.
    ends: bool,
}

struct Held {
    from: usize,
    to: usize,
    /// Where it was pressed along the list, and how far it's from there.
    at: Pixels,
    by: Pixels,
    /// From one to the next.
    step: Pixels,
    moves: bool,
    let_go: Option<Instant>,
}

impl Order {
    /// These are in it now, which ends what was going on.
    pub fn settle(&mut self, values: Vec<String>) {
        let is_late = self.held.as_ref().and_then(|own| own.let_go).is_some_and(|since| since.elapsed() > SETTLES);
        if is_late || self.values != values {
            self.held = None;
        }
        if self.values != values && !self.values.is_empty() {
            let place = |of: &[String], than: &[String]| (0..of.len()).find(|place| of.get(*place) != than.get(*place)).unwrap_or_default();
            let is_without =
                |own: &[String], place: usize, other: &[String]| own.len() == other.len() + 1 && [&own[..place], &own[place + 1..]].concat() == other;
            let (left, new) = (place(&self.values, &values), place(&values, &self.values));
            self.gone = is_without(&self.values, left, &values).then(|| (left, self.room(left), Instant::now()));
            self.came = is_without(&values, new, &self.values).then(|| (values[new].clone(), Instant::now()));
        }
        self.values = values;
    }

    /// How far the next one is from this one, or how large it is when it's the last.
    fn room(&self, place: usize) -> Pixels {
        let (places, axis) = (self.places.borrow(), if self.across { Axis::Horizontal } else { Axis::Vertical });
        let Some(own) = places.get(&place) else { return px(0.) };
        let next = places.get(&(place + 1)).map(|next| next.origin.along(axis) - own.origin.along(axis));
        next.filter(|room| *room > px(0.)).unwrap_or(own.size.along(axis))
    }

    /// How much of its room is still there for one that has gone, and how much of one has come.
    fn turns(&self, place: usize) -> (Pixels, f32) {
        let share = |since: &Instant| t::EASE_EMPHASIZED.at((since.elapsed().as_secs_f32() / t::MID_TRANSITION.as_secs_f32()).min(1.));
        let left = self.gone.as_ref().filter(|(from, ..)| *from <= place).map_or(px(0.), |(_, room, since)| *room * (1. - share(since)));
        let came = self.came.as_ref().filter(|(value, _)| self.values.get(place) == Some(value)).map_or(1., |(_, since)| share(since));
        (left, came)
    }

    fn is_turning(&self) -> bool {
        let is_on = |since: Instant| since.elapsed() < t::MID_TRANSITION;
        self.gone.as_ref().is_some_and(|(.., since)| is_on(*since)) || self.came.as_ref().is_some_and(|(_, since)| is_on(*since))
    }

    fn hold(&mut self, from: usize, at: Pixels, across: Axis) {
        let places = self.places.borrow();
        let beside = if from + 1 < self.values.len() { from + 1 } else { from.saturating_sub(1) };
        let along = |place: usize| places.get(&place).map(|own| (own.origin.along(across), own.size.along(across)));
        let step = match (along(from), along(beside)) {
            (Some((start, size)), Some((other, wide))) if beside != from => {
                if other > start {
                    other - start
                } else {
                    start - other - wide + size
                }
            }
            _ => px(0.),
        };
        drop(places);
        (self.held, self.ends) = (Some(Held { from, to: from, at, by: px(0.), step, moves: false, let_go: None }), false);
    }

    /// How far this one is from its place, and whether it's the one that's dragged.
    fn shift(&self, place: usize) -> (Pixels, bool) {
        let Some(held) = self.held.as_ref().filter(|own| own.moves) else { return (px(0.), false) };
        match place {
            _ if place == held.from => (held.by, true),
            _ if held.from < place && place <= held.to => (-held.step, false),
            _ if held.to <= place && place < held.from => (held.step, false),
            _ => (px(0.), false),
        }
    }

    fn drag(&mut self, to: Pixels) -> bool {
        let last = self.values.len().saturating_sub(1);
        let Some(held) = self.held.as_mut().filter(|own| own.let_go.is_none()) else { return false };
        held.by = to - held.at;
        held.moves |= held.by.abs() >= SLIP;
        if held.moves && held.step > px(0.) {
            held.to = (held.from as f32 + (held.by / held.step).round()).clamp(0., last as f32) as usize;
        }
        held.moves
    }

    /// The new order, if it's another one.
    fn let_go(&mut self) -> Option<Vec<String>> {
        let held = self.held.as_mut().filter(|own| own.let_go.is_none())?;
        self.ends = held.moves;
        if !held.moves || held.from == held.to {
            self.held = None;
            return None;
        }
        (held.by, held.let_go) = (held.step * (held.to as f32 - held.from as f32), Some(Instant::now()));
        let mut order = self.values.clone();
        let moved = order.remove(held.from);
        order.insert(held.to, moved);
        Some(order)
    }

    /// The press that's on, or has just ended, moves one. The one that's dragged is drawn last, so it hears that the
    /// press ended before its list does.
    pub fn is_drag(&self) -> bool {
        self.ends || self.held.as_ref().is_some_and(|own| own.moves)
    }

    /// It's where it was again.
    fn give_up(&mut self) -> bool {
        self.ends = self.held.take_if(|own| own.moves).is_some();
        self.ends
    }
}

impl Pen<'_, '_> {
    /// An item that can be dragged along its list.
    pub(super) fn moved(&mut self, own: Stateful<Div>, order: &Entity<Order>, item: &PaperListItem, across: bool, at: Place) -> AnyElement {
        let axis = if across { Axis::Horizontal } else { Axis::Vertical };
        order.update(self.cx, |own, _| own.across = across);
        let state = order.read(self.cx);
        let Some(place) = state.values.iter().position(|own| *own == item.value) else { return own.into_any_element() };
        let ((shift, is_held), rests, places) = (state.shift(place), state.held.as_ref().is_none_or(|own| !own.moves), state.places.clone());
        let turning = state.is_turning() && !crate::is_still(self.cx);
        let (left, came) = if turning { state.turns(place) } else { (px(0.), 1.) };
        if turning {
            self.window.request_animation_frame();
        }
        let time = if rests { Duration::ZERO } else { PARTS };
        let glides = toward(at.child("shift").id(), 0., f32::from(shift), time, t::EASE_STANDARD, self.window, self.cx);
        let shift = if is_held { shift } else { px(glides) + left };
        let own = own.when(came < 1., |own| own.opacity(came));
        let note = canvas(
            move |bounds, _, _| {
                if rests && !turning {
                    places.borrow_mut().insert(place, bounds);
                }
            },
            |_, _, _, _| {},
        );
        let order = order.clone();
        let own = own.child(note.absolute().inset_0()).map(|own| if across { own.left(shift) } else { own.top(shift) });
        let own = own.on_mouse_down(MouseButton::Left, move |event, _, cx| {
            order.update(cx, |order, cx| {
                order.hold(place, event.position.along(axis), axis);
                cx.notify();
            });
        });
        // Over those that it passes
        if is_held { deferred(own.opacity(0.96)).into_any_element() } else { own.into_any_element() }
    }

    /// Has what's dragged follow the pointer. It's the last thing in the list.
    pub(super) fn follows(&mut self, order: Entity<Order>, on: &Action, across: bool) -> AnyElement {
        let (act, on, axis) = (self.act.clone(), on.clone(), if across { Axis::Horizontal } else { Axis::Vertical });
        let Some(held) = &order.read(self.cx).held else { return Empty.into_any_element() };
        if held.let_go.is_some() {
            self.window.request_animation_frame();
        }
        let listen = move |_, (), window: &mut Window, _: &mut App| {
            let (moves, ends, stops) = (order.clone(), order.clone(), order.clone());
            window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                if phase.bubble() {
                    moves.update(cx, |order, cx| {
                        if order.drag(event.position.along(axis)) {
                            cx.notify();
                        }
                    });
                }
            });
            window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                if phase.bubble() {
                    let order = ends.update(cx, |order, cx| {
                        cx.notify();
                        order.let_go()
                    });
                    if let Some(order) = order {
                        act.send(&on, order, cx);
                    }
                }
            });
            window.on_key_event(move |event: &KeyDownEvent, phase, _, cx| {
                if phase.capture() && event.keystroke.key == "escape" && stops.update(cx, |order, _| order.give_up()) {
                    stops.update(cx, |_, cx| cx.notify());
                    cx.stop_propagation();
                }
            });
        };
        canvas(|_, _, _| {}, listen).absolute().into_any_element()
    }

    /// Has the arrow keys go over what's to choose from, which chooses it.
    pub(super) fn roves(&mut self, own: Stateful<Div>, all: &[(String, Place)], value: &str, on: &Action) -> Stateful<Div> {
        if on.is_none() || all.is_empty() {
            return own;
        }
        let focus = |(value, at): &(String, Place)| {
            let focus = self.window.use_keyed_state(at.child("focus").id(), self.cx, |_, cx| cx.focus_handle());
            (value.clone(), focus.read(self.cx).clone())
        };
        let all: Vec<_> = all.iter().map(focus).collect();
        let (act, on, value) = (self.act.clone(), on.clone(), value.to_string());
        own.on_key_down(move |event, window, cx| {
            let Some(now) = all.iter().position(|(_, focus)| focus.is_focused(window)) else { return };
            let next = match event.keystroke.key.as_str() {
                "down" | "right" => (now + 1) % all.len(),
                "up" | "left" => (now + all.len() - 1) % all.len(),
                "home" => 0,
                "end" => all.len() - 1,
                _ => return,
            };
            cx.stop_propagation();
            window.focus(&all[next].1, cx);
            if all[next].0 != value {
                act.send(&on, all[next].0.clone(), cx);
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::prelude::v1::test;

    use super::*;

    #[test]
    fn what_is_dragged_past_others_takes_their_place() {
        let mut order = Order::default();
        order.settle(["a", "b", "c"].map(String::from).to_vec());
        for place in 0..3 {
            order.places.borrow_mut().insert(place, Bounds::new(point(px(0.), px(place as f32 * 40.)), size(px(100.), px(40.))));
        }
        order.hold(0, px(10.), Axis::Vertical);
        assert!(!order.drag(px(14.)), "a click may slip a little");
        assert!(!order.is_drag());
        assert!(order.drag(px(75.)) && order.is_drag());
        assert_eq!([0, 1, 2].map(|place| order.shift(place).0), [px(65.), px(-40.), px(-40.)]);
        assert_eq!(order.let_go(), Some(["b", "c", "a"].map(String::from).to_vec()));
        // It stays there until the panel says so too
        assert_eq!((order.shift(0).0, order.ends), (px(80.), true));
        order.settle(["b", "c", "a"].map(String::from).to_vec());
        assert_eq!(order.shift(2).0, px(0.));
        order.hold(2, px(90.), Axis::Vertical);
        assert_eq!((order.let_go(), order.ends), (None, false));
    }
}
