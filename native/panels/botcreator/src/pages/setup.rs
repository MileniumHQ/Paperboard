//! The way to a new bot, one step at a time: from making it on its platform to its token. It's kept once it has
//! logged in.
use botcreator::platform::Platform;
use paper::{everywhere::Away, *};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::json;

use super::credential::{Credential, Only};
use crate::window::{Act, Art, Computer, Window, column, icon, row, text};

/// A step's screenshot in each theme, taken where a pixel is half as large.
pub struct Shot {
    pub name: &'static str,
    pub light: &'static [u8],
    pub dark: &'static [u8],
}

enum Has {
    Words,
    /// A page to open in the browser, and the words of its button.
    Page(&'static str, &'static str),
    /// Slack makes an app of a link that says all about it but the name.
    SlackApp,
    /// Slack's token for its connection.
    AppToken,
    /// The bot's own, with these words. It's the last step.
    Token(&'static str),
}

pub struct Step {
    /// Where its words are.
    words: &'static str,
    pub shot: Option<Shot>,
    has: Has,
}

impl Step {
    /// The keys of its title and of what's under it.
    fn words(&self) -> [String; 2] {
        match self.has {
            Has::Token(body) => [self.words.into(), body.into()],
            _ => ["title", "body"].map(|own| format!("{}.{own}", self.words)),
        }
    }

    /// What its screenshot is said to show.
    fn alt(&self) -> String {
        format!("{}.alt", self.words)
    }

    #[cfg(test)]
    pub fn keys(&self) -> impl Iterator<Item = String> {
        self.words().into_iter().chain(self.shot.is_some().then(|| self.alt()))
    }
}

pub struct Steps {
    platform: Platform,
    pub steps: &'static [Step],
}

macro_rules! shot {
    ($name:literal) => {
        Some(Shot {
            name: $name,
            light: include_bytes!(concat!("../../art/setup/", $name, "-light.webp")),
            dark: include_bytes!(concat!("../../art/setup/", $name, "-dark.webp")),
        })
    };
}

const fn step(words: &'static str, shot: Option<Shot>) -> Step {
    Step { words, shot, has: Has::Words }
}

const fn last(words: &'static str) -> Step {
    Step { words: "setup.pasteToken", shot: None, has: Has::Token(words) }
}

pub static SETUPS: [Steps; 3] = [
    Steps {
        platform: Platform::Discord,
        steps: &[
            Step {
                has: Has::Page("https://discord.com/developers/applications", "setup.discord.openPortal"),
                ..step("setup.discord.makeApplication", shot!("discord/1-new-application"))
            },
            step("setup.discord.nameIt", shot!("discord/2-create")),
            step("setup.discord.openBotTab", shot!("discord/3-bot-tab")),
            step("setup.discord.resetToken", shot!("discord/4-reset-token")),
            step("setup.discord.confirm", shot!("discord/5-confirm")),
            step("setup.discord.copyToken", shot!("discord/6-copy-token")),
            step("setup.discord.intents", shot!("discord/7-intents")),
            step("setup.discord.save", shot!("discord/8-save")),
            last("setup.vaultNote"),
        ],
    },
    Steps {
        platform: Platform::Telegram,
        steps: &[
            Step { has: Has::Page("https://t.me/BotFather", "setup.telegram.openBotFather"), ..step("setup.telegram.message", shot!("telegram/1-newbot")) },
            step("setup.telegram.name", shot!("telegram/2-name")),
            step("setup.telegram.username", shot!("telegram/3-username")),
            step("setup.telegram.token", shot!("telegram/4-token")),
            step("setup.telegram.privacy", shot!("telegram/5-privacy")),
            last("setup.vaultNote"),
        ],
    },
    Steps {
        platform: Platform::Slack,
        steps: &[
            Step { has: Has::SlackApp, ..step("setup.slack.makeApp", None) },
            step("setup.slack.createIt", None),
            step("setup.slack.appToken", None),
            Step { has: Has::AppToken, ..step("setup.slack.pasteAppToken", None) },
            step("setup.slack.install", None),
            last("setup.slack.pasteBotToken"),
        ],
    },
];

/// The most letters of a Slack app's name.
const LONGEST_NAME: usize = 35;

/// What a bot reads and does in Slack.
const SCOPES: [&str; 22] = [
    "app_mentions:read",
    "channels:history",
    "channels:join",
    "channels:manage",
    "channels:read",
    "chat:write",
    "chat:write.public",
    "commands",
    "groups:history",
    "groups:read",
    "groups:write",
    "im:history",
    "im:read",
    "im:write",
    "mpim:history",
    "mpim:read",
    "pins:read",
    "pins:write",
    "reactions:read",
    "reactions:write",
    "team:read",
    "users:read",
];

/// What Slack tells it.
const EVENTS: [&str; 14] = [
    "app_mention",
    "app_uninstalled",
    "channel_created",
    "channel_left",
    "group_left",
    "member_joined_channel",
    "member_left_channel",
    "message.channels",
    "message.groups",
    "message.im",
    "message.mpim",
    "reaction_added",
    "reaction_removed",
    "tokens_revoked",
];

/// Where someone makes a Slack app that has all a bot of this name needs.
fn slack_app_page(name: &str) -> String {
    const PLAIN: AsciiSet = NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'~');
    let name: String = name.trim().chars().take(LONGEST_NAME).collect();
    let app = json!({
        "display_information": { "name": name },
        "features": { "bot_user": { "display_name": name, "always_online": true } },
        "oauth_config": { "scopes": { "bot": SCOPES } },
        "settings": {
            "event_subscriptions": { "bot_events": EVENTS },
            "interactivity": { "is_enabled": true },
            "org_deploy_enabled": false,
            "socket_mode_enabled": true,
            "token_rotation_enabled": false,
        },
    });
    format!("https://api.slack.com/apps?new_app=1&manifest_json={}", utf8_percent_encode(&app.to_string(), &PLAIN))
}

