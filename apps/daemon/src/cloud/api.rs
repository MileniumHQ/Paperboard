//! Asking Cloud's own service for things. What it answers grants nothing here.
use std::{fmt, sync::LazyLock, time::Duration};

use fetch::{Client, Method};
use serde::Serialize;
use serde_json::{Value, json};

use super::codec::{Key, Origin, Refused, Untrusted};

const LONGEST: Duration = Duration::from_secs(30);

static CLIENT: LazyLock<Client> = LazyLock::new(|| fetch::straight().timeout(LONGEST).build().expect("a web client"));

/// Why Cloud didn't do something.
#[derive(Debug)]
pub enum No {
    /// It's not there, or said nothing that makes sense.
    Away(fetch::Trouble),
    /// It said no, with one of its own words for why.
    Said {
        status: u16,
        code: String,
    },
    Nonsense(Refused),
}

impl std::error::Error for No {}

impl fmt::Display for No {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Away(trouble) => f.write_str(&trouble.say("en")),
            Self::Said { status, code } => write!(f, "Paperboard Cloud answered {status} {code}"),
            Self::Nonsense(why) => write!(f, "Paperboard Cloud's answer makes no sense: {why}"),
        }
    }
}

impl From<Refused> for No {
    fn from(why: Refused) -> Self {
        Self::Nonsense(why)
    }
}

/// Who asks.
pub enum By<'a> {
    Nobody,
    /// A computer or a person, by what Cloud knows them by.
    Token(&'a Key),
    /// Whoever started an approval.
    Poll(&'a Key),
}

/// `most` is how many bytes the answer may have.
pub async fn ask(cloud: &Origin, method: Method, path: &str, by: By<'_>, sent: Option<&impl Serialize>, most: usize) -> Result<Untrusted, No> {
    let mut asked = CLIENT.request(method, format!("{cloud}{path}"));
    asked = match by {
        By::Nobody => asked,
        By::Token(token) => asked.bearer_auth(token),
        By::Poll(token) => asked.header("X-Poll-Token", token.as_str()),
    };
    if let Some(sent) = sent {
        asked = asked.header("Content-Type", "application/json").body(json!(sent).to_string());
    }
    let away = |error: fetch::Error| No::Away(fetch::trouble(cloud.host(), &error));
    let mut answer = asked.send().await.map_err(away)?;
    let status = answer.status();
    let mut bytes = Vec::new();
    while let Some(more) = answer.chunk().await.map_err(away)? {
        bytes.extend(more);
        if bytes.len() > most {
            return Err(Refused::new("too_large", "too much of it").into());
        }
    }
    if status.is_success() {
        return Ok(Untrusted::parse(&bytes, most)?);
    }
    // Only a word that it could have is worth telling
    let is_word = |code: &&str| code.len() <= 64 && code.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'_');
    let said: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    Err(No::Said { status: status.as_u16(), code: said["error"].as_str().filter(is_word).unwrap_or_default().into() })
}

/// What's sent when there's nothing to say.
pub const NOTHING: Option<&()> = None;
