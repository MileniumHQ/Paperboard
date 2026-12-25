//! Paperboard Cloud, which lets a browser anywhere reach the computers of a group. It only passes on
//! what these and the browser seal and sign themselves, and nothing it says is believed.
mod account;
mod api;
mod codec;
mod contract;
mod door;
mod grants;
pub mod lines;
mod relay;
mod seal;
mod session;
mod told;
mod trust;

use std::{cell::RefCell, path::Path, rc::Rc};

use anyhow::Result;
use fetch::Method;
use paper::{
    Control, Frame, FrameKind,
    cloud::{CloudApp, CloudHere, CloudNews, CloudWant},
    link::Sender,
};
use tokio::{
    sync::{mpsc::UnboundedSender, watch},
    task::{AbortHandle, spawn_local},
};

use self::{
    account::{Account, Not, Site, why},
    codec::{Base64, Key},
    relay::Relay,
    told::{Told, leave_others},
    trust::{ListedAt, Trust},
};
pub use account::why_off;

use crate::{group::Peers, hub::Event, vault::Vault};

pub struct Cloud {
    trust: Rc<Trust>,
    account: Account,
    /// Where this Paperboard goes, if anywhere.
    site: Option<Site>,
    /// Whether the relay is there.
    up: watch::Sender<bool>,
    /// The link that waits for someone. A newer one takes its place.
    linking: RefCell<Option<AbortHandle>>,
}

impl Cloud {
    /// Goes on for as long as the daemon does.
    pub fn start(home: &Path, peers: Peers, hub: UnboundedSender<Event>) -> Result<Rc<Self>> {
        let site = Site::usual()?;
        let trust = Rc::new(Trust::load(home, peers)?);
        let account = Account::load(trust.clone(), Vault::new(home), site.as_ref())?;
        let own = Rc::new(Self { trust, account, site, up: watch::Sender::new(false), linking: RefCell::default() });
        spawn_local(own.clone().stay(hub.clone()));
        spawn_local(own.clone().tell(hub));
        spawn_local(leave_others(own.trust.clone()));
        Ok(own)
    }

    /// Everything that belongs to a link ends with it, and begins anew with the next: also when it
    /// only trusts another passkey by now.
    async fn stay(self: Rc<Self>, hub: UnboundedSender<Event>) {
        let trust = &self.trust;
        let relay = Relay { trust: trust.clone(), hub };
        loop {
            let Some(link) = trust.link() else {
                trust.until(|| trust.link().is_some()).await;
                continue;
            };
            // Remembered before Cloud hears of it, so that an unlink takes it off there again
            if let Err(error) = trust.list_at(ListedAt { cloud: link.at.cloud_origin.clone(), mesh: link.at.mesh_id.clone() }) {
                eprintln!("papercrane: this computer stays off Paperboard Cloud: {error:#}");
                return;
            }
            let told = Told { trust, link: &link, up: self.up.subscribe() };
            tokio::select! {
                () = trust.until(|| trust.link().as_ref() != Some(&link)) => {}
                () = relay.run(&link, |is_up| _ = self.up.send_replace(is_up)) => {}
                () = told.list() => {}
                () = told.say() => {}
                () = told.hear() => {}
            }
            self.up.send_replace(false);
        }
    }

    /// Tells the hub each time something of it is different.
    async fn tell(self: Rc<Self>, hub: UnboundedSender<Event>) {
        let (mut lines, mut account, mut up) = (self.trust.news(), self.account.news(), self.up.subscribe());
        let mut told = self.here();
        loop {
            let went_on = tokio::select! {
                changed = lines.changed() => changed,
                changed = account.changed() => changed,
                changed = up.changed() => changed,
            };
            let now = self.here();
            if went_on.is_err() || now != told && hub.send(Event::CloudChanged).is_err() {
                return;
            }
            told = now;
        }
    }

    /// For Settings.
    pub fn here(&self) -> CloudHere {
        let link = self.trust.link();
        CloudHere {
            app: self.site.as_ref().map(|site| site.app.to_string()).unwrap_or_default(),
            trouble: None,
            signed_in: self.account.is_signed_in(),
            mesh: link.as_ref().map(|link| link.at.mesh_id.to_string()),
            connected: *self.up.borrow(),
            passkeys: link.iter().flat_map(|link| &link.trusted.passkeys).map(|own| own.credential_id.to_string()).collect(),
            apps: self
                .trust
                .grants()
                .into_iter()
                .map(|own| CloudApp { id: own.grant_id.to_string(), name: own.client_name.as_str().into(), until: own.expires_at })
                .collect(),
        }
    }

    pub fn want(self: &Rc<Self>, want: CloudWant, from: Sender) {
        let say = move |news| from.send(Frame::json(FrameKind::Control, 0, &Control::CloudSays { news }));
        if let CloudWant::StopLink = want {
            self.stop_link();
            return;
        }
        let is_link = matches!(want, CloudWant::Link { .. });
        let own = self.clone();
        let doing = spawn_local(async move {
            match want {
                CloudWant::Ask { ask, method, path, body } => say(match own.account.ask(&method, &path, body.as_ref()).await {
                    Ok(body) => CloudNews::Answer { ask, body },
                    Err(error) => {
                        let code = match error.downcast_ref() {
                            Some(api::No::Said { code, .. }) => code.clone(),
                            _ => String::new(),
                        };
                        CloudNews::NoAnswer { ask, code, why: why(&error) }
                    }
                }),
                CloudWant::Link { cloud, app, stay } => {
                    let linked = async {
                        let told = if cloud.is_empty() { None } else { Some(Site::read(&cloud, &app)?) };
                        let site = told.as_ref().or(own.site.as_ref()).ok_or(Not::Nowhere)?;
                        own.account.link(site, stay, &say).await
                    };
                    say(match linked.await {
                        Ok(trouble) => CloudNews::Linked { trouble: trouble.as_ref().map(Into::into) },
                        Err(error) => CloudNews::NotLinked { late: matches!(error.downcast_ref(), Some(Not::Late)), why: why(&error) },
                    });
                }
                want => {
                    let is_unlink = want == CloudWant::Unlink;
                    match own.change(want).await {
                        Ok(()) if is_unlink => say(CloudNews::Unlinked),
                        Ok(()) => {}
                        Err(error) => {
                            eprintln!("papercrane: {error:#}");
                            say(CloudNews::Failed { why: why(&error) });
                        }
                    }
                }
            }
        });
        if is_link {
            self.stop_link();
            self.linking.replace(Some(doing.abort_handle()));
        }
    }

    fn stop_link(&self) {
        if let Some(linking) = self.linking.take() {
            linking.abort();
        }
    }

    async fn change(&self, want: CloudWant) -> Result<()> {
        match want {
            CloudWant::SignOut => self.account.sign_out().await,
            CloudWant::Unlink => self.trust.unlink(),
            CloudWant::RemovePasskey { id } => self.trust.remove_passkey(&Base64::read(&id)?),
            CloudWant::RemoveApp { id } => {
                let id = Key::read(&id)?;
                // Here first: what Cloud says of it doesn't count
                self.trust.revoke_grant(&id)?;
                if self.account.is_signed_in() {
                    self.account.ask(Method::DELETE.as_str(), &format!("/v1/mcp/grants/{id}"), None).await?;
                }
                Ok(())
            }
            CloudWant::Link { .. } | CloudWant::StopLink | CloudWant::Ask { .. } => unreachable!("those are answered above"),
        }
    }
}
