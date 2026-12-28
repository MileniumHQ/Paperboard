//! The Panel Library: every panel there is, and a page for each.
use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

use fetch::{Trouble, Url};
use jiff::Timestamp;
use paper::{panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    select,
    sync::{Semaphore, mpsc::UnboundedSender, watch},
};

use crate::{News, Over, Window, icon, own::Own, paperboard::Paperboard, upload};

/// How many pictures are on their way at once.
const AT_ONCE: usize = 8;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// The page of this one.
    Show(String),
    Add(String),
    Open(String),
    /// A picture, larger.
    Look,
    LookAway,
    /// Reads what there is again.
    Again,
}

/// What one window shows of it.
#[derive(Default)]
pub struct Place {
    /// The ID of the one whose page it is.
    pub panel: Option<String>,
    /// The order that they're in: one that's added stays where it was.
    order: Vec<String>,
    looks: Option<usize>,
}

/// What the registry says of a panel. A picture is anywhere in the registry itself, or isn't shown.
#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Record {
    name: String,
    description: String,
    publisher: String,
    icon_url: String,
    updated_at: String,
    store: Value,
}

/// Its page, in one language.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
struct Store {
    about: String,
    services: Vec<Row>,
    credits: Vec<Row>,
    requirements: Vec<Row>,
    screenshots: Vec<Screenshot>,
}

#[derive(Clone, Deserialize)]
struct Row {
    name: String,
    detail: String,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
struct Screenshot {
    light: String,
    dark: String,
    alt: String,
}

pub struct Published {
    record: Record,
    /// By language.
    stores: BTreeMap<String, Store>,
    /// Empty when there's no build for this kind of computer.
    version: String,
    size: Option<u64>,
    /// In milliseconds since 1970.
    updated: Option<u64>,
}

pub type Shelf = BTreeMap<String, Published>;

/// What came of something that goes on.
pub enum Heard {
    Shelf(Result<Shelf, Trouble>),
    /// By its address. None when it can't be had.
    Picture(String, Option<Vec<u8>>),
    /// How far one is that's added, from 0 to 1.
    Far(String, f64),
    /// For the window that it was added in, and why it wasn't.
    Added(u64, String, Option<String>),
}

pub struct Library {
    banner: String,
    shelf: Option<Shelf>,
    /// Why that couldn't be read the last time.
    why: Option<Trouble>,
    /// It's to be read, or is.
    wanted: bool,
    reads: bool,
    /// Those on their way, by ID.
    adding: BTreeMap<String, Option<f64>>,
    /// By address. None while it's on its way, and when it can't be had.
    pictures: HashMap<String, Option<String>>,
    few: Arc<Semaphore>,
    news: UnboundedSender<News>,
}

/// What a window says of one.
struct Entry<'a> {
    id: &'a str,
    name: &'a str,
    description: &'a str,
    publisher: &'a str,
    version: &'a str,
    icon: String,
    here: bool,
    /// Someone added it from a file of their own.
    uploaded: bool,
    published: Option<&'a Published>,
    store: Option<&'a Store>,
}

fn act(act: Act) -> Action {
    Action::new(crate::Act::Library(act))
}

fn subtle(size: u8, children: String) -> Node {
    PaperText { size: Some(size), color: Some(PaperColor::TextSubtle), children, ..Default::default() }.into()
}

