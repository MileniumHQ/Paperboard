//! The chat platforms a bot can be for, and what each one's credential says before anyone asks it.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use paper::problem::{Problem, Result};
use serde::{Deserialize, Serialize};

use crate::WORDS;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    /// Every bot saved before there were others is one for Discord.
    #[default]
    Discord,
    Telegram,
    Slack,
}

impl Platform {
    pub const ALL: [Self; 3] = [Self::Discord, Self::Telegram, Self::Slack];

    /// Of its address in the manifest too.
    pub fn id(self) -> &'static str {
        match self {
            Self::Discord => "discord",
            Self::Telegram => "telegram",
            Self::Slack => "slack",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Discord => "Discord",
            Self::Telegram => "Telegram",
            Self::Slack => "Slack",
        }
    }

    /// What a new bot is called until it has logged in once.
    pub fn bot_name(self, lang: &str) -> String {
        WORDS.get(lang, "platforms.botName", &[("platform", &self.name())])
    }

    /// What the platform knows a bot by, read from its credential alone: a Discord application, a
    /// Telegram bot or a Slack app. `None` when it isn't one of that platform's.
    pub fn bot_of(self, credential: &str) -> Option<String> {
        match self {
            Self::Discord => discord(credential),
            Self::Telegram => telegram(credential),
            Self::Slack => SlackTokens::read(credential).ok().and_then(|tokens| slack_app(&tokens.app)),
        }
    }
}

fn is_number(text: &str, length: std::ops::RangeInclusive<usize>) -> bool {
    length.contains(&text.len()) && text.bytes().all(|own| own.is_ascii_digit())
}

/// Whether Discord could have given this ID to something.
pub fn is_snowflake(text: &str) -> bool {
    is_number(text, 17..=21)
}

/// A Discord token's first part is its application's ID in base64.
fn discord(token: &str) -> Option<String> {
    let token = token.trim();
    let token = match token.split_once(char::is_whitespace) {
        Some((first, rest)) if first.eq_ignore_ascii_case("bot") => rest.trim_start(),
        _ => token,
    };
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 || parts.iter().any(|part| part.is_empty()) {
        return None;
    }
    let plain = parts[0].trim_end_matches('=').replace('+', "-").replace('/', "_");
    let id = String::from_utf8(URL_SAFE_NO_PAD.decode(plain).ok()?).ok()?;
    is_snowflake(&id).then_some(id)
}

/// BotFather's tokens are the bot's number, a colon and its secret.
fn telegram(token: &str) -> Option<String> {
    let (id, secret) = token.trim().split_once(':')?;
    let is_secret = secret.len() >= 30 && secret.bytes().all(|own| own.is_ascii_alphanumeric() || matches!(own, b'_' | b'-'));
    (is_number(id, 5..=20) && is_secret).then(|| id.into())
}

/// Slack's app tokens name their app: `xapp-1-A0123456789-…`.
pub fn slack_app(token: &str) -> Option<String> {
    let parts: Vec<&str> = token.trim().strip_prefix("xapp-")?.split('-').collect();
    let [version, app, made, secret] = parts[..] else { return None };
    let is_app = app.len() >= 7 && app.starts_with('A') && app.bytes().all(|own| own.is_ascii_uppercase() || own.is_ascii_digit());
    let is_secret = secret.len() >= 16 && secret.bytes().all(|own| matches!(own, b'0'..=b'9' | b'a'..=b'f'));
    (is_number(version, 1..=20) && is_app && is_number(made, 1..=30) && is_secret).then(|| app.into())
}

pub fn is_slack_bot(token: &str) -> bool {
    token.trim().strip_prefix("xoxb-").is_some_and(|rest| rest.len() >= 20 && rest.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'-'))
}

/// A Slack bot has two tokens, which are kept as one credential.
#[derive(Serialize, Deserialize)]
pub struct SlackTokens {
    /// It opens the connection that events come in on.
    pub app: String,
    /// What the bot says and does with.
    pub bot: String,
}

impl SlackTokens {
    pub fn read(credential: &str) -> Result<Self> {
        let damaged = |_| Problem::new(&WORDS, "slack.damaged");
        let tokens: Self = serde_json::from_str(credential).map_err(damaged)?;
        if slack_app(&tokens.app).is_none() {
            return Err(Problem::new(&WORDS, "slack.notAppToken"));
        }
        if !is_slack_bot(&tokens.bot) {
            return Err(Problem::new(&WORDS, "slack.notBotToken"));
        }
        Ok(tokens)
    }
}

#[cfg(test)]
mod tests {
    use base64::engine::general_purpose::STANDARD;

    use super::*;

    #[test]
    fn a_credential_names_its_bot() {
        let id = "123456789012345678";
        let token = format!("{}.abc.def", STANDARD.encode(id));
        for given in [token.clone(), format!(" Bot {token}\n"), format!("{}.abc.def", URL_SAFE_NO_PAD.encode(id))] {
            assert_eq!(Platform::Discord.bot_of(&given).as_deref(), Some(id));
        }
        for wrong in ["", "a.b.c", "a..c", &STANDARD.encode(id), &format!("{}.a.b", STANDARD.encode("12345"))] {
            assert_eq!(Platform::Discord.bot_of(wrong), None, "{wrong}");
        }

        let secret = "a".repeat(35);
        assert_eq!(Platform::Telegram.bot_of(&format!("7654321:{secret}")).as_deref(), Some("7654321"));
        assert_eq!(Platform::Telegram.bot_of(&format!("7654321:{}", "a".repeat(20))), None);
        assert_eq!(Platform::Telegram.bot_of(&format!("76x4321:{secret}")), None);

        let (app, bot) = ("xapp-1-A0123456789-42-0123456789abcdef", format!("xoxb-{}", "1".repeat(24)));
        let slack = |app: &str, bot: &str| serde_json::json!({ "app": app, "bot": bot }).to_string();
        assert_eq!(Platform::Slack.bot_of(&slack(app, &bot)).as_deref(), Some("A0123456789"));
        // The two are easily swapped
        let swapped = SlackTokens::read(&slack(&bot, app)).err().unwrap();
        assert_eq!(swapped.key, "slack.notAppToken");
        assert_eq!(SlackTokens::read(&slack(app, "xoxb-1")).err().unwrap().key, "slack.notBotToken");
        assert_eq!(SlackTokens::read("{").err().unwrap().key, "slack.damaged");
    }
}
