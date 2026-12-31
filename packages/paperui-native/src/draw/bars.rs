//! The bar over files, the one at the top of what a dialog shows, and buttons on one track.
use std::cell::Cell;

use super::{files::Takes, *};
use crate::files::{Carried, SPRING};

impl Pen<'_, '_> {
    pub(super) fn file_bar(&mut self, own: &PaperFileBar, at: Place) -> AnyElement {
        let theme = self.theme;
        let drags = self.cx.has_active_drag();
        let has_way = !own.items.is_empty() && (own.named || drags && !own.on_put.is_none());
        let mut inside = if has_way { self.way(own, at) } else { Vec::new() };
        if !own.on_mode.is_none() {
            let mode = |mode: FileViewMode, symbol: &str, words: &str| PaperButton {
                size: ControlSize::Small,
                variant: if own.mode == mode { PaperButtonVariant::Primary } else { PaperButtonVariant::Text },
                icon: true,
                pressed: Some(own.mode == mode),
                title: self.view.say(words),
                children: nodes![PaperIcon { symbol: symbol.into(), ..Default::default() }],
                ..Default::default()
            };
            let modes = [
                (FileViewMode::Icons, mode(FileViewMode::Icons, "grid_view", "files.icons")),
                (FileViewMode::List, mode(FileViewMode::List, "view_list", "files.list")),
            ];
            let buttons = modes.map(|(mode, button)| {
                let (act, on) = (self.act.clone(), own.on_mode.clone());
                self.button_that(&button, at.child(("mode", mode)), move |_, cx| act.send(&on, serde_json::json!(mode), cx))
            });
            let group = div()
                .id(at.child("modes").id())
                .flex()
                .flex_none()
                .p(px(t::UIGAP_SIXTH))
                .rounded(px(t::BORDER_RADIUS))
                .bg(theme.surface_sunken)
                .children(buttons);
            inside.push(group.role(Role::Group).aria_label(self.view.say("files.view")).into_any_element());
            if !has_way {
                inside.push(div().flex_1().ml(px(-t::UIGAP_HALF)).into_any_element());
            }
        }
        let scroll = (own.row == FileBarRow::Chips).then(|| self.scroll(at));
        inside.extend(self.nodes(&own.children, at));
        let edge = f32::from(self.photos_edge);
        let (start, end) = if own.photos { (edge, (edge - t::UIGAP).max(t::UIGAP_HALF)) } else { (t::UIGAP_THREEFOURTHS, t::UIGAP_THREEFOURTHS) };
        div()
            .id(at.id())
            .flex()
            .flex_none()
            .w_full()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .pl(px(start))
            .pr(px(end))
            .py(px(if own.row == FileBarRow::Chips { t::UIGAP_THREEFOURTHS } else { t::UIGAP_HALF }))
            .when(own.row == FileBarRow::Tools, |own| own.min_h(px(t::CONTROL_SIZE_SMALL + t::UIGAP)))
            .bg(theme.surface)
            .border_b_1()
            .border_color(theme.border_subtle)
            .when_some(scroll, |own, scroll| own.track_scroll(&scroll).overflow_x_scroll())
            .children(inside)
            .into_any_element()
    }

    fn way(&mut self, own: &PaperFileBar, at: Place) -> Vec<AnyElement> {
        let Some((last, above)) = own.items.split_last() else { return Vec::new() };
        if !self.slim {
            let mut steps = Vec::new();
            for crumb in above {
                steps.push(self.crumb(own, crumb, false, at));
                steps.push(icon("chevron_right", t::ICON_SIZE_SMALL).text_color(self.theme.text_faint).into_any_element());
            }
            steps.push(self.crumb(own, last, true, at));
            let way = div().id(at.child("way").id()).role(Role::Navigation).aria_label(self.view.say("files.path"));
            return vec![way.flex().flex_1().min_w_0().items_center().overflow_hidden().children(steps).into_any_element()];
        }
        // On a phone it's the folder's name, with a way back
        let Some(above) = above.last() else { return Vec::new() };
        let button = PaperButton {
            size: ControlSize::Small,
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.view.say("files.up"),
            children: nodes![PaperIcon { symbol: "chevron_left".into(), ..Default::default() }],
            ..Default::default()
        };
        let (act, on, value) = (self.act.clone(), own.on_navigate.clone(), above.value.clone());
        let up = self.button_that(&button, at.child("up"), move |_, cx| act.send(&on, value.clone(), cx));
        let here = PaperText { preset: PaperTextPreset::Label, truncate: true, children: last.label.clone(), ..Default::default() };
        vec![up, div().flex_1().min_w_0().child(self.text(&here)).into_any_element()]
    }