/// All that the registry has.
async fn read(registry: String) -> Result<Shelf, Trouble> {
    let (panels, packages) = (format!("{registry}/panels/index.json"), format!("{registry}/package/index.json"));
    let (panels, mut packages) = tokio::try_join!(fetch::json::<BTreeMap<String, Value>>(&panels), fetch::json::<BTreeMap<String, Value>>(&packages))?;
    let inside = |address: &mut String| {
        let origin = |address: &str| Url::parse(address).ok().map(|own| own.origin());
        if !address.is_empty() && origin(address) != origin(&registry) {
            address.clear();
        }
    };
    let publish = |(id, record): (String, Value)| {
        let package = packages.remove(&id).unwrap_or_default();
        let build = &package["platforms"][place::system()];
        let mut record: Record = serde_json::from_value(record).inspect_err(|error| eprintln!("{id} can't be read: {error}")).ok()?;
        inside(&mut record.icon_url);
        let mut english = record.store.take();
        let languages = english.as_object_mut().and_then(|own| own.remove("languages")).unwrap_or_default();
        let translated = languages.as_object().into_iter().flatten().map(|(lang, own)| {
            let mut store = english.clone();
            if let (Some(store), Some(own)) = (store.as_object_mut(), own.as_object()) {
                store.extend(own.clone());
            }
            (lang.clone(), store)
        });
        let all: Vec<_> = translated.chain([("en".into(), english.clone())]).collect();
        let stores = all.into_iter().filter(|(_, store)| store.is_object()).filter_map(|(lang, store)| {
            let mut store: Store = serde_json::from_value(store).inspect_err(|error| eprintln!("the page of {id} can't be read: {error}")).ok()?;
            for own in &mut store.screenshots {
                inside(&mut own.light);
                inside(&mut own.dark);
            }
            store.screenshots.retain(|own| !own.light.is_empty());
            Some((lang, store))
        });
        let updated = record.updated_at.parse::<Timestamp>().ok().and_then(|time| time.as_millisecond().try_into().ok());
        let version = package["version"].as_str().filter(|_| build.is_object()).unwrap_or_default().into();
        Some((id.clone(), Published { stores: stores.collect(), version, size: build["size"].as_u64(), updated, record }))
    };
    Ok(panels.into_iter().filter_map(publish).collect())
}

impl Place {
    pub fn new(panel: &str) -> Self {
        Self { panel: Some(panel.into()).filter(|id: &String| !id.is_empty()), ..Default::default() }
    }
}

impl Library {
    pub fn new(panel: &mut Panel, news: UnboundedSender<News>) -> Self {
        Self {
            banner: panel.picture(include_bytes!("../art/library.webp").as_slice()),
            shelf: None,
            why: None,
            wanted: false,
            reads: false,
            adding: BTreeMap::new(),
            pictures: HashMap::new(),
            few: Arc::new(Semaphore::new(AT_ONCE)),
            news,
        }
    }

    /// Someone opens it. What it last had stays until there's news.
    pub fn open(&mut self) {
        self.wanted = true;
        // Those that couldn't be had may be there now
        self.pictures.retain(|_, own| own.is_some());
    }

    fn tell(&self, heard: impl Future<Output = Heard> + Send + 'static) {
        let news = self.news.clone();
        // quiet: fails only when the panel itself is ending
        tokio::spawn(async move { drop(news.send(News::Library(heard.await))) });
    }

