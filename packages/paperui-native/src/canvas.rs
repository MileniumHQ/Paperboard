//! Home in a window: where its cells are, what's dragged over them, and how far it has risen over the launcher.
use std::{
    cell::Cell,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui::{App, Bounds, Context, Pixels, Point, ScrollHandle, Size, Task, point, px};
use paper::{Action, Node, PaperWidgetTile, WidgetAdded, WidgetMoved, WidgetRoom, WidgetSize};
use serde_json::json;

use crate::{EASE_SYMMETRIC, PaperView, is_still, view::Act};

/// It has four more cells across for each time that this much room is there.
const STEP: u32 = 4;
const CELL: f32 = 96.;
const LEAST: f32 = 48.;
const MOST: f32 = 132.;
const MOST_ACROSS: u32 = 32;
/// How much smaller it's drawn at most, where there isn't enough room.
const SMALLEST: f32 = 0.8;
/// Cells beside the widgets that the gallery doesn't cover.
const SPARE: u32 = 2;
/// A press that moves less than this isn't a drag.
const SLIP: f32 = 4.;
/// Nearer than this to an edge, dragging scrolls by that much.
const EDGE: f32 = 48.;
const SCROLLS: f32 = 16.;
/// A widget from the gallery is held by this place of it: in its middle, and this many cells down.
const HELD: f32 = 0.3;
/// How long it's waited for that what was let go is shown where it is now.
const SETTLES: Duration = Duration::from_millis(500);

const RISES: Duration = Duration::from_millis(800);
/// Each row begins this much later than the one over it.
const ROW: Duration = Duration::from_millis(150);

/// Home on its way over the launcher, or back under it.
#[derive(Clone, Copy, Default)]
pub struct Rise {
    pub is_up: bool,
    since: Option<Instant>,
    /// How far it was when it turned.
    from: f32,
}

impl Rise {
    pub fn turn(&mut self, is_up: bool, cx: &App) {
        if self.is_up != is_up {
            let from = self.share(0);
            *self = Self { is_up, since: (!is_still(cx)).then(Instant::now), from };
        }
    }

    /// How far this row is, from 0 to 1 when it's up.
    pub fn share(&self, row: u32) -> f32 {
        let to = f32::from(u8::from(self.is_up));
        let Some(since) = self.since else { return to };
        let waited = if self.is_up { since.elapsed().saturating_sub(ROW * row) } else { since.elapsed() };
        let along = (waited.as_secs_f32() / RISES.as_secs_f32()).min(1.);
        self.from + (to - self.from) * EASE_SYMMETRIC.at(along)
    }

    pub fn moves(&self, rows: u32) -> bool {
        self.since.is_some_and(|since| since.elapsed() < RISES + ROW * rows)
    }
}

/// Where a widget is dragged.
pub struct Drag {
    pub key: String,
    pub is_new: bool,
    pub size: WidgetSize,
    /// Where in it it's held, in cells.
    grab: Point<f32>,
    from: Point<Pixels>,
    pub at: Point<Pixels>,
    pub moves: bool,
}

impl Drag {
    pub fn corner(&self, cell: f32) -> Point<Pixels> {
        self.at - self.grab.map(|own| px(own * cell))
    }
}

/// What the window knows of it.
#[derive(Default)]
pub struct Canvas {
    pub rise: Rise,
    /// How tall the title bar over it is.
    pub strip: f32,
    /// Someone can see it.
    pub seen: bool,
    told: Option<(Action, WidgetRoom)>,
    /// Where its cells are in the window.
    pub grid: Rc<Cell<Bounds<Pixels>>>,
    pub drag: Option<Drag>,
    pub selected: Option<String>,
    /// The widgets there were when one was added, which is chosen once it's there.
    added: Option<Vec<String>>,
    /// What the gallery last showed, for as long as it takes to leave.
    pub gallery: Vec<Node>,
    /// What was let go somewhere else, and isn't shown there yet.
    dropped: Option<(WidgetMoved, Instant)>,
    tick: Option<Task<()>>,
    pub scroll: ScrollHandle,
    /// How tall a cell is.
    pub cell: f32,
    /// What ends arranging it, while it's arranged.
    pub done: Option<Action>,
}

impl Canvas {
    /// Tells the panel how much room there is, once that's another one.
    pub fn tell(&mut self, on: &Action, across: u32, act: &Act, cx: &mut App) {
        let room = WidgetRoom { across, seen: self.seen, peeks: !self.rise.is_up, ..Default::default() };
        if self.told.as_ref().is_none_or(|(_, told)| *told != room) {
            self.told = Some((on.clone(), room.clone()));
            act.send(on, json!(room), cx);
        }
    }

    pub fn hold(&mut self, tile: &PaperWidgetTile, at: Point<Pixels>, cell: f32) {
        let corner = self.grid.get().origin + point(px(tile.x as f32 * cell), px(tile.y as f32 * cell));
        let grab = (at - corner).map(|own| f32::from(own) / cell);
        self.drag = Some(Drag { key: tile.key.clone(), is_new: false, size: tile.size, grab, from: at, at, moves: false });
    }

    pub fn hold_new(&mut self, key: String, size: WidgetSize, at: Point<Pixels>) {
        self.drag = Some(Drag { key, is_new: true, size, grab: point(size.w as f32 / 2., HELD), from: at, at, moves: false });
    }

    /// Chooses what was added, now that these are there.
    pub fn settle(&mut self, tiles: &[Tile]) {
        let known = |own: &&Tile| self.added.as_ref().is_some_and(|all| !all.contains(&own.0));
        if let Some((key, ..)) = tiles.iter().find(known) {
            (self.selected, self.added) = (Some(key.clone()), None);
        }
    }

    /// Where a widget is shown, which may be known here sooner than in what the panel said.
    pub fn place_of(&self, tile: &PaperWidgetTile) -> (u32, u32) {
        let here = self.dropped.as_ref().filter(|(own, since)| own.key == tile.key && since.elapsed() < SETTLES);
        here.map_or((tile.x, tile.y), |(own, _)| (own.x, own.y))
    }
}

/// Its key, its first cell across and down, and how many of them.
pub type Tile = (String, u32, u32, WidgetSize);

/// How Home is laid out now, with its cells as large as they're drawn.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ground {
    pub cell: f32,
    /// How much smaller that is than they'd be.
    pub scale: f32,
    /// From the left of the room there is.
    pub left: f32,
    pub across: u32,
    pub rows: u32,
    /// How many across the gallery doesn't cover.
    pub seen: u32,
    tiles: Vec<Tile>,
    /// Where the gallery begins, in the window.
    pub gallery: Option<f32>,
    is_full: bool,
}

