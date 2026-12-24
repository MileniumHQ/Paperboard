//! The saved bots, in the file and form that v0.5 keeps them in. Their tokens are the vault's.
use std::path::Path;

use paper::{
    problem::{Problem, Result},
    store,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{
    WORDS,
    commands::{self, Command},
    platform::Platform,
};

/// Since 3, a bot says which platform it's for.
const VERSION: u64 = 3;
/// More than one computer should run.
pub const MOST_BOTS: usize = 50;

const TOKEN: &str = "bot-token.";
/// Where v0.5 left a new token until it was checked.
const UNCHECKED: &str = "bot-token-new.";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    /// It stays the same, and is the bot's project in Blocks.
    pub id: String,
    pub platform: Platform,
    /// As of its last login, like its picture's address, which is empty when it has none.
    pub name: String,
    pub avatar: String,
    /// What the platform knows it by: a Discord application, a Telegram bot, a Slack app.
    pub application_id: String,
    /// It goes online with Paperboard.
    pub enabled: bool,
    pub commands: Vec<Command>,
    /// In milliseconds.
    pub created_at: u64,
}

pub fn is_id(id: &str) -> bool {
    let fits = |own: u8| own.is_ascii_alphanumeric() || matches!(own, b'.' | b'_' | b'-');
    (1..=64).contains(&id.len()) && id.as_bytes()[0].is_ascii_alphanumeric() && id.bytes().all(fits)
}

/// The name of a bot's token in the vault.
pub fn token_name(id: &str) -> String {
    format!("{TOKEN}{id}")
}

