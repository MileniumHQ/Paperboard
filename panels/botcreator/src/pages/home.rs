//! Every computer's bots, and what can be done with one from there.
use botcreator::{WORDS, platform::Platform};
use paper::{
    everywhere::{Away, key},
    *,
};

use crate::{
    window::{Act, Art, Computer, Dialog, NAME, Window, find, icon},
    words::{Shown, Standing},
};

impl Window {
    pub(crate) fn home(&self, computers: &[Computer], art: &Art) -> Node {
        let several = computers.len() > 1;
        let new = PaperButton {
            key: "new".into(),
            variant: PaperButtonVariant::Success,
            effect: true,
            on_click: Action::new(Act::New),
            children: nodes![icon("add"), self.say("home.newBot")],
            ..Default::default()
        };
        let notes: Vec<Node> = computers.iter().filter_map(|own| self.note(own, several)).collect();
        // One that hasn't answered yet may have some
        let asking = computers.iter().any(|own| matches!(own.away, Some(Away::Connecting)));
        let cards: Vec<Node> = computers.iter().flat_map(|own| own.state.bots.iter().map(move |bot| self.card(own, bot, several, art))).collect();
        let empty = cards.is_empty() && notes.is_empty() && !asking;
        // Where there's nothing else to look at, that has the button
        let (above, below) = if empty { (Vec::new(), nodes![new]) } else { (nodes![new], Vec::new()) };
        let mut children = nodes![PaperPageHeader { icon: "smart_toy".into(), title: self.say("home.title"), children: above, ..Default::default() }];
        children.extend(notes);
        if !cards.is_empty() {
            children.extend(nodes![PaperGrid { key: "bots".into(), min: Some(PaperSize::CardMin), even: true, children: cards, ..Default::default() }]);
        } else if empty {
            children.extend(nodes![PaperEmptyState {
                icon: "smart_toy".into(),
                title: self.say("home.empty.title"),
                description: self.say("home.empty.description"),
                children: below
            }]);
        }
        PaperPage { key: "home".into(), width: PageWidth::Wide, children, ..Default::default() }.into()
    }

    /// Why a computer's bots can't be listed.
    fn note(&self, computer: &Computer, several: bool) -> Option<Node> {
        if let Some(why) = &computer.state.unreadable {
            let title = match several {
                true => WORDS.get(&self.lang, "computers.readFailedOn", &[("computer", &computer.info.name)]),
                false => self.say("computers.readFailed"),
            };
            let on_action = Action::new(Act::ReadAgain(computer.info.id.clone()));
            return Some(PaperError { title, error: why.clone(), action: self.say("common.tryAgain"), on_action, ..Default::default() }.into());
        }
        let Some(Away::Lost(why)) = &computer.away else { return None };
        if matches!(why, Loss::NoPanel) || !computer.state.bots.is_empty() {
            return None;
        }
        let (title, message) = computer.why_not(&self.lang, NAME)?;
        Some(match why {
            Loss::Away { why: Trouble::Unreachable { .. } | Trouble::OtherVersion } => {
                PaperQuote { variant: None, icon: "cloud_off".into(), title, children: nodes![message], ..Default::default() }.into()
            }
            _ => PaperError { title, error: message, ..Default::default() }.into(),
        })
    }

    /// "Discord · 3 servers" for a bot that's online, or why it isn't.
    fn status(&self, bot: &Shown) -> String {
        let state = match (bot.standing, bot.platform) {
            // It can't say where it is, and the badge says that it's online
            (Standing::Online, Platform::Telegram) => return bot.platform.name().into(),
            (Standing::Online, own) => WORDS.get(&self.lang, &format!("platforms.places.{}", own.id()), &[("count", &bot.places)]),
            _ if !bot.has_token => self.say("home.status.needsToken"),
            (Standing::Connecting, _) => self.say("home.status.connecting"),
            _ if bot.enabled => self.say("home.status.offline"),
            _ => self.say("home.status.off"),
        };
        WORDS.get(&self.lang, "home.status.platformState", &[("platform", &bot.platform.name()), ("state", &state)])
    }

    pub(crate) fn toggle(&self, id: &str, bot: &Shown, disabled: bool) -> PaperToggle {
        PaperToggle {
            key: "on".into(),
            checked: bot.enabled,
            disabled,
            title: self.say(if bot.enabled { "common.runsWhilePaperboard" } else { "common.off" }),
            on_change: Action::new(Act::Enable(id.into())),
        }
    }

    fn card(&self, computer: &Computer, bot: &Shown, several: bool, art: &Art) -> Node {
        let id = key(&computer.info.id, &bot.id);
        let (held, online) = (computer.away.is_some(), bot.standing == Standing::Online);
        let badge = |words: &str, variant| nodes![PaperBadge { variant, children: self.say(words), ..Default::default() }];
        let more = PaperButton {
            key: format!("more {id}"),
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.say("home.more"),
            disabled: held,
            on_click: Action::new(Act::Menu(id.clone())),
            children: nodes![icon("more_vert")],
            ..Default::default()
        };
        PaperMediaCard {
            picture: art.of(bot),
            symbol: if bot.has_picture && bot.picture_lost { "broken_image" } else { "smart_toy" }.into(),
            // With one computer, nothing says which one anything is on
            overline: if several { computer.info.name.clone() } else { String::new() },
            overline_icon: if several { computer.info.icon.clone() } else { String::new() },
            title: bot.name.clone(),
            subtitle: self.status(bot),
            description: match &computer.away {
                Some(Away::Lost(_)) => computer.why_not(&self.lang, NAME).map(|(title, _)| title).unwrap_or_default(),
                None if !online => bot.trouble.clone().unwrap_or_default(),
                _ => String::new(),
            },
            badge: match &computer.away {
                Some(Away::Lost(_)) => badge("home.badge.unreachable", PaperBadgeVariant::Monochrome),
                Some(Away::Connecting) => badge("home.badge.connecting", PaperBadgeVariant::Monochrome),
                None if online => badge("common.online", PaperBadgeVariant::Success),
                None if bot.enabled && bot.trouble.is_some() => badge("home.badge.error", PaperBadgeVariant::Danger),
                None => Vec::new(),
            },
            footer_left: nodes![self.toggle(&id, bot, !bot.has_token || held)],
            footer_right: nodes![more],
            disabled: held,
            effect: Some(false),
            on_click: if held { Action::default() } else { Action::new(Act::Open(id.clone())) },
            key: id,
            ..Default::default()
        }
        .into()
    }

    pub(crate) fn menu(&self, computers: &[Computer]) -> Option<Node> {
        let id = self.menu.as_ref()?;
        let disabled = find(computers, id)?.0.away.is_some();
        let item = |symbol: &str, words: &str, act: Act| PaperContextMenuItem {
            icon: symbol.into(),
            disabled,
            on_click: Action::new(act),
            children: self.say(words),
            ..Default::default()
        };
        let delete = Act::Ask(Dialog::Delete { bot: id.clone(), refused: false });
        let children = nodes![
            item("open_in_new", "common.open", Act::Open(id.clone())),
            item("key", "home.menu.replaceToken", Act::Ask(Dialog::Replace(id.clone()))),
            PaperSeparator::default(),
            PaperContextMenuItem { danger: true, ..item("delete", "common.delete", delete) },
        ];
        let target = format!("more {id}");
        Some(PaperContextMenu { key: "menu".into(), target, placement: MenuPlacement::BelowRight, on_close: Action::new(Act::CloseMenu), children }.into())
    }
}
