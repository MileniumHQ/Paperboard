//! What a new server is to be, and how one that isn't set up yet gets there.
use paper::{everywhere::key, *};

use crate::{
    WORDS,
    catalog::{Answer, Catalog, Query},
    games::{self, Game, Software, Steps, Version, release::Releases},
    levels::Finding,
    list::new_name,
    modpacks,
    server::explain,
    window::{Act, Art, Computer, Dialog, Window, icon, row},
    words::{Choice, Server, Setup, Step, To},
};

/// Where someone is on the way to a server that's ready.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum At {
    #[default]
    Software,
    Version,
    /// A modpack instead of a version.
    Pack,
    Install,
    /// How it's played, for a game with many ways to.
    Mode,
    /// The map that it starts on.
    Level,
}

/// What someone has chosen so far.
pub struct Draft {
    /// The ID it's going to have, so that pressing twice doesn't make two.
    id: String,
    pub name: String,
    pub computer: String,
    pub game: String,
    /// Without a version until someone picks one. The newest is taken then.
    pub software: String,
    pub version: String,
    pub at: At,
    /// Which versions are listed: those with this in them, those that are ready, and those that aren't quite.
    pub typed: String,
    pub releases: bool,
    pub early: bool,
    /// It's being set up without anything to choose.
    pub began: bool,
    /// It was seen getting what it needs. If it isn't anymore, someone called that off.
    goes: bool,
    /// Someone was asked whether to download it.
    pub offered: bool,
    /// The server whose backup it's made from, and which of them. The last one until someone picks one.
    pub of: String,
    pub backup: String,
    /// How it's to be played, once someone said so. Nothing is any way.
    pub mode: Option<String>,
    /// Where it starts, and what's typed to find that.
    pub map: String,
    pub finding: Finding,
}

impl Default for Draft {
    fn default() -> Self {
        let empty = String::new;
        Self {
            id: format!("s-{}", new_name()),
            name: empty(),
            computer: empty(),
            game: empty(),
            software: empty(),
            version: empty(),
            at: At::default(),
            typed: empty(),
            releases: true,
            early: false,
            began: false,
            goes: false,
            offered: false,
            of: empty(),
            backup: empty(),
            mode: None,
            map: empty(),
            finding: Finding::default(),
        }
    }
}

impl Draft {
    /// Of a server that isn't there yet.
    pub fn new(computers: &[Computer], game: String) -> Self {
        Self { computer: computers.first().map(|own| own.info.id.clone()).unwrap_or_default(), game, ..Default::default() }
    }

    /// Of one that isn't set up, or to choose something else for one that is.
    pub fn of(game: &Game, server: &Server) -> Self {
        let is_only = game.runs.is_some_and(|runs| runs.has_one_choice());
        let recommended = game.runs.map(|runs| runs.software()).and_then(|all| all.iter().find(|own| own.recommended).or(all.first())).map(|own| own.id);
        let Choice { software, version, .. } = server.choice.clone();
        Self {
            game: game.id.into(),
            software: if software.is_empty() { recommended.unwrap_or_default().into() } else { software },
            version,
            at: if !server.is_set_up && (server.setup.is_some() || is_only) { At::Install } else { At::default() },
            ..Default::default()
        }
    }

    pub fn key(&self) -> String {
        key(&self.computer, &self.id)
    }

    /// What has to be known to choose a version.
    pub fn query(&self) -> Query {
        Query::Versions { game: self.game.clone(), software: self.software.clone() }
    }

    /// The version that's chosen, or would be.
    fn version<'a>(&self, all: &'a [Version]) -> Option<&'a Version> {
        all.iter().find(|own| own.id == self.version).or_else(|| all.iter().find(|own| !own.early)).or(all.first())
    }

    /// What it's to be, once that's known.
    pub fn chosen(&self, catalog: &Catalog) -> Option<Choice> {
        let Ok(Answer::Versions(all)) = catalog.of(&self.query())? else { return None };
        Some(Choice { software: self.software.clone(), version: self.version(all)?.id.clone(), pack: None })
    }
}

