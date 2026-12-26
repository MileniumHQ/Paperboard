//! The one place that makes or checks a signature, a proof or a passkey's touch for Paperboard Cloud.
//! What's signed is always made here, from a purpose and what it's about, so what was signed for one
//! never counts for another. What a check accepts comes out as a type that only this file can make.
use anyhow::{Context, Result};
use aws_lc_rs::{
    agreement::{self, PrivateKey, UnparsedPublicKey as TheirX25519, X25519},
    encoding::{AsBigEndian, Curve25519SeedBin},
    hmac,
    kem::{Ciphertext, DecapsulationKey, EncapsulationKey, ML_KEM_768},
    signature::{self, Ed25519KeyPair, KeyPair, UnparsedPublicKey},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{
    codec::{Base64, Key, Origin, Refused, Untrusted, malformed},
    contract::{
        Auth, BrowserKey, BrowserPass, Cert, CoseKey, CredentialId, Endorsement, Envelope, FACTS, GRANT, Grant, Hello, KemKey, KemText, LinkAnswer, MEMBERS,
        Member, PASS, Passkey, READERS, SealPublicKey, SealedTo, Signature, SignedGrant, Touch,
    },
    seal::{open, seal, stretch},
};

/// How long a link may be answered.
const LINK: u64 = 10 * 60 * 1000;

// What's signed

/// The bytes that are signed or hashed: what for, then what about, as JSON without spaces. Every
/// computer, browser and service writes the same values as the same bytes.
fn words(what_for: &str, about: &[Value]) -> Vec<u8> {
    let all: Vec<Value> = std::iter::once(json!(what_for)).chain(about.iter().cloned()).collect();
    serde_json::to_vec(&all).expect("it is JSON")
}

fn digest(what_for: &str, about: &[Value]) -> Key {
    Key::of(&Sha256::digest(words(what_for, about)))
}

pub fn hash(bytes: impl AsRef<[u8]>) -> Key {
    Key::of(&Sha256::digest(bytes))
}

pub fn random() -> Result<Key> {
    let mut random = [0; 32];
    getrandom::fill(&mut random)?;
    Ok(Key::of(&random))
}

/// A computer's ID is made from its key, so nobody can list one with another's.
pub fn computer_id(key: &Key) -> Key {
    digest("pb-computer-id-v1", &[json!(key)])
}

/// What Cloud knows a computer by within one link.
pub fn link_id(mesh: &Key, computer: &Key) -> Key {
    digest("pb-link-id-v2", &[json!(mesh), json!(computer)])
}

fn members_digest(members: &[Member]) -> Key {
    let all: Vec<Value> = members.iter().map(|Member { key, life, gone }| format!("{key}.{life}.{}", u8::from(*gone)).into()).collect();
    digest("pb-members-v1", &all)
}

// Passkeys

/// Which passkeys a linked computer trusts, and the web app that they sign in.
#[derive(Clone, Debug, PartialEq)]
pub struct Trusted {
    pub passkeys: Vec<Passkey>,
    pub app: Origin,
}

impl Trusted {
    fn find(&self, id: &CredentialId) -> Result<&Passkey, Refused> {
        self.passkeys.iter().find(|known| known.credential_id == *id).ok_or_else(|| Refused::new("wrong_target", "not a passkey that this computer trusts"))
    }
}

enum PasskeyKey {
    P256(Vec<u8>),
    Ed25519(Vec<u8>),
}

/// A passkey's key, if computers may trust one like it. With RSA, anyone can make a key that fits a
/// signature they've seen, so Cloud could pass one off as someone's.
fn key_in(cose: &CoseKey) -> Result<PasskeyKey, Refused> {
    let bytes = cose.bytes();
    let fields = cose_fields(&bytes).ok_or_else(|| malformed("not a passkey's key"))?;
    let number =
        |name: i64| fields.iter().find(|(own, _)| *own == name).and_then(|(_, value)| if let Cose::Number(number) = value { Some(*number) } else { None });
    let part = |name: i64| {
        let found = fields.iter().find(|(own, _)| *own == name).and_then(|(_, value)| if let Cose::Bytes(bytes) = value { Some(*bytes) } else { None });
        found.filter(|bytes| bytes.len() == 32).ok_or_else(|| malformed("not a passkey's key"))
    };
    match (number(1), number(3), number(-1)) {
        (Some(2), Some(-7), Some(1)) => Ok(PasskeyKey::P256([&[4], part(-2)?, part(-3)?].concat())),
        (Some(1), Some(-8), Some(6)) => {
            let key = part(-2)?;
            is_strong(key)?;
            Ok(PasskeyKey::Ed25519(key.into()))
        }
        _ => Err(Refused::new("unsupported_algorithm", "only ES256 and Ed25519 passkeys can be trusted")),
    }
}

pub fn can_be_trusted(key: &CoseKey) -> bool {
    key_in(key).is_ok()
}

enum Cose<'a> {
    Number(i64),
    Bytes(&'a [u8]),
}

/// The fields of a key: numbers, and numbers or bytes, and nothing after them.
fn cose_fields(bytes: &[u8]) -> Option<Vec<(i64, Cose<'_>)>> {
    fn head(bytes: &[u8]) -> Option<(u8, usize, &[u8])> {
        let (first, rest) = bytes.split_first()?;
        let (length, rest) = match first & 31 {
            small @ 0..24 => (usize::from(small), rest),
            24 => (usize::from(*rest.first()?), &rest[1..]),
            25 => (usize::from(u16::from_be_bytes(rest.get(..2)?.try_into().ok()?)), &rest[2..]),
            _ => return None,
        };
        Some((first >> 5, length, rest))
    }
    fn value(bytes: &[u8]) -> Option<(Cose<'_>, &[u8])> {
        let (kind, number, rest) = head(bytes)?;
        match kind {
            0 => Some((Cose::Number(number as i64), rest)),
            1 => Some((Cose::Number(-1 - number as i64), rest)),
            2 => rest.split_at_checked(number).map(|(own, rest)| (Cose::Bytes(own), rest)),
            _ => None,
        }
    }
    let (5, count, mut rest) = head(bytes)? else { return None };
    let mut fields = Vec::new();
    for _ in 0..count {
        let (Cose::Number(name), after) = value(rest)? else { return None };
        let (value, after) = value(after)?;
        if fields.iter().any(|(known, _)| *known == name) {
            return None;
        }
        fields.push((name, value));
        rest = after;
    }
    rest.is_empty().then_some(fields)
}

/// Refuses Ed25519 keys that one signature can fit many messages with, and a second way to write one.
fn is_strong(key: &[u8]) -> Result<(), Refused> {
    const WEAK: [&str; 5] = [
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0100000000000000000000000000000000000000000000000000000000000000",
        "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
        "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
        "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    ];
    let mut key = key.to_vec();
    key[31] &= 0x7f;
    let is_past = key[31] == 0x7f && key[1..31].iter().all(|byte| *byte == 0xff) && key[0] >= 0xed;
    if is_past || WEAK.contains(&crate::group::hex(&key).as_str()) {
        return Err(Refused::new("unsupported_algorithm", "a weak Ed25519 key"));
    }
    Ok(())
}

/// Whether a passkey was touched, by someone it knows, for exactly `asked` and in that web app.
fn check_touch(touch: &Touch, key: &CoseKey, asked: &Key, app: &Origin) -> Result<(), Refused> {
    let bad = |why: &str| Refused::new("bad_signature", why);
    let answer = &touch.response;
    let client_data = answer.client_data.bytes();
    let said: Value = serde_json::from_slice(&client_data).map_err(|_| bad("the touch says nothing"))?;
    if said["type"] != "webauthn.get" || said["challenge"] != asked.as_str() {
        return Err(bad("a touch for something else"));
    }
    if said["origin"] != app.as_str() || said["crossOrigin"] == true {
        return Err(bad("a touch on another page"));
    }
    let data = answer.authenticator_data.bytes();
    if data[..32] != *Sha256::digest(app.host()) {
        return Err(bad("a touch for another site"));
    }
    // Someone was there, and it was who the passkey knows
    if data[32] & 5 != 5 {
        return Err(bad("a touch by nobody it knows"));
    }
    let signed = [data, Sha256::digest(&client_data).to_vec()].concat();
    let signature = answer.signature.bytes();
    let fits = match key_in(key)? {
        PasskeyKey::P256(key) if signature.len() == 64 => UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, key).verify(&signed, &signature),
        PasskeyKey::P256(key) => UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_ASN1, key).verify(&signed, &signature),
        PasskeyKey::Ed25519(key) => UnparsedPublicKey::new(&signature::ED25519, key).verify(&signed, &signature),
    };
    fits.map_err(|_| bad("the touch's signature doesn't fit"))
}

