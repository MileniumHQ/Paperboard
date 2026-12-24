//! Photos in a window: those of every computer together, or those of a collection.
use jiff::Timestamp;
use paper::{everywhere::key, *};

use super::{
    AlbumInfo, EXTRA, Which,
    asked::{self, Idea},
    made::{Collection, Section, Sums, known, made, years},
    on_clock,
};
use crate::{
    WORDS,
    window::{Act, Computer, Menu, Window, quiet},
    words::{FACTS, FILE, Look, PHOTOS, SEARCH, SQUARE, Seen},
};

/// Where someone is among the photos.
#[derive(Default)]
pub struct Page {
    /// In the collections, and not among all of them.
    pub collections: bool,
    /// All collections of a kind are shown.
    pub section: Option<Section>,
    pub open: Option<Open>,
    /// Photos are being chosen, and how many are.
    pub choosing: bool,
    pub count: usize,
    /// Those there are twice are chosen, except for the one of each to keep.
    pub extra: bool,
    /// The collections there are, and what they were made of.
    sums: Sums,
    all: Vec<Collection>,
    asked: Option<Asked>,
}

/// What someone searches for.
struct Asked {
    text: String,
    which: Which,
    ideas: Vec<Idea>,
}

/// A collection that's open. It's still called what it was once its last photo has left.
pub struct Open {
    pub which: Which,
    name: String,
}

impl Page {
    /// Nothing is chosen where someone goes.
    fn go(&mut self) {
        (self.choosing, self.count, self.extra) = (false, 0, false);
    }

    pub fn show(&mut self, collections: bool) {
        (self.collections, self.section, self.open) = (collections, None, None);
        self.go();
    }

    pub fn show_section(&mut self, section: Option<Section>) {
        (self.section, self.open) = (section, None);
        self.go();
    }

    pub fn open(&mut self, which: Which) {
        if let Some(own) = self.all.iter().find(|own| own.which == which) {
            self.open = Some(Open { which, name: own.name.clone() });
            self.go();
        }
    }

    /// To where the collection is that's open.
    pub fn up(&mut self) {
        let section = self.section.filter(|_| self.open.is_some());
        self.show_section(section);
    }

    pub fn album(&self, id: &str) -> Option<AlbumInfo> {
        self.all.iter().filter_map(|own| own.album.as_ref()).find(|own| own.id == id).cloned()
    }

    pub fn choose(&mut self, on: bool, extra: bool) {
        (self.choosing, self.count, self.extra) = (on, 0, extra);
    }

    /// How many are chosen now. With the last one gone, a press opens a photo again.
    pub fn counted(&mut self, count: usize) {
        (self.choosing, self.count) = (count > 0, count);
        self.extra &= count > 0;
    }

    pub fn all(&self, section: Section) -> impl Iterator<Item = &Collection> {
        self.all.iter().filter(move |own| own.section == section)
    }

    /// Every computer that can be asked has looked through its photos.
    pub(super) fn is_known(&self) -> bool {
        !self.sums.is_empty() && self.sums.iter().all(|(_, sum)| sum.known)
    }

    fn shows_collections(&self) -> bool {
        self.collections && self.open.is_none() && self.asked.as_ref().is_none_or(|own| own.text.trim().is_empty())
    }

    pub(super) fn is_empty(&self) -> bool {
        self.sums.iter().all(|(_, sum)| sum.groups.is_empty())
    }

    /// The photos that are shown, and the key of the view that shows them. While someone types what they search
    /// for it's the same view.
    fn shown(&self) -> (&Which, String) {
        match (&self.asked, &self.open) {
            (Some(own), _) if !own.text.trim().is_empty() => (&own.which, format!("{PHOTOS} {SEARCH}")),
            (_, Some(own)) => (&own.which, format!("{PHOTOS} {}", json(&own.which))),
            _ => (&Which::All, PHOTOS.into()),
        }
    }

