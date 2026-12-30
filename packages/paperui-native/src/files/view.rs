//! What a folder holds, as icons or as a list whose folders open in place, or photos. It owns choosing,
//! the keys that move through files, renaming, and dragging.
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
    time::{Duration, Instant},
};

use futures_channel::oneshot;
use gpui::{prelude::FluentBuilder, *};
use jiff::Timestamp;
use paper::{
    Action, ControlSize, FileKind, FileNamed, FileRef, FileSort, FileSortKey, FileTotal, FileViewMode, FilesPut, Node, PaperContextMenu,
    PaperContextMenuHeader, PaperContextMenuItem, PaperFileView, PaperFlex, PaperInput, ViewMessage, nodes,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    Carried, Handed, SPRING,
    fetch::Fetches,
    glyph::glyph,
    kind::{amount, extension, kind},
    listing::{By, Key, Listed, Listing},
    photos::Photos,
    preview::{Does, Leave, Preview},
    shape::{LIST_ICON, NARROW, Shape, name_height},
};
use crate::{
    Out, PaperView, Picture, WORDS,
    dates::{date, long_date},
    draw::{chevron, hint, icon},
    input::{Input, Typed},
    mix,
    motion::{Ease, risen, toward},
    scroll::{Scrolled, bar},
    tint,
    tokens::{self as t, Theme},
    view::{Act, Send},
};

/// Letters typed within this of each other find a name together.
const TYPING: Duration = Duration::from_millis(900);
/// A second click on the name of one that's chosen, this long after, renames it.
const SLOW: Duration = Duration::from_millis(550);
/// A folder that takes longer shows that it does.
const PATIENCE: Duration = Duration::from_millis(250);
/// How many small pictures are kept of files that aren't in view.
const SMALLS: usize = 300;
/// How many more photos are got than those in view, in parts of its height.
const MORE: f32 = 0.5;
/// How close to the top or bottom something dragged scrolls it.
const EDGE: f32 = 36.;
const FRAME: Duration = Duration::from_millis(16);

/// What's done with its own menu.
#[derive(Serialize, Deserialize)]
enum Own {
    Close,
    /// One of the panel's.
    Theirs(Action),
    /// Chooses what it's about too.
    Choose,
}

/// What's there when there are no files to show.
pub enum Filling {
    Files,
    Loading,
    Empty,
    Failed(String),
}

/// A box that's dragged over the files to choose them.
struct Lasso {
    from: Point<Pixels>,
    to: Point<Pixels>,
    /// What was chosen before.
    keep: HashSet<Key>,
}

struct Renaming {
    key: Key,
    input: Entity<Input>,
    _heard: [Subscription; 2],
}

/// Has all of a name shown under the pointer where it had to be cut short.
fn whole(own: Stateful<Div>, name: &str, shown: SharedString, may: bool) -> Stateful<Div> {
    let text = StyledText::new(shown.clone());
    let (layout, all) = (text.layout().clone(), hint(name));
    let tip = move |window: &mut Window, cx: &mut App| if layout.text() == *shown { cx.new(|_| Empty).into() } else { all(window, cx) };
    own.when(may, |own| own.tooltip(tip)).child(text)
}

/// A small picture of a file.
enum Small {
    #[expect(dead_code, reason = "letting go of it stops it")]
    Going(Task<()>),
    Here(Option<Picture>),
}

pub struct FileView {
    pub(super) own: PaperFileView,
    pub(super) lang: SharedString,
    act: Act,
    send: Send,
    fetches: Fetches,
    pub(super) shown: Listing,
    /// The folder that's shown once it's known what's in it, so that nothing flashes by.
    next: Option<Listing>,
    since: Instant,
    /// Everything that's listed, in order.
    pub(super) items: Vec<Listed>,
    pub(super) photos: Photos,
    shape: Shape,
    /// They aren't what the listing says anymore.
    stale: bool,
    pub(super) chosen: HashSet<Key>,
    /// The one that the menu is about, when it isn't those that are chosen.
    aimed: Option<Key>,
    /// Those that the panel knows of.
    said: Vec<FileRef>,
    counted: usize,
    total: Option<FileTotal>,
    /// The one that the keys go on from, and the other end of what Shift chooses.
    pub(super) lead: Option<Key>,
    anchor: Option<Key>,
    /// What the panel has chosen, until it's listed, and whether it's to be renamed.
    waiting: Option<(Vec<String>, bool)>,
    pub focus: FocusHandle,
    pub(super) scroll: ScrollHandle,
    pub(super) width: Pixels,
    typed: (String, Instant),
    /// The one the pointer went down on, and whether it was chosen then.
    pressed: Option<(Key, bool)>,
    slow: Option<Task<()>>,
    lasso: Option<Lasso>,
    renaming: Option<Renaming>,
    /// Some of these are being dragged.
    carrying: bool,
    /// The folder that something dragged is over. The one that's shown is `None`.
    over: Option<Option<Key>>,
    /// Opens the folder it's over.
    spring: Option<Task<()>>,
    /// How fast something dragged to an edge scrolls it.
    slide: f32,
    sliding: Option<Task<()>>,
    has_menu: bool,
    /// Small pictures of files, by their name. Nothing for one that there turned out to be none of.
    smalls: HashMap<String, Small>,
    /// A file over the page, and what had the keyboard before it.
    preview: Option<Entity<Preview>>,
    /// The one that was closed, until it has faded away.
    left: Option<Entity<Preview>>,
    /// Where the page begins, under the window's bar.
    top: Pixels,
    before: Option<FocusHandle>,
    /// Draws the menu.
    above: Entity<PaperView>,
}

impl FileView {
    pub fn new(own: &PaperFileView, lang: SharedString, send: Send, fetches: Fetches, cx: &mut Context<Self>) -> Self {
        let this = cx.weak_entity();
        let done = move |out, cx: &mut App| {
            // Later, as it changes the view that says it
            let this = this.clone();
            cx.defer(move |cx| {
                // quiet: the files aren't in view anymore, and neither is their menu
                let _ = this.update(cx, |own, cx| own.on_menu(out, cx));
            });
        };
        let mut view = Self {
            own: own.clone(),
            act: Act(send.clone()),
            shown: Listing::new(own.lists.clone(), own.folder.clone(), &lang, fetches.clone(), cx),
            has_menu: false,
            above: cx.new(|cx| PaperView::over(lang.clone(), done, cx)),
            lang,
            send,
            fetches,
            smalls: HashMap::new(),
            preview: None,
            left: None,
            top: px(0.),
            before: None,
            next: None,
            since: Instant::now(),
            items: Vec::new(),
            photos: Photos::default(),
            shape: Shape::new(own.mode, px(0.), &[], 0),
            stale: true,
            chosen: HashSet::new(),
            aimed: None,
            said: Vec::new(),
            counted: 0,
            total: None,
            lead: None,
            anchor: None,
            waiting: (!own.chosen.is_empty()).then(|| (own.chosen.clone(), own.renaming)),
            focus: cx.focus_handle().tab_stop(true),
            scroll: ScrollHandle::new(),
            width: px(0.),
            typed: (String::new(), Instant::now()),
            pressed: None,
            slow: None,
            lasso: None,
            renaming: None,
            carrying: false,
            over: None,
            spring: None,
            slide: 0.,
            sliding: None,
        };
        view.show_menu(Vec::new(), cx);
        view.wait(cx);
        view
    }

    pub fn describe(&mut self, own: &PaperFileView, cx: &mut Context<Self>) {
        if *own == self.own {
            return;
        }
        let is = |listing: &Listing| listing.names == own.lists && listing.folder == own.folder;
        if !is(self.next.as_ref().unwrap_or(&self.shown)) {
            if let Some(mut left) = self.next.take() {
                left.close(cx);
            }
            if !is(&self.shown) {
                self.next = Some(Listing::new(own.lists.clone(), own.folder.clone(), &self.lang, self.fetches.clone(), cx));
                self.since = Instant::now();
                self.wait(cx);
            }
        }
        if (&own.chosen, own.renaming, &own.folder) != (&self.own.chosen, self.own.renaming, &self.own.folder) {
            self.waiting = (!own.chosen.is_empty()).then(|| (own.chosen.clone(), own.renaming));
        }
        self.stale |= (own.sort, own.mode, own.flat, own.headings) != (self.own.sort, self.own.mode, self.own.flat, self.own.headings);
        if self.own.choosing && !own.choosing {
            self.chosen.clear();
        }
        if own.chosen_tag != self.own.chosen_tag && !own.chosen_tag.is_empty() {
            self.chosen = self.items.iter().filter(|item| item.row.tags.contains(&own.chosen_tag)).map(|item| item.key.clone()).collect();
        }
        if own.mode != self.own.mode {
            self.scroll.set_offset(Point::default());
        }
        if let Some((_, part)) = self.photos.years.iter().find(|(year, _)| own.year == Some(*year) && own.year != self.own.year) {
            self.scroll.set_offset(point(px(0.), -self.shape.heading(*part)));
        }
        self.own.clone_from(own);
    }

