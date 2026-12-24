//! What a window shows of a server's players: all of them, and one more closely.
use std::cmp::{Ordering, Reverse};

use paper::{lang::decimal, *};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    window::{Act, Computer, Dialog, Window, icon, row},
    words::{Look, Order, Player, Record, Seen, Server, Status, Vitals, Who},
};

/// How many are in the list. The rest can be searched for.
const MOST: usize = 200;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub enum Filter {
    #[default]
    All,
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
    (Sort::Played, "players.played"),
    (Sort::Name, "players.name"),
    (Sort::Deaths, "players.deaths"),
    (Sort::Mobs, "players.mobs"),
    (Sort::Players, "players.kills"),
    (Sort::Mined, "players.mined"),
    (Sort::Distance, "players.distance"),
];

/// What a window has chosen among a server's players.
#[derive(Default)]
pub struct Roster {
    pub search: String,
    pub filter: Filter,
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

fn is_on(server: &Server, player: &Player) -> bool {
    server.live.status == Status::Online && server.live.players.iter().any(|name| player.who.is(name))
}

/// Whether something can be done about its players. While it starts or stops, it would write over it.
fn is_steady(server: &Server) -> bool {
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
        match hours {
            0 => WORDS.get(&self.lang, "uptime.minutes", &[("count", &minutes)]),
            _ => WORDS.get(&self.lang, "uptime.hours", &[("hours", &self.number(hours)), ("minutes", &format!("{minutes:02}"))]),
        }
    }

    /// With something between its thousands.
    fn number(&self, number: u64) -> String {
        let digits = number.to_string();
        let mut out = String::new();
        for (place, digit) in digits.chars().enumerate() {
            if place > 0 && (digits.len() - place).is_multiple_of(3) {
                out.push(if self.lang.starts_with("fr") { '\u{a0}' } else { ',' });
            }
            out.push(digit);
        }
        out
    }

    fn how_far(&self, meters: u64) -> String {
        match meters {
            0..1000 => format!("{meters} m"),
            1000..100_000 => {
                format!("{} km", decimal(&self.lang, format!("{:.1}", meters as f64 / 1000.)))
            }
            _ => format!("{} km", self.number(meters / 1000)),
        }
    }

    fn told(&self, record: &Record, sort: Sort) -> String {
        match sort {
            Sort::Played | Sort::Name => self.time(record.played),
            Sort::Distance => self.how_far(record.distance),
            sort => self.number(amount(record, sort)),
        }
    }

