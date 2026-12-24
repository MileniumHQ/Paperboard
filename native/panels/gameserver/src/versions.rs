//! The page where a server gets other software, or another version of its game.
use paper::*;

use crate::{
    WORDS,
    setup::{Catalog, called},
    window::{Act, Art, Computer, Dialog, Window, icon, row},
    words::{Choice, Server, Setup, Status, To},
};

/// What a dialog has: its title, what it says, and the button that does it.
type Asks = (String, Vec<Node>, &'static str, PaperButtonVariant, Act);

impl Window {
    pub fn versions_page(&self, id: &str, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Node {
        let facts = &server.facts;
        let words = match &server.choice.pack {
            Some(_) => "packs.installed",
            None if facts.build.is_empty() => "versions.installed",
            None => "versions.installedBuild",
        };
        let (pack, release) = called(server, &server.choice);
        let subtitle = WORDS.get(
            &self.lang,
            words,
            &[("software", &facts.software), ("version", &facts.version), ("build", &facts.build), ("name", &pack), ("release", &release)],
        );
        let mut children = nodes![PaperPageHeader { icon: "deployed_code".into(), title: self.say("versions.title"), subtitle, ..Default::default() }];
        let away = computer.away.is_some();
        children.extend(self.away(computer));
        children.extend(self.setup(id, server, away));
        if !matches!(server.setup, Some(Setup::Going { .. })) {
            let stopped = server.live.status == Status::Offline;
            if !stopped && !away {
                children.extend(nodes![self.stop_first(id, server)]);
            }
            children.extend(self.newer(id, server, catalog, stopped && !away));
            children.extend(self.form(art, catalog));
            children.extend(nodes![self.change_button(server, catalog, stopped && !away)]);
        }
        PaperPage { key: "versions".into(), children, ..Default::default() }.into()
    }

    /// That there's a newer version of the modpack it has.
    fn newer(&self, id: &str, server: &Server, catalog: &Catalog, ready: bool) -> Option<Node> {
        let choice = catalog.newer(&self.draft, &server.choice)?;
        let (name, version) = called(server, choice);
        let button = PaperButton {
            key: "update".into(),
            size: ControlSize::Small,
            disabled: !ready,
            on_click: Action::new(Act::Ask(Dialog::Change { server: id.into(), choice: choice.clone() })),
            children: nodes![icon("upgrade"), self.say("addons.update")],
            ..Default::default()
        };
        let words = WORDS.get(&self.lang, "packs.newer", &[("name", &name), ("version", &version)]);
        let row = PaperFlex { justify: Justify::SpaceBetween, wrap: true, ..row(PaperSpacing::Half, nodes![words, button]) };
        Some(PaperCard { key: "newer".into(), children: nodes![row], ..Default::default() }.into())
    }

    fn stop_first(&self, id: &str, server: &Server) -> PaperQuote {
        let button = PaperButton {
            key: "stop".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Danger,
            busy: server.live.status == Status::Stopping,
            on_click: self.stop(id, server),
            children: nodes![icon("stop"), self.say("common.stop")],
            ..Default::default()
        };
        PaperQuote {
            icon: "info".into(),
            title: self.say("versions.stopFirst"),
            children: nodes![PaperFlex { padding_y: Some(PaperSpacing::Onefourth), ..row(PaperSpacing::Half, nodes![button]) }],
            ..Default::default()
        }
    }

    fn change_button(&self, server: &Server, catalog: &Catalog, ready: bool) -> PaperFlex {
        let chosen = self.draft.chosen(catalog);
        let (symbol, words) =
            if chosen.as_ref().is_some_and(|own| own.is(&server.choice)) { ("refresh", "versions.again") } else { ("swap_vert", "versions.switchTo") };
        let words = match &chosen {
            Some(choice) => {
                let (software, version) = called(server, choice);
                WORDS.get(&self.lang, words, &[("software", &software), ("version", &version)])
            }
            None => self.say("versions.switchSure"),
        };
        let button = PaperButton {
            key: "change".into(),
            disabled: !ready || chosen.is_none(),
            on_click: Action::new(Act::Change),
            children: nodes![icon(symbol), words],
            ..Default::default()
        };
        PaperFlex { justify: Justify::End, ..row(PaperSpacing::Half, nodes![button]) }
    }

    /// Whether to give it this.
    pub fn change_dialog(&self, id: &str, server: &Server, choice: &Choice) -> Option<Asks> {
        let runs = Self::game(server)?.runs?;
        let say = |words: &str| {
            let ((software, version), (pack, _)) = (called(server, choice), called(server, &server.choice));
            let values: [(&str, &dyn std::fmt::Display); 5] =
                [("software", &software), ("version", &version), ("game", &choice.version), ("from", &server.facts.version), ("pack", &pack)];
            WORDS.get(&self.lang, words, &values)
        };
        let text = |words: &str| Node::from(PaperText { preset: PaperTextPreset::Body, children: say(words), ..Default::default() });
        let act = Act::Do(id.into(), To::Change(choice.clone()));
        if choice.is(&server.choice) {
            let body = if choice.pack.is_some() { "packs.againBody" } else { "versions.againBody" };
            return Some((say("versions.againTitle"), vec![text(body)], "versions.againSure", PaperButtonVariant::Primary, act));
        }
        let (title, warning) = match runs.is_older(&choice.version, &server.facts.version) {
            true => ("versions.olderTitle", "versions.olderBody"),
            false => ("versions.backUpTitle", "versions.backUpBody"),
        };
        let quote = PaperQuote { variant: Some(PaperRole::Warning), icon: "warning".into(), title: say(title), children: nodes![say(warning)] };
        let has = |choice: &Choice| choice.pack.as_ref().map(|own| own.project.clone());
        let mods = match (has(&server.choice), has(choice)) {
            (None, None) => None,
            (was, to) if was == to => Some("packs.updates"),
            (_, Some(_)) => Some("packs.replaces"),
            (Some(_), None) => Some("packs.leaves"),
        };
        let body = [text("versions.switchBody")].into_iter().chain(mods.map(text)).chain(nodes![quote]).collect();
        Some((say("versions.switchTitle"), body, "versions.switchSure", PaperButtonVariant::Danger, act))
    }
}
