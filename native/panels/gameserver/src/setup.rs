//! What a new server is to be, and how one that isn't set up yet gets there.
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

use anyhow::{Context, Error};
use paper::{everywhere::key, panel::Panel, *};
use tokio::{sync::mpsc, task::JoinSet, time::sleep};

use crate::{
    WORDS,
    addons::avatar,
    games::{self, Endpoints, Game, PackRelease, Packs, Pending, Runs, Version},
    list::{NAME_MAX, new_name},
    server::explain,
    window::{Act, Art, Computer, Window, icon, row},
    words::{Choice, Offer, Server, Setup, Step, To},
};

/// How long what was looked up is good for.
const FRESH: Duration = Duration::from_secs(600);
/// How long nothing may be typed before the library is asked.
const TYPING: Duration = Duration::from_millis(300);
/// How many modpacks are shown, how many more each time, and the most.
const SOME: u32 = 24;
const MANY: u32 = 100;
/// Stands for a modpack among the software, until it's known what that needs.
pub const PACK: &str = "modpack";

/// What someone has chosen so far.
#[derive(Default)]
pub struct Draft {
    /// The ID it's going to have, so that pressing twice doesn't make two.
    id: String,
    pub name: String,
    /// What it's called until someone, or a modpack, says otherwise.
    usual: String,
    pub computer: String,
    pub game: String,
    /// Without a version until someone picks one. The newest is taken then.
    pub software: String,
    pub version: String,
    /// Those that aren't quite ready are offered too.
    pub early: bool,
    /// The modpack, by its ID in the library.
    pub project: String,
    /// What someone looks for among them, and how many are shown.
    pub typed: String,
    many: u32,
    /// What was found last, until there's something new.
    last: Vec<Offer>,
    /// The server whose backup it's made from, and which of them. The last one until someone picks one.
    pub of: String,
    pub backup: String,
}

impl Draft {
    /// Of a server that isn't there yet.
    pub fn new(computers: &[Computer], lang: &str) -> Self {
        let Some(game) = games::all().iter().find(|game| game.runs.is_some()) else { return Self::default() };
        let named = WORDS.get(lang, "setup.nameOf", &[("game", &game.name)]);
        let taken = |name: &str| computers.iter().flat_map(|own| &own.state.servers).any(|server| server.name == name);
        let mut name = named.clone();
        for number in 2.. {
            if !taken(&name) {
                break;
            }
            name = format!("{named} {number}");
        }
        let computer = computers.first().map(|own| own.info.id.clone()).unwrap_or_default();
        Self { id: format!("s-{}", new_name()), usual: name.clone(), name, computer, ..Self::of(game, &Choice::default()) }
    }

    /// Of one that isn't set up, or to choose something else for one that is.
    pub fn of(game: &Game, choice: &Choice) -> Self {
        let own = Self { game: game.id.into(), many: SOME, ..Default::default() };
        if let Some(pack) = choice.pack.as_ref().filter(|own| !own.project.is_empty()) {
            return Self { software: PACK.into(), project: pack.project.clone(), version: pack.release.clone(), ..own };
        }
        let first = game.runs.and_then(|runs| runs.software().first()).map(|own| own.id).unwrap_or_default();
        let software = if choice.software.is_empty() { first } else { &choice.software };
        Self { software: software.into(), version: choice.version.clone(), ..own }
    }

    pub fn key(&self) -> String {
        key(&self.computer, &self.id)
    }

    /// Takes this modpack, or none.
    pub fn take(&mut self, project: String) {
        let name = self.last.iter().find(|own| own.project == project).map_or(&self.usual, |own| &own.name);
        if !self.usual.is_empty() && (self.name == self.usual || self.last.iter().any(|own| own.name == self.name)) {
            self.name = name.chars().take(NAME_MAX).collect();
        }
        (self.project, self.version) = (project, String::new());
    }

    pub fn more(&mut self) {
        self.many = (self.many + SOME).min(MANY);
    }

    /// What has to be known to go on with this.
    fn query(&self) -> Query {
        let game = self.game.clone();
        match self.software.as_str() {
            PACK if self.project.is_empty() => Query::Packs { game, typed: self.typed.trim().into(), many: self.many },
            PACK => Query::Releases { game, project: self.project.clone() },
            _ => Query::Versions { game, software: self.software.clone() },
        }
    }

