//! The page and the dialogs of a game whose software is one download from its maker.
use paper::{everywhere, *};

use crate::{
    WORDS,
    catalog::{Answer, Catalog},
    games::release::Releases,
    server::explain,
    setup::software_of,
    versions::is_same,
    window::{Act, Computer, Window, icon, row},
    words::{Choice, Server, Setup, Status, To},
};

/// What getting a release does to a server.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Change {
    Install,
    Reinstall,
    Update,
    Switch,
}

impl Change {
    /// `all` has the newest first. One that isn't in there anymore is older than all that are.
    fn to(all: &[String], version: &str, had: &str) -> Self {
        let place = |version: &str| all.iter().position(|own| own == version);
        match place(had) {
            _ if had.is_empty() => Self::Install,
            _ if had == version => Self::Reinstall,
            Some(had) if place(version).is_some_and(|new| new > had) => Self::Switch,
            _ => Self::Update,
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Install => "install",
            Self::Reinstall => "reinstall",
            Self::Update => "update",
            Self::Switch => "switch",
        }
    }

    fn symbol(self) -> &'static str {
        match self {
            Self::Install => "download",
            Self::Reinstall => "build",
            Self::Update => "update",
            Self::Switch => "swap_vert",
        }
    }
}

impl Window {
    /// Those of its software, or of the one it's to have.
    pub fn releases_of(&self, server: &Server) -> Option<&'static dyn Releases> {
        let software = if server.is_set_up { &server.choice.software } else { &self.draft.software };
        Self::game(server)?.runs?.releases().iter().find(|own| own.software() == software).copied()
    }

    pub fn has_releases(server: &Server) -> bool {
        Self::game(server).and_then(|game| game.runs).is_some_and(|runs| !runs.releases().is_empty())
    }

    /// Those that its maker has, the newest first.
    fn offered(&self, catalog: &Catalog) -> Vec<String> {
        let Some(Ok(Answer::Versions(all))) = catalog.of(&self.draft.query()) else { return Vec::new() };
        all.iter().map(|own| own.id.clone()).collect()
    }

    /// Why nobody knows which those are.
    pub fn not_checked(&self, server: &Server, catalog: &Catalog) -> Option<Node> {
        let Err(error) = catalog.of(&self.draft.query())? else { return None };
        let error = PaperError {
            title: WORDS.get(&self.lang, "release.checkFailed", &[("game", &Self::game(server)?.name)]),
            error: explain(error, &self.lang),
            action: self.say("common.tryAgain"),
            on_action: Action::new(Act::Again),
            ..Default::default()
        };
        Some(error.into())
    }

    /// Why a server's computer doesn't run its game.
    pub fn refuses(&self, computer: &Computer, server: &Server) -> Option<Node> {
        let (game, state) = (Self::game(server)?, &computer.state);
        let why = game.runs?.refuses(&state.system, &state.processor, &self.lang)?;
        let title = WORDS.get(&self.lang, "hosts.unsupported", &[("computer", &computer.info.name), ("game", &game.name)]);
        Some(self.warning(title, why))
    }

    pub fn warning(&self, title: String, words: String) -> Node {
        PaperQuote { variant: Some(PaperRole::Warning), icon: "warning".into(), title, children: nodes![words], ..Default::default() }.into()
    }

    /// The release that's chosen, or would be: what's installed while its maker still has that in front, or the newest.
    fn release(&self, server: &Server, catalog: &Catalog) -> Option<Choice> {
        // It can get what it has once more, also while nobody knows what else there is
        let had = || Some(server.choice.clone()).filter(|own| !own.version.is_empty());
        self.draft.chosen(catalog).or_else(had)
    }

    fn change_to(&self, server: &Server, version: &str, catalog: &Catalog) -> Change {
        Change::to(&self.offered(catalog), version, &server.facts.version)
    }

    fn of_change(&self, server: &Server, change: Change, version: &str, part: &str) -> String {
        let name = self.releases_of(server).map_or("", |own| own.name());
        WORDS.get(&self.lang, &format!("release.{}.{part}", change.key()), &[("name", &name), ("version", &version)])
    }

    /// All of them, to pick one.
    pub fn release_picker(&self, server: &Server, catalog: &Catalog) -> PaperSelector {
        let about = self.say(&format!("release.about.{}", self.draft.software));
        let first = self.say("release.latest");
        let name = software_of(server, &self.draft.software).map_or("", |own| own.name);
        let offered = self.offered(catalog);
        let chosen = self.release(server, catalog).map(|own| own.version).unwrap_or_default();
        let had = if offered.is_empty() { Some(&chosen).filter(|own| !own.is_empty()) } else { None };
        let item = |version: &String| {
            Node::from(PaperSelectorItem {
                value: version.clone(),
                description: if offered.first() == Some(version) { format!("\x1b[1m{first}\x1b[0m {about}") } else { about.clone() },
                children: format!("{name} {version}"),
                ..Default::default()
            })
        };
        PaperSelector {
            key: "release".into(),
            direction: Direction::Vertical,
            value: chosen.clone(),
            on_value_change: Action::new(Act::Version),
            children: offered.iter().chain(had).map(item).collect(),
        }
    }

    pub fn releases_page(&self, id: &str, computer: &Computer, server: &Server, all: &'static dyn Releases, catalog: &Catalog) -> Node {
        let mut children = nodes![PaperPageHeader { icon: "deployed_code".into(), title: self.say("versions.title"), ..Default::default() }];
        children.extend(self.away(computer));
        if let Some(title) = server.trouble.clone() {
            children.extend(nodes![PaperError { title, ..Default::default() }]);
        }
        if server.live.status != Status::Offline {
            children.push(self.warning(self.say("options.running"), self.say("release.stopFirst")));
        }
        children.extend(self.not_checked(server, catalog));
        let refuses = self.refuses(computer, server);
        let (ready, had) = (refuses.is_none(), &server.facts.version);
        children.extend(refuses);
        let installed = match had.is_empty() {
            true => self.say("release.installedNone"),
            false => WORDS.get(&self.lang, "release.installed", &[("release", &format!("{} {had}", all.name()))]),
        };
        let top = nodes![
            PaperText { size: Some(3), weight: Some(700), children: WORDS.get(&self.lang, "release.version", &[("name", &all.name())]), ..Default::default() },
            PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: installed, ..Default::default() }
        ];
        let top = PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::None, top) };
        let version = self.release(server, catalog).map(|own| own.version).unwrap_or_default();
        let does = self.change_to(server, &version, catalog);
        let busy = matches!(server.setup, Some(Setup::Going { .. })) || server.backing.is_some();
        let change = PaperButton {
            key: "change".into(),
            variant: PaperButtonVariant::Success,
            disabled: !ready || version.is_empty() || busy || computer.away.is_some() || server.live.status != Status::Offline,
            on_click: Action::new(Act::Change),
            children: nodes![icon(does.symbol()), self.of_change(server, does, &version, "button")],
            ..Default::default()
        };
        let stop = matches!(server.setup, Some(Setup::Going { .. })).then(|| self.stop_getting(id, computer.away.is_some()).into());
        children.extend(nodes![
            PaperCard {
                key: "version card".into(),
                padding: Some(PaperSpacing::Full),
                gap: PaperSpacing::Half,
                children: nodes![top, self.release_picker(server, catalog)],
                ..Default::default()
            },
            PaperFlex { justify: Justify::End, ..row(PaperSpacing::Half, stop.into_iter().chain(nodes![change]).collect()) }
        ]);
        PaperPage { key: "versions".into(), children, ..Default::default() }.into()
    }

    /// Whether to give it this.
    pub fn change_release_dialog(&self, id: &str, server: &Server, choice: &Choice, catalog: &Catalog) -> Node {
        let version = &choice.version;
        let change = self.change_to(server, version, catalog);
        let name = self.releases_of(server).map_or("", |own| own.name());
        let of_game = |part: &str| self.say(&format!("{}.{part}", server.game));
        let body = if change == Change::Reinstall { "release.reinstallBody" } else { "release.changeBody" };
        let body = WORDS.get(&self.lang, body, &[("name", &name), ("version", version), ("keeps", &of_game("keeps"))]);
        let mut children = nodes![PaperText { preset: PaperTextPreset::Body, children: body, ..Default::default() }];
        if matches!(change, Change::Update | Change::Switch) {
            children.push(self.warning(self.say("release.backUpFirst"), of_game("backUp")));
        }
        let cancel = PaperButton {
            variant: PaperButtonVariant::Text,
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        };
        let sure = PaperButton {
            key: "sure".into(),
            variant: if change == Change::Switch { PaperButtonVariant::Danger } else { PaperButtonVariant::Success },
            on_click: Action::new(Act::Switch(id.into(), choice.clone())),
            children: nodes![self.of_change(server, change, version, "confirm")],
            ..Default::default()
        };
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
        Self::modal(self.of_change(server, change, version, "title"), ModalSize::Small, children, nodes![cancel, sure])
    }

    /// What it says when that didn't work.
    pub fn change_failed(&self, server: &Server, choice: &Choice, catalog: &Catalog) -> String {
        match Self::steam_of(server) {
            _ if Self::has_releases(server) => self.of_change(server, self.change_to(server, &choice.version, catalog), &choice.version, "failed"),
            Some(app) => WORDS.get(&self.lang, "steam.updateFailed", &[("name", &app.name)]),
            None => self.say("versions.switchFailedTitle"),
        }
    }

    /// What's chosen on the page with what it runs.
    pub fn chosen(&self, computers: &[Computer], catalog: &Catalog) -> Option<Choice> {
        let (_, server) = self.shown(computers)?;
        let own = if Self::has_releases(server) { self.release(server, catalog) } else { self.draft.chosen(catalog) }?;
        // The same again comes with its modpack
        Some(if is_same(&own, &server.choice) { server.choice.clone() } else { own })
    }

    pub fn has_one_choice(&self, computers: &[Computer]) -> bool {
        self.shown(computers).and_then(|(_, server)| Self::game(server)?.runs).is_some_and(|runs| runs.has_one_choice())
    }

    /// What a server gets as soon as someone sets it up, where there's nothing to choose. It's said once.
    pub fn sets_up(&mut self, computers: &[Computer], catalog: &Catalog) -> Option<(String, To)> {
        let (computer, server) = self.shown(computers).filter(|_| !self.draft.began && self.has_one_choice(computers))?;
        // Those of Steam are large, so someone says when
        let ready = Self::steam_of(server).is_none() && !server.is_set_up && server.setup.is_none() && !server.arriving && computer.away.is_none();
        let first = self.draft.chosen(catalog).filter(|_| ready && self.refuses(computer, server).is_none())?;
        let server = everywhere::key(&computer.info.id, &server.id);
        self.draft.began = true;
        Some((server, To::SetUp(first)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_release_that_is_not_offered_anymore_is_an_old_one() {
        let of = |version, had| Change::to(&["3".into(), "2".into()], version, had);
        assert_eq!(["", "2", "3", "1"].map(|had| of("2", had)), [Change::Install, Change::Reinstall, Change::Switch, Change::Update]);
        assert_eq!(of("3", "2"), Change::Update);
    }
}
