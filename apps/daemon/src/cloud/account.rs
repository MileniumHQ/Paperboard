//! The account that someone is signed in to on this computer, and linking, which signs in. Only this
//! file has the session's token. What an account may do is Cloud's to say, and none of it is trust.
use std::{cell::RefCell, rc::Rc, sync::LazyLock, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use fetch::{Method, Url};
use paper::{blocks::PAPERBOARD, cloud::CloudNews, lang::Strings, problem::Problem, strings};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::{sync::watch, time::sleep};

use super::{
    api::{self, By, NOTHING, No},
    codec::{Key, Origin, Refused, Text},
    told::own_listing,
    trust::{Trust, now},
};
use crate::vault::Vault;

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../../lang"));

/// What the session is kept as.
const KEPT: &str = "cloud";
const POLL: Duration = Duration::from_secs(2);
const ANSWER: usize = 1024 * 1024;

/// Where Cloud is, and its pages, which its passkeys belong to.
#[derive(Clone, Debug, PartialEq)]
pub struct Site {
    pub cloud: Origin,
    pub app: Origin,
}

impl Site {
    /// What this was built with, or else is told. Without it there's nothing of Cloud.
    pub fn usual() -> Result<Option<Self>> {
        let told =
            |built: Option<&str>, name| built.filter(|own| !own.is_empty()).map(Into::into).or_else(|| std::env::var(name).ok()).filter(|own| !own.is_empty());
        let Some(cloud) = told(option_env!("PAPERBOARD_CLOUD_URL"), "PAPERBOARD_CLOUD_URL") else { return Ok(None) };
        let app = told(option_env!("PAPERBOARD_CLOUD_APP_URL"), "PAPERBOARD_CLOUD_APP_URL");
        Self::read(&cloud, app.as_deref().unwrap_or_default()).map(Some)
    }

    /// The pages are where Cloud is, unless they're elsewhere.
    pub fn read(cloud: &str, app: &str) -> Result<Self> {
        let read = |address: &str| Origin::in_address(address).with_context(|| format!("{address} isn't where a website is"));
        Ok(Self { cloud: read(cloud)?, app: read(if app.is_empty() { cloud } else { app })? })
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    cloud: Origin,
    token: Key,
    id: Text<128>,
    expires_at: u64,
}

pub struct Account {
    trust: Rc<Trust>,
    vault: Vault,
    session: RefCell<Option<Session>>,
    news: watch::Sender<()>,
}

/// What Cloud says an approval came to.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Approval {
    status: Status,
    session_token: Option<Key>,
    session_id: Option<Text<128>>,
    expires_at: Option<u64>,
    link_answer: Option<Value>,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Approved,
    Denied,
    Pending,
    Expired,
}

/// Why the computers weren't linked, when that's no mistake.
#[derive(Debug, PartialEq)]
pub enum Not {
    Denied,
    Late,
    /// The account was signed in to without a passkey.
    Unsigned,
    /// Nobody said where Cloud is.
    Nowhere,
}

impl std::error::Error for Not {}

impl std::fmt::Display for Not {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&problem(self.key()).say("en"))
    }
}

impl Not {
    fn key(&self) -> &'static str {
        match self {
            Self::Denied => "cloud.denied",
            Self::Late => "cloud.late",
            Self::Unsigned => "cloud.unsigned",
            Self::Nowhere => "cloud.nowhere",
        }
    }
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// For whoever wanted something, in their language. Cloud's own sentences never reach them.
pub fn trouble(error: &anyhow::Error) -> Problem {
    if let Some(not) = error.downcast_ref::<Not>() {
        return problem(not.key());
    }
    if let Some(refused) = error.downcast_ref::<Refused>() {
        return problem("cloud.refused").with("code", refused.code);
    }
    match error.downcast_ref::<No>() {
        Some(No::Away(_)) => problem("cloud.offline"),
        Some(No::Said { status, code }) => match code.as_str() {
            "unauthenticated" => problem("cloud.signedOut"),
            "reauth_required" | "invalid_challenge" | "webauthn_failed" => problem("cloud.reauth"),
            "stale_revision" | "stale_version" => problem("cloud.stale"),
            "payment_failed" => problem("cloud.paymentFailed"),
            "billing_unavailable" => problem("cloud.billingUnavailable"),
            "last_passkey" => problem("cloud.lastPasskey"),
            "invalid_code" => problem("cloud.badCode"),
            "rate_limited" => problem("cloud.rateLimited"),
            "no_passkeys" => problem("cloud.noPasskeys"),
            "passkey_management_restricted" | "recovery_session_restricted" => problem("cloud.recovery"),
            _ => problem("cloud.said").with("code", if code.is_empty() { "unknown" } else { code }).with("status", status),
        },
        Some(No::Nonsense(_)) => problem("cloud.nonsense"),
        None => Problem::system(format!("{error:#}")),
    }
}

