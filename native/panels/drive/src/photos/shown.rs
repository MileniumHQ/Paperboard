//! Photos in a window: those of every computer together, or those of a collection.
use jiff::Timestamp;
use paper::{everywhere::key, *};

use super::{
    AlbumInfo, EXTRA, Which,
    asked::{self, Idea},
    made::{Collection, Section, Sums, known, made, years},
    on_clock,
    people::{Said, Someone, behind, everyone, persons, with_name},
    recognized::{Recognizing, failure},
};
use crate::{
    WORDS,
    problem::Result,
    recognize::Person,
    window::{Act, Computer, Menu, Window, quiet},
    words::{FACTS, FILE, Look, PHOTOS, SEARCH, SQUARE, Seen},
};

/// Photos that show what's searched for this much less than the one that does so best aren't shown, nor those that
/// hardly do at all.
const OF_BEST: f32 = 0.6;
const LEAST_SCORE: f32 = 0.075;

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
    pub(super) recognizing: Recognizing,
    /// Those in the photos, also who's hidden.
    pub people: Vec<Someone>,
    /// What was said of them here, and whether that's new.
    said: Said,
    is_said: bool,
    /// The computers that don't know the last of someone.
    behind: Vec<(String, Person)>,
}

/// What someone searches for.
struct Asked {
    text: String,
    which: Which,
    /// What's shown of it: those that show the words best too, once it's known how well that is. Until then it's
    /// what was found before.
    shown: Option<Which>,
    /// Some computers are still finding that out.
    waits: bool,
    /// Why others can't.
    failed: Vec<String>,
    ideas: Vec<Idea>,
}

/// A collection that's open. It's still called what it was once its last photo has left.
pub struct Open {
    pub which: Which,
    /// Empty for someone who has none.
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

    pub fn someone(&self, which: &Which) -> Option<&Someone> {
        self.people.iter().find(|own| own.is(which))
    }

    /// Who's shown, if it's all photos of someone.
    fn of(&self) -> Option<&Someone> {
        self.open.as_ref().and_then(|own| self.someone(&own.which))
    }

    /// Changes what a person is, on every computer.
    pub fn say_of(&mut self, which: &Which, change: impl FnOnce(Person) -> Person) -> Result<()> {
        let Some(who) = self.people.iter().find(|own| own.is(which)) else { return Ok(()) };
        self.is_said = true;
        self.said.keep(who, change)
    }

    /// Whoever else has this name already.
    pub fn with_name(&self, which: &Which, name: &str) -> Option<Which> {
        with_name(&self.people, self.someone(which)?, name).map(Someone::which)
    }

    /// They're the same as this other one, who has a name.
    pub fn merge(&mut self, which: &Which, into: &Which) -> Result<()> {
        let find = |which: &Which| self.people.iter().find(|own| own.is(which));
        let (Some(who), Some(into)) = (find(which), find(into)) else { return Ok(()) };
        self.is_said = true;
        self.said.merge(who, into)
    }

