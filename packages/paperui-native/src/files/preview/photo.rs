//! A photo or a drawing: fitted to the room there is, never past its own size, until someone zooms it
//! where they click, scroll or pinch. Then it's dragged around.
use std::{
    cell::Cell,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui::*;
use pictures::Drawing;

use super::{readout, tool, tools, tools_near};
use crate::{
    Picture, WORDS,
    motion::toward,
    tokens::{self as t, Theme},
};

/// How many points one of its own can be shown as.
const MOST: f32 = 16.;
const STEP: f32 = 1.25;
/// How far a press goes before it's a drag.
const SLOP: f32 = 4.;
/// How long it takes to get most of the way to where it's sent.
const EASE: f32 = 0.055;
/// How large a drawing is made, so that it's sharp when it's zoomed.
const DRAWN: f32 = 2048.;
/// Scrolling this far makes it this much larger: `e` to this.
const WHEEL: f32 = 0.004;

/// What was read of the file.
pub struct Read {
    frames: Vec<(Picture, Duration)>,
    size: Size<Pixels>,
}

impl Read {
    pub fn photo(file: &[u8]) -> pictures::Result<Self> {
        let frames: Vec<_> = pictures::moving(file)?.into_iter().map(|(own, shown)| (Picture::of(own), shown)).collect();
        Ok(Self { size: frames[0].0.size(), frames })
    }

    pub fn drawing(file: &[u8]) -> pictures::Result<Self> {
        let own = Drawing::read(file)?;
        let (width, height) = own.size();
        let drawn = own.draw(DRAWN / width.max(height).max(1.))?;
        Ok(Self { size: size(px(width), px(height)), frames: vec![(Picture::of(drawn), Duration::MAX)] })
    }
}

/// How it's looked at.
#[derive(Clone, Copy, PartialEq)]
struct Look {
    /// Beside its fitted size.
    scale: f32,
    /// How far its middle is from the room's.
    by: Point<Pixels>,
}

const FIT: Look = Look { scale: 1., by: Point::new(px(0.), px(0.)) };

/// How large one of this size is shown when it's fitted, beside its own size.
fn fit(own: Size<Pixels>, room: Size<Pixels>) -> f32 {
    (room.width / own.width.max(px(1.))).min(room.height / own.height.max(px(1.))).min(1.)
}

pub struct Photo {
    own: Read,
    lang: SharedString,
    /// Which of its pictures is shown, and since when.
    at: (usize, Instant),
    /// How it's shown now, and how it will be in a moment.
    look: Look,
    goal: Look,
    drawn: Instant,
    room: Rc<Cell<Bounds<Pixels>>>,
    /// Where the pointer went down, where it was last, and whether it has moved.
    held: Option<(Point<Pixels>, Point<Pixels>, bool)>,
}

impl Photo {
    pub fn new(own: Read, lang: SharedString) -> Self {
        let now = Instant::now();
        Self { own, lang, at: (0, now), look: FIT, goal: FIT, drawn: now, room: Rc::default(), held: None }
    }

    /// Keeps its edges out of the room's middle.
    fn within(&self, look: Look) -> Look {
        let room = self.room.get().size;
        let fit = fit(self.own.size, room);
        let scale = look.scale.clamp(1., (MOST / fit).max(1.));
        let spare = |own: Pixels, room: Pixels| ((own * fit * scale - room) / 2.).max(px(0.));
        let spare = point(spare(self.own.size.width, room.width), spare(self.own.size.height, room.height));
        Look { scale, by: point(look.by.x.clamp(-spare.x, spare.x), look.by.y.clamp(-spare.y, spare.y)) }
    }

    /// Makes it larger or smaller, with what's at this point staying there.
    fn zoom(&mut self, factor: f32, at: Option<Point<Pixels>>, at_once: bool, cx: &mut Context<Self>) {
        let from = at.map_or(Point::default(), |at| at - self.room.get().center());
        let next = self.within(Look { scale: self.goal.scale * factor, ..self.goal });
        let by = from - (from - self.goal.by) * (next.scale / self.goal.scale);
        self.send(Look { scale: next.scale, by }, at_once, cx);
    }

    fn send(&mut self, look: Look, at_once: bool, cx: &mut Context<Self>) {
        self.goal = self.within(look);
        if at_once {
            self.look = self.goal;
        }
        cx.notify();
    }

    pub fn key(&mut self, key: &str, cx: &mut Context<Self>) {
        match key {
            "+" | "=" => self.zoom(STEP, None, false, cx),
            "-" => self.zoom(1. / STEP, None, false, cx),
            "0" => self.send(FIT, false, cx),
            _ => {}
        }
    }

    fn scrolled(&mut self, event: &ScrollEvent, window: &mut Window, cx: &mut Context<Self>) {
        let by = event.delta.pixel_delta(window.line_height());
        if event.modifiers.secondary(cx) || event.modifiers.control {
            self.zoom((f32::from(by.y) * WHEEL).exp(), Some(event.position), true, cx);
        } else if self.goal.scale > 1. {
            self.send(Look { by: self.goal.by + by, ..self.goal }, true, cx);
        }
    }

    fn moved(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some((from, last, has_moved)) = &mut self.held else { return };
        if !event.dragging() {
            self.held = None;
            return;
        }
        *has_moved |= (event.position - *from).magnitude() > f64::from(SLOP);
        let by = event.position - std::mem::replace(last, event.position);
        self.send(Look { by: self.goal.by + by, ..self.goal }, true, cx);
    }

    fn let_go(&mut self, event: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some((.., has_moved)) = self.held.take() else { return };
        if has_moved {
            return;
        }
        if self.goal.scale > 1. {
            return self.send(FIT, false, cx);
        }
        // To its own size there
        let actual = 1. / fit(self.own.size, self.room.get().size);
        self.zoom(actual.max(2.), Some(event.position), false, cx);
    }

    /// Goes a little of the way to where it was sent, and to its next picture when it moves.
    fn go_on(&mut self, window: &mut Window) {
        let passed = self.drawn.elapsed().as_secs_f32();
        self.drawn = Instant::now();
        let (from, to) = (self.look, self.goal);
        if from != to {
            // It may have been still for long
            let share = 1. - (-passed.min(0.05) / EASE).exp();
            self.look = Look { scale: from.scale + (to.scale - from.scale) * share, by: from.by + (to.by - from.by) * share };
            let left = (to.by - self.look.by).magnitude() as f32 + (to.scale / self.look.scale - 1.).abs() * 1000.;
            if left < 0.5 {
                self.look = to;
            }
            window.request_animation_frame();
        }
        let frames = &self.own.frames;
        if frames.len() > 1 {
            if self.at.1.elapsed() >= frames[self.at.0].1 {
                self.at = ((self.at.0 + 1) % frames.len(), Instant::now());
            }
            window.request_animation_frame();
        }
    }
}

impl Render for Photo {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.go_on(window);
        let theme = Theme::now(cx);
        let (room, look, own, picture) = (self.room.clone(), self.look, self.own.size, self.own.frames[self.at.0].0.clone());
        let shown = self.goal.scale * fit(own, room.get().size);
        let view = cx.entity();
        let drawn = canvas(
            move |bounds, _, cx| {
                // The first time, it isn't known how much room there is until now
                if room.replace(bounds).size != bounds.size {
                    cx.defer(move |cx| view.update(cx, |own, cx| own.send(own.goal, true, cx)));
                }
            },
            move |bounds, (), window, _| {
                let scale = fit(own, bounds.size) * look.scale;
                let whole = Bounds::centered_at(bounds.center() + look.by, own.map(|side| side * scale));
                let seen = whole.intersect(&bounds);
                let round = Corners::all(if look.scale > 1. { px(0.) } else { px(t::BORDER_RADIUS) });
                window.paint_quad(fill(seen, theme.surface_inset).corner_radii(round));
                picture.paint(whole, whole, round, window);
            },
        );
        let say = |key: &str| WORDS.get(&self.lang, &format!("files.preview.{key}"), &[]);
        let mut button = |symbol, words, able, factor: Option<f32>| {
            let view = cx.entity();
            let press = move |_: &mut Window, cx: &mut App| {
                view.update(cx, |own, cx| match factor {
                    Some(factor) => own.zoom(factor, None, false, cx),
                    None => own.send(FIT, false, cx),
                })
            };
            tool(symbol, &say(words), theme.text, able, window, cx, press).into_any_element()
        };
        let is_fitted = self.goal.scale <= 1.;
        let bar = tools(
            theme,
            [
                button("remove", "zoomOut", !is_fitted, Some(1. / STEP)),
                readout(if shown > 0. { format!("{:.0}%", shown * 100.) } else { String::new() }, theme),
                button("add", "zoomIn", shown < MOST, Some(STEP)),
                button("fit_screen", "fit", !is_fitted, None),
            ],
        );
        let cursor = match self.held {
            Some((.., true)) => CursorStyle::ClosedHand,
            _ if is_fitted => CursorStyle::PointingHand,
            _ => CursorStyle::OpenHand,
        };
        let comes = toward("comes", 0., 1., t::TINY_TRANSITION, t::EASE_STANDARD, window, cx);
        let own = div()
            .id("photo")
            .relative()
            .size_full()
            .overflow_hidden()
            .cursor(cursor)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|own, event: &MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    own.held = Some((event.position, event.position, false));
                }),
            )
            .on_mouse_move(cx.listener(Self::moved))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::let_go))
            .on_scroll(cx.listener(Self::scrolled))
            .on_pinch(cx.listener(|own, event: &PinchEvent, _, cx| own.zoom(1. + event.delta, Some(event.position), true, cx)))
            .child(div().size_full().opacity(comes).child(drawn.size_full()));
        tools_near(own, bar, window, cx)
    }
}
