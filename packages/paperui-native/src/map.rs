//! Where a map is looked at from, and its square pictures, which come from the panel a few at a time.
use std::{
    cell::Cell,
    collections::HashMap,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui::*;
use paper::{MapPlace, MapTile, PaperMap, Toast, ToastVariant, ViewMessage};
use serde::{Deserialize, Serialize};

use crate::{Out, Picture, WORDS, files::Fetches, scroll::turned, view::Send};

const LEAST: f64 = 0.05;
const MOST: f64 = 3.;
/// What a notch of the wheel does, which counts as this many lines.
const STEP: f64 = 1.2;
/// Scrolling this far without a wheel makes it `e` to this larger.
const FAR: f64 = 0.004;
/// How much of the room it fills when it's shown as a whole.
const FILLS: f64 = 0.8;
/// How many pictures are asked for at once, as more would only wait for each other.
const AT_ONCE: usize = 2;
/// How many are kept once some aren't in view.
const KEPT: usize = 256;
/// When one that couldn't be had is tried again.
const AGAIN: Duration = Duration::from_secs(30);

/// What the controls over it do.
#[derive(Serialize, Deserialize)]
pub enum Does {
    /// Something is typed for this axis.
    Type(usize),
    Go,
}

type Key = (i32, i32);

struct Tile {
    version: u64,
    picture: Picture,
    /// It has been made smaller, so it isn't sharp when it's looked at from nearer.
    less: bool,
}

/// One that's in view, and where that is in the room.
pub struct Seen {
    pub at: Bounds<Pixels>,
    pub picture: Picture,
}

pub struct AreaMap {
    lang: SharedString,
    send: Send,
    fetches: Fetches,
    file: String,
    /// A place of it times `scale` and moved by `by` is where that is in the room.
    scale: f64,
    by: Point<f64>,
    pub room: Rc<Cell<Bounds<Pixels>>>,
    /// It has been shown as a whole.
    fits: bool,
    /// The last place it was told to go to.
    went: Option<u32>,
    tiles: HashMap<Key, Tile>,
    going: HashMap<Key, Task<()>>,
    /// Which version of it couldn't be had, and when.
    failed: HashMap<Key, (u64, Instant)>,
    /// Where the pointer was when it last dragged this.
    held: Option<Point<Pixels>>,
    /// Where it is, over this.
    pointed: Option<Point<Pixels>>,
    pub typed: [String; 2],
}

/// What's typed as a number, which nothing isn't.
fn number(typed: &str) -> Option<f64> {
    typed.trim().parse().ok().filter(|own: &f64| own.is_finite())
}

fn float(of: Pixels) -> f64 {
    f64::from(f32::from(of))
}

impl AreaMap {
    pub fn new(lang: SharedString, send: Send, fetches: Fetches) -> Self {
        Self {
            lang,
            send,
            fetches,
            file: String::new(),
            scale: 1.,
            by: Point::default(),
            room: Rc::default(),
            fits: false,
            went: None,
            tiles: HashMap::new(),
            going: HashMap::new(),
            failed: HashMap::new(),
            held: None,
            pointed: None,
            typed: Default::default(),
        }
    }

    /// Goes where it's told to, asks for what's missing, and says what's in view.
    pub fn look(&mut self, own: &PaperMap, device: f32, cx: &mut Context<Self>) -> Vec<Seen> {
        if self.file != own.file {
            self.file.clone_from(&own.file);
            self.tiles.clear();
            self.going.clear();
            self.failed.clear();
            self.fits = false;
        }
        let (room, side) = (self.room.get().size, f64::from(own.side));
        let (width, height) = (float(room.width), float(room.height));
        // The first time, it isn't known how much room there is until it's drawn
        if width <= 0. || height <= 0. || side <= 0. || own.file.is_empty() {
            return Vec::new();
        }
        if !std::mem::replace(&mut self.fits, true) {
            let [left, top, right, bottom] = own.whole.map(f64::from);
            self.scale = ((width / (right - left)).min(height / (bottom - top)) * FILLS).clamp(LEAST, MOST);
            self.centre(point((left + right) / 2., (top + bottom) / 2.));
        }
        if let Some(MapPlace { number, x, y }) = own.goes
            && self.went.replace(number) != Some(number)
        {
            self.centre(point(x.into(), y.into()));
        }

        // Its edges are at whole pixels, so that nothing shows between two
        let device = f64::from(device);
        let edge = |at: i32, by: f64| px((((f64::from(at) * side * self.scale + by) * device).round() / device) as f32);
        let mut seen: Vec<(MapTile, Bounds<Pixels>)> = Vec::new();
        for tile in &own.tiles {
            let (column, row, _) = *tile;
            let [left, right] = [column, column + 1].map(|at| edge(at, self.by.x));
            let [top, bottom] = [row, row + 1].map(|at| edge(at, self.by.y));
            if right > px(0.) && bottom > px(0.) && left < room.width && top < room.height {
                seen.push((*tile, Bounds::from_corners(point(left, top), point(right, bottom))));
            }
        }
        let middle = point(room.width / 2., room.height / 2.);
        seen.sort_by(|(_, a), (_, b)| (a.center() - middle).magnitude().total_cmp(&(b.center() - middle).magnitude()));
        let wide = px((side * self.scale * device) as f32);
        self.ask(&seen, wide, cx);
        if self.tiles.len() > KEPT.max(seen.len()) {
            let near: Vec<Key> = seen.iter().map(|((column, row, _), _)| (*column, *row)).collect();
            self.tiles.retain(|key, _| near.contains(key));
        }
        let here = |((column, row, _), at): (MapTile, _)| self.tiles.get(&(column, row)).map(|own| Seen { at, picture: own.picture.clone() });
        seen.into_iter().filter_map(here).collect()
    }

    /// Those in view that aren't here, or only smaller than they're drawn.
    fn ask(&mut self, seen: &[(MapTile, Bounds<Pixels>)], wide: Pixels, cx: &mut Context<Self>) {
        for ((column, row, version), _) in seen {
            let key = (*column, *row);
            if self.going.len() >= AT_ONCE {
                return;
            }
            let is_here = self.tiles.get(&key).is_some_and(|own| own.version == *version && !(own.less && own.picture.size().width < wide));
            let waits = self.failed.get(&key).is_some_and(|(failed, at)| failed == version && at.elapsed() < AGAIN);
            if is_here || waits || self.going.contains_key(&key) {
                continue;
            }
            let version = *version;
            let (got, reads) = (self.fetches.whole(format!("{}/{column}.{row}/{version}", self.file), None, cx), cx.background_executor().clone());
            let going = cx.spawn(async move |own, cx| {
                let made = match got.await {
                    Ok(file) => reads.spawn(async move { Tile::read(&file, version, wide) }).await.map_err(|error| error.to_string()),
                    Err(why) => Err(why),
                };
                // quiet: the map may be gone by now
                let _ = own.update(cx, |own, cx| own.came(key, version, made, cx));
            });
            self.going.insert(key, going);
        }
    }

    fn came(&mut self, key: Key, version: u64, made: Result<Tile, String>, cx: &mut Context<Self>) {
        self.going.remove(&key);
        cx.notify();
        let message = match made {
            Ok(tile) => {
                self.failed.remove(&key);
                self.tiles.insert(key, tile);
                return;
            }
            Err(why) => why,
        };
        // One note is enough for all of them
        if self.failed.is_empty() {
            let title = WORDS.get(&self.lang, "map.tileFailed", &[]);
            (self.send)(Out::Toast(Toast { title, message, variant: ToastVariant::Danger, ..Default::default() }), cx);
        }
        self.failed.insert(key, (version, Instant::now()));
        cx.spawn(async move |own, cx| {
            cx.background_executor().timer(AGAIN).await;
            // quiet: the map may be gone by now
            let _ = own.update(cx, |_, cx| cx.notify());
        })
        .detach();
    }

    fn centre(&mut self, at: Point<f64>) {
        let room = self.room.get().size;
        self.by = point(float(room.width) / 2. - at.x * self.scale, float(room.height) / 2. - at.y * self.scale);
    }

    /// Makes it larger or smaller, with what's at this point staying there.
    fn zoom(&mut self, factor: f64, at: Point<Pixels>) {
        let (at, before) = (at - self.room.get().origin, self.scale);
        self.scale = (self.scale * factor).clamp(LEAST, MOST);
        let grown = self.scale / before;
        self.by = point(float(at.x) - (float(at.x) - self.by.x) * grown, float(at.y) - (float(at.y) - self.by.y) * grown);
    }

    pub fn scrolled(&mut self, event: &ScrollEvent, cx: &mut Context<Self>) {
        let factor = match turned(event, cx) {
            Some(turns) => STEP.powf(f64::from(turns)),
            None => (float(event.delta.pixel_delta(px(0.)).y) * FAR).exp(),
        };
        cx.stop_propagation();
        self.zoom(factor, event.position);
        cx.notify();
    }

    pub fn pinched(&mut self, event: &PinchEvent, cx: &mut Context<Self>) {
        self.zoom(f64::from(1. + event.delta), event.position);
        cx.notify();
    }

    pub fn hold(&mut self, at: Point<Pixels>, cx: &mut Context<Self>) {
        self.held = Some(at);
        cx.notify();
    }

    pub fn is_held(&self) -> bool {
        self.held.is_some()
    }

    /// The pointer moved while it holds this, wherever that is.
    pub fn drag(&mut self, event: &MouseMoveEvent, cx: &mut Context<Self>) {
        let Some(last) = self.held else { return };
        self.held = event.dragging().then_some(event.position);
        let by = event.position - last;
        self.by = point(self.by.x + float(by.x), self.by.y + float(by.y));
        self.pointed = Some(event.position);
        cx.notify();
    }

    pub fn let_go(&mut self, cx: &mut Context<Self>) {
        self.held = None;
        cx.notify();
    }

    pub fn point_at(&mut self, at: Option<Point<Pixels>>, cx: &mut Context<Self>) {
        self.pointed = at;
        cx.notify();
    }

    /// Where the pointer is, or else what's in the middle.
    pub fn place(&self) -> Point<f64> {
        let room = self.room.get();
        let at = self.pointed.unwrap_or_else(|| room.center()) - room.origin;
        point((float(at.x) - self.by.x) / self.scale, (float(at.y) - self.by.y) / self.scale)
    }

    /// Where a place is in the room.
    pub fn spot(&self, x: i32, y: i32) -> Point<Pixels> {
        point(px((f64::from(x) * self.scale + self.by.x) as f32), px((f64::from(y) * self.scale + self.by.y) as f32))
    }

    pub fn scale(&self) -> f32 {
        self.scale as f32
    }

    pub fn going(&self) -> usize {
        self.going.len()
    }

    pub fn is_wrong(&self, axis: usize) -> bool {
        !self.typed[axis].trim().is_empty() && number(&self.typed[axis]).is_none()
    }

    pub fn on_own(&mut self, out: Out, cx: &mut Context<Self>) {
        let Out::Say(ViewMessage::Act { on, value }) = out else { return };
        match on.read() {
            Ok(Does::Type(axis)) => self.typed[axis] = value.as_str().unwrap_or_default().into(),
            Ok(Does::Go) => {
                // Nothing isn't 0
                if let [Some(x), Some(y)] = self.typed.each_ref().map(|own| number(own)) {
                    self.centre(point(x, y));
                }
            }
            Err(error) => eprintln!("paperboard: something over a map said something else: {error}"),
        }
        cx.notify();
    }
}

impl Tile {
    /// Without what's larger than twice this, as a whole world can be in view.
    fn read(file: &[u8], version: u64, wide: Pixels) -> pictures::Result<Self> {
        let whole = Picture::read(file)?;
        let size = whole.size();
        let picture = whole.at_most(wide * 2.);
        Ok(Self { version, less: picture.size() != size, picture })
    }
}