    /// What computers still have to hear of people.
    pub fn behind(&self) -> &[(String, Person)] {
        &self.behind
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
            (Some(own), _) if !own.text.trim().is_empty() => (own.shown.as_ref().unwrap_or(&own.which), format!("{PHOTOS} {SEARCH}")),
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
        let some = |section, count| self.all(section).filter(|own| !own.name.is_empty()).take(count).map(|own| Idea { text: own.name.clone(), icon: own.icon });
        let ideas = if !text.trim().is_empty() {
            asked::ideas(text, lang, now, &known)
        } else if self.is_empty() {
            Vec::new()
        } else {
            let summer = Idea { text: WORDS.get(lang, "photos.lastSummer", &[]), icon: "calendar_month" };
            some(Section::People, 3).chain(some(Section::Places, 2)).chain(some(Section::Kinds, 1)).chain([summer]).collect()
        };
        let which = asked::which(text, lang, now, &known, &years(&self.sums), self.recognizing.on);
        let shown = self.asked.as_ref().and_then(|own| own.shown.clone()).filter(|_| which.shows().is_some());
        Asked { text: text.into(), waits: which.shows().is_some(), which, shown, failed: Vec::new(), ideas }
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

    /// How well photos show what's searched for is asked too.
    pub fn best_look(&self) -> Option<Look> {
        let which = &self.photos.asked.as_ref()?.which;
        which.shows()?;
        Some(Look::Best { which: json(&which.clone().at_least(Some(-1.))), lang: self.lang.clone() })
    }

    /// Shows those that show it, once every computer has said how well its best one does.
    fn hear_best(&mut self, computers: &[Computer]) {
        let Some(look) = self.best_look() else { return };
        let here = computers.iter().filter(|own| own.away.is_none());
        let said: Vec<_> = here.map(|own| (own, if let Some(Seen::Best(best)) = own.seen(&look) { Some(best) } else { None })).collect();
        let Some(asked) = &mut self.photos.asked else { return };
        asked.failed = said.iter().filter_map(|(own, best)| Some(failure(&self.lang, own, best.as_ref()?.as_ref().err()?))).collect();
        asked.waits = said.iter().any(|own| own.1.is_none());
        if !asked.waits {
            let best = said.iter().filter_map(|own| own.1.and_then(|own| own.as_ref().ok().copied().flatten())).max_by(f32::total_cmp);
            asked.shown = Some(asked.which.clone().at_least(best.map(|own| LEAST_SCORE.max(own * OF_BEST))));
        }
    }

    /// Puts the collections together when a computer has said something else.
    fn collect(&mut self, computers: &[Computer]) {
        let look = self.photos_look();
        let here = computers.iter().filter(|own| own.away.is_none());
        let said = here.filter_map(|own| if let Some(Seen::Photos(sum)) = own.seen(&look) { Some((&own.info.id, sum)) } else { None });
        let page = &mut self.photos;
        let was_on = std::mem::replace(&mut page.recognizing, Recognizing::of(computers, &self.lang)).on;
        let on = page.recognizing.on;
        if !on {
            // Everyone is forgotten
            page.said = Said::default();
            if page.open.as_ref().is_some_and(|own| own.which.is_recognized()) || page.section == Some(Section::People) {
                page.show_section(None);
            }
        }
        if was_on == on && !std::mem::take(&mut page.is_said) && said.clone().eq(page.sums.iter().map(|(id, sum)| (id, sum))) {
            return;
        }
        page.sums = said.map(|(id, sum)| (id.clone(), sum.clone())).collect();
        let persons = persons(&page.sums, &page.said);
        (page.people, page.behind) = if on { (everyone(&page.sums, &page.said, &persons), behind(&page.sums, &persons)) } else { Default::default() };
        let is_deleted = |which: &Which| matches!(which, Which::Person(id) if persons.get(id.as_str()).is_some_and(|own| own.deleted));
        let left = page.open.as_ref().is_some_and(|own| is_deleted(&own.which));
        page.all = made(&page.sums, &page.people, &self.lang);
        if let Some(text) = page.asked.as_ref().map(|own| own.text.clone()) {
            page.asked = Some(page.read(&text, &self.lang));
        }
        let Some(open) = &mut page.open else { return };
        // Whoever they are now, for one who has just got a name or is the same as another
        if let Which::Person(id) = &open.which
            && let Some(now) = page.said.now(id)
        {
            open.which = Which::Person(now.clone());
        } else if left {
            return page.up();
        }
        if let Some(who) = page.people.iter().find(|own| own.is(&open.which)) {
            if who.is_hidden() {
                return page.up();
            }
            open.which = who.which();
        }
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
        self.hear_best(computers);
        let (away, here): (Vec<_>, Vec<_>) = computers.iter().partition(|own| own.away.is_some());
        let page = &self.photos;
        let mut children = nodes![PaperFileBar { key: "bar".into(), photos: true, children: self.photo_tools(), ..Default::default() }];
        if let Some(asked) = page.asked.as_ref().filter(|_| !page.choosing) {
            let row = |row, key: &str, children| PaperFileBar { key: key.into(), photos: true, row, children, ..Default::default() };
            if !asked.ideas.is_empty() {
                children.push(row(FileBarRow::Chips, "ideas", self.ideas(&asked.ideas)).into());
            }
            if !asked.text.trim().is_empty() {
                let progress = page.recognizing.progress.as_ref().map(|own| own.1.clone()).unwrap_or_default();
                let (note, space) = (self.found_note(&away), PaperFlex { grow: true, ..Default::default() });
                if !note.is_empty() || !progress.is_empty() {
                    children.push(row(FileBarRow::Note, "found", nodes![quiet(note), space, quiet(progress)]).into());
                }
            }
            let notice = |key: &str, inside| PaperFlex { key: key.into(), padding: PaperSpacing::Half, children: vec![inside], ..Default::default() };
            children.extend(self.recognition_failed(&asked.failed).map(|own| notice("not recognized", own).into()));
            if !page.recognizing.on && asked.which.has_words() {
                children.push(notice("offer", self.offer()).into());
            }
        }
        let known = self.total(&page.shown().1);
        let failed = page.troubles().into_iter().chain(known.failed).collect();
        children.extend(self.warning("photos.failed", failed));
        children.push(if page.shows_collections() { self.collections() } else { self.photo_view(&here) });
        let section = page.section.filter(|_| page.open.is_none()).map(|own| self.say(name_of(own)));
        let here = page.open.as_ref().map(|own| self.title_of(own)).or(section).filter(|_| page.collections);
        (here.map(|title| Place { title, on_back: Action::new(Act::PhotosUp) }).into_iter().collect(), children)
    }

    fn title_of(&self, open: &Open) -> String {
        if open.name.is_empty() { self.photos.of().map(|own| own.called(&self.lang)).unwrap_or_default() } else { open.name.clone() }
    }

    fn photo_view(&self, here: &[&Computer]) -> Node {
        let page = &self.photos;
        let (which, view) = page.shown();
        let is_asked = view.ends_with(SEARCH);
        let on_each = |what: &str| here.iter().map(|own| key(&own.info.id, what)).collect();
        let (icon, title, note) = match is_asked {
            true if page.recognizing.progress.is_some() => ("image_search", "photos.none", "photos.noneYet"),
            true => ("image_search", "photos.none", "photos.noneNote"),
            false => ("photo_library", "photos.empty", "photos.emptyNote"),
        };
        let empty = PaperEmptyState { icon: icon.into(), title: self.say(title), description: self.say(note), ..Default::default() };
        let empty: Node = match &page.asked {
            Some(own) if is_asked && own.waits => PaperLoader { loader_status: LoaderStatus::Indeterminate, ..Default::default() }.into(),
            _ => empty.into(),
        };
        PaperFileView {
            label: page.open.as_ref().filter(|_| !is_asked).map_or_else(|| self.say("photos.title"), |own| self.title_of(own)),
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
            empty: vec![empty],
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
            return nodes![
                self.find_field(&finding.words, if page.recognizing.on { "photos.searchHintAll" } else { "photos.searchHint" }),
                self.close_search()
            ];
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
        let who = page.of();
        if let Some(who) = who.filter(|own| own.name().is_empty()) {
            let name = self.button("add name", PaperButtonVariant::default(), "people.addName", Act::AskWho(who.which()));
            children.push(PaperButton { size: ControlSize::Small, ..name }.into());
        }
        children.push(space().into());
        children.push(PaperButton { keybind: "Mod+F".into(), ..self.tool("find", "search", "photos.search", Act::Find) }.into());
        if page.shows_collections() {
            let on = page.recognizing.on;
            children.extend(on.then(|| self.tool("recognition menu", "more_horiz", "recognize.options", Act::Menu(Menu::Recognition)).into()));
            return children;
        }
        let known = self.total(&view);
        if which.headings() == FileHeadings::Month && known.years.len() > 1 {
            children.push(self.tool("years", "calendar_month", "photos.goToYear", Act::Menu(Menu::Years)).into());
        }
        let album = page.open.as_ref().and_then(|open| page.all.iter().find(|own| own.which == open.which)).and_then(|own| own.album.clone());
        children.extend(album.map(|own| self.tool("album menu", "more_horiz", "collections.options", Act::Menu(Menu::Album(own, true))).into()));
        children.extend(who.map(|own| self.tool("person menu", "more_horiz", "collections.options", Act::Menu(Menu::Person(own.which(), true))).into()));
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
        let waits = self.photos.asked.as_ref().is_some_and(|own| own.waits);
        if waits || !known.whole {
            return self.say("search.searching");
        }
        let found = (known.count > 0).then(|| WORDS.get(&self.lang, "photos.count", &[("count", &known.count)]));
        let names: Vec<_> = away.iter().map(|own| own.info.name.as_str()).collect();
        let off = (!names.is_empty()).then(|| WORDS.get(&self.lang, "search.away", &[("computers", &names.join(", "))]));
        found.into_iter().chain(off).collect::<Vec<_>>().join(" · ")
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
        let is_asked = self.photos.asked.as_ref().is_some_and(|own| !own.text.trim().is_empty());
        if let Some(person) = self.photos.of().filter(|_| !is_asked).and_then(|own| own.person.as_ref()).filter(|own| !own.name.is_empty()) {
            let words = self.say_of("people.notThem", &person.name);
            items.push(PaperContextMenuItem { children: words, ..self.item("person_remove", "people.notThem", "", Act::NotThem(person.id.clone())) }.into());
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
        Section::People => "people.label",
        Section::Albums => "albums.title",
        Section::Trips => "collections.trips",
        Section::Places => "collections.places",
        Section::Kinds => "kinds.title",
        Section::More => "collections.more",
    }
}