    /// The version that's chosen, or would be.
    fn version<'a>(&self, all: &'a [Listed]) -> Option<&'a Listed> {
        let own = all.iter().find(|own| own.id == self.version && (self.early || !own.early));
        own.or_else(|| all.iter().find(|own| !own.early)).or(all.first())
    }

    /// What it's to be, once that's known.
    pub fn chosen(&self, catalog: &Catalog) -> Option<Choice> {
        match catalog.of(self)? {
            Ok(Answer::Versions(all) | Answer::Releases(_, all)) => Some(self.version(all)?.choice.clone()),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Query {
    Versions { game: String, software: String },
    Packs { game: String, typed: String, many: u32 },
    Releases { game: String, project: String },
}

enum Answer {
    Versions(Vec<Listed>),
    /// And whether there are more.
    Packs(Vec<Offer>, bool),
    Releases(Offer, Vec<Listed>),
}

/// A version that can be chosen.
struct Listed {
    id: String,
    /// What it's called.
    name: String,
    /// What else there is to say.
    about: String,
    early: bool,
    choice: Choice,
}

impl Query {
    fn ask(&self, runs: &'static dyn Runs, endpoints: &Endpoints, lang: &str) -> Pending<Answer> {
        let endpoints = endpoints.clone();
        match self.clone() {
            Self::Versions { software, .. } => {
                let looking = runs.versions(&software, &endpoints);
                Box::pin(async move {
                    let listed = |own: Version| {
                        let choice = Choice { software: software.clone(), version: own.id.clone(), pack: None };
                        Listed { name: own.id.clone(), id: own.id, about: String::new(), early: own.early, choice }
                    };
                    Ok(Answer::Versions(looking.await?.into_iter().map(listed).collect()))
                })
            }
            Self::Packs { typed, many, .. } => Box::pin(async move {
                if !typed.is_empty() {
                    sleep(TYPING).await;
                }
                let (all, more) = runs.packs().context("it has no modpacks")?.find(typed, many, endpoints).await?;
                Ok(Answer::Packs(all, more && many < MANY))
            }),
            Self::Releases { game, project } => {
                let lang = lang.to_string();
                Box::pin(async move {
                    let (own, all) = runs.packs().context("it has no modpacks")?.releases(project, endpoints, lang).await?;
                    let game = games::find(&game).map_or("", |own| own.name);
                    let listed = |PackRelease { early, choice }: PackRelease| {
                        let pack = choice.pack.clone().unwrap_or_default();
                        let software = runs.software().iter().find(|own| own.id == choice.software).map_or("", |own| own.name);
                        Listed { id: pack.release, name: pack.version, about: format!(" · {game} {} · {software}", choice.version), early, choice }
                    };
                    Ok(Answer::Releases(own, all.into_iter().map(listed).collect()))
                })
            }
        }
    }
}

struct Listing {
    asked: Instant,
    /// It ends when this goes.
    going: Option<JoinSet<()>>,
    found: Option<Result<Answer, Error>>,
}

/// What was looked up for those who choose software: the versions there are, and modpacks.
pub struct Catalog {
    all: HashMap<Query, Listing>,
    news: mpsc::UnboundedSender<Found>,
}

pub struct Found(Query, Result<Answer, Error>);

impl Catalog {
    pub fn new(news: mpsc::UnboundedSender<Found>) -> Self {
        Self { all: HashMap::new(), news }
    }

    fn of(&self, draft: &Draft) -> Option<&Result<Answer, Error>> {
        self.all.get(&draft.query())?.found.as_ref()
    }

    /// Looks up what's needed to go on with these, unless that's known.
    pub fn want<'a>(&mut self, panel: &Panel, drafts: impl Iterator<Item = (&'a mut Draft, &'a str)>) {
        let mut wanted = HashSet::new();
        for (draft, lang) in drafts {
            if let Some(Ok(Answer::Packs(all, _))) = self.of(draft)
                && draft.last != *all
            {
                draft.last.clone_from(all);
            }
            let query = draft.query();
            wanted.insert(query.clone());
            let is_known = |own: &Listing| own.going.is_some() || own.asked.elapsed() < FRESH || matches!(own.found, Some(Err(_)));
            if self.all.get(&query).is_some_and(is_known) {
                continue;
            }
            let Some(runs) = games::find(&draft.game).and_then(|game| game.runs) else { continue };
            let found = self.all.remove(&query).and_then(|own| own.found);
            let (news, looking) = (self.news.clone(), query.ask(runs, panel.endpoints(), lang));
            let (mut going, own) = (JoinSet::new(), query.clone());
            going.spawn(async move {
                // quiet: fails only when this program is ending
                let _ = news.send(Found(own, looking.await));
            });
            self.all.insert(query, Listing { asked: Instant::now(), going: Some(going), found });
        }
        // Someone typed on, and so waits for something else
        self.all.retain(|query, own| !matches!(query, Query::Packs { .. }) || wanted.contains(query) || own.going.is_none() && own.asked.elapsed() < FRESH);
    }

    /// The best there is of the modpack that a server has, when that's newer.
    pub fn newer(&self, draft: &Draft, has: &Choice) -> Option<&Choice> {
        let pack = has.pack.as_ref()?;
        let query = Query::Releases { game: draft.game.clone(), project: pack.project.clone() };
        let Some(Ok(Answer::Releases(_, all))) = &self.all.get(&query)?.found else { return None };
        // The newest come first
        let new = all.iter().take_while(|own| own.id != pack.release).find(|own| !own.early)?;
        all.iter().any(|own| own.id == pack.release).then_some(&new.choice)
    }

    pub fn hear(&mut self, Found(query, went): Found) {
        if let Err(error) = &went {
            eprintln!("no answer to {query:?}: {error:#}");
        }
        let Some(own) = self.all.get_mut(&query) else { return };
        own.going = None;
        // Those that were known are still there
        if went.is_ok() || !matches!(own.found, Some(Ok(_))) {
            own.found = Some(went);
        }
    }

    /// What couldn't be looked up is tried again.
    pub fn forget_failures(&mut self) {
        self.all.retain(|_, own| !matches!(own.found, Some(Err(_))));
    }

    /// Where the pictures are of all that it has.
    pub fn icons(&self) -> impl Iterator<Item = &str> {
        let offers = self.all.values().filter_map(|own| own.found.as_ref()?.as_ref().ok()).flat_map(|own| match own {
            Answer::Versions(_) => &[],
            Answer::Packs(all, _) => &all[..],
            Answer::Releases(own, _) => std::slice::from_ref(own),
        });
        offers.map(|own| own.icon.as_str()).filter(|own| !own.is_empty())
    }
}

/// What its makers call it, or its modpack, and which version that is.
pub fn called<'a>(server: &Server, choice: &'a Choice) -> (&'a str, &'a str) {
    if let Some(pack) = &choice.pack {
        return (&pack.name, &pack.version);
    }
    let runs = games::find(&server.game).and_then(|game| game.runs);
    let own = runs.and_then(|runs| runs.software().iter().find(|own| own.id == choice.software));
    (own.map_or(&choice.software, |own| own.name), &choice.version)
}

