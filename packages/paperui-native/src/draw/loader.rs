//! `PaperLoader`: a ring that turns or fills up, and a mark that grows over it once it's done.
use std::f32::consts::{FRAC_PI_2, TAU};

use super::*;
use crate::motion::Ease;

const LINEAR: Ease = Ease(0., 0., 1., 1.);
/// How much of itself the ring's line is wide.
const LINE: f32 = 0.175;
const FILLS: Duration = Duration::from_millis(350);
const RIPPLE: Duration = Duration::from_millis(800);

/// A ring that turns while something is going on, or a mark for how it went.
pub fn loader(id: ElementId, status: LoaderStatus, size: f32, percent: Option<f32>, theme: Theme, window: &mut Window, cx: &mut App) -> AnyElement {
    let mut toward = |name: &'static str, first: f32, to: f32, time, ease| toward((id.clone(), name), first, to, time, ease, window, cx);
    let is = |on: bool| f32::from(u8::from(on));
    let (turns, done) = (is(status == LoaderStatus::Indeterminate), matches!(status, LoaderStatus::Success | LoaderStatus::Error));
    let share = (percent.unwrap_or_default() / 100.).clamp(0., 1.);
    let filled = toward("fills", share, share, FILLS, t::EASE_SYMMETRIC);
    let turning = toward("turns", turns, turns, t::MID_TRANSITION, EASE);
    let seen = toward("seen", is(share > 0.), is(share > 0.), t::TINY_TRANSITION, EASE) * (1. - turning);
    let mut layers = vec![arc(size, 0., 1., theme.surface_inset.into())];
    if seen > 0. {
        layers.push(arc(size, 0., filled, tint(theme.primary, seen)));
    }
    if turning > 0. {
        let ink = tint(theme.primary, turning);
        let time = Animation::new(Duration::from_secs(1)).repeat_synced().with_max_fps(60.);
        let turn = move |own: Div, turn: f32| own.child(arc(size, turn, 0.35, ink));
        layers.push(div().absolute().inset_0().with_animation((id.clone(), "arc"), time, turn).into_any_element());
    }
    if done {
        let failed = status == LoaderStatus::Error;
        let color = if failed { theme.danger } else { theme.success };
        let along = toward("done", 0., 1., t::MID_TRANSITION, LINEAR);
        // A failure grows past its size and back
        let scale = match along * 2. {
            half if !failed => t::EASE_EMPHASIZED.at(half / 2.),
            half if half < 1. => 1.15 * t::EASE_EMPHASIZED.at(half),
            half => 1.15 - 0.15 * t::EASE_EMPHASIZED.at(half - 1.),
        };
        layers.push(disc(size * scale, tint(color, t::EASE_EMPHASIZED.at(along))));
        let after = t::SHORT_TRANSITION.as_secs_f32() / RIPPLE.as_secs_f32();
        let ripple = if failed { 1. } else { toward("ripple", 0., 1., RIPPLE + t::SHORT_TRANSITION, LINEAR) };
        let ripple = Ease(0., 0., 0.58, 1.).at(((ripple * (1. + after)) - after).max(0.));
        if ripple > 0. && ripple < 1. {
            // A browser draws an outline in whole pixels, and never less than one: it leaves the mark as a clear line
            let pixels = window.scale_factor();
            let (scale, width) = (1. + 0.6 * ripple, (t::THICK_BORDER_WIDTH * ripple * pixels).floor().max(1.) / pixels);
            layers.push(ring((size + width) * scale, width * scale, 0., 1., tint(color, 1. - ripple)));
        }
        let mark = icon(if failed { "close" } else { "check" }, size * 0.75).text_color(theme.on_color);
        layers.push(div().absolute().inset_0().flex().items_center().justify_center().child(mark).into_any_element());
    }
    let own = div().relative().flex_none().size(px(size)).when(status == LoaderStatus::Waiting, |own| own.opacity(0.5));
    own.children(layers).into_any_element()
}

/// A part of the ring in something this large, clockwise from its top, both in turns.
fn arc(size: f32, from: f32, share: f32, color: Hsla) -> AnyElement {
    ring(size * (1. - LINE), size * LINE, from, share, color)
}

/// The same with the middle of its line this far across.
fn ring(across: f32, width: f32, from: f32, share: f32, color: Hsla) -> AnyElement {
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
        let (whole, radius) = (share >= 1., across / 2.);
        let at = |turn: f32| bounds.center() + point(px((turn * TAU - FRAC_PI_2).cos() * radius), px((turn * TAU - FRAC_PI_2).sin() * radius));
        let cap = if whole { LineCap::Butt } else { LineCap::Round };
        let style = StrokeOptions { line_width: width, line_cap: cap, ..Default::default() };
        let mut path = PathBuilder::stroke(px(width)).with_style(PathStyle::Stroke(style));
        path.move_to(at(from));
        // Too short to have a direction, it's still a dot
        let share = share.max(0.001);
        for half in [0.5, 1.] {
            path.arc_to(point(px(radius), px(radius)), px(0.), false, true, at(from + share * half));
        }
        if whole {
            path.close();
        }
        if let Ok(path) = path.build() {
            window.paint_path(path, color);
        }
    };
    canvas(|_, _, _| {}, paint).absolute().inset_0().into_any_element()
}

fn disc(across: f32, color: Hsla) -> AnyElement {
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
        let radius = px(across / 2.);
        let (left, right) = (bounds.center() - point(radius, px(0.)), bounds.center() + point(radius, px(0.)));
        let mut path = PathBuilder::fill();
        path.move_to(left);
        path.arc_to(point(radius, radius), px(0.), false, true, right);
        path.arc_to(point(radius, radius), px(0.), false, true, left);
        path.close();
        if let Ok(path) = path.build() {
            window.paint_path(path, color);
        }
    };
    canvas(|_, _, _| {}, paint).absolute().inset_0().into_any_element()
}

impl Pen<'_, '_> {
    pub(super) fn loader(&mut self, own: &PaperLoader, at: Place) -> AnyElement {
        let (size, words) = match own.size {
            ControlSize::Tiny | ControlSize::Small => (t::ICON_SIZE_SMALL, 2),
            ControlSize::Medium => (t::CONTROL_SIZE_MEDIUM, 4),
            ControlSize::Large => (t::CONTROL_SIZE_LARGE, 4),
        };
        let comes = toward(at.child("comes").id(), 0., 1., t::MID_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let waits = own.loader_status == LoaderStatus::Waiting;
        let ring = loader(at.id(), own.loader_status, size, own.percent, self.theme, self.window, self.cx);
        let label = PaperText { size: Some(words), children: own.label.clone(), ..Default::default() };
        let subtitle = PaperText { preset: PaperTextPreset::Section, children: own.subtitle.clone(), ..Default::default() };
        let words: Vec<_> = [label, subtitle].iter().filter(|own| !own.children.is_empty()).map(|own| self.text(own)).collect();
        div()
            .flex()
            .items_center()
            .gap(px(t::UIGAP))
            .opacity(comes)
            .when(own.centered, |own| own.size_full().flex_col().justify_center().p(px(t::UIGAP_DOUBLE)).text_center())
            .child(ring)
            .when(!words.is_empty(), |own| own.child(div().flex().flex_col().min_w_0().when(waits, |own| own.opacity(0.5)).children(words)))
            .into_any_element()
    }
}
