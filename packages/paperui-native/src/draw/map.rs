//! Something large from above, with who's where in it.
use std::rc::Rc;

use super::*;
use crate::map::{AreaMap, Does};

/// How large a marker is: at scale 1, and at least and at most.
const MARKER: f32 = 22.;
const LEAST: f32 = 18.;
const MOST: f32 = 30.;
const OUTLINE: f32 = 2.;
/// How wide the field for a number is, when there's room.
const FIELD: f32 = 224.;

impl Pen<'_, '_> {
    pub(super) fn map(&mut self, own: &PaperMap, at: Place) -> AnyElement {
        self.seen.insert(at.id());
        let theme = self.theme;
        let map = match self.view.maps.get(&at.id()) {
            Some(map) => map.clone(),
            None => {
                let (lang, send, fetches) = (self.view.lang(), self.view.says.clone(), self.view.fetches.clone());
                let map = self.cx.new(|_| AreaMap::new(lang, send, fetches));
                self.cx.observe(&map, |_, _, cx| cx.notify()).detach();
                self.view.maps.insert(at.id(), map.clone());
                map
            }
        };
        let device = self.window.scale_factor();
        let seen = map.update(self.cx, |map, cx| map.look(own, device, cx));
        let room = map.read(self.cx).room.clone();
        let (knows, drags, is_held) = (map.clone(), map.clone(), map.read(self.cx).is_held());
        let tiles = canvas(
            move |bounds, _, cx| {
                if room.replace(bounds).size != bounds.size {
                    cx.defer(move |cx| knows.update(cx, |_, cx| cx.notify()));
                }
            },
            move |bounds, (), window, _| {
                for tile in &seen {
                    let whole = Bounds::new(bounds.origin + tile.at.origin, tile.at.size);
                    tile.picture.paint(whole, whole, Corners::default(), window);
                }
                if is_held {
                    // It goes on outside of the map
                    let ends = drags.clone();
                    window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                        if phase.bubble() {
                            drags.update(cx, |map, cx| map.drag(event, cx));
                        }
                    });
                    window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                        if phase.bubble() {
                            ends.update(cx, |map, cx| map.let_go(cx));
                        }
                    });
                }
            },
        );
        let markers: Vec<_> =
            own.markers.iter().map(|marker| self.marker(marker, map.read(self.cx).spot(marker.x, marker.y), map.read(self.cx).scale())).collect();
        let controls = self.map_controls(own, &map, at);
        let notes = self.nodes(&own.notes, at.child("notes"));
        let notes = own.notes.iter().zip(notes).map(|(node, drawn)| {
            let behind = matches!(node, Node::PaperError(_)).then_some(theme.surface_raised);
            div().occlude().when_some(behind, |own, color| own.rounded(px(t::BORDER_RADIUS)).bg(color)).child(drawn)
        });
        let notes =
            div().absolute().bottom(px(t::UIGAP)).left(px(t::UIGAP)).flex().flex_col().gap(px(t::UIGAP_HALF)).max_w(px(t::SIZE_PANEL_SMALL)).children(notes);
        let empty = (!own.empty.is_empty()).then(|| {
            let within = div().absolute().inset_0().flex().items_center().justify_center().p(px(t::UIGAP)).text_center();
            within.children(self.nodes(&own.empty, at.child("empty")))
        });

        let (holds, points, leaves, scrolls, pinches) = (map.clone(), map.clone(), map.clone(), map.clone(), map);
        div()
            .id(at.id())
            .relative()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .bg(theme.surface_inset)
            .cursor(if is_held { CursorStyle::ClosedHand } else { CursorStyle::OpenHand })
            .on_mouse_down(MouseButton::Left, move |event, _, cx| holds.update(cx, |map, cx| map.hold(event.position, cx)))
            .on_mouse_move(move |event, _, cx| {
                points.update(cx, |map, cx| {
                    if !map.is_held() {
                        map.point_at(Some(event.position), cx);
                    }
                });
            })
            .on_hover(move |is_over, _, cx| {
                if !is_over {
                    leaves.update(cx, |map, cx| map.point_at(None, cx));
                }
            })
            .on_scroll(move |event, _, cx| scrolls.update(cx, |map, cx| map.scrolled(event, cx)))
            .on_pinch(move |event, _, cx| pinches.update(cx, |map, cx| map.pinched(event, cx)))
            .child(div().absolute().inset_0().child(tiles.size_full()))
            .children(markers)
            .children(empty)
            .child(controls)
            .child(notes)
            .into_any_element()
    }

    /// A head or a dot with a name beside it.
    fn marker(&mut self, marker: &MapMarker, at: Point<Pixels>, scale: f32) -> Div {
        let theme = self.theme;
        let side = (MARKER * scale).clamp(LEAST, MOST);
        let head = self.view.picture_of(&marker.src, self.cx);
        // The outline is half inside, and half around it
        let wide = if head.is_some() { side } else { side / 3. * 2. } + OUTLINE;
        let edge = div().absolute().inset_0().border(px(OUTLINE)).border_color(theme.on_color);
        let shape = div().absolute().left(at.x - px(wide / 2.)).top(at.y - px(wide / 2.)).size(px(wide));
        let shape = match head {
            Some(head) => shape.p(px(OUTLINE / 2.)).child(head.cover(Corners::default())).child(edge),
            None => shape.rounded_full().bg(theme.danger).child(edge.rounded_full()),
        };
        let words = t::TEXT_SIZE_1;
        let label = div()
            .absolute()
            .left(at.x + px(side / 2. + words / 3.))
            .top(at.y - px(words * 0.75))
            .h(px(words * 1.5))
            .px(px(words / 3.))
            .flex()
            .items_center()
            .whitespace_nowrap()
            .text_size(px(words))
            .font_weight(FontWeight(t::WEIGHT_SEMIBOLD))
            .text_color(theme.on_color)
            .bg(theme.scrim)
            .child(SharedString::from(&marker.name));
        div().child(shape).child(label)
    }

    /// The panel's own at the left, and beside them where it's looked at, with two fields to go elsewhere.
    fn map_controls(&mut self, own: &PaperMap, map: &Entity<AreaMap>, at: Place) -> Div {
        let theme = self.theme;
        let tools = div().flex().flex_wrap().items_center().gap(px(t::UIGAP_HALF)).children(self.nodes(&own.tools, at.child("tools")));
        let state = map.read(self.cx);
        // To the nearest whole number, and halves up
        let Point { x, y } = state.place().map(|own| (own + 0.5).floor() as i64);
        let (going, typed) = (state.going(), state.typed.clone());
        let wrong = [0, 1].map(|axis| if state.is_wrong(axis) { self.view.say("map.numbersOnly") } else { String::new() });
        let told = map.clone();
        let tells = view::Act(Rc::new(move |out, cx| {
            let told = told.clone();
            cx.defer(move |cx| told.update(cx, |map, cx| map.on_own(out, cx)));
        }));
        let act = std::mem::replace(&mut self.act, tells);
        let fields: Vec<_> = (0..)
            .zip(typed.into_iter().zip(wrong))
            .map(|(axis, (value, error))| {
                let placeholder = own.axes[axis].clone();
                let (on_input, on_submit) = (Action::new(Does::Type(axis)), Action::new(Does::Go));
                let field = PaperInput { placeholder, value, error, full_width: true, on_input, on_submit, ..Default::default() };
                div().w(px(FIELD)).flex_shrink(1.).min_w_0().child(self.input(&field, at.child(("field", axis))))
            })
            .collect();
        let go = PaperButton { size: ControlSize::Tiny, on_click: Action::new(Does::Go), children: nodes![self.view.say("map.go")], ..Default::default() };
        let go = self.button(&go, at.child("go"));
        self.act = act;
        let symbol = |name: &'static str| icon(name, t::ICON_SIZE_SMALL);
        let words = |words: String| div().flex_none().text_size(px(t::TEXT_SIZE_2)).text_color(theme.text_subtle).child(words);
        let coords = div()
            .flex()
            .items_center()
            .min_w_0()
            .max_w_full()
            .gap(px(t::UIGAP_ONEFOURTH))
            .p(px(t::UIGAP_HALF))
            .rounded(px(t::BORDER_RADIUS))
            .border(px(t::BORDER_WIDTH))
            .border_color(theme.border)
            // What a browser blurs behind it, this can't
            .bg(tint(theme.surface_raised, 0.72))
            .child(symbol("my_location"))
            .child(words(format!("{x}, {y}")))
            .when(going > 0, |own| own.child(symbol("hourglass_top")).child(words(going.to_string())))
            .children(fields)
            .child(go);
        div()
            .absolute()
            .top(px(t::UIGAP))
            .left(px(t::UIGAP))
            .right(px(t::UIGAP))
            .flex()
            .flex_wrap()
            .items_start()
            .justify_between()
            .gap(px(t::UIGAP_HALF))
            .child(tools.occlude())
            .child(coords.occlude())
    }
}
