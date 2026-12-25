//! What Cloud is told, over plain requests: which computers the group has, so that browsers find them,
//! and what each computer leaves there for the others that it can't reach itself.
use std::{collections::BTreeMap, rc::Rc, time::Duration};

use anyhow::{Context, Result};
use fetch::Method;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    sync::watch,
    time::{sleep, timeout},
};

use super::{
    api::{self, By, NOTHING, No},
    codec::{Key, Text, Untrusted, few},
    contract::{CERT, Envelope, Facts, Listing, MEMBERS},
    door::{self, Said},
    lines::Link,
    trust::{ListedAt, Trust, now},
};

const DAY: u64 = 24 * 60 * 60 * 1000;
const HOUR: Duration = Duration::from_secs(60 * 60);
/// How often it's asked what others left there.
const LOOK: Duration = Duration::from_secs(60);
/// Changes that come together are told together.
const SETTLE: Duration = Duration::from_millis(500);
const FIRST_RETRY: Duration = Duration::from_secs(5);
const LAST_RETRY: Duration = Duration::from_secs(10 * 60);
const LAST_LEAVE: Duration = Duration::from_secs(30 * 60);
/// The most that an answer has: one, and all that computers left.
const ANSWER: usize = 1024 * 1024;
const LEFT: usize = 32 * 1024 * 1024;

pub struct Told<'a> {
    pub trust: &'a Trust,
    pub link: &'a Link,
    /// Whether Cloud knows this computer and is there.
    pub up: watch::Receiver<bool>,
}

/// Again until it works, waiting twice as long each time.
async fn persist(what: &str, last: Duration, mut go: impl AsyncFnMut() -> Result<()>) {
    let mut wait = FIRST_RETRY;
    while let Err(error) = go().await {
        eprintln!("papercrane: {what}: {error:#}");
        sleep(wait).await;
        wait = (wait * 2).min(last);
    }
}

impl Told<'_> {
    async fn is_up(&self) {
        // quiet: it's only dropped with the daemon
        let _ = self.up.clone().wait_for(|is_up| *is_up).await;
    }

    /// Keeps the list of the group's computers there as it is here.
    pub async fn list(&self) {
        let mut told = Value::Null;
        loop {
            self.is_up().await;
            persist("Paperboard Cloud's list of the computers isn't up to date", LAST_RETRY, async || {
                let list = self.listing();
                if list != told {
                    self.send_list(&list).await?;
                    told = list;
                }
                Ok(())
            })
            .await;
            // What one computer says of another counts for some days, and is said again each day
            let _ = timeout(HOUR, self.trust.until(|| self.listing() != told)).await;
            sleep(SETTLE).await;
        }
    }

    fn listing(&self) -> Value {
        list_of(self.trust, self.link)
    }

    async fn send_list(&self, list: &Value) -> Result<()> {
        #[derive(Deserialize)]
        struct Answer {
            #[serde(default, deserialize_with = "few::<_, _, MEMBERS>")]
            refused: Vec<Key>,
        }
        let ListedAt { cloud, mesh } = &self.listed_at();
        let answer = api::ask(cloud, Method::POST, &format!("/v1/meshes/{mesh}/computers"), By::Token(&self.trust.token()), Some(list), ANSWER).await?;
        let Answer { refused } = answer.read()?;
        for id in refused {
            eprintln!("papercrane: Paperboard Cloud doesn't list the computer {id}");
        }
        Ok(())
    }

    /// Leaves what this computer knows there for the others, each time that changes.
    pub async fn say(&self) {
        let mut told = None;
        loop {
            self.is_up().await;
            persist("what this computer tells the others didn't reach Paperboard Cloud", LAST_RETRY, async || {
                let now = self.trust.to_say()?;
                if !now.1.is_empty() && told.as_ref() != Some(&now) {
                    leave_word(self.trust, &self.listed_at()).await?;
                }
                told = Some(now);
                Ok(())
            })
            .await;
            self.trust.until(|| self.trust.to_say().ok() != told).await;
            sleep(SETTLE).await;
        }
    }

    /// Takes what the others left there.
    pub async fn hear(&self) {
        let mut troubles = Vec::new();
        loop {
            self.is_up().await;
            let now = self.look().await.unwrap_or_else(|error| vec![format!("what the other computers left with Paperboard Cloud didn't come: {error:#}")]);
            // The same thing each minute is said once
            now.iter().filter(|trouble| !troubles.contains(*trouble)).for_each(|trouble| eprintln!("papercrane: {trouble}"));
            troubles = now;
            // At once when Cloud is back after it was away
            let _ = timeout(LOOK, self.up.clone().wait_for(|is_up| !is_up)).await;
        }
    }

    /// With what was wrong with some of it.
    async fn look(&self) -> Result<Vec<String>> {
        #[derive(Deserialize)]
        struct Answer {
            #[serde(deserialize_with = "few::<_, _, MEMBERS>")]
            envelopes: Vec<Value>,
        }
        let ListedAt { cloud, mesh } = &self.listed_at();
        let answer = api::ask(cloud, Method::GET, &format!("/v1/mesh/{mesh}/facts?since=0"), By::Token(&self.trust.token()), NOTHING, LEFT).await?;
        let Answer { envelopes } = answer.read()?;
        // One that's no good says nothing of the rest
        let taken = envelopes.into_iter().map(|envelope| self.take(Untrusted::of(envelope)));
        Ok(taken.filter_map(Result::err).map(|error| format!("something that Paperboard Cloud passed on is left out: {error:#}")).collect())
    }

    fn take(&self, envelope: Untrusted) -> Result<()> {
        let envelope: Envelope = envelope.read()?;
        if self.trust.has_heard(&envelope.computer_id, envelope.version) {
            return Ok(());
        }
        let said: Said = door::open_facts(&envelope, &self.trust.keys, &|id| self.trust.key_of(id))?;
        self.trust.hear(said)
    }

    fn listed_at(&self) -> ListedAt {
        ListedAt { cloud: self.link.at.cloud_origin.clone(), mesh: self.link.at.mesh_id.clone() }
    }
}

