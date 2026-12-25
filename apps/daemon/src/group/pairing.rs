//! Adding a computer with a code of six digits, which never leaves either one. Each proves to the
//! other that it knows the code (OPAQUE, RFC 9807), with the certificate the new computer was shown
//! as part of the proof. Someone in between shows a certificate of their own, so what they pass on
//! proves nothing, and there's nothing in it to guess the code by later. One try is one guess.
//!
//! The settings are v0.5's, whose library is this one built for JavaScript.
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv6Addr},
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, bail};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64URL};
use opaque_ke::{
    CipherSuite, ClientLogin, ClientLoginFinishParameters, ClientRegistration, ClientRegistrationFinishParameters, CredentialFinalization, CredentialRequest,
    CredentialResponse, Identifiers, Ristretto255, ServerLogin, ServerLoginParameters, ServerRegistration, ServerSetup, TripleDh,
};
use paper::Trouble;
use rand::rngs::OsRng;

/// How long a code shows.
pub const SHOWN: Duration = Duration::from_secs(10 * 60);
/// How long an address waits after a guess, and from the third on.
const WAIT: Duration = Duration::from_secs(5);
const LONG_WAIT: Duration = Duration::from_secs(30);
const PER_ADDRESS: u32 = 10;
const IN_ALL: u32 = 100;
const USER: &[u8] = b"pairing";

struct Suite;

impl CipherSuite for Suite {
    type OprfCs = Ristretto255;
    type KeyExchange = TripleDh<Ristretto255, sha2_opaque::Sha512>;
    type Ksf = Argon2<'static>;
}

/// Whoever is at the other end knew the code, and has the certificate it showed. Only this file
/// makes one.
pub struct Paired(());

/// A code that shows on this computer.
pub struct Code {
    pub digits: String,
    until: Instant,
    /// This computer's certificate, as `Cert::fingerprint` says it.
    fingerprint: String,
    setup: ServerSetup<Suite>,
    record: ServerRegistration<Suite>,
    guesses: HashMap<IpAddr, (u32, Instant)>,
    all_guesses: u32,
}

/// A guess that was answered, and may turn out right.
pub struct Guess {
    login: ServerLogin<Suite>,
    digits: String,
}

impl Code {
    pub fn new(fingerprint: String) -> Result<Self> {
        let mut random = [0; 8];
        getrandom::fill(&mut random)?;
        Self::with((100_000 + u64::from_le_bytes(random) % 900_000).to_string(), fingerprint)
    }

    fn with(digits: String, fingerprint: String) -> Result<Self> {
        let failed = |error| anyhow!("can't make a pairing code: {error:?}");
        let setup = ServerSetup::<Suite>::new(&mut OsRng);
        let asked = ClientRegistration::<Suite>::start(&mut OsRng, digits.as_bytes()).map_err(failed)?;
        let answer = ServerRegistration::<Suite>::start(&setup, asked.message, USER).map_err(failed)?;
        let slow = stretching();
        let how = ClientRegistrationFinishParameters::new(names(&fingerprint), Some(&slow));
        let record = asked.state.finish(&mut OsRng, digits.as_bytes(), answer.message, how).map_err(failed)?;
        Ok(Self {
            digits,
            until: Instant::now() + SHOWN,
            fingerprint,
            setup,
            record: ServerRegistration::finish(record.message),
            guesses: HashMap::new(),
            all_guesses: 0,
        })
    }

