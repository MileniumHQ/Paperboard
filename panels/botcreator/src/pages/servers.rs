//! The servers that a Discord bot is in, and what's in one of them.
use botcreator::WORDS;
use paper::{lang::date_only, *};

use crate::{
    window::{Act, Computer, Window, column, icon, overview, row, text},
    words::{Channel, Look, Member, Members, Overview, Role, Seen, ServerPage, Shown, Standing},
};

/// What someone does in a bot's servers.
#[derive(Default)]
pub struct Visit {
    /// The server that's open.
    pub server: Option<String>,
    pub seek: String,
    /// What was looked for, and which time that was.
    searched: Option<(String, u32)>,
    /// Who was found last. They stay until others are.
    found: Option<Vec<Member>>,
    pub channel: String,
    pub message: String,
    /// It was to be sent, and there's none.
    pub missing: bool,
    pub sending: bool,
}

impl Visit {
    pub fn open(&mut self, server: String) {
        *self = Self { server: Some(server), ..Default::default() };
    }

    pub fn search(&mut self) {
        let time = self.searched.take().map_or(0, |(_, time)| time + 1);
        self.searched = Some((self.seek.clone(), time));
    }

    fn members(&self, bot: &str) -> Option<Look> {
        let (server, (name, time)) = (self.server.clone()?, self.searched.clone()?);
        Some(Look::Members { bot: bot.into(), server, name, time })
    }

    pub fn looks(&self, bot: &str) -> impl Iterator<Item = Look> {
        self.server.iter().map(|server| Look::Server { bot: bot.into(), server: server.clone() }).chain(self.members(bot))
    }

    /// Closes a server that the bot isn't in anymore, and keeps who was found.
    pub fn follow(&mut self, computer: &Computer, bot: &Shown, own: &Overview) {
        if self.server.as_ref().is_some_and(|open| own.places.iter().all(|place| place.id != *open)) {
            *self = Self::default();
        }
        if let Some(Seen::Members(Members { found: Some(found), .. })) = self.members(&bot.id).and_then(|look| computer.seen(&look)) {
            self.found = Some(found.clone());
        }
    }

    /// Where a message goes: the first channel for them until another one is picked.
    pub fn sends_to<'a>(&self, page: &'a ServerPage) -> Option<&'a Channel> {
        let picked = page.channels.iter().find(|own| own.id == self.channel && takes_messages(own));
        picked.or_else(|| page.channels.iter().find(|own| takes_messages(own)))
    }
}

fn takes_messages(channel: &Channel) -> bool {
    matches!(channel.kind.as_str(), "text" | "announcement")
}

fn symbol_of(kind: &str) -> &'static str {
    match kind {
        "text" => "tag",
        "voice" => "volume_up",
        "announcement" => "campaign",
        "stage" => "mic",
        "forum" => "forum",
        "media" => "perm_media",
        _ => "drafts",
    }
}

pub fn server_page<'a>(computer: &'a Computer, bot: &Shown, server: &str) -> Option<&'a ServerPage> {
    let look = Look::Server { bot: bot.id.clone(), server: server.into() };
    if let Some(Seen::Server(own)) = computer.seen(&look) { Some(own) } else { None }
}

impl Window {
    fn count(&self, words: &str, count: impl std::fmt::Display) -> String {
        WORDS.get(&self.lang, &format!("servers.{words}"), &[("count", &count)])
    }

    pub(crate) fn servers(&self, computer: &Computer, bot: &Shown) -> Node {
        let known = overview(computer, bot).map(|own| own.places.as_slice()).unwrap_or_default();
        if let Some(open) = &self.visit.server {
            let page = server_page(computer, bot, open);
            let name = page.map(|own| &own.place).or_else(|| known.iter().find(|own| own.id == *open)).map(|own| own.name.clone());
            let title = name.unwrap_or_else(|| self.say("servers.loadingServer"));
            let places = vec![Place { title: title.clone(), on_back: Action::new(Act::LeaveServer) }];
            let children = vec![self.server(title, computer, bot, page)];
            return PaperPlaces { key: format!("server {open}"), places, children }.into();
        }
        let subtitle = self.count("servers", known.len());
        let mut children = nodes![PaperPageHeader { icon: "dns".into(), title: self.say("servers.title"), subtitle, ..Default::default() }];
        children.extend(self.offline(bot));
        let card = |own: &botcreator::life::Place| {
            let (channels, roles) = (self.count("channels", own.channels), self.count("roles", own.roles));
            Node::from(PaperMediaCard {
                key: own.id.clone(),
                picture: own.icon.clone(),
                symbol: "dns".into(),
                title: own.name.clone(),
                subtitle: self.count("members", own.members),
                description: WORDS.get(&self.lang, "servers.channelsAndRoles", &[("channels", &channels), ("roles", &roles)]),
                on_click: Action::new(Act::Server(own.id.clone())),
                ..Default::default()
            })
        };
        if !known.is_empty() {
            let cards = known.iter().map(card).collect();
            children.extend(nodes![PaperGrid { key: "servers".into(), min: Some(PaperSize::CardMin), even: true, children: cards, ..Default::default() }]);
        } else if bot.standing == Standing::Online {
            let empty = PaperEmptyState {
                icon: "dns".into(),
                title: self.say("servers.empty.title"),
                description: self.say("servers.empty.description"),
                ..Default::default()
            };
            children.extend(nodes![PaperCard { padding: Some(PaperSpacing::None), children: nodes![empty], ..Default::default() }]);
        }
        Self::page("servers", children)
    }