/// Whether a secret is a token that none of these bots has: one that was never checked, or whose bot was never added.
pub fn is_stray(secret: &str, bots: &[Bot]) -> bool {
    match (secret.strip_prefix(TOKEN), secret.strip_prefix(UNCHECKED)) {
        (Some(id), _) => is_id(id) && !bots.iter().any(|own| own.id == id),
        (_, Some(id)) => is_id(id),
        _ => false,
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct Bots {
    pub list: Vec<Bot>,
    /// What else is in the file, which is saved again.
    rest: Map<String, Value>,
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

fn read_bot(saved: &Value, number: usize, lang: &str) -> Result<Bot> {
    let text = |name: &str| saved.get(name).and_then(Value::as_str);
    let id = text("id").filter(|id| is_id(id)).ok_or_else(|| problem("saved.damagedBot").with("number", number))?;
    let platform = match saved.get("platform") {
        None | Some(Value::Null) => Platform::default(),
        Some(own) => serde_json::from_value(own.clone())
            .map_err(|_| problem("saved.unknownPlatform").with("number", number).with("platform", own.as_str().map_or_else(|| own.to_string(), Into::into)))?,
    };
    let commands = commands::read(saved.get("commands"), platform, lang).map_err(|why| {
        let whose = WORDS.get(lang, "errors.saved.whoseBot", &[("number", &number)]);
        problem("saved.whose").with("whose", whose).with("error", why.say(lang))
    })?;
    Ok(Bot {
        id: id.into(),
        platform,
        name: text("name").filter(|name| !name.trim().is_empty()).map_or_else(|| platform.bot_name(lang), Into::into),
        avatar: text("avatar").unwrap_or_default().into(),
        application_id: text("applicationId").unwrap_or_default().into(),
        enabled: saved.get("enabled") != Some(&Value::Bool(false)),
        commands,
        created_at: saved.get("createdAt").and_then(Value::as_f64).unwrap_or_default() as u64,
    })
}

impl Bots {
    /// Nothing saved is no bots. Whatever can't be read is an error, so that nothing is written over it.
    pub fn load(file: &Path, lang: &str) -> Result<Self> {
        let Some(saved) = store::load::<Value>(file)? else { return Ok(Self::default()) };
        let Value::Object(mut rest) = saved else { return Err(problem("saved.listDamaged")) };
        if let Some(version) = rest.get("version").and_then(Value::as_u64).filter(|version| *version > VERSION) {
            return Err(problem("saved.newerVersion").with("version", version));
        }
        let configured = rest.get("configured").and_then(Value::as_bool);
        let list = match rest.remove("bots") {
            Some(Value::Array(own)) => own,
            Some(_) => return Err(problem("saved.listDamaged")),
            None if rest.is_empty() || configured == Some(false) => Vec::new(),
            None => return Err(problem(if configured == Some(true) { "saved.beforeV03" } else { "saved.listDamaged" })),
        };
        let mut bots: Vec<Bot> = Vec::new();
        for (at, own) in list.iter().enumerate() {
            let bot = read_bot(own, at + 1, lang)?;
            if bots.iter().any(|other| other.id == bot.id) {
                return Err(problem("saved.damagedBot").with("number", at + 1));
            }
            bots.push(bot);
        }
        // Nothing reads what older versions kept there
        for old in ["version", "legacyBot", "setupGuideSeen", "configured", "applicationId", "commands"] {
            rest.remove(old);
        }
        Ok(Self { list: bots, rest })
    }

    pub fn save(&self, file: &Path) -> Result<()> {
        let mut whole = self.rest.clone();
        whole.insert("version".into(), VERSION.into());
        whole.insert("bots".into(), json!(self.list));
        store::save(file, &whole).map_err(|why| problem("saved.couldNotSave").with("error", why))
    }

    pub fn get(&self, id: &str) -> Option<&Bot> {
        self.list.iter().find(|own| own.id == id)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn bots_from_v0_5_are_read_and_saved_again_with_what_is_beside_them() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("settings.json");
        assert_eq!(Bots::load(&file, "en").unwrap(), Bots::default());

        let command = json!({ "id": "c1", "name": "ping", "description": "Says pong", "scope": "global", "options": [], "userInstall": false });
        let bot = json!({ "id": "b-0123456789ab", "platform": "slack", "name": "Helper", "avatar": "", "applicationId": "A0123456", "enabled": false,
            "commands": [command], "createdAt": 1_760_000_000_000_u64 });
        let saved = json!({ "version": 3, "bots": [bot, { "id": "b-old" }], "botsOrder": ["b-old"], "setupGuideSeen": true });
        fs::write(&file, saved.to_string()).unwrap();
        let bots = Bots::load(&file, "en").unwrap();
        let old = bots.get("b-old").unwrap();
        assert_eq!((old.platform, old.name.as_str(), old.enabled), (Platform::Discord, "Discord bot", true));

        bots.save(&file).unwrap();
        let again: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!((&again["bots"][0], &again["botsOrder"], again.get("setupGuideSeen")), (&bot, &json!(["b-old"]), None));
        assert_eq!(Bots::load(&file, "en").unwrap(), bots);
    }

    #[test]
    fn a_list_that_cannot_be_read_is_never_no_bots() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("settings.json");
        let key = |saved: &str| {
            fs::write(&file, saved).unwrap();
            Bots::load(&file, "en").err().map(|why| why.key)
        };
        assert_eq!(key("{}"), None);
        assert_eq!(key(r#"{"configured":false,"applicationId":"1"}"#), None);
        assert_eq!(key(r#"{"configured":true}"#), Some("saved.beforeV03"));
        assert_eq!(key(r#"{"version":4,"bots":[]}"#), Some("saved.newerVersion"));
        assert_eq!(key("[]"), Some("saved.listDamaged"));
        assert_eq!(key(r#"{"other":1}"#), Some("saved.listDamaged"));
        assert_eq!(key(r#"{"bots":[{"id":"../up"}]}"#), Some("saved.damagedBot"));
        assert_eq!(key(r#"{"bots":[{"id":"a"},{"id":"a"}]}"#), Some("saved.damagedBot"));
        assert_eq!(key(r#"{"bots":[{"id":"a","platform":"irc"}]}"#), Some("saved.unknownPlatform"));
        assert_eq!(key(r#"{"bots":[{"id":"a","commands":[{}]}]}"#), Some("saved.whose"));
        assert!(key("{").is_some());
    }

    #[test]
    fn a_token_without_a_bot_is_a_stray() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("settings.json");
        fs::write(&file, r#"{"bots":[{"id":"a"}]}"#).unwrap();
        let bots = Bots::load(&file, "en").unwrap().list;
        assert!(!is_stray(&token_name("a"), &bots));
        assert!(is_stray(&token_name("b"), &bots));
        assert!(is_stray("bot-token-new.a", &bots));
        // Whatever else is there isn't a token's
        assert!(!is_stray("something", &bots));
    }
}