    /// Shows a folder that takes long without what's in it.
    fn wait(&self, cx: &mut Context<Self>) {
        cx.spawn(async move |own, cx| {
            cx.background_executor().timer(PATIENCE).await;
            // quiet: it isn't in view anymore
            let _ = own.update(cx, |own, cx| {
                if own.since.elapsed() >= PATIENCE {
                    own.arrive(cx);
                    cx.notify();
                }
            });
        })
        .detach();
    }

    fn arrive(&mut self, cx: &mut Context<Self>) {
        let Some(next) = self.next.take() else { return };
        self.shown.close(cx);
        self.shown = next;
        (self.stale, self.lead, self.anchor, self.renaming, self.lasso, self.pressed) = (true, None, None, None, None, None);
        self.chosen.clear();
        self.scroll.set_offset(Point::default());
    }

    /// It's gone from the view.
    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.shown.close(cx);
        if let Some(mut next) = self.next.take() {
            next.close(cx);
        }
    }

    /// Something about a stream. False when it's of something else.
    pub fn hear(&mut self, news: impl Fn(&mut Listing) -> bool, cx: &mut Context<Self>) -> bool {
        if news(&mut self.shown) {
            self.stale = true;
        } else if self.next.as_mut().is_none_or(|next| !news(next)) {
            return false;
        }
        if self.next.as_ref().is_some_and(Listing::is_known) {
            self.arrive(cx);
        }
        cx.notify();
        true
    }

    pub fn filling(&self) -> Filling {
        if let Some(why) = self.shown.why() {
            Filling::Failed(why.into())
        } else if !self.shown.is_known() {
            if self.since.elapsed() < PATIENCE { Filling::Files } else { Filling::Loading }
        } else if self.items.is_empty() {
            if self.shown.is_whole() { Filling::Empty } else { Filling::Loading }
        } else {
            Filling::Files
        }
    }

    /// What's said below the files. Why there are none of them at all is said in their place.
    pub fn notes(&self) -> Vec<String> {
        if self.shown.why().is_some() || !self.own.on_known.is_none() {
            return Vec::new();
        }
        let (notes, failed) = self.shown.notes();
        failed.into_iter().chain(notes).collect()
    }

    /// What the lists say while nothing was found yet.
    pub fn looks_for(&self) -> Option<String> {
        self.shown.notes().0.into_iter().next()
    }

    /// Tells the panel how much there is.
    fn tell_total(&mut self, cx: &mut Context<Self>) {
        if self.own.on_known.is_none() || self.next.is_some() || !self.shown.is_known() {
            return;
        }
        let (notes, failed) = if self.shown.why().is_some() { Default::default() } else { self.shown.notes() };
        let size = self.items.iter().filter_map(|item| item.row.size).sum();
        let years = self.photos.years.iter().map(|(year, _)| *year).collect();
        let total = Some(FileTotal { count: self.items.len(), size, years, notes, failed, whole: self.shown.is_whole() });
        if self.total != total {
            let (act, on, said) = (self.act.clone(), self.own.on_known.clone(), json!(total));
            self.total = total;
            cx.defer(move |cx| act.send(&on, said, cx));
        }
    }

    pub fn try_again(&mut self, cx: &mut Context<Self>) {
        self.shown.try_again(cx);
        self.since = Instant::now();
        cx.notify();
    }

    /// Takes in what changed. The order is only worked out here, once a frame at most.
    /// `top` is where the page begins in the window.
    pub fn begins(&mut self, top: Pixels) {
        self.top = top;
    }

    pub fn settle(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.take_in(window, cx);
        self.tell_total(cx);
        if self.counted != self.chosen.len() {
            self.counted = self.chosen.len();
            let (act, on, count) = (self.act.clone(), self.own.on_count.clone(), self.counted);
            cx.defer(move |cx| act.send(&on, count, cx));
        }
        if self.own.on_choose.is_none() {
            return;
        }
        let refs = self.refs();
        if refs != self.said {
            self.said.clone_from(&refs);
            let (act, on) = (self.act.clone(), self.own.on_choose.clone());
            // Later, as it's being drawn
            cx.defer(move |cx| act.send(&on, json!(refs), cx));
        }
    }

    fn take_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if std::mem::take(&mut self.stale) {
            let by = if self.is_photos() { By::When } else { By::Sort(self.own.sort) };
            self.items = self.shown.listed(by, self.is_tree());
            self.photos = if self.is_photos() { Photos::new(&self.items, self.own.headings, &self.lang) } else { Photos::default() };
            let there: HashSet<&Key> = self.items.iter().map(|item| &item.key).collect();
            self.chosen.retain(|key| there.contains(key));
            if self.renaming.as_ref().is_some_and(|own| !there.contains(&own.key)) {
                self.renaming = None;
            }
            self.reshape();
            if let Some(preview) = self.preview.clone() {
                let own = preview.read(cx);
                let row = self.items.iter().find(|item| own.is_of(&self.shown.names[item.key.0], &item.key.1)).map(|item| item.row.clone());
                // Later, as it's being drawn
                row.into_iter().for_each(|row| {
                    cx.defer({
                        let preview = preview.clone();
                        move |cx| preview.update(cx, |own, cx| own.row_is(row, cx))
                    })
                });
            }
        }
        if self.next.is_some() || self.width == px(0.) {
            return;
        }
        let Some((paths, rename)) = &self.waiting else { return };
        let keys: Vec<Key> = paths.iter().filter_map(|path| self.items.iter().find(|item| item.key.1 == *path)).map(|item| item.key.clone()).collect();
        if keys.len() < paths.len() {
            return;
        }
        let rename = *rename;
        self.waiting = None;
        self.choose(keys, cx);
        match self.lead.clone().filter(|_| rename) {
            Some(lead) => self.rename(lead, window, cx),
            None => window.focus(&self.focus, cx),
        }
    }

    fn is_tree(&self) -> bool {
        self.own.mode == FileViewMode::List && !self.own.flat
    }

    pub(super) fn is_photos(&self) -> bool {
        self.own.mode == FileViewMode::Photos
    }

    fn reshape(&mut self) {
        self.shape = Shape::new(self.own.mode, self.width, &self.photos.starts, self.items.len());
    }

    pub fn is(&self, key: &str) -> bool {
        self.own.key == key
    }

    pub(super) fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    // ---------- choosing ----------

    /// Those that are chosen, in order.
    pub fn refs(&self) -> Vec<FileRef> {
        self.items.iter().filter(|item| self.chosen.contains(&item.key)).map(|item| self.ref_of(item)).collect()
    }

    /// Those that a menu is about.
    fn aimed_at(&self) -> Vec<&Listed> {
        match &self.aimed {
            Some(aimed) => self.items.iter().filter(|item| item.key == *aimed).collect(),
            None => self.items.iter().filter(|item| self.chosen.contains(&item.key)).collect(),
        }
    }

    fn ref_of(&self, item: &Listed) -> FileRef {
        FileRef { list: self.shown.names[item.key.0].clone(), path: item.key.1.clone(), kind: item.row.kind }
    }

    fn find(&self, key: &Key) -> Option<usize> {
        self.items.iter().position(|item| item.key == *key)
    }

    fn lead(&self) -> Option<&Listed> {
        self.lead.as_ref().and_then(|lead| self.items.get(self.find(lead)?))
    }

    /// Only these. The last one leads.
    fn choose(&mut self, keys: Vec<Key>, cx: &mut Context<Self>) {
        self.lead = keys.last().cloned();
        self.anchor.clone_from(&self.lead);
        self.chosen = keys.into_iter().collect();
        self.bring_lead();
        cx.notify();
    }

    fn choose_upto(&mut self, key: Key, cx: &mut Context<Self>) {
        let anchor = self.anchor.clone().unwrap_or_else(|| key.clone());
        let (Some(from), Some(to)) = (self.find(&anchor), self.find(&key)) else { return self.choose(vec![key], cx) };
        let between = &self.items[from.min(to)..=from.max(to)];
        let between = between.iter().filter(|item| !item.row.disabled).map(|item| item.key.clone()).collect::<HashSet<_>>();
        // Photos that were chosen before stay so
        if self.is_photos() {
            self.chosen.extend(between);
        } else {
            self.chosen = between;
        }
        (self.lead, self.anchor) = (Some(key), Some(anchor));
        self.bring_lead();
        cx.notify();
    }

    /// Scrolls as far as it takes to see the one that leads.
    fn bring_lead(&self) {
        let Some(place) = self.lead.as_ref().and_then(|lead| self.find(lead)) else { return };
        let (own, room, offset) = (self.shape.at(place), self.scroll.bounds().size.height, self.scroll.offset());
        let by = (-offset.y - own.top()).max(px(0.)) - (own.bottom() + offset.y - room).max(px(0.));
        if by != px(0.) && room > px(0.) {
            self.scroll.set_offset(point(offset.x, (offset.y + by).min(px(0.))));
        }
    }

    fn step(&mut self, by: isize, extend: bool, cx: &mut Context<Self>) {
        let last = self.items.len() as isize - 1;
        let from = self.lead.as_ref().and_then(|lead| self.find(lead)).map(|place| place as isize);
        let place = from.map_or(if by > 0 { 0 } else { last }, |from| (from + by).clamp(0, last.max(0)));
        self.step_from(place, by.signum(), extend, cx);
    }

    /// To the first one from there on that can be chosen.
    fn step_from(&mut self, mut place: isize, by: isize, extend: bool, cx: &mut Context<Self>) {
        while let Some(item) = usize::try_from(place).ok().and_then(|place| self.items.get(place)) {
            if !item.row.disabled {
                let key = item.key.clone();
                if self.is_photos() && !extend {
                    self.go_to(key);
                    return cx.notify();
                }
                return if extend { self.choose_upto(key, cx) } else { self.choose(vec![key], cx) };
            }
            place += by;
        }
    }

    /// The keys go on from this one, which isn't chosen by that.
    fn go_to(&mut self, key: Key) {
        (self.lead, self.anchor) = (Some(key.clone()), Some(key));
        self.bring_lead();
    }

    fn open(&mut self, key: &Key, cx: &mut Context<Self>) {
        let Some(place) = self.find(key) else { return };
        let row = self.items[place].row.clone();
        self.act.send(&self.own.on_open, json!(self.ref_of(&self.items[place])), cx);
        let Some(source) = self.own.sources.get(key.0).filter(|_| row.kind == FileKind::File) else { return };
        let file = format!("{source}/{}", key.1);
        let facts = self.own.facts.get(key.0).map(|facts| format!("{facts}/{}", key.1));
        let (own, of) = (cx.weak_entity(), self.ref_of(&self.items[place]));
        let preview = self.preview.get_or_insert_with(|| cx.new(|cx| Preview::new(own, self.lang.clone(), self.fetches.clone(), cx)));
        preview.update(cx, |own, cx| own.show(row, of, file, facts, &self.own, cx));
        cx.notify();
    }

    /// Goes from the file that's over the page, unless there are changes in it: then that's asked first.
    pub fn leave_preview(&mut self, to: Leave, cx: &mut Context<Self>) {
        if self.preview.as_ref().is_some_and(|own| !own.update(cx, |own, cx| own.may_leave(to, cx))) {
            return;
        }
        self.go_from_preview(to, cx);
    }

    fn go_from_preview(&mut self, to: Leave, cx: &mut Context<Self>) {
        match to {
            Leave::Close => {
                self.left = self.preview.take();
                cx.notify();
            }
            Leave::Step(by) => self.step_preview(by, cx),
        }
    }

    /// Has the panel put `now` in a file, unless there's something else than `was` in it.
    pub fn save(&self, file: FileRef, now: Vec<u8>, was: Vec<u8>, done: oneshot::Sender<Result<(), String>>, cx: &mut Context<Self>) {
        (self.send)(Out::Save { on: self.own.on_save.clone(), file, now, was, done }, cx);
    }

    /// The file before or after the one that's over the page.
    fn step_preview(&mut self, by: isize, cx: &mut Context<Self>) {
        let is_file = |item: &&Listed| item.row.kind == FileKind::File && !item.row.disabled;
        let Some(place) = self.lead.as_ref().and_then(|lead| self.find(lead)) else { return };
        let next = if by > 0 { self.items[place + 1..].iter().find(is_file) } else { self.items[..place].iter().rfind(is_file) };
        if let Some(key) = next.map(|item| item.key.clone()) {
            if self.is_photos() {
                self.go_to(key.clone());
            } else {
                self.choose(vec![key.clone()], cx);
            }
            self.open(&key, cx);
        }
    }

    /// What was done with the buttons over a file.
    pub fn on_preview(&mut self, out: Out, cx: &mut Context<Self>) {
        let Out::Say(ViewMessage::Act { on, .. }) = out else { return };
        let Some(preview) = self.preview.clone() else { return };
        match on.read() {
            Ok(Does::Close) => self.leave_preview(Leave::Close, cx),
            Ok(Does::Save) => preview.update(cx, |own, cx| own.save(None, cx)),
            Ok(Does::Stay) => preview.update(cx, |own, cx| own.answered(cx)),
            Ok(Does::Leave(to)) => {
                preview.update(cx, |own, cx| own.answered(cx));
                self.go_from_preview(to, cx);
            }
            Ok(Does::SaveAnd(to)) => preview.update(cx, |own, cx| {
                own.answered(cx);
                own.save(Some(to), cx);
            }),
            Ok(Does::Again) => preview.update(cx, |own, cx| own.get(cx)),
            Ok(Does::Open) => (self.send)(Out::Open(preview.read(cx).file()), cx),
            Ok(Does::Theirs(on)) => {
                let shown = self.lead().map(|item| self.ref_of(item)).into_iter().collect::<Vec<_>>();
                self.act.send(&on, json!(shown), cx);
            }
            Err(error) => eprintln!("paperboard: a button over a file said something else: {error}"),
        }
    }

    /// What the small picture of a file is known by as the file is now, with what to get it by after a line.
    fn small_of(&self, item: &Listed) -> Option<String> {
        let (row, list) = (&item.row, item.key.0);
        let file = match self.own.squares.get(list).filter(|_| self.is_photos()) {
            Some(squares) => format!("{squares}/{}", row.path),
            // It's on the computer that listed it
            None if !row.picture.is_empty() => format!("{}/{}", self.shown.names.get(list)?.split_once('/')?.0, row.picture),
            None => return None,
        };
        Some(format!("{:?} {:?}\n{file}", row.modified, row.size))
    }

    /// Gets the small pictures of these, which are in view, and stops getting those that aren't.
    fn get_smalls(&mut self, near: Range<usize>, scale: f32, cx: &mut Context<Self>) {
        let wanted: Vec<_> = self.items[near].iter().filter_map(|item| Some((self.small_of(item)?, item))).collect();
        let most = if self.is_photos() { self.shape.cell.width * scale } else { px(f32::MAX) };
        let (names, many): (HashSet<&String>, _) = (wanted.iter().map(|(name, _)| name).collect(), self.smalls.len() > SMALLS);
        self.smalls.retain(|name, own| names.contains(name) || !(many || matches!(own, Small::Going(_))));
        for (name, _) in &wanted {
            if self.smalls.contains_key(name) {
                continue;
            }
            let got = self.fetches.whole(name.split_once('\n').map_or("", |(_, file)| file).into(), None, cx);
            let (name, reads) = (name.clone(), cx.background_executor().clone());
            let going = cx.spawn({
                let name = name.clone();
                async move |own, cx| {
                    // A file that has no picture after all looks like its kind
                    let made = match got.await {
                        Ok(file) => reads.spawn(async move { Picture::read(&file).map(|own| own.at_most(most)) }).await.ok(),
                        Err(_) => None,
                    };
                    // quiet: it isn't in view anymore
                    let _ = own.update(cx, |own, cx| {
                        own.smalls.insert(name, Small::Here(made));
                        cx.notify();
                    });
                }
            });
            self.smalls.insert(name, Small::Going(going));
        }
    }

    fn toggle(&mut self, key: &Key, cx: &mut Context<Self>) {
        if self.shown.is_open(key) {
            self.shown.shut(key, cx);
        } else {
            self.shown.open(key.clone(), cx);
        }
        self.stale = true;
        cx.notify();
    }

    // ---------- keys ----------

    /// False for one that it has no use for. `inside` is whether the keyboard is on the files, and not
    /// on something else in the view.
    pub fn key(&mut self, event: &KeyDownEvent, inside: bool, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.renaming.is_some() {
            return false;
        }
        let (own, held) = (&event.keystroke, event.keystroke.modifiers);
        let main = held.secondary(cx);
        match own.key.as_str() {
            "z" if main && !held.shift && !self.own.on_undo.is_none() => self.act.send(&self.own.on_undo, Value::Null, cx),
            "up" if main || held.alt => self.act.send(&self.own.on_up, Value::Null, cx),
            "backspace" if !main && !held.alt => self.act.send(&self.own.on_up, Value::Null, cx),
            "c" | "x" if main && !self.chosen.is_empty() => {
                let names: Vec<_> = self.items.iter().filter(|item| self.chosen.contains(&item.key)).map(|item| item.row.name()).collect();
                // So that what's copied somewhere else after this is what a paste there gives
                cx.write_to_clipboard(ClipboardItem::new_string(names.join("\n")));
                self.act.send(if own.key == "x" { &self.own.on_cut } else { &self.own.on_copy }, json!(self.refs()), cx);
            }
            "v" if main => self.paste(cx),
            _ if main && !held.alt && self.menu_key(own, cx) => {}
            _ if !inside => return false,
            "a" if main => {
                self.chosen = self.items.iter().filter(|item| !item.row.disabled).map(|item| item.key.clone()).collect();
                cx.notify();
            }
            "delete" if !self.chosen.is_empty() => self.act.send(&self.own.on_delete, json!(self.refs()), cx),
            "backspace" if held.platform && !self.chosen.is_empty() => self.act.send(&self.own.on_delete, json!(self.refs()), cx),
            "down" if main || held.alt => self.open_lead(cx),
            _ if main || held.alt || held.platform => return false,
            "space" if self.is_choosing() => match self.lead.clone() {
                Some(lead) => self.flip(lead, cx),
                None => return false,
            },
            "enter" => self.open_lead(cx),
            "f2" if !self.own.on_rename.is_none() => match self.lead.clone() {
                Some(lead) => self.rename(lead, window, cx),
                None => return false,
            },
            "space" if self.typed.1.elapsed() < TYPING && !self.typed.0.is_empty() => self.type_in(" ", cx),
            "space" if self.lead().is_some_and(|lead| lead.row.kind == FileKind::File) => self.open_lead(cx),
            "escape" if self.own.choosing && self.chosen.is_empty() => self.act.send(&self.own.on_count, json!(0), cx),
            "escape" if !self.chosen.is_empty() => self.choose(Vec::new(), cx),
            key @ ("down" | "up") => match self.lead.as_ref().and_then(|lead| self.find(lead)) {
                Some(place) => {
                    let by = if key == "down" { 1 } else { -1 };
                    self.step_from(self.shape.beside(place, by > 0) as isize, by, held.shift, cx);
                }
                None => self.step(if key == "down" { 1 } else { -1 }, held.shift, cx),
            },
            key @ ("left" | "right") => self.sideways(key == "right", held.shift, cx),
            "home" => self.step_from(0, 1, held.shift, cx),
            "end" => self.step_from(self.items.len() as isize - 1, -1, held.shift, cx),
            _ => match own.key_char.clone().filter(|char| !char.trim().is_empty()) {
                Some(char) => self.type_in(&char, cx),
                None => return false,
            },
        }
        true
    }

    fn open_lead(&mut self, cx: &mut Context<Self>) {
        if let Some(lead) = self.lead.clone() {
            self.open(&lead, cx);
        }
    }

    fn sideways(&mut self, right: bool, extend: bool, cx: &mut Context<Self>) {
        let step = if right { 1 } else { -1 };
        if self.own.mode != FileViewMode::List {
            return self.step(step, extend, cx);
        }
        let Some(lead) = self.lead() else { return self.step(1, false, cx) };
        let (key, is_open) = (lead.key.clone(), self.shown.is_open(&lead.key));
        if lead.row.kind == FileKind::Folder && self.is_tree() && (right || is_open) {
            if is_open != right {
                self.toggle(&key, cx);
            }
        } else if !right && let Some(above) = key.1.rsplit_once('/').map(|(above, _)| (key.0, above.to_string())).filter(|above| self.find(above).is_some()) {
            self.choose(vec![above], cx);
        }
    }

    fn type_in(&mut self, char: &str, cx: &mut Context<Self>) {
        if self.typed.1.elapsed() > TYPING {
            self.typed.0.clear();
        }
        self.typed.0 += &char.to_lowercase();
        self.typed.1 = Instant::now();
        if self.is_photos() {
            return;
        }
        let typed = &self.typed.0;
        if let Some(found) = self.items.iter().find(|item| !item.row.disabled && item.row.name().to_lowercase().starts_with(typed)) {
            self.choose(vec![found.key.clone()], cx);
        }
    }

    /// Files that were copied elsewhere on this computer, or else what the panel knows was.
    fn paste(&self, cx: &mut Context<Self>) {
        let files = cx.read_from_clipboard().and_then(|item| {
            item.into_entries().find_map(|entry| match entry {
                ClipboardEntry::ExternalPaths(paths) => Some(Handed::Paths(paths.paths().to_vec())),
                ClipboardEntry::Image(image) => Some(Handed::Bytes(format!("image.{}", image.format.extension()), image.bytes)),
                ClipboardEntry::String(_) => None,
            })
        });
        match files {
            Some(files) => self.put(self.shown.folder.clone(), files, cx),
            None => self.act.send(&self.own.on_paste, Value::Null, cx),
        }
    }

    /// Files from outside of the view.
    fn put(&self, folder: String, files: Handed, cx: &mut App) {
        if !self.own.on_put.is_none() {
            (self.send)(Out::Offer { on: self.own.on_put.clone(), put: Some(folder), files }, cx);
        }
    }

    // ---------- renaming ----------

    fn rename(&mut self, key: Key, window: &mut Window, cx: &mut Context<Self>) {
        let Some(item) = self.find(&key).map(|place| &self.items[place]) else { return };
        let name = item.row.name().to_string();
        // Without its extension, so that typing keeps the kind
        let stem = if item.row.kind == FileKind::File { name.len() - extension(&name).len() } else { name.len() };
        let stem = if stem < name.len() { stem - 1 } else { stem };
        let own = PaperInput { value: name, size: ControlSize::Small, full_width: true, placeholder: self.say("files.name"), ..Default::default() };
        let input = cx.new(|cx| {
            let mut input = Input::new(&own, cx);
            input.select(0..stem);
            input
        });
        let focus = input.focus_handle(cx);
        window.focus(&focus, cx);
        // The menu that asked for it doesn't take the keyboard back
        self.above.update(cx, |above, _| above.forget_keyboard());
        let entered = cx.subscribe_in(&input, window, |own, _, typed, window, cx| {
            if matches!(typed, Typed::Submitted) {
                own.named(true, true, window, cx);
            }
        });
        let left = cx.on_blur(&focus, window, |own, window, cx| own.named(true, false, window, cx));
        self.renaming = Some(Renaming { key, input, _heard: [entered, left] });
        cx.notify();
    }

    /// `back` gives the keyboard back to the files.
    fn named(&mut self, save: bool, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Renaming { key, input, .. }) = self.renaming.take() else { return };
        if back {
            window.focus(&self.focus, cx);
        }
        cx.notify();
        let Some(item) = self.find(&key).map(|place| &self.items[place]) else { return };
        let name = input.read(cx).text.trim().to_string();
        if save && !name.is_empty() && name != item.row.name() {
            self.act.send(&self.own.on_rename, json!(FileNamed { file: self.ref_of(item), name }), cx);
        }
    }

    // ---------- the pointer ----------

    /// From a place in the window to one in what's scrolled.
    fn inside(&self, at: Point<Pixels>) -> Point<Pixels> {
        at - self.scroll.bounds().origin - self.scroll.offset()
    }

    fn item_at(&self, at: Point<Pixels>) -> Option<(usize, &Listed)> {
        let place = self.shape.place(self.inside(at))?;
        Some((place, self.items.get(place)?))
    }

    /// Where the arrow that opens a folder in place is, from the left.
    fn arrow(depth: usize) -> Range<f32> {
        let left = t::UIGAP_HALF + depth as f32 * t::UIGAP_SIXFOURTHS;
        left..left + t::ICON_SIZE_SMALL + t::UIGAP_ONEFOURTH
    }

    fn press(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        (self.slow, self.pressed) = (None, None);
        let (at, held) = (self.inside(event.position), event.modifiers);
        let more = held.secondary(cx) || held.shift;
        if self.is_photos() {
            self.pressed = self.item_at(event.position).map(|(_, item)| (item.key.clone(), false));
            return;
        }
        let Some((_, item)) = self.item_at(event.position).filter(|(_, item)| !item.row.disabled) else {
            let keep = if more { self.chosen.clone() } else { HashSet::new() };
            self.chosen.clone_from(&keep);
            self.lasso = Some(Lasso { from: at, to: at, keep });
            return cx.notify();
        };
        let key = item.key.clone();
        if self.is_tree() && item.row.kind == FileKind::Folder && Self::arrow(item.depth).contains(&f32::from(at.x)) {
            return self.toggle(&key, cx);
        }
        let was_chosen = self.chosen.contains(&key);
        self.pressed = Some((key.clone(), was_chosen));
        if !more && !was_chosen {
            self.choose(vec![key], cx);
        }
    }

    /// A press on a photo chooses it.
    pub(super) fn is_choosing(&self) -> bool {
        self.is_photos() && (self.own.choosing || !self.chosen.is_empty())
    }

    /// Chooses one more, or one less.
    fn flip(&mut self, key: Key, cx: &mut Context<Self>) {
        if !self.chosen.remove(&key) {
            self.chosen.insert(key.clone());
        }
        (self.lead, self.anchor) = (Some(key.clone()), Some(key));
        cx.notify();
    }

    /// Whether this is on the check in the corner of a photo.
    fn is_on_check(&self, at: Point<Pixels>) -> bool {
        self.item_at(at).is_some_and(|(place, _)| {
            let from = self.inside(at) - self.shape.at(place).origin;
            from.x.max(from.y) < px(t::CONTROL_SIZE_MEDIUM)
        })
    }

    fn click(&mut self, event: &ClickEvent, cx: &mut Context<Self>) {
        let Some((key, was_chosen)) = self.pressed.take() else { return };
        let held = event.modifiers();
        let on_check = self.is_photos() && self.is_on_check(event.position());
        if held.shift {
            return self.choose_upto(key, cx);
        }
        if held.secondary(cx) || on_check || self.is_choosing() {
            return self.flip(key, cx);
        }
        if self.is_photos() {
            self.go_to(key.clone());
            return self.open(&key, cx);
        }
        if event.click_count() == 2 {
            return self.open(&key, cx);
        }
        if self.chosen.len() > 1 {
            return self.choose(vec![key], cx);
        }
        let on_name = self.item_at(event.position()).is_some_and(|(place, item)| {
            let (own, at) = (self.shape.at(place), self.inside(event.position()));
            let above = own.size.height - px(t::UIGAP_HALF + name_height(2.));
            if self.own.mode == FileViewMode::Icons { at.y - own.top() > above } else { at.x > px(Self::arrow(item.depth).end + LIST_ICON + t::UIGAP_HALF) }
        });
        if was_chosen && on_name && event.click_count() == 1 && !self.own.on_rename.is_none() {
            self.slow = Some(cx.spawn(async move |own, cx| {
                cx.background_executor().timer(SLOW).await;
                // quiet: it isn't in view anymore
                let _ = own.update(cx, |own, cx| {
                    own.waiting = Some((vec![key.1], true));
                    cx.notify();
                });
            }));
        }
    }

    fn menu(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        window.prevent_default();
        (self.slow, self.aimed) = (None, None);
        match self.item_at(event.position) {
            Some((_, item)) if item.row.disabled => return,
            Some((_, item)) if self.is_photos() => {
                self.aimed = (!self.chosen.contains(&item.key)).then(|| item.key.clone());
            }
            None if self.is_photos() => return,
            Some((_, item)) => {
                let key = item.key.clone();
                if !self.chosen.contains(&key) {
                    self.choose(vec![key], cx);
                }
            }
            None => self.choose(Vec::new(), cx),
        }
        let mut items = self.menu_of_chosen();
        items.retain(|node| !matches!(node, Node::PaperContextMenuItem(own) if own.hidden));
        if !items.is_empty()
            && let Some(title) = self.menu_title()
        {
            items.insert(0, PaperContextMenuHeader { children: title }.into());
        }
        self.above.update(cx, |above, _| above.pointer = event.position);
        self.show_menu(items, cx);
    }

    /// What a menu is about, unless that's the folder.
    fn menu_title(&self) -> Option<String> {
        let chosen = self.aimed_at();
        match chosen.as_slice() {
            [] => None,
            [item] if self.is_photos() => {
                let when = Timestamp::from_millisecond(item.row.when.unwrap_or_default()).unwrap_or_default();
                Some(long_date(when.to_zoned(jiff::tz::TimeZone::UTC).datetime(), &self.lang))
            }
            [item] => Some(item.row.name().into()),
            all => Some(WORDS.get(&self.lang, if self.is_photos() { "files.chosen" } else { "files.items" }, &[("count", &all.len())])),
        }
    }

    /// What can be done with what's chosen.
    fn menu_of_chosen(&self) -> Vec<Node> {
        let chosen = self.aimed_at();
        let menu = match chosen.as_slice() {
            [] => &self.own.space_menu,
            [item] if item.row.kind == FileKind::Folder => &self.own.folder_menu,
            [_] => &self.own.file_menu,
            _ => &self.own.several_menu,
        };
        let is_for = |node: &&Node| match node {
            Node::PaperContextMenuItem(own) if own.chooses => self.aimed.is_some(),
            Node::PaperContextMenuItem(own) if !own.tag.is_empty() => chosen.iter().all(|item| item.row.tags.contains(&own.tag)) != own.untagged,
            _ => true,
        };
        menu.iter().filter(is_for).cloned().collect()
    }

    /// Does what a menu says that these keys do.
    fn menu_key(&self, own: &Keystroke, cx: &mut Context<Self>) -> bool {
        let pressed = |keybind: &str| {
            let (held, key) = keybind.rsplit_once('+').unwrap_or(("", keybind));
            held.contains("Mod") && held.contains("Shift") == own.modifiers.shift && key.to_lowercase() == own.key
        };
        let chosen = self.menu_of_chosen();
        let mut items = chosen.iter().chain(&self.own.space_menu);
        let found = items.find_map(|node| match node {
            Node::PaperContextMenuItem(item) if !item.disabled && pressed(&item.keybind) => Some(item),
            _ => None,
        });
        if let Some(item) = found {
            self.act.send(&item.on_click, json!(self.refs()), cx);
        }
        found.is_some()
    }

    fn show_menu(&mut self, items: Vec<Node>, cx: &mut Context<Self>) {
        let ours = |node| match node {
            Node::PaperContextMenuItem(item) => {
                let on_click = if item.chooses { Own::Choose } else { Own::Theirs(item.on_click) };
                PaperContextMenuItem { on_click: Action::new(on_click), ..item }.into()
            }
            other => other,
        };
        self.show_own_menu(items.into_iter().map(ours).collect(), cx);
    }

    fn show_own_menu(&mut self, items: Vec<Node>, cx: &mut Context<Self>) {
        let menu = PaperContextMenu { key: "menu".into(), on_close: Action::new(Own::Close), children: items, ..Default::default() };
        let children = if menu.children.is_empty() { Vec::new() } else { nodes![menu] };
        self.has_menu = !children.is_empty();
        self.above.update(cx, |above, cx| above.show(PaperFlex { children, ..Default::default() }.into(), cx));
    }

    fn on_menu(&mut self, out: Out, cx: &mut Context<Self>) {
        self.show_menu(Vec::new(), cx);
        match out {
            Out::Say(ViewMessage::Act { on, .. }) => match on.read() {
                // It does what a press on it does
                Ok(Own::Theirs(on)) if on == self.own.on_open && self.aimed_at().len() == 1 => {
                    let key = self.aimed_at()[0].key.clone();
                    self.open(&key, cx);
                }
                Ok(Own::Theirs(on)) => {
                    let refs: Vec<_> = self.aimed_at().into_iter().map(|item| self.ref_of(item)).collect();
                    self.act.send(&on, json!(refs), cx);
                }
                Ok(Own::Choose) => {
                    let keys = self.chosen.iter().chain(&self.aimed).cloned().collect();
                    self.choose(keys, cx);
                }
                Ok(Own::Close) | Err(_) => {}
            },
            Out::Offer { on, put, files } => {
                if let Ok(Own::Theirs(on)) = on.read() {
                    (self.send)(Out::Offer { on, put, files }, cx);
                }
            }
            _ => {}
        }
        self.aimed = None;
    }

    fn stretch(&mut self, to: Point<Pixels>, cx: &mut Context<Self>) {
        self.slide(to, cx);
        let (to, shape) = (self.inside(to), self.shape.clone());
        let Some(lasso) = &mut self.lasso else { return };
        lasso.to = to;
        let own = Bounds::from_corners(lasso.from.min(&to), lasso.from.max(&to));
        let keep = lasso.keep.clone();
        if own.size.width < px(4.) && own.size.height < px(4.) {
            return;
        }
        let near = shape.between(own.top(), own.bottom());
        let hit = near.filter(|place| shape.at(*place).intersects(&own)).map(|place| &self.items[place]).filter(|item| !item.row.disabled);
        let hit: Vec<Key> = hit.map(|item| item.key.clone()).collect();
        (self.anchor, self.lead) = (hit.first().cloned(), hit.last().cloned());
        self.chosen = keep.into_iter().chain(hit).collect();
        cx.notify();
    }

    // ---------- dragging ----------

    /// Scrolls while something is dragged near the top or bottom.
    fn slide(&mut self, at: Point<Pixels>, cx: &mut Context<Self>) {
        let room = self.scroll.bounds();
        let (above, below) = (px(EDGE) - (at.y - room.top()), px(EDGE) - (room.bottom() - at.y));
        self.slide = f32::from(above.clamp(px(0.), px(EDGE)) - below.clamp(px(0.), px(EDGE))) / 3.;
        if self.slide == 0. {
            self.sliding = None;
        } else if self.sliding.is_none() {
            self.sliding = Some(cx.spawn(async move |own, cx| {
                loop {
                    cx.background_executor().timer(FRAME).await;
                    let went = own.update(cx, |own, cx| {
                        let offset = own.scroll.offset();
                        own.scroll.set_offset(point(offset.x, (offset.y + px(own.slide)).clamp(-own.scroll.max_offset().y, px(0.))));
                        cx.notify();
                        own.lasso.is_some() || cx.has_active_drag()
                    });
                    if !went.unwrap_or(false) {
                        break;
                    }
                }
            }));
        }
    }

    /// The folder that something dragged could be let go on, and whether that would copy it.
    fn target(&self, at: Point<Pixels>, carried: Option<&Carried>, held: Modifiers) -> Option<(Option<Key>, bool)> {
        if !self.scroll.bounds().contains(&at) {
            return None;
        }
        let takes = |list: usize, folder: &str| {
            let list = self.shown.names.get(list)?;
            carried.map_or(Some(true), |own| own.copies(folder, Some(list), own.files.iter().all(|file| file.list == *list), held))
        };
        let folder = self.item_at(at).map(|(_, item)| item).filter(|item| item.row.kind == FileKind::Folder && !item.row.disabled);
        let on_folder = folder.and_then(|item| Some((Some(item.key.clone()), takes(item.key.0, &item.key.1)?)));
        on_folder.or_else(|| Some((None, takes(0, &self.shown.folder)?)))
    }

    fn drag_over(&mut self, at: Point<Pixels>, carried: Option<&Carried>, window: &mut Window, cx: &mut Context<Self>) {
        let target = self.target(at, carried, window.modifiers());
        if self.scroll.bounds().contains(&at) {
            self.slide(at, cx);
        } else {
            self.sliding = None;
        }
        let cursor = target.as_ref().map(|(_, copies)| if *copies { CursorStyle::DragCopy } else { CursorStyle::ClosedHand });
        let over = target.map(|(key, _)| key);
        if (over.is_some() || self.over.is_some()) && cx.active_drag_cursor_style() != cursor {
            cx.set_active_drag_cursor_style(cursor.unwrap_or(CursorStyle::Arrow), window);
        }
        if over == self.over {
            return;
        }
        self.spring = over.clone().flatten().map(|key| {
            cx.spawn(async move |own, cx| {
                cx.background_executor().timer(SPRING).await;
                // quiet: it isn't in view anymore
                let _ = own.update(cx, |own, cx| own.open(&key, cx));
            })
        });
        self.over = over;
        cx.notify();
    }

    fn drop(&mut self, carried: Option<&Carried>, paths: Option<&ExternalPaths>, window: &Window, cx: &mut Context<Self>) {
        let target = self.target(window.mouse_position(), carried, window.modifiers());
        (self.over, self.spring, self.sliding, self.carrying) = (None, None, None, false);
        cx.notify();
        let Some((key, copy)) = target else { return };
        let folder = key.map_or_else(|| self.shown.folder.clone(), |key| key.1);
        match (carried, paths) {
            (Some(own), _) => {
                self.act.send(&self.own.on_put, json!(FilesPut { folder, files: own.files.to_vec(), copy, ..Default::default() }), cx);
            }
            (_, Some(paths)) => self.put(folder, Handed::Paths(paths.paths().to_vec()), cx),
            _ => {}
        }
    }

    fn carried(&self, item: &Listed) -> Carried {
        let files = if self.chosen.contains(&item.key) { self.refs() } else { vec![self.ref_of(item)] };
        let name = item.row.name().to_string();
        let words = match files.len() {
            1 => name,
            count => WORDS.get(&self.lang, "files.more", &[("name", &name), ("count", &(count - 1))]),
        };
        Carried { files: files.into(), words: words.into(), at: Point::default() }
    }

    // ---------- drawing ----------

    /// `None` while it isn't here, and `Some(None)` when there turned out to be none.
    pub(super) fn small(&self, item: &Listed) -> Option<Option<Picture>> {
        match self.smalls.get(&self.small_of(item)?)? {
            Small::Here(picture) => Some(picture.clone()),
            Small::Going(_) => None,
        }
    }

    /// With how much of it has come.
    fn picture_of(&self, item: &Listed, window: &mut Window, cx: &mut App) -> Option<(Picture, f32)> {
        let picture = self.small(item).flatten()?;
        let id = (SharedString::from(format!("comes {}", item.key.1)), item.key.0);
        Some((picture, toward(id, 0., 1., t::SHORT_TRANSITION, t::EASE_STANDARD, window, cx)))
    }

    fn draw_item(&self, place: usize, carried: Option<&Carried>, focused: bool, theme: Theme, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let (item, shape) = (&self.items[place], &self.shape);
        let (bounds, icons) = (shape.at(place), self.own.mode != FileViewMode::List);
        let (chosen, row) = (self.chosen.contains(&item.key), &item.row);
        let over = self.over.as_ref().is_some_and(|over| over.as_ref() == Some(&item.key));
        let faded = (self.carrying && chosen) || {
            let own = |file: &FileRef| file.path == item.key.1 && self.shown.names.get(item.key.0) == Some(&file.list);
            self.own.faded.iter().any(own)
        };
        let own = div()
            .id(SharedString::from(format!("{}/{}", item.key.0, item.key.1)))
            .role(if icons { Role::ListBoxOption } else { Role::Row })
            .aria_label(row.name().to_string())
            .aria_selected(chosen)
            .absolute()
            .left(bounds.left())
            .top(bounds.top())
            .w(bounds.size.width)
            .h(bounds.size.height)
            .flex()
            .when(faded, |own| own.opacity(t::OPACITY_MUTED))
            .when(!self.own.on_put.is_none() && !row.disabled && self.renaming.is_none(), |own| {
                let view = cx.weak_entity();
                let carried = carried.filter(|_| chosen).cloned().unwrap_or_else(|| self.carried(item));
                own.on_drag(carried, move |carried, at, _, cx| {
                    // quiet: it's in view, as it's being dragged
                    let _ = view.update(cx, |own, _| (own.carrying, own.pressed) = (true, None));
                    cx.new(|_| Carried { at, ..carried.clone() })
                })
            });
        if self.is_photos() {
            return self.draw_photo(own, item, chosen, focused && self.lead.as_ref() == Some(&item.key), window, cx).into_any_element();
        }
        if icons {
            self.draw_tile(own, item, chosen, over, focused, theme, window, cx)
        } else {
            self.draw_row(own, place, chosen, over, focused, theme, window, cx)
        }
        .into_any_element()
    }

    /// Where someone types a new name, or the name.
    fn draw_name(&self, item: &Listed, name: impl FnOnce(SharedString) -> AnyElement, cx: &mut Context<Self>) -> AnyElement {
        let Some(own) = self.renaming.as_ref().filter(|own| own.key == item.key) else { return name(item.row.name().to_string().into()) };
        div()
            .id("renaming")
            .w_full()
            .font_weight(FontWeight::MEDIUM)
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_down_out(cx.listener(|own, _, window, cx| own.named(true, true, window, cx)))
            .on_key_down(cx.listener(|own, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "escape" {
                    cx.stop_propagation();
                    own.named(false, true, window, cx);
                }
            }))
            .child(own.input.clone())
            .into_any_element()
    }

    #[expect(clippy::too_many_arguments, reason = "they're what one looks like")]
    fn draw_tile(
        &self,
        own: Stateful<Div>,
        item: &Listed,
        chosen: bool,
        over: bool,
        focused: bool,
        theme: Theme,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let size = self.shape.icon;
        let around = div().relative().flex_none().size(px(size + t::UIGAP)).flex().items_center().justify_center().rounded(px(t::BORDER_RADIUS));
        let to = f32::from(u8::from(chosen));
        let lit = toward((SharedString::from(format!("lit {}", item.key.1)), item.key.0), to, to, t::TINY_TRANSITION, t::EASE_STANDARD, window, cx);
        let picture = around.bg(Hsla::from(theme.surface_element).opacity(lit)).when(over, |own| own.bg(theme.selection).child(outline(theme))).child(glyph(
            &item.row,
            self.picture_of(item, window, cx),
            size,
            false,
            theme,
        ));
        let name = |name: SharedString| {
            // One word breaks before its extension, and not in it
            let shown = match name.rfind('.').filter(|at| *at > 0 && item.row.kind == FileKind::File && !name.contains(' ')) {
                Some(at) => format!("{}\u{200b}{}", &name[..at], &name[at..]).into(),
                None => name.clone(),
            };
            div()
                .id("name")
                .max_w_full()
                .px(px(t::UIGAP_HALF))
                .py(px(t::UIGAP_SIXTH))
                .rounded(px(t::BORDER_RADIUS_HALF))
                .text_size(px(t::TEXT_SIZE_2))
                .line_height(relative(t::LEADING_SNUG))
                .font_weight(FontWeight::MEDIUM)
                .text_center()
                .line_clamp(2)
                .text_ellipsis()
                .when(chosen, |own| if focused { own.bg(theme.primary).text_color(theme.on_primary) } else { own.bg(theme.surface_element) })
                .map(|own| whole(own, &name, shown, !self.has_menu))
                .into_any_element()
        };
        own.flex_col()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .px(px(t::UIGAP_ONEFOURTH))
            .py(px(t::UIGAP_HALF))
            .rounded(px(t::BORDER_RADIUS))
            .child(picture)
            .child(self.draw_name(item, name, cx))
    }

    #[expect(clippy::too_many_arguments, reason = "they're what one looks like")]
    fn draw_row(
        &self,
        own: Stateful<Div>,
        place: usize,
        chosen: bool,
        over: bool,
        focused: bool,
        theme: Theme,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let (item, narrow) = (&self.items[place], self.width < px(NARROW));
        let (row, lit) = (&item.row, chosen && focused);
        let muted = if lit { theme.on_primary.into() } else { Hsla::from(theme.text_muted) };
        let when = date(row.modified, &self.lang);
        let much = amount(row, &self.lang);
        let arrow = (self.is_tree() && row.kind == FileKind::Folder && !row.disabled).then(|| {
            let to = f32::from(u8::from(self.shown.is_open(&item.key)));
            let id = (SharedString::from(format!("turns {}", item.key.1)), item.key.0);
            chevron(t::TEXT_SIZE_3, toward(id, to, to, t::TINY_TRANSITION, t::EASE_STANDARD, window, cx), muted)
        });
        let name = |name: SharedString| {
            let line = div().id("name").truncate().font_weight(FontWeight::MEDIUM);
            whole(line, &name, name.clone(), !self.has_menu).into_any_element()
        };
        let below = narrow.then(|| {
            let place = if row.place.is_empty() { String::new() } else { format!("{} · ", row.place) };
            div().truncate().text_size(px(t::TEXT_SIZE_1)).text_color(muted).child(format!("{place}{when} · {much}"))
        });
        let first = div()
            .flex()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .min_w_0()
            .h_full()
            .pr(px(t::UIGAP_HALF))
            .pl(px(Self::arrow(item.depth).start))
            .child(div().flex_none().w(px(t::ICON_SIZE_SMALL)).flex().justify_center().children(arrow))
            .child(glyph(row, self.picture_of(item, window, cx), LIST_ICON, lit, theme))
            .child(div().flex_1().min_w_0().flex().flex_col().child(self.draw_name(item, name, cx)).children(below));
        let last = if row.place.is_empty() { kind(row, &self.lang) } else { row.place.clone() };
        let cell = |words: String| div().truncate().text_size(px(t::TEXT_SIZE_2)).text_color(muted).child(words);
        own.items_center()
            .text_size(px(t::TEXT_SIZE_2))
            .when(place % 2 == 1, |own| own.bg(tint(theme.surface_sunken, 0.55)))
            .when(chosen, |own| if focused { own.bg(theme.primary).text_color(theme.on_primary) } else { own.bg(theme.surface_element) })
            .when(over, |own| own.bg(theme.selection).text_color(theme.text).child(outline(theme)))
            .children(self.columns([first, cell(when), cell(much), cell(last)]))
    }

    /// Gives the keyboard to a file that opens over the page, and back.
    fn settle_preview(&mut self, window: &mut Window, cx: &mut App) {
        if let Some(own) = &self.preview {
            own.update(cx, |own, _| own.top = self.top);
        }
        match &self.preview {
            Some(own) if self.before.is_none() => {
                self.before = window.focused(cx).or(Some(self.focus.clone()));
                let focus = own.read(cx).focus.clone();
                window.focus(&focus, cx);
            }
            None => {
                if let Some(before) = self.before.take() {
                    window.focus(&before, cx);
                }
            }
            Some(own) if own.update(cx, |own, _| std::mem::take(&mut own.answered)) => {
                let focus = own.read(cx).keyboard(cx);
                window.focus(&focus, cx);
            }
            _ => {}
        }
    }

    /// Whether they're from many folders, so each says which in place of its kind.
    fn has_places(&self) -> bool {
        self.items.iter().any(|item| !item.row.place.is_empty())
    }

    /// Gives what's in a line of the list its width.
    fn columns(&self, cells: [Div; 4]) -> Vec<Div> {
        let [name, when, much, last] = cells;
        if self.width < px(NARROW) {
            return vec![name.flex_1()];
        }
        let cell = |own: Div, width: f32| own.flex_none().w(px(width)).px(px(t::UIGAP_HALF));
        let share = |own: Div, share: f32| own.flex_grow(share).flex_shrink(1.).flex_basis(px(0.)).min_w_0();
        let (many, much) = (self.has_places(), cell(much, t::SIZE_FIELD_MEDIUM));
        let when = cell(when, if many { t::SIZE_FIELD } else { t::SIZE_FIELD_WIDE });
        if many {
            return vec![share(name, 3.), when, much, share(last.px(px(t::UIGAP_HALF)), 2.)];
        }
        vec![name.flex_1(), when, much, cell(last, t::SIZE_FIELD)]
    }

    fn draw_head(&self, theme: Theme, cx: &mut Context<Self>) -> Div {
        let FileSort { by, down } = self.own.sort;
        let cell = |key: Option<FileSortKey>, words: String| {
            let sorted = key == Some(by);
            let ink = if sorted { theme.text } else { theme.text_muted };
            let own = div()
                .flex()
                .items_center()
                .gap(px(t::UIGAP_ONEFOURTH))
                .h_full()
                .text_size(px(t::TEXT_SIZE_1))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(ink)
                .child(words)
                .when(sorted, |own| own.child(icon(if down { "arrow_downward" } else { "arrow_upward" }, t::TEXT_SIZE_2).mx(px(-t::UIGAP_ONEFOURTH))));
            let Some(key) = key.filter(|_| !self.own.on_sort.is_none()) else { return own };
            // The newest and the largest come first
            let first = matches!(key, FileSortKey::Modified | FileSortKey::Size);
            let sort = FileSort { by: key, down: if sorted { !down } else { first } };
            let (act, on) = (self.act.clone(), self.own.on_sort.clone());
            own.cursor_pointer()
                .hover(move |style| style.text_color(theme.text))
                .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                .on_mouse_up(MouseButton::Left, cx.listener(move |_, _, _, cx| act.send(&on, json!(sort), cx)))
        };
        let modified = if self.own.date_label.is_empty() { self.say("files.modified") } else { self.own.date_label.clone() };
        let last = if self.has_places() { (None, "files.place") } else { (Some(FileSortKey::Kind), "files.kind") };
        let cells = [
            cell(Some(FileSortKey::Name), self.say("files.name")).pl(px(t::UIGAP)),
            cell(Some(FileSortKey::Modified), modified),
            cell(Some(FileSortKey::Size), self.say("files.size")),
            cell(last.0, self.say(last.1)),
        ];
        let own = div().flex().flex_none().items_center().w_full().h(px(t::CONTROL_SIZE_MEDIUM)).border_b_1().border_color(theme.border);
        own.children(self.columns(cells))
    }

    /// Follows the pointer while a box is dragged, also out of the view.
    fn draw_lasso(&self, theme: Theme, cx: &mut Context<Self>) -> Option<Div> {
        let lasso = self.lasso.as_ref()?;
        let own = Bounds::from_corners(lasso.from.min(&lasso.to), lasso.from.max(&lasso.to));
        let view = cx.entity();
        let follow = canvas(
            |_, _, _| {},
            move |_, (), window, _| {
                let moved = view.clone();
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                    if phase == DispatchPhase::Capture {
                        moved.update(cx, |own, cx| own.stretch(event.position, cx));
                    }
                });
                window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                    if phase == DispatchPhase::Capture {
                        view.update(cx, |own, cx| {
                            (own.lasso, own.sliding) = (None, None);
                            cx.notify();
                        });
                    }
                });
            },
        );
        let shown = own.size.width >= px(4.) || own.size.height >= px(4.);
        let edge = div().absolute().left(own.left()).top(own.top()).w(own.size.width).h(own.size.height);
        let edge = edge.when(shown, |own| own.border_1().border_color(theme.primary).rounded(px(t::UIGAP_SIXTH)).bg(theme.selection));
        Some(edge.child(follow.absolute().size_0()))
    }
}