/// How many cells there are across this much room when nothing needs more.
pub fn across(width: f32) -> u32 {
    ((width / (STEP as f32 * CELL)).floor() as u32).clamp(1, MOST_ACROSS / STEP) * STEP
}

/// As many as Home holds.
const FULL: usize = 32;

impl Ground {
    /// For this much room, of which a gallery takes some from its right.
    pub fn new(room: Size<f32>, tiles: &[Tile], is_edited: bool, gallery: Option<f32>) -> Self {
        let used = tiles.iter().map(|(_, x, _, size)| x + size.w).max().unwrap_or_default();
        let down = tiles.iter().map(|(_, _, y, size)| y + size.h).max().unwrap_or_default();
        let across = across(room.width).max(used).min(MOST_ACROSS);
        let cell = (room.width / across as f32).clamp(LEAST, MOST);
        let columns = if is_edited { across } else { used.max(1) };
        let grid = columns as f32 * cell;
        let mut scale = (room.width / grid).clamp(SMALLEST, 1.);
        let mut left = ((room.width - grid * scale) / 2.).max(0.);
        let free = room.width - gallery.unwrap_or_default();
        let kept = across.min(used + SPARE) as f32 * cell;
        if gallery.is_some() && left + kept * scale > free {
            (scale, left) = (scale.min((free / kept).max(SMALLEST)), 0.);
        }
        let cell = cell * scale;
        let seen = if gallery.is_some() { (((free - left) / cell).floor() as u32).max(1) } else { across };
        let rows = (down + u32::from(is_edited)).max((room.height / cell).floor() as u32);
        Self { cell, scale, left, across: columns, rows, seen, tiles: tiles.to_vec(), gallery: None, is_full: tiles.len() >= FULL }
    }

    pub fn inset(&self) -> f32 {
        (self.cell / self.scale * 0.06).round() * self.scale
    }

