//! What Paperboard opens with: the launcher, and Home's widgets, which rise over it.
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use gpui::{prelude::FluentBuilder, *};
use paper::{HOME, SETTINGS, is_own};
use paperui::{
    self as ui, Theme, icon,
    motion::{SINKS, risen},
    tint,
};

use crate::{
    frame,
    shell::{Shell, WORDS},
};

const LOGO: &str = include_str!("../assets/logo.svg");
/// Each panel's icon arrives this much later than the one before it, once Paperboard has started.
const STAGGER: Duration = Duration::from_millis(80);
/// Narrower than this, the launcher is laid out as a phone's is.
const NARROW: f32 = 600.;
/// What the wheel does within this long of the last time is still the same gesture, such as a trackpad's glide.
const GESTURE: Duration = Duration::from_millis(200);
/// When Home is tried again after its program stopped.
const AGAIN: Duration = Duration::from_secs(5);

/// Scrolling down at the launcher's end raises Home, and scrolling up at Home's top lowers it. One gesture does one thing, so
/// one that scrolled something never goes on to that.
#[derive(Default)]
pub struct Wheel {
    last: Option<Instant>,
    is_spent: bool,
    /// It began where there was nothing left to scroll.
    from_edge: bool,
}

impl Wheel {
    /// Whether this much of it moves Home, when what's under it is at its edge or not.
    fn moves(&mut self, at_edge: bool, now: Instant) -> bool {
        let is_new = self.last.replace(now).is_none_or(|last| now.duration_since(last) > GESTURE);
        if is_new {
            (self.is_spent, self.from_edge) = (false, at_edge);
        }
        !std::mem::replace(&mut self.is_spent, true) && self.from_edge && at_edge
    }
}

impl Shell {
    pub fn open_home(&mut self, cx: &mut Context<Self>) {
        if self.home.is_none() && self.panels.iter().any(|panel| panel.id == HOME) {
            self.home = self.view_of(HOME.into(), String::new(), cx);
        }
    }

    pub fn open_home_later(&self, cx: &mut Context<Self>) {
        cx.spawn(async move |own, cx| {
            cx.background_executor().timer(AGAIN).await;
            // quiet: it's quitting
            let _ = own.update(cx, |own, cx| own.open_home(cx));
        })
        .detach();
    }

    fn raise(&mut self, is_up: bool, cx: &mut Context<Self>) {
        self.rise.turn(is_up, cx);
        cx.notify();
    }

    /// Nothing covers it, and nobody arranges it.
    fn may_move(&self, cx: &App) -> bool {
        self.open.is_none() && self.problems.open.is_none() && self.home.as_ref().is_some_and(|home| !home.paper.read(cx).is_arranged())
    }

    fn wheel(&mut self, event: &ScrollEvent, cx: &mut Context<Self>) {
        let delta = event.delta.pixel_delta(px(1.));
        if event.modifiers.control || delta.x.abs() > delta.y.abs() || delta.y == px(0.) || self.open.is_some() {
            return;
        }
        let is_down = delta.y < px(0.);
        let at_edge = match &self.home {
            Some(home) if self.rise.is_up => !is_down && home.paper.read(cx).is_at_top(),
            _ => is_down && !self.rise.is_up && self.launcher.offset().y <= px(1.) - self.launcher.max_offset().y,
        };
        if self.wheel.moves(at_edge, Instant::now()) && self.may_move(cx) {
            self.raise(!self.rise.is_up, cx);
            cx.stop_propagation();
        }
    }

