//! What a window shows of a server's add-ons: a page for each kind, with those it has and the library that more
//! come from.
use std::fmt::Display;

use paper::{
    lang::{compact, day_of},
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    catalog::{MANY, SOME},
    games::{AddonKind, Addons},
    window::{Act, Computer, Dialog, Notice, Window, find, icon, row},
    words::{Addon, Errand, Look, Offer, Part, Plan, Project, Seen, Server, Shelf, Stands, Status, Terms, To, Updated, Used, Wanted},
};

/// How much of what one is about is on its card, and over its page.
const SHORT: usize = 110;
const LONG: usize = 200;

/// What someone looks for on one of these pages, and waits for there.
pub struct Browsing {
    pub typed: String,
    /// How many are shown of what the library has.
    pub many: u32,
    /// The link that players are to get something from.
    pub url: String,
    pub doing: Option<Doing>,
}

impl Default for Browsing {
    fn default() -> Self {
        Self { typed: String::new(), many: SOME, url: String::new(), doing: None }
    }
}

impl Browsing {
    /// How many are asked for: those that are shown, and while there are to be more, those that were.
    pub fn asks(&self) -> impl Iterator<Item = u32> + use<> {
        [Some(self.many), self.many.checked_sub(SOME).filter(|before| *before > 0)].into_iter().flatten()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Doing {
    Uploading,
    Updating,
    Linking,
    Reloading,
}

/// One of the library's, or a file that it doesn't have.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Shown {
    pub server: String,
    pub kind: String,
    /// Empty when it's a file.
    pub project: String,
    pub file: String,
}

impl Shown {
    fn is(&self, own: &Addon) -> bool {
        let project = own.known.as_ref().map(|known| known.offer.project.as_str());
        own.kind == self.kind && if self.project.is_empty() { own.file == self.file } else { project == Some(&self.project) }
    }
}

/// One that's about to be installed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Chosen {
    pub shown: Shown,
    /// Which version of it. The best is taken when it's empty.
    pub release: String,
    /// Those that come along because someone wants that.
    pub too: Vec<String>,
    /// The page of it is under the dialog.
    pub over: bool,
}

pub fn avatar(src: &str, symbol: &str, size: AvatarSize) -> Node {
    PaperAvatar { src: src.into(), size, shape: AvatarShape::Square, fallback_icon: symbol.into(), ..Default::default() }.into()
}

pub fn shorter(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((end, _)) => format!("{}…", text[..end].trim_end()),
        None => text.into(),
    }
}

/// `v1.2`, also when whoever made it says so already.
pub fn versioned(version: &str) -> String {
    let mut all = version.chars();
    let is_said = matches!(all.next(), Some('v' | 'V')) && all.next().is_some_and(|next| next.is_ascii_digit());
    if is_said { version.into() } else { format!("v{version}") }
}

pub fn capitalized(text: &str) -> String {
    let mut all = text.chars();
    all.next().map(|first| first.to_uppercase().chain(all).collect()).unwrap_or_default()
}

/// Which page this is about, and whom.
#[derive(Clone, Copy)]
struct Page<'a> {
    id: &'a str,
    computer: &'a Computer,
    server: &'a Server,
    kind: &'static AddonKind,
}

impl Window {
    pub fn addons_of(server: &Server) -> Option<(&'static dyn Addons, Vec<&'static AddonKind>)> {
        let addons = Self::game(server)?.runs?.addons()?;
        Some((addons, addons.kinds(&server.choice.software)))
    }

    pub fn look_at_addons(&self, server: &Server) -> Look {
        Look::Addons { server: server.id.clone(), lang: self.lang.clone() }
    }