impl Window {
    /// The page of a server that isn't there yet.
    pub fn new_server(&self, computers: &[Computer], art: &Art, catalog: &Catalog) -> Node {
        let title = PaperText { preset: PaperTextPreset::Title, children: self.say("setup.title"), ..Default::default() };
        let from_backup = PaperButton {
            key: "from backup".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Outline,
            on_click: Action::new(Act::FromBackup),
            children: nodes![icon("settings_backup_restore"), self.say("fromBackup.button")],
            ..Default::default()
        };
        let title = row(PaperSpacing::Half, nodes![self.back(), title]);
        let mut children = nodes![PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::Half, nodes![title, from_backup]) }];
        children.extend(nodes![self.name_input()]);
        let away = computers.iter().any(|own| own.info.id == self.draft.computer && own.away.is_some());
        children.extend(self.computers(computers));
        children.extend(self.form(art, catalog));
        children.extend(nodes![self.create("setup.create", catalog, away)]);
        PaperPage { key: "new".into(), children, ..Default::default() }.into()
    }

    pub fn name_input(&self) -> PaperInput {
        PaperInput {
            key: "name".into(),
            label: self.say("dialogs.name"),
            value: self.draft.name.clone(),
            full_width: true,
            on_input: Action::new(Act::Name),
            ..Default::default()
        }
    }

    /// Which computer it's to run on. With one, there's nothing to choose.
    pub fn computers(&self, computers: &[Computer]) -> Option<Node> {
        (computers.len() > 1).then(|| {
            let items = computers.iter().map(|own| {
                PaperSelectorItem {
                    value: own.info.id.clone(),
                    icon: nodes![icon(&own.info.icon)],
                    description: if own.away.is_some() { self.say("status.unreachable") } else { String::new() },
                    disabled: own.away.is_some(),
                    children: own.info.name.clone(),
                }
                .into()
            });
            let computer = PaperSelector {
                key: "computer".into(),
                value: self.draft.computer.clone(),
                on_value_change: Action::new(Act::Computer),
                children: items.collect(),
                ..Default::default()
            };
            self.field("setup.runsOn", computer).into()
        })
    }

    /// A selector with its name above, as inputs have it.
    pub fn field(&self, words: &str, selector: PaperSelector) -> PaperFlex {
        let name = PaperText { size: Some(2), weight: Some(600), children: self.say(words), ..Default::default() };
        PaperFlex { gap: PaperSpacing::Onefourth, children: nodes![name, selector], ..Default::default() }
    }

    /// Which software, and which version.
    pub fn form(&self, art: &Art, catalog: &Catalog) -> Vec<Node> {
        let Some(runs) = games::find(&self.draft.game).and_then(|game| game.runs) else { return Vec::new() };
        let item = |id: &str, own: PaperIcon, description: String, name: String| {
            Node::from(PaperSelectorItem { value: id.into(), icon: nodes![own], description, disabled: false, children: name })
        };
        let mut items: Vec<Node> = Vec::new();
        for own in runs.software() {
            let about = self.say(&format!("setup.about.{}", own.id));
            let about = if own.recommended { format!("{} {about}", self.say("setup.recommended")) } else { about };
            items.push(item(own.id, art.software(own.id), about, own.name.into()));
        }
        if runs.packs().is_some() {
            items.push(item(PACK, icon("package_2"), self.say("packs.about"), self.say("packs.title")));
        }
        let software = PaperSelector {
            key: "software".into(),
            direction: Direction::Vertical,
            value: self.draft.software.clone(),
            on_value_change: Action::new(Act::Software),
            children: items,
        };
        let mut children = nodes![self.field("setup.software", software)];
        let found = catalog.of(&self.draft);
        if let Some(packs) = runs.packs().filter(|_| self.draft.software == PACK && self.draft.project.is_empty()) {
            children.extend(self.packs(packs, found, art));
        } else if let Some(Err(error)) = found {
            children.extend(nodes![self.unfound("setup.noVersions", error)]);
        } else {
            let (pack, all) = match found {
                Some(Ok(Answer::Versions(all))) => (None, Some(all)),
                Some(Ok(Answer::Releases(own, all))) => (Some(own), Some(all)),
                _ => (None, None),
            };
            if self.draft.software == PACK {
                children.extend(self.pack(pack, art));
            }
            children.extend(self.versions(all));
        }
        children
    }

    fn unfound(&self, words: &str, error: &Error) -> PaperQuote {
        let again =
            PaperButton { size: ControlSize::Small, on_click: Action::new(Act::Again), children: nodes![self.say("setup.again")], ..Default::default() };
        PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title: self.say(words), children: nodes![explain(error, &self.lang), again] }
    }

    /// The modpacks to choose from.
    fn packs(&self, packs: &dyn Packs, found: Option<&Result<Answer, Error>>, art: &Art) -> Vec<Node> {
        let words = |words: &str| WORDS.get(&self.lang, words, &[("library", &packs.library())]);
        let mut children = nodes![PaperInput {
            key: "packs".into(),
            icon: "search".into(),
            placeholder: words("addons.search"),
            value: self.draft.typed.clone(),
            full_width: true,
            on_input: Action::new(Act::SeekPack),
            ..Default::default()
        }];
        if let Some(Err(error)) = found {
            children.extend(nodes![self.unfound("packs.unfound", error)]);
        } else if !self.draft.last.is_empty() {
            let card = |own: &Offer| {
                let own = Offer { icon: art.web_icon(&own.icon), ..own.clone() };
                self.offer_card(&own, "package_2", Vec::new(), Action::new(Act::Pack(own.project.clone())))
            };
            let cards = self.draft.last.iter().map(card).collect();
            children.extend(nodes![PaperGrid { key: "offers".into(), min: Some(PaperSize::CardMin), children: cards, ..Default::default() }]);
        } else if found.is_some() {
            children.extend(nodes![PaperEmptyState { icon: "search".into(), title: self.say("packs.none"), ..Default::default() }]);
        } else {
            children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]);
        }
        if let Some(Ok(Answer::Packs(_, true))) = found {
            children.extend(nodes![self.more(Act::MorePacks)]);
        }
        children
    }

    /// The one that's chosen, with a way back to the others.
    fn pack(&self, own: Option<&Offer>, art: &Art) -> Vec<Node> {
        let own = own.or(self.draft.last.iter().find(|own| own.project == self.draft.project));
        let Some(own) = own else { return nodes![PaperLoader { centered: true, ..Default::default() }] };
        let name = PaperText { weight: Some(600), children: own.name.clone(), ..Default::default() };
        let about = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: own.about.clone(), ..Default::default() };
        let words = PaperFlex { grow: true, gap: PaperSpacing::Onefourth, children: nodes![name, about], ..Default::default() };
        let other = PaperButton {
            key: "other pack".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Outline,
            on_click: Action::new(Act::Pack(String::new())),
            children: nodes![self.say("packs.other")],
            ..Default::default()
        };
        let picture = avatar(&art.web_icon(&own.icon), "package_2", AvatarSize::Large);
        nodes![PaperCard { key: "pack".into(), children: nodes![row(PaperSpacing::Threefourths, nodes![picture, words, other])], ..Default::default() }]
    }

    /// The button that begins.
    pub fn create(&self, words: &str, catalog: &Catalog, away: bool) -> PaperFlex {
        let button = PaperButton {
            key: "create".into(),
            disabled: away || self.draft.chosen(catalog).is_none(),
            on_click: Action::new(Act::Create),
            children: nodes![self.say(words)],
            ..Default::default()
        };
        PaperFlex { justify: Justify::End, ..row(PaperSpacing::Half, nodes![button]) }
    }

    fn versions(&self, all: Option<&Vec<Listed>>) -> Vec<Node> {
        let list = all.map(Vec::as_slice).unwrap_or_default();
        let chosen = self.draft.version(list);
        // When it's the best there is, it's offered
        let offered = |own: &&Listed| self.draft.early || !own.early || chosen.is_some_and(|chosen| chosen.id == own.id);
        let item = |own: &Listed| PaperSelectMenuItem { value: own.id.clone(), children: format!("{}{}", own.name, own.about), ..Default::default() }.into();
        let menu = PaperSelectMenu {
            key: "version".into(),
            label: self.say("setup.version"),
            value: chosen.map(|own| own.id.clone()).unwrap_or_default(),
            placeholder: self.say(if all.is_none() { "setup.looking" } else { "setup.none" }),
            disabled: list.is_empty(),
            full_width: true,
            searchable: true,
            search_placeholder: self.say("setup.search"),
            on_value_change: Action::new(Act::Version),
            children: list.iter().filter(offered).map(item).collect(),
        };
        let mut children = nodes![menu];
        if list.iter().any(|own| own.early) {
            let toggle = PaperToggle {
                key: "early".into(),
                checked: self.draft.early,
                title: self.say("setup.early"),
                on_change: Action::new(Act::Early),
                ..Default::default()
            };
            children.extend(nodes![row(PaperSpacing::Half, nodes![toggle, self.say("setup.early")])]);
        }
        children
    }

    /// What it's getting right now.
    pub fn step(&self, server: &Server, step: Step) -> String {
        // Its software is the only thing that isn't about the modpack
        let of_pack = matches!(step, Step::Looking | Step::Pack | Step::Addons);
        let mut choice = server.wanted.as_ref().unwrap_or(&server.choice).clone();
        choice.pack = choice.pack.filter(|_| of_pack);
        let (software, version) = called(server, &choice);
        let words = match step {
            Step::Looking => "setup.going.looking",
            Step::Pack | Step::Software => "setup.going.software",
            Step::Addons => "setup.going.addons",
            Step::Java { version } => return WORDS.get(&self.lang, "setup.going.java", &[("version", &version)]),
            Step::Installing => "setup.going.installing",
            Step::BackedUp => "setup.going.backedUp",
        };
        WORDS.get(&self.lang, words, &[("software", &software), ("version", &version)])
    }

    /// How getting what it needs goes, or why that didn't work.
    pub fn setup(&self, id: &str, server: &Server, away: bool) -> Option<Node> {
        Some(match server.setup.as_ref()? {
            Setup::Going { step, share } => {
                let cancel = PaperButton {
                    key: "cancel".into(),
                    size: ControlSize::Small,
                    variant: PaperButtonVariant::Text,
                    disabled: away,
                    on_click: Action::new(Act::Do(id.into(), To::Stop)),
                    children: nodes![self.say("common.cancel")],
                    ..Default::default()
                };
                let top = PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::Half, nodes![self.step(server, *step), cancel]) };
                let bar = PaperProgress { value: share.map(f32::from), variant: None };
                PaperCard { key: "setup".into(), gap: PaperSpacing::Half, children: nodes![top, bar], ..Default::default() }.into()
            }
            Setup::Failed { installing, why } => PaperQuote {
                variant: Some(PaperRole::Danger),
                icon: "error".into(),
                title: self.say(match (server.is_set_up, installing) {
                    (false, _) => "errors.setUp",
                    (true, true) => "errors.change",
                    (true, false) => "errors.start",
                }),
                children: nodes![why.as_str()],
            }
            .into(),
        })
    }
}