    /// Answers a guess. It counts as wrong until `Guess::check`, since whoever made it can tell from
    /// the answer. Returns how long that address waits before its next.
    pub fn answer(&mut self, request: &str, from: IpAddr) -> Result<(String, Duration, Guess)> {
        let (made, wait_until) = self.guesses.get(&whose(from)).copied().unwrap_or((0, Instant::now()));
        let left = wait_until.saturating_duration_since(Instant::now());
        if self.is_over() || self.all_guesses >= IN_ALL {
            bail!(Trouble::NoCode);
        } else if made >= PER_ADDRESS {
            bail!(Trouble::TooManyGuesses);
        } else if !left.is_zero() {
            bail!(Trouble::Wait { seconds: left.as_secs() as u32 + 1 });
        }
        let wait = if made + 1 >= 3 { LONG_WAIT } else { WAIT };
        self.guesses.insert(whose(from), (made + 1, Instant::now() + wait));
        self.all_guesses += 1;
        let request = BASE64URL.decode(request).ok().and_then(|bytes| CredentialRequest::deserialize(&bytes).ok()).context("That isn't a pairing request.")?;
        let how = ServerLoginParameters { context: None, identifiers: names(&self.fingerprint) };
        let answer =
            ServerLogin::start(&mut OsRng, &self.setup, Some(self.record.clone()), request, USER, how).map_err(|_| anyhow!("That isn't a pairing request."))?;
        Ok((BASE64URL.encode(answer.message.serialize()), wait, Guess { login: answer.state, digits: self.digits.clone() }))
    }

    /// How much longer it shows.
    pub fn left(&self) -> Duration {
        self.until.saturating_duration_since(Instant::now())
    }

    pub fn is_over(&self) -> bool {
        self.until <= Instant::now()
    }

    /// Whether the guess was right. A code lets one computer in, so it's over when it was.
    pub fn check(code: &mut Option<Self>, guess: Guess, finish: &str) -> Result<Paired> {
        let shown = code.as_ref().filter(|code| code.digits == guess.digits && !code.is_over()).ok_or(Trouble::NoCode)?;
        let how = ServerLoginParameters { context: None, identifiers: names(&shown.fingerprint) };
        BASE64URL
            .decode(finish)
            .ok()
            .and_then(|bytes| CredentialFinalization::deserialize(&bytes).ok())
            .and_then(|finish| guess.login.finish(finish, how).ok())
            .ok_or(Trouble::WrongCode { wait: WAIT.as_secs() as u32 })?;
        *code = None;
        Ok(Paired(()))
    }
}

/// A code that was typed on this computer.
pub struct Typed {
    digits: String,
    login: ClientLogin<Suite>,
}

impl Typed {
    /// Returns the request for the computer that shows the code.
    pub fn new(code: &str) -> Result<(Self, String)> {
        let digits: String = code.chars().filter(|digit| !digit.is_whitespace()).collect();
        let started = ClientLogin::<Suite>::start(&mut OsRng, digits.as_bytes()).map_err(|error| anyhow!("can't start pairing: {error:?}"))?;
        Ok((Self { digits, login: started.state }, BASE64URL.encode(started.message.serialize())))
    }

    /// The proof for the other computer, with this one that it's really the one that shows the
    /// code. `None` when the code is wrong or someone is in between.
    pub fn finish(self, answer: &str, fingerprint: &str) -> Option<(String, Paired)> {
        let answer = CredentialResponse::deserialize(&BASE64URL.decode(answer).ok()?).ok()?;
        let slow = stretching();
        let how = ClientLoginFinishParameters::new(None, names(fingerprint), Some(&slow));
        let done = self.login.finish(&mut OsRng, self.digits.as_bytes(), answer, how).ok()?;
        Some((BASE64URL.encode(done.message.serialize()), Paired(())))
    }
}

fn names(fingerprint: &str) -> Identifiers<'_> {
    Identifiers { client: Some(USER), server: Some(fingerprint.as_bytes()) }
}

fn stretching() -> Argon2<'static> {
    Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::new(8192, 1, 1, None).expect("these are in range"))
}

/// Who is guessing. A network hands out IPv6 addresses by the /64, so one of those is one guesser.
fn whose(address: IpAddr) -> IpAddr {
    match address.to_canonical() {
        IpAddr::V6(address) => IpAddr::V6(Ipv6Addr::from_bits(address.to_bits() >> 64 << 64)),
        address => address,
    }
}
