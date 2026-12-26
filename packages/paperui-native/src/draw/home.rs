//! Home: widgets in cells, and the gallery that they come from.
use std::rc::Rc;

use super::{widgets::Tiled, *};
use crate::canvas::{self, Ground, Tile};

/// Between the title bar and the widgets, where the button to arrange them is.
pub const BAND: f32 = t::CONTROL_SIZE_TINY + t::UIGAP;
/// Around the widgets.
const ROOM: f32 = t::UIGAP_DOUBLE;
const GALLERY: f32 = t::SIZE_SPLIT_SIDE;
/// How large a cell of a preview is, and how wide all of it.
const PREVIEW_CELL: f32 = 88.;
const PREVIEW: f32 = 252.;

/// What's drawn in Home knows of it: where its cells are, and what moving a widget and adding one tell the panel.
pub(super) type Home = (Rc<Ground>, [Action; 2]);

/// Four to a cell, so an empty spot shows the shape of what fits there.
fn dots(cell: f32, scale: f32, theme: Theme) -> impl IntoElement {
    let color = tint(theme.contrast, 0.22);
    let paint = move |bounds: Bounds<Pixels>, (): (), window: &mut Window, _: &mut App| {
        let (step, side) = (cell / 2., px(t::THICK_BORDER_WIDTH * 2. * scale));
        let [across, down] = [bounds.size.width, bounds.size.height].map(|own| (f32::from(own) / step).round() as u32);
        let shown = window.content_mask().bounds;
        for row in 0..down {
            let y = bounds.top() + px((row as f32 + 0.5) * step);
            if y < shown.top() - side || y > shown.bottom() + side {
                continue;
            }
            for column in 0..across {
                let at = point(bounds.left() + px((column as f32 + 0.5) * step), y) - point(side / 2., side / 2.);
                window.paint_quad(fill(Bounds::new(at, size(side, side)), color).corner_radii(side / 2.));
            }
        }
    };
    canvas(|_, _, _| {}, paint).absolute().inset_0()
}