    fn entries<'a>(&'a self, own: &'a Own, lang: &str) -> Vec<Entry<'a>> {
        let parts = || own.parts().iter().filter(|part| part.info.id != PAPERBOARD_ITSELF && !is_own(&part.info.id));
        let or = |own: &'a str, other: &'a str| if own.is_empty() { other } else { own };
        let mut all: Vec<_> = self
            .shelf
            .iter()
            .flatten()
            .filter_map(|(id, published)| {
                let (here, record) = (parts().find(|part| part.info.id == *id).map(|part| &part.info), &published.record);
                // Nothing that's published is about that one
                if here.is_some_and(|info| info.uploaded) {
                    return None;
                }
                let of = |own: fn(&'a PanelInfo, &str) -> &'a str| here.map_or("", |info| own(info, lang));
                (here.is_some() || !published.version.is_empty()).then(|| Entry {
                    id,
                    name: or(of(PanelInfo::name_in), or(&record.name, id)),
                    description: or(of(PanelInfo::description_in), &record.description),
                    publisher: or(of(|info, _| &info.publisher), &record.publisher),
                    version: or(of(|info, _| &info.version), &published.version),
                    icon: own.icon(id).map(String::from).or_else(|| self.pictures.get(&record.icon_url).cloned().flatten()).unwrap_or_default(),
                    here: here.is_some(),
                    uploaded: false,
                    store: lang::closest(&published.stores, lang),
                    published: Some(published),
                })
            })
            .collect();
        // One that only this person has
        let others = parts().map(|part| &part.info).filter(|info| self.shelf.as_ref().is_some_and(|shelf| info.uploaded || !shelf.contains_key(&info.id)));
        all.extend(others.map(|info| Entry {
            id: &info.id,
            name: info.name_in(lang),
            description: info.description_in(lang),
            publisher: &info.publisher,
            version: &info.version,
            icon: own.icon(&info.id).unwrap_or_default().into(),
            here: true,
            uploaded: info.uploaded,
            published: None,
            store: None,
        }));
        all
    }

    /// Gets what the windows that show it need.
    pub fn settle(&mut self, panel: &mut Panel, own: &Own, windows: &mut HashMap<u64, Window>) {
        let shows = |window: &Window| matches!(window.over, Over::Library);
        if !windows.values().any(shows) {
            for name in self.pictures.drain().filter_map(|(_, name)| name) {
                panel.forget_picture(&name);
            }
            return;
        }
        if self.wanted
            && !self.reads
            && let Some(registry) = own.address("registry")
        {
            (self.wanted, self.reads) = (false, true);
            let registry = registry.trim_end_matches('/').to_string();
            self.tell(async move { Heard::Shelf(read(registry).await) });
        }
        if self.shelf.is_none() {
            return;
        }
        let mut wanted = Vec::new();
        for window in windows.values_mut().filter(|window| shows(window)) {
            let entries = self.entries(own, &window.lang);
            let place = &mut window.library;
            // New ones are first when it opens, and one that turns up later is last
            let mut new: Vec<_> = entries.iter().filter(|own| !place.order.iter().any(|id| id == own.id)).collect();
            new.sort_by_cached_key(|own| (own.here, own.name.to_lowercase(), own.id));
            place.order.extend(new.iter().map(|own| own.id.to_string()));
            for entry in &entries {
                let shots = entry.store.map(|own| own.screenshots.as_slice()).unwrap_or_default();
                let seen = if place.panel.as_deref() == Some(entry.id) { shots.len() } else { 1 };
                wanted.extend(shots.iter().take(seen).flat_map(|own| [own.light.clone(), own.dark.clone()]));
                wanted.extend(entry.published.map(|own| own.record.icon_url.clone()).filter(|_| entry.icon.is_empty()));
            }
        }
        for address in wanted {
            if address.is_empty() || self.pictures.contains_key(&address) {
                continue;
            }
            self.pictures.insert(address.clone(), None);
            let few = self.few.clone();
            self.tell(async move {
                let _one = few.acquire().await;
                let picture = fetch::bytes(&address).await.inspect_err(|error| eprintln!("no picture for the library: {error}")).ok();
                Heard::Picture(address, picture)
            });
        }
    }

    pub fn act(&mut self, panel: &mut Panel, paperboard: &mut Paperboard, view: u64, window: &mut Window, act: Act, value: &Value) {
        match act {
            Act::Show(id) => window.library.panel = Some(id),
            Act::Add(id) if !self.adding.contains_key(&id) => {
                self.adding.insert(id.clone(), None);
                let (far, mut seen) = watch::channel(0.);
                let mut asked = Box::pin(paperboard.run(panel, &panel.own().clone(), &window.lang, "add-panel", json!({ "panel": id }), far));
                let news = paperboard.news.clone();
                tokio::spawn(async move {
                    // quiet: fails only when the panel itself is ending
                    let tell = |heard| drop(news.send(News::Library(heard)));
                    let went = loop {
                        select! {
                            went = &mut asked => break went,
                            Ok(()) = seen.changed() => tell(Heard::Far(id.clone(), *seen.borrow_and_update())),
                        }
                    };
                    tell(Heard::Added(view, id, went.err()));
                });
            }
            Act::Add(_) => {}
            Act::Open(panel_id) => panel.say(view, &ViewMessage::Open { panel: panel_id, at: String::new(), with: None }),
            Act::Look => window.library.looks = value.as_u64().map(|place| place as usize),
            Act::LookAway => window.library.looks = None,
            Act::Again => self.open(),
        }
    }

    pub fn on_news(&mut self, panel: &mut Panel, windows: &HashMap<u64, Window>, own: &Own, heard: Heard) {
        match heard {
            Heard::Shelf(went) => {
                self.reads = false;
                self.why = match went {
                    Ok(shelf) => {
                        self.shelf = Some(shelf);
                        None
                    }
                    Err(why) => Some(why),
                };
            }
            Heard::Picture(address, file) => {
                if let Some(place) = self.pictures.get_mut(&address) {
                    *place = file.map(|file| panel.picture(file));
                }
            }
            Heard::Far(id, far) => drop(self.adding.insert(id, Some(far))),
            Heard::Added(view, id, why) => {
                self.adding.remove(&id);
                if let (Some(window), Some(why)) = (windows.get(&view), why) {
                    let name = self.entries(own, &window.lang).into_iter().find(|own| own.id == id).map_or(id.clone(), |own| own.name.into());
                    window.toast(panel, view, ToastVariant::Danger, window.say_with("library.addFailed", &[("name", &name)]), why);
                }
            }
        }
    }

    pub fn draw(&self, panel: &Panel, window: &Window, own: &Own) -> Vec<Node> {
        let place = &window.library;
        let entries = self.entries(own, &window.lang);
        let entry = entries.iter().find(|own| Some(own.id) == place.panel.as_deref());
        let failed = |key: &str, why: &Trouble, fill| PaperError {
            title: window.say(key),
            error: why.say(&window.lang),
            fill,
            action: window.say("preferences.tryAgain"),
            busy: self.reads,
            on_action: act(Act::Again),
        };
        let children = match (&self.shelf, &self.why, entry) {
            (None, Some(why), _) => nodes![failed("library.loadFailed", why, true)],
            (None, None, _) => {
                let progress = PaperFlex { width: Some(PaperSize::FieldWide), children: nodes![PaperProgress::default()], ..Default::default() };
                let children = nodes![subtle(4, window.say("library.loading")), progress];
                nodes![PaperFlex {
                    key: "loading".into(),
                    grow: true,
                    align: Align::Center,
                    justify: Justify::Center,
                    gap: PaperSpacing::Full,
                    children,
                    ..Default::default()
                }]
            }
            (Some(_), _, Some(entry)) => {
                let page = PaperFlex { key: "page".into(), gap: PaperSpacing::Double, children: self.page(window, entry), ..Default::default() };
                nodes![PaperPage { key: entry.id.into(), children: nodes![page], ..Default::default() }]
            }
            (Some(_), why, None) => {
                let mut children =
                    nodes![PaperImage { src: self.banner.clone(), alt: window.say("library.bannerAlt"), plain: true, round: true, ..Default::default() }];
                children.extend(why.as_ref().map(|why| failed("library.refreshFailed", why, false).into()));
                if entries.is_empty() {
                    let (title, description) = (window.say("library.empty"), window.say("library.emptyHint"));
                    children.push(PaperEmptyState { icon: "dashboard".into(), title, description, ..Default::default() }.into());
                }
                let cards = place.order.iter().filter_map(|id| entries.iter().find(|own| own.id == id)).map(|own| self.card(window, own)).collect();
                children.push(PaperGrid { key: "panels".into(), min: Some(PaperSize::CardMin), even: true, children: cards, ..Default::default() }.into());
                nodes![PaperPage { key: "library".into(), children, ..Default::default() }]
            }
        };
        let modal = PaperModal {
            key: "library".into(),
            title: window.say("library.title"),
            size: ModalSize::Full,
            fill: true,
            crumbs: entry.map(|own| own.name.into()).into_iter().collect(),
            on_navigate: Action::new(crate::Act::GoUp),
            on_back: if entry.is_some() { Action::new(crate::Act::GoUp) } else { Action::default() },
            on_close: Action::new(crate::Act::Close),
            children,
            footer: if entry.is_none() { window.upload.footer(window) } else { Vec::new() },
            ..Default::default()
        };
        let looks = entry.zip(place.looks).and_then(|(entry, looks)| self.shots(window, entry).into_iter().nth(looks));
        let larger = looks.map(|own| PaperModal {
            key: "picture".into(),
            title: own.alt.clone(),
            size: ModalSize::Full,
            on_close: act(Act::LookAway),
            children: nodes![PaperImage { src: own.src, dark: own.dark, alt: own.alt, plain: true, ..Default::default() }],
            ..Default::default()
        });
        [Some(modal), larger, window.upload.draw(panel, window)].into_iter().flatten().map(Node::from).collect()
    }

    fn picture(&self, address: &str) -> String {
        self.pictures.get(address).cloned().flatten().unwrap_or_default()
    }

    fn shots(&self, window: &Window, entry: &Entry) -> Vec<Shot> {
        let shots = entry.store.map(|own| own.screenshots.iter()).into_iter().flatten().enumerate();
        shots
            .map(|(place, own)| {
                let unnamed = || window.say_with("library.screenshot", &[("name", &entry.name), ("number", &(place + 1))]);
                Shot { src: self.picture(&own.light), dark: self.picture(&own.dark), alt: if own.alt.is_empty() { unnamed() } else { own.alt.clone() } }
            })
            .collect()
    }

    fn publisher(window: &Window, entry: &Entry) -> String {
        if entry.publisher.is_empty() { window.say("library.noPublisher") } else { entry.publisher.into() }
    }

    fn version(window: &Window, version: &str) -> String {
        if version.is_empty() { window.say("library.unknown") } else { window.say_with("library.version", &[("version", &version)]) }
    }

    fn card(&self, window: &Window, entry: &Entry) -> Node {
        let shot = self.shots(window, entry).into_iter().next().unwrap_or_default();
        let badge = if self.adding.contains_key(entry.id) {
            Some(PaperBadge { variant: PaperBadgeVariant::Monochrome, children: window.say("library.addingBadge"), ..Default::default() })
        } else {
            entry.here.then(|| {
                let (icon, words) = if entry.uploaded { ("upload_file", "library.uploaded") } else { ("check", "library.added") };
                PaperBadge { variant: PaperBadgeVariant::Monochrome, icon: icon.into(), children: window.say(words) }
            })
        };
        PaperMediaCard {
            key: entry.id.into(),
            banner: shot.src,
            banner_dark: shot.dark,
            banner_top: true,
            plain_icon: true,
            picture: entry.icon.clone(),
            symbol: "dashboard".into(),
            title: entry.name.into(),
            description: entry.description.into(),
            badge: badge.into_iter().map(Node::from).collect(),
            footer_left: vec![subtle(2, Self::publisher(window, entry))],
            footer_right: vec![subtle(2, if entry.version.is_empty() { "–".into() } else { Self::version(window, entry.version) })],
            on_click: act(Act::Show(entry.id.into())),
            ..Default::default()
        }
        .into()
    }

    fn page(&self, window: &Window, entry: &Entry) -> Vec<Node> {
        let picture: Node =
            if entry.icon.is_empty() { icon("dashboard").into() } else { PaperImage { src: entry.icon.clone(), plain: true, ..Default::default() }.into() };
        let name = PaperText { size: Some(12), weight: Some(800), family: TextFamily::Rounded, children: entry.name.into(), ..Default::default() };
        let description = if entry.description.is_empty() { window.say("library.noDescription") } else { entry.description.into() };
        let words = nodes![name, subtle(4, description)];
        let words = PaperFlex { key: "words".into(), grow: true, gap: PaperSpacing::Onefourth, children: words, ..Default::default() };
        let done: Node = match self.adding.get(entry.id) {
            Some(far) => PaperProgress { value: far.map(|far| (far * 100.) as f32), ..Default::default() }.into(),
            None => {
                let (variant, symbol, key, on) = match entry.here {
                    true => (PaperButtonVariant::Brand, "open_in_new", "library.open", Act::Open(entry.id.into())),
                    false => (PaperButtonVariant::Primary, "add", "library.add", Act::Add(entry.id.into())),
                };
                let children = nodes![icon(symbol), window.say(key)];
                PaperButton {
                    key: "do".into(),
                    size: ControlSize::Large,
                    variant,
                    effect: true,
                    full_width: true,
                    on_click: act(on),
                    children,
                    ..Default::default()
                }
                .into()
            }
        };
        let hero = PaperFlex {
            key: "hero".into(),
            direction: FlexDirection::Row,
            align: Align::Center,
            gap: PaperSpacing::Sixfourths,
            children: nodes![
                PaperFlex { width: Some(PaperSize::FieldMedium), children: vec![picture], ..Default::default() },
                words,
                PaperFlex { width: Some(PaperSize::Field), children: vec![done], ..Default::default() }
            ],
            ..Default::default()
        };
        let mut children = nodes![hero];
        if entry.uploaded {
            children.push(upload::notice(window).into());
        }
        let shots = self.shots(window, entry);
        if !shots.is_empty() {
            let gallery = PaperGallery {
                key: "screenshots".into(),
                label: window.say("library.screenshots"),
                previous: window.say("library.previousScreenshot"),
                next: window.say("library.nextScreenshot"),
                pictures: shots,
                on_open: act(Act::Look),
            };
            children.push(gallery.into());
        }
        let store = entry.store.cloned().unwrap_or_default();
        if !store.about.is_empty() {
            children.push(PaperMarkdown { text: store.about, ..Default::default() }.into());
        }
        let row = |key: &str, detail: String| Row { name: window.say(&format!("library.{key}")), detail };
        let latest = entry.published.map(|own| own.version.as_str()).filter(|version| entry.here && !version.is_empty() && *version != entry.version);
        let information = [
            Some(row("publisher", Self::publisher(window, entry))),
            entry.published.and_then(|own| own.size).map(|size| row("size", lang::size(&window.lang, size))),
            Some(row(if entry.here { "installed" } else { "versionRow" }, Self::version(window, entry.version))),
            latest.map(|version| row("latest", Self::version(window, version))),
            entry.published.and_then(|own| own.updated).map(|time| row("updated", lang::date_only(time))),
        ];
        let parts = [
            ("memory", "requirements", store.requirements),
            ("public", "services", store.services),
            ("favorite", "credits", store.credits),
            ("info", "information", information.into_iter().flatten().collect()),
        ];
        for (symbol, key, rows) in parts.into_iter().filter(|(.., rows)| !rows.is_empty()) {
            let row = |row: Row| {
                let detail = PaperText { size: Some(4), align: Align::End, break_word: true, children: row.detail, ..Default::default() };
                PaperFlex {
                    direction: FlexDirection::Row,
                    align: Align::Baseline,
                    justify: Justify::SpaceBetween,
                    gap: PaperSpacing::Full,
                    children: nodes![subtle(4, row.name), detail],
                    ..Default::default()
                }
                .into()
            };
            let header = PaperSectionHeader { icon: symbol.into(), title: window.say(&format!("library.{key}")), ..Default::default() };
            let card = PaperCard {
                padding: Some(PaperSpacing::Sixfourths),
                gap: PaperSpacing::Half,
                children: rows.into_iter().map(row).collect(),
                ..Default::default()
            };
            children.push(PaperFlex { key: key.into(), gap: PaperSpacing::Half, children: nodes![header, card], ..Default::default() }.into());
        }
        children
    }
}