/// How far getting what a server needs is.
enum Far {
    Going(Step, Option<u8>, Option<u64>),
    Failed(Step),
    Done,
}

/// The software of a server's game by its ID.
pub fn software_of(server: &Server, id: &str) -> Option<&'static Software> {
    Window::game(server)?.runs?.software().iter().find(|own| own.id == id)
}

/// What its makers call it, or its modpack, and which version that is.
pub fn called<'a>(server: &Server, choice: &'a Choice) -> (&'a str, &'a str) {
    if let Some(pack) = &choice.pack {
        return (&pack.name, &pack.version);
    }
    (software_of(server, &choice.software).map_or(&choice.software, |own| own.name), &choice.version)
}

impl Window {
    /// The games there are, to make a server of one.
    pub fn games_dialog(&self, art: &Art) -> Node {
        let card = |game: &Game| {
            Node::from(PaperMediaCard {
                key: game.id.into(),
                banner: art.banner(game.id),
                banner_alt: WORDS.get(&self.lang, "servers.bannerAlt", &[("game", &game.name)]),
                icon: nodes![PaperAvatar {
                    src: art.icon_of(game.id),
                    size: AvatarSize::Large,
                    shape: AvatarShape::Square,
                    fallback_icon: game.symbol.into(),
                    ..Default::default()
                }],
                title: game.name.into(),
                description: self.say(&format!("setup.taglines.{}", game.id)),
                on_click: Action::new(Act::Game(game.id.into())),
                ..Default::default()
            })
        };
        let cards = games::all().iter().filter(|game| game.runs.is_some()).map(card).collect();
        let grid = PaperGrid { key: "games".into(), min: Some(PaperSize::CardMin), even: true, children: cards, ..Default::default() };
        let from_backup = PaperButton {
            key: "from backup".into(),
            variant: PaperButtonVariant::Text,
            on_click: Action::new(Act::FromBackup),
            children: nodes![icon("settings_backup_restore"), self.say("setup.fromBackup")],
            ..Default::default()
        };
        PaperModal {
            key: "games".into(),
            title: self.say("setup.chooseGame"),
            size: ModalSize::Full,
            on_close: Action::new(Act::CloseDialog),
            children: nodes![grid],
            footer: nodes![from_backup],
            ..Default::default()
        }
        .into()
    }

