//! Photos as squares, under the month they were taken in or another heading. The heading of those at the
//! top stays in sight, with a way to go to another year.
use std::ops::Range;

use gpui::{prelude::FluentBuilder, *};
use jiff::Timestamp;
use paper::FileHeadings;

use super::{listing::Listed, shape::Shape, view::FileView};
use crate::{
    dates::{moment, month},
    draw::icon,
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

impl FileView {
    /// `at` is its square, and `is_current` whether the keys go on from it.
    pub(super) fn draw_photo(&self, at: Stateful<Div>, item: &Listed, chosen: bool, is_current: bool, theme: Theme) -> Stateful<Div> {
        let (small, choosing) = (self.small(item), self.is_choosing());
        let round = px(if chosen { t::BORDER_RADIUS } else { 0. });
        let picture = div().size_full().flex().items_center().justify_center().rounded(round).bg(theme.surface_inset);
        let picture = match small {
            Some(Some(small)) => picture.child(small.cover(Corners::all(round))),
            Some(None) => picture.child(icon("broken_image", t::ICON_SIZE_LARGE).text_color(theme.text_faint)),
            None => picture,
        };
        let check = div().absolute().top_0().left_0().size(px(t::CONTROL_SIZE_MEDIUM)).flex().items_center().justify_center();
        let check = if chosen {
            // Its tick is a hole in the icon, so what shows through it is white
            let behind = div().absolute().size(px(t::ICON_SIZE_MEDIUM / 2.)).rounded_full().bg(theme.on_color);
            check.child(behind).child(icon("check_circle", t::ICON_SIZE_MEDIUM).text_color(theme.primary))
        } else {
            // Dark around it, as the photo may be as light as it is
            let edge = div().absolute().size(px(t::ICON_SIZE_MEDIUM)).rounded_full().bg(tint(theme.scrim, 0.3));
            let own = check.child(edge).child(icon("radio_button_unchecked", t::ICON_SIZE_MEDIUM).text_color(theme.on_color));
            own.when(!choosing, |own| own.invisible().group_hover("photo", Styled::visible))
        };
        let ring = || div().absolute().inset(px(t::BORDER_WIDTH)).border(px(t::THICKEST_BORDER_WIDTH)).border_color(theme.primary);
        at.group("photo")
            .cursor_pointer()
            .p(px(if chosen { t::UIGAP_THREEFOURTHS } else { t::BORDER_WIDTH }))
            .when(chosen, |own| own.bg(theme.selection))
            .child(picture)
            .child(check)
            .when(is_current, |own| own.child(ring()))
    }

    pub(super) fn draw_headings(&self, shape: &Shape, shown: Range<Pixels>, theme: Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let last = |place: usize, own: &[(usize, Pixels)]| place + 1 == own.len();
        let headings = shape.headings(shown.start, shown.end);
        let draw = |(place, (number, top)): (usize, &(usize, Pixels))| {
            let years = (last(place, &headings) && self.photos.years.len() > 1).then(|| self.draw_years(*number, theme, cx));
            div()
                .absolute()
                .left_0()
                .top(*top)
                .w_full()
                .h(shape.head)
                .flex()
                .items_center()
                .justify_between()
                .px(px(t::UIGAP))
                .bg(theme.surface)
                .child(
                    div()
                        .text_size(px(t::TEXT_SIZE_3))
                        .line_height(relative(t::LEADING_SNUG))
                        .font_weight(FontWeight::BOLD)
                        .child(self.photos.names[*number].clone()),
                )
                .children(years)
                // What's under it isn't pressed through it
                .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
                .into_any_element()
        };
        headings.iter().enumerate().map(draw).collect()
    }

    fn draw_years(&self, heading: usize, theme: Theme, cx: &Context<Self>) -> Stateful<Div> {
        let year = self.photos.years.iter().rfind(|(_, first)| *first <= heading).map_or(0, |(year, _)| *year);
        div()
            .id("years")
            .role(Role::Button)
            .aria_label(self.say("files.years"))
            .flex()
            .items_center()
            .h(px(t::FIELD_SIZE_SMALL))
            .pl(px(t::UIGAP_THREEFOURTHS))
            .pr(px(t::UIGAP_HALF))
            .rounded(px(t::CONTROL_RADIUS))
            .text_size(px(t::TEXT_SIZE_2))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(theme.text_muted)
            .cursor_pointer()
            .hover(move |style| style.bg(theme.surface_element).text_color(theme.text))
            .child(year.to_string())
            .child(icon("arrow_drop_down", t::ICON_SIZE_SMALL))
            .on_mouse_down(MouseButton::Left, |_, window, cx| {
                window.prevent_default();
                cx.stop_propagation();
            })
            .on_click(cx.listener(|own, event: &ClickEvent, _, cx| {
                cx.stop_propagation();
                // Below the button
                own.show_years(event.position() + point(px(0.), px(t::UIGAP)), cx);
            }))
    }
}