// This computer's keys

/// Its keys for Cloud, as they're kept.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeptKeys {
    /// Ed25519.
    identity: Key,
    x25519: Key,
    ml_kem: Base64<2400, 2400>,
    ml_kem_public: KemKey,
}

/// What this computer signs with for Cloud, and what others seal to it with.
pub struct Keys {
    signs: Ed25519KeyPair,
    x25519: PrivateKey,
    ml_kem: DecapsulationKey,
    /// What browsers and the group know it by.
    pub public: Key,
    pub seal_public: SealPublicKey,
    pub id: Key,
}

impl KeptKeys {
    pub fn make() -> Result<Self> {
        let made = || {
            let identity = Ed25519KeyPair::generate()?;
            let x25519 = PrivateKey::generate(&X25519)?;
            let seed: Curve25519SeedBin = x25519.as_be_bytes()?;
            let ml_kem = DecapsulationKey::generate(&ML_KEM_768)?;
            Ok::<_, aws_lc_rs::error::Unspecified>(Self {
                identity: Key::of(identity.seed()?.as_be_bytes()?.as_ref()),
                x25519: Key::of(seed.as_ref()),
                ml_kem: Base64::of(ml_kem.key_bytes()?.as_ref()),
                ml_kem_public: KemKey::of(ml_kem.encapsulation_key()?.key_bytes()?.as_ref()),
            })
        };
        made().context("no keys could be made")
    }