    pub fn players_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let look = Look::Players { server: server.id.clone() };
        let able = computer.away.is_none() && is_steady(server);
        let sorts = SORTS.iter().map(|(sort, words)| {
            let value = serde_json::to_value(sort).ok().and_then(|own| own.as_str().map(String::from)).unwrap_or_default();
            Node::from(PaperSelectMenuItem { value, children: self.say(words), ..Default::default() })
        });
        let above = nodes![
            PaperSelectMenu {
                key: "sort".into(),
                value: serde_json::to_value(self.roster.sort).ok().and_then(|own| own.as_str().map(String::from)).unwrap_or_default(),
                on_value_change: Action::new(Act::Sort),
                children: sorts.collect(),
                ..Default::default()
            },
            PaperButton {
                disabled: !able,
                on_click: Action::new(Act::Ask(Dialog::Allow { server: id.into(), name: String::new() })),
                children: nodes![icon("person_add"), self.say("players.allow")],
                ..Default::default()
            },
        ];
        let mut children = nodes![PaperPageHeader { icon: "group".into(), title: self.say("players.title"), children: above, ..Default::default() }];
        children.extend(self.away(computer));
        match computer.seen(&look) {
            Some(Seen::Players { all, trouble }) => {
                if let Some(trouble) = trouble {
                    children.extend(nodes![PaperQuote {
                        variant: Some(PaperRole::Danger),
                        icon: "error".into(),
                        title: self.say("players.unreadable"),
                        children: nodes![trouble.as_str()]
                    }]);
                }
                if !all.is_empty() {
                    children.push(self.beside(id, computer, server, all));
                } else if trouble.is_none() {
                    children.push(self.nobody("players.none", "players.noneDescription"));
                }
            }
            _ if computer.away.is_some() => {}
            _ => children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]),
        }
        PaperFlex { key: "players".into(), gap: PaperSpacing::Full, padding: PaperSpacing::Full, grow: true, children, ..Default::default() }.into()
    }

    /// The list, and beside it whoever is chosen in it.
    fn beside(&self, id: &str, computer: &Computer, server: &Server, all: &[Player]) -> Node {
        let open = all.iter().find(|player| self.roster.is_open(&player.who));
        let shown = match open {
            Some(player) => self.player(id, computer, server, player),
            None => self.nobody("players.choose", "players.chooseDescription"),
        };
        PaperSplit {
            key: "beside".into(),
            side: nodes![PaperFlex { gap: PaperSpacing::Half, grow: true, children: self.list(server, all, open), ..Default::default() }],
            detail_active: self.roster.covers && open.is_some(),
            detail_title: open.map(|player| player.who.name.clone()).unwrap_or_default(),
            on_detail_close: Action::new(Act::Uncover),
            children: vec![shown],
        }
        .into()
    }

    fn nobody(&self, title: &str, description: &str) -> Node {
        let words = PaperEmptyState { icon: "group".into(), title: self.say(title), description: self.say(description), ..Default::default() };
        PaperFlex { key: "nobody".into(), grow: true, justify: Justify::Center, children: nodes![words], ..Default::default() }.into()
    }

    fn list(&self, server: &Server, all: &[Player], open: Option<&Player>) -> Vec<Node> {
        let passes = |player: &Player, filter: Filter| match filter {
            Filter::All => true,
            Filter::Online => is_on(server, player),
            Filter::Whitelisted => player.whitelisted,
            Filter::Operators => player.operator,
            Filter::Banned => player.banned.is_some(),
        };
        let filters = [
            (Filter::All, "players.all"),
            (Filter::Online, "players.online"),
            (Filter::Whitelisted, "players.whitelisted"),
            (Filter::Operators, "players.operators"),
            (Filter::Banned, "players.banned"),
        ];
        let chips = filters.into_iter().filter_map(|(filter, words)| {
            let count = all.iter().filter(|player| passes(player, filter)).count() as u32;
            // One that nobody passes says nothing, unless it's in use
            let chip = PaperChip {
                selected: self.roster.filter == filter,
                count: Some(count),
                on_click: Action::new(Act::Filter(filter)),
                children: self.say(words),
                ..Default::default()
            };
            (count > 0 || filter == Filter::All || self.roster.filter == filter).then(|| Node::from(chip))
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
        let mut side = nodes![search, PaperFlex { wrap: true, ..row(PaperSpacing::Onefourth, chips.collect()) }];

        let wanted = self.roster.search.trim().to_lowercase();
        let mut found: Vec<&Player> =
            all.iter().filter(|player| passes(player, self.roster.filter) && player.who.name.to_lowercase().contains(&wanted)).collect();
        found.sort_by(|a, b| {
            let on = |player: &Player| Reverse(is_on(server, player));
            let much = |player: &Player| Reverse(player.record.map(|own| amount(&own, self.roster.sort)));
            let most = if self.roster.sort == Sort::Name { Ordering::Equal } else { much(a).cmp(&much(b)) };
            on(a).cmp(&on(b)).then(most).then_with(|| a.who.name.to_lowercase().cmp(&b.who.name.to_lowercase()))
        });
        if found.is_empty() {
            let words = PaperText { color: Some(PaperColor::TextSubtle), align: Align::Center, children: self.say("players.noMatches"), ..Default::default() };
            side.extend(nodes![PaperCard { children: nodes![words], ..Default::default() }]);
            return side;
        }
        let mut rows = Vec::new();
        let on = found.iter().filter(|player| is_on(server, player)).count();
        for (words, own) in [("players.nowOnline", &found[..on]), ("players.nowOffline", &found[on..])] {
            if !own.is_empty() {
                rows.extend(nodes![PaperListLabel { children: WORDS.get(&self.lang, words, &[("count", &own.len())]) }]);
                rows.extend(own.iter().take(MOST).map(|player| self.item(server, player)));
            }
            if let Some(more) = own.len().checked_sub(MOST).filter(|more| *more > 0) {
                rows.extend(nodes![PaperListLabel { children: WORDS.get(&self.lang, "players.more", &[("count", &more)]) }]);
            }
        }
        let list = PaperList {
            key: "all".into(),
            variant: ListVariant::Menu,
            value: open.map(|player| player.who.key()).unwrap_or_default(),
            borderless: true,
            full_width: true,
            scrollable: true,
            flex: true,
            on_value_change: Action::new(Act::Player),
            children: rows,
            ..Default::default()
        };
        side.extend(nodes![PaperCard { key: "all".into(), flex: true, padding: Some(PaperSpacing::None), children: nodes![list], ..Default::default() }]);
        side
    }

    fn face(player: &Player, size: AvatarSize) -> Node {
        PaperAvatar { src: player.face.clone(), size, shape: AvatarShape::Square, fallback_icon: "person".into(), ..Default::default() }.into()
    }

    fn item(&self, server: &Server, player: &Player) -> Node {
        let on = is_on(server, player);
        let sort = self.roster.sort;
        let description = match (&player.record, on) {
            (Some(record), _) if !matches!(sort, Sort::Played | Sort::Name) => self.told(record, sort),
            (Some(record), true) => WORDS.get(&self.lang, "players.playingFor", &[("time", &self.time(record.played))]),
            (Some(record), false) => WORDS.get(&self.lang, "players.playedFor", &[("time", &self.time(record.played))]),
            (None, true) => self.say("players.playing"),
            (None, false) => self.say("players.notSeen"),
        };
        let badge = |words: &str, variant| Node::from(PaperBadge { variant, children: self.say(words), ..Default::default() });
        let mut actions = Vec::new();
        if player.banned.is_some() {
            actions.push(badge("players.banned", PaperBadgeVariant::Danger));
        } else {
            actions.extend(player.operator.then(|| badge("players.op", PaperBadgeVariant::Primary)));
        }
        PaperListItem {
            value: player.who.key(),
            front: vec![Self::face(player, AvatarSize::Medium)],
            description,
            status: on.then_some(PaperRole::Success),
            children: player.who.name.clone(),
            actions,
            ..Default::default()
        }
        .into()
    }

    fn player(&self, id: &str, computer: &Computer, server: &Server, player: &Player) -> Node {
        let (on, runs) = (is_on(server, player), server.live.status == Status::Online);
        let able = computer.away.is_none() && is_steady(server);
        let who = &player.who;
        let does = |order: Order| Action::new(Act::Order(id.into(), order));
        let badge = |words: &str, variant| Node::from(PaperBadge { variant, children: self.say(words), ..Default::default() });
        let mut badges = vec![if on { badge("players.online", PaperBadgeVariant::Success) } else { badge("players.offline", PaperBadgeVariant::Monochrome) }];
        badges.extend(player.banned.is_some().then(|| badge("players.banned", PaperBadgeVariant::Danger)));
        badges.extend(player.operator.then(|| badge("players.operator", PaperBadgeVariant::Primary)));
        badges.extend(player.whitelisted.then(|| badge("players.whitelisted", PaperBadgeVariant::Monochrome)));
        let mut words = nodes![
            PaperText { size: Some(6), weight: Some(700), children: who.name.clone(), ..Default::default() },
            PaperFlex { wrap: true, ..row(PaperSpacing::None, badges) }
        ];
        if let Some(why) = player.banned.as_ref().filter(|why| !why.is_empty()) {
            let why = WORDS.get(&self.lang, "players.bannedFor", &[("reason", why)]);
            words.extend(nodes![PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: why, ..Default::default() }]);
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
            words.extend(nodes![row(PaperSpacing::Onefourth, nodes![own, PaperCopyButton { text: who.id.clone(), title: self.say("players.copyId") }])]);
        }
        let words = PaperFlex { gap: PaperSpacing::Onefourth, grow: true, children: words, ..Default::default() };

        let button = |symbol: &str, words: &str, variant, disabled: bool, on_click| {
            Node::from(PaperButton {
                size: ControlSize::Small,
                variant,
                disabled: !able || disabled,
                on_click,
                children: nodes![icon(symbol), self.say(words)],
                ..Default::default()
            })
        };
        let (server_id, named) = (id.to_string(), who.clone());
        let ask = |ban| Action::new(Act::Ask(Dialog::Send { server: server_id.clone(), who: named.clone(), ban, why: String::new() }));
        let ban = match player.banned {
            Some(_) => button("undo", "players.pardon", PaperButtonVariant::Primary, false, does(Order::Pardon(who.clone()))),
            None => button("block", "players.ban", PaperButtonVariant::Danger, false, ask(true)),
        };
        let buttons = vec![
            button("logout", "players.kick", PaperButtonVariant::Outline, !on, ask(false)),
            button("bolt", "players.kill", PaperButtonVariant::Outline, !on, does(Order::Kill(who.clone()))),
            ban,
        ];

        let heading = |words: &str| Node::from(PaperText { preset: PaperTextPreset::Heading, children: self.say(words), ..Default::default() });
        let setting = |words: &str, about: &str, checked, order| {
            let toggle = PaperToggle { key: words.into(), checked, disabled: !able, title: self.say(words), on_change: does(order) };
            Node::from(PaperListItem {
                value: words.into(),
                children: self.say(words),
                description: self.say(about),
                actions: nodes![toggle],
                ..Default::default()
            })
        };
        let rights = PaperList {
            standalone: true,
            children: vec![
                setting("players.operator", "players.aboutOperator", player.operator, Order::Operator { who: who.clone(), on: !player.operator }),
                setting("players.whitelisted", "players.aboutWhitelisted", player.whitelisted, Order::Allow { who: who.clone(), on: !player.whitelisted }),
            ],
            ..Default::default()
        };
        let forget = PaperListItem {
            value: "forget".into(),
            children: self.say("players.forget"),
            description: self.say("players.aboutForget"),
            actions: vec![button(
                "delete",
                "common.delete",
                PaperButtonVariant::Danger,
                who.id.is_empty() && !runs,
                Action::new(Act::Ask(Dialog::Forget { server: id.into(), who: who.clone() })),
            )],
            ..Default::default()
        };
        let mut children = nodes![
            row(PaperSpacing::Full, vec![Self::face(player, AvatarSize::Xlarge), words.into()]),
            PaperFlex { wrap: true, ..row(PaperSpacing::Half, buttons) },
        ];
        if on {
            let vitals = computer.seen(&Look::Player { server: server.id.clone(), name: who.name.clone() });
            let vitals = if let Some(Seen::Player(vitals)) = vitals { *vitals } else { Vitals::default() };
            children.extend([heading("players.now"), self.vitals(&vitals)]);
        }
        if let Some(record) = &player.record {
            children.extend([heading("players.record"), self.record(record)]);
        }
        children.extend(nodes![heading("players.permissions"), rights, PaperList { standalone: true, children: nodes![forget], ..Default::default() }]);
        PaperFlex { key: format!("player {}", who.key()), gap: PaperSpacing::Full, grow: true, scrollable: true, children, ..Default::default() }.into()
    }

    fn vitals(&self, vitals: &Vitals) -> Node {
        let tile = |symbol: &str, words: &str, tone, value: Option<String>, share: Option<f32>| {
            let meter = share.map(|share| PaperProgress { value: Some((share * 100.).clamp(0., 100.)), variant: Some(tone) });
            let value = value.unwrap_or_else(|| "–".into());
            Node::from(PaperStatTile { icon: symbol.into(), label: self.say(words), value, tone: Some(tone), meter })
        };
        let level = vitals.level.map(|level| WORDS.get(&self.lang, "players.level", &[("level", &level)]));
        // As its hearts do, the game says 19.6 is 20
        let health = vitals.health.map(f32::ceil);
        self.tiles(vec![
            tile("favorite", "players.health", PaperRole::Danger, health.map(|own| own.to_string()), health.map(|own| own / 20.)),
            tile("restaurant", "players.food", PaperRole::Warning, vitals.food.map(|own| own.to_string()), vitals.food.map(|own| own / 20.)),
            tile("bolt", "players.experience", PaperRole::Success, level, vitals.progress),
        ])
    }

    fn record(&self, record: &Record) -> Node {
        let tile = |symbol: &str, sort: Sort, words: &str| {
            Node::from(PaperStatTile { icon: symbol.into(), label: self.say(words), value: self.told(record, sort), ..Default::default() })
        };
        self.tiles(vec![
            tile("schedule", Sort::Played, "players.played"),
            tile("skull", Sort::Deaths, "players.deaths"),
            tile("swords", Sort::Mobs, "players.mobs"),
            tile("military_tech", Sort::Players, "players.kills"),
            tile("route", Sort::Distance, "players.distance"),
            tile("diamond", Sort::Mined, "players.mined"),
        ])
    }

    fn tiles(&self, children: Vec<Node>) -> Node {
        PaperGrid { min: Some(PaperSize::Field), children, ..Default::default() }.into()
    }
}
