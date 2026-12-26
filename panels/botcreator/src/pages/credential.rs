//! What a bot logs in with, as it's typed: one token, or Slack's two.
use botcreator::{
    WORDS,
    platform::{Platform, SlackTokens, is_slack_bot, slack_app},
};
use paper::*;

use crate::window::{Act, Window, column};

#[derive(Default)]
pub struct Credential {
    pub token: String,
    pub app: String,
    /// Going on was asked for, so an empty field says that it's needed.
    pub asked: bool,
    /// Why it was refused.
    pub error: String,
}

/// Which of Slack's two is asked for.
#[derive(Clone, Copy, PartialEq)]
pub enum Only {
    App,
    Bot,
}

impl Credential {
    /// What's kept, or nothing until every field has a token.
    pub fn value(&self, platform: Platform) -> String {
        match platform {
            Platform::Slack if slack_app(&self.app).is_none() || !is_slack_bot(&self.token) => String::new(),
            Platform::Slack => serde_json::to_string(&SlackTokens { app: self.app.trim().into(), bot: self.token.trim().into() }).unwrap_or_default(),
            _ => self.token.trim().into(),
        }
    }

    /// Whose it is.
    pub fn bot(&self, platform: Platform) -> Option<String> {
        platform.bot_of(&self.value(platform))
    }
}

impl Window {
    /// Its fields, which say what's wrong with it. `whose` is the bot that it has to be of, if that's known.
    pub(crate) fn fields(&self, own: &Credential, platform: Platform, whose: &str, only: Option<Only>, on_submit: Act) -> Node {
        let slack = platform == Platform::Slack;
        let app_wrong = || match own.app.trim() {
            "" if own.asked => self.say("credentials.pasteAppToken"),
            "" => String::new(),
            typed if slack_app(typed).is_none() => self.say("credentials.notAppToken"),
            _ => String::new(),
        };
        let bot_wrong = || {
            let typed = own.token.trim();
            match (own.bot(platform), platform) {
                _ if typed.is_empty() => return if own.asked { self.say("credentials.pasteBotToken") } else { String::new() },
                (_, Platform::Slack) if !is_slack_bot(typed) => return self.say("credentials.notSlackBotToken"),
                (None, Platform::Discord) => return self.say("credentials.notToken.discord"),
                (None, Platform::Telegram) => return self.say("credentials.notToken.telegram"),
                (Some(id), _) if !whose.is_empty() && id != whose => {
                    return WORDS.get(&self.lang, "credentials.otherBot", &[("id", &id), ("expected", &whose)]);
                }
                _ => {}
            }
            own.error.clone()
        };
        let field = |words: &str, value: &str, error: String, auto_focus: bool, on_input: Act| PaperInput {
            key: words.into(),
            value: value.into(),
            label: self.say(words),
            r#type: InputType::Password,
            full_width: true,
            auto_focus,
            error,
            on_input: Action::new(on_input),
            on_submit: Action::new(on_submit.clone()),
            ..Default::default()
        };
        let mut children = Vec::new();
        if slack && only != Some(Only::Bot) {
            children.extend(nodes![field("credentials.appToken", &own.app, app_wrong(), true, Act::AppToken)]);
        }
        if only != Some(Only::App) {
            children.extend(nodes![field("credentials.botToken", &own.token, bot_wrong(), !slack || only.is_some(), Act::Token)]);
        }
        column(PaperSpacing::Half, children).into()
    }
}