impl Account {
    /// Whoever is signed in here stays so, unless that's over or this Paperboard goes to another Cloud.
    pub fn load(trust: Rc<Trust>, vault: Vault, site: Option<&Site>) -> Result<Self> {
        let kept = vault.get(PAPERBOARD, KEPT)?;
        let kept: Option<Session> = kept.map(|kept| serde_json::from_str(&kept)).transpose().context("the session with Paperboard Cloud is damaged")?;
        let session = kept.filter(|own| own.expires_at > now() && site.is_some_and(|site| site.cloud == own.cloud));
        Ok(Self { trust, vault, session: RefCell::new(session), news: watch::Sender::default() })
    }

    pub fn is_signed_in(&self) -> bool {
        self.session.borrow().as_ref().is_some_and(|own| own.expires_at > now())
    }

    /// Told when someone signed in or out.
    pub fn news(&self) -> watch::Receiver<()> {
        self.news.subscribe()
    }

    fn keep(&self, session: Option<Session>) -> Result<()> {
        let kept = session.as_ref().map(serde_json::to_string).transpose()?;
        self.vault.set(PAPERBOARD, [(KEPT.to_string(), kept.as_deref())])?;
        self.session.replace(session);
        self.news.send_replace(());
        Ok(())
    }

    /// Has someone approve on Cloud's page that this group is linked, and waits for it. `show` gets the
    /// page's address and the code that both show. With `stay` they're signed in here from then on,
    /// also when the link itself didn't work: then that's in the answer.
    pub async fn link(&self, site: &Site, stay: bool, show: impl FnOnce(CloudNews)) -> Result<Option<Problem>> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Started {
            approval_id: Key,
            poll_token: Key,
            expires_at: u64,
        }
        let start = self.trust.start_link(site.cloud.clone(), site.app.clone())?;
        let name: Text<80> = Text::cut(&self.trust.name());
        let asked = json!({ "deviceName": name, "kind": "desktop", "secretHash": start.secret_hash, "membersDigest": start.members_digest });
        let started: Started = read(&site.cloud, Method::POST, "/v1/auth/device/start", By::Nobody, Some(&asked)).await?;
        let mut page = Url::parse(&format!("{}/auth/device", site.app))?;
        page.query_pairs_mut().append_pair("approvalId", started.approval_id.as_str());
        // What's after the # stays in the browser
        page.set_fragment(Some(&start.fragment));
        let until = start.expires_at.min(started.expires_at);
        show(CloudNews::Page { address: page.into(), code: start.code, until });
        let poll = format!("/v1/auth/device/poll?approvalId={}", started.approval_id);
        let approval: Approval = loop {
            sleep(POLL).await;
            ensure!(now() < until, Not::Late);
            let approval: Approval = read(&site.cloud, Method::GET, &poll, By::Poll(&started.poll_token), NOTHING).await?;
            match approval.status {
                Status::Pending => {}
                Status::Approved => break approval,
                Status::Denied => bail!(Not::Denied),
                Status::Expired => bail!(Not::Late),
            }
        };
        let (Some(token), Some(id), Some(expires_at)) = (approval.session_token, approval.session_id, approval.expires_at) else { bail!(Not::Late) };
        let session = Session { cloud: site.cloud.clone(), token, id, expires_at };
        let linked = self.finish(&session, &started.approval_id, approval.link_answer).await;
        if !stay {
            // It was only for linking
            if let Err(error) = sign_out(&session).await {
                eprintln!("papercrane: the session that linked this computer didn't sign out: {error:#}");
            }
            return linked.map(|()| None);
        }
        let before = self.session.borrow().clone();
        self.keep(Some(session.clone()))?;
        if let Some(before) = before.filter(|before| before.id.as_str() != session.id.as_str()) {
            // quiet: the new one works, and the old one can still be ended from the list of devices
            let _ = sign_out(&before).await;
        }
        Ok(linked.err().map(|error| {
            eprintln!("papercrane: this computer isn't linked: {error:#}");
            trouble(&error)
        }))
    }

    async fn finish(&self, session: &Session, approval: &Key, answer: Option<Value>) -> Result<()> {
        #[derive(Deserialize)]
        struct State {
            account: Id<200>,
            session: Id<128>,
        }
        #[derive(Deserialize)]
        struct Id<const MOST: usize> {
            id: Text<MOST>,
        }
        #[derive(Deserialize, PartialEq, Debug)]
        #[serde(rename_all = "camelCase")]
        struct Listed {
            computer_id: Key,
            link_id: Key,
            mesh_id: Key,
        }
        let by = || By::Token(&session.token);
        let state: State = read(&session.cloud, Method::GET, "/v1/account", by(), NOTHING).await?;
        ensure!(state.session.id.as_str() == session.id.as_str(), Refused::new("wrong_session", "Cloud answered for another session"));
        let answer = answer.context(Not::Unsigned)?;
        // This computer checks the touch itself, against a secret that Cloud never had
        let endorsement = self.trust.finish_link(super::codec::Untrusted::of(answer), approval, state.account.id)?;
        let link = self.trust.link().context("the link is gone already")?;
        let mut listing = serde_json::to_value(own_listing(&self.trust, &link))?;
        listing["endorsement"] = serde_json::to_value(endorsement)?;
        let listed: Listed = read(&session.cloud, Method::POST, "/v1/computers/link", by(), Some(&listing)).await?;
        let own = own_listing(&self.trust, &link);
        let own = Listed { computer_id: own.computer_id, link_id: own.link_id, mesh_id: own.mesh_id };
        ensure!(listed == own, Refused::new("wrong_computer", "Cloud listed another computer"));
        Ok(())
    }

    /// Here at once, whether Cloud hears of it or not.
    pub async fn sign_out(&self) -> Result<()> {
        let session = self.session.borrow().clone();
        self.keep(None)?;
        match session {
            Some(session) => sign_out(&session).await,
            None => Ok(()),
        }
    }

    /// Something of the account, as whoever is signed in.
    pub async fn ask(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Value> {
        let signed_out = || No::Said { status: 401, code: "unauthenticated".into() };
        let session = self.session.borrow().clone().filter(|own| own.expires_at > now()).ok_or_else(signed_out)?;
        let method = Method::from_bytes(method.as_bytes())?;
        ensure!(path.starts_with("/v1/") && !path.contains("..") && path.bytes().all(|byte| byte.is_ascii_graphic()), "that isn't a path of Cloud's");
        let answer = api::ask(&session.cloud, method, path, By::Token(&session.token), body, ANSWER).await;
        let is_same = || self.session.borrow().as_ref().is_some_and(|own| own.token == session.token);
        if matches!(&answer, Err(No::Said { status: 401, code }) if code == "unauthenticated") && is_same() {
            self.keep(None)?;
        }
        // Someone else's answer by now
        ensure!(is_same(), signed_out());
        Ok(answer?.read()?)
    }
}

async fn sign_out(session: &Session) -> Result<()> {
    api::ask(&session.cloud, Method::POST, "/v1/auth/logout", By::Token(&session.token), NOTHING, ANSWER).await?;
    Ok(())
}

async fn read<T: DeserializeOwned>(cloud: &Origin, method: Method, path: &str, by: By<'_>, sent: Option<&impl Serialize>) -> Result<T> {
    Ok(api::ask(cloud, method, path, by, sent, ANSWER).await?.read().map_err(No::Nonsense)?)
}

/// Why there's no Cloud on this computer until someone looks after it.
pub fn why_off(error: &anyhow::Error) -> paper::Words {
    (&problem("cloud.off").with("reason", format!("{error:#}"))).into()
}

/// What to tell whoever asked for something.
pub fn why(error: &anyhow::Error) -> paper::Words {
    (&trouble(error)).into()
}
