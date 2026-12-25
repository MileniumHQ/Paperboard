//! How a bot does.
use botcreator::{WORDS, life::now, platform::Platform};
use paper::*;

use crate::{
    window::{Art, Computer, Window, column, overview, row, text},
    words::{Overview, Shown, Standing},
};

/// For what isn't known while it's offline.
const NONE: &str = "—";

impl Window {
    pub(crate) fn overview(&self, id: &str, computer: &Computer, bot: &Shown, art: &Art) -> Node {
        let known = overview(computer, bot);
        let mut children = Vec::new();
        if let Some(why) = &bot.trouble {
            children.extend(nodes![PaperError { title: self.say("overview.runFailed"), error: why.clone(), ..Default::default() }]);
        }
        children.extend(nodes![self.who(id, bot, known, art)]);
        match known {
            Some(known) => children.push(self.stats(bot, known)),
            None => children.extend(nodes![text(PaperTextPreset::Hint, self.say("overview.checking"))]),
        }
        if let Some(known) = known.filter(|own| !own.recent.is_empty()) {
            let item = |own: &botcreator::life::Recent| {
                let description = if own.content.is_empty() { self.say("overview.noText") } else { own.content.clone() };
                Node::from(PaperListItem { value: own.id.clone(), icon: "chat".into(), description, children: own.author.clone(), ..Default::default() })
            };
            let recent = known.recent.iter().map(item).collect();
            children.push(self.listed("overview.recent", recent));
        }
        Self::page("overview", children)
    }

    /// A list in a card of its own, with what it's of above it.
    pub(crate) fn listed(&self, words: &str, items: Vec<Node>) -> Node {
        let list = PaperList { key: words.into(), standalone: true, children: items, ..Default::default() };
        let children = nodes![text(PaperTextPreset::Heading, self.say(words)), list];
        PaperCard { key: words.into(), gap: PaperSpacing::Half, children, ..Default::default() }.into()
    }

    fn who(&self, id: &str, bot: &Shown, known: Option<&Overview>, art: &Art) -> PaperCard {
        let mut line = nodes![text(PaperTextPreset::Title, bot.name.clone())];
        let tag = known.map(|own| own.tag.as_str()).unwrap_or_default();
        if !tag.is_empty() && tag != format!("@{}", bot.name) {
            line.extend(nodes![text(PaperTextPreset::Hint, tag.into())]);
        }
        let (words, variant) = match bot.standing {
            Standing::Online => ("common.online", PaperBadgeVariant::Success),
            Standing::Connecting => ("overview.status.connecting", PaperBadgeVariant::Warning),
            Standing::Offline if bot.enabled => ("overview.status.offline", PaperBadgeVariant::Danger),
            Standing::Offline => ("overview.status.offline", PaperBadgeVariant::Monochrome),
        };
        line.extend(nodes![PaperBadge { variant, children: self.say(words), ..Default::default() }]);
        // The switch shares the name's line, so the ID under it gets the card's width
        let line = PaperFlex { align: Align::Baseline, wrap: true, grow: true, ..row(PaperSpacing::Half, line) };
        let mut words = nodes![row(PaperSpacing::Half, nodes![line, self.toggle(id, bot, false)])];
        if !bot.application_id.is_empty() {
            let title = self.platform_words("overview.copyId", bot.platform);
            words.extend(nodes![row(
                PaperSpacing::Half,
                nodes![
                    PaperText { family: TextFamily::Code, ..text(PaperTextPreset::Hint, bot.application_id.clone()) },
                    PaperCopyButton { text: bot.application_id.clone(), title, ..Default::default() }
                ]
            )]);
        }
        let words = PaperFlex { grow: true, ..column(PaperSpacing::Onefourth, words) };
        PaperCard { key: "who".into(), children: nodes![row(PaperSpacing::Full, nodes![art.avatar(bot, AvatarSize::Xlarge), words])], ..Default::default() }
    }

    fn stats(&self, bot: &Shown, known: &Overview) -> Node {
        let online = bot.standing == Standing::Online;
        let live = |count: usize| if online { count.to_string() } else { NONE.into() };
        let counts = &known.counts;
        let latency = match counts.latency.filter(|_| online) {
            Some(ms) => WORDS.get(&self.lang, "duration.milliseconds", &[("ms", &ms)]),
            None => NONE.into(),
        };
        let uptime = known.since.filter(|_| online).map_or(NONE.into(), |since| self.duration(now().saturating_sub(since)));
        let mut tiles = vec![("timer", "overview.uptime", uptime), ("terminal", "overview.commandsUsed", known.used.to_string())];
        tiles.extend(match bot.platform {
            Platform::Discord => vec![
                ("speed", "session.latency", latency),
                ("dns", "discord.session.servers", live(bot.places)),
                ("group", "discord.session.usersSeen", live(counts.seen)),
                ("pending", "session.awaitingReply", counts.waiting.to_string()),
            ],
            Platform::Telegram => vec![
                ("speed", "session.latency", latency),
                ("forum", "telegram.session.chats", live(counts.seen)),
                ("inbox", "telegram.session.updates", counts.updates.to_string()),
                ("pending", "telegram.session.unansweredPresses", counts.waiting.to_string()),
            ],
            Platform::Slack => {
                let workspace = if counts.workspace.is_empty() { self.say("slack.session.notConnected") } else { counts.workspace.clone() };
                vec![
                    ("workspaces", "slack.session.workspace", workspace),
                    ("tag", "slack.session.channels", live(bot.places)),
                    ("pending", "session.awaitingReply", counts.waiting.to_string()),
                ]
            }
        });
        let tile = |(symbol, words, value): (&str, &str, String)| {
            Node::from(PaperStatTile { icon: symbol.into(), label: self.say(words), value, ..Default::default() })
        };
        PaperGrid { key: "stats".into(), columns: Some(3), phone: Some(2), children: tiles.into_iter().map(tile).collect(), ..Default::default() }.into()
    }

    fn duration(&self, ms: u64) -> String {
        let seconds = ms / 1000;
        let (days, hours, minutes) = (seconds / 86400, seconds % 86400 / 3600, seconds % 3600 / 60);
        let say = |key: &str| {
            WORDS.get(&self.lang, &format!("duration.{key}"), &[("days", &days), ("hours", &hours), ("minutes", &minutes), ("seconds", &(seconds % 60))])
        };
        say(match (days, hours, minutes) {
            (0, 0, 0) => "seconds",
            (0, 0, _) => "minutesSeconds",
            (0, _, _) => "hoursMinutes",
            _ => "daysHours",
        })
    }
}