    /// The cell that a widget would land on, and whether there's room for it.
    pub fn target(&self, drag: &Drag, grid: Point<Pixels>) -> Option<(u32, u32, bool)> {
        if !drag.moves || self.gallery.is_some_and(|left| f32::from(drag.at.x) >= left) {
            return None;
        }
        let corner = (drag.corner(self.cell) - grid).map(|own| f32::from(own) / self.cell);
        let (x, y) = (corner.x.round(), corner.y.round());
        let middle = corner.x + drag.size.w as f32 / 2.;
        if middle < 0. || middle >= self.across as f32 || corner.y + drag.size.h as f32 / 2. < 0. {
            return None;
        }
        let (x, y) = (x.clamp(0., self.across.saturating_sub(drag.size.w) as f32) as u32, y.max(0.) as u32);
        Some((x, y, !(drag.is_new && self.is_full) && self.has_room(&drag.key, (x, y), drag.size)))
    }

    /// For this one, beside the others.
    fn has_room(&self, key: &str, (x, y): (u32, u32), size: WidgetSize) -> bool {
        let is_beside = |left: u32, top: u32, own: WidgetSize| x + size.w <= left || left + own.w <= x || y + size.h <= top || top + own.h <= y;
        x + size.w <= self.across && self.tiles.iter().all(|(other, left, top, own)| other == key || is_beside(*left, *top, *own))
    }
}

impl PaperView {
    /// Whether someone can see it now.
    pub fn is_seen(&mut self, seen: bool, cx: &mut Context<Self>) {
        self.canvas.seen = seen;
        if let Some((on, room)) = self.canvas.told.clone()
            && room.seen != seen
        {
            let act = self.act();
            self.canvas.tell(&on, room.across, &act, cx);
        }
    }

    /// How tall a cell of it is.
    pub fn cell(&self) -> f32 {
        self.canvas.cell
    }

    pub fn is_arranged(&self) -> bool {
        self.canvas.done.is_some()
    }

    /// It's scrolled as far up as it goes.
    pub fn is_at_top(&self) -> bool {
        self.canvas.scroll.offset().y >= px(-1.)
    }

    /// Someone is done with arranging it. False when it wasn't arranged.
    pub fn finish(&mut self, cx: &mut Context<Self>) -> bool {
        // What's over it closes first
        if self.layered || self.canvas.drag.take().is_some() {
            cx.notify();
            return true;
        }
        let act = self.act();
        self.canvas.done.as_ref().inspect(|on| act.send(on, serde_json::Value::Null, cx)).is_some()
    }

    pub(crate) fn dragged(&mut self, to: Point<Pixels>, cx: &mut Context<Self>) {
        let scroll = self.canvas.scroll.clone();
        let Some(drag) = &mut self.canvas.drag else { return };
        drag.at = to;
        drag.moves |= (to - drag.from).magnitude() > f64::from(SLIP);
        if drag.moves {
            let (bounds, at) = (scroll.bounds(), scroll.offset());
            let by = if to.y > bounds.bottom() - px(EDGE) {
                -SCROLLS
            } else if to.y < bounds.top() + px(EDGE) {
                SCROLLS
            } else {
                0.
            };
            scroll.set_offset(point(at.x, (at.y + px(by)).clamp(-scroll.max_offset().y, px(0.))));
        }
        cx.notify();
    }

    /// It lands where it's let go, or goes back if that has no room.
    pub(crate) fn let_go(&mut self, ground: &Ground, on: &[Action; 2], cx: &mut Context<Self>) {
        let Some(drag) = self.canvas.drag.take() else { return };
        cx.notify();
        let [on_move, on_add] = on;
        if !drag.moves {
            if drag.is_new {
                self.add(&drag.key, None, ground, on_add, cx);
            } else {
                self.canvas.selected = Some(drag.key);
            }
            return;
        }
        let Some((x, y, true)) = ground.target(&drag, self.canvas.grid.get().origin) else { return };
        if drag.is_new {
            return self.add(&drag.key, Some((x, y)), ground, on_add, cx);
        }
        self.moved(WidgetMoved { key: drag.key, x, y }, on_move, cx);
    }

    pub(crate) fn add(&mut self, key: &str, at: Option<(u32, u32)>, ground: &Ground, on: &Action, cx: &mut App) {
        self.canvas.added = Some(ground.tiles.iter().map(|(key, ..)| key.clone()).collect());
        self.act().send(on, json!(WidgetAdded { key: key.into(), at, across: ground.across.min(ground.seen), page: 0 }), cx);
    }