fn listing(link: &Link, name: &str, facts: Facts) -> Listing {
    let mesh = &link.at.mesh_id;
    let id = door::computer_id(&facts.identity_public_key);
    Listing {
        link_id: door::link_id(mesh, &id),
        computer_id: id,
        identity_public_key: facts.identity_public_key,
        mesh_id: mesh.clone(),
        daemon_token_hash: facts.daemon_token_hash,
        controller_count: link.trusted.passkeys.len(),
        name: Text::cut(name),
        os: Text::cut(facts.os.as_str()),
        arch: Text::cut(facts.arch.as_str()),
        daemon_version: Text::cut(facts.daemon_version.as_str()),
        cert: None,
    }
}

pub fn own_listing(trust: &Trust, link: &Link) -> Listing {
    listing(link, &trust.name(), trust.facts())
}

/// How Cloud is to list each computer. Every other one comes with this one's word for it.
fn list_of(trust: &Trust, link: &Link) -> Value {
    let expires_at = now() / DAY * DAY + CERT;
    let mut there = BTreeMap::new();
    let mut gone = Vec::new();
    for other in trust.others() {
        if other.gone {
            gone.push(door::computer_id(&other.facts.identity_public_key));
            continue;
        }
        let cert = trust.keys.certify(&other.facts.identity_public_key, other.life, expires_at);
        let listing = Listing { cert: Some(cert), ..listing(link, &other.name, other.facts) };
        there.insert(listing.computer_id.clone(), listing);
    }
    let own = own_listing(trust, link);
    there.insert(own.computer_id.clone(), own);
    gone.retain(|id| !there.contains_key(id));
    gone.sort();
    gone.dedup();
    json!({ "computers": there.into_values().collect::<Vec<_>>(), "removed": gone })
}

/// Seals what this computer knows to the others, and leaves it there.
async fn leave_word(trust: &Trust, ListedAt { cloud, mesh }: &ListedAt) -> Result<()> {
    let (facts, to) = trust.to_say()?;
    let envelope = door::seal_facts(&facts, trust.next_said()?, now(), &trust.keys, &to)?;
    api::ask(cloud, Method::PUT, &format!("/v1/mesh/{mesh}/facts"), By::Token(&trust.token()), Some(&envelope), ANSWER).await?;
    Ok(())
}

/// Takes this computer off every Cloud that it isn't linked to anymore, or not to that mesh.
pub async fn leave_others(trust: Rc<Trust>) {
    let old = || trust.listed().into_iter().find(|at| !is_at(&trust, at));
    loop {
        trust.until(|| old().is_some()).await;
        persist("this computer couldn't leave Paperboard Cloud", LAST_LEAVE, async || {
            while let Some(at) = old() {
                leave(&trust, &at).await?;
            }
            Ok(())
        })
        .await;
    }
}

fn is_at(trust: &Trust, at: &ListedAt) -> bool {
    trust.link().is_some_and(|link| link.at.cloud_origin == at.cloud && link.at.mesh_id == at.mesh)
}

async fn leave(trust: &Trust, at: &ListedAt) -> Result<()> {
    // The others that only meet this one there hear of the unlink first
    match leave_word(trust, at).await.map_err(|error| error.downcast::<No>()) {
        Ok(()) => {}
        // It's off already
        Err(Ok(No::Said { status: 401, .. })) => return trust.left(at),
        // This can't be told there, which is no reason to stay
        Err(Ok(No::Said { status: ..500, .. })) => {}
        Err(Ok(error)) => return Err(error.into()),
        Err(Err(error)) => return Err(error).context("what the others are to hear of it couldn't be sealed"),
    }
    // It may have been linked there again meanwhile
    if is_at(trust, at) {
        return Ok(());
    }
    match api::ask(&at.cloud, Method::DELETE, &format!("/v1/computers/{}", trust.keys.id), By::Token(&trust.token()), NOTHING, ANSWER).await {
        Ok(_) | Err(No::Said { status: 401, .. }) => trust.left(at),
        Err(error) => Err(error.into()),
    }
}