    pub fn open(&self) -> Result<Keys> {
        let signs = Ed25519KeyPair::from_seed_unchecked(&self.identity.bytes()).map_err(|_| malformed("the key that this computer signs with"))?;
        let x25519 = PrivateKey::from_private_key(&X25519, &self.x25519.bytes()).map_err(|_| malformed("the key that others seal with"))?;
        let ml_kem = DecapsulationKey::new(&ML_KEM_768, &self.ml_kem.bytes()).map_err(|_| malformed("the other key that others seal with"))?;
        let public = Key::of(signs.public_key().as_ref());
        let own = x25519.compute_public_key().context("the key that others seal with")?;
        let seal_public = SealPublicKey::of(&[own.as_ref(), &self.ml_kem_public.bytes()].concat());
        Ok(Keys { id: computer_id(&public), signs, x25519, ml_kem, public, seal_public })
    }
}

impl Keys {
    fn sign(&self, message: &[u8]) -> Signature {
        Signature::of(self.signs.sign(message).as_ref())
    }

    /// This computer's word that another belongs to its group, in this life of its line.
    pub fn certify(&self, key: &Key, life: u64, expires_at: u64) -> Cert {
        let signature = self.sign(&words("pb-computer-cert-v1", &[json!(key), json!(life), json!(expires_at)]));
        Cert { issuer: self.public.clone(), life, expires_at, signature }
    }
}

fn check_computer(key: &Key, message: &[u8], signature: &Signature) -> Result<(), Refused> {
    is_strong(&key.bytes())?;
    let fits = UnparsedPublicKey::new(&signature::ED25519, key.bytes()).verify(message, &signature.bytes());
    fits.map_err(|_| Refused::new("bad_signature", "a computer's signature doesn't fit"))
}

/// Which key a computer of the group has, by its ID for Cloud.
pub type Find<'a> = &'a dyn Fn(&Key) -> Option<Key>;

fn find(who: Find, id: &Key) -> Result<Key, Refused> {
    who(id).filter(|key| computer_id(key) == *id).ok_or_else(|| Refused::new("wrong_target", "not a computer of this group"))
}

// Linking

