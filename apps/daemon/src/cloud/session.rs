//! One browser's session with this computer, which Cloud passes on and can't read. It never waits and
//! knows nothing of sockets or time but what it's told. Messages are numbered each way, and the first
//! thing that's wrong ends it for good.
use anyhow::Result;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    codec::{Base64, Refused, Untrusted, malformed},
    contract::Sealed,
    door::SignedIn,
    seal::{open, seal},
};

/// The most that one message holds.
pub const LARGEST: usize = 1024 * 1024;
/// How long the other end may say nothing. It says that it's still there three times as often.
pub const SILENCE: u64 = 45_000;

/// The first byte of a message that's bytes. One that starts with anything else is JSON.
const BYTES: u8 = 0;

pub struct Session {
    from_browser: [u8; 32],
    to_browser: [u8; 32],
    heard: u64,
    said: u64,
    is_ready: bool,
    pub last_heard: u64,
}

/// What a browser says beside bytes.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Inner {
    Ready {},
    Heartbeat {
        #[expect(dead_code, reason = "only that it came counts")]
        at: u64,
    },
}

impl Session {
    /// With the first thing to tell the browser.
    pub fn start(signed_in: SignedIn, now: u64) -> (Self, Value) {
        let (from_browser, to_browser, pass) = signed_in.into_keys();
        let mut own = Self { from_browser, to_browser, heard: 0, said: 0, is_ready: false, last_heard: now };
        let ready = match pass {
            Some(pass) => json!({ "kind": "ready", "pass": pass }),
            None => json!({ "kind": "ready" }),
        };
        let ready = own.say(ready.to_string().into_bytes());
        (own, ready)
    }

    /// Whether the browser proved that it has the keys. Nothing it sends counts before.
    pub fn is_ready(&self) -> bool {
        self.is_ready
    }

    /// The bytes that came, if the browser said more than that it's there.
    pub fn hear(&mut self, frame: Untrusted, now: u64) -> Result<Option<Vec<u8>>, Refused> {
        let Sealed { seq, ciphertext } = frame.read()?;
        if seq != self.heard {
            return Err(Refused::new("bad_proof", "a message out of order"));
        }
        self.heard += 1;
        let mut plain = ciphertext.bytes();
        let iv = numbered(1, seq);
        open(&self.from_browser, iv, &iv, &mut plain).map_err(|()| Refused::new("bad_proof", "a message that doesn't open"))?;
        self.last_heard = self.last_heard.max(now);
        if plain.first() == Some(&BYTES) && self.is_ready {
            plain.remove(0);
            return Ok(Some(plain));
        }
        match (Untrusted::parse(&plain, LARGEST)?.read()?, self.is_ready) {
            (Inner::Ready {}, false) => self.is_ready = true,
            (Inner::Heartbeat { .. }, true) => {}
            _ => return Err(malformed("that isn't what comes next")),
        }
        Ok(None)
    }

    /// `bytes` are fewer than `LARGEST`.
    pub fn send(&mut self, bytes: &[u8]) -> Value {
        self.say([&[BYTES], bytes].concat())
    }

    pub fn heartbeat(&mut self, now: u64) -> Value {
        self.say(json!({ "kind": "heartbeat", "at": now }).to_string().into_bytes())
    }

    fn say(&mut self, mut plain: Vec<u8>) -> Value {
        let iv = numbered(2, self.said);
        seal(&self.to_browser, iv, &iv, &mut plain);
        let said = json!({ "type": "session:frame", "seq": self.said, "ciphertext": Base64::<17, { LARGEST + 16 }>::of(&plain) });
        self.said += 1;
        said
    }
}

fn numbered(way: u8, seq: u64) -> [u8; 12] {
    let mut iv = [0; 12];
    iv[0] = way;
    iv[4..].copy_from_slice(&seq.to_be_bytes());
    iv
}
