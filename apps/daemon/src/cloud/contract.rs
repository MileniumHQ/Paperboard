//! The shapes of what crosses Cloud, which v0.5 and Cloud's own services have too
//! (`packages/paperapi/src/cloud/trust/contract.ts`). An unknown field is a mistake.
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};
use serde_json::Value;

use super::codec::{Base64, Key, Origin, Text, few, whole};

pub type Signature = Base64<64, 64>;
pub type CredentialId = Base64<16, 1023>;
/// A passkey's public key, as passkeys write it (COSE).
pub type CoseKey = Base64<32, 600>;
/// A browser's own P-256 key: 4, x, y.
pub type BrowserKey = Base64<65, 65>;
pub type KemKey = Base64<1184, 1184>;
pub type KemText = Base64<1088, 1088>;
/// X25519, then ML-KEM-768.
pub type SealPublicKey = Base64<1216, 1216>;

const DAY: u64 = 24 * 60 * 60 * 1000;
/// How long a browser stays unlocked after one touch.
pub const PASS: u64 = 7 * DAY;
/// How long one computer's word that another belongs to it counts.
pub const CERT: u64 = 30 * DAY;
/// The longest a grant may last.
pub const GRANT: u64 = 90 * DAY;
pub const PASSKEYS: usize = 32;
pub const MEMBERS: usize = 256;
/// What a computer may leave for the others, before it's sealed, and how many it's sealed to.
pub const FACTS: usize = 384 * 1024;
pub const READERS: usize = 64;
/// With the 16 bytes that sealing adds.
const SEALED_FACTS: usize = FACTS + 16;

/// A touch of a passkey.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Touch {
    pub id: Text<1400>,
    pub raw_id: CredentialId,
    #[serde(rename = "type")]
    pub kind: PublicKey,
    pub response: TouchAnswer,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum PublicKey {
    #[serde(rename = "public-key")]
    PublicKey,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TouchAnswer {
    #[serde(rename = "clientDataJSON")]
    pub client_data: Base64<32, 2048>,
    #[serde(rename = "authenticatorData")]
    pub authenticator_data: Base64<37, 1024>,
    pub signature: Base64<64, 512>,
    #[serde(rename = "userHandle", default, skip_serializing_if = "Option::is_none")]
    pub user_handle: Option<Base64<1, 64>>,
}

/// A passkey that a computer trusts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Passkey {
    pub credential_id: CredentialId,
    pub public_key_cose: CoseKey,
}

/// A computer of the group by its key for Cloud: the life of its line, and whether that ended.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Member {
    pub key: Key,
    #[serde(deserialize_with = "whole::<_, 1>")]
    pub life: u64,
    pub gone: bool,
}

/// A computer's word that a browser's key stands for a passkey for a while.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowserPass {
    /// Who says so.
    pub computer_id: Key,
    pub credential_id: CredentialId,
    pub browser_key: BrowserKey,
    #[serde(deserialize_with = "whole::<_, 0>")]
    pub expires_at: u64,
    pub signature: Signature,
}

/// What a link's touch comes to, which only this computer can check.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkAnswer {
    pub approval_id: Key,
    pub nonce: Key,
    pub credential_id: CredentialId,
    pub public_key_cose: CoseKey,
    pub assertion: Touch,
    pub proof: Key,
}

/// A link's touch, which Cloud keeps for browsers: the passkey covered these computers.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Endorsement {
    pub approval_id: Key,
    pub nonce: Key,
    pub secret_hash: Key,
    pub members: Vec<Member>,
    pub credential_id: CredentialId,
    pub assertion: Touch,
}

/// A computer's word (`issuer`) that the one it's listed with belongs to it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cert {
    pub issuer: Key,
    pub life: u64,
    pub expires_at: u64,
    pub signature: Signature,
}

/// What Cloud lists a computer with.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub computer_id: Key,
    pub link_id: Key,
    pub identity_public_key: Key,
    pub mesh_id: Key,
    pub daemon_token_hash: Key,
    pub controller_count: usize,
    pub name: Text<80>,
    pub os: Text<32>,
    pub arch: Text<32>,
    pub daemon_version: Text<32>,
    /// From whoever lists it, unless that's itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cert: Option<Cert>,
}

/// What an AI app may do on one computer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Grant {
    pub grant_id: Key,
    pub computer_id: Key,
    pub client_name: Text<80>,
    #[serde(deserialize_with = "scopes")]
    pub scopes: Vec<String>,
    #[serde(deserialize_with = "whole::<_, 1>")]
    pub expires_at: u64,
}

/// Each once, in order.
fn scopes<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<String>, D::Error> {
    let all: Vec<String> = few::<_, _, 32>(from)?;
    let fits = |scope: &String| {
        scope.len() <= 64
            && scope.starts_with(|first: char| first.is_ascii_lowercase())
            && scope.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'_' | b':' | b'.' | b'-'))
    };
    if all.iter().all(fits) && all.is_sorted_by(|a, b| a < b) { Ok(all) } else { Err(D::Error::custom("bad scopes")) }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignedGrant {
    pub grant: Grant,
    pub credential_id: CredentialId,
    pub assertion: Touch,
}

/// One MCP message that Cloud passes on.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Forward {
    pub id: Key,
    pub grant: SignedGrant,
    pub payload: Value,
}

/// What a computer leaves with Cloud for the others: sealed to each of them, and signed.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Envelope {
    pub computer_id: Key,
    #[serde(deserialize_with = "whole::<_, 1>")]
    pub version: u64,
    #[serde(deserialize_with = "whole::<_, 0>")]
    pub updated_at: u64,
    #[serde(deserialize_with = "few::<_, _, READERS>")]
    pub to: Vec<SealedTo>,
    pub iv: Base64<12, 12>,
    pub ciphertext: Base64<16, SEALED_FACTS>,
    pub signature: Signature,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SealedTo {
    pub computer_id: Key,
    pub x25519: Key,
    pub ml_kem_ciphertext: KemText,
    /// The key that the rest is sealed with.
    pub key: Base64<48, 48>,
}

// A session

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Hello {
    pub computer_id: Key,
    pub x25519: Key,
    pub ml_kem: KemKey,
}

/// What a browser signs in to a computer with.
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Auth {
    Pass(PassAuth),
    Touch(TouchAuth),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PassAuth {
    pub pass: BrowserPass,
    pub signature: Signature,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TouchAuth {
    pub assertion: Touch,
    /// The key it wants a pass for.
    pub browser_key: BrowserKey,
}

/// One sealed message, numbered from 0 each way.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sealed {
    #[serde(deserialize_with = "whole::<_, 0>")]
    pub seq: u64,
    pub ciphertext: Base64<17, { super::session::LARGEST + 16 }>,
}

// Lines of the list that the group shares

/// Where the group is linked, and what Cloud groups its computers by: another one with each link.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkLine {
    pub mesh_id: Key,
    pub cloud_origin: Origin,
    pub app_origin: Origin,
    /// Only a label.
    pub account_id: Text<200>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasskeyLine {
    /// The link that it's trusted for.
    pub mesh_id: Key,
    pub credential_id: CredentialId,
    pub public_key_cose: CoseKey,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RevokedLine {
    #[serde(deserialize_with = "whole::<_, 0>")]
    pub until: u64,
}

/// What a computer's own line says for Cloud.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub identity_public_key: Key,
    pub daemon_token_hash: Key,
    pub seal_public_key: SealPublicKey,
    pub os: Text<64>,
    pub arch: Text<32>,
    pub daemon_version: Text<64>,
}