/// A link that waits for its touch. Its secret is on the page that asks for the touch, which Cloud
/// never hears of, so only an answer from there can hold it.
pub struct PendingLink {
    secret: Key,
    pub secret_hash: Key,
    pub members: Vec<Member>,
    pub members_digest: Key,
    pub cloud: Origin,
    pub app: Origin,
    pub expires_at: u64,
}

impl PendingLink {
    pub fn new(mut members: Vec<Member>, cloud: Origin, app: Origin, now: u64) -> Result<Self> {
        members.sort_by(|a, b| a.key.cmp(&b.key));
        members.truncate(MEMBERS);
        let secret = random()?;
        Ok(Self {
            secret_hash: digest("pb-link-secret-v1", &[json!(secret)]),
            members_digest: members_digest(&members),
            secret,
            members,
            cloud,
            app,
            expires_at: now + LINK,
        })
    }

    /// What goes after `#` in the address of the page.
    pub fn fragment(&self) -> String {
        format!("pb1.{}.{}", self.secret, self.members_digest)
    }

    /// What both that page and this computer show.
    pub fn code(&self) -> String {
        const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
        let bytes = digest("pb-user-code-v1", &[json!(self.secret)]).bytes();
        let bits = bytes[..5].iter().fold(0_u64, |bits, byte| bits << 8 | u64::from(*byte));
        let all: String = (0..8).rev().map(|place| char::from(LETTERS[(bits >> (place * 5)) as usize & 31])).collect();
        format!("{}-{}", &all[..4], &all[4..])
    }

    /// Checks what Cloud passed on as the page's answer, once.
    pub fn check(self, answer: Untrusted, approval: &Key, now: u64) -> Result<Linked, Refused> {
        if now > self.expires_at {
            return Err(Refused::new("expired", "the link wasn't answered in time"));
        }
        let answer: LinkAnswer = answer.read()?;
        let LinkAnswer { approval_id, nonce, credential_id, public_key_cose, assertion, proof } = answer;
        if approval_id != *approval {
            return Err(Refused::new("wrong_target", "the answer to something else"));
        }
        let touch = &assertion.response;
        let proven = words(
            "pb-link-proof-v2",
            &[
                json!(approval_id),
                json!(nonce),
                json!(self.members_digest),
                json!(credential_id),
                json!(public_key_cose),
                json!(touch.client_data),
                json!(touch.authenticator_data),
                json!(touch.signature),
            ],
        );
        hmac::verify(&hmac::Key::new(hmac::HMAC_SHA256, &self.secret.bytes()), &proven, &proof.bytes())
            .map_err(|_| Refused::new("bad_proof", "the answer isn't from the page that this computer opened"))?;
        if assertion.raw_id != credential_id {
            return Err(Refused::new("wrong_target", "a touch of another passkey"));
        }
        let asked = digest("pb-link-v2", &[json!(approval_id), json!(nonce), json!(self.secret_hash), json!(self.members_digest)]);
        check_touch(&assertion, &public_key_cose, &asked, &self.app)?;
        Ok(Linked {
            passkey: Passkey { credential_id: credential_id.clone(), public_key_cose },
            endorsement: Endorsement { approval_id, nonce, secret_hash: self.secret_hash, members: self.members, credential_id, assertion },
            cloud: self.cloud,
            app: self.app,
        })
    }
}

/// A link that its owner's passkey was touched for.
pub struct Linked {
    passkey: Passkey,
    endorsement: Endorsement,
    cloud: Origin,
    app: Origin,
}

impl Linked {
    pub fn passkey(&self) -> &Passkey {
        &self.passkey
    }

    pub fn cloud(&self) -> &Origin {
        &self.cloud
    }

    pub fn app(&self) -> &Origin {
        &self.app
    }

    /// For Cloud, which other browsers get it from.
    pub fn into_endorsement(self) -> Endorsement {
        self.endorsement
    }
}

// Sessions

/// A browser's session with this computer, until it has signed in.
pub struct Pending {
    digest: Key,
    /// What both ends know, and nobody between them.
    shared: Vec<u8>,
}

/// A session that a trusted passkey opened, with a touch or a pass from one.
pub struct SignedIn {
    digest: Key,
    shared: Vec<u8>,
    pass: Option<BrowserPass>,
}

