//! Photos as squares, under the month they were taken in or another heading. The heading of those at the
//! top stays in sight.
use std::ops::Range;

use gpui::{prelude::FluentBuilder, *};
use jiff::Timestamp;
use paper::FileHeadings;

use super::{listing::Listed, shape::Shape, view::FileView};
use crate::{
    dates::{moment, month},
    draw::icon,
    motion::toward,
    tint,
    tokens::{self as t, Theme},
};

/// What photos are under.
#[derive(Default)]
pub struct Photos {
    /// The place of the first one under each heading.
    pub starts: Vec<usize>,
    names: Vec<SharedString>,
    /// Each year that has photos, with the first of its headings.
    pub years: Vec<(i16, usize)>,
}

impl Photos {
    /// They're in order already.
    pub fn new(items: &[Listed], headings: FileHeadings, lang: &str) -> Self {
        let (mut own, mut last) = (Self::default(), None);
        if headings == FileHeadings::Nothing {
            return own;
        }
        for (place, item) in items.iter().enumerate() {
            let when = Timestamp::from_millisecond(item.row.when.unwrap_or_default()).unwrap_or_default().to_zoned(jiff::tz::TimeZone::UTC).datetime();
            let same = match headings {
                FileHeadings::Month => (when.date().first_of_month().into(), None),
                // Two of one moment that aren't as large aren't the same photo
                _ => (when, item.row.size),
            };
            if last == Some(same) {
                continue;
            }
            last = Some(same);
            if own.years.last().is_none_or(|(year, _)| *year != when.year()) {
                own.years.push((when.year(), own.starts.len()));
            }
            own.starts.push(place);
            own.names.push(if headings == FileHeadings::Month { month(when, lang) } else { moment(when, lang) }.into());
        }
        own
    }
}

/// Where the headings begin in a view of this width: further in where there's more room.
pub fn photos_edge(width: Pixels) -> Pixels {
    (width * 0.02).clamp(px(t::UIGAP), px(t::UIGAP_DOUBLE))
}

impl FileView {
    /// `at` is its square, and `is_current` whether the keys go on from it.
    pub(super) fn draw_photo(&self, at: Stateful<Div>, item: &Listed, chosen: bool, is_current: bool, window: &mut Window, cx: &mut App) -> Stateful<Div> {
        let theme = Theme::now(cx);
        let (small, choosing) = (self.small(item), self.is_choosing());
        let mut along = |name: &'static str, first: f32, to: bool| {
            let to = f32::from(u8::from(to));
            toward((SharedString::from(format!("{name} {}", item.key.1)), item.key.0), first.min(to), to, t::TINY_TRANSITION, t::EASE_STANDARD, window, cx)
        };
        let shrinks = along("shrinks", 1., chosen);
        let round = px(t::BORDER_RADIUS * shrinks);
        let picture = div().size_full().flex().items_center().justify_center().rounded(round).bg(theme.surface_inset);
        let picture = match small {
            Some(Some(small)) => {
                let comes = along("comes", 0., true);
                picture.child(div().size_full().opacity(comes).child(small.cover(Corners::all(round))))
            }
            Some(None) => picture.child(icon("broken_image", t::ICON_SIZE_LARGE).text_color(theme.text_faint)),
            None => picture,
        };
        let ticked = along("ticked", 1., chosen || choosing);
        let check = div().absolute().top_0().left_0().size(px(t::CONTROL_SIZE_MEDIUM)).flex().items_center().justify_center();
        let check = if chosen {
            // Its tick is a hole in the icon, so what shows through it is white
            let behind = div().absolute().size(px(t::ICON_SIZE_MEDIUM / 2.)).rounded_full().bg(theme.on_color);
            check.child(behind).child(icon("check_circle", t::ICON_SIZE_MEDIUM).text_color(theme.primary))
        } else {
            // Dark around it, as the photo may be as light as it is
            let edge = div().absolute().size(px(t::ICON_SIZE_MEDIUM)).rounded_full().bg(tint(theme.scrim, 0.3));
            let own = check.child(edge).child(icon("radio_button_unchecked", t::ICON_SIZE_MEDIUM).text_color(theme.on_color));
            own.opacity(ticked).group_hover("photo", |style| style.opacity(1.))
        };
        let ring = || div().absolute().inset(px(t::BORDER_WIDTH)).border(px(t::THICKEST_BORDER_WIDTH)).border_color(theme.primary);
        at.group("photo")
            .cursor_pointer()
            .p(px(t::BORDER_WIDTH + (t::UIGAP_THREEFOURTHS - t::BORDER_WIDTH) * shrinks))
            .when(shrinks > 0., |own| own.bg(Hsla::from(theme.selection).opacity(shrinks)))
            .child(picture)
            .child(check)
            .when(is_current, |own| own.child(ring()))
    }

    pub(super) fn draw_headings(&self, shape: &Shape, shown: Range<Pixels>, theme: Theme) -> Vec<AnyElement> {
        let draw = |(number, top): (usize, Pixels)| {
            div()
                .absolute()
                .left_0()
                .top(top)
                .w_full()
                .h(shape.head)
                .flex()
                .items_end()
                .px(photos_edge(self.width))
                .pb(px(t::UIGAP_THREEFOURTHS))
                .bg(theme.surface)
                .child(
                    div()
                        .text_size(px(t::TEXT_SIZE_3))
                        .line_height(relative(t::LEADING_SNUG))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(self.photos.names[number].clone()),
                )
                // What's under it isn't pressed through it
                .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
                .into_any_element()
        };
        shape.headings(shown.start, shown.end).into_iter().map(draw).collect()
    }
}
