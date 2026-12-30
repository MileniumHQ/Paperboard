//! The name of a field, which stands in the border around it.
use std::{cell::Cell, rc::Rc};

use gpui::*;

use crate::{
    FONT_ROUNDED, mix,
    tokens::{self as t, Theme},
};

/// A line of it. Half of one is above the field.
pub const HEIGHT: f32 = t::TEXT_SIZE_1 * 1.4;

/// The state of the field, as far as its border shows it.
pub enum Edge {
    /// By how much it's used, from 0 to 1.
    Used(f32),
    Wrong,
}

/// What goes behind everything else in a field, which draws no border or fill itself, and its name.
pub fn name(words: &str, edge: Edge, radius: f32, fill: impl Into<Hsla>, theme: Theme) -> [AnyElement; 2] {
    let (color, ink, width) = match edge {
        Edge::Used(share) => {
            let width = if share > 0. { t::THICK_BORDER_WIDTH } else { t::BORDER_WIDTH };
            (mix(theme.primary, share, theme.border), mix(theme.primary, share, theme.text_faint), width)
        }
        Edge::Wrong => (theme.danger.into(), theme.danger_ink.into(), t::BORDER_WIDTH),
    };
    let fill = fill.into();
    let place = Rc::new(Cell::new(Bounds::default()));
    let noted = place.clone();
    let border = canvas(
        |_, _, _| {},
        move |bounds, (), window, _| {
            // The name was placed before anything is painted
            let gap = place.get();
            let clear = transparent_black();
            window.paint_quad(quad(bounds, px(radius), fill, px(0.), clear, BorderStyle::Solid));
            let line = bounds.top() + px(width);
            let parts = [
                Bounds::from_corners(bounds.origin, point(gap.left(), bounds.bottom())),
                Bounds::from_corners(point(gap.right(), bounds.top()), bounds.bottom_right()),
                Bounds::from_corners(point(gap.left(), line), point(gap.right(), bounds.bottom())),
            ];
            for part in parts {
                window.with_content_mask(Some(ContentMask { bounds: part }), |window| {
                    window.paint_quad(quad(bounds, px(radius), clear, px(width), color, BorderStyle::Solid));
                });
            }
        },
    );
    let words = div()
        .absolute()
        .top(px(-HEIGHT / 2. - t::BORDER_WIDTH))
        .left(px(t::UIGAP - t::UIGAP_ONEFOURTH))
        .max_w(relative(0.9))
        .px(px(t::UIGAP_ONEFOURTH))
        .font_family(FONT_ROUNDED)
        .text_size(px(t::TEXT_SIZE_1))
        .font_weight(FontWeight::SEMIBOLD)
        .line_height(px(HEIGHT))
        .text_color(ink)
        .child(canvas(move |bounds, _, _| noted.set(bounds), |_, _, _, _| {}).absolute().inset_0())
        .child(div().truncate().child(SharedString::from(words)));
    [border.absolute().inset(px(-t::BORDER_WIDTH)).into_any_element(), words.into_any_element()]
}