impl SignedIn {
    /// The keys of both ways, from the browser and to it, and a pass for the browser to keep when it
    /// was a touch.
    pub fn into_keys(self) -> ([u8; 32], [u8; 32], Option<BrowserPass>) {
        let key = |way: &[u8]| stretch(&self.shared, &self.digest.bytes(), way);
        (key(b"pb-session-c2d-v1"), key(b"pb-session-d2c-v1"), self.pass)
    }
}

impl Pending {
    /// Answers a browser's hello, with what's said back.
    pub fn answer(hello: Untrusted, keys: &Keys, members: &[Member], trusted: &Trusted) -> Result<(Self, Value), Refused> {
        let Hello { computer_id, x25519, ml_kem } = hello.read()?;
        if computer_id != keys.id {
            return Err(Refused::new("wrong_target", "a session with another computer"));
        }
        let failed = |_| malformed("this session's keys");
        let own = PrivateKey::generate(&X25519).map_err(failed)?;
        let own_public = Key::of(own.compute_public_key().map_err(failed)?.as_ref());
        let theirs = EncapsulationKey::new(&ML_KEM_768, &ml_kem.bytes()).map_err(|_| malformed("this session's keys"))?;
        let (ciphertext, secret) = theirs.encapsulate().map_err(failed)?;
        let shared = [agree(&own, &x25519)?, secret.as_ref().to_vec()].concat();
        let nonce = random().map_err(malformed)?;
        let ciphertext = KemText::of(ciphertext.as_ref());
        let digest = digest(
            "pb-session-v2",
            &[
                json!(computer_id),
                json!(keys.public),
                json!(nonce),
                json!(x25519),
                json!(ml_kem),
                json!(own_public),
                json!(ciphertext),
                json!(members_digest(members)),
            ],
        );
        let said = json!({
            "type": "session:daemon_hello",
            "daemonNonce": nonce,
            "x25519": own_public,
            "mlKemCiphertext": ciphertext,
            "members": members,
            "signature": keys.sign(&words("pb-session-daemon-v1", &[json!(digest)])),
            // Only a hint, for the browser to ask for the right one
            "controllerIds": trusted.passkeys.iter().map(|passkey| &passkey.credential_id).collect::<Vec<_>>(),
        });
        Ok((Self { digest, shared }, said))
    }

    /// Checks a touch, or a pass from one: that its passkey is trusted, a computer of the group gave
    /// it, after `not_before`, and the browser it was given to signed this session.
    pub fn sign_in(self, auth: Untrusted, keys: &Keys, trusted: &Trusted, who: Find, not_before: u64, now: u64) -> Result<SignedIn, Refused> {
        let pass = match auth.read()? {
            Auth::Touch(touch) => {
                let passkey = trusted.find(&touch.assertion.raw_id)?;
                let asked = digest("pb-session-client-v3", &[json!(self.digest), json!(touch.browser_key)]);
                check_touch(&touch.assertion, &passkey.public_key_cose, &asked, &trusted.app)?;
                let expires_at = now + PASS;
                let signature = keys.sign(&pass_words(&keys.id, &passkey.credential_id, &touch.browser_key, expires_at));
                Some(BrowserPass {
                    computer_id: keys.id.clone(),
                    credential_id: passkey.credential_id.clone(),
                    browser_key: touch.browser_key,
                    expires_at,
                    signature,
                })
            }
            Auth::Pass(auth) => {
                let pass = auth.pass;
                if pass.expires_at <= now || pass.expires_at.saturating_sub(PASS) < not_before {
                    return Err(Refused::new("expired", "the browser's pass is over"));
                }
                trusted.find(&pass.credential_id)?;
                let issuer = find(who, &pass.computer_id)?;
                check_computer(&issuer, &pass_words(&pass.computer_id, &pass.credential_id, &pass.browser_key, pass.expires_at), &pass.signature)?;
                let signed = words("pb-session-browser-v1", &[json!(self.digest)]);
                let browser = UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, pass.browser_key.bytes());
                browser.verify(&signed, &auth.signature.bytes()).map_err(|_| Refused::new("bad_signature", "another browser's pass"))?;
                None
            }
        };
        Ok(SignedIn { digest: self.digest, shared: self.shared, pass })
    }
}