pub struct Setup {
    pub platform: Platform,
    step: usize,
    pub credential: Credential,
    pub slack_name: String,
    /// Going on was asked for, so an empty name says that it's needed.
    pub name_asked: bool,
    app_asked: bool,
    /// The computer that was picked. Until then it's this one, or the first that can.
    pub runs_on: String,
    /// It's logging in.
    pub waits: bool,
}

impl Setup {
    pub fn new(platform: Platform) -> Self {
        Self {
            platform,
            step: 0,
            credential: Credential::default(),
            slack_name: String::new(),
            name_asked: false,
            app_asked: false,
            runs_on: String::new(),
            waits: false,
        }
    }

    fn steps(&self) -> &'static [Step] {
        SETUPS.iter().find(|own| own.platform == self.platform).map_or(&[], |own| own.steps)
    }

    pub fn back(&mut self) {
        if !self.waits {
            self.step = self.step.saturating_sub(1);
        }
    }

    /// Goes on, unless something that this step needs isn't there. True at the end, when the bot is to log in.
    pub fn on(&mut self) -> bool {
        match self.steps()[self.step].has {
            _ if self.waits => return false,
            Has::SlackApp => {
                self.name_asked = true;
                if self.slack_name.trim().is_empty() {
                    return false;
                }
            }
            Has::AppToken => {
                self.app_asked = true;
                if botcreator::platform::slack_app(&self.credential.app).is_none() {
                    return false;
                }
            }
            Has::Token(_) => {
                self.credential.asked = true;
                return self.credential.bot(self.platform).is_some();
            }
            Has::Words | Has::Page(..) => {}
        }
        self.step += 1;
        false
    }

    /// Where it's to run, when any computer can have it.
    pub fn place(&self, computers: &[Computer]) -> Option<String> {
        let able = |own: &&Computer| own.away.is_none() && own.state.unreadable.is_none();
        let picked = computers.iter().filter(able).find(|own| own.info.id == self.runs_on);
        match picked {
            Some(own) => Some(own.info.id.clone()),
            None if self.runs_on.is_empty() => computers.iter().find(able).map(|own| own.info.id.clone()),
            None => None,
        }
    }
}

impl Window {
    pub(crate) fn setup(&self, setup: &Setup, computers: &[Computer], art: &Art) -> Node {
        let steps = setup.steps();
        let step = &steps[setup.step];
        let is_last = matches!(step.has, Has::Token(_));
        let leave = PaperButton {
            key: "leave".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Text,
            disabled: setup.waits,
            on_click: Action::new(Act::Leave),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        };
        let title = text(PaperTextPreset::Subheader, self.platform_words("setup.newBot", setup.platform));
        let bar = PaperFlex {
            key: "bar".into(),
            justify: Justify::SpaceBetween,
            padding_x: Some(PaperSpacing::Double),
            padding_y: Some(PaperSpacing::Full),
            ..row(PaperSpacing::Half, nodes![title, leave])
        };
        let back = PaperButton {
            key: "back".into(),
            variant: PaperButtonVariant::Text,
            disabled: setup.waits,
            on_click: Action::new(Act::Back),
            children: nodes![icon("arrow_back"), self.say("common.back")],
            ..Default::default()
        };
        let (words, symbol) = match is_last {
            true => (if setup.waits { "setup.connecting" } else { "setup.addBot" }, "check_circle"),
            false => ("wizard.next", "arrow_forward"),
        };
        let on = PaperButton {
            key: "on".into(),
            variant: if is_last { PaperButtonVariant::Success } else { PaperButtonVariant::Primary },
            effect: true,
            disabled: setup.waits || is_last && setup.place(computers).is_none(),
            on_click: Action::new(Act::On),
            children: nodes![self.say(words), icon(symbol)],
            ..Default::default()
        };
        let own = PaperWizardStep {
            key: format!("step {}", setup.step),
            width: PaperSize::PanelLarge,
            height: Some(PaperSize::PanelHeightLarge),
            step: setup.step as u8,
            steps: steps.len() as u8,
            on_escape: if setup.waits { Action::default() } else { Action::new(Act::Leave) },
            children: vec![self.step(setup, step, computers, art)],
            back: if setup.step > 0 { nodes![back] } else { Vec::new() },
            footer: nodes![on],
            ..Default::default()
        };
        PaperFlex { key: "setup".into(), grow: true, children: nodes![bar, own], ..Default::default() }.into()
    }

