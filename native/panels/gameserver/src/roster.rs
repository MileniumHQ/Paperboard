//! What a window shows of a server's players: all of them, and one more closely.
use std::cmp::{Ordering, Reverse};

use paper::{
    lang::{decimal, grouped},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    WORDS, plain,
    window::{Act, Computer, Dialog, Window, icon, row},
    words::{Look, Order, Player, Record, Seen, Server, Status, Vitals, Who},
};

/// How many are in the list. The rest can be searched for.
const MOST: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Filter {
    Online,
    Whitelisted,
    Operators,
    Banned,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    Played,
    Name,
    Deaths,
    Mobs,
    Players,
    Mined,
    Distance,
}

const SORTS: [(Sort, &str); 7] = [
    (Sort::Name, "players.name"),
    (Sort::Played, "players.played"),
    (Sort::Deaths, "players.deaths"),
    (Sort::Mobs, "players.mobs"),
    (Sort::Players, "players.kills"),
    (Sort::Mined, "players.mined"),
    (Sort::Distance, "players.distance"),
];

const FILTERS: [(Filter, &str); 3] = [(Filter::Online, "players.online"), (Filter::Whitelisted, "players.whitelisted"), (Filter::Operators, "players.op")];

/// What a window has chosen among a server's players.
#[derive(Default)]
pub struct Roster {
    pub search: String,
    /// Those who only are one of these aren't in the list.
    pub hidden: Vec<Filter>,
    pub sort: Sort,
    /// The player who's shown, by their key or, before they had one, their name.
    pub open: Option<String>,
    /// They cover the list, where there's no room for both.
    pub covers: bool,
}

impl Roster {
    pub fn is_open(&self, who: &Who) -> bool {
        self.open.as_ref().is_some_and(|open| *open == who.key() || who.is(open))
    }
}

/// How much of it there is, as one value that all sorts by.
fn amount(record: &Record, sort: Sort) -> u64 {
    match sort {
        Sort::Played | Sort::Name => record.played,
        Sort::Deaths => record.deaths,
        Sort::Mobs => record.mobs,
        Sort::Players => record.players,
        Sort::Mined => record.mined,
        Sort::Distance => record.distance,
    }
}

/// The head of a player's figure is cut out sharply, and all other pictures of someone aren't.
pub fn face(server: &Server, player: &Player, size: AvatarSize) -> Node {
    let shape = if Window::plain_of(server).is_some() { AvatarShape::Square } else { AvatarShape::Sharp };
    let (src, alt) = (player.face.clone(), player.who.name.clone());
    let (icon, accent) = match player.faceless {
        Some(_) => ("error", Some(PaperRole::Danger)),
        None => (if player.bot { "smart_toy" } else { "person" }, None),
    };
    PaperAvatar { src, alt, size, shape, fallback_icon: icon.into(), accent, ..Default::default() }.into()
}

pub fn is_on(server: &Server, player: &Player) -> bool {
    // Only those who are on have bots among them
    server.live.status == Status::Online && (player.bot || server.live.players.iter().any(|name| player.who.is(name)))
}

/// Whether its lists can be changed. While it starts or stops, it would write over them.
pub fn is_steady(server: &Server) -> bool {
    matches!(server.live.status, Status::Online | Status::Offline)
}

impl Window {
    /// What this looks at more closely on a server.
    pub fn looks_at(&self, server: &Server, players: Option<&Seen>) -> Vec<Look> {
        let mut looks = vec![Look::Players { server: server.id.clone() }];
        if let Some(Seen::Players { all, .. }) = players
            && let Some(open) = all.iter().find(|player| self.roster.is_open(&player.who) && is_on(server, player))
        {
            looks.push(Look::Player { server: server.id.clone(), name: open.who.name.clone() });
        }
        looks
    }

    /// Such as `12h 5m`.
    fn time(&self, seconds: u64) -> String {
        let (hours, minutes) = (seconds / 3600, seconds / 60 % 60);
        let words = if hours > 0 { "players.hoursMinutes" } else { "players.minutes" };
        WORDS.get(&self.lang, words, &[("hours", &hours), ("minutes", &minutes)])
    }

    fn how_far(&self, meters: u64) -> String {
        if meters < 1000 {
            return format!("{meters} m");
        }
        let tenths = (meters + 50) / 100;
        format!("{}{} km", grouped(&self.lang, tenths / 10), decimal(&self.lang, format!(".{}", tenths % 10)))
    }

