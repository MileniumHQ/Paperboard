//! What a window shows of a server's add-ons, and of the library that more come from.
use std::path::Path;

use paper::{
    lang::{day, grouped},
    *,
};

use crate::{
    WORDS,
    games::{AddonKind, Addons},
    window::{Act, Computer, Dialog, Window, find, icon, row},
    words::{Addon, Errand, Known, Look, Offer, Project, Release, Seen, Server, Shelf, Status, To, Wanted},
};

/// How many of the library's are shown, and how many more each time.
const SOME: u32 = 30;

/// What someone looks for in the library.
#[derive(Default)]
pub struct Library {
    pub kind: String,
    pub typed: String,
    many: u32,
    /// What was found last, until there's something new.
    last: Vec<Offer>,
}

impl Library {
    pub fn of(kind: String, typed: String) -> Self {
        Self { kind, typed, many: SOME, last: Vec::new() }
    }

    pub fn more(&mut self) {
        self.many += SOME;
    }
}

/// What a dialog is about: one of the library's, or a file that it doesn't have.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Shown {
    pub server: String,
    pub kind: String,
    /// Empty when it's a file.
    pub project: String,
    pub file: String,
    /// Those that come along because someone wants that.
    pub too: Vec<String>,
}

impl Shown {
    fn is(&self, own: &Addon) -> bool {
        let project = own.known.as_ref().map(|known| known.offer.project.as_str());
        own.kind == self.kind && if self.project.is_empty() { own.file == self.file } else { project == Some(&self.project) }
    }
}

pub fn avatar(src: &str, symbol: &str, size: AvatarSize) -> Node {
    PaperAvatar { src: src.into(), size, shape: AvatarShape::Square, fallback_icon: symbol.into(), ..Default::default() }.into()
}

fn updates(shelf: &Shelf) -> Vec<Wanted> {
    let wanted = |own: &Addon| {
        let known = own.known.as_ref()?;
        Some(Wanted { kind: own.kind.clone(), project: known.offer.project.clone(), release: known.update.as_ref()?.0.clone() })
    };
    shelf.all.iter().filter_map(wanted).filter(|own| !shelf.going.contains(&own.project)).collect()
}

/// The key of the words for when this can't be done.
pub fn failed(errand: &Errand) -> &'static str {
    match errand {
        Errand::Get(_) | Errand::Link { .. } => "errors.addon.get",
        Errand::Remove { .. } => "errors.addon.remove",
        Errand::Add { .. } => "errors.addon.add",
    }
}

impl Window {
    pub fn addons_of(server: &Server) -> Option<(&'static dyn Addons, Vec<&'static AddonKind>)> {
        let addons = Self::game(server)?.runs?.addons()?;
        Some((addons, addons.kinds(&server.choice.software)))
    }

    fn look_at_addons(&self, server: &Server) -> Look {
        Look::Addons { server: server.id.clone(), lang: self.lang.clone() }
    }

