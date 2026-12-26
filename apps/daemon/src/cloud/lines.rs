//! What Cloud needs of the list that the group shares: which computers there are, and one line for the
//! link, one for each passkey that's trusted for it, and one for each grant that was taken back.
//!
//! A passkey counts while its line and the link it names both stand, so ending the link ends all of
//! them on every computer. Only `trust` writes these lines; the rest of the group hands them on.
use std::collections::BTreeMap;

use anyhow::Result;
use serde::de::DeserializeOwned;

use super::{
    codec::{Key, Untrusted},
    contract::{Facts, LinkLine, MEMBERS, Member, PASSKEYS, Passkey, PasskeyLine, RevokedLine},
    door::{self, Trusted, can_be_trusted},
};
use crate::group::{Line, Lines, print_of};

pub const LINK: &str = "cloud/link";
const PASSKEY: &str = "cloud/passkey/";
const REVOKED: &str = "cloud/revoked/";

pub fn passkey_line(id: &super::contract::CredentialId) -> String {
    format!("{PASSKEY}{}", door::hash(id.as_str()))
}

pub fn revoked_line(grant: &Key) -> String {
    format!("{REVOKED}{grant}")
}

fn read<T: DeserializeOwned>(line: &Line) -> Option<T> {
    Untrusted::of(line.value.clone()).read().ok()
}

/// Whether a line about Cloud can say what its name promises. One of a kind this version doesn't know
/// is kept and handed on.
pub fn makes_sense(line: &Line) -> bool {
    if line.key == LINK {
        read::<LinkLine>(line).is_some()
    } else if let Some(grant) = line.key.strip_prefix(REVOKED) {
        Key::read(grant).is_ok() && read::<RevokedLine>(line).is_some()
    } else if line.key.starts_with(PASSKEY) {
        read::<PasskeyLine>(line).is_some_and(|own| line.key == passkey_line(&own.credential_id) && can_be_trusted(&own.public_key_cose))
    } else {
        line.value.is_object()
    }
}

/// What a computer's own line says for Cloud.
pub fn facts(line: &Line) -> Option<Facts> {
    serde_json::from_value(line.value.get("cloud")?.clone()).ok()
}

/// The link, with the passkeys that count.
#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    pub at: LinkLine,
    pub trusted: Trusted,
}

pub fn link(lines: &Lines) -> Option<Link> {
    let at: LinkLine = read(lines.get(LINK).filter(|line| !line.gone)?)?;
    let own = lines.range(PASSKEY.to_string()..).map(|(_, line)| line).take_while(|line| line.key.starts_with(PASSKEY));
    let standing = own.filter(|line| !line.gone && makes_sense(line)).filter_map(read::<PasskeyLine>).filter(|own| own.mesh_id == at.mesh_id);
    let mut passkeys: Vec<_> = standing.map(|own| Passkey { credential_id: own.credential_id, public_key_cose: own.public_key_cose }).collect();
    passkeys.sort_by(|a, b| a.credential_id.cmp(&b.credential_id));
    passkeys.truncate(PASSKEYS);
    (!passkeys.is_empty()).then(|| Link { trusted: Trusted { passkeys, app: at.app_origin.clone() }, at })
}

pub fn is_revoked(lines: &Lines, grant: &Key, now: u64) -> bool {
    lines.get(&revoked_line(grant)).and_then(read::<RevokedLine>).is_some_and(|own| own.until > now)
}

/// A computer that the list has or had.
pub struct Listed {
    /// How the group names it.
    pub print: String,
    pub name: String,
    pub facts: Facts,
    /// How often it was there before, by its key for Cloud.
    pub life: u64,
    pub gone: bool,
}

/// Every computer that ever said what Cloud needs, by its key: a key that's both on a line that ended
/// and on one that stands is there. Each new life of either makes it live longer, so no word about an
/// earlier one ever counts again. `own` is this computer's key, which is there without a line too.
pub fn members(lines: &Lines, own: Option<&Key>) -> Vec<Member> {
    let mut all: BTreeMap<Key, (u64, bool)> = BTreeMap::new();
    for line in lines.values().filter(|line| print_of(line).is_some()) {
        if let Some(facts) = facts(line) {
            let (life, gone) = all.entry(facts.identity_public_key).or_insert((0, true));
            *life += line.life;
            *gone &= line.gone;
        }
    }
    if let Some(own) = own {
        let (life, gone) = all.entry(own.clone()).or_insert((0, true));
        if std::mem::take(gone) {
            *life += 1;
        }
    }
    let mut all: Vec<Member> = all.into_iter().map(|(key, (life, gone))| Member { key, life, gone }).collect();
    // Those that are there first, then the latest to go
    all.sort_by_key(|member| (member.gone, std::cmp::Reverse(member.life)));
    all.truncate(MEMBERS);
    all.sort_by(|a, b| a.key.cmp(&b.key));
    all
}

pub fn computers(lines: &Lines, own: Option<&Key>) -> Vec<Listed> {
    let members = members(lines, own);
    let listed = lines.values().filter_map(|line| {
        let (print, facts) = (print_of(line)?.into(), facts(line)?);
        let member = members.iter().find(|member| member.key == facts.identity_public_key && !line.gone);
        let life = member.map_or(line.life, |member| member.life);
        let name = line.value["name"].as_str().unwrap_or_default().into();
        Some(Listed { print, name, facts, life, gone: line.gone })
    });
    listed.collect()
}

/// Something of the list to change.
pub enum Change {
    Start(String, serde_json::Value),
    End(String),
}

impl Change {
    pub fn start(key: String, value: &impl serde::Serialize) -> Result<Self> {
        Ok(Self::Start(key, serde_json::to_value(value)?))
    }
}
