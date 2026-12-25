//! What a window shows of a server's world from above.
use std::collections::BTreeMap;

use paper::{everywhere::key, *};

use crate::{
    games::Maps,
    server::MAP,
    window::{Act, Computer, Window},
    words::{Look, Seen, Server, Spot, To},
};

/// What someone looks at there.
#[derive(Default)]
pub struct Looking {
    /// The part of the world. None is the first there is.
    land: String,
    /// Who was gone to last.
    player: String,
    goes: MapPlace,
    /// It was read why there's so little of it.
    pub explained: bool,
}

impl Window {
    pub fn map_of(server: &Server) -> Option<&'static dyn Maps> {
        Self::game(server)?.runs?.map(&server.facts.version)
    }

    /// Those who are known have a face, and can be on it.
    pub fn looks_at_map(server: &Server) -> Vec<Look> {
        let server = &server.id;
        vec![Look::Map { server: server.clone() }, Look::Places { server: server.clone() }, Look::Players { server: server.clone() }]
    }

    fn places<'a>(computer: &'a Computer, server: &Server) -> &'a [Spot] {
        match computer.seen(&Look::Places { server: server.id.clone() }) {
            Some(Seen::Places(all)) => all,
            _ => &[],
        }
    }

    pub fn show_land(&mut self, land: String) {
        self.map.land = land;
    }

    /// Goes to this player, when it's known where they are.
    pub fn go_to_player(&mut self, computers: &[Computer], name: String) {
        if let Some((computer, server)) = self.shown(computers)
            && let Some(Seen::Map { lands, .. }) = computer.seen(&Look::Map { server: server.id.clone() })
            && let Some(spot) = Self::places(computer, server).iter().find(|own| own.name == name)
            && lands.iter().any(|own| own.id == spot.land)
        {
            self.map.land.clone_from(&spot.land);
            self.map.goes = MapPlace { number: self.map.goes.number + 1, x: spot.x, y: spot.y };
        }
        self.map.player = name;
    }

    pub fn map_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let seen = match computer.seen(&Look::Map { server: server.id.clone() }) {
            Some(Seen::Map { side, lands, trouble }) => Some((*side, lands.as_slice(), trouble.as_deref())),
            _ => None,
        };
        let (side, lands, trouble) = seen.unwrap_or_default();
        let known = match computer.seen(&Look::Players { server: server.id.clone() }) {
            Some(Seen::Players { all, .. }) => Some(all.as_slice()),
            _ => None,
        };
        let played = known.unwrap_or_default().iter().filter(|own| own.record.is_some()).map(|own| &own.who.name);
        let names: BTreeMap<String, &String> = played.chain(&server.live.players).map(|own| (own.to_lowercase(), own)).collect();

        let mut tools = Vec::new();
        let mut choice = |menu: PaperSelectMenu| {
            tools.extend(nodes![PaperFlex { key: menu.key.clone(), min_width: Some(PaperSize::Field), children: nodes![menu], ..Default::default() }]);
        };
        let item = |value: &str, words: String| Node::from(PaperSelectMenuItem { value: value.into(), children: words, ..Default::default() });
        let land = lands.iter().find(|own| own.id == self.map.land).or(lands.first());
        if let Some(land) = land.filter(|_| lands.len() > 1) {
            choice(PaperSelectMenu {
                key: "land".into(),
                value: land.id.clone(),
                on_value_change: Action::new(Act::Land),
                children: lands.iter().map(|own| item(&own.id, self.say(&format!("map.lands.{}", own.id)))).collect(),
                ..Default::default()
            });
        }
        if !names.is_empty() {
            choice(PaperSelectMenu {
                key: "player".into(),
                value: self.map.player.clone(),
                on_value_change: Action::new(Act::GoToPlayer),
                children: names.values().map(|own| item(own, (*own).clone())).collect(),
                ..Default::default()
            });
        }

        let (mut notes, mut empty) = (Vec::new(), Vec::new());
        let missing = PaperText { size: Some(3), color: Some(PaperColor::TextSubtle), children: self.say("map.noTerrain"), ..Default::default() };
        let trouble = trouble.map(|why| PaperError {
            fill: land.is_none(),
            action: self.say("common.tryAgain"),
            on_action: Action::new(Act::Do(id.into(), To::Survey)),
            ..self.trouble_with("map.unreadable", why)
        });
        let away = self.away(computer);
        match land {
            Some(_) => {
                notes.extend(away.into_iter().chain(trouble.map(Node::from)));
                if known.is_some() && names.is_empty() && !self.map.explained {
                    notes.extend(nodes![PaperQuote {
                        variant: Some(PaperRole::Primary),
                        icon: "explore".into(),
                        title: self.say("map.unexploredTitle"),
                        on_dismiss: Action::new(Act::Dismiss),
                        children: nodes![self.say("map.unexplored")],
                    }]);
                }
            }
            None => empty.extend(away.or(trouble.map(Node::from)).or(seen.map(|_| missing.into()))),
        }
        let marker = |own: &Spot| {
            let face = known.unwrap_or_default().iter().find(|player| player.who.is(&own.name)).map(|player| player.face.clone());
            MapMarker { name: own.name.clone(), x: own.x, y: own.y, src: face.unwrap_or_default() }
        };
        PaperMap {
            key: format!("map {id}"),
            file: land.map(|own| key(&computer.info.id, &format!("{MAP}/{}/{}", server.id, own.id))).unwrap_or_default(),
            side,
            tiles: land.map(|own| own.tiles.clone()).unwrap_or_default(),
            whole: land.map(|own| own.whole).unwrap_or_default(),
            goes: (self.map.goes.number > 0).then(|| self.map.goes.clone()),
            markers: land.map(|land| Self::places(computer, server).iter().filter(|own| own.land == land.id).map(marker).collect()).unwrap_or_default(),
            axes: ["X".into(), "Z".into()],
            tools,
            notes,
            empty,
        }
        .into()
    }
}
