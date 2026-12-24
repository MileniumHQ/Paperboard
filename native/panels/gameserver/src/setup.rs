//! What a new server is to be, and how one that isn't set up yet gets there.
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use anyhow::Error;
use paper::{everywhere::key, panel::Panel, *};
use tokio::sync::mpsc;

use crate::{
    WORDS,
    games::{self, Game, Version},
    list::new_name,
    server::explain,
    window::{Act, Art, Computer, Window, icon, row},
    words::{Choice, Server, Setup, Step, To},
};

/// How long a list of versions is good for.
const FRESH: Duration = Duration::from_secs(600);

/// What someone has chosen so far.
#[derive(Default)]
pub struct Draft {
    /// The ID it's going to have, so that pressing twice doesn't make two.
    id: String,
    pub name: String,
    pub computer: String,
    pub game: String,
    /// Without a version until someone picks one. The newest is taken then.
    pub choice: Choice,
    /// Those that aren't quite ready are offered too.
    pub early: bool,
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
        Self { id: format!("s-{}", new_name()), name, computer, ..Self::of(game, Choice::default()) }
    }

    /// Of one that isn't set up.
    pub fn of(game: &Game, choice: Choice) -> Self {
        let first = game.runs.and_then(|runs| runs.software().first()).map(|own| own.id.to_string()).unwrap_or_default();
        let choice = if choice.software.is_empty() { Choice { software: first, ..choice } } else { choice };
        Self { game: game.id.into(), choice, ..Default::default() }
    }

    pub fn key(&self) -> String {
        key(&self.computer, &self.id)
    }

    /// The version that's chosen, or would be.
    fn version<'a>(&self, all: &'a [Version]) -> Option<&'a Version> {
        let own = all.iter().find(|own| own.id == self.choice.version && (self.early || !own.early));
        own.or_else(|| all.iter().find(|own| !own.early)).or(all.first())
    }

    /// What it's to be, once that's known.
    pub fn chosen(&self, catalog: &Catalog) -> Option<Choice> {
        let Ok(all) = catalog.of(self)? else { return None };
        Some(Choice { version: self.version(all)?.id.clone(), ..self.choice.clone() })
    }
}

/// A game, and software for it.
type Name = (String, String);

struct Listing {
    asked: Instant,
    going: bool,
    found: Option<Result<Vec<Version>, Error>>,
}

/// The versions there are of each software.
pub struct Catalog {
    lists: HashMap<Name, Listing>,
    news: mpsc::UnboundedSender<Found>,
}

pub struct Found(Name, Result<Vec<Version>, Error>);

impl Catalog {
    pub fn new(news: mpsc::UnboundedSender<Found>) -> Self {
        Self { lists: HashMap::new(), news }
    }

    fn of(&self, draft: &Draft) -> Option<&Result<Vec<Version>, Error>> {
        self.lists.get(&(draft.game.clone(), draft.choice.software.clone()))?.found.as_ref()
    }

    /// Looks up what's needed to go on with this, unless that's known.
    pub fn want(&mut self, panel: &Panel, draft: &Draft) {
        let name = (draft.game.clone(), draft.choice.software.clone());
        let known = self.lists.get(&name);
        if known.is_some_and(|own| own.going || own.asked.elapsed() < FRESH || matches!(own.found, Some(Err(_)))) {
            return;
        }
        let Some(runs) = games::find(&draft.game).and_then(|game| game.runs) else { return };
        let found = self.lists.remove(&name).and_then(|own| own.found);
        self.lists.insert(name.clone(), Listing { asked: Instant::now(), going: true, found });
        let (news, looking) = (self.news.clone(), runs.versions(&name.1, panel.endpoints()));
        tokio::spawn(async move {
            // quiet: fails only when this program is ending
            let _ = news.send(Found(name, looking.await));
        });
    }

    pub fn hear(&mut self, Found(name, went): Found) {
        if let Err(error) = &went {
            eprintln!("no versions of {}: {error:#}", name.1);
        }
        let Some(own) = self.lists.get_mut(&name) else { return };
        own.going = false;
        // Those that were known are still there
        if went.is_ok() || !matches!(own.found, Some(Ok(_))) {
            own.found = Some(went);
        }
    }

    /// What couldn't be looked up is tried again.
    pub fn forget_failures(&mut self) {
        self.lists.retain(|_, own| !matches!(own.found, Some(Err(_))));
    }
}

/// What its makers call it.
pub fn software_name<'a>(server: &Server, choice: &'a Choice) -> &'a str {
    let runs = games::find(&server.game).and_then(|game| game.runs);
    runs.and_then(|runs| runs.software().iter().find(|own| own.id == choice.software)).map_or(&choice.software, |own| own.name)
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
        let items = runs.software().iter().map(|own| {
            let about = self.say(&format!("setup.about.{}", own.id));
            PaperSelectorItem {
                value: own.id.into(),
                icon: nodes![art.software(own.id)],
                description: if own.recommended { format!("{} {about}", self.say("setup.recommended")) } else { about },
                disabled: false,
                children: own.name.into(),
            }
            .into()
        });
        let software = PaperSelector {
            key: "software".into(),
            direction: Direction::Vertical,
            value: self.draft.choice.software.clone(),
            on_value_change: Action::new(Act::Software),
            children: items.collect(),
        };
        let mut children = nodes![self.field("setup.software", software)];
        children.extend(match catalog.of(&self.draft) {
            Some(Err(error)) => nodes![PaperQuote {
                variant: Some(PaperRole::Danger),
                icon: "error".into(),
                title: self.say("setup.noVersions"),
                children: nodes![
                    explain(error, &self.lang),
                    PaperButton {
                        size: ControlSize::Small,
                        on_click: Action::new(Act::Again),
                        children: nodes![self.say("setup.again")],
                        ..Default::default()
                    }
                ],
            }],
            found => self.versions(found.and_then(|found| found.as_ref().ok())),
        });
        children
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

    fn versions(&self, all: Option<&Vec<Version>>) -> Vec<Node> {
        let list = all.map(Vec::as_slice).unwrap_or_default();
        let chosen = self.draft.version(list);
        // When it's the best there is, it's offered
        let offered = |own: &&Version| self.draft.early || !own.early || Some(*own) == chosen;
        let item = |own: &Version| PaperSelectMenuItem { value: own.id.clone(), children: own.id.clone(), ..Default::default() }.into();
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
        let (choice, software) = (&server.choice, software_name(server, &server.choice));
        let words = match step {
            Step::Looking => "setup.going.looking",
            Step::Software => "setup.going.software",
            Step::Java { version } => return WORDS.get(&self.lang, "setup.going.java", &[("version", &version)]),
            Step::Installing => "setup.going.installing",
            Step::BackedUp => "setup.going.backedUp",
        };
        WORDS.get(&self.lang, words, &[("software", &software), ("version", &choice.version)])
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