    fn crumb(&mut self, own: &PaperFileBar, crumb: &Crumb, last: bool, at: Place) -> AnyElement {
        let theme = self.theme;
        let at = at.child(&crumb.value);
        let step = div()
            .id(at.id())
            .role(if last { Role::Label } else { Role::Link })
            .aria_label(crumb.label.clone())
            .flex()
            .min_w_0()
            .max_w(px(t::SIZE_FIELD_WIDE))
            .items_center()
            .h(px(t::FIELD_SIZE_SMALL))
            .px(px(t::UIGAP))
            .rounded(px(t::CONTROL_RADIUS))
            .font_family(FONT_ROUNDED)
            .text_size(px(t::TEXT_SIZE_2))
            .child(div().truncate().child(SharedString::from(&crumb.label)));
        let takes = Takes { on: &own.on_put, folder: &crumb.value, list: Some(&own.list), moves: vec![own.list.clone()] };
        let step = self.takes(step, takes);
        if last {
            return step.flex_none().font_weight(FontWeight::SEMIBOLD).into_any_element();
        }
        let step = step.font_weight(FontWeight::MEDIUM).text_color(theme.text_muted).cursor_pointer();
        let (stop, act, on, value) = (self.stop(at), self.act.clone(), own.on_navigate.clone(), crumb.value.clone());
        let (hold, held) =
            ((self.act.clone(), on.clone(), value.clone()), self.window.use_keyed_state(at.child("held").id(), self.cx, |_, _| None::<Task<()>>));
        self.warms(stop.on(step), at, |own, share| own.bg(tint(theme.contrast, 0.08 * share)))
            .on_click(move |_, _, cx| act.send(&on, value.clone(), cx))
            // Files held over it open it
            .on_drag_move(move |event: &DragMoveEvent<Carried>, _, cx| {
                let is_over = event.bounds.contains(&event.event.position);
                if is_over == held.read(cx).is_some() {
                    return;
                }
                let (act, on, value) = hold.clone();
                held.update(cx, |held, cx| {
                    *held = is_over.then(|| {
                        cx.spawn(async move |_, cx| {
                            cx.background_executor().timer(SPRING).await;
                            cx.update(|cx| act.send(&on, value, cx));
                        })
                    });
                });
            })
            .into_any_element()
    }

    /// PaperUI's `PaperPageBar` when it's `dense`, with its `PaperBreadcrumbs`.
    pub(super) fn page_bar(&mut self, own: &PaperPageBar, at: Place) -> AnyElement {
        let theme = self.theme;
        let trail = self.trail(&own.title, &own.crumbs, &own.on_navigate, at);
        div()
            .id(at.id())
            .flex()
            .flex_none()
            .w_full()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .pl(px(t::UIGAP))
            .pr(px(t::UIGAP_HALF))
            .bg(theme.surface_sunken)
            .border_b_1()
            .border_color(theme.border)
            .child(trail)
            .children(self.nodes(&own.children, at))
            .into_any_element()
    }