    /// What a new server is called, and where it is.
    pub fn new_server_dialog(&self, computers: &[Computer]) -> Option<Node> {
        let game = games::find(&self.draft.game)?;
        let ready = !self.waits && !self.draft.name.trim().is_empty() && self.can_run(computers);
        let name = PaperInput { auto_focus: true, on_submit: if ready { Action::new(Act::Create) } else { Action::default() }, ..self.name_input(false) };
        let mut children = nodes![name];
        children.extend(self.computers(computers, self.waits));
        let sure = PaperButton {
            key: "sure".into(),
            disabled: !ready,
            on_click: Action::new(Act::Create),
            children: nodes![self.say("setup.continue")],
            ..Default::default()
        };
        let title = WORDS.get(&self.lang, "setup.newOf", &[("game", &game.name)]);
        Some(Self::modal(title, ModalSize::Medium, nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }], nodes![sure]))
    }

    /// The computer that's chosen is there.
    pub fn can_run(&self, computers: &[Computer]) -> bool {
        computers.iter().any(|own| own.info.id == self.draft.computer && own.away.is_none())
    }

    pub fn name_input(&self, disabled: bool) -> PaperInput {
        PaperInput {
            key: "name".into(),
            label: self.say("dialogs.name"),
            value: self.draft.name.clone(),
            full_width: true,
            disabled,
            on_input: Action::new(Act::Name),
            ..Default::default()
        }
    }

    /// Which computer it's to run on. With one, there's nothing to choose.
    pub fn computers(&self, computers: &[Computer], disabled: bool) -> Option<Node> {
        (computers.len() > 1).then(|| {
            let item = |own: &Computer| {
                PaperSelectMenuItem {
                    value: own.info.id.clone(),
                    icon: own.info.icon.clone(),
                    description: if own.away.is_some() { self.say("status.unreachable") } else { String::new() },
                    disabled: own.away.is_some(),
                    children: own.info.name.clone(),
                    ..Default::default()
                }
                .into()
            };
            PaperSelectMenu {
                key: "computer".into(),
                label: self.say("setup.runsOn"),
                value: self.draft.computer.clone(),
                disabled,
                full_width: true,
                on_value_change: Action::new(Act::Computer),
                children: computers.iter().map(item).collect(),
                ..Default::default()
            }
            .into()
        })
    }

    /// One that isn't set up, or just was.
    pub fn wizard(&self, id: &str, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Node {
        let mut children: Vec<Node> = self.away(computer).into_iter().collect();
        let away = computer.away.is_some();
        let words = |title: &str, body: String| {
            let title = PaperText { preset: PaperTextPreset::Title, children: self.say(title), ..Default::default() };
            nodes![title, PaperText { preset: PaperTextPreset::Body, children: body, ..Default::default() }]
        };
        let is_ready = match self.draft.at {
            At::Software => {
                let body = if Self::has_releases(server) { format!("{}.pickSoftware", server.game) } else { "setup.softwareBody".into() };
                let mut parts = words("setup.softwareTitle", self.say(&body));
                parts.extend(nodes![self.software(server, art)]);
                children.extend(nodes![PaperFlex { gap: PaperSpacing::Half, children: parts, ..Default::default() }]);
                true
            }
            At::Version if let Some(all) = self.releases_of(server) => {
                let mut parts = words("setup.chooseVersion", self.choose_release(server, all));
                parts.extend(self.not_checked(server, catalog));
                let refuses = self.refuses(computer, server);
                let ready = refuses.is_none();
                parts.extend(refuses);
                parts.extend(nodes![self.release_picker(server, catalog)]);
                children.extend(nodes![PaperFlex { gap: PaperSpacing::Half, children: parts, ..Default::default() }]);
                ready && self.draft.chosen(catalog).is_some()
            }
            At::Version => {
                let software = software_of(server, &self.draft.software).map_or("", |own| own.name);
                let parts = words("setup.chooseVersion", WORDS.get(&self.lang, "setup.versionBody", &[("software", &software)]));
                let mut parts = nodes![PaperFlex { gap: PaperSpacing::Half, children: parts, ..Default::default() }];
                parts.extend(self.packs_to_begin(server).map(|_| {
                    let children = nodes![icon(modpacks::SYMBOL), self.say("setup.fromPack")];
                    PaperButton {
                        key: "packs".into(),
                        variant: PaperButtonVariant::Outline,
                        on_click: Action::new(Act::ToPacks),
                        children,
                        ..Default::default()
                    }
                    .into()
                }));
                let parts = PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::Half, parts) };
                let both = nodes![parts, self.picker(catalog, true)];
                children.extend(nodes![PaperFlex { gap: PaperSpacing::Full, grow: true, children: both, ..Default::default() }]);
                self.draft.chosen(catalog).is_some()
            }
            At::Pack => {
                let title = PaperText { preset: PaperTextPreset::Title, children: self.say("setup.choosePack"), ..Default::default() };
                let mut parts = nodes![title];
                parts.extend(self.packs_to_begin(server).into_iter().flat_map(|packs| self.pack_library(id, server, packs, art, catalog)));
                children.extend(nodes![PaperFlex { gap: PaperSpacing::Full, children: parts, ..Default::default() }]);
                false
            }
            At::Install => {
                children.extend(self.installing(id, computer, server, catalog));
                server.is_set_up
            }
            At::Mode | At::Level => {
                let (parts, is_ready) = self.play_step(id, computer, server);
                children.extend(parts);
                is_ready && !self.waits
            }
        };
        let installs = self.draft.at == At::Install;
        let asks = Self::levels_of(server).is_some_and(|own| own.cycles().is_some());
        let is_last = self.draft.at == At::Level || installs && !asks;
        let (words, symbol) = if is_last { ("setup.finish", "check_circle") } else { ("setup.next", "arrow_forward") };
        let on = PaperButton {
            key: "next".into(),
            variant: if is_last { PaperButtonVariant::Success } else { PaperButtonVariant::Primary },
            effect: true,
            disabled: away || !is_ready,
            on_click: Action::new(Act::Next),
            children: nodes![self.say(words), icon(symbol)],
            ..Default::default()
        };
        let before = matches!(self.draft.at, At::Pack | At::Level).then(|| {
            Node::from(PaperButton {
                key: "before".into(),
                disabled: self.waits,
                on_click: Action::new(Act::Before),
                children: nodes![icon("arrow_back"), self.say("setup.back")],
                ..Default::default()
            })
        });
        // There's no way on while it's on its way, but back to where there's something to choose
        let waits = installs && !server.is_set_up && !matches!(server.setup, Some(Setup::Failed { .. }));
        let chose = Self::steam_of(server).is_some() || !Self::game(server).and_then(|game| game.runs).is_some_and(|runs| runs.has_one_choice());
        let stops = chose && matches!(server.setup, Some(Setup::Going { .. }));
        let footer = match self.draft.at {
            At::Pack => before.into_iter().collect(),
            _ if waits => stops.then(|| self.stop_getting(id, away).into()).into_iter().collect(),
            _ => before.into_iter().chain(nodes![on]).collect(),
        };
        PaperWizardStep {
            key: format!("{:?}", self.draft.at),
            width: if installs { PaperSize::Panel } else { PaperSize::PanelLarge },
            fill: self.draft.at == At::Version && !Self::has_releases(server) || matches!(self.draft.at, At::Mode | At::Level),
            children,
            footer,
            ..Default::default()
        }
        .into()
    }

    /// What it's called on the way, above its page.
    pub fn step_title(&self) -> String {
        self.say(match self.draft.at {
            At::Software => "setup.softwareTitle",
            At::Version => "setup.chooseVersion",
            At::Pack => "setup.choosePack",
            At::Install => "setup.stepInstall",
            At::Mode => "levels.setup.mode",
            At::Level => "levels.setup.map",
        })
    }

    fn software(&self, server: &Server, art: &Art) -> PaperSelector {
        let item = |own: &Software| {
            let about = self.say(&format!("setup.about.{}.{}", server.game, own.id));
            let first = self.say("setup.recommended");
            Node::from(PaperSelectorItem {
                value: own.id.into(),
                icon: nodes![art.software(&server.game, own.id)],
                description: if own.recommended { format!("\x1b[1m{first}\x1b[0m {about}") } else { about },
                disabled: false,
                children: own.name.into(),
            })
        };
        let all = Self::game(server).and_then(|game| game.runs).map(|runs| runs.software()).unwrap_or_default();
        PaperSelector {
            key: "software".into(),
            direction: Direction::Vertical,
            value: self.draft.software.clone(),
            on_value_change: Action::new(Act::Software),
            children: all.iter().map(item).collect(),
        }
    }

    /// The versions that the chosen software has. It fills what it's in, or is as tall as such lists are.
    pub fn picker(&self, catalog: &Catalog, fill: bool) -> PaperFlex {
        let about = PaperQuote {
            variant: Some(PaperRole::Warning),
            icon: "info".into(),
            title: self.say("versionPicker.compatibilityTitle"),
            children: nodes![self.say("versionPicker.compatibilityBody")],
            ..Default::default()
        };
        let search = PaperInput {
            key: "find version".into(),
            icon: "search".into(),
            placeholder: self.say("versionPicker.search"),
            value: self.draft.typed.clone(),
            full_width: true,
            on_input: Action::new(Act::SeekVersion),
            ..Default::default()
        };
        let found = catalog.of(&self.draft.query());
        let all = if let Some(Ok(Answer::Versions(all))) = found { &all[..] } else { &[] };
        let kind = |key: &str, words: &str, checked, early, act| PaperCheckbox {
            key: key.into(),
            checked,
            disabled: !all.iter().any(|own| own.early == early),
            label: self.say(words),
            on_change: Action::new(act),
            ..Default::default()
        };
        let kinds = nodes![
            kind("releases", "versionPicker.releases", self.draft.releases, false, Act::Releases),
            kind("early", "versionPicker.snapshots", self.draft.early, true, Act::Early)
        ];
        let kinds = PaperFlex { direction: FlexDirection::Row, wrap: true, gap: PaperSpacing::Full, children: kinds, ..Default::default() };
        let typed = self.draft.typed.trim().to_lowercase();
        let chosen = self.draft.version(all).map(|own| own.id.as_str()).unwrap_or_default();
        let is_kind = |own: &Version| if own.early { self.draft.early } else { self.draft.releases };
        let fits = |own: &&Version| (is_kind(own) || own.id == chosen) && own.id.to_lowercase().contains(&typed);
        let rows: Vec<Node> = all
            .iter()
            .filter(fits)
            .map(|own| {
                // Its makers' own names for those have more in them than numbers
                let is_beta = own.id.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.');
                let about = if own.early { self.say(if is_beta { "versionPicker.beta" } else { "versionPicker.snapshot" }) } else { String::new() };
                PaperListItem { value: own.id.clone(), description: about, children: own.id.clone(), ..Default::default() }.into()
            })
            .collect();
        let says = |words: &str| {
            let words = PaperText { preset: PaperTextPreset::Body, color: Some(PaperColor::TextSubtle), children: self.say(words), ..Default::default() };
            Node::from(PaperFlex { padding: PaperSpacing::Full, align: Align::Center, children: nodes![words], ..Default::default() })
        };
        let list = match found {
            None => says("versionPicker.loading"),
            Some(Err(error)) => PaperError {
                title: self.say("versionPicker.loadFailedTitle"),
                error: explain(error, &self.lang),
                fill: true,
                action: self.say("common.tryAgain"),
                on_action: Action::new(Act::Again),
                ..Default::default()
            }
            .into(),
            _ if rows.is_empty() => says("versionPicker.noMatches"),
            _ => PaperList {
                key: "version".into(),
                value: chosen.into(),
                full_width: true,
                borderless: true,
                flex: true,
                scrollable: true,
                on_value_change: Action::new(Act::Version),
                children: rows,
                ..Default::default()
            }
            .into(),
        };
        let none = Some(PaperSpacing::None);
        let children = nodes![
            about,
            search,
            PaperCard { key: "kinds".into(), padding: Some(PaperSpacing::Full), children: nodes![kinds], ..Default::default() },
            PaperCard { key: "versions".into(), padding: none, shrink: true, children: vec![list], ..Default::default() }
        ];
        let height = (!fill).then_some(PaperSize::PanelHeightLarge);
        PaperFlex { key: "picker".into(), gap: PaperSpacing::Half, grow: fill, height, children, ..Default::default() }
    }

    fn choose_release(&self, server: &Server, all: &'static dyn Releases) -> String {
        let choose = WORDS.get(&self.lang, "release.choose", &[("name", &all.name())]);
        let note = WORDS.find(&self.lang, &format!("{}.versionNote", server.game), &[]);
        [Some(choose), note].into_iter().flatten().collect::<Vec<_>>().join(" ")
    }

    /// The steps of getting what it needs, or why that didn't work.
    fn installing(&self, id: &str, computer: &Computer, server: &Server, catalog: &Catalog) -> Vec<Node> {
        let away = computer.away.is_some();
        let mut children: Vec<Node> = self.refuses(computer, server).into_iter().collect();
        if !children.is_empty() {
            return nodes![PaperFlex { gap: PaperSpacing::Full, align: Align::Center, children, ..Default::default() }];
        }
        let is_only = Self::game(server).and_then(|game| game.runs).is_some_and(|runs| runs.has_one_choice());
        if server.setup.is_none()
            && !server.is_set_up
            && let Some(error) = self.not_checked(server, catalog).filter(|_| is_only)
        {
            return nodes![PaperFlex { gap: PaperSpacing::Full, align: Align::Center, children: nodes![error], ..Default::default() }];
        }
        if let Some(Setup::Failed { why, .. }) = &server.setup {
            let error = PaperError {
                title: self.say("setup.failed"),
                error: why.clone(),
                action: self.say("setup.retry"),
                busy: away,
                on_action: Action::new(Act::SetUp(id.into(), server.choice.clone())),
                ..Default::default()
            };
            let other = PaperButton {
                key: "other".into(),
                disabled: away,
                on_click: Action::new(Act::OtherSetup),
                children: nodes![self.say("setup.changeSoftware")],
                ..Default::default()
            };
            children.push(error.into());
            children.extend((!is_only).then(|| other.into()));
        }
        if let Some(app) = Self::steam_of(server).filter(|_| !server.is_set_up && server.setup.is_none()) {
            return self.steam_step(id, computer, server, app);
        }
        children.extend(self.steps(server, &server.choice, server.is_set_up, &[]));
        nodes![PaperFlex { gap: PaperSpacing::Full, align: Align::Center, children, ..Default::default() }]
    }

    /// What it needs to have this, and how far that is. `before` is what it does first.
    pub fn steps(&self, server: &Server, choice: &Choice, done: bool, before: &[Step]) -> Option<Node> {
        let software = software_of(server, &choice.software)?;
        let release = Self::game(server)?.runs?.releases().iter().find(|own| own.software() == choice.software);
        // The server's computer may need something that this one doesn't
        let needed = match server.setup {
            Some(Setup::Going { step: Step::Runtime { own, .. }, .. } | Setup::Failed { step: Step::Runtime { own, .. }, .. }) => Some(own),
            _ => None,
        };
        let (is_release, needs) = (release.is_some(), release.and_then(|own| needed.or(own.runs_on())));
        let steam = Self::steam_of(server);
        if is_release && !done && server.setup.is_none() && !server.is_set_up {
            let label = WORDS.get(&self.lang, "release.checking", &[("game", &software.name)]);
            let label = WORDS.get(&self.lang, "setup.steps.running", &[("label", &label)]);
            let row = PaperLoader { loader_status: LoaderStatus::Indeterminate, percent: Some(0.), label, ..Default::default() };
            return Some(PaperLoaderGroup { children: nodes![row] }.into());
        }
        let far = match &server.setup {
            _ if done => Far::Done,
            Some(Setup::Going { step, share, of }) => Far::Going(*step, *share, *of),
            Some(Setup::Failed { step, .. }) => Far::Failed(*step),
            // It begins any moment
            None => Far::Going(before.first().copied().unwrap_or(Step::Looking), None, None),
        };
        // Its pack says what else it needs, and has its mods come last
        let (first, installer) = (usize::from(choice.pack.is_some()), usize::from(software.steps == Steps::Installer));
        let after = |step: Step| match step {
            Step::Stopping | Step::BackingUp => 0,
            Step::Checking => 1,
            Step::Installing if steam.is_some() => 2,
            _ if steam.is_some() => 0,
            Step::Looking | Step::Runtime { .. } if is_release => 0,
            Step::Installing if is_release => 1 + usize::from(needs.is_some()),
            _ if is_release => usize::from(needs.is_some()),
            _ if software.steps == Steps::Program => 0,
            Step::Looking | Step::Pack => 0,
            Step::Runtime { here: false, .. } => first,
            Step::Runtime { here: true, .. } => first + 1,
            Step::Software => first + 2,
            Step::Installing => first + 3,
            Step::Addons | Step::BackedUp => first + 3 + installer,
        };
        let place = |step: Step| before.iter().position(|own| *own == step).unwrap_or(before.len() + after(step));
        let mut rows = vec![("setup.steps.downloadingJava", "setup.steps.downloadedJava"), ("setup.steps.installingJava", "setup.steps.installedJava")];
        rows.push(("setup.steps.downloading", "setup.steps.downloaded"));
        if software.steps == Steps::Program {
            // There's no Java to get
            rows.drain(..2);
        }
        if software.steps == Steps::Installer {
            rows.push(("setup.steps.installing", "setup.steps.installed"));
        }
        if choice.pack.is_some() {
            rows.insert(0, ("setup.steps.downloadingPack", "setup.steps.downloadedPack"));
            rows.push(("setup.steps.downloadingMods", "setup.steps.downloadedMods"));
        }
        let mut name = software.name.to_string();
        if is_release {
            let needed = needs.map(|_| ("release.installingRuntime", "release.installedRuntime"));
            rows = needed.into_iter().chain([("setup.steps.downloading", "setup.steps.downloaded"), ("release.settingUp", "release.setUp")]).collect();
            name = release.map(|own| format!("{} {}", own.name(), choice.version)).unwrap_or_default();
        }
        let runtime = needs.map(|own| own.to_string()).unwrap_or_default();
        if let Some(app) = steam {
            rows = vec![("setup.steps.downloading", "setup.steps.downloaded"), ("steam.checkingFiles", "steam.checkedFiles")];
            rows.push(("release.settingUp", "release.setUp"));
            name = app.name.into();
        }
        let before = before.iter().map(|own| match own {
            Step::Stopping => ("setup.steps.stopping", "setup.steps.stopped"),
            _ => ("setup.steps.backingUp", "setup.steps.backedUp"),
        });
        let rows = before.chain(rows).enumerate().map(|(row, (going, over))| {
            let (at, status, share, of) = match far {
                Far::Done => (usize::MAX, LoaderStatus::Success, None, None),
                Far::Going(step @ (Step::Stopping | Step::Installing | Step::Runtime { here: true, .. }), ..) => {
                    (place(step), LoaderStatus::Indeterminate, None, None)
                }
                Far::Going(Step::Looking, ..) if steam.is_some() => (0, LoaderStatus::Indeterminate, None, None),
                Far::Going(step, share, of) => (place(step), LoaderStatus::Loading, share, of),
                Far::Failed(step) => (place(step), LoaderStatus::Error, None, None),
            };
            let status = match row.cmp(&at) {
                std::cmp::Ordering::Less => LoaderStatus::Success,
                std::cmp::Ordering::Equal => status,
                std::cmp::Ordering::Greater => LoaderStatus::Waiting,
            };
            let words = WORDS.get(&self.lang, if status == LoaderStatus::Success { over } else { going }, &[("name", &name), ("runtime", &runtime)]);
            let subtitle = share.zip(of).filter(|(share, _)| row == at && *share > 0);
            Node::from(PaperLoader {
                loader_status: status,
                percent: Some(if status == LoaderStatus::Success { 100. } else { share.filter(|_| row == at).unwrap_or_default().into() }),
                label: if status == LoaderStatus::Success { words } else { WORDS.get(&self.lang, "setup.steps.running", &[("label", &words)]) },
                subtitle: subtitle.map(|(share, of)| lang::progress(&self.lang, of * u64::from(share) / 100, of)).unwrap_or_default(),
                ..Default::default()
            })
        });
        Some(PaperLoaderGroup { children: rows.collect() }.into())
    }

    /// What it's getting right now.
    pub fn step(&self, server: &Server, step: Step) -> String {
        // Its software is the only thing that isn't about the modpack
        let of_pack = matches!(step, Step::Looking | Step::Pack | Step::Addons);
        let mut choice = server.wanted.as_ref().unwrap_or(&server.choice).clone();
        choice.pack = choice.pack.filter(|_| of_pack);
        let (software, version) = called(server, &choice);
        if let Some(app) = Self::steam_of(server).filter(|_| !matches!(step, Step::Stopping | Step::BackingUp | Step::BackedUp)) {
            let words = match step {
                Step::Looking => "steam.checkingSteam",
                Step::Checking => "steam.checkingFiles",
                Step::Installing => "release.settingUp",
                Step::Runtime { own, .. } => return WORDS.get(&self.lang, "setup.going.runtime", &[("name", &own)]),
                _ => "setup.steps.downloading",
            };
            return WORDS.get(&self.lang, words, &[("name", &app.name)]);
        }
        let words = match step {
            Step::Stopping => "setup.going.stopping",
            Step::BackingUp => "setup.going.backingUp",
            Step::Looking => "setup.going.looking",
            Step::Pack | Step::Software | Step::Checking => "setup.going.software",
            Step::Addons => "setup.going.addons",
            Step::Runtime { own, .. } => return WORDS.get(&self.lang, "setup.going.runtime", &[("name", &own)]),
            Step::Installing => "setup.going.installing",
            Step::BackedUp => "setup.going.backedUp",
        };
        WORDS.get(&self.lang, words, &[("software", &software), ("version", &version)])
    }

    /// Leaves it as it was before it was to get something.
    pub fn stop_getting(&self, id: &str, away: bool) -> PaperButton {
        PaperButton {
            key: "cancel".into(),
            variant: PaperButtonVariant::Text,
            disabled: away,
            on_click: Action::new(Act::Do(id.into(), To::Stay)),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        }
    }

    /// How getting what it needs goes, or why that didn't work, on the pages of one that's set up.
    pub fn setup(&self, id: &str, server: &Server, away: bool) -> Option<Node> {
        Some(match server.setup.as_ref()? {
            Setup::Going { step, share, .. } => {
                let cancel = PaperButton { size: ControlSize::Small, ..self.stop_getting(id, away) };
                let top = PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::Half, nodes![self.step(server, *step), cancel]) };
                let bar = PaperProgress { value: share.map(f32::from), variant: None };
                PaperCard { key: "setup".into(), gap: PaperSpacing::Half, children: nodes![top, bar], ..Default::default() }.into()
            }
            Setup::Failed { installing, why, .. } => {
                PaperError { title: self.say(if *installing { "errors.change" } else { "errors.start" }), error: why.clone(), ..Default::default() }.into()
            }
        })
    }

    /// The dialog about it can close once that's over.
    pub fn switches(&mut self) {
        if let Some(Dialog::Switching { begun, .. }) = &mut self.dialog {
            *begun = true;
        }
    }

    /// Goes on from a dialog about what a server was to get, once that's over.
    pub fn follow(&mut self, computers: &[Computer]) {
        if let Some((_, server)) = self.shown(computers)
            && !server.is_set_up
        {
            match server.setup {
                Some(Setup::Going { .. }) => (self.draft.at, self.draft.goes) = (At::Install, true),
                None if std::mem::take(&mut self.draft.goes) && !self.has_one_choice(computers) => self.draft.at = At::Version,
                _ => {}
            }
        }
        let Some(Dialog::Switching { server: id, choice, had, begun, .. }) = &mut self.dialog else { return };
        let Some((_, server)) = crate::window::find(computers, id) else { return };
        let is_only = Self::has_releases(server) || Self::steam_of(server).is_some() || had.is_none();
        match &server.setup {
            Some(Setup::Going { .. }) => *begun = true,
            Some(Setup::Failed { .. }) => {}
            None if is_only && *begun => {
                self.dialog = None;
                self.draft = self.draft_of_shown(computers).unwrap_or_default();
            }
            None if is_only => {}
            None if server.choice.is(choice) => {
                self.dialog = Some(Dialog::Switched { server: id.clone(), choice: choice.clone(), had: had.unwrap_or_default() });
                self.draft = self.draft_of_shown(computers).unwrap_or_default();
            }
            // Someone called it off
            None if *begun => self.dialog = None,
            None => {}
        }
    }
}
