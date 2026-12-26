//! The pages of a PDF, one under the other, as wide as there's room for until someone zooms them. Only
//! those in view are drawn, and again when they're zoomed.
use std::{cell::Cell, collections::HashMap, rc::Rc};

use gpui::{prelude::FluentBuilder, *};

use super::{readout, tool, tools, tools_near};
use crate::{
    Picture, WORDS,
    scroll::{Scrolled, bar as scroll_bar},
    tokens::{self as t, Theme},
};

const LEAST: f32 = 0.25;
const MOST: f32 = 5.;
const STEPS: [f32; 17] = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1., 1.1, 1.25, 1.5, 1.75, 2., 2.5, 3., 4., 5.];
/// Points of a screen for one of paper, at 100%.
const POINT: f32 = 96. / 72.;
/// How many pixels a page has at most, however large it's shown.
const PIXELS: f32 = (1 << 24) as f32;
const AT_ONCE: usize = 2;
const WHEEL: f32 = 0.004;

/// A page as it was drawn last.
#[derive(Default)]
struct Drawn {
    picture: Option<Picture>,
    /// The scale of that, or of what's being drawn.
    scale: f32,
    drawing: Option<Task<()>>,
    why: Option<SharedString>,
}

pub struct Pages {
    file: pictures::Pages,
    /// At 100%.
    sizes: Vec<Size<Pixels>>,
    lang: SharedString,
    /// As wide as there's room for when it isn't said.
    zoom: Option<f32>,
    drawn: HashMap<usize, Drawn>,
    scroll: ScrollHandle,
    room: Rc<Cell<Size<Pixels>>>,
}

impl Pages {
    pub fn new(file: pictures::Pages, lang: SharedString) -> Self {
        let sizes = file.sizes().into_iter().map(|(width, height)| size(px(width * POINT), px(height * POINT))).collect();
        Self { file, sizes, lang, zoom: None, drawn: HashMap::new(), scroll: ScrollHandle::new(), room: Rc::default() }
    }

    fn widest(&self) -> Pixels {
        self.sizes.iter().map(|own| own.width).fold(px(1.), Pixels::max)
    }

    fn scale(&self) -> f32 {
        self.zoom.unwrap_or_else(|| ((self.room.get().width - px(t::UIGAP_DOUBLE * 2.)) / self.widest()).clamp(LEAST, MOST))
    }

    /// Where each page is at this scale, from the top.
    fn tops(&self, scale: f32) -> Vec<Pixels> {
        let mut top = px(t::UIGAP);
        let next = |own: &Size<Pixels>| {
            let at = top;
            top += own.height * scale + px(t::UIGAP);
            at
        };
        self.sizes.iter().map(next).collect()
    }

    /// What's in the middle, or at this point, stays there.
    fn zoom_to(&mut self, zoom: Option<f32>, at: Option<Point<Pixels>>, cx: &mut Context<Self>) {
        let (before, room) = (self.scale(), self.scroll.bounds());
        self.zoom = zoom.map(|zoom| zoom.clamp(LEAST, MOST));
        let ratio = self.scale() / before;
        let at = at.map_or(point(room.size.width / 2., room.size.height / 2.), |at| at - room.origin);
        let to = (self.scroll.offset() - at) * ratio + at;
        self.scroll.set_offset(point(to.x.min(px(0.)), to.y.min(px(0.))));
        cx.notify();
    }

    fn step(&mut self, larger: bool, cx: &mut Context<Self>) {
        let now = self.scale();
        let next = if larger { STEPS.iter().find(|step| **step > now * 1.001) } else { STEPS.iter().rfind(|step| **step < now / 1.001) };
        if let Some(next) = next {
            self.zoom_to(Some(*next), None, cx);
        }
    }

    pub fn key(&mut self, key: &str, cx: &mut Context<Self>) {
        let page = self.scroll.bounds().size.height * 0.9;
        let by = match key {
            "+" | "=" => return self.step(true, cx),
            "-" => return self.step(false, cx),
            "0" => return self.zoom_to(None, None, cx),
            "pagedown" => page,
            "pageup" => -page,
            "home" => px(f32::MIN / 4.),
            "end" => px(f32::MAX / 4.),
            _ => return,
        };
        let to = (self.scroll.offset().y - by).clamp(-self.scroll.max_offset().y, px(0.));
        self.scroll.set_offset(point(self.scroll.offset().x, to));
        cx.notify();
    }

    fn scrolled(&mut self, event: &ScrollEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.modifiers.secondary(cx) || event.modifiers.control {
            cx.stop_propagation();
            let by = f32::from(event.delta.pixel_delta(window.line_height()).y);
            self.zoom_to(Some(self.scale() * (by * WHEEL).exp()), Some(event.position), cx);
        } else {
            // The page's number follows
            cx.notify();
        }
    }

