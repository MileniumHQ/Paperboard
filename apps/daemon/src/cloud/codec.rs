//! How what comes from Paperboard Cloud is read. It's `Untrusted` until it has been read as one of
//! `contract`'s shapes, which take exactly their own fields, lengths and limits. What has been read is
//! only well formed: whether it's true is the door's to say.
use std::fmt;

use anyhow::Result;
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64URL};
use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned, de::Error as _};
use serde_json::{Map, Value};

/// Why something from Cloud isn't taken. The code is what the other end is told.
#[derive(Clone, Debug, PartialEq)]
pub struct Refused {
    pub code: &'static str,
    what: String,
}

impl Refused {
    pub fn new(code: &'static str, what: impl fmt::Display) -> Self {
        Self { code, what: what.to_string() }
    }
}

impl std::error::Error for Refused {}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.what, self.code)
    }
}

pub fn malformed(what: impl fmt::Display) -> Refused {
    Refused::new("malformed", what)
}

/// What Cloud, or someone through it, said.
#[derive(Clone)]
pub struct Untrusted(Value);

impl Untrusted {
    pub fn parse(json: &[u8], most: usize) -> Result<Self, Refused> {
        if json.len() > most {
            return Err(Refused::new("too_large", format!("more than {most} bytes")));
        }
        serde_json::from_slice(json).map(Self).map_err(malformed)
    }

    pub fn of(value: Value) -> Self {
        Self(value)
    }

    pub fn read<T: DeserializeOwned>(self) -> Result<T, Refused> {
        serde_json::from_value(self.0).map_err(malformed)
    }

    /// The fields of a message, to be told apart by before any is believed.
    pub fn fields(self) -> Result<Fields, Refused> {
        match self.0 {
            Value::Object(fields) => Ok(Fields(fields)),
            _ => Err(malformed("not a message")),
        }
    }
}

pub struct Fields(Map<String, Value>);

impl Fields {
    /// Takes a short text out of it.
    pub fn take(&mut self, name: &str) -> Option<String> {
        match self.0.remove(name)? {
            Value::String(text) if !text.is_empty() && text.len() <= 128 => Some(text),
            _ => None,
        }
    }

    pub fn rest(self) -> Untrusted {
        Untrusted(Value::Object(self.0))
    }
}

/// Bytes as Cloud writes them: base64url without padding, in the one way there is to write them. It's
/// kept as text, which is what's signed and sorted by.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub struct Base64<const MIN: usize, const MAX: usize>(String);

/// 32 bytes: keys, IDs, numbers used once, hashes.
pub type Key = Base64<32, 32>;

impl<const MIN: usize, const MAX: usize> Base64<MIN, MAX> {
    pub fn of(bytes: &[u8]) -> Self {
        assert!((MIN..=MAX).contains(&bytes.len()), "{} bytes aren't {MIN} to {MAX}", bytes.len());
        Self(BASE64URL.encode(bytes))
    }

    pub fn read(text: &str) -> Result<Self, Refused> {
        // Only the canonical way is decoded at all
        let fits = text.len() <= MAX.div_ceil(3) * 4 && BASE64URL.decode(text).is_ok_and(|bytes| (MIN..=MAX).contains(&bytes.len()));
        fits.then(|| Self(text.into())).ok_or_else(|| malformed(format!("not {MIN} to {MAX} bytes in base64url")))
    }

    pub fn bytes(&self) -> Vec<u8> {
        BASE64URL.decode(&self.0).expect("it was checked")
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<const MIN: usize, const MAX: usize> fmt::Display for Base64<MIN, MAX> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl<'de, const MIN: usize, const MAX: usize> Deserialize<'de> for Base64<MIN, MAX> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        Self::read(&String::deserialize(from)?).map_err(D::Error::custom)
    }
}

/// 1 to `MAX` UTF-16 units without control characters.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Text<const MAX: usize>(String);

impl<const MAX: usize> Text<MAX> {
    pub fn read(text: &str) -> Result<Self, Refused> {
        let fits = (1..=MAX).contains(&text.encode_utf16().count()) && !text.chars().any(char::is_control);
        fits.then(|| Self(text.into())).ok_or_else(|| malformed("bad text"))
    }

    /// As much of it as fits, without what may not be in it.
    pub fn cut(text: &str) -> Self {
        let mut units = 0;
        let fits = |letter: &char| {
            units += letter.len_utf16();
            units <= MAX
        };
        let cut: String = text.chars().filter(|letter| !letter.is_control()).take_while(fits).collect();
        Self(if cut.is_empty() { "?".into() } else { cut })
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de, const MAX: usize> Deserialize<'de> for Text<MAX> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        Self::read(&String::deserialize(from)?).map_err(D::Error::custom)
    }
}

/// Where Cloud or its web app is: a scheme and a host, and nothing after. Plain HTTP is only for this
/// computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Origin(String);

impl Origin {
    pub fn read(text: &str) -> Result<Self, Refused> {
        let is_origin = |url: &url::Url| {
            let is_local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
            url.origin().ascii_serialization() == text && (url.scheme() == "https" || url.scheme() == "http" && is_local)
        };
        let fits = text.len() <= 256 && url::Url::parse(text).is_ok_and(|url| is_origin(&url));
        fits.then(|| Self(text.into())).ok_or_else(|| malformed("not an origin"))
    }

    /// The origin of an address someone typed.
    pub fn in_address(address: &str) -> Result<Self> {
        Ok(Self::read(&url::Url::parse(address)?.origin().ascii_serialization())?)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// What passkeys of pages there belong to.
    pub fn host(&self) -> &str {
        let host = self.0.split_once("://").map_or("", |(_, host)| host);
        match host.rsplit_once(':') {
            Some((name, port)) if port.bytes().all(|byte| byte.is_ascii_digit()) => name,
            _ => host,
        }
    }
}

impl fmt::Display for Origin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for Origin {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        Self::read(&String::deserialize(from)?).map_err(D::Error::custom)
    }
}

/// Every number is one that JavaScript counts exactly.
const WHOLE: u64 = (1 << 53) - 1;

/// A number of at least `MIN`.
pub fn whole<'de, D: Deserializer<'de>, const MIN: u64>(from: D) -> Result<u64, D::Error> {
    let number = u64::deserialize(from)?;
    if (MIN..=WHOLE).contains(&number) { Ok(number) } else { Err(D::Error::custom("bad number")) }
}

/// A list of at most `MAX`.
pub fn few<'de, D: Deserializer<'de>, T: Deserialize<'de>, const MAX: usize>(from: D) -> Result<Vec<T>, D::Error> {
    let all = Vec::deserialize(from)?;
    if all.len() <= MAX { Ok(all) } else { Err(D::Error::custom("too many")) }
}