    fn step(&self, setup: &Setup, step: &Step, computers: &[Computer], art: &Art) -> Node {
        let [title, body] = step.words();
        let mut words = nodes![text(PaperTextPreset::Title, self.say(&title)), text(PaperTextPreset::Body, self.say(&body))];
        let mut below = Vec::new();
        let small = |href: String, act: Action, words: &str| {
            let button = PaperButton {
                key: "open".into(),
                size: ControlSize::Small,
                variant: PaperButtonVariant::Outline,
                href,
                on_click: act,
                children: nodes![icon("open_in_new"), self.say(words)],
                ..Default::default()
            };
            row(PaperSpacing::None, nodes![button])
        };
        match step.has {
            Has::Words => {}
            Has::Page(address, button) => words.extend(nodes![small(address.into(), Action::default(), button)]),
            Has::SlackApp => {
                let missing = setup.name_asked && setup.slack_name.trim().is_empty();
                let name = PaperInput {
                    key: "name".into(),
                    value: setup.slack_name.clone(),
                    label: self.say("setup.slack.makeApp.name"),
                    full_width: true,
                    auto_focus: true,
                    max_length: Some(LONGEST_NAME as u32),
                    error: if missing { self.say("setup.slack.makeApp.nameNeeded") } else { String::new() },
                    on_input: Action::new(Act::SlackName),
                    on_submit: Action::new(Act::On),
                    ..Default::default()
                };
                // Without a name it only says that it needs one
                let named = !setup.slack_name.trim().is_empty();
                let href = if named { slack_app_page(&setup.slack_name) } else { String::new() };
                let create = small(href, Action::new(Act::NeedsName), "setup.slack.makeApp.create");
                words.extend(nodes![column(PaperSpacing::Half, nodes![name, create])]);
            }
            Has::AppToken => {
                let credential = Credential { app: setup.credential.app.clone(), asked: setup.app_asked, ..Default::default() };
                words.push(self.fields(&credential, setup.platform, "", Some(Only::App), Act::On));
            }
            Has::Token(_) => {
                let only = (setup.platform == Platform::Slack).then_some(Only::Bot);
                below.push(self.fields(&setup.credential, setup.platform, "", only, Act::On));
                below.extend(self.runs_on(setup, computers));
            }
        }
        if let Some((light, dark)) = step.shot.as_ref().and_then(|own| art.shots.get(own.name)) {
            let shot = PaperImage { src: light.clone(), dark: dark.clone(), scale: Some(2), alt: self.say(&step.alt()), ..Default::default() };
            below.extend(nodes![PaperFlex { align: Align::Center, children: nodes![shot], ..Default::default() }]);
        }
        let mut children = nodes![column(PaperSpacing::Half, words)];
        children.extend(below);
        column(PaperSpacing::Full, children).into()
    }

    /// Which computer it runs on, when there are several.
    fn runs_on(&self, setup: &Setup, computers: &[Computer]) -> Option<Node> {
        let item = |own: &Computer| {
            let why = match &own.away {
                None => None,
                Some(Away::Connecting) => Some("connecting"),
                Some(Away::Lost(Loss::NoPanel)) => Some("missing"),
                Some(Away::Lost(Loss::Away { why: Trouble::OtherVersion })) => Some("outdated"),
                Some(Away::Lost(_)) => Some("off"),
            };
            Node::from(PaperSelectMenuItem {
                value: own.info.id.clone(),
                icon: own.info.icon.clone(),
                description: why.map(|why| self.say(&format!("computers.{why}"))).unwrap_or_default(),
                disabled: why.is_some(),
                children: own.info.name.clone(),
                ..Default::default()
            })
        };
        let menu = PaperSelectMenu {
            key: "runs on".into(),
            value: setup.place(computers).unwrap_or_default(),
            label: self.say("setup.runsOn"),
            disabled: setup.waits,
            full_width: true,
            on_value_change: Action::new(Act::RunsOn),
            children: computers.iter().map(item).collect(),
            ..Default::default()
        };
        (computers.len() > 1).then(|| menu.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slack_app_is_made_from_a_link() {
        let page = slack_app_page(&format!("  Büro & Co {}", "x".repeat(40)));
        let sent = page.strip_prefix("https://api.slack.com/apps?new_app=1&manifest_json=").unwrap();
        assert!(sent.bytes().all(|own| own.is_ascii_alphanumeric() || b"%-_.~".contains(&own)), "{sent}");
        let app = percent_encoding::percent_decode_str(sent).decode_utf8().unwrap();
        let app: serde_json::Value = serde_json::from_str(&app).unwrap();
        assert_eq!(app["display_information"]["name"], format!("Büro & Co {}", "x".repeat(25)));
        assert_eq!(app["settings"]["socket_mode_enabled"], true);
        // Without a way to it there's no bot, and only the last step has its token
        for own in &SETUPS {
            assert!(own.steps.iter().rev().skip(1).all(|step| !matches!(step.has, Has::Token(_))) && matches!(own.steps.last().unwrap().has, Has::Token(_)));
        }
    }
}