/// Around what something dragged would go to.
fn outline(theme: Theme) -> Div {
    div().absolute().inset_0().rounded(px(t::BORDER_RADIUS)).border_2().border_color(theme.primary)
}

impl Render for FileView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        self.settle(window, cx);
        if !cx.has_active_drag() {
            (self.over, self.spring, self.carrying) = (None, None, false);
        }
        // On photos the keyboard only shows where it is while it's used
        let focused = self.focus.contains_focused(window, cx) && (!self.is_photos() || window.last_input_was_keyboard());
        let shape = self.shape.clone();
        let top = -self.scroll.offset().y;
        // Until it's known how much room there is, it's the window's
        let room = Some(self.scroll.bounds().size.height).filter(|room| *room > px(0.)).unwrap_or(crate::inside(window).size.height);
        let carried = self.lead().filter(|item| self.chosen.contains(&item.key)).map(|item| self.carried(item));
        let near = if self.width > px(0.) { shape.between(top, top + room) } else { 0..0 };
        let more = if self.is_photos() && self.width > px(0.) { shape.between(top - room * MORE, top + room * (1. + MORE)) } else { near.clone() };
        self.get_smalls(more, window.scale_factor(), cx);
        self.settle_preview(window, cx);
        let drawn: Vec<_> = match self.width > px(0.) {
            true => near.map(|place| self.draw_item(place, carried.as_ref(), focused, theme, window, cx)).collect(),
            false => Vec::new(),
        };
        let (gutter, bar) = bar(Scrolled::Part(self.scroll.clone()), Axis::Vertical, "bar", window, cx);
        let (view, width) = (cx.entity(), self.width);
        let measure = canvas(
            move |bounds, _, cx| {
                let room = bounds.size.width - gutter;
                if room != width {
                    cx.defer(move |cx| {
                        view.update(cx, |own, cx| {
                            own.width = room;
                            own.reshape();
                            cx.notify();
                        });
                    });
                }
            },
            |_, _, _, _| {},
        );
        let list = self.own.mode == FileViewMode::List;
        let whole = self.over.as_ref().is_some_and(Option::is_none);
        let scrolled = div()
            .id("files")
            .role(if list { Role::Table } else { Role::ListBox })
            .aria_label(self.own.label.clone())
            .key_context("Files")
            .track_focus(&self.focus)
            .flex_1()
            .min_h_0()
            .w_full()
            .track_scroll(&self.scroll)
            .overflow_y_scroll()
            .on_key_down(cx.listener(|own, event, window, cx| {
                if own.key(event, true, window, cx) {
                    cx.stop_propagation();
                }
            }))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::press))
            .on_mouse_down(MouseButton::Right, cx.listener(Self::menu))
            .on_click(cx.listener(|own, event, _, cx| own.click(event, cx)))
            .when(!self.own.on_put.is_none(), |own| {
                own.on_drag_move(cx.listener(|own, event: &DragMoveEvent<Carried>, window, cx| {
                    let carried = event.drag(cx).clone();
                    own.drag_over(event.event.position, Some(&carried), window, cx);
                }))
                .on_drag_move(cx.listener(|own, event: &DragMoveEvent<ExternalPaths>, window, cx| own.drag_over(event.event.position, None, window, cx)))
                .on_drop(cx.listener(|own, carried: &Carried, window, cx| own.drop(Some(carried), None, window, cx)))
                .on_drop(cx.listener(|own, paths: &ExternalPaths, window, cx| own.drop(None, Some(paths), window, cx)))
            })
            .child(
                div()
                    .relative()
                    .w(self.width)
                    .h(shape.height)
                    .children(drawn)
                    .children(self.draw_headings(&shape, top..top + room, theme))
                    .children(self.draw_lasso(theme, cx)),
            )
            .child(bar);
        let is_open = f32::from(u8::from(self.preview.is_some()));
        let share = toward(
            "preview-share",
            0.,
            is_open,
            t::SHORT_TRANSITION,
            if self.preview.is_some() { t::EASE_EMPHASIZED } else { Ease(0.42, 0., 1., 1.) },
            window,
            cx,
        );
        if self.preview.is_some() || share == 0. {
            self.left = None;
        }
        let over = self.preview.clone().or(self.left.clone());
        div()
            .relative()
            .flex()
            .flex_col()
            .size_full()
            .child(crate::ground(if whole { mix(theme.primary, 0.06, theme.surface) } else { theme.surface.into() }))
            .child(div().absolute().inset_0().child(measure.size_full()))
            .when(list && self.width >= px(NARROW), |own| own.child(div().flex_none().pr(gutter).child(self.draw_head(theme, cx))))
            .child(scrolled)
            .when(whole, |own| own.child(outline(theme).rounded_none()))
            .child(self.above.clone())
            .children(over.map(|own| {
                let own = risen(div(), share, t::UIGAP_HALF).child(own);
                deferred(anchored().position(crate::inside(window).origin + point(px(0.), self.top)).child(own)).with_priority(1)
            }))
    }
}
