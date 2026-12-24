//! The page where a server gets other software, or another version of its game.
use paper::*;

use crate::{
    WORDS,
    setup::{Catalog, software_name},
    window::{Act, Art, Computer, Window, icon, row},
    words::{Choice, Server, Setup, Status, To},
};

/// What a dialog has: its title, what it says, and the button that does it.
type Asks = (String, Vec<Node>, &'static str, PaperButtonVariant, Act);

impl Window {
    pub fn versions_page(&self, id: &str, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Node {
        let facts = &server.facts;
        let words = if facts.build.is_empty() { "versions.installed" } else { "versions.installedBuild" };
        let subtitle = WORDS.get(&self.lang, words, &[("software", &facts.software), ("version", &facts.version), ("build", &facts.build)]);
        let mut children = nodes![PaperPageHeader { icon: "deployed_code".into(), title: self.say("versions.title"), subtitle, ..Default::default() }];
        let away = computer.away.is_some();
        children.extend(self.away(computer));
        children.extend(self.setup(id, server, away));
        if !matches!(server.setup, Some(Setup::Going { .. })) {
            let stopped = server.live.status == Status::Offline;
            if !stopped && !away {
                children.extend(nodes![self.stop_first(id, server)]);
            }
            children.extend(self.form(art, catalog));
            children.extend(nodes![self.change_button(server, catalog, stopped && !away)]);
        }
        PaperPage { key: "versions".into(), children, ..Default::default() }.into()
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
        let (symbol, words) = if chosen.as_ref() == Some(&server.choice) { ("refresh", "versions.again") } else { ("swap_vert", "versions.switchTo") };
        // Until the versions are known, it's about those there are now
        let choice = chosen.as_ref().unwrap_or(&self.draft.choice);
        let words = WORDS.get(&self.lang, words, &[("software", &software_name(server, choice)), ("version", &choice.version)]);
        let button = PaperButton {
            key: "change".into(),
            disabled: !ready || chosen.is_none(),
            on_click: Action::new(Act::Change),
            children: nodes![icon(symbol), words.trim_end()],
            ..Default::default()
        };
        PaperFlex { justify: Justify::End, ..row(PaperSpacing::Half, nodes![button]) }
    }

    /// Whether to give it this.
    pub fn change_dialog(&self, id: &str, server: &Server, choice: &Choice) -> Option<Asks> {
        let runs = Self::game(server)?.runs?;
        let say = |words: &str| {
            let (software, from) = (software_name(server, choice), &server.facts.version);
            WORDS.get(&self.lang, words, &[("software", &software), ("version", &choice.version), ("from", from)])
        };
        let text = |words: &str| Node::from(PaperText { preset: PaperTextPreset::Body, children: say(words), ..Default::default() });
        let act = Act::Do(id.into(), To::Change(choice.clone()));
        if *choice == server.choice {
            return Some((say("versions.againTitle"), vec![text("versions.againBody")], "versions.againSure", PaperButtonVariant::Primary, act));
        }
        let (title, warning) = match runs.is_older(&choice.version, &server.facts.version) {
            true => ("versions.olderTitle", "versions.olderBody"),
            false => ("versions.backUpTitle", "versions.backUpBody"),
        };
        let quote = PaperQuote { variant: Some(PaperRole::Warning), icon: "warning".into(), title: say(title), children: nodes![say(warning)] };
        Some((say("versions.switchTitle"), nodes![text("versions.switchBody"), quote], "versions.switchSure", PaperButtonVariant::Danger, act))
    }
}