    /// The kind of add-on that its software takes, unless it takes none.
    pub fn mods_of(server: &Server) -> Option<&'static AddonKind> {
        Self::addons_of(server)?.1.into_iter().find(|kind| !kind.of_world)
    }

    /// How many of those it has.
    pub fn mods_there(&self, computer: &Computer, server: &Server) -> usize {
        let (Some(kind), Some(shelf)) = (Self::mods_of(server), self.shelf_of(computer, server)) else { return 0 };
        shelf.all.iter().filter(|own| own.kind == kind.id).count()
    }

    pub fn shelf_of<'a>(&self, computer: &'a Computer, server: &Server) -> Option<&'a Shelf> {
        if let Some(Seen::Addons(shelf)) = computer.seen(&self.look_at_addons(server)) { Some(shelf) } else { None }
    }

    fn looks_at_library(&self, server: &Server, kind: &str) -> impl Iterator<Item = Look> {
        let own = (server.id.clone(), kind.to_string(), self.browsing.typed.trim().to_string(), self.lang.clone());
        self.browsing.asks().map(move |many| {
            let (server, kind, typed, lang) = own.clone();
            Look::Library { server, kind, typed, many, lang }
        })
    }

    /// What's known of that, and whether more is on its way.
    fn library_of<'a>(&self, computer: &'a Computer, server: &Server, kind: &str) -> Option<(&'a Seen, bool)> {
        self.looks_at_library(server, kind).enumerate().find_map(|(place, look)| Some((computer.seen(&look)?, place > 0)))
    }

    fn look_at_project(&self, server: &Server, shown: &Shown) -> Option<Look> {
        let (kind, project) = (shown.kind.clone(), shown.project.clone());
        (!project.is_empty()).then(|| Look::Project { server: server.id.clone(), kind, project, lang: self.lang.clone() })
    }

    fn project_of<'a>(&self, computer: &'a Computer, server: &Server, shown: &Shown) -> Option<Result<&'a Project, &'a str>> {
        let Seen::Project(own) = computer.seen(&self.look_at_project(server, shown)?)? else { return None };
        Some(own.as_deref().map_err(String::as_str))
    }

    /// What's to be got with what the dialog has, once it's known which versions there are.
    fn wanted(&self, computer: &Computer, server: &Server, own: &Chosen) -> Option<Vec<Wanted>> {
        let project = self.project_of(computer, server, &own.shown)?.ok()?;
        let release = project.releases.iter().find(|other| other.id == own.release).or(project.releases.first())?.id.clone();
        let of = |project: &String, release| Wanted { kind: own.shown.kind.clone(), project: project.clone(), release };
        Some([of(&own.shown.project, release)].into_iter().chain(own.too.iter().map(|project| of(project, String::new()))).collect())
    }

    /// What comes along with it. Only plugins and mods need others.
    fn look_at_plan(&self, computer: &Computer, server: &Server, own: &Chosen) -> Option<Look> {
        Self::mods_of(server).filter(|kind| kind.id == own.shown.kind)?;
        Some(Look::Plan { server: server.id.clone(), wanted: self.wanted(computer, server, own)?, lang: self.lang.clone() })
    }

    pub fn looks_at_addons(&self, computer: &Computer, server: &Server, kind: &str) -> Vec<Look> {
        let mut all = vec![self.look_at_addons(server)];
        all.extend(self.looks_at_library(server, kind));
        if Self::addons_of(server).is_some_and(|(_, all)| all.iter().any(|own| own.id == kind && own.linked)) {
            all.push(Look::Options { server: server.id.clone() });
        }
        match &self.dialog {
            Some(Dialog::Addon(shown) | Dialog::RemoveAddon { shown, over: true }) => all.extend(self.look_at_project(server, shown)),
            Some(Dialog::InstallAddon(own)) => {
                all.extend(self.look_at_project(server, &own.shown));
                all.extend(self.look_at_plan(computer, server, own));
            }
            _ => {}
        }
        all
    }

    /// Whether what a dialog is about is still there.
    pub fn is_there(&self, computers: &[Computer], shown: &Shown) -> bool {
        let Some((computer, server)) = find(computers, &shown.server) else { return false };
        !shown.project.is_empty() || self.shelf_of(computer, server).is_some_and(|shelf| shelf.all.iter().any(|own| shown.is(own)))
    }

    /// The words for this kind of add-on: its own, if there are any for that.
    pub fn of_kind(&self, server: &Server, kind: &str, key: &str, more: &[(&str, &dyn Display)]) -> String {
        let (addons, folder) = Self::addons_of(server)
            .and_then(|(addons, kinds)| kinds.into_iter().find(|own| own.id == kind).map(|kind| (addons.library(), addons.folder(kind, &server.facts.world))))
            .unwrap_or_default();
        let (unit, units) = (self.say(&format!("addons.{kind}.noun")), self.say(&format!("addons.{kind}.nouns")));
        let own: [(&str, &dyn Display); 6] = [
            ("version", &server.facts.version),
            ("world", &server.facts.world),
            ("source", &addons),
            ("dir", &folder.display()),
            ("unit", &unit),
            ("units", &units),
        ];
        let all = [more, &own].concat();
        let theirs = WORDS.find(&self.lang, &format!("addons.{kind}.{key}"), &all);
        theirs.unwrap_or_else(|| WORDS.get(&self.lang, &format!("addons.{key}").replace("{kind}", kind), &all))
    }

    /// What it says when this can't be done.
    pub fn addon_failed(&self, computers: &[Computer], server: &str, errand: &Errand) -> String {
        let Some((computer, server)) = find(computers, server) else { return String::new() };
        let (kind, key, title) = match errand {
            Errand::Crossplay(_) => return self.say("errors.crossplay"),
            Errand::RemoveAll => return self.say("addons.failed.removeAll"),
            Errand::Get(_) | Errand::Again => match &self.dialog {
                Some(Dialog::InstallAddon(own)) => {
                    (&own.shown.kind, "get", self.offer_of(computer, server, &own.shown).map(|own| own.name.clone()).unwrap_or_default())
                }
                _ => return self.say("addons.plan.failed"),
            },
            Errand::Remove { kind, files } => {
                let own = self.shelf_of(computer, server).and_then(|shelf| shelf.all.iter().find(|own| own.kind == *kind && files.first() == Some(&own.file)));
                match own.filter(|_| files.len() == 1) {
                    Some(own) => (kind, "remove", self.addon_name(own)),
                    None => (kind, "removeSome", String::new()),
                }
            }
            Errand::Update { kind, .. } => (kind, "update", String::new()),
            Errand::Link { kind, .. } => (kind, "link", String::new()),
            Errand::Add { kind, .. } => (kind, "add", String::new()),
        };
        self.of_kind(server, kind, &format!("failed.{key}"), &[("title", &title)])
    }

    /// Nothing else can be done about them meanwhile.
    fn is_doing(&self) -> bool {
        self.waits || self.browsing.doing.is_some()
    }

    pub fn busy_icon(&self, busy: bool, symbol: &str) -> PaperIcon {
        icon(if busy { "hourglass_top" } else { symbol })
    }

    pub fn addons_page(&self, id: &str, computer: &Computer, server: &Server, kind: &str) -> Node {
        let Some((addons, kinds)) = Self::addons_of(server) else { return Node::Text(String::new()) };
        let Some(kind) = kinds.into_iter().find(|own| own.id == kind) else { return Node::Text(String::new()) };
        let page = Page { id, computer, server, kind };
        let say = |key: &str| self.of_kind(server, kind.id, key, &[]);
        let shelf = self.shelf_of(computer, server);
        let title = self.say(&format!("addons.kinds.{}", kind.id));
        let mut children = nodes![PaperPageHeader { icon: kind.symbol.into(), title, children: self.addon_buttons(page), ..Default::default() }];
        children.extend(self.away(computer));
        if kind.linked {
            let (title, words) = (self.say("addons.restartTitle"), self.say("addons.restartBody"));
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "info".into(),
                title,
                children: nodes![words],
                ..Default::default()
            }]);
        }
        children.extend(self.notice.iter().filter_map(|own| self.happened(server, kind.id, own)));
        if let Some(shelf) = shelf.filter(|_| kind.of_world && !kind.linked) {
            let words = say(if shelf.made { "world.created" } else { "world.notCreated" });
            children.extend(nodes![PaperQuote { icon: "info".into(), title: say("world.title"), children: nodes![words], ..Default::default() }]);
        }
        let away = computer.away.is_some();
        if let Some(why) = shelf.and_then(|own| own.trouble.as_ref()) {
            children.extend(nodes![self.again(id, say("{kind}.listFailed"), why, away)]);
        }
        children.extend(shelf.and_then(|shelf| self.installed(page, shelf)));
        if kind.linked {
            children.extend(self.link_settings(page));
            children.extend(nodes![self.link_card(page)]);
        }
        let terms = shelf.map(|shelf| &shelf.terms);
        children.extend(nodes![self.search_card(&say("{kind}.noun"), &say("{kind}.scope"), addons.library(), addons.page(kind), terms)]);
        match self.library_of(computer, server, kind.id) {
            Some((Seen::Library { trouble: Some(why), .. }, _)) => children.extend(nodes![self.again(id, say("cards.searchFailedTitle"), why, away)]),
            Some((Seen::Library { all, more, .. }, waits)) => {
                let card = |own: &Offer| {
                    let shown = Shown { server: id.into(), kind: kind.id.into(), project: own.project.clone(), ..Default::default() };
                    let has = shelf.is_some_and(|shelf| shelf.all.iter().any(|own| shown.is(own)));
                    let words = if kind.linked { "addons.inUse" } else { "addons.installed" };
                    let badge = PaperBadge { variant: PaperBadgeVariant::Success, children: self.say(words), ..Default::default() };
                    let asks = match kind.of_world {
                        true => Dialog::InstallAddon(Chosen { shown, ..Default::default() }),
                        false => Dialog::Addon(shown),
                    };
                    self.offer(own, kind.symbol, if has { nodes![badge] } else { Vec::new() }, Action::new(Act::Ask(asks)))
                };
                children.push(Self::offers(all.iter().map(card).collect(), &say("{kind}.emptySearch")));
                children.extend(self.more(*more, waits));
            }
            _ if away => {}
            _ => children.push(Self::searching()),
        }
        PaperPage { key: format!("addons {}", kind.id), children, ..Default::default() }.into()
    }

    /// Something couldn't be looked up, or read.
    fn again(&self, id: &str, title: String, why: &str, busy: bool) -> PaperError {
        let on_action = Action::new(Act::Do(id.into(), To::Addon(Errand::Again)));
        PaperError { title, error: why.into(), action: self.say("common.tryAgain"), on_action, busy, ..Default::default() }
    }

    fn addon_buttons(&self, page: Page) -> Vec<Node> {
        let Page { id, computer, server, kind, .. } = page;
        let away = computer.away.is_some() || server.backing.is_some();
        let doing = self.browsing.doing;
        let upload = |symbol: &str, words: &str, picks| {
            Node::from(PaperButton {
                key: words.into(),
                disabled: away || self.is_doing(),
                picks: Some(picks),
                on_click: Action::new(Act::UploadAddons(id.into(), kind.id.into())),
                children: nodes![self.busy_icon(doing == Some(Doing::Uploading), symbol), self.of_kind(server, kind.id, &format!("{{kind}}.{words}"), &[])],
                ..Default::default()
            })
        };
        let tool = |symbol: &str, words: &str, own: Doing, act: Act| {
            Node::from(PaperButton {
                key: words.into(),
                effect: true,
                disabled: away,
                busy: doing == Some(own),
                on_click: Action::new(act),
                children: nodes![icon(symbol), self.of_kind(server, kind.id, words, &[])],
                ..Default::default()
            })
        };
        let mut all = Vec::new();
        if !kind.linked {
            all.push(upload("upload_file", "upload", FileKind::File));
        }
        if kind.folders {
            all.push(upload("drive_folder_upload", "uploadFolder", FileKind::Folder));
        }
        if !kind.of_world {
            all.push(tool("sync", "updates.button", Doing::Updating, Act::UpdateAddons(id.into(), kind.id.into(), None)));
        }
        if kind.reload.is_some() && server.live.status == Status::Online {
            all.push(tool("refresh", "reload", Doing::Reloading, Act::ReloadAddons(id.into(), kind.id.into())));
        }
        all
    }

    /// The first of these, and how many more there are.
    pub fn listed(&self, names: &[String]) -> String {
        let said = names.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
        match names.len().checked_sub(3).filter(|more| *more > 0) {
            Some(more) => WORDS.get(&self.lang, "addons.andMore", &[("names", &said), ("count", &more)]),
            None => said,
        }
    }

    /// What came of something that was done on the page of these.
    fn happened(&self, server: &Server, kind: &str, notice: &Notice) -> Option<Node> {
        let quote = |title: &str, words: String| PaperQuote {
            variant: Some(PaperRole::Success),
            icon: "check_circle".into(),
            title: self.say(title),
            children: nodes![words],
            ..Default::default()
        };
        // Some say when the server has it too
        let since = |words: String, running: bool| {
            let when = if running { "restart" } else { "nextStart" };
            WORDS.find(&self.lang, &format!("addons.{kind}.{when}"), &[("did", &words)]).unwrap_or(words)
        };
        let quote = match notice {
            Notice::Added { kind: of, names, installed, running } if of == kind => {
                let words = self.of_kind(server, kind, "{kind}.added", &[("names", &self.listed(names)), ("count", &names.len())]);
                quote(if *installed { "addons.installed" } else { "addons.added" }, since(words, *running))
            }
            Notice::Updated { kind: of, all, done, running } if of == kind => {
                let words = match (all, done.len()) {
                    (0, _) => "updates.nothing",
                    (_, 0) => "updates.upToDate",
                    _ => "updates.updated",
                };
                let body = self.of_kind(server, kind, &format!("{words}Body"), &[("count", &done.len()), ("names", &self.listed(done))]);
                let body = if done.is_empty() { body } else { since(body, *running) };
                let quote = PaperQuote { title: self.of_kind(server, kind, &format!("{words}Title"), &[]), ..quote("addons.added", body) };
                PaperQuote { on_dismiss: Action::new(Act::Dismiss), ..quote }
            }
            Notice::Reloading(of) if of == kind => {
                PaperQuote { variant: None, icon: "info".into(), ..quote("addons.reloadingTitle", self.say("addons.reloadingBody")) }
            }
            _ => return None,
        };
        Some(quote.into())
    }

    /// Those that the server has.
    fn installed(&self, page: Page, shelf: &Shelf) -> Option<Node> {
        let Page { server, kind, .. } = page;
        let cards: Vec<Node> = shelf.all.iter().filter(|own| own.kind == kind.id).map(|own| self.installed_one(page, own)).collect();
        if cards.is_empty() {
            return None;
        }
        Some(Self::installed_list(self.of_kind(server, kind.id, "{kind}.installed", &[]), cards))
    }

    pub fn installed_list(title: String, cards: Vec<Node>) -> Node {
        let title = PaperText { size: Some(5), weight: Some(700), children: title, ..Default::default() };
        let cards = PaperGrid { key: "installed".into(), min: Some(PaperSize::CardMin), even: true, children: cards, ..Default::default() };
        PaperFlex { key: "has".into(), gap: PaperSpacing::Half, children: nodes![title, cards], ..Default::default() }.into()
    }

    fn installed_one(&self, page: Page, own: &Addon) -> Node {
        let Page { id, computer, server, kind, .. } = page;
        let project = own.known.as_ref().map(|known| known.offer.project.clone()).unwrap_or_default();
        let shown = Shown { server: id.into(), kind: kind.id.into(), project, file: own.file.clone() };
        let (variant, badge) = match kind {
            _ if kind.linked && own.sure => (PaperBadgeVariant::Success, "addons.verified"),
            _ if kind.linked => (PaperBadgeVariant::Warning, "addons.noSum"),
            _ if own.folder => (PaperBadgeVariant::Monochrome, "addons.folder"),
            _ => match own.stands {
                Stands::Installed => (PaperBadgeVariant::Success, "addons.installed"),
                Stands::Uploaded => (PaperBadgeVariant::Monochrome, "addons.uploaded"),
                Stands::Off => (PaperBadgeVariant::Warning, "addons.off"),
                Stands::Unreadable => (PaperBadgeVariant::Warning, "addons.unreadableBadge"),
            },
        };
        let footer = match &own.damaged {
            Some(why) if own.stands == Stands::Unreadable => why.clone(),
            None if own.stands == Stands::Off => self.of_kind(server, kind.id, "{kind}.off", &[]),
            Some(why) => WORDS.get(&self.lang, "addons.unreadable", &[("error", why)]),
            None if kind.linked && !own.sure => self.say("addons.resourcepack.setOutside"),
            None if own.version.is_empty() => self.of_kind(server, kind.id, "{kind}.noVersion", &[]),
            None => versioned(&own.version),
        };
        let remove = |over| Action::new(Act::Ask(Dialog::RemoveAddon { shown: shown.clone(), over }));
        let button = PaperButton {
            key: format!("remove {}", own.file),
            size: ControlSize::Tiny,
            variant: PaperButtonVariant::Danger,
            disabled: computer.away.is_some() || self.is_doing(),
            on_click: remove(false),
            children: nodes![icon("delete"), self.say("common.remove")],
            ..Default::default()
        };
        let buttons = if kind.linked { nodes![button] } else { self.update_button(page, own, ControlSize::Tiny).into_iter().collect() };
        PaperMediaCard {
            key: own.file.clone(),
            icon: vec![avatar(own.known.as_ref().map_or("", |known| &known.offer.icon), kind.symbol, AvatarSize::Large)],
            title: self.addon_name(own),
            subtitle: format!("{} · {footer}", own.file),
            badge: nodes![PaperBadge { variant, children: self.say(badge), ..Default::default() }],
            footer_right: buttons,
            on_click: match kind {
                _ if kind.linked => Action::default(),
                _ if kind.of_world => remove(false),
                _ => Action::new(Act::Ask(Dialog::Addon(shown.clone()))),
            },
            ..Default::default()
        }
        .into()
    }

    /// Gets what the library has that's newer than this.
    fn update_button(&self, page: Page, own: &Addon, size: ControlSize) -> Option<Node> {
        let Page { id, computer, server, kind, .. } = page;
        own.known.as_ref()?.update.as_ref().filter(|_| !kind.of_world)?;
        let button = PaperButton {
            key: format!("update {}", own.file),
            size,
            disabled: computer.away.is_some() || server.backing.is_some() || self.is_doing(),
            on_click: Action::new(Act::UpdateAddons(id.into(), kind.id.into(), Some(own.file.clone()))),
            children: nodes![icon("update"), self.say("addons.update")],
            ..Default::default()
        };
        Some(button.into())
    }

    /// A link doesn't say what it leads to.
    fn addon_name(&self, own: &Addon) -> String {
        if own.name.is_empty() { self.say(&format!("addons.{}.unnamed", own.kind)) } else { own.name.clone() }
    }

    /// Where someone says what they look for, and where that comes from.
    pub fn search_card(&self, noun: &str, scope: &str, source: &str, href: &str, terms: Option<&Terms>) -> PaperCard {
        let input = PaperInput {
            key: "search".into(),
            icon: "search".into(),
            placeholder: capitalized(noun),
            value: self.browsing.typed.clone(),
            full_width: true,
            on_input: Action::new(Act::Seek),
            ..Default::default()
        };
        let words = WORDS.get(&self.lang, "addons.cards.provided", &[("scope", &scope)]);
        let credit = Self::linking(&words, "{source}", source, href);
        let mut children = nodes![input, credit];
        if let Some(own) = terms.filter(|own| !own.name.is_empty()) {
            children.extend(nodes![PaperLink { href: own.link.clone(), size: Some(1), children: own.name.clone() }]);
            let text = |own: &String| PaperText { size: Some(1), color: Some(PaperColor::TextSubtle), children: own.clone(), ..Default::default() }.into();
            children.extend(own.said.iter().map(text));
        }
        PaperCard { key: "search".into(), padding: Some(PaperSpacing::Full), gap: PaperSpacing::Half, children, ..Default::default() }
    }

    /// Small words with a link where they say `place`.
    pub fn linking(words: &str, place: &str, name: &str, href: &str) -> Node {
        Self::linked(2, words, place, name, href)
    }

    pub fn linked(size: u8, words: &str, place: &str, name: &str, href: &str) -> Node {
        let (before, after) = words.split_once(place).unwrap_or((words, ""));
        let text = |words: String| PaperText { size: Some(size), color: Some(PaperColor::TextSubtle), children: words, ..Default::default() };
        // Those that are at its edge would be lost
        let before = if before.ends_with(' ') { before.trim_end().to_string() + "\u{a0}" } else { before.into() };
        let after = if after.starts_with(' ') { format!("\u{a0}{}", after.trim_start()) } else { after.into() };
        let link = PaperLink { href: href.into(), size: Some(size), children: name.into() };
        PaperFlex { wrap: true, ..row(PaperSpacing::None, nodes![text(before), link, text(after)]) }.into()
    }

    pub fn searching() -> Node {
        let bar = PaperFlex { width: Some(PaperSize::FieldWide), children: nodes![PaperProgress::default()], ..Default::default() };
        PaperFlex { key: "searching".into(), align: Align::Center, padding: PaperSpacing::Full, children: nodes![bar], ..Default::default() }.into()
    }

    /// What a library has, or `none`.
    pub fn offers(cards: Vec<Node>, none: &str) -> Node {
        if cards.is_empty() {
            let words = PaperText { size: Some(3), color: Some(PaperColor::TextSubtle), children: none.into(), ..Default::default() };
            return PaperFlex { key: "none".into(), align: Align::Center, padding: PaperSpacing::Full, children: nodes![words], ..Default::default() }.into();
        }
        PaperGrid { key: "offers".into(), min: Some(PaperSize::CardMin), even: true, children: cards, ..Default::default() }.into()
    }

    /// Under those: that there's more of it.
    pub fn more(&self, more: bool, waits: bool) -> Option<Node> {
        let button = PaperButton {
            key: "more".into(),
            variant: PaperButtonVariant::Outline,
            busy: waits,
            on_click: Action::new(Act::MoreOffers),
            children: nodes![self.say("addons.more")],
            ..Default::default()
        };
        let is_there = more && (waits || self.browsing.many < MANY);
        is_there.then(|| PaperFlex { justify: Justify::Center, ..row(PaperSpacing::Half, nodes![button]) }.into())
    }

    /// Something that a library has. Its icon is a picture's name.
    pub fn offer(&self, own: &Offer, symbol: &str, badge: Vec<Node>, on_click: Action) -> Node {
        let used = match own.used {
            Used::Downloads(many) => WORDS.get(&self.lang, "addons.downloads", &[("count", &compact(&self.lang, many))]),
            Used::Subscribers(many) => WORDS.get(&self.lang, "addons.subscribers", &[("count", &compact(&self.lang, many))]),
            Used::Updated(at) => WORDS.get(&self.lang, "addons.updated", &[("date", &day_of(at))]),
        };
        let used = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: used, ..Default::default() };
        PaperMediaCard {
            key: own.project.clone(),
            icon: vec![avatar(&own.icon, symbol, AvatarSize::Large)],
            title: own.name.clone(),
            subtitle: shorter(&own.about, SHORT),
            badge,
            footer_left: nodes![used],
            on_click,
            ..Default::default()
        }
        .into()
    }

    /// How players get what they get from a link.
    fn link_settings(&self, page: Page) -> Option<Node> {
        let Page { id, computer, server, .. } = page;
        let Some(Seen::Options { all, .. }) = computer.seen(&Look::Options { server: server.id.clone() }) else { return None };
        let fields = crate::choosing::fields(server);
        // Where it leads isn't said by hand
        let rows = fields.iter().filter(|own| own.page == crate::games::options::Page::Addons && self.is_named(server, own.id));
        let rows: Vec<Node> = rows
            .filter_map(|field| Some(self.setting(computer, self.row_of(server, field, all.get(field.id)?.clone(), Act::Set(id.into(), field.id.into())))))
            .collect();
        (!rows.is_empty()).then(|| PaperSettingList { key: "settings".into(), children: rows }.into())
    }

    fn link_card(&self, page: Page) -> PaperCard {
        let Page { id, computer, kind, .. } = page;
        let going = self.browsing.doing == Some(Doing::Linking);
        let act = Action::new(Act::Link(id.into(), kind.id.into()));
        let children = nodes![
            PaperText { size: Some(5), weight: Some(700), children: self.say("addons.link.title"), ..Default::default() },
            PaperInput {
                key: "url".into(),
                icon: "link".into(),
                placeholder: self.say("addons.link.placeholder"),
                value: self.browsing.url.clone(),
                full_width: true,
                on_input: Action::new(Act::LinkTo),
                on_submit: act.clone(),
                ..Default::default()
            },
            PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: self.say("addons.link.hint"), ..Default::default() },
            row(
                PaperSpacing::Half,
                nodes![PaperButton {
                    key: "link".into(),
                    variant: PaperButtonVariant::Success,
                    disabled: going || computer.away.is_some() || self.browsing.url.trim().is_empty(),
                    on_click: act,
                    children: nodes![self.busy_icon(going, "check"), self.say(if going { "addons.link.going" } else { "addons.link.use" })],
                    ..Default::default()
                }]
            ),
        ];
        PaperCard { key: "link card".into(), padding: Some(PaperSpacing::Full), gap: PaperSpacing::Half, children, ..Default::default() }
    }

    /// The page of one: what the library says about it, and to install or uninstall it.
    pub fn addon_dialog(&self, computers: &[Computer], shown: &Shown) -> Option<Node> {
        let (computer, server) = find(computers, &shown.server)?;
        let (addons, kinds) = Self::addons_of(server)?;
        let kind = kinds.into_iter().find(|kind| kind.id == shown.kind)?;
        let has = self.shelf_of(computer, server).and_then(|shelf| shelf.all.iter().find(|own| shown.is(own)));
        let found = self.project_of(computer, server, shown);
        let project = found.and_then(Result::ok);
        let offer = self.offer_of(computer, server, shown);
        let say = |words: &str| self.of_kind(server, kind.id, words, &[]);

        let busy = computer.away.is_some() || server.backing.is_some() || self.is_doing();
        let button = match has {
            Some(_) => PaperButton {
                key: "uninstall".into(),
                variant: PaperButtonVariant::Danger,
                on_click: Action::new(Act::Ask(Dialog::RemoveAddon { shown: shown.clone(), over: true })),
                children: nodes![icon("delete"), self.say("addons.uninstall")],
                ..Default::default()
            },
            None => PaperButton {
                key: "install".into(),
                variant: PaperButtonVariant::Success,
                on_click: Action::new(Act::Ask(Dialog::InstallAddon(Chosen { shown: shown.clone(), over: true, ..Default::default() }))),
                children: nodes![self.busy_icon(self.is_doing(), "download"), self.say("addons.install")],
                ..Default::default()
            },
        };
        let button = PaperButton { effect: true, disabled: busy, ..button };
        let page = Page { id: &shown.server, computer, server, kind };
        let buttons = has.and_then(|own| self.update_button(page, own, ControlSize::default())).into_iter().chain(nodes![button]).collect();
        let buttons = PaperFlex { wrap: true, ..row(PaperSpacing::Half, buttons) };
        let name = has.map(|own| self.addon_name(own)).or(offer.map(|own| own.name.clone())).unwrap_or_default();
        let about = match has {
            Some(own) if shown.project.is_empty() => own.file.clone(),
            _ => offer.map(|own| shorter(&own.about, LONG)).unwrap_or_default(),
        };
        let mut words = Vec::new();
        if !shown.project.is_empty() {
            let href = project.map_or_else(|| addons.page_of(kind, &shown.project), |own| own.link.clone());
            words.extend(nodes![PaperLink { href, children: say("openPage"), ..Default::default() }]);
        }
        words.extend(nodes![
            PaperText { size: Some(5), weight: Some(700), children: name.clone(), ..Default::default() },
            PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: about, ..Default::default() }
        ]);
        let words = PaperFlex { gap: PaperSpacing::Onefourth, grow: true, min_width: Some(PaperSize::Field), children: words, ..Default::default() };
        let face = avatar(offer.map_or("", |own| &own.icon), kind.symbol, AvatarSize::Large);
        let mut children = nodes![PaperFlex { wrap: true, ..row(PaperSpacing::Full, nodes![face, words, buttons]) }];
        let part = |title: &str, body: Node| {
            let title = PaperText { size: Some(3), weight: Some(700), children: self.say(title), ..Default::default() };
            Node::from(PaperFlex { gap: PaperSpacing::Onefourth, children: nodes![title, body], ..Default::default() })
        };
        let quiet = |words: String| Node::from(PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: words, ..Default::default() });
        if shown.project.is_empty() {
            let is_ours = has.is_some_and(|own| own.stands == Stands::Uploaded);
            children.push(part("addons.detail.about", quiet(say(if is_ours { "detail.uploadedNote" } else { "detail.outsideNote" }))));
        } else {
            let body = match found {
                None => quiet(say("detail.loading")),
                Some(Err(why)) => self.again(&shown.server, self.say("addons.detail.loadFailedTitle"), why, busy).into(),
                Some(Ok(own)) if own.body.trim().is_empty() => quiet(self.say("addons.detail.noDescription")),
                Some(Ok(own)) => PaperMarkdown { text: own.body.clone(), pictures: own.pictures.clone() }.into(),
            };
            children.extend([part("addons.detail.about", body), part("addons.detail.information", self.addon_facts(has, project))]);
        }
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        Some(
            PaperModal { key: "addon".into(), size: ModalSize::Large, page: name, on_close: Action::new(Act::CloseDialog), children, ..Default::default() }
                .into(),
        )
    }

    /// What's known of one, wherever it was last seen.
    fn offer_of<'a>(&self, computer: &'a Computer, server: &Server, shown: &Shown) -> Option<&'a Offer> {
        let is = |own: &&Offer| own.project == shown.project;
        let listed = || match self.library_of(computer, server, &shown.kind)?.0 {
            Seen::Library { all, .. } => all.iter().find(is),
            _ => None,
        };
        let known = || self.shelf_of(computer, server)?.all.iter().find(|own| shown.is(own))?.known.as_ref().map(|own| &own.offer);
        self.project_of(computer, server, shown).and_then(Result::ok).map(|own| &own.offer).or_else(known).or_else(listed)
    }

    fn addon_facts(&self, has: Option<&Addon>, project: Option<&Project>) -> Node {
        let mut rows = project.map(|own| own.facts.clone()).unwrap_or_default();
        let version = match has {
            None => self.say("addons.detail.notInstalled"),
            Some(own) if own.version.is_empty() => self.say("addons.detail.unknownVersion"),
            Some(own) => versioned(&own.version),
        };
        rows.push((self.say("addons.detail.installedVersion"), version));
        PaperTable { rows: rows.into_iter().map(|(words, value)| [words, value]).collect(), ..Default::default() }.into()
    }

    /// Which version of one to install, and what comes with that.
    pub fn install_dialog(&self, computers: &[Computer], own: &Chosen) -> Option<Node> {
        let (computer, server) = find(computers, &own.shown.server)?;
        let (_, kinds) = Self::addons_of(server)?;
        let kind = kinds.into_iter().find(|kind| kind.id == own.shown.kind)?;
        let say = |words: &str| self.of_kind(server, kind.id, words, &[]);
        let offer = self.offer_of(computer, server, &own.shown);
        let name = offer.map(|own| own.name.clone()).unwrap_or_default();
        let found = self.project_of(computer, server, &own.shown);
        let project = found.and_then(Result::ok);
        let mut children = Vec::new();
        if kind.of_world {
            children.extend(nodes![PaperText {
                preset: PaperTextPreset::Body,
                children: offer.map(|own| own.about.clone()).unwrap_or_default(),
                ..Default::default()
            }]);
            children.extend(project.map(|own| PaperLink { href: own.link.clone(), children: say("openPage"), ..Default::default() }.into()));
        }
        match found {
            None => children.push(self.quiet_text(say("modals.loadingVersions"))),
            Some(Err(why)) => {
                let title = WORDS.get(&self.lang, "addons.modals.versionsFailedTitle", &[("title", &name)]);
                children.extend(nodes![self.again(&own.shown.server, title, why, computer.away.is_some())]);
            }
            Some(Ok(project)) if project.releases.is_empty() => {
                let title = self.say("addons.noCompatibleBuild");
                let words = say("{kind}.noBuild");
                children.extend(nodes![PaperQuote {
                    variant: Some(PaperRole::Warning),
                    icon: "warning".into(),
                    title,
                    children: nodes![words],
                    ..Default::default()
                }]);
            }
            Some(Ok(project)) => {
                let label = |place: usize, version: &str| match kind.of_world {
                    true => version.to_string(),
                    false if place == 0 => self.of_kind(server, kind.id, "recommended", &[("version", &version)]),
                    false => format!("v{version}"),
                };
                let all = project.releases.iter().enumerate().map(|(place, own)| (own.id.clone(), label(place, &own.version))).collect();
                children.push(self.releases_menu(all, &own.release));
                let plan = self.look_at_plan(computer, server, own);
                let known = plan.as_ref().and_then(|plan| computer.seen(plan));
                match known {
                    Some(Seen::Plan(Ok(plan))) => children.extend(self.what_comes(kind.id, plan, own)),
                    Some(Seen::Plan(Err(why))) => {
                        children.extend(nodes![self.again(&own.shown.server, self.say("addons.plan.failed"), why, computer.away.is_some())]);
                    }
                    _ if plan.is_some() => children.push(self.quiet_text(self.say("addons.plan.resolving"))),
                    _ => children.push(self.quiet_text(say("{kind}.installNote"))),
                }
            }
        }
        let ready = computer.away.is_none() && server.backing.is_none() && self.get_addon(computers).is_some();
        let footer = self.install_footer(ready, if kind.linked { "check" } else { "download" }, kind.linked, Act::GetAddon);
        let title = WORDS.get(&self.lang, if kind.linked { "addons.useTitle" } else { "addons.installTitle" }, &[("title", &name)]);
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        Some(Self::modal(title, ModalSize::Medium, children, footer))
    }

    pub fn quiet_text(&self, words: String) -> Node {
        PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: words, ..Default::default() }.into()
    }

    /// The versions to choose from, by their IDs. One leaves nothing to choose.
    pub fn releases_menu(&self, all: Vec<(String, String)>, chosen: &str) -> Node {
        let title = PaperText { size: Some(3), weight: Some(700), children: self.say("addons.modals.version"), ..Default::default() };
        let own: Node = match &all[..] {
            [(_, only)] => PaperText { size: Some(3), color: Some(PaperColor::TextSubtle), children: only.clone(), ..Default::default() }.into(),
            _ => PaperSelectMenu {
                key: "release".into(),
                value: all.iter().find(|(id, _)| id == chosen).or(all.first()).map(|(id, _)| id.clone()).unwrap_or_default(),
                full_width: true,
                disabled: self.waits,
                on_value_change: Action::new(Act::Release),
                children: all.into_iter().map(|(value, children)| PaperSelectMenuItem { value, children, ..Default::default() }.into()).collect(),
                ..Default::default()
            }
            .into(),
        };
        PaperFlex { gap: PaperSpacing::Half, children: nodes![title, own], ..Default::default() }.into()
    }

    pub fn install_footer(&self, ready: bool, symbol: &str, uses: bool, act: Act) -> Vec<Node> {
        let words = match (uses, self.waits) {
            (false, false) => "addons.install",
            (false, true) => "addons.installing",
            (true, false) => "addons.use",
            (true, true) => "addons.setting",
        };
        nodes![
            PaperButton {
                key: "cancel".into(),
                variant: PaperButtonVariant::Text,
                disabled: self.waits,
                on_click: Action::new(Act::CloseDialog),
                children: nodes![self.say("common.cancel")],
                ..Default::default()
            },
            PaperButton {
                key: "sure".into(),
                variant: PaperButtonVariant::Success,
                disabled: !ready || self.waits,
                on_click: Action::new(act),
                children: nodes![self.busy_icon(self.waits, symbol), self.say(words)],
                ..Default::default()
            }
        ]
    }

    fn version_of(&self, own: &Part) -> String {
        let Some(version) = &own.version else { return self.say("addons.plan.unresolved") };
        WORDS.get(&self.lang, "addons.plan.versionWithGames", &[("version", version), ("games", &own.games.join(", "))])
    }

    /// What else comes along, or can, and why it may not be a good idea.
    fn what_comes(&self, kind: &str, plan: &Plan, chosen: &Chosen) -> Vec<Node> {
        let title = |words: &str| Node::from(PaperText { size: Some(3), weight: Some(700), children: self.say(words), ..Default::default() });
        let warning = |title: &str, words: String| {
            Node::from(PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "warning".into(),
                title: self.say(title),
                children: nodes![words],
                ..Default::default()
            })
        };
        let mut children: Vec<Node> = plan.trouble.iter().map(|why| warning("addons.plan.cantInstallTitle", why.clone())).collect();
        if !plan.needs.is_empty() {
            children.push(title("addons.plan.alsoInstalls"));
            children.extend(plan.needs.iter().map(|own| {
                let name = PaperText { size: Some(3), children: own.name.clone(), ..Default::default() };
                if own.version.as_ref().is_some_and(String::is_empty) {
                    // There's only one of it
                    return name.into();
                }
                PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::Half, nodes![name, self.quiet_text(self.version_of(own))]) }.into()
            }));
        }
        if let Some(kept) = WORDS.find(&self.lang, &format!("addons.{kind}.kept"), &[]).filter(|_| !plan.needs.is_empty()) {
            children.push(self.quiet_text(kept));
        }
        if !plan.likes.is_empty() {
            children.push(title("addons.plan.optional"));
            children.extend(plan.likes.iter().map(|own| {
                PaperCheckbox {
                    key: own.project.clone(),
                    checked: chosen.too.contains(&own.project),
                    disabled: own.version.is_none() || self.waits,
                    label: own.name.clone(),
                    description: self.version_of(own),
                    on_change: Action::new(Act::AddonToo(own.project.clone())),
                }
                .into()
            }));
        }
        if !plan.brings.is_empty() {
            children.push(self.quiet_text(WORDS.get(&self.lang, "addons.plan.alsoPullsIn", &[("names", &plan.brings.join(", "))])));
        }
        if !plan.clashes.is_empty() {
            let words = WORDS.get(&self.lang, "addons.plan.incompatibleBody", &[("names", &plan.clashes.join(", "))]);
            children.push(warning("addons.plan.incompatibleTitle", words));
        }
        children
    }

    /// What the dialog that's open wants, and what someone chose to come along, once that can be had.
    pub fn get_addon(&self, computers: &[Computer]) -> Option<(String, To)> {
        let Some(Dialog::InstallAddon(own)) = &self.dialog else { return None };
        let (computer, server) = find(computers, &own.shown.server)?;
        if let Some(look) = self.look_at_plan(computer, server, own) {
            let Seen::Plan(Ok(Plan { trouble: None, .. })) = computer.seen(&look)? else { return None };
        }
        Some((own.shown.server.clone(), To::Addon(Errand::Get(self.wanted(computer, server, own)?))))
    }

    /// What the dialog that's open is to take away.
    pub fn remove_addon(&self, computers: &[Computer]) -> Option<(String, To)> {
        let Some(Dialog::RemoveAddon { shown, .. }) = &self.dialog else { return None };
        let (computer, server) = find(computers, &shown.server)?;
        let own = self.shelf_of(computer, server)?.all.iter().find(|own| shown.is(own))?;
        Some((shown.server.clone(), To::Addon(Errand::Remove { kind: own.kind.clone(), files: vec![own.file.clone()] })))
    }

    /// Something of this kind is there now, or something else. Whether the server runs is told with that, since it
    /// only reads some when it starts.
    pub fn runs_now(computers: &[Computer], server: &str) -> bool {
        find(computers, server).is_some_and(|(_, own)| own.live.status != Status::Offline)
    }

    /// The command that has a server read those of this kind again.
    pub fn reload_of(&self, computers: &[Computer], server: &str, kind: &str) -> Option<&'static str> {
        Self::addons_of(find(computers, server)?.1)?.1.into_iter().find(|own| own.id == kind)?.reload
    }

    pub fn remove_dialog(&self, computers: &[Computer], shown: &Shown) -> Option<Node> {
        let (computer, server) = find(computers, &shown.server)?;
        let own = self.shelf_of(computer, server)?.all.iter().find(|own| shown.is(own))?;
        let (title, online) = (self.addon_name(own), server.live.status != Status::Offline);
        let words = [("title", &title as &dyn Display), ("name", &own.file)];
        let body = if online && WORDS.find(&self.lang, &format!("addons.{}.removeOnline", own.kind), &[]).is_some() { "removeOnline" } else { "removeBody" };
        let is_mod = Self::mods_of(server).is_some_and(|kind| kind.id == own.kind);
        Some(self.sure_dialog(
            self.of_kind(server, &own.kind, "{kind}.removeTitle", &words),
            self.of_kind(server, &own.kind, &format!("{{kind}}.{body}"), &words),
            None,
            is_mod,
            Act::RemoveAddon,
        ))
    }

    /// Asks before something goes. `more` is what else there's to say.
    pub fn sure_dialog(&self, title: String, body: String, more: Option<Node>, uninstalls: bool, act: Act) -> Node {
        let words = match (uninstalls, self.waits) {
            (true, false) => "addons.uninstall",
            (true, true) => "addons.uninstalling",
            (false, false) => "common.remove",
            (false, true) => "addons.removing",
        };
        let footer = nodes![
            PaperButton {
                key: "cancel".into(),
                disabled: self.waits,
                on_click: Action::new(Act::CloseDialog),
                children: nodes![self.say("common.cancel")],
                ..Default::default()
            },
            PaperButton {
                key: "sure".into(),
                variant: PaperButtonVariant::Danger,
                disabled: self.waits,
                on_click: Action::new(act),
                children: nodes![icon("delete"), self.say(words)],
                ..Default::default()
            }
        ];
        let body = PaperText { preset: PaperTextPreset::Body, children: body, ..Default::default() }.into();
        let children = [body].into_iter().chain(more).collect();
        Self::modal(title, ModalSize::Small, nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }], footer)
    }

    /// Those that couldn't be updated, and why.
    pub fn updates_dialog(&self, computers: &[Computer], id: &str, kind: &str, own: &Updated) -> Option<Node> {
        let (computer, server) = find(computers, id)?;
        let say = |words: &str| self.of_kind(server, kind, words, &[]);
        let text = |words: String| Node::from(PaperText { preset: PaperTextPreset::Body, children: words, ..Default::default() });
        let head = |words: &str| Node::from(PaperText { preset: PaperTextPreset::Heading, children: self.say(words), ..Default::default() });
        let name = |name: &str| Node::from(PaperText { size: Some(3), weight: Some(600), children: name.into(), ..Default::default() });
        let part = |children| Node::from(PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() });
        let both = |children| Node::from(PaperFlex { gap: PaperSpacing::Onefourth, children, ..Default::default() });
        let away = computer.away.is_some();
        let mut parts = Vec::new();
        if !own.stranded.is_empty() {
            let mut children = vec![head("addons.noCompatibleBuild"), text(say("updates.noBuildBody"))];
            children.extend(own.stranded.iter().map(|(file, title, versions)| {
                let versions = if versions.is_empty() { self.say("addons.updates.anotherVersion") } else { versions.join(", ") };
                let targets = WORDS.get(&self.lang, "addons.updates.latestTargets", &[("versions", &versions)]);
                let button = PaperButton {
                    key: format!("uninstall {file}"),
                    variant: PaperButtonVariant::Danger,
                    disabled: self.waits || away,
                    on_click: Action::new(Act::RemoveStranded(Some(file.clone()))),
                    children: nodes![icon("delete"), self.say("addons.uninstall")],
                    ..Default::default()
                };
                let children = nodes![both(vec![name(title), self.quiet_text(targets)]), button];
                PaperFlex { key: file.clone(), justify: Justify::SpaceBetween, ..row(PaperSpacing::Half, children) }.into()
            }));
            parts.push(part(children));
        }
        if !own.failed.is_empty() {
            let why = |why: &str| PaperText { preset: PaperTextPreset::Body, color: Some(PaperColor::TextSubtle), children: why.into(), ..Default::default() };
            let rows = own.failed.iter().map(|(title, reason)| both(vec![name(title), why(reason).into()]));
            parts.push(part([head("addons.updates.notUpdatedTitle")].into_iter().chain(rows).collect()));
        }
        if !own.unknown.is_empty() {
            let rows = own.unknown.iter().map(|own| name(own));
            parts.push(part([head("addons.updates.notCheckedTitle"), text(say("updates.notCheckedBody"))].into_iter().chain(rows).collect()));
        }
        let mut footer = Vec::new();
        if own.stranded.len() > 1 {
            footer.extend(nodes![PaperButton {
                key: "all".into(),
                variant: PaperButtonVariant::Danger,
                disabled: self.waits || away,
                on_click: Action::new(Act::RemoveStranded(None)),
                children: nodes![self.say("addons.updates.uninstallIncompatible")],
                ..Default::default()
            }]);
        }
        footer.extend(nodes![PaperButton {
            key: "close".into(),
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("addons.close")],
            ..Default::default()
        }]);
        let title = match own.stranded.is_empty() && own.failed.is_empty() {
            true => self.of_kind(server, kind, "updates.notChecked", &[("count", &own.unknown.len())]),
            false => say("updates.failedTitle"),
        };
        Some(Self::modal(title, ModalSize::Medium, nodes![PaperFlex { gap: PaperSpacing::Full, children: parts, ..Default::default() }], footer))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_someone_else_wrote_is_said_once_and_cut_between_letters() {
        assert_eq!(["1.2", "v1.2", "V3", "vanilla"].map(versioned), ["v1.2", "v1.2", "V3", "vvanilla"]);
        assert_eq!((shorter("été là", 4), shorter("été", 3), capitalized("élan")), ("été…".into(), "été".into(), "Élan".into()));
    }
}