    fn shelf_of<'a>(&self, computer: &'a Computer, server: &Server) -> Option<&'a Shelf> {
        if let Some(Seen::Addons(shelf)) = computer.seen(&self.look_at_addons(server)) { Some(shelf) } else { None }
    }

    fn look_at_library(&self, server: &Server) -> Option<Look> {
        let Library { kind, typed, many, .. } = self.library.as_ref()?;
        Some(Look::Library { server: server.id.clone(), kind: kind.clone(), typed: typed.trim().into(), many: *many, lang: self.lang.clone() })
    }

    /// What the dialog that's open is about.
    fn look_at_project(&self, computer: &Computer, server: &Server) -> Option<Look> {
        let Some(Dialog::Addon(shown)) = &self.dialog else { return None };
        if shown.project.is_empty() {
            return None;
        }
        let has = self.shelf_of(computer, server)?.all.iter().find(|own| shown.is(own));
        let release = has.and_then(|own| Some(own.known.as_ref()?.update.as_ref()?.0.clone())).unwrap_or_default();
        let wanted = Wanted { kind: shown.kind.clone(), project: shown.project.clone(), release };
        Some(Look::Project { server: server.id.clone(), wanted, lang: self.lang.clone() })
    }

    pub fn looks_at_addons(&self, computer: &Computer, server: &Server) -> Vec<Look> {
        [Some(self.look_at_addons(server)), self.look_at_library(server), self.look_at_project(computer, server)].into_iter().flatten().collect()
    }

    /// What was found stays until there's something new.
    pub fn remember_offers(&mut self, computers: &[Computer]) {
        let Some((computer, look)) = self.shown(computers).and_then(|(computer, server)| Some((computer, self.look_at_library(server)?))) else { return };
        if let (Some(Seen::Library { all, .. }), Some(library)) = (computer.seen(&look), &mut self.library)
            && library.last != *all
        {
            library.last.clone_from(all);
        }
    }

    /// Whether what a dialog is about is still there.
    pub fn is_there(&self, computers: &[Computer], shown: &Shown) -> bool {
        let Some((computer, server)) = find(computers, &shown.server) else { return false };
        !shown.project.is_empty() || self.shelf_of(computer, server).is_some_and(|shelf| shelf.all.iter().any(|own| shown.is(own)))
    }

    pub fn addons_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        if self.library.is_some() {
            return self.library_page(id, computer, server);
        }
        let away = computer.away.is_some();
        let Some((addons, kinds)) = Self::addons_of(server) else { return Node::Text(String::new()) };
        let shelf = self.shelf_of(computer, server);
        let disabled = away || shelf.is_none() || server.backing.is_some();
        let buttons = nodes![
            PaperButton {
                key: "upload addons".into(),
                variant: PaperButtonVariant::Outline,
                disabled,
                picks: Some(FileKind::File),
                on_click: Action::new(Act::UploadAddons(id.into())),
                children: nodes![icon("upload"), self.say("addons.upload")],
                ..Default::default()
            },
            PaperButton {
                key: "add".into(),
                disabled,
                on_click: Action::new(Act::Library(kinds[0].id.into())),
                children: nodes![icon("add"), self.say("addons.add")],
                ..Default::default()
            }
        ];
        let is_empty = shelf.is_some_and(|own| own.all.is_empty() && own.going.is_empty() && own.trouble.is_none());
        // The buttons are where there's nothing else to look at
        let (above, below) = if is_empty { (Vec::new(), buttons) } else { (buttons, Vec::new()) };
        let mut children = nodes![PaperPageHeader { icon: "extension".into(), title: self.say("addons.title"), children: above, ..Default::default() }];
        children.extend(self.away(computer));
        children.extend(self.backing(id, server, away));
        let Some(shelf) = shelf else {
            if !away {
                children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]);
            }
            return PaperPage { key: "addons".into(), children, ..Default::default() }.into();
        };
        children.extend(self.of_shelf(id, server, shelf, away));
        if is_empty {
            children.extend(nodes![PaperEmptyState {
                icon: "extension".into(),
                title: self.say("addons.emptyTitle"),
                description: self.say(&format!("addons.about.{}", kinds[0].id)),
                children: nodes![PaperFlex { justify: Justify::Center, wrap: true, ..row(PaperSpacing::Half, below) }],
            }]);
        }
        for kind in kinds {
            let (packed, own): (Vec<&Addon>, Vec<_>) = shelf.all.iter().filter(|own| own.kind == kind.id).partition(|own| own.packed);
            // Those that are in a world are only in that one
            let is_of_world = !kind.linked && addons.folder(kind, "a") != addons.folder(kind, "b");
            let title = self.say(&format!("addons.kinds.{}", kind.id));
            let title = if is_of_world { WORDS.get(&self.lang, "addons.ofWorld", &[("kind", &title), ("world", &server.facts.world)]) } else { title };
            let pack = server.choice.pack.as_ref().map(|own| own.name.as_str()).unwrap_or_default();
            let of_pack = WORDS.get(&self.lang, "packs.of", &[("kind", &title), ("name", &pack)]);
            for (key, title, own) in [(kind.id.into(), title, own), (format!("packed {}", kind.id), of_pack, packed)] {
                if own.is_empty() {
                    continue;
                }
                let mut rows = nodes![PaperListLabel { children: title }];
                rows.extend(own.into_iter().map(|own| self.addon(id, kind, own, shelf, disabled)));
                children.extend(nodes![PaperList { key, standalone: true, full_width: true, children: rows, ..Default::default() }]);
            }
        }
        PaperPage { key: "addons".into(), children, ..Default::default() }.into()
    }

    /// What there is to say of all of them.
    fn of_shelf(&self, id: &str, server: &Server, shelf: &Shelf, away: bool) -> Vec<Node> {
        let mut children = Vec::new();
        let small = |symbol: &str, words: &str, act: Act| PaperButton {
            key: words.into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Outline,
            disabled: away || server.backing.is_some(),
            on_click: Action::new(act),
            children: nodes![icon(symbol), self.say(words)],
            ..Default::default()
        };
        let beside = |words: String, button: PaperButton| PaperCard {
            children: nodes![PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::Half, nodes![words, button]) }],
            ..Default::default()
        };
        if shelf.restart {
            let busy = !matches!(server.live.status, Status::Online);
            let button = PaperButton { busy, ..small("restart_alt", "common.restart", Act::Do(id.into(), To::Restart)) };
            children.extend(nodes![PaperCard { key: "restart".into(), ..beside(self.say("addons.restart"), button) }]);
        }
        if let Some(why) = &shelf.trouble {
            let title = self.say("addons.unreadable");
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![why.as_str()] }]);
        }
        if let Some(why) = &shelf.unsure {
            let title = self.say("addons.unsure");
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Warning), icon: "cloud_off".into(), title, children: nodes![why.as_str()] }]);
        }
        let updates = updates(shelf);
        if updates.len() > 1 {
            let words = WORDS.get(&self.lang, "addons.updates", &[("count", &updates.len())]);
            let button = small("upgrade", "addons.updateAll", Act::Do(id.into(), To::Addon(Errand::Get(updates))));
            children.extend(nodes![PaperCard { key: "updates".into(), ..beside(words, button) }]);
        }
        children
    }

    fn addon(&self, id: &str, kind: &AddonKind, own: &Addon, shelf: &Shelf, disabled: bool) -> Node {
        let known = own.known.as_ref();
        let project = known.map(|known| known.offer.project.clone()).unwrap_or_default();
        let mut words = Vec::new();
        if own.damaged {
            words.push(self.say("addons.damaged"));
        }
        words.extend(known.and_then(|known| self.only_for(known)));
        let warns = !words.is_empty();
        if !own.version.is_empty() {
            words.insert(0, own.version.clone());
        }
        let shown = Shown { server: id.into(), kind: kind.id.into(), project: project.clone(), file: own.file.clone(), too: Vec::new() };
        let update = known.and_then(|known| known.update.as_ref()).map(|(release, version)| {
            let wanted = Wanted { kind: kind.id.into(), project: project.clone(), release: release.clone() };
            Node::from(PaperButton {
                size: ControlSize::Small,
                variant: PaperButtonVariant::Outline,
                disabled,
                busy: shelf.going.contains(&project),
                title: WORDS.get(&self.lang, "addons.updateTo", &[("version", version)]),
                on_click: Action::new(Act::Do(id.into(), To::Addon(Errand::Get(vec![wanted])))),
                children: nodes![self.say("addons.update")],
                ..Default::default()
            })
        });
        PaperListItem {
            value: own.file.clone(),
            front: vec![avatar(known.map_or("", |known| &known.offer.icon), kind.symbol, AvatarSize::Medium)],
            description: words.join(" · "),
            status: warns.then_some(if own.damaged { PaperRole::Danger } else { PaperRole::Warning }),
            on_click: Action::new(Act::Ask(Dialog::Addon(shown))),
            children: own.name.clone(),
            actions: update.into_iter().collect(),
            ..Default::default()
        }
        .into()
    }

    /// That it was made for other versions of the game than the server's.
    fn only_for(&self, known: &Known) -> Option<String> {
        let (first, last) = (known.only_for.first()?, known.only_for.last()?);
        let words = if first == last { "addons.onlyFor" } else { "addons.onlyFrom" };
        Some(WORDS.get(&self.lang, words, &[("version", first), ("last", last)]))
    }

    fn library_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let (Some(library), Some((addons, kinds))) = (&self.library, Self::addons_of(server)) else { return Node::Text(String::new()) };
        let away = computer.away.is_some();
        let symbol = kinds.iter().find(|kind| kind.id == library.kind).map_or("extension", |kind| kind.symbol);
        let title = PaperText { preset: PaperTextPreset::Title, children: self.say("addons.addTitle"), ..Default::default() };
        let back = PaperButton { title: self.say("addons.title"), on_click: Action::new(Act::LeaveLibrary), ..self.back() };
        let link = PaperButton {
            key: "link".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Outline,
            disabled: away || server.backing.is_some(),
            on_click: Action::new(Act::Ask(Dialog::Link { server: id.into(), kind: library.kind.clone(), url: String::new() })),
            children: nodes![icon("link"), self.say("addons.link")],
            ..Default::default()
        };
        let links = kinds.iter().any(|kind| kind.linked && kind.id == library.kind);
        let top = [row(PaperSpacing::Half, nodes![back, title]).into()].into_iter().chain(links.then(|| link.into())).collect();
        let mut children = nodes![PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::Half, top) }];
        children.extend(self.away(computer));
        let words = [("library", addons.library()), ("software", &server.facts.software), ("version", &server.facts.version)];
        let words = words.each_ref().map(|(name, value)| (*name, value as &dyn std::fmt::Display));
        children.extend(nodes![PaperInput {
            key: "search".into(),
            icon: "search".into(),
            placeholder: WORDS.get(&self.lang, "addons.search", &words),
            value: library.typed.clone(),
            full_width: true,
            on_input: Action::new(Act::Seek),
            ..Default::default()
        }]);
        if kinds.len() > 1 {
            let chip = |kind: &&AddonKind| {
                Node::from(PaperChip {
                    selected: kind.id == library.kind,
                    on_click: Action::new(Act::Library(kind.id.into())),
                    children: self.say(&format!("addons.kinds.{}", kind.id)),
                    ..Default::default()
                })
            };
            children.extend(nodes![PaperFlex { wrap: true, ..row(PaperSpacing::Onefourth, kinds.iter().map(chip).collect()) }]);
        }
        let found = self.look_at_library(server).and_then(|look| computer.seen(&look));
        if let Some(Seen::Library { trouble: Some(why), .. }) = found {
            let title = WORDS.get(&self.lang, "addons.unfound", &words);
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "cloud_off".into(), title, children: nodes![why.as_str()] }]);
        } else if !library.last.is_empty() {
            let shelf = self.shelf_of(computer, server);
            let cards = library.last.iter().map(|own| self.offer(id, &library.kind, symbol, own, shelf)).collect();
            children.extend(nodes![PaperGrid { key: "offers".into(), min: Some(PaperSize::CardMin), children: cards, ..Default::default() }]);
        } else if found.is_some() {
            children.extend(nodes![PaperEmptyState { icon: "search".into(), title: WORDS.get(&self.lang, "addons.none", &words), ..Default::default() }]);
        } else if !away {
            children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]);
        }
        if let Some(Seen::Library { more: true, .. }) = found {
            children.extend(nodes![self.more(Act::MoreOffers)]);
        }
        PaperPage { key: "library".into(), width: PageWidth::Wide, children, ..Default::default() }.into()
    }

    /// The button under the ones that are shown.
    pub fn more(&self, act: Act) -> PaperFlex {
        let more = PaperButton {
            key: "more".into(),
            variant: PaperButtonVariant::Outline,
            on_click: Action::new(act),
            children: nodes![self.say("addons.more")],
            ..Default::default()
        };
        PaperFlex { justify: Justify::Center, ..row(PaperSpacing::Half, nodes![more]) }
    }

    fn downloads(&self, own: &Offer) -> String {
        WORDS.get(&self.lang, "addons.downloads", &[("count", &grouped(&self.lang, own.downloads))])
    }

    fn offer(&self, id: &str, kind: &str, symbol: &str, own: &Offer, shelf: Option<&Shelf>) -> Node {
        let shown = Shown { server: id.into(), kind: kind.into(), project: own.project.clone(), ..Default::default() };
        let badge = |variant, words: &str| nodes![PaperBadge { variant, children: self.say(words), ..Default::default() }];
        let badge = match shelf {
            Some(shelf) if shelf.going.contains(&own.project) => badge(PaperBadgeVariant::Monochrome, "addons.going"),
            Some(shelf) if shelf.all.iter().any(|own| shown.is(own)) => badge(PaperBadgeVariant::Success, "addons.installed"),
            _ => Vec::new(),
        };
        self.offer_card(own, symbol, badge, Action::new(Act::Ask(Dialog::Addon(shown))))
    }

    /// Something that a library has. Its icon is a picture's name.
    pub fn offer_card(&self, own: &Offer, symbol: &str, badge: Vec<Node>, on_click: Action) -> Node {
        let downloads = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: self.downloads(own), ..Default::default() };
        PaperMediaCard {
            key: own.project.clone(),
            icon: vec![avatar(&own.icon, symbol, AvatarSize::Large)],
            title: own.name.clone(),
            subtitle: own.by.clone(),
            description: own.about.clone(),
            badge,
            footer_left: nodes![downloads],
            on_click,
            ..Default::default()
        }
        .into()
    }

    /// What there is to know of one, and to get it or be rid of it.
    pub fn addon_dialog(&self, computers: &[Computer], shown: &Shown) -> Option<Node> {
        let (computer, server) = find(computers, &shown.server)?;
        let shelf = self.shelf_of(computer, server)?;
        let (addons, kinds) = Self::addons_of(server)?;
        let kind = kinds.into_iter().find(|kind| kind.id == shown.kind)?;
        let has = shelf.all.iter().find(|own| shown.is(own));
        let known = has.and_then(|own| own.known.as_ref());
        let found = self.look_at_project(computer, server).and_then(|look| computer.seen(&look));
        let project = if let Some(Seen::Project(Ok(own))) = found { Some(&**own) } else { None };
        let listed = self.library.as_ref().and_then(|own| own.last.iter().find(|own| own.project == shown.project));
        let offer = project.map(|own| &own.offer).or(known.map(|known| &known.offer)).or(listed);
        let away = computer.away.is_some();

        let mut children = Vec::new();
        if let Some(offer) = offer {
            let about = PaperText { children: offer.about.clone(), ..Default::default() };
            children.extend(nodes![row(
                PaperSpacing::Threefourths,
                nodes![avatar(&offer.icon, kind.symbol, AvatarSize::Large), PaperFlex { grow: true, children: nodes![about], ..Default::default() }]
            )]);
        }
        if has.is_some_and(|own| own.damaged) {
            let title = self.say("addons.damaged");
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, ..Default::default() }]);
        }
        if let Some(title) = known.and_then(|known| self.only_for(known)) {
            let why = project.and_then(|own| own.trouble.as_ref()).map(|why| why.as_str().into()).into_iter().collect();
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Warning), icon: "warning".into(), title, children: why }]);
        }
        if !shown.project.is_empty() {
            match found {
                None if !away => children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]),
                Some(Seen::Project(Err(why))) => {
                    let title = WORDS.get(&self.lang, "addons.unfound", &[("library", &addons.library())]);
                    children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "cloud_off".into(), title, children: nodes![why.as_str()] }]);
                }
                _ => {}
            }
        }
        let update = known.and_then(|known| known.update.as_ref());
        let gets = project.is_some_and(|own| own.release.is_some() && own.trouble.is_none()) && (has.is_none() || update.is_some());
        if let Some(own) = project.filter(|_| gets || has.is_none()) {
            children.extend(self.what_comes(kind, own, shown));
        }
        if let Some(other) = shelf.all.iter().find(|own| kind.linked && has.is_none() && own.kind == kind.id) {
            let title = WORDS.get(&self.lang, "addons.replaces", &[("name", &other.name)]);
            children.extend(nodes![PaperQuote { icon: "info".into(), title, ..Default::default() }]);
        }
        children.extend(self.addon_facts(kind, has, project, offer));
        if let Some(own) = project {
            let words = WORDS.get(&self.lang, "addons.view", &[("library", &addons.library())]);
            children.extend(nodes![PaperLink { href: own.link.clone(), children: words }]);
        }

        let busy = away || server.backing.is_some();
        let going = shelf.going.contains(&shown.project);
        let mut footer = Vec::new();
        if let Some(own) = has {
            let ask = Dialog::RemoveAddon {
                server: shown.server.clone(),
                kind: own.kind.clone(),
                file: own.file.clone(),
                name: own.name.clone(),
                again: known.is_some(),
            };
            footer.extend(nodes![PaperButton {
                key: "remove".into(),
                variant: PaperButtonVariant::Outline,
                disabled: busy || going,
                on_click: Action::new(Act::Ask(ask)),
                children: nodes![icon("delete"), self.say("common.remove")],
                ..Default::default()
            }]);
        }
        if has.is_none() || gets {
            footer.extend(nodes![PaperButton {
                key: "sure".into(),
                disabled: busy || !gets,
                busy: going,
                on_click: Action::new(Act::GetAddon),
                children: nodes![self.say(if has.is_some() { "addons.update" } else { "addons.install" })],
                ..Default::default()
            }]);
        }
        let name = has.map(|own| &own.name).or(offer.map(|own| &own.name)).cloned().unwrap_or_default();
        Some(Self::modal(name, ModalSize::Medium, nodes![PaperFlex { gap: PaperSpacing::Threefourths, children, ..Default::default() }], footer))
    }

    /// What else comes along, or can, and why it may not be a good idea.
    fn what_comes(&self, kind: &AddonKind, own: &Project, shown: &Shown) -> Vec<Node> {
        let mut children = Vec::new();
        if let Some(why) = &own.trouble {
            let title = self.say("addons.cant");
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![why.as_str()] }]);
        }
        if !own.clashes.is_empty() {
            let title = WORDS.get(&self.lang, "addons.clashes", &[("names", &own.clashes.join(", "))]);
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Warning), icon: "warning".into(), title, ..Default::default() }]);
        }
        if !own.needs.is_empty() {
            let mut rows = nodes![PaperListLabel { children: self.say("addons.needs") }];
            rows.extend(own.needs.iter().map(|own| {
                let front = vec![avatar(&own.icon, kind.symbol, AvatarSize::Medium)];
                Node::from(PaperListItem {
                    value: own.project.clone(),
                    front,
                    description: own.about.clone(),
                    children: own.name.clone(),
                    ..Default::default()
                })
            }));
            children.extend(nodes![PaperList { key: "needs".into(), standalone: true, full_width: true, children: rows, ..Default::default() }]);
        }
        if !own.likes.is_empty() {
            let title = PaperText { preset: PaperTextPreset::Label, children: self.say("addons.likes"), ..Default::default() };
            let rows = own.likes.iter().map(|own| {
                let toggle =
                    PaperToggle { checked: shown.too.contains(&own.project), on_change: Action::new(Act::AddonToo(own.project.clone())), ..Default::default() };
                Node::from(PaperSettingItem { key: own.project.clone(), title: own.name.clone(), description: own.about.clone(), children: nodes![toggle] })
            });
            let list = PaperSettingList { key: "likes".into(), children: rows.collect() };
            children.extend(nodes![PaperFlex { gap: PaperSpacing::Onefourth, children: nodes![title, list], ..Default::default() }]);
        }
        children
    }

    fn addon_facts(&self, kind: &AddonKind, has: Option<&Addon>, project: Option<&Project>, offer: Option<&Offer>) -> Option<Node> {
        let mut rows = Vec::new();
        let mut fact = |words: &str, value: String| {
            if !value.is_empty() {
                let text = PaperText { color: Some(PaperColor::TextSubtle), children: value, ..Default::default() };
                rows.extend(nodes![PaperSettingItem { key: words.into(), title: self.say(words), children: nodes![text], ..Default::default() }]);
            }
        };
        let of = |own: &Release| format!("{} · {}", own.version, day(own.made));
        let new = project.and_then(|own| own.release.as_ref()).map(of);
        if let Some(own) = has {
            fact("addons.version", own.version.clone());
            if own.known.as_ref().is_some_and(|known| known.update.is_some()) {
                fact("addons.newVersion", new.unwrap_or_default());
            }
            if kind.linked && project.is_none() {
                fact("addons.linkTo", own.file.clone());
            } else if !kind.linked && Path::new(&own.file).file_stem().is_some_and(|stem| *stem != *own.name) {
                fact("addons.file", own.file.clone());
            }
        } else {
            fact("addons.version", new.unwrap_or_default());
        }
        fact("addons.license", project.map(|own| own.license.clone()).unwrap_or_default());
        if let Some(own) = offer {
            fact("addons.downloaded", grouped(&self.lang, own.downloads));
        }
        (!rows.is_empty()).then(|| PaperSettingList { key: "facts".into(), children: rows }.into())
    }

    /// What the dialog that's open wants, and what someone chose to come along.
    pub fn get_addon(&self, computers: &[Computer]) -> Option<(String, To)> {
        let Some(Dialog::Addon(shown)) = &self.dialog else { return None };
        let (computer, server) = find(computers, &shown.server)?;
        let Seen::Project(Ok(own)) = computer.seen(&self.look_at_project(computer, server)?)? else { return None };
        let wanted = |project: &str, release: &str| Wanted { kind: shown.kind.clone(), project: project.into(), release: release.into() };
        let too = own.likes.iter().filter(|own| shown.too.contains(&own.project)).map(|own| wanted(&own.project, ""));
        let all = [wanted(&shown.project, &own.release.as_ref()?.id)].into_iter().chain(too).collect();
        Some((shown.server.clone(), To::Addon(Errand::Get(all))))
    }
}