    /// Has these drawn as sharp as they're shown, and forgets those that are far from them.
    fn draw(&mut self, near: std::ops::Range<usize>, scale: f32, window: &Window, cx: &mut Context<Self>) {
        self.drawn.retain(|page, _| (near.start.saturating_sub(2)..near.end + 2).contains(page));
        for page in near {
            if self.drawn.values().filter(|own| own.drawing.is_some()).count() >= AT_ONCE {
                return;
            }
            let own = self.sizes[page].map(|side| f32::from(side) * scale * window.scale_factor());
            let fits = (PIXELS / (own.width * own.height)).sqrt().min(1.);
            let wanted = scale * window.scale_factor() * fits;
            let drawn = self.drawn.entry(page).or_default();
            if drawn.drawing.is_some() || drawn.scale == wanted {
                continue;
            }
            drawn.scale = wanted;
            let file = self.file.clone();
            let work = cx.background_executor().spawn(async move { file.draw(page, wanted * POINT).map(Picture::of) });
            drawn.drawing = Some(cx.spawn(async move |own, cx| {
                let made = work.await;
                // quiet: it was closed
                let _ = own.update(cx, |own, cx| {
                    let drawn = own.drawn.entry(page).or_default();
                    drawn.drawing = None;
                    match made {
                        Ok(made) => drawn.picture = Some(made),
                        Err(error) => drawn.why = Some(error.to_string().into()),
                    }
                    cx.notify();
                });
            }));
        }
    }
}

impl Render for Pages {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (theme, scale, room) = (Theme::now(cx), self.scale(), self.room.get());
        let tops = self.tops(scale);
        let below = |page: usize| tops[page] + self.sizes[page].height * scale;
        let (top, last) = (-self.scroll.offset().y, self.sizes.len() - 1);
        let near = tops.iter().enumerate().position(|(page, _)| below(page) >= top).unwrap_or(last);
        let near = near..tops.iter().rposition(|own| *own <= top + room.height).unwrap_or(0).max(near) + 1;
        let now = tops.iter().rposition(|own| *own <= top + room.height / 2.).unwrap_or(0);
        // Below the last is room for the buttons
        let whole = size(room.width.max(self.widest() * scale + px(t::UIGAP * 2.)), below(last) + px(t::FIELD_SIZE_SMALL + t::UIGAP * 3.));
        if room.width > px(0.) {
            self.draw(near.clone(), scale, window, cx);
        }
        let pages = near.map(|page| {
            let own = self.sizes[page].map(|side| side * scale);
            let drawn = self.drawn.get(&page);
            let sheet = div().absolute().left((whole.width - own.width) / 2.).top(tops[page]).w(own.width).h(own.height);
            let why = drawn.and_then(|own| own.why.clone());
            sheet.map(|sheet| match (drawn.and_then(|own| own.picture.clone()), why) {
                (Some(picture), _) => sheet.child(picture.cover(Corners::default())),
                (None, Some(why)) => sheet.bg(theme.surface_raised).flex().items_center().justify_center().text_color(theme.text_muted).child(why),
                (None, None) => sheet.bg(theme.on_color),
            })
        });
        let pages: Vec<_> = pages.collect();
        let (view, kept) = (cx.entity(), self.room.clone());
        let measure = canvas(
            move |bounds, _, cx| {
                if kept.replace(bounds.size) != bounds.size {
                    cx.defer(move |cx| view.update(cx, |_, cx| cx.notify()));
                }
            },
            |_, _, _, _| {},
        );
        let say = |key: &str| WORDS.get(&self.lang, &format!("files.preview.{key}"), &[]);
        let mut button = |symbol, words, able, does: fn(&mut Self, &mut Context<Self>)| {
            let view = cx.entity();
            tool(symbol, &say(words), theme.text, able, window, cx, move |_, cx| view.update(cx, does)).into_any_element()
        };
        let bar = tools(
            theme,
            [
                button("remove", "zoomOut", scale > LEAST, |own, cx| own.step(false, cx)),
                readout(format!("{:.0}%", scale * 100.), theme),
                button("add", "zoomIn", scale < MOST, |own, cx| own.step(true, cx)),
                button("fit_width", "fitWidth", self.zoom.is_some(), |own, cx| own.zoom_to(None, None, cx)),
                div().w(px(1.)).h(px(t::FIELD_SIZE_SMALL - t::UIGAP_HALF)).bg(theme.border).into_any_element(),
                readout(format!("{} / {}", now + 1, self.sizes.len()), theme),
            ],
        );
        let scrolls = scroll_bar(Scrolled::Part(self.scroll.clone()), Axis::Vertical, "scrolls", window, cx).1;
        let own = div()
            .id("around pages")
            .relative()
            .size_full()
            .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
            .overflow_hidden()
            .rounded(px(t::BORDER_RADIUS))
            .bg(theme.surface_inset)
            .child(div().absolute().inset_0().child(measure.size_full()))
            .child(
                div()
                    .id("pages")
                    .size_full()
                    .track_scroll(&self.scroll)
                    .overflow_scroll()
                    .on_scroll(cx.listener(Self::scrolled))
                    .on_pinch(cx.listener(|own, event: &PinchEvent, _, cx| own.zoom_to(Some(own.scale() * (1. + event.delta)), Some(event.position), cx)))
                    .child(div().relative().w(whole.width).h(whole.height).children(pages)),
            )
            .child(scrolls);
        tools_near(own, bar, window, cx)
    }
}