fn pass_words(computer: &Key, passkey: &CredentialId, browser: &BrowserKey, expires_at: u64) -> Vec<u8> {
    words("pb-browser-pass-v2", &[json!(computer), json!(passkey), json!(browser), json!(expires_at)])
}

/// What only these two know. A key that would make it the same for everyone is refused.
fn agree(own: &PrivateKey, theirs: &Key) -> Result<Vec<u8>, Refused> {
    let weak = Refused::new("bad_proof", "a key that keeps nothing secret");
    let shared = agreement::agree(own, TheirX25519::new(&X25519, theirs.bytes()), weak.clone(), |shared| Ok(shared.to_vec()))?;
    if shared.iter().all(|byte| *byte == 0) { Err(weak) } else { Ok(shared) }
}

// What an AI app may do

/// What an AI app may do here, as a trusted passkey signed it.
#[derive(Clone)]
pub struct Granted {
    grant: Grant,
    passkey: CredentialId,
}

impl Granted {
    pub fn check(signed: SignedGrant, trusted: &Trusted, own: &Key, now: u64) -> Result<Self, Refused> {
        let SignedGrant { grant, credential_id, assertion } = signed;
        if grant.computer_id != *own {
            return Err(Refused::new("wrong_target", "a grant for another computer"));
        }
        if grant.expires_at <= now {
            return Err(Refused::new("expired", "the grant is over"));
        }
        if grant.expires_at > now + GRANT {
            return Err(malformed("a grant that lasts too long"));
        }
        let passkey = trusted.find(&credential_id)?;
        if assertion.raw_id != credential_id {
            return Err(Refused::new("wrong_target", "a touch of another passkey"));
        }
        let Grant { grant_id, computer_id, client_name, scopes, expires_at } = &grant;
        let asked = digest("pb-mcp-grant-v2", &[json!(grant_id), json!(computer_id), json!(client_name), json!(scopes), json!(expires_at)]);
        check_touch(&assertion, &passkey.public_key_cose, &asked, &trusted.app)?;
        Ok(Self { grant, passkey: credential_id })
    }

    pub fn grant(&self) -> &Grant {
        &self.grant
    }

    pub fn passkey(&self) -> &CredentialId {
        &self.passkey
    }
}

// What a computer leaves for the others

/// What one computer of the group said to this one.
pub struct Said {
    by: Key,
    version: u64,
    facts: Untrusted,
}

impl Said {
    pub fn by(&self) -> &Key {
        &self.by
    }

    pub fn version(&self) -> u64 {
        self.version
    }

    pub fn into_facts(self) -> Untrusted {
        self.facts
    }
}

fn facts_key(shared: &[u8], from: &Key, version: u64, to: (&Key, &Key, &KemText)) -> [u8; 32] {
    stretch(shared, &words("pb-facts-key-v1", &[json!(from), json!(version), json!(to.0), json!(to.1), json!(to.2)]), b"")
}

fn facts_about(from: &Key, version: u64) -> Vec<u8> {
    words("pb-facts-aad-v1", &[json!(from), json!(version)])
}

fn facts_words(all: &Envelope) -> Vec<u8> {
    let to = all.to.iter().map(|to| format!("{}.{}.{}.{}", to.computer_id, to.x25519, to.ml_kem_ciphertext, to.key).into()).collect();
    words("pb-facts-v1", &[json!(all.computer_id), json!(all.version), json!(all.updated_at), Value::Array(to), json!(all.iv), json!(all.ciphertext)])
}

/// Each wrapping key is used once.
const WRAP: [u8; 12] = [0; 12];