impl Pen<'_, '_> {
    pub(super) fn widget_grid(&mut self, own: &PaperWidgetGrid, at: Place) -> AnyElement {
        let (theme, whole) = (self.theme, crate::inside(self.window).size.map(f32::from));
        let top = self.view.canvas.strip + BAND;
        let room = size(whole.width - ROOM * 2., whole.height - top - ROOM);
        self.view.canvas.tell(&own.on_room, canvas::across(room.width), &self.act, self.cx);

        let tiles: Vec<_> = own.children.iter().filter_map(|node| if let Node::PaperWidgetTile(own) = node { Some(own) } else { None }).collect();
        let place = |own: &&PaperWidgetTile| -> Tile {
            let (x, y) = self.view.canvas.place_of(own);
            (own.key.clone(), x, y, own.size)
        };
        let placed: Vec<Tile> = tiles.iter().map(place).collect();
        let covered = (!own.gallery.is_empty()).then_some(GALLERY + t::UIGAP);
        let mut ground = Ground::new(room, &placed, own.editing, covered.map(|own| own - ROOM));
        ground.gallery = covered.map(|own| whole.width - own);
        // It makes room for the gallery over a moment, and for another size of the window at once
        let id = |name: &str| at.child(name).child(room.width.to_bits()).id();
        let (base, tall) = (ground.cell / ground.scale, ground.rows as f32 * ground.cell);
        for (name, own) in [("scale", &mut ground.scale), ("left", &mut ground.left)] {
            *own = toward(id(name), *own, *own, t::MID_TRANSITION, t::EASE_SYMMETRIC, self.window, self.cx);
        }
        ground.cell = base * ground.scale;
        let ground = Rc::new(ground);
        let state = &mut self.view.canvas;
        state.settle(&placed);
        (state.cell, state.done) = (ground.cell, own.editing.then(|| own.on_done.clone()));
        if !own.editing {
            (state.drag, state.selected) = (None, None);
        }
        let on = [own.on_move.clone(), own.on_add.clone()];
        self.home = Some((ground.clone(), on.clone()));

        let mut rows: Vec<u32> = placed.iter().map(|(_, _, y, _)| *y).collect();
        rows.sort_unstable();
        rows.dedup();
        let rise = self.view.canvas.rise;
        let rises = rise.moves(rows.len() as u32);
        if rises {
            self.window.request_animation_frame();
        }
        // Only its first row is in view until then, and what others show would move for nobody
        let peeks = !rise.is_up && !rises;

        let before = (self.tabs, self.hints);
        (self.tabs, self.hints) = (self.tabs && rise.is_up, self.hints && rise.is_up);
        let mut drawn = Vec::new();
        for (tile, (key, x, y, _)) in tiles.iter().zip(&placed).filter(|(_, (_, _, y, _))| !peeks || rows.first() == Some(y)) {
            let row = rows.iter().position(|own| own == y).unwrap_or_default() as u32;
            let share = rise.share(row);
            let corner = point(*x as f32 * ground.cell, (*y as f32 + (1. - share) * row as f32) * ground.cell);
            let own = self.widget_tile(tile, corner, &own.on_remove, own.editing, at.child(key));
            drawn.push(own.when(row > 0, |own| own.opacity(share)));
        }

        let measured = self.view.canvas.grid.clone();
        let (view, is_held, of) = (self.cx.weak_entity(), self.view.canvas.drag.is_some(), ground.clone());
        let follows = canvas(
            move |bounds, _, _| measured.set(bounds),
            move |_, (), window, _| {
                if !is_held {
                    return;
                }
                let ends = view.clone();
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                    if phase.bubble() {
                        // quiet: the window is closing
                        let _ = view.update(cx, |own, cx| own.dragged(event.position, cx));
                    }
                });
                window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                    if phase.bubble() {
                        // quiet: the window is closing
                        let _ = ends.update(cx, |own, cx| own.let_go(&of, &on, cx));
                    }
                });
            },
        );
        let grid = self.view.canvas.grid.get().origin;
        let lands = self.view.canvas.drag.as_ref().and_then(|drag| Some((ground.target(drag, grid)?, drag.size)));
        let lands = lands.map(|((x, y, is_free), size)| {
            let mut glide = |name: &str, to: f32, time| toward(at.child(name).id(), to, to, time, t::EASE_STANDARD, self.window, self.cx);
            let [x, y] = [("across", x), ("down", y)].map(|(name, to)| glide(name, to as f32, t::SHORT_TRANSITION) * ground.cell);
            let free = glide("free", f32::from(u8::from(is_free)), t::TINY_TRANSITION);
            let shape = self.cells(point(x, y), size, &ground).border(px(t::THICKEST_BORDER_WIDTH));
            let inside = tint(mix(theme.primary, free, theme.danger), 0.25 + 0.15 * free);
            shape.border_color(mix(theme.primary_deep, free, theme.danger_deep)).bg(inside)
        });
        let stage = div()
            .relative()
            .flex_none()
            .ml(px(ground.left))
            .w(px(ground.across as f32 * ground.cell))
            .h(px(tall))
            .when(own.editing, |own| own.child(dots(ground.cell, ground.scale, theme)))
            .child(follows.absolute().inset_0())
            .children(drawn)
            .children(lands);
        let scroll = self.view.canvas.scroll.clone();
        let scroller = div().id(at.child("scroll").id()).absolute().inset_0().px(px(ROOM)).pt(px(top)).pb(px(ROOM)).track_scroll(&scroll);
        let scroller = if rise.is_up { scroller.overflow_scroll() } else { scroller.overflow_hidden() };

        let bar = rise.is_up.then(|| bar(Scrolled::Part(scroll), Axis::Vertical, at.child("bar").id(), self.window, self.cx).1);

        let shows = f32::from(u8::from(rise.is_up));
        let shows = toward(at.child("shows").id(), shows, shows, t::SHORT_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        // Settings leaves its place first
        let shows = shows * ((rise.share(0) - 0.7) / 0.3).clamp(0., 1.);
        let edit = (!own.editing && !own.on_edit.is_none() && shows > 0.).then(|| {
            let children = nodes![PaperIcon { symbol: "edit".into(), ..Default::default() }, self.view.say("home.edit")];
            let button =
                PaperButton { size: ControlSize::Tiny, variant: PaperButtonVariant::Text, on_click: own.on_edit.clone(), children, ..Default::default() };
            let button = self.button(&button, at.child("edit"));
            div().absolute().top(px(self.view.canvas.strip)).right(px(ROOM)).opacity(shows).child(button)
        });
        let center = (!own.center.is_empty()).then(|| {
            let middle = div().absolute().inset_0().flex().items_center().justify_center().p(px(ROOM));
            middle.children(self.nodes(&own.center, at.child("center")))
        });
        let note = (!own.note.is_empty()).then(|| {
            let sheet = div().absolute().left(px(t::UIGAP)).bottom(px(t::UIGAP)).w(px(t::SIZE_MENU_MAX)).rounded(px(t::BORDER_RADIUS)).occlude();
            sheet.bg(theme.surface_raised).shadow(vec![element_shadow()]).children(self.nodes(&own.note, at.child("note")))
        });
        let (is_open, time) = if own.gallery.is_empty() { (0., t::SHORT_TRANSITION) } else { (1., t::MID_TRANSITION) };
        let slid = toward(at.child("slid").id(), 0., is_open, time, t::EASE_EMPHASIZED, self.window, self.cx);
        if is_open > 0. || slid <= 0. {
            self.view.canvas.gallery.clone_from(&own.gallery);
        }
        let gallery = self.view.canvas.gallery.clone();
        let gallery = gallery.iter().filter_map(|node| if let Node::PaperWidgetGallery(own) = node { Some(own) } else { None });
        let gallery: Vec<_> = gallery.map(|gallery| self.widget_gallery(gallery, &own.on_done, slid, at.child("gallery"))).collect();
        (self.tabs, self.hints) = before;
        let ghost = self.ghost(own, &ground, at.child("ghost"));
        self.home = None;
        div()
            .relative()
            .size_full()
            .overflow_hidden()
            .child(scroller.child(stage).children(bar))
            .children(center)
            .children(edit)
            .children(note)
            .children(gallery)
            .children(ghost)
            .into_any_element()
    }

    /// The place of a widget.
    fn cells(&self, corner: Point<f32>, own: WidgetSize, ground: &Ground) -> Div {
        let inset = ground.inset();
        div()
            .absolute()
            .left(px(corner.x + inset))
            .top(px(corner.y + inset))
            .w(px(own.w as f32 * ground.cell - inset * 2.))
            .h(px(own.h as f32 * ground.cell - inset * 2.))
            .rounded(px(t::BORDER_RADIUS * ground.scale))
    }

    /// A widget's card with what's in it, which knows how much room it has there.
    fn widget_card(&mut self, own: WidgetSize, cell: f32, scale: f32, children: &[Node], at: Place) -> Div {
        let inset = (cell / scale * 0.06).round();
        let within = |cells: u32| cells as f32 * cell / scale - inset * 2.;
        let edge = t::BORDER_WIDTH / scale;
        let tiled = Tiled { size: size(within(own.w) - edge * 2., within(own.h) - edge * 2.), zoom: scale, ..Default::default() };
        let before = std::mem::replace(&mut self.tiled, tiled);
        let children = self.nodes(children, at);
        self.tiled = before;
        let theme = self.theme;
        let comes = toward(at.child("comes").id(), 0., 1., t::MEDIUM_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let children = div().size_full().opacity(comes).children(children);
        let card = div().w(px(within(own.w) * scale)).h(px(within(own.h) * scale)).rounded(px(t::BORDER_RADIUS * scale)).overflow_hidden();
        card.bg(theme.surface_raised).border_1().border_color(theme.border).child(children)
    }

    fn widget_tile(&mut self, tile: &PaperWidgetTile, corner: Point<f32>, on_remove: &Action, is_edited: bool, at: Place) -> Div {
        let (theme, Some((ground, on))) = (self.theme, self.home.clone()) else { return div() };
        let before = (self.tabs, self.hints);
        if is_edited {
            (self.tabs, self.hints) = (false, false);
        }
        let card = self.widget_card(tile.size, ground.cell, ground.scale, &tile.children, at.child("card"));
        (self.tabs, self.hints) = before;
        let place = self.cells(corner, tile.size, &ground).child(card);
        if !is_edited {
            return place;
        }
        let state = &self.view.canvas;
        let is_selected = state.selected.as_ref() == Some(&tile.key);
        let is_lifted = state.drag.as_ref().is_some_and(|drag| drag.moves && drag.key == tile.key);
        let round = px(t::BORDER_RADIUS * ground.scale);
        let (view, held, cell) = (self.cx.weak_entity(), tile.clone(), ground.cell);
        let (keys, own, remove, act) = (view.clone(), tile.clone(), on_remove.clone(), self.act.clone());
        let label = self.say_of("home.movable", &[("name", &tile.label), ("size", &format!("{}×{}", tile.size.w, tile.size.h))]);
        let stop = self.stop(at.child("cover"));
        let cover = div()
            .id(at.child("cover").id())
            .role(Role::Button)
            .aria_label(label)
            .absolute()
            .inset_0()
            .rounded(round)
            .bg(tint(theme.surface_raised, 0.15))
            .cursor(if is_lifted { CursorStyle::ClosedHand } else { CursorStyle::OpenHand })
            .occlude()
            .map(|own| stop.on(own))
            .on_mouse_down(MouseButton::Left, move |event, _, cx| {
                // quiet: the window is closing
                let _ = view.update(cx, |view, cx| {
                    view.canvas.hold(&held, event.position, cell);
                    cx.notify();
                });
            })
            .on_key_down(move |event, _, cx| {
                let by = match event.keystroke.key.as_str() {
                    "left" => (-1, 0),
                    "right" => (1, 0),
                    "up" => (0, -1),
                    "down" => (0, 1),
                    "delete" | "backspace" => {
                        act.send(&remove, own.key.clone(), cx);
                        return cx.stop_propagation();
                    }
                    _ => return,
                };
                // quiet: the window is closing
                let _ = keys.update(cx, |view, cx| view.nudge(&own, by, &ground, &on[0], cx));
                cx.stop_propagation();
            });
        let (act, on, key) = (self.act.clone(), on_remove.clone(), tile.key.clone());
        let (side, stop) = (t::CONTROL_SIZE_TINY, self.stop(at.child("remove")));
        let badge = div()
            .id(at.child("remove").id())
            .role(Role::Button)
            .aria_label(self.say_of("home.remove", &[("name", &tile.label)]))
            .absolute()
            .top(px(side / -2.5))
            .left(px(side / -2.5))
            .size(px(side))
            .flex()
            .items_center()
            .justify_center()
            .rounded_full()
            .bg(theme.surface_raised)
            .text_color(theme.text)
            .shadow(vec![element_shadow()])
            .cursor_pointer()
            .occlude()
            .map(|own| stop.on(own))
            .map(|own| {
                self.view.touch.warms(own, at.child("remove").id(), self.window, |own, share| own.bg(mix(theme.contrast, 0.08 * share, theme.surface_raised)))
            })
            .child(icon("remove", t::ICON_SIZE_SMALL))
            .on_click(move |_, _, cx| act.send(&on, key.clone(), cx));
        let out = px(-t::THICK_BORDER_WIDTH * 2.);
        let ring = is_selected.then(|| {
            let ring = div().absolute().inset(out).rounded(round - out).border(px(t::THICK_BORDER_WIDTH));
            ring.border_color(theme.primary)
        });
        place.children(ring).child(cover).child(badge).when(is_lifted, |own| own.opacity(t::OPACITY_FAINT))
    }

    /// What's dragged, under the pointer.
    fn ghost(&mut self, own: &PaperWidgetGrid, ground: &Ground, at: Place) -> Option<AnyElement> {
        let theme = self.theme;
        let drag = self.view.canvas.drag.as_ref().filter(|drag| drag.moves)?;
        let mut found = None;
        let root: Node = own.clone().into();
        root.each(&mut |node| match node {
            Node::PaperWidgetTile(own) if !drag.is_new && own.key == drag.key => found = Some((own.size, own.children.clone())),
            Node::PaperWidgetPreview(own) if drag.is_new && own.key == drag.key => found = Some((own.size, own.children.clone())),
            _ => {}
        });
        let corner = drag.corner(ground.cell) - self.view.canvas.scroll.bounds().origin + point(px(ground.inset()), px(ground.inset()));
        let (of, children) = found?;
        (self.tabs, self.hints) = (false, false);
        let card = self.widget_card(of, ground.cell, ground.scale, &children, at).border_color(theme.primary);
        let card = card.shadow(vec![heavy_shadow()]);
        Some(div().absolute().left(corner.x).top(corner.y).child(card).into_any_element())
    }

    fn widget_gallery(&mut self, own: &PaperWidgetGallery, on_done: &Action, slid: f32, at: Place) -> AnyElement {
        let theme = self.theme;
        let button = |variant, on: &Action, children| PaperButton { size: ControlSize::Small, variant, on_click: on.clone(), children, ..Default::default() };
        let back = (!own.on_back.is_none()).then(|| {
            let children = nodes![PaperIcon { symbol: "arrow_back".into(), ..Default::default() }];
            let button = PaperButton { icon: true, title: self.view.say("home.back"), ..button(PaperButtonVariant::Text, &own.on_back, children) };
            self.button(&button, at.child("back"))
        });
        let done = self.button(&button(PaperButtonVariant::Primary, on_done, nodes![self.view.say("home.done")]), at.child("done"));
        let words = [(PaperTextPreset::Heading, &own.title), (PaperTextPreset::Hint, &own.hint)];
        let words = words.map(|(preset, words)| div().truncate().child(self.text(&PaperText { preset, children: words.clone(), ..Default::default() })));
        let header = div().flex().flex_none().items_center().gap(px(t::UIGAP_HALF)).py(px(t::UIGAP_THREEFOURTHS)).px(px(t::UIGAP));
        let header = header.border_b_1().border_color(theme.border).children(back);
        // Each place in it is scrolled on its own
        let inside = at.child(&own.title);
        let scroll = self.scroll(inside);
        let children = self.within(Some(&scroll), |pen| pen.nodes(&own.children, inside));
        div()
            .id(at.id())
            .role(Role::Complementary)
            .aria_label(self.view.say("home.gallery"))
            .absolute()
            .top(px(self.view.canvas.strip))
            .right(px(t::UIGAP - (1. - slid) * (GALLERY + t::UIGAP)))
            .bottom(px(t::UIGAP))
            .w(px(GALLERY))
            .flex()
            .flex_col()
            .overflow_hidden()
            .occlude()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .shadow(vec![element_shadow()])
            .child(header.child(div().flex_1().min_w_0().flex().flex_col().children(words)).child(done))
            .child(self.rolls(div().id(inside.id()).flex_1().min_h_0().children(children), Axis::Vertical, &scroll, inside))
            .into_any_element()
    }

    pub(super) fn widget_preview(&mut self, own: &PaperWidgetPreview, at: Place) -> AnyElement {
        let theme = self.theme;
        let Some((ground, on)) = self.home.clone() else { return Empty.into_any_element() };
        let cell = PREVIEW_CELL.min(PREVIEW / own.most.w.max(1) as f32);
        let scale = cell / (ground.cell / ground.scale);
        let before = (self.tabs, self.hints);
        (self.tabs, self.hints) = (false, false);
        let card = self.widget_card(own.size, cell, scale, &own.children, at.child("card"));
        (self.tabs, self.hints) = before;
        let stop = self.stop(at);
        let (view, adds) = (self.cx.weak_entity(), self.cx.weak_entity());
        let (key, size, added) = (own.key.clone(), own.size, own.key.clone());
        let held = div()
            .id(at.id())
            .role(Role::Button)
            .aria_label(own.label.clone())
            .relative()
            .rounded(px(t::BORDER_RADIUS * scale))
            .child(card)
            // Nothing in it takes the pointer
            .child(div().absolute().inset_0().occlude().when(!own.disabled, |own| {
                own.cursor(CursorStyle::OpenHand).on_mouse_down(MouseButton::Left, move |event, _, cx| {
                    // quiet: the window is closing
                    let _ = view.update(cx, |view, cx| {
                        view.canvas.hold_new(key.clone(), size, event.position);
                        cx.notify();
                    });
                })
            }))
            .map(|held| if own.disabled { held.opacity(t::OPACITY_DIM).cursor_not_allowed() } else { stop.on(held) })
            .when(!own.disabled, |own| {
                own.on_key_down(move |event, _, cx| {
                    if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                        // quiet: the window is closing
                        let _ = adds.update(cx, |view, cx| view.add(&added, None, &ground, &on[1], cx));
                        cx.stop_propagation();
                    }
                })
            });
        let [wide, tall] = [own.most.w, own.most.h].map(|own| px(own as f32 * cell));
        let patch = div().relative().w(wide).h(tall).flex().items_center().justify_center().child(dots(cell, 1., theme)).child(held);
        let stage = div().flex().items_center().justify_center().p(px(t::UIGAP_HALF)).rounded(px(t::BORDER_RADIUS_HALF));
        stage.bg(theme.surface_sunken).child(patch).into_any_element()
    }
}
