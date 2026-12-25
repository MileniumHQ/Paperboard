//! What Home shows of one bot.
use botcreator::{
    WORDS,
    life::now,
    platform::Platform,
    uses::{HOURS, Uses},
};
use paper::{
    lang::{grouped, time_of},
    widget::{Shown, button, icon_button},
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    window::Art,
    words::{self, Standing},
};

pub const STATUS: &str = "bot-status";
pub const ACTIVITY: &str = "command-activity";
/// The option that says which bot.
pub const BOT: &str = "bot";

#[derive(Serialize, Deserialize)]
pub enum Act {
    Connect,
    Open,
}

pub struct Tile {
    pub shown: Shown,
    /// It was to connect from here, and hasn't since. This is why it couldn't even begin.
    pub wanted: Option<Option<String>>,
}

impl Tile {
    pub fn new(shown: Shown) -> Self {
        Self { shown, wanted: None }
    }

    pub fn bot(&self) -> &str {
        self.shown.option(BOT)
    }

    fn say(&self, key: &str) -> String {
        self.tell(key, &[])
    }

    fn tell(&self, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.shown.lang, &format!("widget.{key}"), values)
    }

    fn open(&self) -> Node {
        button(self.say("status.open"), Action::new(Act::Open)).into()
    }

    /// Or `why` there's no such bot.
    pub fn draw(&mut self, bot: Result<(&words::Shown, &Uses), String>, art: &Art) -> Node {
        let is_activity = self.shown.ask.id == ACTIVITY;
        match bot {
            Ok((_, uses)) if is_activity => self.activity(uses),
            Ok((bot, _)) => self.status(bot, art),
            Err(why) => {
                let (title, icon, failed) = match is_activity {
                    true => ("commands.title", "bar_chart", "commands.loadFailed"),
                    false => ("status.title", "smart_toy", "status.loadFailed"),
                };
                let (title, tone, hint) = (self.say(title), Some(PaperRole::Danger), why.clone());
                let children = nodes![PaperWidgetMessage { title: self.say(failed), description: why, tone, hint, children: nodes![self.open()] }];
                PaperWidget { title, icon: icon.into(), children, ..Default::default() }.into()
            }
        }
    }

    fn status(&mut self, bot: &words::Shown, art: &Art) -> Node {
        let (is_wide, is_online, connecting) = (self.shown.is_wide(), bot.standing == Standing::Online, bot.standing == Standing::Connecting);
        self.wanted.take_if(|_| is_online);
        // A wide one has its button beside its name, and a small one under what it says
        let small = |own: Node| if is_wide { Vec::new() } else { vec![own] };
        let wide = |words: String| if is_wide { words } else { String::new() };
        let connects = || {
            let words = if connecting { "connecting" } else { "connect" };
            PaperButton { disabled: connecting, ..button(self.say(words), Action::new(Act::Connect)) }.into()
        };
        let message =
            |title: &str, description, tone, children| PaperWidgetMessage { title: self.say(title), description, tone, children, ..Default::default() };
        let failed = self.wanted.as_ref().and_then(|refused| refused.as_ref().or(bot.trouble.as_ref()));
        let child: Node = if is_online {
            self.places(bot)
        } else if !bot.has_token {
            let title = if is_wide { "status.noTokenWide" } else { "status.noToken" };
            message(title, wide(self.say("status.replaceInBotCreator")), Some(PaperRole::Warning), small(self.open())).into()
        } else if let Some(why) = failed {
            message("status.connectFailed", wide(why.clone()), Some(PaperRole::Danger), small(connects())).into()
        } else {
            let about = bot.trouble.clone().unwrap_or_else(|| self.say("status.connectToBringOnline"));
            message(if is_wide { "status.notConnected" } else { "status.offline" }, wide(about), None, small(connects())).into()
        };
        let beside = |symbol, title, act| PaperButton { variant: PaperButtonVariant::Text, ..icon_button(symbol, self.say(title), Action::new(act)) };
        let action = match is_wide {
            false => Vec::new(),
            true if is_online || !bot.has_token => nodes![beside("open_in_new", "openBotCreator", Act::Open)],
            true => {
                let title = if connecting { "connecting" } else { "connectBot" };
                nodes![PaperButton { disabled: connecting, ..beside("power_settings_new", title, Act::Connect) }]
            }
        };
        PaperWidget {
            title: bot.name.clone(),
            icon: wide("smart_toy".into()),
            picture: wide(art.of(bot)),
            action,
            on_press: if is_online && !is_wide { Action::new(Act::Open) } else { Action::default() },
            press_label: self.say("openBotCreator"),
            children: vec![child],
            ..Default::default()
        }
        .into()
    }

    /// Where it's online.
    fn places(&self, bot: &words::Shown) -> Node {
        let is_wide = self.shown.is_wide();
        // Telegram doesn't say which chats a bot is in
        if bot.platform == Platform::Telegram {
            let description = if is_wide { self.tell("status.running", &[("name", &bot.name)]) } else { String::new() };
            return PaperWidgetMessage { title: self.say("status.online"), description, ..Default::default() }.into();
        }
        let (lang, count, platform) = (&self.shown.lang, bot.places, bot.platform.id());
        let noun = self.tell(&format!("placeNoun.{platform}"), &[("count", &count)]);
        let places = WORDS.get(lang, &format!("platforms.places.{platform}"), &[("count", &count)]);
        let whole = self.tell("status.caption", &[("noun", &noun), ("dot", &'\n')]);
        let (before, after) = whole.split_once('\n').filter(|_| is_wide).unwrap_or((&noun, ""));
        PaperWidgetStat {
            value: grouped(lang, count as u64),
            caption: before.trim().into(),
            dot: is_wide.then_some(PaperRole::Success),
            dot_label: after.trim().into(),
            tone: Some(PaperRole::Success),
            label: self.tell("status.onlineIn", &[("name", &bot.name), ("places", &places)]),
            ..Default::default()
        }
        .into()
    }

    fn activity(&self, uses: &Uses) -> Node {
        let (now, since) = (now(), time_of(uses.since));
        let hours = uses.counted_hours(now);
        let is_whole = hours.len() == HOURS;
        let most = hours.iter().copied().max().unwrap_or_default().max(1);
        let words = |whole: &str, part: &str| if is_whole { self.say(whole) } else { self.tell(part, &[("time", &since)]) };
        let line = WidgetLine {
            label: self.say("commands.thisHour"),
            values: hours.iter().map(|own| *own as f32 / most as f32).collect(),
            detail: self.tell("commands.thisHourDetail", &[("count", &hours.last().copied().unwrap_or_default())]),
            ..Default::default()
        };
        let label = words("commands.chartLabelDay", "commands.chartLabelSince");
        let trend = PaperWidgetTrend { label, lines: vec![line], span: HOURS as u32, fill: true };
        PaperWidget {
            title: self.say("commands.title"),
            icon: "bar_chart".into(),
            detail: nodes![grouped(&self.shown.lang, hours.iter().sum())],
            footer: nodes![words("commands.dayAgo", "commands.since"), self.say("commands.now")],
            children: nodes![trend],
            ..Default::default()
        }
        .into()
    }
}