    fn ask(&mut self, text: Option<&str>, lang: &str) {
        if self.asked.as_ref().map(|own| own.text.as_str()) != text {
            self.asked = text.map(|text| self.read(text, lang));
            self.go();
        }
    }

    fn read(&self, text: &str, lang: &str) -> Asked {
        let known = known(&self.all, &self.sums);
        let now = on_clock(Timestamp::now().as_millisecond());
        let some = |section, count| self.all(section).take(count).map(|own| Idea { text: own.name.clone(), icon: own.icon });
        let ideas = if !text.trim().is_empty() {
            asked::ideas(text, lang, now, &known)
        } else if self.is_empty() {
            Vec::new()
        } else {
            let summer = Idea { text: WORDS.get(lang, "photos.lastSummer", &[]), icon: "calendar_month" };
            some(Section::Albums, 2).chain(some(Section::Places, 2)).chain(some(Section::Kinds, 1)).chain([summer]).collect()
        };
        Asked { text: text.into(), which: asked::which(text, lang, now, &known, &years(&self.sums)), ideas }
    }

    pub(super) fn troubles(&self) -> Vec<String> {
        self.sums.iter().filter_map(|(_, sum)| sum.trouble.clone()).collect()
    }
}

pub(super) fn json(which: &Which) -> String {
    serde_json::to_string(which).expect("which photos is JSON")
}

impl Window {
    /// What photos add up to is asked of every computer while they're looked at.
    pub fn photos_look(&self) -> Look {
        Look::Photos { lang: self.lang.clone() }
    }

    /// Puts the collections together when a computer has said something else.
    fn collect(&mut self, computers: &[Computer]) {
        let look = self.photos_look();
        let here = computers.iter().filter(|own| own.away.is_none());
        let said = here.filter_map(|own| if let Some(Seen::Photos(sum)) = own.seen(&look) { Some((&own.info.id, sum)) } else { None });
        let page = &mut self.photos;
        if said.clone().eq(page.sums.iter().map(|(id, sum)| (id, sum))) {
            return;
        }
        page.sums = said.map(|(id, sum)| (id.clone(), sum.clone())).collect();
        page.all = made(&page.sums, &self.lang);
        page.asked = page.asked.take().map(|own| page.read(&own.text, &self.lang));
        let Some(open) = &mut page.open else { return };
        if let Some(own) = page.all.iter().find(|own| own.which == open.which) {
            open.name.clone_from(&own.name);
        }
        let same = page.sums.iter().flat_map(|(_, sum)| &sum.albums).filter(|own| open.which == Which::Album(own.info.id.clone()));
        if same.max_by_key(|own| own.info.changed).is_some_and(|own| own.info.deleted) {
            page.up();
        }
    }

    /// Where someone is among the photos, and what's there.
    pub fn photos(&mut self, computers: &[Computer]) -> (Vec<Place>, Vec<Node>) {
        self.collect(computers);
        self.photos.ask(self.finding.as_ref().map(|own| own.words.as_str()), &self.lang);
        let (away, here): (Vec<_>, Vec<_>) = computers.iter().partition(|own| own.away.is_some());
        let page = &self.photos;
        let mut children = nodes![PaperFileBar { key: "bar".into(), photos: true, children: self.photo_tools(), ..Default::default() }];
        if let Some(asked) = page.asked.as_ref().filter(|_| !page.choosing) {
            let row = |row, key: &str, children| PaperFileBar { key: key.into(), photos: true, row, children, ..Default::default() };
            if !asked.ideas.is_empty() {
                children.push(row(FileBarRow::Chips, "ideas", self.ideas(&asked.ideas)).into());
            }
            if !asked.text.trim().is_empty() {
                children.push(row(FileBarRow::Note, "found", nodes![quiet(self.found_note(&away))]).into());
            }
        }
        let known = self.total(&page.shown().1);
        let failed = page.troubles().into_iter().chain(known.failed).collect();
        children.extend(self.warning("photos.failed", failed));
        children.push(if page.shows_collections() { self.collections() } else { self.photo_view(&here) });
        let section = page.section.filter(|_| page.open.is_none()).map(|own| self.say(name_of(own)));
        let here = page.open.as_ref().map(|own| own.name.clone()).or(section).filter(|_| page.collections);
        (here.map(|title| Place { title, on_back: Action::new(Act::PhotosUp) }).into_iter().collect(), children)
    }