    /// Escape is done with arranging Home, and then lowers it.
    pub fn home_key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.key != "escape" || self.open.is_some() || !self.rise.is_up {
            return;
        }
        let is_arranged = self.home.as_ref().is_some_and(|home| home.paper.update(cx, |paper, cx| paper.finish(cx)));
        if !is_arranged {
            self.raise(false, cx);
        }
        cx.stop_propagation();
    }

    pub fn draw_home(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let theme = Theme::now(cx);
        if !self.panels.is_empty() {
            self.arrives.get_or_insert_with(Instant::now);
        }
        if self.home.is_none() {
            // There's nothing to come back down from
            self.rise.turn(false, cx);
        }
        let rise = self.rise;
        if rise.moves(0) {
            window.request_animation_frame();
        }
        let paper = self.home.as_ref().map(|home| home.paper.clone()).filter(|paper| !paper.read(cx).is_empty());
        let share = if paper.is_some() { rise.share(0) } else { 0. };
        // Half of its first row is in view under the launcher
        let peek = paper.as_ref().map_or(0., |paper| paper.read(cx).cell() / 2.);
        let rest = f32::from(ui::inside(window).size.height) - peek - frame::HEIGHT - ui::BAND;
        let sheet = paper.map(|paper| {
            paper.update(cx, |paper, _| paper.rises(rise, frame::HEIGHT));
            div().absolute().left_0().right_0().top(px(rest * (1. - share))).h_full().child(paper)
        });
        let front = (share < 1.).then(|| {
            let front = div().absolute().left_0().right_0().top(px(-rest * share)).h_full().opacity(1. - share);
            front.child(self.draw_front(peek, window, cx))
        });
        let own = cx.weak_entity();
        let listens = canvas(
            |_, _, _| {},
            move |_, (), window, _| {
                window.on_mouse_event(move |event: &ScrollEvent, phase, _, cx| {
                    if phase.capture() {
                        // quiet: it's quitting
                        let _ = own.update(cx, |own, cx| own.wheel(event, cx));
                    }
                });
            },
        );
        let strip = frame::moves(div().id("strip")).absolute().top_0().left_0().right_0().h(px(frame::HEIGHT));
        let whole = div().relative().size_full().overflow_hidden().child(listens.absolute());
        if rise.is_up {
            return whole.children(front).child(strip).children(sheet);
        }
        let below = |own: Div| own.absolute().left_0().right_0().bottom_0().h(px(peek));
        let clear = Hsla { a: 0., ..theme.surface_app.into() };
        let fade = linear_gradient(180., linear_color_stop(clear, 0.), linear_color_stop(theme.surface_app, 1.));
        let peeks = below(div()).id("peek").cursor_pointer().on_click(cx.listener(|shell, _, _, cx| shell.raise(true, cx)));
        whole
            .children(sheet)
            .child(div().absolute().inset_0().occlude())
            .child(strip)
            .children(front)
            .child(below(div()).child(ui::ground(fade)).opacity(1. - share))
            .when(peek > 0., |own| own.child(peeks))
    }

    /// The versions before 1.0 are betas that go by their second number: 0.6.0 is "Beta 6", and 0.6.0-exp is "Beta 6 Exp".
    fn version_label(&self, version: &str) -> String {
        let (number, tags) = version.split_once('-').unwrap_or((version, ""));
        let number = number.strip_suffix(".0").unwrap_or(number);
        let mut words = vec![match number.strip_prefix("0.") {
            Some(number) => self.say_of("beta", &[("version", &number)]),
            None => number.into(),
        }];
        words.extend(tags.split(['-', '.']).filter(|tag| !tag.is_empty()).map(|tag| tag[..1].to_uppercase() + &tag[1..]));
        words.join(" ")
    }

    /// Has the launcher's parts come in one after another, the first time that it's shown. PaperUI's `PaperStagger`.
    fn arrive<E: Styled>(&self, own: E, place: usize, window: &Window, cx: &App) -> E {
        let Some(since) = self.arrives.filter(|_| !ui::is_still(cx)) else { return own };
        let waited = since.elapsed().saturating_sub(STAGGER * u32::try_from(place).unwrap_or(u32::MAX));
        if waited >= ui::LONG_TRANSITION {
            return own;
        }
        window.request_animation_frame();
        risen(own, ui::EASE_EMPHASIZED.at(waited.as_secs_f32() / ui::LONG_TRANSITION.as_secs_f32()), ui::UIGAP_QUADRUPLE)
    }

    /// Where a panel's icon is on the launcher, which it flies from as the panel opens.
    fn tile_of(&self, id: &str, tile: Div) -> Div {
        let (tiles, own) = (self.tiles.clone(), id.to_string());
        let note = move |bounds: Bounds<Pixels>, _: &mut Window, _: &mut App| {
            tiles.borrow_mut().insert(own, bounds);
        };
        let is_away = self.open.as_ref().is_some_and(|open| open.panel == id);
        tile.child(canvas(note, |_, _, _, _| {}).absolute().inset_0()).when(is_away, Styled::invisible)
    }

    /// The logo and every panel, over what peeks from below.
    fn draw_front(&self, peek: f32, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let theme = Theme::now(cx);
        let ink = format!("#{:06x}", u32::from(theme.text) >> 8);
        let narrow = ui::inside(window).size.width < px(NARROW);
        // A hint would show over what's open, while the pointer still is where it was opened
        let is_under = self.open.is_some();
        let width = ui::UIGAP * 20.;
        let height = width * 875. / 3739.;
        // Drawn from much larger than it's shown, it would lose its edges
        let logo = LOGO.replacen(r#"width="3739" height="875""#, &format!(r#"width="{width}" height="{height}""#), 1).replace("currentColor", &ink);
        let logo = Arc::new(Image::from_bytes(ImageFormat::Svg, logo.into_bytes()));
        let (tile, picture) = if narrow { (8.5, 5.5) } else { (10., 7.) };
        let tiles = self.panels.iter().filter(|panel| !is_own(&panel.id)).enumerate().map(|(place, panel)| {
            let (id, name) = (panel.id.clone(), self.name_of(&panel.id));
            let rests = panel.disabled.then(|| match self.computer() {
                Some(computer) => self.say_of("disabledOn", &[("computer", &computer)]),
                None => self.say("disabled"),
            });
            // Opening one that's disabled is about having it run again
            let (own, at) = if panel.disabled { (SETTINGS.to_string(), format!("enable/{id}")) } else { (id.clone(), String::new()) };
            let menu = format!("menu/{id}");
            let problems = self.draw_problems(&id, window, cx).map(|own| own.absolute().top_0().right(px(ui::UIGAP * (tile - picture - 1.) / 2.)));
            let touched = ElementId::from(SharedString::from(&panel.id));
            let lifts = self.touch.share(&touched, window);
            let tile = div()
                .id(SharedString::from(&panel.id))
                .role(Role::Button)
                .aria_label(name.clone())
                .flex()
                .flex_col()
                .items_center()
                .gap(px(ui::UIGAP_THREEFOURTHS))
                .w(px(ui::UIGAP * tile))
                .p(px(ui::UIGAP_HALF))
                .rounded(px(ui::BORDER_RADIUS))
                .cursor_pointer()
                .tab_index(0)
                .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
                .map(|own| self.touch.follow(own, &touched, SINKS, window))
                .child(self.tile_of(&panel.id, ui::layered(self.face(panel), px(ui::UIGAP * picture), lifts, theme, window)))
                .child(
                    div()
                        .mx(px(-ui::UIGAP_THREEFOURTHS))
                        .flex()
                        .items_center()
                        .justify_center()
                        .gap(px(ui::UIGAP_ONEFOURTH))
                        .text_center()
                        .text_size(px(ui::TEXT_SIZE_4))
                        .font_weight(FontWeight::BOLD)
                        .when(panel.disabled, |own| own.text_color(theme.text_subtle).child(icon("power_off", ui::TEXT_SIZE_4)))
                        .child(div().min_w_0().child(name)),
                )
                .when_some(rests.filter(|_| !is_under), |own, why| own.tooltip(ui::hint(&why)))
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |shell, press: &MouseDownEvent, _, cx| {
                        shell.open(SETTINGS.into(), menu.clone(), cx);
                        if let Some(open) = &shell.open {
                            open.paper.update(cx, |paper, _| paper.point_at(press.position));
                        }
                    }),
                )
                .on_click(cx.listener(move |shell, _, _, cx| shell.open(own.clone(), at.clone(), cx)));
            div()
                .id(SharedString::from(format!("place of {}", panel.id)))
                .relative()
                .child(tile)
                .children(problems)
                .map(|own| self.arrive(own, place, window, cx))
        });
        let mut tiles: Vec<_> = tiles.collect();
        let (added, lifts) = (tiles.len(), self.touch.share(&"library".into(), window));
        let library = div()
            .id("library")
            .role(Role::Button)
            .aria_label(self.say("library"))
            .when(!is_under, |own| own.tooltip(ui::hint(&self.say("library"))))
            .flex()
            .flex_col()
            .items_center()
            .w(px(ui::UIGAP * tile))
            .p(px(ui::UIGAP_HALF))
            .rounded(px(ui::BORDER_RADIUS))
            .cursor_pointer()
            .tab_index(0)
            .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
            .map(|own| self.touch.follow(own, &"library".into(), SINKS, window))
            .map(|own| self.arrive(own, added, window, cx))
            .child(ui::layered(ui::Face::Dotted("add"), px(ui::UIGAP * picture), lifts, theme, window))
            .on_click(cx.listener(|shell, _, _, cx| shell.open(SETTINGS.into(), "library".into(), cx)));
        tiles.push(library);
        let version = self.version_label(env!("CARGO_PKG_VERSION"));
        let link = |id: &'static str, symbol: &'static str, at: &'static str| {
            div()
                .id(id)
                .role(Role::Button)
                .aria_label(self.say(id))
                .flex()
                .items_center()
                .gap(px(ui::UIGAP_ONEFOURTH))
                .h_full()
                .px(px(ui::UIGAP_THREEFOURTHS))
                .rounded(px(ui::BORDER_RADIUS_HALF))
                .font_family(ui::FONT_ROUNDED)
                .font_weight(FontWeight::MEDIUM)
                .cursor_pointer()
                .tab_index(0)
                .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
                .map(|own| self.touch.tints(own, id, theme, window))
                .child(icon(symbol, ui::ICON_SIZE_SMALL))
                .child(self.say(id))
                .on_click(cx.listener(move |shell, _, _, cx| shell.open(SETTINGS.into(), at.into(), cx)))
        };
        let links = self.panels.iter().any(|panel| panel.id == SETTINGS).then(|| {
            let account = self.has_cloud.then(|| link("account", "account_circle", "account"));
            div().absolute().right(px(ui::UIGAP_HALF)).h_full().flex().items_center().children(account).child(link("settings", "settings", ""))
        });
        let foot = div().absolute().bottom(px(ui::UIGAP_HALF + peek)).left_0().right_0().h(px(ui::CONTROL_SIZE_SMALL)).flex().items_center();
        let foot = if narrow { foot.pl(px(ui::UIGAP)) } else { foot.justify_center() };
        div()
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .child(frame::moves(div().id("strip")).absolute().top_0().left_0().right_0().h(px(frame::HEIGHT)))
            .child(img(logo).mt(px(ui::UIGAP * 5.)).w(px(width)).h(px(height)).flex_none())
            .child(
                div().id("panels").flex_1().min_h_0().w_full().overflow_y_scroll().track_scroll(&self.launcher).flex().flex_col().items_center().child(
                    div()
                        .flex()
                        .flex_none()
                        .flex_wrap()
                        .justify_center()
                        .map(|own| if narrow { own.gap_y(px(ui::UIGAP_SIXFOURTHS)) } else { own.gap_x(px(ui::UIGAP)).gap_y(px(ui::UIGAP_DOUBLE)) })
                        .max_w(px(ui::SIZE_PANEL_LARGE))
                        .my_auto()
                        .py(px(ui::UIGAP_TRIPLE))
                        .children(tiles),
                ),
            )
            .child(div().flex_none().h(px(ui::UIGAP_QUADRUPLE + peek)))
            .child(
                foot.text_size(px(ui::TEXT_SIZE_2))
                    .text_color(theme.text_subtle)
                    .child(WORDS.get(&self.lang, "version", &[("version", &version)]))
                    .children(links),
            )
            .children(self.draw_problem_list(window, cx))
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::Wheel;

    #[test]
    fn a_gesture_does_one_thing() {
        let (mut wheel, start) = (Wheel::default(), Instant::now());
        let mut moves = |at_edge, after| wheel.moves(at_edge, start + Duration::from_millis(after));
        // What scrolled to the edge doesn't go on
        assert!(!moves(false, 0) && !moves(true, 100) && !moves(true, 200));
        // The next one does, once
        assert!(moves(true, 500) && !moves(true, 550) && !moves(true, 700));
        assert!(moves(true, 1000));
    }
}