    /// A title, and the way from it to where someone is.
    pub(super) fn trail(&mut self, title: &str, crumbs: &[String], on_navigate: &Action, at: Place) -> Div {
        let theme = self.theme;
        let last = crumbs.len();
        // On a phone, those between the title and the last are behind one
        let hidden = if crate::inside(self.window).size.width < px(beside::PANEL) && last > 2 { 1..last - 1 } else { 0..0 };
        let titles: Vec<_> = std::iter::once(title).chain(crumbs.iter().map(String::as_str)).map(|own| SharedString::from(own.to_string())).collect();
        let moves = Steps::of(&at.child("steps").id(), &titles, self.window, self.cx);
        let titles = titles.into_iter().enumerate().filter(|(place, _)| !hidden.contains(place));
        let steps: Vec<_> = titles
            .map(|(place, title)| {
                let title = if hidden.end > 0 && place == hidden.end { "…".into() } else { title };
                let at = at.child(place);
                let words = div().id(at.id()).min_w_0().truncate().child(title);
                let words = match place {
                    _ if place == 0 || place == last => words.font_weight(FontWeight::SEMIBOLD),
                    _ => words.font_weight(FontWeight::MEDIUM).text_color(theme.text_subtle),
                };
                let words = if place < last {
                    let (stop, act, on) = (self.stop(at), self.act.clone(), on_navigate.clone());
                    let words = stop.inside().on(words).role(Role::Button).cursor_pointer().hover(|style| style.underline());
                    words.on_click(move |_, _, cx| act.send(&on, place, cx))
                } else {
                    words
                };
                let step = div().flex().items_center().gap(px(t::UIGAP_SIXTH)).min_w_0();
                let step = if place == last && place > 0 { step.flex_none().max_w(relative(0.65)) } else { step.flex_shrink(if place == 0 { 1. } else { 2. }) };
                Steps::moved(step, moves.come[place]).when(place > 0, |own| own.child(trail_mark(theme))).child(words)
            })
            .chain(left_steps(&moves, theme))
            .collect();
        div().flex_1().min_w_0().overflow_hidden().flex().items_center().gap(px(t::UIGAP_SIXTH)).text_size(px(t::TEXT_SIZE_2)).children(steps)
    }

    pub(super) fn button_group(&mut self, own: &PaperButtonGroup, at: Place) -> AnyElement {
        let theme = self.theme;
        let (height, padding, text) = match own.size {
            ControlSize::Tiny => (t::CONTROL_SIZE_TINY, t::UIGAP_THREEFOURTHS, t::TEXT_SIZE_2),
            ControlSize::Small => (t::FIELD_SIZE_SMALL, t::UIGAP, t::TEXT_SIZE_2),
            ControlSize::Medium => (t::FIELD_SIZE_MEDIUM, t::UIGAP_SIXFOURTHS, t::TEXT_SIZE_2),
            ControlSize::Large => (t::FIELD_SIZE_LARGE, t::UIGAP_DOUBLE, t::TEXT_SIZE_3),
        };
        let glyph = if text == t::TEXT_SIZE_2 { t::ICON_SIZE_SMALL } else { t::ICON_SIZE_MEDIUM };
        const INSET: f32 = t::THICKEST_BORDER_WIDTH;
        let round = if own.size == ControlSize::Tiny { t::BORDER_RADIUS_HALF } else { t::CONTROL_RADIUS };
        let held = Rc::new(Cell::new(None));
        let mut buttons = Vec::new();
        for (place, node) in own.children.iter().enumerate() {
            let Node::PaperButton(button) = node else { continue };
            let at = at.child(place);
            let words: String = button.children.iter().filter_map(|node| if let Node::Text(text) = node { Some(text.as_str()) } else { None }).collect();
            let (act, on, pressed) = (self.act.clone(), button.on_click.clone(), button.pressed == Some(true));
            let to = f32::from(u8::from(pressed));
            let ink = toward(at.child("ink").id(), to, to, t::SHORT_TRANSITION, EASE, self.window, self.cx);
            let ink = ink.max(self.view.touch.over(&at.id(), self.window));
            let children = button.children.iter().enumerate().map(|(place, node)| match node {
                Node::PaperIcon(own) => self.icon(own, glyph, at.child(place)),
                node => self.node(node, at.child(place)),
            });
            let children: Vec<_> = children.collect();
            let noted = held.clone();
            let own = div()
                .id(at.id())
                .role(Role::Button)
                .aria_label(if words.is_empty() { button.title.clone() } else { words })
                .aria_toggled(if pressed { Toggled::True } else { Toggled::False })
                .relative()
                .flex()
                .items_center()
                .justify_center()
                .gap(px(t::UIGAP_HALF))
                .h_full()
                // The words stand as far up as the knob under them
                .pb(px(t::THICK_BORDER_WIDTH))
                .px(px(padding))
                .rounded(px(round - INSET))
                .font_family(FONT_ROUNDED)
                .font_weight(FontWeight::MEDIUM)
                .text_size(px(text))
                .text_color(mix(theme.text, ink, theme.text_subtle))
                .whitespace_nowrap()
                .cursor_pointer()
                .when(pressed, |own| own.child(canvas(move |bounds, _, _| noted.set(Some(bounds)), |_, _, _, _| {}).absolute().inset_0()))
                .when(self.hints && !button.title.is_empty(), |own| own.tooltip(hint(&button.title)))
                .children(children);
            let own = self.stop(at).on(own);
            let own = self.view.touch.follow(own, &at.id(), 1., self.window);
            buttons.push(own.on_click(move |_, _, cx| act.send(&on, Value::Null, cx)));
        }
        div()
            .id(at.id())
            .role(Role::Group)
            .aria_label(own.label.clone())
            .relative()
            .flex()
            .flex_none()
            .h(px(height))
            .p(px(INSET))
            .rounded(px(round))
            .bg(theme.surface_inset)
            .child(div().absolute().inset_0().rounded(px(round)).border_1().border_color(theme.border))
            .child(knob(at.child("knob"), held, round - INSET, theme))
            .children(buttons)
            .into_any_element()
    }
}

