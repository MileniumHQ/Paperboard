//! The page and the dialogs of a game whose software is one download, with only a few releases that are known here.
use paper::{everywhere, *};

use crate::{
    WORDS,
    catalog::Catalog,
    games::release::Releases,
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
    fn to(all: &[&str], version: &str, had: &str) -> Self {
        let place = |version: &str| all.iter().position(|own| *own == version);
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
    pub fn releases_of(server: &Server) -> Option<&'static Releases> {
        Self::game(server)?.runs?.releases()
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

    /// The release that's chosen, or would be: what's installed while that's still to be had, or the newest.
    pub fn release_of(&self, server: &Server) -> Option<Choice> {
        let all = Self::releases_of(server)?;
        let is = |version: &str| all.all.iter().find(|own| own.version == version);
        let own = is(&self.draft.version).or_else(|| is(&server.facts.version)).or(all.all.first())?;
        Some(Choice { software: all.software.into(), version: own.version.into(), pack: None })
    }

    fn change_to(server: &Server, version: &str) -> Change {
        let all: Vec<&str> = Self::releases_of(server).into_iter().flat_map(|own| own.all).map(|own| own.version).collect();
        Change::to(&all, version, &server.facts.version)
    }

    fn of_change(&self, server: &Server, version: &str, part: &str) -> String {
        let name = Self::releases_of(server).map_or("", |own| own.name);
        let change = Self::change_to(server, version).key();
        WORDS.get(&self.lang, &format!("release.{change}.{part}"), &[("name", &name), ("version", &version)])
    }

    /// All of them, to pick one.
    pub fn release_picker(&self, server: &Server, all: &'static Releases) -> PaperSelector {
        let about = self.say(&format!("{}.release", server.game));
        let first = self.say("release.latest");
        let item = |(place, own): (usize, &crate::games::release::Release)| {
            Node::from(PaperSelectorItem {
                value: own.version.into(),
                description: if place == 0 { format!("\x1b[1m{first}\x1b[0m {about}") } else { about.clone() },
                children: format!("{} {}", all.name, own.version),
                ..Default::default()
            })
        };
        PaperSelector {
            key: "release".into(),
            direction: Direction::Vertical,
            value: self.release_of(server).map(|own| own.version).unwrap_or_default(),
            on_value_change: Action::new(Act::Version),
            children: all.all.iter().enumerate().map(item).collect(),
        }
    }

    pub fn releases_page(&self, computer: &Computer, server: &Server, all: &'static Releases) -> Node {
        let mut children = nodes![PaperPageHeader { icon: "deployed_code".into(), title: self.say("versions.title"), ..Default::default() }];
        children.extend(self.away(computer));
        if let Some(title) = server.trouble.clone() {
            children.extend(nodes![PaperError { title, ..Default::default() }]);
        }
        if server.live.status != Status::Offline {
            children.push(self.warning(self.say("options.running"), self.say("release.stopFirst")));
        }
        let refuses = self.refuses(computer, server);
        let (ready, had) = (refuses.is_none(), &server.facts.version);
        children.extend(refuses);
        let installed = match had.is_empty() {
            true => self.say("release.installedNone"),
            false => WORDS.get(&self.lang, "release.installed", &[("release", &format!("{} {had}", all.name))]),
        };
        let top = nodes![
            PaperText { size: Some(3), weight: Some(700), children: WORDS.get(&self.lang, "release.version", &[("name", &all.name)]), ..Default::default() },
            PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: installed, ..Default::default() }
        ];
        let top = PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::None, top) };
        let version = self.release_of(server).map(|own| own.version).unwrap_or_default();
        let busy = matches!(server.setup, Some(Setup::Going { .. })) || server.backing.is_some();
        let change = PaperButton {
            key: "change".into(),
            variant: PaperButtonVariant::Success,
            disabled: !ready || busy || computer.away.is_some() || server.live.status != Status::Offline,
            on_click: Action::new(Act::Change),
            children: nodes![icon(Self::change_to(server, &version).symbol()), self.of_change(server, &version, "button")],
            ..Default::default()
        };
        children.extend(nodes![
            PaperCard {
                key: "version card".into(),
                padding: Some(PaperSpacing::Full),
                gap: PaperSpacing::Half,
                children: nodes![top, self.release_picker(server, all)],
                ..Default::default()
            },
            PaperFlex { justify: Justify::End, ..row(PaperSpacing::None, nodes![change]) }
        ]);
        PaperPage { key: "versions".into(), children, ..Default::default() }.into()
    }

    /// Whether to give it this.
    pub fn change_release_dialog(&self, id: &str, server: &Server, choice: &Choice) -> Node {
        let version = &choice.version;
        let change = Self::change_to(server, version);
        let name = Self::releases_of(server).map_or("", |own| own.name);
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
            children: nodes![self.of_change(server, version, "confirm")],
            ..Default::default()
        };
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
        Self::modal(self.of_change(server, version, "title"), ModalSize::Small, children, nodes![cancel, sure])
    }

    /// What it says when that didn't work.
    pub fn change_failed(&self, server: &Server, choice: &Choice) -> String {
        match (Self::releases_of(server), Self::steam_of(server)) {
            (Some(_), _) => self.of_change(server, &choice.version, "failed"),
            (_, Some(app)) => WORDS.get(&self.lang, "steam.updateFailed", &[("name", &app.name)]),
            _ => self.say("versions.switchFailedTitle"),
        }
    }

    /// What's chosen on the page with what it runs.
    pub fn chosen(&self, computers: &[Computer], catalog: &Catalog) -> Option<Choice> {
        let release = self.shown(computers).and_then(|(_, server)| self.release_of(server));
        release.or_else(|| self.draft.chosen(catalog))
    }

    pub fn has_one_choice(&self, computers: &[Computer]) -> bool {
        self.shown(computers).and_then(|(_, server)| Self::game(server)?.runs?.only()).is_some()
    }

    /// What a server gets as soon as someone sets it up, where there's nothing to choose.
    pub fn sets_up(&self, computers: &[Computer]) -> Option<(String, To)> {
        let (computer, server) = self.shown(computers)?;
        // Those are large, so someone says when
        let ready = Self::steam_of(server).is_none() && !server.is_set_up && server.setup.is_none() && !server.arriving && computer.away.is_none();
        let first = Self::game(server)?.runs?.only()?;
        (ready && self.refuses(computer, server).is_none()).then(|| (everywhere::key(&computer.info.id, &server.id), To::SetUp(first)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_release_that_is_not_offered_anymore_is_an_old_one() {
        let of = |version, had| Change::to(&["3", "2"], version, had);
        assert_eq!(["", "2", "3", "1"].map(|had| of("2", had)), [Change::Install, Change::Reinstall, Change::Switch, Change::Update]);
        assert_eq!(of("3", "2"), Change::Update);
    }
}
