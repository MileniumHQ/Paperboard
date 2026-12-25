//! The page with the maps that a server goes through, one after the other, and its dialogs.
use std::collections::HashSet;

use paper::{everywhere::key, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    WORDS,
    addons::avatar,
    levels::Finding,
    window::{Act, Computer, Dialog, Notice, Then, Window, find, icon, row},
    words::{Cycle, Level, Look, Pictured, Seen, Server, Staging, Status, To},
};

/// What someone does about them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum LevelsAct {
    /// From now on they're chosen here, beginning with those of the game's file.
    Edit,
    /// Up or down by one.
    Move(String, bool),
    /// All of them in the order that's the value.
    Order,
    Leave(String),
    // The rest is in a dialog
    Reset,
    Remove,
    /// One more, which is on the server or one that players made.
    Join(String),
    /// Shows those that players made, or else those that the server has.
    Shop(bool),
    /// What's looked for among those is the value.
    Seek,
    Search,
    Seen,
}

/// More maps to go through.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Adding {
    pub server: String,
    shop: bool,
    finding: Finding,
    /// What's typed to find those that players made, and what they were last looked for by.
    typed: String,
    asked: String,
    /// The last one that was added.
    joined: String,
}

impl Window {
    /// What someone looks for among the maps of what's open.
    pub fn finding(&mut self) -> &mut Finding {
        match &mut self.dialog {
            Some(Dialog::Level { finding, .. } | Dialog::AddLevels(Adding { finding, .. })) => finding,
            _ => &mut self.draft.finding,
        }
    }

    fn look_at_shop(&self, server: &Server, own: &Adding) -> Look {
        Look::Shop { server: server.id.clone(), typed: own.asked.trim().into(), lang: self.lang.clone() }
    }

    pub fn looks_at_cycle(&self, server: &Server) -> Vec<Look> {
        let more = match &self.dialog {
            Some(Dialog::AddLevels(own)) if own.shop => Some(self.look_at_shop(server, own)),
            Some(Dialog::AddLevels(_)) => Some(Self::looks_at_levels(server, Pictured::All)),
            _ => None,
        };
        [Self::looks_at_levels(server, Pictured::Cycle)].into_iter().chain(more).collect()
    }