/// What lies under the pressed one of a few buttons, which was `held` before this is painted. Like a toggle's it slides, lies flat
/// as it does, and rises again once it's there.
fn knob(at: Place, held: Rc<Cell<Option<Bounds<Pixels>>>>, round: f32, theme: Theme) -> impl IntoElement {
    let (id, flat) = (at.id(), at.child("flat").id());
    let paint = move |track: Bounds<Pixels>, (), window: &mut Window, cx: &mut App| {
        let Some(own) = held.get() else { return };
        let mut goes = |side: &'static str, to: Pixels| {
            let to = f32::from(to);
            px(toward((id.clone(), side), to, to, SLIDES, t::EASE_SLIDE, window, cx))
        };
        let (left, width) = (goes("left", own.left() - track.left()), goes("width", own.size.width));
        let slides = left != own.left() - track.left() || width != own.size.width;
        let to = f32::from(u8::from(slides));
        let flat = toward(flat, to, to, t::SHORT_TRANSITION, EASE, window, cx);
        let (depth, down) = (px(t::THICK_BORDER_WIDTH), window.pixel_snap(px(t::THICK_BORDER_WIDTH * flat)));
        let corner = point(window.pixel_snap(track.left() + left), own.top());
        let face = Bounds::new(corner, size(window.pixel_snap(width), own.size.height - depth));
        window.paint_quad(fill(face + point(px(0.), depth), theme.border_strong).corner_radii(px(round)));
        let face = quad(face + point(px(0.), down), px(round), theme.surface_raised, px(t::BORDER_WIDTH), theme.border_strong, BorderStyle::Solid);
        window.paint_quad(face);
    };
    canvas(|_, _, _| {}, paint).absolute().inset_0()
}

/// What's between two steps of a trail.
pub fn trail_mark(theme: Theme) -> Div {
    icon("chevron_right", t::ICON_SIZE_SMALL).text_color(theme.text_faint)
}

/// The steps of a trail that were left, while they fade.
pub fn left_steps(moves: &Steps, theme: Theme) -> impl Iterator<Item = Div> {
    let last = moves.left.len().saturating_sub(1);
    moves.left.iter().enumerate().map(move |(place, title)| {
        let words = div().min_w_0().truncate().child(title.clone());
        let words = match place == last {
            true => words.font_weight(FontWeight::SEMIBOLD),
            false => words.font_weight(FontWeight::MEDIUM).text_color(theme.text_subtle),
        };
        let step = div().flex().flex_none().items_center().gap(px(t::UIGAP_SIXTH)).child(trail_mark(theme)).child(words);
        Steps::moved(step, moves.goes)
    })
}