    fn photo_view(&self, here: &[&Computer]) -> Node {
        let page = &self.photos;
        let (which, view) = page.shown();
        let is_asked = view.ends_with(SEARCH);
        let on_each = |what: &str| here.iter().map(|own| key(&own.info.id, what)).collect();
        let (icon, title, note) = match is_asked {
            true => ("image_search", "photos.none", "photos.noneNote"),
            false => ("photo_library", "photos.empty", "photos.emptyNote"),
        };
        let empty = PaperEmptyState { icon: icon.into(), title: self.say(title), description: self.say(note), ..Default::default() };
        PaperFileView {
            label: page.open.as_ref().filter(|_| !is_asked).map_or_else(|| self.say("photos.title"), |own| own.name.clone()),
            sources: on_each(FILE),
            facts: on_each(FACTS),
            squares: on_each(SQUARE),
            lists: on_each(&format!("{PHOTOS}/{}", json(which))),
            mode: FileViewMode::Photos,
            headings: which.headings(),
            choosing: page.choosing,
            chosen: self.chosen.clone(),
            chosen_tag: if page.extra { EXTRA.into() } else { String::new() },
            year: self.year,
            on_known: Action::new(Act::Known(view.clone())),
            on_count: Action::new(Act::Counted),
            on_open: Action::new(Act::Open),
            on_delete: Action::new(Act::Trash),
            on_undo: Action::new(Act::Undo(None)),
            on_up: if page.open.is_some() && !is_asked { Action::new(Act::PhotosUp) } else { Action::default() },
            file_menu: self.photo_menu(true),
            several_menu: self.photo_menu(false),
            file_tools: self.file_tools(),
            space_menu: nodes![self.find_item()],
            empty: nodes![empty],
            key: view,
            ..Default::default()
        }
        .into()
    }

    fn photo_tools(&self) -> Vec<Node> {
        let page = &self.photos;
        let words = |key: &str, act: Act| PaperButton { size: ControlSize::Small, ..self.button(key, PaperButtonVariant::Text, key, act) };
        let space = || PaperFlex { grow: true, ..Default::default() };
        let (which, view) = page.shown();
        if page.choosing {
            let title = match page.count {
                0 => self.say("photos.choose"),
                count => WORDS.get(&self.lang, "photos.selected", &[("count", &count)]),
            };
            let title = PaperText { preset: PaperTextPreset::Label, truncate: true, children: title, ..Default::default() };
            let of_chosen = |key: &str, symbol: &str, words: &str, act: Act| PaperButton {
                of: view.clone(),
                disabled: page.count == 0,
                ..self.tool(key, symbol, words, act)
            };
            return nodes![
                self.tool("stop choosing", "close", "common.cancel", Act::Choosing(false)),
                PaperFlex { grow: true, children: nodes![title], ..Default::default() },
                of_chosen("to album", "photo_album", "albums.add", Act::AskAlbum),
                of_chosen("download", "download", "files.download", Act::Download),
                of_chosen("trash", "delete", "files.trash", Act::Trash)
            ];
        }
        if let Some(finding) = &self.finding {
            return nodes![self.find_field(&finding.words, "photos.searchHint"), self.close_search()];
        }
        let mut children = Vec::new();
        if !page.collections || page.open.is_none() && page.section.is_none() {
            let tab = |collections: bool, words: &str| PaperButton {
                key: words.into(),
                pressed: Some(page.collections == collections),
                on_click: Action::new(Act::Collections(collections)),
                children: nodes![self.say(words)],
                ..Default::default()
            };
            let children_ = nodes![tab(false, "photos.all"), tab(true, "collections.title")];
            children.push(PaperButtonGroup { label: self.say("files.view"), size: ControlSize::Small, children: children_ }.into());
        }
        children.push(space().into());
        children.push(PaperButton { keybind: "Mod+F".into(), ..self.tool("find", "search", "photos.search", Act::Find) }.into());
        if page.shows_collections() {
            return children;
        }
        let known = self.total(&view);
        if which.headings() == FileHeadings::Month && known.years.len() > 1 {
            children.push(self.tool("years", "calendar_month", "photos.goToYear", Act::Menu(Menu::Years)).into());
        }
        let album = page.open.as_ref().and_then(|open| page.all.iter().find(|own| own.which == open.which)).and_then(|own| own.album.clone());
        children.extend(album.map(|own| self.tool("album menu", "more_horiz", "collections.options", Act::Menu(Menu::Album(own, true))).into()));
        if *which == Which::Copies {
            children.push(words("collections.selectExtra", Act::ChooseExtra).into());
        }
        if known.count > 0 {
            children.push(words("photos.select", Act::Choosing(true)).into());
        }
        children
    }