    fn cycle_of<'a>(computer: &'a Computer, server: &Server) -> Option<(&'a [Level], &'a Cycle)> {
        let Some(Seen::Levels { all, cycle: Some(cycle), .. }) = computer.seen(&Self::looks_at_levels(server, Pictured::Cycle)) else { return None };
        Some((all, cycle))
    }

    /// The one with this name, even when the server doesn't have it.
    fn level_in(server: &Server, all: &[Level], name: &str) -> Level {
        let own = all.iter().find(|own| own.name == name).cloned();
        own.or_else(|| Some(Self::levels_of(server)?.about(name))).unwrap_or_default()
    }

    /// Does this, or says what has to be done on the server: with the title for when that fails, and what comes after.
    pub fn arrange(&mut self, computers: &[Computer], act: LevelsAct, value: Value) -> Option<(String, String, Staging, Then)> {
        if let Some(Dialog::AddLevels(own)) = &mut self.dialog {
            match act {
                LevelsAct::Shop(shop) => own.shop = shop,
                LevelsAct::Seek => own.typed = value.as_str().unwrap_or_default().into(),
                LevelsAct::Search => own.asked.clone_from(&own.typed),
                _ => own.joined.clear(),
            }
        }
        let (computer, server) = self.shown(computers)?;
        let id = key(&computer.info.id, &server.id);
        let (all, cycle) = Self::cycle_of(computer, server)?;
        let say = |words: &str, own: &Level| WORDS.get(&self.lang, words, &[("map", &own.named())]);
        let from = Some(if cycle.custom { cycle.maps.clone() } else { Vec::new() });
        let through = |maps: Vec<String>| Staging::Cycle { maps: Some(maps), from };
        let (title, staging, then) = match act {
            LevelsAct::Edit => {
                let has: HashSet<&str> = all.iter().map(|own| own.name.as_str()).collect();
                let (mut missing, mut maps, mut repeated) = (Vec::new(), Vec::new(), 0);
                for own in &cycle.maps {
                    let into = if has.contains(own.as_str()) { &mut maps } else { &mut missing };
                    if into.contains(own) { repeated += usize::from(has.contains(own.as_str())) } else { into.push(own.clone()) }
                }
                let is_whole = missing.is_empty() && repeated == 0;
                let then = if is_whole { Then::Nothing } else { Then::Say(Notice::LeftOut { missing, repeated }) };
                (self.say("levels.changeCycleFailed"), through(maps), then)
            }
            LevelsAct::Move(name, up) => {
                let mut maps = cycle.maps.clone();
                let at = maps.iter().position(|own| *own == name)?;
                let to = if up { at.checked_sub(1)? } else { at + 1 };
                if to >= maps.len() {
                    return None;
                }
                maps.swap(at, to);
                (say("levels.moveFailed", &Self::level_in(server, all, &name)), through(maps), Then::Nothing)
            }
            LevelsAct::Order => (self.say("levels.reorderFailed"), through(serde_json::from_value(value).ok()?), Then::Nothing),
            LevelsAct::Leave(name) => {
                let title = say("levels.removeFailed", &Self::level_in(server, all, &name));
                (title, through(cycle.maps.iter().filter(|own| **own != name).cloned().collect()), Then::Nothing)
            }
            LevelsAct::Reset => (self.say("levels.resetFailed"), Staging::Cycle { maps: None, from: None }, Then::CloseDialog),
            LevelsAct::Remove => {
                let Some(Dialog::RemoveLevel { item, title, .. }) = &self.dialog else { return None };
                let failed = WORDS.get(&self.lang, "levels.removeFailed", &[("map", title)]);
                (failed, Staging::Remove(item.clone()), Then::CloseDialog)
            }
            LevelsAct::Join(_) if self.waits => return None,
            LevelsAct::Join(name) => {
                let Some(Dialog::AddLevels(own)) = &self.dialog else { return None };
                match computer.seen(&self.look_at_shop(server, own)) {
                    Some(Seen::Shop(Ok(shop))) if own.shop => {
                        let own = shop.all.iter().find(|own| own.name == name)?;
                        let item = name.rsplit('/').next()?.to_string();
                        (say("levels.addFailed", own), Staging::Add { item, joins: true }, Then::Joined(own.named().into()))
                    }
                    _ => {
                        let title = say("levels.addFailed", &Self::level_in(server, all, &name));
                        (title, through(cycle.maps.iter().cloned().chain([name]).collect()), Then::Nothing)
                    }
                }
            }
            LevelsAct::Shop(_) | LevelsAct::Seek | LevelsAct::Search | LevelsAct::Seen => return None,
        };
        self.waits |= matches!(then, Then::Joined(_));
        self.notice = None;
        Some((id, title, staging, then))
    }

    pub fn joined(&mut self, title: String) {
        self.waits = false;
        if let Some(Dialog::AddLevels(own)) = &mut self.dialog {
            own.joined = title;
        }
    }

    pub fn cycle_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let away = computer.away.is_some();
        let seen = Self::cycle_of(computer, server);
        let trouble = match computer.seen(&Self::looks_at_levels(server, Pictured::Cycle)) {
            Some(Seen::Levels { trouble, .. }) => trouble.as_ref(),
            _ => None,
        };
        let button = |words: &str, variant, disabled: bool, act: Act| PaperButton {
            key: words.into(),
            variant,
            disabled: disabled || away,
            on_click: Action::new(act),
            children: nodes![self.say(words)],
            ..Default::default()
        };
        let above = match seen {
            None => Vec::new(),
            Some((_, cycle)) if cycle.custom => {
                let held = cycle.overridden.is_some();
                let add = Dialog::AddLevels(Adding { server: id.into(), ..Default::default() });
                nodes![
                    button("levels.useGameCycle", PaperButtonVariant::Outline, held, Act::Ask(Dialog::ResetCycle(id.into()))),
                    button("levels.addMaps", PaperButtonVariant::Primary, held, Act::Ask(add))
                ]
            }
            Some((_, cycle)) => {
                let held = cycle.overridden.is_some() || cycle.maps.is_empty();
                nodes![button("levels.editRotation", PaperButtonVariant::Primary, held, Act::Levels(LevelsAct::Edit))]
            }
        };
        let mut children = nodes![PaperPageHeader { icon: "map".into(), title: self.say("tabs.maps"), children: above, ..Default::default() }];
        children.extend(self.away(computer));
        children.extend(trouble.map(|why| {
            let title = self.say("levels.loadFailed");
            PaperError { title, error: why.clone(), fill: seen.is_none_or(|(all, _)| all.is_empty()), ..Default::default() }.into()
        }));
        match seen {
            Some((all, cycle)) if trouble.is_none() || !all.is_empty() => children.extend(self.cycle(id, server, all, cycle, away)),
            None if trouble.is_none() => children.push(Self::searching()),
            _ => {}
        }
        PaperPage { key: "maps".into(), children, ..Default::default() }.into()
    }

    fn cycle(&self, id: &str, server: &Server, all: &[Level], cycle: &Cycle, away: bool) -> Vec<Node> {
        let mut children = Vec::new();
        let warning = |title: &str, words: String| PaperQuote {
            variant: Some(PaperRole::Warning),
            icon: "info".into(),
            title: self.say(title),
            children: nodes![words],
            ..Default::default()
        };
        if let Some(file) = &cycle.overridden {
            children.extend(nodes![warning("levels.overriddenTitle", WORDS.get(&self.lang, "levels.overriddenBody", &[("file", file)]))]);
        }
        children.extend(self.stills_lost(id, all));
        if let Some(Notice::LeftOut { missing, repeated }) = &self.notice {
            let gone = WORDS.get(&self.lang, "levels.leftOutMissing", &[("count", &missing.len()), ("maps", &missing.join(", "))]);
            let twice = WORDS.get(&self.lang, "levels.leftOutRepeated", &[("count", repeated)]);
            let words: Vec<String> = [(missing.len(), gone), (*repeated, twice)].into_iter().filter(|own| own.0 > 0).map(|own| own.1).collect();
            children.extend(nodes![PaperQuote { on_dismiss: Action::new(Act::Dismiss), ..warning("levels.fromFileTitle", words.join(" ")) }]);
        }
        let editable = cycle.custom && cycle.overridden.is_none() && !away;
        if cycle.maps.is_empty() {
            let description = match cycle.file.is_empty() {
                true => self.say("levels.editAfterInstall"),
                false => WORDS.get(&self.lang, "levels.listsNoMaps", &[("file", &cycle.file)]),
            };
            children.extend(nodes![PaperEmptyState { icon: "map".into(), title: self.say("levels.emptyTitle"), description, ..Default::default() }]);
        } else {
            let playing = Self::levels_of(server).and_then(|own| own.playing(&server.live)).filter(|_| server.live.status != Status::Offline);
            let last = cycle.maps.len() - 1;
            let row = |(place, name): (usize, &String)| {
                let is_here = all.iter().any(|own| own.name == *name);
                let own = Self::level_in(server, all, name);
                let how = if is_here { self.mode_name(server, &own) } else { self.say("levels.notInstalled") };
                let now = if playing.as_ref() == Some(name) { self.say("levels.playingNow") } else { String::new() };
                let file = own.file().unwrap_or_default().to_string();
                let tool = |symbol: &str, words: &str, disabled: bool, act: LevelsAct| PaperButton {
                    key: format!("{symbol} {name}"),
                    size: ControlSize::Tiny,
                    icon: true,
                    title: WORDS.get(&self.lang, words, &[("map", &own.named())]),
                    disabled,
                    on_click: Action::new(Act::Levels(act)),
                    children: nodes![icon(symbol)],
                    ..Default::default()
                };
                let tools = nodes![
                    tool("arrow_upward", "levels.moveUp", place == 0, LevelsAct::Move(name.clone(), true)),
                    tool("arrow_downward", "levels.moveDown", place == last, LevelsAct::Move(name.clone(), false)),
                    tool("close", "levels.removeMap", false, LevelsAct::Leave(name.clone()))
                ];
                Node::from(PaperListItem {
                    value: name.clone(),
                    front: vec![avatar(&own.picture, "map", AvatarSize::Large)],
                    description: [file, how, now].into_iter().filter(|own| !own.is_empty()).collect::<Vec<_>>().join(" · "),
                    children: own.named().into(),
                    actions: if editable { nodes![row(PaperSpacing::Onefourth, tools)] } else { Vec::new() },
                    ..Default::default()
                })
            };
            children.extend(nodes![PaperList {
                key: "cycle".into(),
                standalone: true,
                on_reorder: if editable { Action::new(Act::Levels(LevelsAct::Order)) } else { Action::default() },
                children: cycle.maps.iter().enumerate().map(row).collect(),
                ..Default::default()
            }]);
        }
        let shared: Vec<Node> = all.iter().filter(|own| own.shared).map(|own| self.shared(id, server, cycle, own, away)).collect();
        if !shared.is_empty() {
            let title = PaperText {
                size: Some(2),
                weight: Some(700),
                color: Some(PaperColor::TextSubtle),
                children: self.say("levels.workshopMaps"),
                ..Default::default()
            };
            let list = PaperList { key: "shared".into(), standalone: true, children: shared, ..Default::default() };
            children.extend(nodes![PaperFlex { gap: PaperSpacing::Half, children: nodes![title, list], ..Default::default() }]);
        }
        children.extend(self.stills_credit(server));
        children
    }

    /// One that players made, which can go unless the server needs it.
    fn shared(&self, id: &str, server: &Server, cycle: &Cycle, own: &Level, away: bool) -> Node {
        let is_playing = || server.live.status != Status::Offline && Self::level_of(server).as_ref() == Some(&own.name);
        let held = if server.facts.world == own.name {
            Some("levels.heldStart")
        } else if cycle.custom && cycle.maps.contains(&own.name) {
            Some("levels.heldCycle")
        } else {
            is_playing().then_some("levels.heldPlaying")
        };
        let item = own.name.rsplit('/').next().unwrap_or_default().into();
        let remove = PaperButton {
            key: format!("remove {}", own.name),
            variant: PaperButtonVariant::Text,
            disabled: away || held.is_some(),
            on_click: Action::new(Act::Ask(Dialog::RemoveLevel { server: id.into(), item, title: own.named().into() })),
            children: nodes![self.say("common.remove")],
            ..Default::default()
        };
        PaperListItem {
            value: own.name.clone(),
            front: vec![avatar(&own.picture, "map", AvatarSize::Large)],
            description: self.say(held.unwrap_or("levels.onThisServer")),
            children: own.named().into(),
            actions: nodes![remove],
            ..Default::default()
        }
        .into()
    }

    pub fn add_levels_dialog(&self, computers: &[Computer], own: &Adding) -> Option<Node> {
        let (computer, server) = find(computers, &own.server)?;
        let chip = |words: &str, shop: bool| PaperChip {
            selected: own.shop == shop,
            on_click: Action::new(Act::Levels(LevelsAct::Shop(shop))),
            children: self.say(words),
            ..Default::default()
        };
        let chips = nodes![chip("levels.onThisServer", false), chip("levels.source.modes.workshop", true)];
        let hint = PaperText { preset: PaperTextPreset::Body, children: self.say("levels.addHint"), ..Default::default() };
        let mut children = nodes![hint, row(PaperSpacing::Half, chips)];
        if !own.joined.is_empty() {
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Success),
                icon: "check_circle".into(),
                on_dismiss: Action::new(Act::Levels(LevelsAct::Seen)),
                children: nodes![WORDS.get(&self.lang, "levels.joined", &[("map", &own.joined)])],
                ..Default::default()
            }]);
        }
        let cycle = Self::cycle_of(computer, server).map(|(_, cycle)| cycle.maps.as_slice()).unwrap_or_default();
        let below = if own.shop {
            self.shop(&own.server, computer, server, own, cycle)
        } else {
            match computer.seen(&Self::looks_at_levels(server, Pictured::All)) {
                Some(Seen::Levels { all, .. }) => {
                    let rest: Vec<&Level> = all.iter().filter(|own| !cycle.contains(&own.name)).collect();
                    match rest.is_empty() {
                        true => {
                            let color = Some(PaperColor::TextSubtle);
                            nodes![PaperText { color, children: self.say("levels.allInRotation"), ..Default::default() }]
                        }
                        false => vec![self.level_cards(&own.server, server, &rest, None, &own.finding, |own| Act::Levels(LevelsAct::Join(own)))],
                    }
                }
                _ => vec![Self::searching()],
            }
        };
        // As tall for both, and while they're looked for
        children.extend(nodes![PaperFlex { key: "maps".into(), min_height: Some(PaperSize::PanelHeightLarge), children: below, ..Default::default() }]);
        let done = PaperButton {
            key: "done".into(),
            variant: PaperButtonVariant::Primary,
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("common.done")],
            ..Default::default()
        };
        Some(Self::modal(self.say("levels.addMaps"), ModalSize::Large, children, nodes![done]))
    }

    /// Those that players made.
    fn shop(&self, id: &str, computer: &Computer, server: &Server, own: &Adding, cycle: &[String]) -> Vec<Node> {
        let found = computer.seen(&self.look_at_shop(server, own));
        let say = |words: &str| self.say(&format!("levels.shop.{words}"));
        let search = Action::new(Act::Levels(LevelsAct::Search));
        let input = PaperInput {
            key: "shop".into(),
            icon: "search".into(),
            placeholder: say("placeholder"),
            value: own.typed.clone(),
            full_width: true,
            on_input: Action::new(Act::Levels(LevelsAct::Seek)),
            on_submit: search.clone(),
            ..Default::default()
        };
        let button = PaperButton {
            key: "search".into(),
            variant: PaperButtonVariant::Primary,
            disabled: found.is_none(),
            on_click: search,
            children: nodes![say(if found.is_none() { "searching" } else { "search" })],
            ..Default::default()
        };
        let mut children = nodes![row(PaperSpacing::Half, nodes![input, button])];
        match found {
            Some(Seen::Shop(Ok(shop))) => {
                if shop.all.is_empty() {
                    children.push(self.quiet_text(say(if shop.others > 0 { "onlyOthers" } else { "noMatch" })));
                } else {
                    let card = |own: &Level| {
                        let many = own.used.map(|many| WORDS.get(&self.lang, "addons.subscribers", &[("count", &lang::compact(&self.lang, many))]));
                        let note = if cycle.contains(&own.name) { Some(say("inRotation")) } else { many };
                        let own = Level { mode: String::new(), ..own.clone() };
                        self.level_card(server, &own, false, note, Act::Levels(LevelsAct::Join(own.name.clone())))
                    };
                    let cards = shop.all.iter().map(card).collect();
                    children.extend(nodes![PaperGrid { key: "shared".into(), min: Some(PaperSize::Field), even: true, children: cards, ..Default::default() }]);
                }
                let small = |words: String| Node::from(PaperText { size: Some(1), color: Some(PaperColor::TextSubtle), children: words, ..Default::default() });
                if shop.others > 0 && !shop.all.is_empty() {
                    children.push(small(WORDS.get(&self.lang, "levels.shop.leftOut", &[("count", &shop.others)])));
                }
                let mut terms = nodes![PaperLink { href: shop.terms.link.clone(), size: Some(1), children: shop.terms.name.clone() }];
                terms.extend(shop.terms.said.iter().cloned().map(small));
                children.extend(nodes![PaperFlex { gap: PaperSpacing::Onefourth, align: Align::Start, children: terms, ..Default::default() }]);
            }
            Some(Seen::Shop(Err(why))) => {
                children.extend(nodes![PaperError {
                    title: say("failed"),
                    error: why.clone(),
                    action: self.say("common.tryAgain"),
                    on_action: Action::new(Act::Do(id.into(), To::AskFaces)),
                    ..Default::default()
                }]);
                children.push(self.quiet_text(say("pasted")));
            }
            _ => children.push(Self::searching()),
        }
        nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }]
    }
}
