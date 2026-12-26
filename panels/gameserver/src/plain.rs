//! The page with the players of a game that says nothing more of them than who they are.
use paper::{lang::date, *};
use serde_json::Value;

use crate::{
    WORDS,
    games::{self, About, Fact, Gift, Plain},
    roster::{Filter, face, is_on, is_steady},
    window::{Act, Computer, Dialog, Window, icon, row},
    words::{Order, Player, Server, Status, To, Who},
};

pub const FILTERS: [(Filter, &str); 3] = [(Filter::All, "players.all"), (Filter::Online, "players.online"), (Filter::Banned, "players.banned")];
/// What a server is told, and those who were on it.
pub const BANNED: &str = "Banned by the server admin";
pub const KICKED: &str = "Kicked by the server admin";

/// What says who someone is, for other programs.
fn to_copy(text: String) -> PaperFlex {
    let own = PaperText { family: TextFamily::Code, size: Some(2), children: text.clone(), ..Default::default() };
    row(PaperSpacing::Half, nodes![own, PaperCopyButton { text, ..Default::default() }])
}

impl Window {
    pub fn plain_of(server: &Server) -> Option<Plain> {
        let players = Self::game(server)?.runs?.players();
        let own = players.plain()?;
        Some(if players.holds_back(&server.facts).is_some() { Plain { gives: &[] } } else { own })
    }

    pub fn of_players(&self, server: &Server, words: &str) -> String {
        self.of_game(server, words).unwrap_or_else(|| words.into())
    }

    /// What this game says about its players, if anything.
    fn of_game(&self, server: &Server, words: &str) -> Option<String> {
        games::words(&self.lang, "players", &server.game, words, &[])
    }