    fn offline(&self, bot: &Shown) -> Option<Node> {
        let title = match bot.standing {
            Standing::Online => return None,
            Standing::Connecting => "servers.botConnecting",
            Standing::Offline => "servers.botOffline",
        };
        let children = nodes![self.say("servers.appearWhenConnected")];
        Some(PaperQuote { variant: Some(PaperRole::Warning), icon: "cloud_off".into(), title: self.say(title), children, ..Default::default() }.into())
    }

    fn server(&self, title: String, computer: &Computer, bot: &Shown, page: Option<&ServerPage>) -> Node {
        let refresh = PaperButton {
            key: "refresh".into(),
            disabled: page.is_none(),
            on_click: Action::new(Act::LookAgain),
            children: nodes![icon("refresh"), self.say("servers.refresh")],
            ..Default::default()
        };
        let mut children = nodes![PaperPageHeader { icon: "dns".into(), title, children: nodes![refresh], ..Default::default() }];
        children.extend(self.offline(bot));
        let Some(page) = page else {
            let words = text(PaperTextPreset::Hint, self.say("servers.loadingServer"));
            let words =
                PaperFlex { padding: PaperSpacing::Double, align: Align::Center, justify: Justify::Center, children: nodes![words], ..Default::default() };
            children.extend(nodes![PaperCard { padding: Some(PaperSpacing::None), children: nodes![words], ..Default::default() }]);
            return Self::page("server", children);
        };
        children.push(self.about_server(page));
        children.push(self.channels(page));
        children.push(self.listed("servers.rolesHeading", page.roles.iter().map(|own| self.role(own)).collect()));
        children.push(self.members(computer, bot));
        children.extend(self.send(page));
        Self::page("server", children)
    }

    fn about_server(&self, page: &ServerPage) -> Node {
        let place = &page.place;
        let avatar = PaperAvatar { src: place.icon.clone(), size: AvatarSize::Xlarge, fallback_icon: "dns".into(), ..Default::default() };
        let id = PaperText { family: TextFamily::Code, ..text(PaperTextPreset::Hint, place.id.clone()) };
        let copy = PaperCopyButton { text: place.id.clone(), title: self.say("servers.copyId"), ..Default::default() };
        let badges = [
            self.count("members", place.members),
            self.count("channels", page.channels.len()),
            self.count("roles", page.roles.len()),
            WORDS.get(&self.lang, "servers.created", &[("date", &date_only(page.made))]),
        ];
        let badges = badges.into_iter().map(|children| PaperBadge { children, ..Default::default() }.into()).collect();
        let badges = PaperFlex { wrap: true, ..row(PaperSpacing::Half, badges) };
        let words = nodes![PaperFlex { wrap: true, ..row(PaperSpacing::Half, nodes![id, copy]) }, badges];
        let words = PaperFlex { grow: true, ..column(PaperSpacing::Half, words) };
        PaperCard { key: "about".into(), children: nodes![row(PaperSpacing::Full, nodes![avatar, words])], ..Default::default() }.into()
    }

    /// Those of each category, in Discord's order, and then those without one.
    fn channels(&self, page: &ServerPage) -> Node {
        let is_category = |own: &&Channel| own.kind == "category";
        let categories: Vec<&Channel> = page.channels.iter().filter(is_category).collect();
        let others = || page.channels.iter().filter(|own| !is_category(own));
        let within = |own: &Channel| own.parent.as_ref().filter(|parent| categories.iter().any(|category| category.id == **parent)).cloned();
        let mut items = Vec::new();
        let mut group = |title: String, channels: Vec<&Channel>| {
            if channels.is_empty() {
                return;
            }
            items.extend(nodes![PaperListLabel { children: title }]);
            items.extend(channels.into_iter().map(|own| {
                let description = self.say(&format!("channelKinds.{}", own.kind));
                Node::from(PaperListItem {
                    value: own.id.clone(),
                    icon: symbol_of(&own.kind).into(),
                    description,
                    children: own.name.clone(),
                    ..Default::default()
                })
            }));
        };
        for category in &categories {
            group(category.name.clone(), others().filter(|own| own.parent.as_ref() == Some(&category.id)).collect());
        }
        group(self.say("servers.noCategory"), others().filter(|own| within(own).is_none()).collect());
        self.listed("servers.channelsHeading", items)
    }

