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
    window::{Act, Computer, Menu, Window, icon, row},
    words::{FACTS, FILE, Look, PHOTOS, SEARCH, SQUARE, STARRED, Seen},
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
    section: Section,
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
            self.open = Some(Open { which, section: own.section, name: own.name.clone() });
            self.go();
        }
    }

    /// To where the collection is that's open.
    pub fn up(&mut self) {
        let section = self.section.filter(|_| self.open.is_some());
        self.show_section(section);
    }

    /// To a step of the way that's shown.
    pub fn go_to(&mut self, step: &str) {
        match step {
            "" => self.show_section(None),
            "section" => self.show_section(self.open.as_ref().map(|own| own.section).or(self.section)),
            _ => {}
        }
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

    pub fn photos(&mut self, computers: &[Computer]) -> Vec<Node> {
        self.collect(computers);
        self.photos.ask(self.finding.as_ref().map(|own| own.words.as_str()), &self.lang);
        let (away, here): (Vec<_>, Vec<_>) = computers.iter().partition(|own| own.away.is_some());
        let mut children = nodes![self.photo_bar()];
        if !away.is_empty() {
            children.push(self.away_note(&away));
        }
        let page = &self.photos;
        let is_all = *page.shown().0 == Which::All && page.collections && page.asked.as_ref().is_none_or(|own| own.text.trim().is_empty());
        children.extend(page.asked.as_ref().filter(|own| !own.ideas.is_empty() && !page.choosing).map(|own| self.ideas(&own.ideas)));
        children.push(if is_all { self.collections() } else { self.photo_view(&here) });
        children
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
            key: view,
            label: page.open.as_ref().filter(|_| !is_asked).map_or_else(|| self.say("photos.title"), |own| own.name.clone()),
            sources: on_each(FILE),
            facts: on_each(FACTS),
            squares: on_each(SQUARE),
            lists: on_each(&format!("{PHOTOS}/{}", json(which))),
            mode: FileViewMode::Photos,
            headings: match which {
                Which::Added => FileHeadings::Nothing,
                Which::Copies => FileHeadings::Moment,
                _ => FileHeadings::Month,
            },
            choosing: page.choosing,
            chosen_tag: if page.extra { EXTRA.into() } else { String::new() },
            on_count: Action::new(Act::Counted),
            on_open: Action::new(Act::Open),
            on_delete: Action::new(Act::Trash),
            on_copy: Action::new(Act::Copy),
            on_undo: Action::new(Act::Undo),
            on_up: if page.open.is_some() && !is_asked { Action::new(Act::PhotosUp) } else { Action::default() },
            file_menu: self.photo_menu(1),
            several_menu: self.photo_menu(2),
            file_tools: self.file_tools(),
            space_menu: if self.finding.is_none() { nodes![self.find_item()] } else { Vec::new() },
            empty: nodes![empty],
            ..Default::default()
        }
        .into()
    }

    fn photo_bar(&self) -> Node {
        let page = &self.photos;
        let way = |items| PaperBreadcrumbs {
            key: "way".into(),
            label: self.say("photos.title"),
            items,
            on_navigate: Action::new(Act::PhotosGo),
            ..Default::default()
        };
        let crumb = |value: &str, label| Crumb { value: value.into(), label };
        let space = |children| PaperFlex { grow: true, children, ..Default::default() };
        let words = |key: &str, act: Act| PaperButton { icon: false, title: String::new(), children: nodes![self.say(key)], ..self.tool(key, "", key, act) };
        let find = self.tool("find", "search", "photos.search", Act::Find);
        let (which, view) = page.shown();
        let children = if page.choosing {
            let title = match page.count {
                0 => self.say("photos.choose"),
                count => WORDS.get(&self.lang, "photos.selected", &[("count", &count)]),
            };
            let of_chosen = |key: &str, symbol: &str, words: &str, act: Act| PaperButton {
                of: view.clone(),
                disabled: page.count == 0,
                ..self.tool(key, symbol, words, act)
            };
            nodes![
                self.tool("stop choosing", "close", "common.cancel", Act::Choosing(false)),
                space(nodes![way(vec![crumb("", title)])]),
                of_chosen("to album", "photo_album", "albums.add", Act::AskAlbum),
                of_chosen("download", "download", "files.download", Act::Download),
                of_chosen("trash", "delete", "files.trash", Act::Trash)
            ]
        } else if let Some(finding) = &self.finding {
            self.find_field(finding, "photos.searchHint")
        } else if page.open.is_some() || page.section.is_some() {
            let mut way_there = vec![crumb("", self.say("collections.title"))];
            let section = page.open.as_ref().map(|own| own.section).or(page.section);
            let named = section.filter(|own| ![Section::Kinds, Section::More].contains(own));
            way_there.extend(named.map(|own| crumb("section", self.say(name_of(own)))));
            way_there.extend(page.open.as_ref().map(|own| crumb("open", own.name.clone())));
            let mut children = nodes![space(nodes![way(way_there)]), find];
            if let Some(album) = page.open.as_ref().and_then(|open| page.all.iter().find(|own| own.which == open.which)).and_then(|own| own.album.clone()) {
                children.push(self.tool("album menu", "more_horiz", "albums.options", Act::Menu(Menu::Album(album, true))).into());
            }
            if *which == Which::Copies {
                children.push(words("collections.selectExtra", Act::ChooseExtra).into());
            }
            if page.open.is_some() {
                children.push(words("photos.select", Act::Choosing(true)).into());
            }
            children
        } else {
            let tab = |collections: bool, key: &str| {
                let on = page.collections == collections;
                let variant = if on { PaperButtonVariant::Primary } else { PaperButtonVariant::Text };
                PaperButton { variant, pressed: Some(on), ..words(key, Act::Collections(collections)) }
            };
            let tabs = row(PaperSpacing::Onefourth, nodes![tab(false, "photos.all"), tab(true, "collections.title")]);
            let mut children = nodes![space(nodes![tabs]), find];
            if !page.collections {
                children.push(words("photos.select", Act::Choosing(true)).into());
            }
            children
        };
        PaperFlex { key: "bar".into(), padding: PaperSpacing::Half, ..row(PaperSpacing::Half, children) }.into()
    }

    /// Ways to go on with what's typed.
    fn ideas(&self, ideas: &[Idea]) -> Node {
        let chip = |own: &Idea| PaperChip {
            icon: own.icon.into(),
            children: own.text.clone(),
            on_click: Action::new(Act::Idea(own.text.clone())),
            ..Default::default()
        };
        let children = ideas.iter().map(|own| chip(own).into()).collect();
        let padding_x = Some(PaperSpacing::Full);
        PaperFlex { key: "ideas".into(), padding: PaperSpacing::Threefourths, padding_x, scrollable: true, ..row(PaperSpacing::Half, children) }.into()
    }

    fn photo_menu(&self, count: usize) -> Vec<Node> {
        let mut items = Vec::new();
        if count == 1 {
            items.extend(nodes![self.item("visibility", "files.open", "Enter", Act::Open), self.item("folder", "files.reveal", "", Act::Reveal)]);
        }
        items.push(self.item("photo_album", "albums.add", "", Act::AskAlbum).into());
        if let Some(Open { which: Which::Album(album), .. }) = &self.photos.open {
            items.push(self.item("remove_circle", "albums.remove", "", Act::TakeOut(album.clone())).into());
        }
        let star = |on: bool, words: &str| PaperContextMenuItem { tag: STARRED.into(), untagged: on, ..self.item("star", words, "", Act::Star(on)) };
        items.extend(nodes![
            self.item("download", if count == 1 { "files.download" } else { "files.downloadZip" }, "", Act::Download),
            star(true, "starred.add"),
            star(false, "starred.remove"),
            self.item("content_copy", "files.copy", "Mod+C", Act::Copy),
            PaperSeparator::default(),
            PaperContextMenuItem { danger: true, ..self.item("delete", "files.trash", "Delete", Act::Trash) }
        ]);
        items
    }

    /// Says that what's shown isn't all there is.
    fn away_note(&self, away: &[&Computer]) -> Node {
        let names: Vec<_> = away.iter().map(|own| own.info.name.as_str()).collect();
        let children = WORDS.get(&self.lang, "search.away", &[("computers", &names.join(", "))]);
        let note = PaperText { preset: PaperTextPreset::Caption, color: Some(PaperColor::TextMuted), children, ..Default::default() };
        let children = nodes![PaperIcon { color: Some(PaperColor::TextMuted), ..icon("cloud_off") }, note];
        PaperFlex { key: "away".into(), padding: PaperSpacing::Half, padding_x: Some(PaperSpacing::Full), ..row(PaperSpacing::Half, children) }.into()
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