    pub fn players_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let look = Look::Players { server: server.id.clone() };
        let able = computer.away.is_none() && is_steady(server);
        let sorts = SORTS.iter().map(|(sort, words)| {
            let value = serde_json::to_value(sort).ok().and_then(|own| own.as_str().map(String::from)).unwrap_or_default();
            Node::from(PaperSelectMenuItem { value, children: self.say(words), ..Default::default() })
        });
        let sort = PaperSelectMenu {
            key: "sort".into(),
            value: serde_json::to_value(self.roster.sort).ok().and_then(|own| own.as_str().map(String::from)).unwrap_or_default(),
            on_value_change: Action::new(Act::Sort),
            children: sorts.collect(),
            ..Default::default()
        };
        let above = nodes![
            PaperFlex { min_width: Some(PaperSize::Field), children: nodes![sort], ..Default::default() },
            PaperButton {
                disabled: !able,
                on_click: Action::new(Act::Ask(Dialog::Allow { server: id.into(), name: String::new(), crosses: false, wrong: false })),
                children: nodes![icon("how_to_reg"), self.say("players.allow")],
                ..Default::default()
            },
        ];
        let above = if Self::plain_of(server).is_some() { Vec::new() } else { above };
        let mut children = nodes![PaperPageHeader { icon: "group".into(), title: self.say("players.title"), children: above, ..Default::default() }];
        children.extend(self.away(computer));
        match computer.seen(&look) {
            Some(Seen::Players { all, trouble, naming }) => {
                let wrong = [("players.unreadable", trouble.as_ref()), ("players.unreadableNames", naming.as_ref().err())];
                children.extend(wrong.into_iter().filter_map(|(words, why)| Some(self.trouble_with(words, why?).into())));
                children.extend(self.pictures_lost(id, server, all));
                children.push(self.beside(id, computer, server, all));
            }
            _ if computer.away.is_some() => {}
            _ => children.push(self.beside(id, computer, server, &[])),
        }
        PaperPage { key: "players".into(), width: PageWidth::Full, fill: PageFill::Always, children }.into()
    }

    /// The list, and beside it whoever is chosen in it.
    fn beside(&self, id: &str, computer: &Computer, server: &Server, all: &[Player]) -> Node {
        let open = all.iter().find(|player| self.roster.is_open(&player.who));
        let shown = match (open, Self::plain_of(server)) {
            (Some(player), Some(page)) => self.plain_player(id, computer, server, player, &page),
            (Some(player), None) => self.player(id, computer, server, player),
            (None, page) => self.nobody(page.map_or_else(|| self.say("players.chooseDescription"), |_| self.of_players(server, "choose"))),
        };
        PaperSplit {
            key: "beside".into(),
            side: nodes![PaperFlex { gap: PaperSpacing::Half, grow: true, children: self.list(computer, server, all, open), ..Default::default() }],
            detail_active: self.roster.covers && open.is_some(),
            detail_title: open.map(|player| player.who.name.clone()).unwrap_or_default(),
            on_detail_close: Action::new(Act::Uncover),
            children: vec![shown],
        }
        .into()
    }

    fn nobody(&self, description: String) -> Node {
        let title = self.say("players.choose");
        let words = PaperEmptyState { icon: "group".into(), title, description, ..Default::default() };
        let padding = PaperSpacing::Full;
        PaperFlex { key: "nobody".into(), grow: true, padding, justify: Justify::Center, children: nodes![words], ..Default::default() }.into()
    }

    fn list(&self, computer: &Computer, server: &Server, all: &[Player], open: Option<&Player>) -> Vec<Node> {
        let is = |player: &Player, filter: Filter| match filter {
            Filter::Online => is_on(server, player),
            Filter::Whitelisted => player.whitelisted,
            Filter::Operators => player.operator,
            Filter::Banned => player.banned.is_some(),
        };
        let is_plain = Self::plain_of(server).is_some();
        let now = Self::measured(computer, server).and_then(Result::ok).unwrap_or_default();
        let filters = if is_plain { &plain::FILTERS[..] } else { &FILTERS };
        let sort = if is_plain { Sort::Name } else { self.roster.sort };
        let chips = filters.iter().map(|&(filter, words)| {
            Node::from(PaperChip {
                selected: !self.roster.hidden.contains(&filter),
                count: Some(all.iter().filter(|player| is(player, filter)).count() as u32),
                on_click: Action::new(Act::Filter(filter)),
                children: self.say(words),
                ..Default::default()
            })
        });
        let search = PaperInput {
            key: "search".into(),
            icon: "search".into(),
            placeholder: self.say("players.search"),
            value: self.roster.search.clone(),
            full_width: true,
            on_input: Action::new(Act::Search),
            ..Default::default()
        };
        let mut side = nodes![search, PaperFlex { wrap: true, ..row(PaperSpacing::Half, chips.collect()) }];

        let wanted = self.roster.search.trim().to_lowercase();
        // Whoever is none of these is always there
        let passes = |player: &Player| {
            let mut own = filters.iter().filter(|(filter, _)| is(player, *filter)).peekable();
            own.peek().is_none() || own.any(|(filter, _)| !self.roster.hidden.contains(filter))
        };
        let mut found: Vec<&Player> = all
            .iter()
            .filter(|player| passes(player) && (player.who.name.to_lowercase().contains(&wanted) || is_plain && player.who.id.to_lowercase().contains(&wanted)))
            .collect();
        if found.is_empty() {
            let words = self.say(if all.is_empty() { "players.none" } else { "players.noMatches" });
            let words = PaperText { size: Some(3), children: words, ..Default::default() };
            let words = PaperFlex { align: Align::Center, padding: PaperSpacing::Full, children: nodes![words], ..Default::default() };
            side.extend(nodes![PaperCard { key: "none".into(), padding: Some(PaperSpacing::None), children: nodes![words], ..Default::default() }]);
            return side;
        }
        found.sort_by(|a, b| {
            let on = |player: &Player| Reverse(is_on(server, player));
            let much = |player: &Player| Reverse(player.record.map(|own| amount(&own, sort)));
            let most = if sort == Sort::Name { Ordering::Equal } else { much(a).cmp(&much(b)) };
            on(a).cmp(&on(b)).then(most).then_with(|| a.who.name.to_lowercase().cmp(&b.who.name.to_lowercase()))
        });
        let mut rows = Vec::new();
        let on = found.iter().filter(|player| is_on(server, player)).count();
        for (words, own) in [("players.nowOnline", &found[..on]), ("players.nowOffline", &found[on..])] {
            if !own.is_empty() {
                rows.extend(nodes![PaperListLabel { children: WORDS.get(&self.lang, words, &[("count", &own.len())]) }]);
                rows.extend(own.iter().take(MOST).map(|player| self.item(server, player, &now)));
            }
            if let Some(more) = own.len().checked_sub(MOST).filter(|more| *more > 0) {
                rows.extend(nodes![PaperListLabel { children: WORDS.get(&self.lang, "players.more", &[("count", &more)]) }]);
            }
        }
        let list = PaperList {
            key: "all".into(),
            value: open.map(|player| player.who.key()).unwrap_or_default(),
            borderless: true,
            full_width: true,
            clear: true,
            scrollable: true,
            flex: true,
            on_value_change: Action::new(Act::Player),
            children: rows,
            ..Default::default()
        };
        side.extend(nodes![PaperCard { key: "all".into(), flex: true, padding: Some(PaperSpacing::None), children: nodes![list], ..Default::default() }]);
        side
    }

    fn mark(&self, words: &str, variant: PaperBadgeVariant) -> Node {
        PaperBadge { variant, children: self.say(words), ..Default::default() }.into()
    }

    fn item(&self, server: &Server, player: &Player, now: &Value) -> Node {
        let on = is_on(server, player);
        let is_plain = Self::plain_of(server).is_some();
        let description = match (&player.record, on) {
            (Some(record), true) => WORDS.get(&self.lang, "players.playingFor", &[("time", &self.time(record.played))]),
            (Some(record), false) => WORDS.get(&self.lang, "players.playedFor", &[("time", &self.time(record.played))]),
            (None, true) => self.say("players.playing"),
            (None, false) => self.say("players.notSeen"),
        };
        let mut actions = Vec::new();
        actions.extend(player.operator.then(|| self.mark("players.op", PaperBadgeVariant::Primary)));
        actions.extend(player.whitelisted.then(|| self.mark("players.wl", PaperBadgeVariant::Monochrome)));
        actions.extend(player.banned.is_some().then(|| self.mark("players.banned", PaperBadgeVariant::Danger)));
        let (description, mut actions) = if is_plain { self.plain_item(server, player, now) } else { (description, actions) };
        let color = match (player.banned.is_some(), on) {
            (true, _) => PaperColor::Danger,
            (_, true) => PaperColor::Success,
            _ => PaperColor::BorderEmphasis,
        };
        actions.extend(nodes![PaperSwatch { color, size: AvatarSize::Small, ..Default::default() }]);
        PaperListItem {
            value: player.who.key(),
            front: vec![face(server, player, AvatarSize::Medium)],
            description,
            truncate: true,
            children: player.who.name.clone(),
            actions: nodes![row(PaperSpacing::Onefourth, actions)],
            ..Default::default()
        }
        .into()
    }

    fn player(&self, id: &str, computer: &Computer, server: &Server, player: &Player) -> Node {
        let away = computer.away.is_some();
        let (on, runs) = (is_on(server, player), server.live.status == Status::Online);
        let who = &player.who;
        let does = |order: Order| Action::new(Act::Order(id.into(), order));
        let mut badges = vec![match (player.banned.is_some(), on) {
            (true, _) => self.mark("players.banned", PaperBadgeVariant::Danger),
            (_, true) => self.mark("players.online", PaperBadgeVariant::Success),
            _ => self.mark("players.offline", PaperBadgeVariant::Monochrome),
        }];
        badges.extend(player.operator.then(|| self.mark("players.op", PaperBadgeVariant::Primary)));
        badges.extend(player.whitelisted.then(|| self.mark("players.whitelisted", PaperBadgeVariant::Monochrome)));
        if player.crosses {
            badges.extend(nodes![PaperBadge { variant: PaperBadgeVariant::Monochrome, children: "Bedrock".into(), ..Default::default() }]);
        }
        let mut words = nodes![
            PaperText { size: Some(7), weight: Some(700), children: who.name.clone(), ..Default::default() },
            PaperFlex { wrap: true, ..row(PaperSpacing::Onefourth, badges) }
        ];
        if let Some(why) = player.banned.as_ref().filter(|why| !why.is_empty()) {
            words.push(self.quiet_text(WORDS.get(&self.lang, "players.bannedFor", &[("reason", why)])));
        }
        if !who.id.is_empty() {
            let own = PaperText {
                family: TextFamily::Code,
                size: Some(1),
                color: Some(PaperColor::TextFaint),
                truncate: true,
                children: who.id.clone(),
                ..Default::default()
            };
            words.extend(nodes![row(PaperSpacing::Half, nodes![own, PaperCopyButton { text: who.id.clone(), ..Default::default() }])]);
        }
        let words = PaperFlex { gap: PaperSpacing::Onefourth, share: Some(1), children: words, ..Default::default() };

        let button = |symbol: &str, words: &str, variant, disabled: bool, on_click| {
            let children = nodes![icon(symbol), self.say(words)];
            Node::from(PaperButton { variant, disabled: away || disabled, on_click, children, ..Default::default() })
        };
        let ask = |ban| Action::new(Act::Ask(Dialog::Send { server: id.into(), who: who.clone(), ban, why: String::new() }));
        let (plain, danger) = (PaperButtonVariant::Primary, PaperButtonVariant::Danger);
        let ban = match player.banned {
            Some(_) => {
                let (on_click, children) = (does(Order::Pardon(who.clone())), nodes![self.say("players.pardon")]);
                PaperButton { disabled: away || !runs, on_click, children, ..Default::default() }.into()
            }
            None => button("block", "players.ban", danger, !runs, ask(true)),
        };
        let buttons =
            vec![button("logout", "players.kick", plain, !on, ask(false)), ban, button("bolt", "players.kill", plain, !on, does(Order::Kill(who.clone())))];

        let heading = |words: &str, color| {
            Node::from(PaperText { size: Some(2), weight: Some(700), color: Some(color), children: self.say(words), ..Default::default() })
        };
        let able = !away && is_steady(server);
        let setting = |words: &str, about: &str, checked, order| {
            let toggle = PaperToggle { key: words.into(), checked, disabled: !able, on_change: does(order), ..Default::default() };
            let (title, description) = (self.say(words), self.say(about));
            Node::from(PaperSettingItem { key: words.into(), title, description, children: nodes![toggle], ..Default::default() })
        };
        let about_operator = if player.crosses { "players.aboutOperatorBedrock" } else { "players.aboutOperator" };
        let rights = PaperSettingList {
            key: format!("rights {}", who.key()),
            children: vec![
                setting("players.operator", about_operator, player.operator, Order::Operator { who: who.clone(), on: !player.operator }),
                setting("players.whitelisted", "players.aboutWhitelisted", player.whitelisted, Order::Allow { who: who.clone(), on: !player.whitelisted }),
            ],
        };
        let forget = nodes![
            PaperText { size: Some(3), weight: Some(600), children: self.say("players.forget"), ..Default::default() },
            self.quiet_text(self.say("players.aboutForget"))
        ];
        let forget = nodes![
            PaperFlex { gap: PaperSpacing::Onefourth, children: forget, ..Default::default() },
            button("delete", "common.delete", danger, false, Action::new(Act::Ask(Dialog::Forget { server: id.into(), who: who.clone() })))
        ];
        let forget = PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::Full, forget) };
        let quiet = PaperColor::TextSubtle;
        let mut children = nodes![PaperFlex { wrap: true, ..row(PaperSpacing::Full, vec![face(server, player, AvatarSize::Xlarge), words.into()]) }];
        children.extend(player.faceless.as_ref().map(|why| {
            let why = WORDS.get(&self.lang, "players.headUnknown", &[("player", &who.name), ("reason", why)]);
            Node::from(self.trouble_with("players.headFailed", &why))
        }));
        children.extend(nodes![
            PaperSeparator::default(),
            PaperFlex { wrap: true, ..row(PaperSpacing::Half, buttons) },
            PaperSeparator::default(),
            heading("players.now", quiet),
            self.told(computer, server, player),
            PaperSeparator::default(),
            heading("players.permissions", quiet),
            rights,
            PaperSeparator::default(),
            heading("players.danger", PaperColor::DangerInk),
            PaperCard { accent: Some(PaperRole::Danger), padding: Some(PaperSpacing::Full), children: nodes![forget], ..Default::default() }
        ]);
        let (gap, padding) = (PaperSpacing::Full, PaperSpacing::Full);
        PaperFlex { key: format!("player {}", who.key()), gap, padding, grow: true, scrollable: true, children, ..Default::default() }.into()
    }

    /// How they are now, and what they did so far.
    fn told(&self, computer: &Computer, server: &Server, player: &Player) -> Node {
        let seen = computer.seen(&Look::Player { server: server.id.clone(), name: player.who.name.clone() });
        let now = if let Some(Seen::Player(own)) = seen.filter(|_| is_on(server, player)) { *own } else { Vitals::default() };
        let nothing = || "–".to_string();
        let tile = |symbol: &str, words: &str, tone, value: Option<String>, meter| {
            Node::from(PaperStatTile { icon: symbol.into(), label: self.say(words), value: value.unwrap_or_else(nothing), tone, meter })
        };
        let meter = |share: Option<f32>, variant| share.map(|share| PaperProgress { value: Some((share * 100.).clamp(0., 100.)), variant });
        // As its hearts do, the game says 19.6 is 20
        let health = now.health.map(f32::ceil);
        let level = now.level.map(|level| WORDS.get(&self.lang, "players.level", &[("level", &level)]));
        let (danger, warning) = (Some(PaperRole::Danger), Some(PaperRole::Warning));
        let record = |sort| player.record.as_ref().map(|own| amount(own, sort));
        let done = |symbol: &str, words: &str, value| tile(symbol, words, None, value, None);
        let children = vec![
            tile("favorite", "players.health", danger, health.map(|own| own.to_string()), meter(health.map(|own| own / 20.), danger)),
            tile("restaurant", "players.food", warning, now.food.map(|own| own.round().to_string()), meter(now.food.map(|own| own / 20.), warning)),
            tile("bolt", "players.experience", Some(PaperRole::Success), level, meter(now.progress, None)),
            done("skull", "players.deaths", record(Sort::Deaths).map(|own| own.to_string())),
            done("swords", "players.mobs", record(Sort::Mobs).map(|own| own.to_string())),
            done("military_tech", "players.kills", record(Sort::Players).map(|own| own.to_string())),
            done("route", "players.distance", record(Sort::Distance).map(|own| self.how_far(own))),
            done("diamond", "players.mined", record(Sort::Mined).map(|own| grouped(&self.lang, own))),
            done("schedule", "players.allTime", Some(record(Sort::Played).map_or_else(|| self.say("players.unknown"), |own| self.time(own)))),
        ];
        PaperGrid { min: Some(PaperSize::Field), children, ..Default::default() }.into()
    }
}