    fn role(&self, role: &Role) -> Node {
        // Without a color of its own it has the one of a border
        let own = if role.color == 0 { String::new() } else { format!("#{:06x}", role.color) };
        let swatch = PaperSwatch { color: PaperColor::Border, own, size: AvatarSize::Medium };
        let managed = PaperBadge { variant: PaperBadgeVariant::Primary, children: self.say("servers.managed"), ..Default::default() };
        let actions = if role.managed { nodes![managed] } else { Vec::new() };
        PaperListItem { value: role.id.clone(), front: nodes![swatch], actions, children: role.name.clone(), ..Default::default() }.into()
    }

    fn members(&self, computer: &Computer, bot: &Shown) -> Node {
        let visit = &self.visit;
        let look = visit.members(&bot.id);
        let seen = look.as_ref().and_then(|look| computer.seen(look));
        let trouble = if let Some(Seen::Members(own)) = seen { own.trouble.as_ref() } else { None };
        let searching = look.is_some() && trouble.is_none() && !matches!(seen, Some(Seen::Members(Members { found: Some(_), .. }) | Seen::Nothing));
        let field = PaperInput {
            key: "member".into(),
            value: visit.seek.clone(),
            placeholder: self.say("servers.memberPlaceholder"),
            icon: "search".into(),
            full_width: true,
            on_input: Action::new(Act::Seek),
            on_submit: Action::new(Act::Search),
            ..Default::default()
        };
        let search = PaperButton {
            key: "search".into(),
            disabled: searching,
            on_click: Action::new(Act::Search),
            children: nodes![icon("search"), self.say(if searching { "servers.searching" } else { "servers.search" })],
            ..Default::default()
        };
        let field = PaperFlex { grow: true, children: nodes![field], ..Default::default() };
        let mut children = nodes![text(PaperTextPreset::Heading, self.say("servers.membersHeading")), row(PaperSpacing::Half, nodes![field, search])];
        match (trouble, &visit.found) {
            (Some(why), _) => {
                children.extend(nodes![PaperError {
                    title: self.say("servers.searchFailed"),
                    error: why.clone(),
                    action: self.say("common.tryAgain"),
                    on_action: Action::new(Act::Search),
                    ..Default::default()
                }]);
            }
            (_, Some(found)) if found.is_empty() => children.extend(nodes![text(PaperTextPreset::Hint, self.say("servers.noMembers"))]),
            (_, Some(found)) => {
                let items = found.iter().map(|own| self.member(own)).collect();
                children.extend(nodes![PaperList { key: "members".into(), standalone: true, children: items, ..Default::default() }]);
            }
            _ => {}
        }
        PaperCard { key: "members".into(), gap: PaperSpacing::Half, children, ..Default::default() }.into()
    }

    fn member(&self, own: &Member) -> Node {
        let joined = match own.joined {
            Some(joined) => WORDS.get(&self.lang, "servers.joined", &[("date", &date_only(joined))]),
            None => self.say("servers.joinUnknown"),
        };
        let bot = PaperBadge { variant: PaperBadgeVariant::Primary, children: self.say("servers.bot"), ..Default::default() };
        PaperListItem {
            value: own.id.clone(),
            front: nodes![PaperAvatar { src: own.picture.clone(), fallback_icon: "person".into(), ..Default::default() }],
            description: WORDS.get(&self.lang, "servers.memberLine", &[("username", &own.username), ("joined", &joined)]),
            actions: if own.is_bot { nodes![bot] } else { Vec::new() },
            children: own.name.clone(),
            ..Default::default()
        }
        .into()
    }

    /// Says something in one of its channels, when there's one for that.
    fn send(&self, page: &ServerPage) -> Option<Node> {
        let visit = &self.visit;
        let to = visit.sends_to(page)?;
        let item = |own: &Channel| {
            Node::from(PaperSelectMenuItem {
                value: own.id.clone(),
                icon: symbol_of(&own.kind).into(),
                children: format!("#{}", own.name),
                ..Default::default()
            })
        };
        let channel = PaperSelectMenu {
            key: "channel".into(),
            value: to.id.clone(),
            full_width: true,
            on_value_change: Action::new(Act::Channel),
            children: page.channels.iter().filter(|own| takes_messages(own)).map(item).collect(),
            ..Default::default()
        };
        let message = PaperInput {
            key: "message".into(),
            value: visit.message.clone(),
            placeholder: self.say("servers.messagePlaceholder"),
            full_width: true,
            error: if visit.missing { self.say("servers.writeFirst") } else { String::new() },
            on_input: Action::new(Act::Message),
            on_submit: Action::new(Act::Send),
            ..Default::default()
        };
        let send = PaperButton {
            key: "send".into(),
            variant: PaperButtonVariant::Success,
            disabled: visit.sending,
            on_click: Action::new(Act::Send),
            children: nodes![icon("send"), self.say(if visit.sending { "servers.sending" } else { "servers.send" })],
            ..Default::default()
        };
        let message = PaperFlex { grow: true, children: nodes![message], ..Default::default() };
        let line = PaperFlex { align: Align::Start, ..row(PaperSpacing::Half, nodes![message, send]) };
        let children = nodes![text(PaperTextPreset::Heading, self.say("servers.sendHeading")), channel, line];
        Some(PaperCard { key: "send".into(), gap: PaperSpacing::Half, children, ..Default::default() }.into())
    }
}
