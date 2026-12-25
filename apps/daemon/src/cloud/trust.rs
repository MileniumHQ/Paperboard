//! What this computer trusts for Paperboard Cloud, and the one place that changes it.
//!
//! The link and its passkeys are lines of the list that the group shares (`lines`), so every computer
//! of it trusts the same. A passkey gets there only from a touch that the door checked against a secret
//! this computer made, and nothing Cloud says takes one away. What's this computer's alone is in
//! `local/cloud.json`: its keys, the token that Cloud knows it by, and what it heard. Only this file
//! writes that one. When it can't be read, Cloud stays off rather than this becoming another computer.
use std::{
    cell::RefCell,
    collections::BTreeMap,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, ensure};
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;

use super::{
    codec::{Key, Origin, Refused, Text, Untrusted},
    contract::{CredentialId, Endorsement, Facts, GRANT, Grant, LinkLine, Member, PASSKEYS, PasskeyLine, RevokedLine, SealPublicKey},
    door::{self, Granted, KeptKeys, Keys, Linked, PendingLink, Said},
    lines::{self, Change, LINK, Link, Listed},
};
use crate::{group::Peers, identity::arch};

/// How many grants are remembered. One that its owner can't see is one they can't take back.
const GRANTS: usize = 256;
/// How many Clouds this computer may still have to leave.
const LISTED: usize = 16;

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Kept {
    keys: KeptKeys,
    /// Cloud only ever gets its hash.
    token: Key,
    grants: Vec<KeptGrant>,
    /// How what this computer last left for the others is numbered.
    said: u64,
    /// The same of what was last heard from each, so that Cloud can't bring back anything older.
    heard: BTreeMap<Key, u64>,
    /// Where this computer is listed: the Cloud it's linked to, and any that it still has to leave.
    listed: Vec<ListedAt>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct KeptGrant {
    grant: Grant,
    passkey: CredentialId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListedAt {
    pub cloud: Origin,
    pub mesh: Key,
}

pub struct Trust {
    file: PathBuf,
    kept: RefCell<Kept>,
    pub keys: Keys,
    pub token_hash: Key,
    peers: Peers,
    pending: RefCell<Option<PendingLink>>,
}

/// A link that was started, for the page that asks for the touch.
pub struct Started {
    pub fragment: String,
    pub code: String,
    pub secret_hash: Key,
    pub members_digest: Key,
    pub expires_at: u64,
}

impl Trust {
    pub fn load(home: &Path, peers: Peers) -> Result<Self> {
        let file = home.join("local/cloud.json");
        let kept: Option<Kept> = store::load(&file).with_context(|| format!("can't read {}", file.display()))?;
        let kept = match kept {
            Some(kept) => kept,
            None => {
                let kept = Kept { keys: KeptKeys::make()?, token: door::random()?, grants: Vec::new(), said: 0, heard: BTreeMap::new(), listed: Vec::new() };
                store::save(&file, &kept).with_context(|| format!("can't write {}", file.display()))?;
                kept
            }
        };
        let keys = kept.keys.open().with_context(|| format!("{} is damaged", file.display()))?;
        let own = Self { token_hash: door::hash(kept.token.as_str()), kept: RefCell::new(kept), keys, file, peers, pending: RefCell::default() };
        own.peers.say_for_cloud(serde_json::to_value(own.facts())?)?;
        Ok(own)
    }

    /// What the group knows of this computer for Cloud.
    pub fn facts(&self) -> Facts {
        let system = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            system => system,
        };
        Facts {
            identity_public_key: self.keys.public.clone(),
            daemon_token_hash: self.token_hash.clone(),
            seal_public_key: self.keys.seal_public.clone(),
            os: Text::cut(system),
            arch: Text::cut(arch()),
            daemon_version: Text::cut(env!("CARGO_PKG_VERSION")),
        }
    }

    /// Told when the group's list changed, which may be about something else.
    pub fn news(&self) -> watch::Receiver<()> {
        self.peers.news()
    }

    /// Waits until this is so of what's trusted.
    pub async fn until(&self, is_so: impl Fn() -> bool) {
        let mut news = self.news();
        while !is_so() && news.changed().await.is_ok() {}
    }

    /// What people call this computer.
    pub fn name(&self) -> String {
        self.peers.own().name
    }

    pub fn token(&self) -> Key {
        self.kept.borrow().token.clone()
    }

    pub fn link(&self) -> Option<Link> {
        self.peers.lines(lines::link)
    }

    /// The computers of the group, this one too, as a touch covers them.
    pub fn members(&self) -> Vec<Member> {
        self.peers.lines(|all| lines::members(all, Some(&self.keys.public)))
    }

    /// Every other computer that the group has or had.
    pub fn others(&self) -> Vec<Listed> {
        let mut all = self.peers.lines(|all| lines::computers(all, Some(&self.keys.public)));
        all.retain(|other| other.facts.identity_public_key != self.keys.public);
        all
    }

    /// The key of a computer that's in the group, by its ID.
    pub fn key_of(&self, id: &Key) -> Option<Key> {
        if *id == self.keys.id {
            return Some(self.keys.public.clone());
        }
        self.others().into_iter().filter(|other| !other.gone).map(|other| other.facts.identity_public_key).find(|key| door::computer_id(key) == *id)
    }

    // Linking

    /// A newer one takes the place of one that wasn't answered.
    pub fn start_link(&self, cloud: Origin, app: Origin) -> Result<Started> {
        let pending = PendingLink::new(self.members(), cloud, app, now())?;
        let started = Started {
            fragment: pending.fragment(),
            code: pending.code(),
            secret_hash: pending.secret_hash.clone(),
            members_digest: pending.members_digest.clone(),
            expires_at: pending.expires_at,
        };
        *self.pending.borrow_mut() = Some(pending);
        Ok(started)
    }

    /// Checks the answer that Cloud passed on, once whether it's good or not, and trusts its passkey
    /// on every computer of the group. It joins the others of the link there is, unless this is
    /// another Cloud. The account is only a label, which the link keeps.
    pub fn finish_link(&self, answer: Untrusted, approval: &Key, account: Text<200>) -> Result<Endorsement> {
        let pending = self.pending.borrow_mut().take().ok_or_else(|| Refused::new("link_not_started", "no link was started here"))?;
        let linked: Linked = pending.check(answer, approval, now())?;
        let passkey = linked.passkey().clone();
        let same = self.link().filter(|link| link.at.cloud_origin == *linked.cloud() && link.at.app_origin == *linked.app());
        let mut changes = Vec::new();
        let mesh_id = match same {
            Some(link) => {
                let known = link.trusted.passkeys.iter().any(|known| known.credential_id == passkey.credential_id);
                ensure!(
                    known || link.trusted.passkeys.len() < PASSKEYS,
                    Refused::new("too_many_passkeys", format!("a link trusts at most {PASSKEYS} passkeys"))
                );
                link.at.mesh_id
            }
            None => {
                let mesh_id = door::random()?;
                let (cloud_origin, app_origin) = (linked.cloud().clone(), linked.app().clone());
                changes.push(Change::start(LINK.into(), &LinkLine { mesh_id: mesh_id.clone(), cloud_origin, app_origin, account_id: account })?);
                mesh_id
            }
        };
        let line = PasskeyLine { mesh_id, credential_id: passkey.credential_id, public_key_cose: passkey.public_key_cose };
        changes.push(Change::start(lines::passkey_line(&line.credential_id), &line)?);
        self.peers.change_cloud(changes)?;
        Ok(linked.into_endorsement())
    }

    /// The whole group at once, whatever Cloud says to that.
    pub fn unlink(&self) -> Result<()> {
        self.peers.change_cloud(vec![Change::End(LINK.into())])
    }

    /// Stops trusting a passkey, on every computer of the group.
    pub fn remove_passkey(&self, id: &CredentialId) -> Result<()> {
        let link = self.link().ok_or_else(|| Refused::new("not_linked", "this computer isn't linked"))?;
        ensure!(
            link.trusted.passkeys.iter().any(|known| known.credential_id == *id),
            Refused::new("unknown_passkey", "this computer doesn't trust that passkey")
        );
        ensure!(link.trusted.passkeys.len() > 1, Refused::new("last_passkey", "that's the last passkey"));
        self.peers.change_cloud(vec![Change::End(lines::passkey_line(id))])
    }

    // What AI apps may do

    /// Remembers one that's used here, for its owner to see. `Err` when it doesn't hold.
    pub fn use_grant(&self, granted: &Granted) -> Result<()> {
        self.holds(granted, now())?;
        let (grant, passkey) = (granted.grant(), granted.passkey());
        let mut kept = self.kept.borrow().clone();
        if kept.grants.iter().any(|known| known.grant == *grant && known.passkey == *passkey) {
            return Ok(());
        }
        kept.grants.retain(|known| known.grant.grant_id != grant.grant_id && known.grant.expires_at > now() && !self.is_revoked(&known.grant.grant_id));
        ensure!(kept.grants.len() < GRANTS, Refused::new("too_many_grants", "this computer has too many connected apps"));
        kept.grants.push(KeptGrant { grant: grant.clone(), passkey: passkey.clone() });
        self.keep(kept)
    }

    /// Whether it still does: its passkey may be gone, or its owner took it back.
    pub fn holds(&self, granted: &Granted, now: u64) -> Result<(), Refused> {
        let link = self.link().ok_or_else(|| Refused::new("not_linked", "this computer isn't linked"))?;
        if !link.trusted.passkeys.iter().any(|known| known.credential_id == *granted.passkey()) {
            return Err(Refused::new("wrong_target", "the passkey that allowed this isn't trusted anymore"));
        }
        if granted.grant().expires_at <= now || self.is_revoked(&granted.grant().grant_id) {
            return Err(Refused::new("expired", "this was taken back, or is over"));
        }
        Ok(())
    }

    /// Those that hold.
    pub fn grants(&self) -> Vec<Grant> {
        let all = self.kept.borrow().grants.iter().map(|known| known.grant.clone()).collect::<Vec<_>>();
        all.into_iter().filter(|grant| grant.expires_at > now() && !self.is_revoked(&grant.grant_id)).collect()
    }

    fn is_revoked(&self, grant: &Key) -> bool {
        self.peers.lines(|all| lines::is_revoked(all, grant, now()))
    }

    /// On every computer of the group, the one it's for among them.
    pub fn revoke_grant(&self, grant: &Key) -> Result<()> {
        self.peers.change_cloud(vec![Change::start(lines::revoked_line(grant), &RevokedLine { until: now() + GRANT })?])
    }

    // What computers leave for each other

    /// The number for the next thing this computer leaves: past every one before, also when the clock
    /// went back.
    pub fn next_said(&self) -> Result<u64> {
        let mut kept = self.kept.borrow().clone();
        kept.said = now().max(kept.said + 1);
        let next = kept.said;
        self.keep(kept)?;
        Ok(next)
    }

    /// All that this computer would tell the others, and whom to seal it to.
    pub fn to_say(&self) -> Result<(Value, Vec<(Key, SealPublicKey)>)> {
        let to = self.others().into_iter().filter(|other| !other.gone);
        let to = to.map(|other| (door::computer_id(&other.facts.identity_public_key), other.facts.seal_public_key));
        let to: BTreeMap<_, _> = to.collect();
        Ok((serde_json::json!({ "lines": self.peers.all_lines()? }), to.into_iter().collect()))
    }

    /// Whether that much was heard from this computer before.
    pub fn has_heard(&self, from: &Key, version: u64) -> bool {
        *from == self.keys.id || self.kept.borrow().heard.get(from).is_some_and(|heard| *heard >= version)
    }

    /// Takes what a computer of the group said, once.
    pub fn hear(&self, said: Said) -> Result<()> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Lines {
            lines: Value,
        }
        let from = said.by().clone();
        let print = self.others().into_iter().find(|other| !other.gone && door::computer_id(&other.facts.identity_public_key) == from).map(|other| other.print);
        let print = print.context("that computer isn't in the group anymore")?;
        let mut kept = self.kept.borrow().clone();
        kept.heard.insert(from, said.version());
        self.keep(kept)?;
        let Lines { lines } = said.into_facts().read()?;
        self.peers.hear(&print, lines)
    }

    // Where this computer is listed

    pub fn listed(&self) -> Vec<ListedAt> {
        self.kept.borrow().listed.clone()
    }

    /// Remembered before Cloud hears of it, so that it's left again after an unlink.
    pub fn list_at(&self, at: ListedAt) -> Result<()> {
        let mut kept = self.kept.borrow().clone();
        if kept.listed.contains(&at) {
            return Ok(());
        }
        kept.listed.retain(|known| known.cloud != at.cloud);
        kept.listed.push(at);
        let over = kept.listed.len().saturating_sub(LISTED);
        kept.listed.drain(..over);
        self.keep(kept)
    }

    pub fn left(&self, at: &ListedAt) -> Result<()> {
        let mut kept = self.kept.borrow().clone();
        kept.listed.retain(|known| known != at);
        self.keep(kept)
    }

    fn keep(&self, next: Kept) -> Result<()> {
        store::save(&self.file, &next).with_context(|| format!("can't write {}", self.file.display()))?;
        self.kept.replace(next);
        Ok(())
    }
}