/// Seals what this computer says to each of `to`, and signs it. Of two, the higher version counts.
pub fn seal_facts(facts: &Value, version: u64, now: u64, keys: &Keys, to: &[(Key, SealPublicKey)]) -> Result<Envelope> {
    let mut plain = serde_json::to_vec(facts)?;
    anyhow::ensure!(plain.len() <= FACTS && to.len() <= READERS, "this computer knows more than Cloud passes on");
    let content = random()?.bytes();
    let to = to.iter().map(|(id, key)| {
        let key = key.bytes();
        let (theirs, their_kem) = key.split_at(32);
        let own = PrivateKey::generate(&X25519)?;
        let (ciphertext, secret) = EncapsulationKey::new(&ML_KEM_768, their_kem).ok().context("another computer's key")?.encapsulate()?;
        let (x25519, ciphertext) = (Key::of(own.compute_public_key()?.as_ref()), KemText::of(ciphertext.as_ref()));
        let shared = [agree(&own, &Key::of(theirs))?, secret.as_ref().to_vec()].concat();
        let key = facts_key(&shared, &keys.id, version, (id, &x25519, &ciphertext));
        let mut wrapped = content.clone();
        seal(&key, WRAP, b"", &mut wrapped);
        Ok(SealedTo { computer_id: id.clone(), x25519, ml_kem_ciphertext: ciphertext, key: Base64::of(&wrapped) })
    });
    let to = to.collect::<Result<_>>()?;
    let mut iv = [0; 12];
    getrandom::fill(&mut iv)?;
    seal(content[..].try_into()?, iv, &facts_about(&keys.id, version), &mut plain);
    let unsigned = Signature::of(&[0; 64]);
    let mut all =
        Envelope { computer_id: keys.id.clone(), version, updated_at: now, to, iv: Base64::of(&iv), ciphertext: Base64::of(&plain), signature: unsigned };
    all.signature = keys.sign(&facts_words(&all));
    Ok(all)
}

/// Opens what a computer of the group sealed to this one.
pub fn open_facts(all: &Envelope, keys: &Keys, who: Find) -> Result<Said, Refused> {
    let signer = find(who, &all.computer_id)?;
    check_computer(&signer, &facts_words(all), &all.signature)?;
    let mine = all.to.iter().find(|to| to.computer_id == keys.id).ok_or_else(|| Refused::new("wrong_target", "not for this computer"))?;
    let shut = |()| Refused::new("bad_signature", "it wasn't sealed to this computer");
    let secret = keys.ml_kem.decapsulate(Ciphertext::from(&mine.ml_kem_ciphertext.bytes()[..])).map_err(|_| shut(()))?;
    let shared = [agree(&keys.x25519, &mine.x25519)?, secret.as_ref().to_vec()].concat();
    let key = facts_key(&shared, &all.computer_id, all.version, (&mine.computer_id, &mine.x25519, &mine.ml_kem_ciphertext));
    let mut content = mine.key.bytes();
    open(&key, WRAP, b"", &mut content).map_err(shut)?;
    let mut plain = all.ciphertext.bytes();
    let content: [u8; 32] = content[..].try_into().map_err(|_| shut(()))?;
    let iv = all.iv.bytes()[..].try_into().expect("its length was checked");
    open(&content, iv, &facts_about(&all.computer_id, all.version), &mut plain).map_err(shut)?;
    Ok(Said { by: all.computer_id.clone(), version: all.version, facts: Untrusted::parse(&plain, FACTS)? })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a passkey writes: a map of a kind, an algorithm, a curve and the key's own part.
    fn ed25519(key: &str, more: &[u8]) -> CoseKey {
        let key: Vec<u8> = (0..32).map(|at| u8::from_str_radix(&key[at * 2..at * 2 + 2], 16).unwrap()).collect();
        CoseKey::of(&[&[0xa4, 1, 1, 3, 0x27, 0x20, 6, 0x21, 0x58, 32], &key[..], more].concat())
    }

    #[test]
    fn keys_that_fit_more_than_one_signature_are_never_trusted() {
        let good = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
        assert!(can_be_trusted(&ed25519(good, &[])));
        assert!(!can_be_trusted(&ed25519(good, &[0])), "something after it");
        for weak in [
            "0100000000000000000000000000000000000000000000000000000000000000",
            "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
            // The same with its sign, and written another way
            "0100000000000000000000000000000000000000000000000000000000000080",
            "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
        ] {
            assert!(!can_be_trusted(&ed25519(weak, &[])), "{weak}");
        }
        // RSA: kind 3, algorithm -257
        assert!(!can_be_trusted(&CoseKey::of(&[&[0xa4, 1, 3, 3, 0x39, 1, 0, 0x20, 0x58, 32], &[7; 32][..], &[0x21, 0x43, 1, 0, 1]].concat())));
    }
}
