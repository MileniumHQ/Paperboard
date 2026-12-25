//! What a window shows of the maps that a server can play: which one that is, and all of them to choose another.
use std::collections::BTreeMap;

use paper::*;
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    games::Levels,
    window::{Act, Computer, Dialog, Window, find, icon, row},
    words::{Level, Look, Seen, Server, Status, To},
};

/// What was typed and chosen to find one among them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Finding {
    pub words: String,
    /// Only those that are played this way. Nothing is all.
    pub mode: String,
}

impl Window {
    pub fn levels_of(server: &Server) -> Option<&'static dyn Levels> {
        Self::game(server)?.runs?.levels()
    }

    pub fn looks_at_levels(server: &Server) -> Look {
        Look::Levels { server: server.id.clone() }
    }

    /// The one that it plays, or else starts on.
    pub fn level_of(server: &Server) -> Option<String> {
        let levels = Self::levels_of(server)?;
        Some(levels.playing(&server.live).unwrap_or_else(|| server.facts.world.clone()))
    }

    /// Which one that is, in words, and the button to change it.
    pub fn level(&self, id: &str, computer: &Computer, server: &Server) -> Option<Node> {
        let name = Self::level_of(server)?;
        let own = Self::levels_of(server)?.about(&name);
        let title = if own.title.is_empty() { &own.name } else { &own.title };
        let file = Some(&own.name).filter(|own| *own != title);
        let words = [Some(title), file, Some(&own.mode)].into_iter().flatten().filter(|own| !own.is_empty()).cloned().collect::<Vec<_>>().join(" · ");
        let edit = PaperButton {
            key: "level".into(),
            size: ControlSize::Tiny,
            icon: true,
            disabled: computer.away.is_some() || !server.is_set_up,
            title: self.say("levels.change"),
            on_click: Action::new(Act::Ask(Dialog::Level { server: id.into(), name, finding: Finding::default() })),
            children: nodes![icon("edit")],
            ..Default::default()
        };
        let words = PaperText { color: Some(PaperColor::TextSubtle), children: words, ..Default::default() };
        Some(row(PaperSpacing::Half, nodes![words, edit]).into())
    }

    /// Another one, from now on.
    pub fn level_dialog(&self, computers: &[Computer], id: &str, name: &str, finding: &Finding) -> Option<Node> {
        let (computer, server) = find(computers, id)?;
        let online = server.live.status == Status::Online;
        let body = self.say(if online { "levels.changeNow" } else { "levels.changeNext" });
        let mut children = nodes![PaperText { preset: PaperTextPreset::Body, children: body, ..Default::default() }];
        match computer.seen(&Self::looks_at_levels(server)) {
            Some(Seen::Levels { all, .. }) if !all.is_empty() => children.push(self.level_cards(id, all, name, finding)),
            Some(Seen::Levels { trouble: Some(why), .. }) => {
                children.extend(nodes![PaperError { title: self.say("levels.unreadable"), error: why.clone(), fill: true, ..Default::default() }])
            }
            _ => children.push(Self::searching()),
        }
        let is_other = !name.is_empty() && Self::level_of(server).is_some_and(|own| own != name);
        let sure = PaperButton {
            key: "sure".into(),
            variant: PaperButtonVariant::Primary,
            disabled: self.waits || !is_other || computer.away.is_some(),
            on_click: Action::new(Act::ChangeLevel),
            children: nodes![self.say(if self.waits { "levels.changing" } else { "levels.change" })],
            ..Default::default()
        };
        Some(Self::modal(self.say("levels.change"), ModalSize::Large, children, nodes![self.cancel(), sure]))
    }

    /// All of them to choose from, with a field to search them and a menu of the ways to play.
    fn level_cards(&self, id: &str, all: &[Level], chosen: &str, finding: &Finding) -> Node {
        let mut children = Vec::new();
        children.extend(self.stills_lost(id, all));
        let search = PaperInput {
            key: "search".into(),
            icon: "search".into(),
            placeholder: self.say("levels.map"),
            value: finding.words.clone(),
            full_width: true,
            on_input: Action::new(Act::FindLevel),
            ..Default::default()
        };
        let other = self.say("levels.otherMode");
        let mode_of = |own: &Level| if own.mode.is_empty() { other.clone() } else { own.mode.clone() };
        let mut modes = BTreeMap::<(bool, String), usize>::new();
        all.iter().map(&mode_of).for_each(|own| *modes.entry((own == other, own)).or_default() += 1);
        // One that was chosen counts only while it can be
        let mode = Some(&finding.mode).filter(|own| modes.len() > 1 && modes.keys().any(|(_, name)| name == *own));
        let mut finds = nodes![search];
        if modes.len() > 1 {
            let item = |value: &str, name: &str, count: usize| {
                let description = WORDS.get(&self.lang, "levels.count", &[("count", &count)]);
                Node::from(PaperSelectMenuItem { value: value.into(), description, children: name.into(), ..Default::default() })
            };
            let every = self.say("levels.allModes");
            finds.extend(nodes![PaperSelectMenu {
                key: "mode".into(),
                value: mode.cloned().unwrap_or_default(),
                placeholder: every.clone(),
                on_value_change: Action::new(Act::LevelMode),
                children: [item("", &every, all.len())].into_iter().chain(modes.iter().map(|((_, name), count)| item(name, name, *count))).collect(),
                ..Default::default()
            }]);
        }
        children.extend(nodes![row(PaperSpacing::Half, finds)]);
        let words = finding.words.to_lowercase();
        let shown = all.iter().filter(|own| {
            let text = format!("{} {} {}", own.name, own.title, own.mode).to_lowercase();
            mode.is_none_or(|mode| *mode == mode_of(own)) && words.split_whitespace().all(|word| text.contains(word))
        });
        let cards: Vec<Node> = shown.map(|own| self.level_card(own, chosen == own.name)).collect();
        children.extend(match cards.is_empty() {
            true => {
                let (title, children) = (self.say("levels.noMatch"), nodes![self.say("levels.noMatchBody")]);
                nodes![PaperEmptyState { icon: "search".into(), title, children, ..Default::default() }]
            }
            false => nodes![PaperGrid { min: Some(PaperSize::Field), even: true, children: cards, ..Default::default() }],
        });
        PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }.into()
    }

    fn level_card(&self, own: &Level, chosen: bool) -> Node {
        let title = if own.title.is_empty() { &own.name } else { &own.title };
        PaperMediaCard {
            key: own.name.clone(),
            banner: own.picture.clone(),
            banner_alt: title.clone(),
            instead: nodes![if own.waits || !own.picture.is_empty() { self.still_coming() } else { self.no_still(own.lost.as_ref()) }],
            title: title.clone(),
            subtitle: if own.title.is_empty() { String::new() } else { own.name.clone() },
            truncate: true,
            description: own.mode.clone(),
            disabled: self.waits,
            selected: Some(chosen),
            on_click: Action::new(Act::PickLevel(own.name.clone())),
            ..Default::default()
        }
        .into()
    }

    fn still_coming(&self) -> PaperFlex {
        let loader = PaperLoader { loader_status: LoaderStatus::Indeterminate, label: self.say("levels.loadingPicture"), ..Default::default() };
        PaperFlex { align: Align::Center, justify: Justify::Center, children: nodes![loader], ..Default::default() }
    }

    /// It has none, or that couldn't be looked up. It's never given another one's.
    fn no_still(&self, lost: Option<&String>) -> PaperFlex {
        let (symbol, color, words) = match lost {
            Some(_) => ("broken_image", PaperColor::DangerInk, "levels.pictureLost"),
            None => ("map", PaperColor::TextSubtle, "levels.noPicture"),
        };
        let own = PaperIcon { color: Some(color), text_size: Some(10), ..icon(symbol) };
        let words = PaperText { size: Some(1), color: Some(PaperColor::TextSubtle), children: self.say(words), ..Default::default() };
        PaperFlex { align: Align::Center, justify: Justify::Center, gap: PaperSpacing::Onefourth, children: nodes![own, words], ..Default::default() }
    }

    /// Why some of their pictures are missing.
    fn stills_lost(&self, id: &str, all: &[Level]) -> Option<Node> {
        let why = all.iter().find_map(|own| own.lost.clone())?;
        let on_click = Action::new(Act::Do(id.into(), To::AskFaces));
        let again = PaperButton { on_click, children: nodes![self.say("common.tryAgain")], ..Default::default() };
        let line = |own: String| Node::from(PaperFlex { children: nodes![own], ..Default::default() });
        let children = vec![line(why), line(self.say("levels.worksWithout")), again.into()];
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, align: Align::Start, children, ..Default::default() }];
        let title = self.say("levels.picturesLost");
        Some(PaperQuote { variant: Some(PaperRole::Warning), icon: "image".into(), title, children, ..Default::default() }.into())
    }
}