    /// Moves a widget by a cell, when there's room.
    pub(crate) fn nudge(&mut self, tile: &PaperWidgetTile, by: (i32, i32), ground: &Ground, on: &Action, cx: &mut Context<Self>) {
        let (x, y) = self.canvas.place_of(tile);
        let (Some(x), Some(y)) = (x.checked_add_signed(by.0), y.checked_add_signed(by.1)) else { return };
        if ground.has_room(&tile.key, (x, y), tile.size) {
            self.moved(WidgetMoved { key: tile.key.clone(), x, y }, on, cx);
        }
    }

    fn moved(&mut self, moved: WidgetMoved, on: &Action, cx: &mut Context<Self>) {
        self.act().send(on, json!(moved), cx);
        self.canvas.selected = Some(moved.key.clone());
        self.canvas.dropped = Some((moved, Instant::now()));
        cx.notify();
    }

    /// Draws the time again when it's another one.
    pub(crate) fn tick(&mut self, each: Duration, cx: &mut Context<Self>) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        let left = each - Duration::from_millis((now.as_millis() % each.as_millis()) as u64);
        // The sooner of two is the one that counts, as it draws the other too
        if self.canvas.tick.is_some() && each > Duration::from_secs(1) {
            return;
        }
        self.canvas.tick = Some(cx.spawn(async move |own, cx| {
            cx.background_executor().timer(left).await;
            // quiet: the view may be gone by now
            let _ = own.update(cx, |own, cx| {
                own.canvas.tick = None;
                cx.notify();
            });
        }));
    }
}

#[cfg(test)]
mod tests {
    use gpui::size;

    use super::*;

    fn tiles(all: &[(&str, u32, u32, u32, u32)]) -> Vec<Tile> {
        all.iter().map(|(key, x, y, w, h)| ((*key).to_string(), *x, *y, WidgetSize { w: *w, h: *h })).collect()
    }

    fn ground(all: &[(&str, u32, u32, u32, u32)], is_edited: bool, gallery: Option<f32>) -> Ground {
        Ground::new(size(1052., 618.), &tiles(all), is_edited, gallery)
    }

    #[test]
    fn it_is_in_the_middle_and_makes_room_for_the_gallery() {
        let two = [("a", 0, 0, 2, 2), ("b", 2, 0, 2, 2)];
        let rests = ground(&two, false, None);
        assert_eq!((rests.across, rests.scale, rests.cell), (4, 1., 131.5));
        assert_eq!(rests.left, (1052. - 4. * 131.5) / 2.);
        // The widgets and two cells beside them are in view, a little smaller
        let edited = ground(&two, true, Some(308.));
        assert_eq!((edited.across, edited.left, edited.seen), (8, 0., 6));
        assert!((edited.scale - 744. / (6. * 131.5)).abs() < 0.001);
        // More than fits is drawn smaller, but never too small to read
        let wide = ground(&[("a", 30, 0, 2, 1)], false, None);
        assert_eq!((wide.across, wide.scale, wide.cell), (32, SMALLEST, LEAST * SMALLEST));
    }

    #[test]
    fn a_widget_lands_where_its_middle_is_over_and_there_is_room() {
        let ground = Ground { gallery: Some(700.), ..ground(&[("a", 0, 0, 2, 2), ("b", 2, 0, 2, 2)], true, None) };
        let at = |key: &str, x: f32, y: f32| {
            let at = point(px(x * ground.cell), px(y * ground.cell));
            let drag = Drag { key: key.into(), is_new: false, size: WidgetSize { w: 2, h: 2 }, grab: Point::default(), from: at, at, moves: true };
            ground.target(&drag, Point::default())
        };
        assert_eq!(at("a", 0.4, 2.6), Some((0, 3, true)));
        assert_eq!(at("a", 1.4, 0.), Some((1, 0, false)));
        // On its own place it stays, and near the edge it's moved in
        assert_eq!(at("a", -0.9, -0.9), Some((0, 0, true)));
        assert_eq!((at("a", -1.1, 0.), at("a", 6., 0.)), (None, None));
    }

    #[test]
    fn it_rises_a_row_after_the_other() {
        let mut rise = Rise { is_up: true, since: Instant::now().checked_sub(Duration::from_millis(400)), from: 0. };
        assert!(rise.share(0) > rise.share(1) && rise.share(1) > rise.share(2) && rise.share(2) > 0.);
        assert!(rise.moves(0));
        rise.since = Instant::now().checked_sub(RISES);
        assert_eq!((rise.share(0), rise.moves(0), rise.moves(1)), (1., false, true));
    }
}
