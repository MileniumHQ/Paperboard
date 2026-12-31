//! The page where a server gets other software, or another version of its game.
use paper::*;

use crate::{
    WORDS,
    catalog::Catalog,
    setup::{called, software_of},
    window::{Act, Computer, Dialog, Window, find, icon, row},
    words::{Choice, Server, Setup, Status, Step, To},
};

/// Whether both come down to the same version of the same software.
pub fn is_same(own: &Choice, other: &Choice) -> bool {
    (&own.software, &own.version) == (&other.software, &other.version)
}

impl Window {
    pub fn versions_page(&self, id: &str, computer: &Computer, server: &Server, catalog: &Catalog) -> Node {
        if let Some(all) = self.releases_of(server) {
            return self.releases_page(id, computer, server, all, catalog);
        }
        if let Some(app) = Self::steam_of(server) {
            return self.steam_page(id, computer, server, app);
        }
        let mut children = nodes![PaperPageHeader { icon: "deployed_code".into(), title: self.say("versions.title"), ..Default::default() }];
        children.extend(self.away(computer));
        if let Some(title) = server.trouble.clone() {
            children.extend(nodes![PaperError { title, ..Default::default() }]);
        }
        let title = |words: &str| PaperText { weight: Some(600), children: self.say(words), ..Default::default() };
        let all = Self::game(server).and_then(|game| game.runs).map(|runs| runs.software()).unwrap_or_default();
        let software = PaperSelector {
            key: "software".into(),
            direction: Direction::Horizontal,
            value: self.draft.software.clone(),
            on_value_change: Action::new(Act::Software),
            children: all.iter().map(|own| PaperSelectorItem { value: own.id.into(), children: own.name.into(), ..Default::default() }.into()).collect(),
        };
        let installed = WORDS.get(&self.lang, "versions.installedValue", &[("software", &server.facts.software), ("version", &server.facts.version)]);
        let installed = WORDS.get(&self.lang, "versions.installedLabel", &[("value", &installed)]);
        let installed = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: installed, ..Default::default() };
        let top =
            PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::Onefourth, nodes![title("versions.minecraftVersion"), installed]) };
        let card = |key: &str, children: Vec<Node>| PaperCard {
            key: key.into(),
            padding: Some(PaperSpacing::Full),
            gap: PaperSpacing::Half,
            children,
            ..Default::default()
        };
        let stop = matches!(server.setup, Some(Setup::Going { .. })).then(|| self.stop_getting(id, computer.away.is_some()).into());
        let buttons = stop.into_iter().chain(nodes![self.switch_button(computer, server, catalog)]).collect();
        children.extend(nodes![
            card("software card", nodes![title("versions.serverSoftware"), software]),
            card("version card", nodes![top, self.picker(catalog, false)]),
            PaperFlex { justify: Justify::End, ..row(PaperSpacing::Half, buttons) }
        ]);
        PaperPage { key: "versions".into(), children, ..Default::default() }.into()
    }

    fn switch_button(&self, computer: &Computer, server: &Server, catalog: &Catalog) -> PaperButton {
        let chosen = self.draft.chosen(catalog);
        let switching = matches!(server.setup, Some(Setup::Going { .. }));
        let is_here = chosen.as_ref().is_none_or(|own| is_same(own, &server.choice));
        // One from a file can't be got again, and its mods would go
        let again = chosen.is_some() && is_here && server.choice.pack.as_ref().is_none_or(|own| !own.project.is_empty());
        let words = match &chosen {
            _ if switching => self.say("versions.switching"),
            Some(choice) if !is_here || again => {
                let (software, version) = called(server, choice);
                let words = if again { "release.reinstall.button" } else { "versions.switchTo" };
                WORDS.get(&self.lang, words, &[("software", &software), ("name", &software), ("version", &version)])
            }
            Some(_) => self.say("versions.installed"),
            None => {
                let software = software_of(server, &self.draft.software).map_or("", |own| own.name);
                WORDS.get(&self.lang, "versions.switchTo", &[("software", &software), ("version", &"")])
            }
        };
        let symbol = match chosen {
            _ if switching => "swap_vert",
            _ if again => "build",
            Some(_) if is_here => "check",
            _ => "swap_vert",
        };
        let ready = computer.away.is_none() && !switching && server.backing.is_none();
        PaperButton {
            key: "change".into(),
            variant: if again { PaperButtonVariant::Primary } else { PaperButtonVariant::Success },
            disabled: !ready || is_here && !again,
            on_click: Action::new(Act::Change),
            children: nodes![icon(symbol), words],
            ..Default::default()
        }
    }

    /// Whether to give it this.
    pub fn change_dialog(&self, id: &str, computer: &Computer, server: &Server, choice: &Choice, back_up: bool, catalog: &Catalog) -> Node {
        if Self::has_releases(server) {
            return self.change_release_dialog(id, server, choice, catalog);
        }
        let (again, had) = (is_same(choice, &server.choice), &server.facts.version);
        let ((software, version), (pack, _)) = (called(server, choice), called(server, &server.choice));
        let say = |words: &str| {
            WORDS.get(
                &self.lang,
                words,
                &[("software", &software), ("name", &software), ("version", &version), ("pack", &pack), ("from", had), ("world", &server.facts.world)],
            )
        };
        let text = |words: &str| Node::from(PaperText { preset: PaperTextPreset::Body, children: say(words), ..Default::default() });
        let mut children = vec![text(if again { "versions.reinstallBody" } else { "versions.confirmBody" })];
        if server.choice.pack.is_some() {
            children.push(text(if again { "packs.keepsYours" } else { "versions.leavesPack" }));
        }
        children.extend(Self::game(server).and_then(|game| game.runs?.parting(&server.choice, choice)).map(text));
        if server.live.status != Status::Offline {
            children.push(text("versions.stopsFirst"));
        }
        if !again {
            let is_older = Self::game(server).and_then(|game| game.runs).is_some_and(|runs| runs.is_older(version, had));
            let (title, words) = if is_older { ("versions.olderTitle", "versions.olderBody") } else { ("versions.riskTitle", "versions.riskBody") };
            children.push(self.warning(say(title), say(words)));
            let (at, _) = Self::place_of(computer, server);
            let place = computer.state.keeps.iter().find(|own| own.id == at).map(|own| own.name.as_str());
            children.extend(place.map(|place| {
                Node::from(PaperCheckbox {
                    key: "back up".into(),
                    checked: back_up,
                    label: self.say("versions.backUpFirst"),
                    description: WORDS.get(&self.lang, "versions.backUpTo", &[("location", &place)]),
                    on_change: Action::new(Act::BackUpFirst),
                    ..Default::default()
                })
            }));
        }
        let cancel = PaperButton { on_click: Action::new(Act::CloseDialog), children: nodes![self.say("common.cancel")], ..Default::default() };
        let sure = PaperButton {
            key: "sure".into(),
            variant: if again { PaperButtonVariant::Success } else { PaperButtonVariant::Danger },
            on_click: Action::new(Act::Switch(id.into(), choice.clone())),
            children: nodes![say(if again { "release.reinstall.confirm" } else { "versions.switchAnyway" })],
            ..Default::default()
        };
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
        Self::modal(say(if again { "release.reinstall.title" } else { "versions.confirmTitle" }), ModalSize::Small, children, nodes![cancel, sure])
    }

    /// How that goes. It has to fail or be called off to let one out of this.
    pub fn switching_dialog(&self, id: &str, computer: &Computer, server: &Server, choice: &Choice, before: &[Step], catalog: &Catalog) -> Node {
        let mut children: Vec<Node> = self.steps(server, choice, false, before).into_iter().collect();
        let mut footer = Vec::new();
        if let Some(Setup::Going { .. }) = &server.setup {
            footer.extend(nodes![self.stop_getting(id, computer.away.is_some())]);
        }
        if let Some(Setup::Failed { installing: true, why, .. }) = &server.setup {
            children.extend(nodes![PaperError { title: self.change_failed(server, choice, catalog), error: why.clone(), ..Default::default() }]);
            footer.extend(nodes![PaperButton {
                key: "dismiss".into(),
                on_click: Action::new(Act::Do(id.into(), To::Stay)),
                children: nodes![self.say("versions.dismiss")],
                ..Default::default()
            }]);
        }
        let rows = PaperFlex { gap: PaperSpacing::Half, up_to: Some(PaperSize::PanelSmall), children, ..Default::default() };
        let children = nodes![PaperFlex { justify: Justify::Center, ..row(PaperSpacing::None, nodes![rows]) }];
        PaperModal { key: "switching".into(), size: ModalSize::Medium, children, footer, ..Default::default() }.into()
    }

    /// It has this now. What it had before may be of no use to it.
    pub fn switched_dialog(&self, id: &str, server: &Server, choice: &Choice, had: usize) -> Node {
        let (software, version) = called(server, choice);
        let kind = Self::mods_of(server);
        let words = if kind.is_some() { "versions.installedBody" } else { "versions.noAddonSystem" };
        let values: &[(&str, &dyn std::fmt::Display)] = &[("software", &software), ("version", &version)];
        let own = WORDS.find(&self.lang, &format!("versions.noAddons.{}", choice.software), values);
        let body = own.unwrap_or_else(|| WORDS.get(&self.lang, words, values));
        let mut children = nodes![PaperText { preset: PaperTextPreset::Body, children: body, ..Default::default() }];
        let mut footer = Vec::new();
        if let Some(kind) = kind {
            footer.extend(nodes![PaperButton {
                key: "update".into(),
                on_click: Action::new(Act::UpdateAddons(id.into(), kind.id.into(), None)),
                children: nodes![self.say(&format!("versions.updates.{}", kind.id))],
                ..Default::default()
            }]);
        }
        if had > 0 {
            let title = self.say("versions.existingJarsTitle");
            let about = WORDS.get(&self.lang, "versions.existingJars", &[("count", &had)]);
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "warning".into(),
                title,
                children: nodes![about],
                ..Default::default()
            }]);
            footer.extend(nodes![PaperButton {
                key: "uninstall".into(),
                variant: PaperButtonVariant::Danger,
                disabled: self.waits,
                on_click: Action::new(Act::UninstallAll(id.into())),
                children: nodes![self.say(if self.waits { "versions.removing" } else { "versions.uninstallAll" })],
                ..Default::default()
            }]);
        }
        footer.extend(nodes![PaperButton {
            key: "done".into(),
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("versions.done")],
            ..Default::default()
        }]);
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
        Self::modal(self.say("versions.switchedTitle"), ModalSize::Small, children, footer)
    }

    /// What someone says to that begins with this.
    pub fn switch(&mut self, computers: &[Computer], server: String, choice: Choice) -> Option<To> {
        let (computer, own) = find(computers, &server)?;
        // Those that are for other software won't load. Most of the others do, or can be updated
        let had = if own.choice.software == choice.software { 0 } else { self.mods_there(computer, own) };
        let had = (!is_same(&choice, &own.choice)).then_some(had);
        let waits = Self::has_releases(own) || Self::steam_of(own).is_some();
        let (at, place) = Self::place_of(computer, own);
        let back_up = had.is_some() && !at.is_empty() && matches!(self.dialog, Some(Dialog::Change { back_up: true, .. }));
        let stops = own.live.status != Status::Offline;
        let before = [(Step::Stopping, stops), (Step::BackingUp, back_up)].into_iter().filter(|(_, own)| !waits && *own).map(|(own, _)| own).collect();
        self.dialog = Some(Dialog::Switching { server, choice: choice.clone(), had, before, begun: false });
        Some(if waits { To::Change(choice) } else { To::Switch { choice, back_up, place } })
    }
}
