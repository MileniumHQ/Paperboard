//! The last questions about a new server whose game has many ways to play: which one of them, and where it starts.
use std::collections::BTreeMap;

use paper::*;

use crate::{
    WORDS,
    setup::At,
    window::{Act, Computer, Window, icon},
    words::{Level, Pictured, Seen, Server},
};

impl Window {
    pub fn asks_what_to_play(&self, computers: &[Computer]) -> bool {
        self.shown(computers).and_then(|(_, server)| Self::levels_of(server)?.cycles()).is_some()
    }

    /// Its own maps, once they're known.
    fn has_levels<'a>(computer: &'a Computer, server: &Server) -> Option<Vec<&'a Level>> {
        let Some(Seen::Levels { all, .. }) = computer.seen(&Self::looks_at_levels(server, Pictured::All)) else { return None };
        Some(all.iter().filter(|own| !own.shared).collect()).filter(|own: &Vec<_>| !own.is_empty())
    }

    /// The ways to play that it has maps for, by what people call them.
    fn modes_of<'a>(&self, server: &Server, all: &[&'a Level]) -> BTreeMap<String, Vec<&'a Level>> {
        let mut modes = BTreeMap::<String, Vec<&Level>>::new();
        for own in all.iter().filter(|own| !own.mode.is_empty()) {
            modes.entry(self.mode_name(server, own)).or_default().push(own);
        }
        modes
    }

    /// Those that it can start on when it's played this way.
    fn fits<'a>(all: &[&'a Level], mode: &str) -> Vec<&'a Level> {
        all.iter().filter(|own| mode.is_empty() || own.mode == mode).copied().collect()
    }

    /// It's to be played this way. It starts where it would anyway, or else on the first map.
    pub fn plays(&mut self, computers: &[Computer], mode: String) {
        let Some((computer, server)) = self.shown(computers).filter(|_| self.draft.mode.as_ref() != Some(&mode)) else { return };
        let all = Self::fits(&Self::has_levels(computer, server).unwrap_or_default(), &mode);
        let first = all.iter().find(|own| own.name == server.facts.world).or(all.first()).map(|own| own.name.clone());
        (self.draft.map, self.draft.mode) = (first.unwrap_or_default(), Some(mode));
    }

    /// This step, and whether it's answered.
    pub fn play_step(&self, id: &str, computer: &Computer, server: &Server) -> (Vec<Node>, bool) {
        let is_mode = self.draft.at == At::Mode;
        let found = Self::has_levels(computer, server);
        let trouble = match computer.seen(&Self::looks_at_levels(server, Pictured::All)) {
            Some(Seen::Levels { trouble, .. }) => trouble.as_ref(),
            _ => None,
        };
        let body = match &self.draft.mode {
            _ if is_mode => self.say("levels.setup.modeBody"),
            Some(mode) if !mode.is_empty() => {
                let mode = self.mode_name(server, &Level { mode: mode.clone(), ..Default::default() });
                WORDS.get(&self.lang, "levels.setup.mapBody", &[("mode", &mode)])
            }
            _ => self.say("levels.setup.mapBodyMixed"),
        };
        let text = |preset, words: String| PaperText { preset, children: words, ..Default::default() };
        let words = nodes![text(PaperTextPreset::Title, self.step_title()), text(PaperTextPreset::Body, body)];
        let mut below = Vec::new();
        if let Some(why) = trouble {
            let title = WORDS.get(&self.lang, "levels.setup.failed", &[("game", &Self::game(server).map_or("", |own| own.name))]);
            below.extend(nodes![PaperError { title, error: why.clone(), fill: found.is_none(), ..Default::default() }]);
        }
        match found {
            Some(all) if is_mode => {
                below.extend(self.stills_lost(id, all.iter().copied()));
                below.push(self.modes(server, &all));
                below.extend(self.stills_credit(server));
            }
            Some(all) => {
                let mode = self.draft.mode.clone().unwrap_or_default();
                // They needn't say the one that they're all for
                let shown = |own: &Level| if mode.is_empty() { own.clone() } else { Level { mode: String::new(), ..own.clone() } };
                let all: Vec<Level> = Self::fits(&all, &mode).into_iter().map(shown).collect();
                let all: Vec<&Level> = all.iter().collect();
                below.push(self.level_cards(id, server, &all, Some(&self.draft.map), &self.draft.finding, Act::PickLevel));
            }
            None if trouble.is_none() => below.push(Self::searching()),
            None => {}
        }
        let below = PaperFlex { key: "choices".into(), gap: PaperSpacing::Half, grow: true, scrollable: true, children: below, ..Default::default() };
        let children = words.into_iter().chain([below.into()]).collect();
        let is_ready = if is_mode { self.draft.mode.is_some() } else { !self.draft.map.is_empty() };
        (nodes![PaperFlex { gap: PaperSpacing::Half, grow: true, children, ..Default::default() }], is_ready)
    }

    fn modes(&self, server: &Server, all: &[&Level]) -> Node {
        let modes = self.modes_of(server, all);
        // A way to play looks like the first of its maps that there's a picture of
        let shown = |all: &[&Level]| all.iter().find(|own| !own.picture.is_empty()).or(all.first()).map(|own| (*own).clone()).unwrap_or_default();
        let instead = |symbol: &str| {
            let own = PaperIcon { text_size: Some(14), ..icon(symbol) };
            nodes![PaperFlex { align: Align::Center, justify: Justify::Center, children: nodes![own], ..Default::default() }]
        };
        let chosen = |mode: &str| Some(self.draft.mode.as_deref() == Some(mode));
        let mut cards = Vec::new();
        for (name, all) in &modes {
            let (own, mode) = (shown(all), &all[0].mode);
            cards.extend(nodes![PaperMediaCard {
                key: mode.clone(),
                banner: own.picture.clone(),
                banner_alt: WORDS.get(&self.lang, "levels.setup.modeShownBy", &[("mode", name), ("map", &own.named())]),
                instead: instead("map"),
                title: name.clone(),
                description: WORDS.get(&self.lang, "levels.count", &[("count", &all.len())]),
                selected: chosen(mode),
                on_click: Action::new(Act::PlayMode(mode.clone())),
                ..Default::default()
            }]);
        }
        // Any of them looks like four, from all over the list
        let drawn: Vec<Level> = modes.values().map(|all| shown(all)).filter(|own| !own.picture.is_empty()).collect();
        let mut few: Vec<&Level> = (0..4).filter_map(|own| drawn.get(own * drawn.len() / 4)).collect();
        few.dedup();
        let mut pictures = few.iter().map(|own| own.picture.clone());
        cards.extend(nodes![PaperMediaCard {
            key: "mixed".into(),
            banner: pictures.next().unwrap_or_default(),
            banners: pictures.collect(),
            banner_alt: WORDS.get(&self.lang, "levels.setup.mixedShownBy", &[("maps", &few.iter().map(|own| own.named()).collect::<Vec<_>>().join(", "))]),
            instead: instead("shuffle"),
            title: self.say("levels.setup.mixed"),
            description: self.say("levels.setup.mixedDescription"),
            selected: chosen(""),
            on_click: Action::new(Act::PlayMode(String::new())),
            ..Default::default()
        }]);
        PaperGrid { key: "modes".into(), min: Some(PaperSize::FieldWide), even: true, children: cards, ..Default::default() }.into()
    }
}