    /// The years to go to, the last one first.
    pub fn year_items(&self) -> Vec<Node> {
        let years = self.total(&self.photos.shown().1).years;
        years
            .into_iter()
            .map(|year| PaperContextMenuItem { on_click: Action::new(Act::Year(year)), children: year.to_string(), ..Default::default() }.into())
            .collect()
    }

    /// Ways to go on with what's typed.
    fn ideas(&self, ideas: &[Idea]) -> Vec<Node> {
        let chip = |own: &Idea| PaperChip {
            icon: own.icon.into(),
            children: own.text.clone(),
            on_click: Action::new(Act::Idea(own.text.clone())),
            ..Default::default()
        };
        ideas.iter().map(|own| chip(own).into()).collect()
    }

    /// How many a search found, and where it didn't look.
    fn found_note(&self, away: &[&Computer]) -> String {
        let known = self.total(&self.photos.shown().1);
        let found = if known.whole { WORDS.get(&self.lang, "photos.count", &[("count", &known.count)]) } else { self.say("search.searching") };
        let names: Vec<_> = away.iter().map(|own| own.info.name.as_str()).collect();
        let off = (!names.is_empty()).then(|| WORDS.get(&self.lang, "search.away", &[("computers", &names.join(", "))]));
        [found].into_iter().chain(off).collect::<Vec<_>>().join(" · ")
    }

    fn photo_menu(&self, is_one: bool) -> Vec<Node> {
        let mut items = Vec::new();
        if is_one {
            items.extend(nodes![
                self.item("visibility", "files.open", "Enter", Act::Open),
                PaperContextMenuItem { icon: "check_circle".into(), chooses: true, children: self.say("photos.select"), ..Default::default() },
                self.item("folder", "files.reveal", "", Act::Reveal)
            ]);
        }
        items.push(self.item("photo_album", "albums.add", "", Act::AskAlbum).into());
        if let Which::Album(album) = self.photos.shown().0 {
            items.push(self.item("remove_circle", "albums.remove", "", Act::TakeOut(album.clone())).into());
        }
        items.push(self.download_item(is_one.then_some(FileKind::File)).into());
        items.extend(self.star_items());
        items.extend(nodes![PaperSeparator::default(), self.trash_item()]);
        items
    }
}

pub(super) fn name_of(section: Section) -> &'static str {
    match section {
        Section::Days => "collections.days",
        Section::Albums => "albums.title",
        Section::Trips => "collections.trips",
        Section::Places => "collections.places",
        Section::Kinds => "kinds.title",
        Section::More => "collections.more",
    }
}