    /// Why some of their pictures are missing.
    pub fn pictures_lost(&self, id: &str, server: &Server, all: &[Player]) -> Option<Node> {
        Self::plain_of(server)?;
        let lost: Vec<&String> = all.iter().filter_map(|own| own.faceless.as_ref()).collect();
        let why = lost.first()?;
        let (variant, on_click) = (PaperButtonVariant::Warning, Action::new(Act::Do(id.into(), To::AskFaces)));
        let again = PaperButton { variant, on_click, children: nodes![self.say("common.tryAgain")], ..Default::default() };
        let missing = WORDS.get(&self.lang, "players.facesMissing", &[("count", &lost.len())]);
        let why = WORDS.get(&self.lang, "players.facesWhy", &[("error", why)]);
        let words = [why, missing].map(|own| Node::from(PaperFlex { children: nodes![own], ..Default::default() }));
        let children = words.into_iter().chain([again.into()]).collect();
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, align: Align::Start, children, ..Default::default() }];
        let (variant, title) = (Some(PaperRole::Warning), self.say("players.facesLost"));
        Some(PaperQuote { variant, icon: "image".into(), title, children, ..Default::default() }.into())
    }

    fn last_seen(&self, player: &Player, words: &str) -> String {
        match player.seen {
            Some(at) if words.is_empty() => date(at),
            Some(at) => WORDS.get(&self.lang, words, &[("date", &date(at))]),
            None => self.say("players.notSeen"),
        }
    }

    /// Only a running server could ban someone, or let them back in.
    pub fn lacks_server(&self, server: &Server) -> bool {
        server.live.status != Status::Online && Self::game(server).and_then(|game| game.runs).is_some_and(|runs| runs.players().needs_server())
    }

    /// What only their game knows how to say of them.
    fn about(&self, server: &Server, player: &Player) -> Option<About> {
        Self::game(server)?.runs?.players().about(player, &server.live, &self.lang)
    }

    pub fn plain_item(&self, server: &Server, player: &Player, now: &Value) -> (String, Vec<Node>) {
        let playing = || match Self::game(server).and_then(|game| game.runs?.measures()) {
            Some(own) => own.playing(player, now, &self.lang),
            None => self.about(server, player).map_or_else(|| self.of_players(server, "playing"), |own| own.playing),
        };
        let words = if is_on(server, player) { playing() } else { self.last_seen(player, "players.lastSeenAt") };
        let badge = |variant, children| Node::from(PaperBadge { variant, children, ..Default::default() });
        let banned = player.banned.as_ref().map(|_| badge(PaperBadgeVariant::Danger, self.say("players.banned")));
        let gives = Self::plain_of(server).map_or(&[] as &[_], |own| own.gives);
        let marks = Self::game(server).and_then(|own| own.runs).map(|own| own.players().marks()).unwrap_or_default();
        let operator = player.operator && gives.contains(&Gift::Operator);
        (words, banned.into_iter().chain(operator.then(|| badge(marks, self.of_players(server, "admin")))).collect())
    }

    pub fn plain_player(&self, id: &str, computer: &Computer, server: &Server, player: &Player, page: &Plain) -> Node {
        let who = &player.who;
        let kicks = Self::game(server).and_then(|game| game.runs).is_some_and(|runs| runs.players().kicks());
        let (on, able) = (is_on(server, player), computer.away.is_none() && is_steady(server));
        let needs = self.lacks_server(server);
        let does = |order: Order| Action::new(Act::Order(id.into(), order));
        let (words, variant) = match (player.banned.is_some(), on) {
            (true, _) => ("players.banned", PaperBadgeVariant::Danger),
            (_, true) => ("players.online", PaperBadgeVariant::Success),
            _ => ("players.offline", PaperBadgeVariant::Monochrome),
        };
        let status = PaperBadge { variant, children: self.say(words), ..Default::default() };
        let about = self.about(server, player);
        let badges = about.iter().flat_map(|own| &own.badges).map(|own| Node::from(PaperBadge { children: own.clone(), ..Default::default() }));
        let names = nodes![
            PaperText { size: Some(7), weight: Some(700), children: who.name.clone(), ..Default::default() },
            PaperFlex { wrap: true, ..row(PaperSpacing::Onefourth, [status.into()].into_iter().chain(badges).collect()) }
        ];
        let names = PaperFlex { gap: PaperSpacing::Onefourth, share: Some(1), children: names, ..Default::default() };
        let kick = PaperButton {
            key: "kick".into(),
            disabled: !able || !on,
            on_click: does(Order::Kick { who: who.clone(), why: KICKED.into() }),
            children: nodes![self.say("players.kick")],
            ..Default::default()
        };
        let ban = match player.banned {
            Some(_) => PaperButton {
                key: "unban".into(),
                disabled: !able || needs,
                on_click: does(Order::Pardon(who.clone())),
                children: nodes![self.say("players.unban")],
                ..Default::default()
            },
            None => PaperButton {
                key: "ban".into(),
                variant: PaperButtonVariant::Danger,
                disabled: !able || needs,
                on_click: Action::new(Act::Ask(Dialog::Send { server: id.into(), who: who.clone(), ban: true, why: BANNED.into() })),
                children: nodes![icon("block"), self.say("players.ban")],
                ..Default::default()
            },
        };
        let heading =
            |words: &str| PaperText { size: Some(2), weight: Some(700), color: Some(PaperColor::TextSubtle), children: self.say(words), ..Default::default() };
        let gift = |gift: &Gift| {
            let (words, about, checked, order) = match gift {
                Gift::Operator => ("operator", "aboutOperator", player.operator, Order::Operator { who: who.clone(), on: !player.operator }),
                Gift::Allow => {
                    let goes_by_it = server.facts.own.get("whitelist") == Some(&true.into());
                    ("allowed", if goes_by_it { "allowOn" } else { "allowOff" }, player.whitelisted, Order::Allow { who: who.clone(), on: !player.whitelisted })
                }
            };
            let toggle = PaperToggle { key: words.into(), checked, disabled: !able, on_change: does(order), ..Default::default() };
            let (title, description) = (self.of_players(server, words), self.of_players(server, about));
            Node::from(PaperSettingItem { key: words.into(), title, description, children: nodes![toggle], ..Default::default() })
        };
        let mut children = nodes![
            PaperFlex { wrap: true, ..row(PaperSpacing::Full, vec![face(server, player, AvatarSize::Xlarge), names.into()]) },
            PaperSeparator::default(),
            PaperFlex {
                wrap: true,
                ..row(
                    PaperSpacing::Half,
                    match (kicks, player.bot) {
                        (true, true) => nodes![kick],
                        (true, false) => nodes![kick, ban],
                        (false, _) => nodes![ban],
                    }
                )
            }
        ];
        if needs {
            let why = self.of_players(server, "needsServer");
            children.extend(nodes![PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: why, ..Default::default() }]);
        }
        if let Some(About { title, facts, .. }) = about {
            let title = PaperText { size: Some(2), weight: Some(700), color: Some(PaperColor::TextSubtle), children: title, ..Default::default() };
            let tile = |own: Fact| Node::from(PaperStatTile { icon: own.icon.into(), label: own.label, value: own.value, tone: own.tone, meter: None });
            let tiles = PaperGrid { min: Some(PaperSize::Field), children: facts.into_iter().map(tile).collect(), ..Default::default() };
            children.extend(nodes![PaperSeparator::default(), title, tiles]);
        }
        // Some games know a few only by what someone wrote down
        let own = |words: &str| self.of_game(server, words);
        let unknown = if who.id.is_empty() { own("noId") } else { None };
        if let Some(why) = &unknown {
            let why = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: why.clone(), ..Default::default() };
            children.extend(nodes![PaperSeparator::default(), heading("players.permissions"), why]);
        } else if !page.gives.is_empty() && !player.bot {
            let gifts = PaperSettingList { key: format!("rights {}", who.key()), children: page.gives.iter().map(gift).collect() };
            children.extend(nodes![PaperSeparator::default(), heading("players.permissions"), gifts]);
        }
        let mut rows = vec![[self.say("players.lastSeen"), if on { self.say("players.onlineNow") } else { self.last_seen(player, "") }]];
        let measures = Self::game(server).and_then(|game| game.runs?.measures());
        let now = Self::measured(computer, server).and_then(Result::ok).unwrap_or_default();
        rows.extend(measures.iter().flat_map(|own| own.rows(player, &now, &self.lang)));
        if let Some(why) = player.banned.as_ref().filter(|why| !why.is_empty()) {
            rows.push([self.of_players(server, "banReason"), why.clone()]);
        }
        let ids = own("id").map(|label| Node::from(PaperTableRow { label, children: nodes![to_copy(who.id.clone())] }));
        if unknown.is_none() && !player.bot {
            let table = PaperTable { rows, children: ids.into_iter().chain(self.address_of(server, player)).collect() };
            children.extend(nodes![PaperSeparator::default(), heading("players.details"), table]);
        }
        let (gap, padding) = (PaperSpacing::Full, PaperSpacing::Full);
        PaperFlex { key: format!("player {}", who.key()), gap, padding, grow: true, scrollable: true, children, ..Default::default() }.into()
    }

    /// Where they joined from, for games that ban that.
    fn address_of(&self, server: &Server, player: &Player) -> Option<Node> {
        let label = self.of_game(server, "address")?;
        let children = if player.address.is_empty() { nodes![self.say("players.notSeen")] } else { nodes![to_copy(player.address.clone())] };
        Some(PaperTableRow { label, children }.into())
    }

    /// Whether to ban someone, which says what that takes. No reason is asked for.
    pub fn plain_ban_dialog(&self, server: &Server, who: &Who) -> (String, Node) {
        let removal = self.of_game(server, "removal");
        let words = [self.of_players(server, "banNote"), removal.unwrap_or_else(|| self.say("players.removedAtOnce"))].join(" ");
        let title = WORDS.get(&self.lang, "players.banTitle", &[("name", &who.name)]);
        (title, PaperText { preset: PaperTextPreset::Body, children: words, ..Default::default() }.into())
    }

    /// What it says when this couldn't be done about one of them, where that has their name in it.
    pub fn order_failed(&self, server: &Server, order: &Order) -> Option<String> {
        Self::plain_of(server)?;
        let all = |words: &str, who: &Who| Some(WORDS.get(&self.lang, words, &[("name", &who.name)]));
        let own = |words: &str, who: &Who| games::words(&self.lang, "players", &server.game, words, &[("name", &who.name)]);
        match order {
            Order::Kick { who, .. } => all("players.failed.kick", who),
            Order::Ban { who, .. } => all("players.failed.ban", who),
            Order::Pardon(who) => all("players.failed.unban", who),
            Order::Operator { who, on } => own(if *on { "notOperator" } else { "stillOperator" }, who),
            Order::Allow { who, on } => own(if *on { "notAllowed" } else { "stillAllowed" }, who),
            Order::Whitelist(_) | Order::Kill(_) | Order::Forget(_) => None,
        }
    }
}
