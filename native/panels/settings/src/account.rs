//! Someone's account with Paperboard Cloud: signing in, and what's theirs. Passkeys only work on Cloud's own
//! site, so whatever asks for one is done there.
use std::{
    collections::HashMap,
    future,
    time::{Duration, Instant},
};

use fetch::Url;
use paper::{
    cloud::{CloudHere, CloudNews, CloudWant, DENIED, LATE},
    lang::in_words,
    panel::Panel,
    problem::Problem,
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{Over, WORDS, Window, icon};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    SignIn,
    SignOut,
    /// To a `Section`.
    Go,
    /// Reads all of it again.
    Again,
    /// Whether the email is readable.
    Reveal,
    Choose(String),
    Resume,
    Payment,
    /// Another name for the device with this ID.
    Rename(String),
    Typed,
    KeepName,
    Save,
    EndSession(String),
    RevokeApp(String),
    /// Asks first.
    Sure(Sure),
    Do,
    Close,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Sure {
    CancelPlan,
    /// To the plan with this ID, for that much.
    Upgrade(String, Quote),
    Unlink,
    /// By its ID, and called this.
    RemovePasskey(String, String),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Section {
    #[default]
    Account,
    Subscription,
    Billing,
    Computers,
    Devices,
    Passkeys,
    Apps,
}

const SECTIONS: [(Section, &str, &str); 7] = [
    (Section::Account, "account", "account_circle"),
    (Section::Subscription, "subscription", "workspace_premium"),
    (Section::Billing, "billing", "receipt_long"),
    (Section::Computers, "computers", "devices"),
    (Section::Devices, "devices", "phonelink_lock"),
    (Section::Passkeys, "passkeys", "passkey"),
    (Section::Apps, "apps", "extension"),
];

/// How signing in goes.
#[derive(Default)]
enum Step {
    #[default]
    Intro,
    /// Someone is to approve it on this page, if it shows this code.
    Code {
        address: String,
        code: String,
    },
    Failed(Words),
    Denied,
    Late,
}

/// What one window shows of it.
#[derive(Default)]
pub struct Place {
    step: Step,
    section: Section,
    shown: bool,
    sure: Option<Sure>,
    /// The ID of the device that's named, and what's typed.
    naming: Option<(String, String)>,
}

/// What a window waits for.
#[derive(Clone, Debug, PartialEq)]
enum What {
    SignIn,
    SignOut,
    Read,
    Quote(String),
    Choose(String),
    Resume,
    CancelPlan,
    Payment,
    Name,
    EndSession(String),
    Unlink,
    RemovePasskey,
    RevokeApp(String),
}

impl What {
    /// What it's called when it didn't happen.
    fn failed(&self) -> &'static str {
        match self {
            Self::SignIn => "signInFailed",
            Self::SignOut => "signOutFailed",
            Self::Read => "loadFailed",
            Self::Quote(_) | Self::Choose(_) => "subscribeFailed",
            Self::Resume => "resumeFailed",
            Self::CancelPlan => "cancelFailed",
            Self::Payment => "portalFailed",
            Self::Name => "renameFailed",
            Self::EndSession(_) => "signOutDeviceFailed",
            Self::Unlink => "unlinkFailed",
            Self::RemovePasskey => "removePasskeyFailed",
            Self::RevokeApp(_) => "revokeFailed",
        }
    }
}

/// The account as Cloud has it. What it calls a kind of something is only a word here: a newer Cloud may have others.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    account: Someone,
    sessions: Vec<Session>,
    passkeys: Vec<Passkey>,
    computers: Vec<Computer>,
    subscription: Subscription,
    billing_history: Vec<Charge>,
    plans: Vec<Plan>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Someone {
    email: String,
    created_at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    id: String,
    kind: String,
    name: String,
    last_seen_at: u64,
    current: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Passkey {
    id: String,
    name: String,
    created_at: u64,
    last_used_at: Option<u64>,
    transports: Vec<String>,
    backed_up: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Computer {
    id: String,
    name: String,
    os: String,
    online: bool,
    last_seen_at: u64,
    mesh_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Subscription {
    plan_id: Option<String>,
    status: String,
    /// Changes say which one they're for.
    revision: u64,
    current_period_end: Option<u64>,
    cancel_at_period_end: bool,
    pending_plan_id: Option<String>,
    billing_issue: Option<Issue>,
    payment_summary: Option<Payment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Issue {
    kind: String,
    since: u64,
    amount_cents: Option<i64>,
    can_update_payment: bool,
}

#[derive(Deserialize)]
struct Payment {
    brand: String,
    last4: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Charge {
    id: String,
    kind: String,
    created_at: u64,
    plan_id: Option<String>,
    previous_plan_id: Option<String>,
    amount_cents: Option<i64>,
    receipt_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    id: String,
    price_cents: i64,
    domain_limit: u32,
    features: Vec<String>,
}

/// How often to look whether someone paid in their browser, and for how long.
const LOOKS: (Duration, Duration) = (Duration::from_secs(5), Duration::from_secs(15 * 60));

/// Someone who went to pay: what they had then, when to look next and when to stop.
struct Paying {
    view: u64,
    revision: u64,
    next: Instant,
    end: Instant,
}

pub struct Account {
    banner: String,
    here: CloudHere,
    state: Option<State>,
    /// Why that couldn't be read the last time.
    why: Option<Words>,
    asked: HashMap<u32, (u64, What)>,
    last: u32,
    paying: Option<Paying>,
}

/// What a bigger plan costs, now and every month.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    revision: u64,
    immediate_charge_cents: i64,
    recurring_cents: i64,
}

impl State {
    fn is_upgrade(&self, plan: &str) -> bool {
        let price = |id: &str| self.plans.iter().find(|own| own.id == id).map(|own| own.price_cents);
        self.subscription.plan().and_then(price).zip(price(plan)).is_some_and(|(now, next)| next > now)
    }
}

impl Subscription {
    /// The plan that's someone's now: paid for, also when it ends after that.
    fn plan(&self) -> Option<&str> {
        self.plan_id.as_deref().filter(|_| !matches!(self.status.as_str(), "none" | "cancelled"))
    }
}

fn act(act: Act) -> Action {
    Action::new(crate::Act::Account(act))
}

fn say(window: &Window, key: &str) -> String {
    window.say(&format!("account.{key}"))
}

fn say_with(window: &Window, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
    window.say_with(&format!("account.{key}"), values)
}

fn plan_name(window: &Window, id: &str) -> String {
    WORDS.find(&window.lang, &format!("account.plans.{id}"), &[]).unwrap_or_else(|| id.into())
}

/// Cloud only takes US dollars.
fn money(window: &Window, cents: i64) -> String {
    let amount = format!("{}.{:02}", cents.unsigned_abs() / 100, cents.unsigned_abs() % 100);
    let sum = say_with(window, "money", &[("amount", &lang::decimal(&window.lang, amount))]);
    if cents < 0 { format!("-{sum}") } else { sum }
}

/// The address, if it's one of the two kinds that Cloud's site has for paying.
fn paying(address: &str, site: &str, receipt: bool) -> Option<String> {
    let (url, site) = (Url::parse(address).ok()?, Url::parse(site).ok()?);
    let is_plain = url.origin() == site.origin() && url.username().is_empty() && url.password().is_none() && url.fragment().is_none();
    let is_id = |id: &str| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte));
    let is_there = if receipt { url.path().strip_prefix("/billing/receipts/").is_some_and(is_id) } else { url.path() == "/billing/payment-method" };
    (is_plain && is_there).then(|| url.into())
}

fn shows(window: &Window) -> bool {
    matches!(window.over, Over::Account)
}

impl Account {
    pub fn new(panel: &mut Panel) -> Self {
        Self {
            banner: panel.picture(include_bytes!("../art/cloud.webp").as_slice()),
            here: CloudHere::default(),
            state: None,
            why: None,
            asked: HashMap::new(),
            last: 0,
            paying: None,
        }
    }

    /// Someone opens it. What it last had stays until there's news.
    pub fn open(&mut self, panel: &Panel, view: u64, window: &mut Window) {
        (window.over, window.account) = (Over::Account, Place::default());
        if self.here.signed_in {
            self.read(panel, view);
        }
    }

    fn waits(&self, what: &What) -> bool {
        self.asked.values().any(|(_, own)| own == what)
    }

    fn want(&mut self, panel: &Panel, view: u64, what: What, want: CloudWant) {
        if self.asked.values().any(|own| *own == (view, what.clone())) {
            return;
        }
        self.last += 1;
        self.asked.insert(self.last, (view, what));
        panel.control(&Control::Cloud { ask: self.last, want });
    }

    fn ask(&mut self, panel: &Panel, view: u64, what: What, method: &str, path: &str, body: Option<Value>) {
        self.want(panel, view, what, CloudWant::Ask { method: method.into(), path: path.into(), body });
    }

    fn read(&mut self, panel: &Panel, view: u64) {
        self.drop_reads();
        self.ask(panel, view, What::Read, "GET", "/v1/account", None);
    }

    /// Once it's time to look whether someone paid.
    pub async fn is_time(&self) {
        match &self.paying {
            Some(paying) => tokio::time::sleep_until(paying.next.into()).await,
            None => future::pending().await,
        }
    }

    pub fn look(&mut self, panel: &Panel, windows: &HashMap<u64, Window>) {
        let Some(mut paying) = self.paying.take() else { return };
        paying.next = Instant::now() + LOOKS.0;
        let is_over = self.state.as_ref().is_none_or(|own| own.subscription.revision != paying.revision);
        if !is_over && paying.next < paying.end && windows.get(&paying.view).is_some_and(shows) {
            self.read(panel, paying.view);
            self.paying = Some(paying);
        }
    }

    /// Opens the page to pay on, if it's Cloud's.
    fn pay(&mut self, panel: &Panel, view: u64, window: &mut Window, address: &str) {
        let Some(address) = paying(address, &self.here.app, false) else {
            window.toast(panel, view, ToastVariant::Danger, say(window, "portalFailed"), say(window, "wrongPage"));
            return;
        };
        panel.say(view, &ViewMessage::Browse { address });
        let (now, revision) = (Instant::now(), self.state.as_ref().map_or(0, |own| own.subscription.revision));
        self.paying = Some(Paying { view, revision, next: now + LOOKS.0, end: now + LOOKS.1 });
    }

    /// Their answers would be older than what's known.
    fn drop_reads(&mut self) {
        self.asked.retain(|_, (_, what)| *what != What::Read);
    }

    pub fn act(&mut self, panel: &Panel, view: u64, window: &mut Window, act: Act, value: &Value) {
        let place = &mut window.account;
        let revision = self.state.as_ref().map_or(0, |own| own.subscription.revision);
        match act {
            Act::SignIn => self.want(panel, view, What::SignIn, CloudWant::Link { cloud: String::new(), app: String::new(), stay: true }),
            Act::SignOut => self.want(panel, view, What::SignOut, CloudWant::SignOut),
            Act::Go => {
                let section = serde_json::from_value(value.clone()).unwrap_or(place.section);
                *place = Place { section, shown: place.shown, ..Place::default() };
            }
            Act::Again => self.read(panel, view),
            Act::Reveal => place.shown = !place.shown,
            // The saved card pays for a bigger plan at once, so it's said how much that is
            Act::Choose(plan) if self.state.as_ref().is_some_and(|own| own.is_upgrade(&plan)) => {
                let body = json!({ "planId": plan });
                self.ask(panel, view, What::Quote(plan), "POST", "/v1/billing/quote", Some(body));
            }
            Act::Choose(plan) => {
                let body = json!({ "planId": plan, "revision": revision });
                self.ask(panel, view, What::Choose(plan), "POST", "/v1/billing/subscribe", Some(body));
            }
            Act::Resume => self.ask(panel, view, What::Resume, "POST", "/v1/billing/resume", Some(json!({ "revision": revision }))),
            Act::Payment => self.ask(panel, view, What::Payment, "POST", "/v1/billing/payment-portal", None),
            Act::Rename(id) => {
                let named = self.state.iter().flat_map(|own| &own.sessions).find(|own| own.id == id);
                place.naming = named.map(|own| (id, own.name.clone()));
            }
            Act::Typed => {
                if let Some((_, name)) = &mut place.naming {
                    *name = value.as_str().unwrap_or_default().into();
                }
            }
            Act::KeepName => place.naming = None,
            Act::Save => {
                let Some((id, name)) = &place.naming else { return };
                let (id, name) = (id.clone(), name.trim().to_string());
                let is_new = self.state.iter().flat_map(|own| &own.sessions).any(|own| own.id == id && own.name != name);
                if name.is_empty() || !is_new {
                    place.naming = None;
                } else {
                    self.ask(panel, view, What::Name, "PATCH", &format!("/v1/account/sessions/{id}"), Some(json!({ "name": name })));
                }
            }
            Act::EndSession(id) => {
                let path = format!("/v1/account/sessions/{id}");
                self.ask(panel, view, What::EndSession(id), "DELETE", &path, None);
            }
            Act::RevokeApp(id) => self.want(panel, view, What::RevokeApp(id.clone()), CloudWant::RemoveApp { id }),
            Act::Sure(sure) => place.sure = Some(sure),
            Act::Do => match place.sure.clone() {
                Some(Sure::CancelPlan) => self.ask(panel, view, What::CancelPlan, "POST", "/v1/billing/cancel", Some(json!({ "revision": revision }))),
                Some(Sure::Upgrade(plan, quote)) => {
                    let body = json!({ "planId": plan, "revision": quote.revision });
                    self.ask(panel, view, What::Choose(plan), "POST", "/v1/billing/subscribe", Some(body));
                }
                Some(Sure::Unlink) => self.want(panel, view, What::Unlink, CloudWant::Unlink),
                Some(Sure::RemovePasskey(id, _)) => self.want(panel, view, What::RemovePasskey, CloudWant::RemovePasskey { id }),
                None => {}
            },
            Act::Close => place.sure = None,
        }
    }

    pub fn on_news(&mut self, panel: &Panel, windows: &mut HashMap<u64, Window>, ask: u32, news: CloudNews) {
        if let CloudNews::State { cloud } = news {
            let before = std::mem::replace(&mut self.here, *cloud);
            if before.signed_in && !self.here.signed_in {
                (self.state, self.why) = (None, None);
                self.drop_reads();
                for (view, _) in windows.iter().filter(|(_, window)| shows(window)) {
                    panel.say(*view, &ViewMessage::Close);
                }
            } else if self.here.signed_in
                && (!before.signed_in || before.mesh != self.here.mesh)
                && let Some((view, _)) = windows.iter().find(|(_, window)| shows(window))
            {
                self.read(panel, *view);
            }
            return;
        }
        if let CloudNews::Page { address, code, .. } = news {
            if let Some((view, _)) = self.asked.get(&ask)
                && let Some(window) = windows.get_mut(view)
            {
                panel.say(*view, &ViewMessage::Browse { address: address.clone() });
                window.account.step = Step::Code { address, code };
            }
            return;
        }
        let Some((view, what)) = self.asked.remove(&ask) else { return };
        let window = windows.get_mut(&view).filter(|window| shows(window));
        let failed = |window: Option<&mut Window>, key: &str, why: &Words| {
            if let Some(window) = window {
                window.toast(panel, view, ToastVariant::Danger, say(window, key), in_words(why, &window.lang));
            }
        };
        match (what, news) {
            (_, CloudNews::Linked { trouble }) => {
                if let Some(why) = trouble {
                    failed(window, "linkFailed", &why);
                }
            }
            (What::SignIn, CloudNews::Failed { code, why }) => {
                if let Some(window) = window {
                    window.account.step = match code.as_str() {
                        DENIED => Step::Denied,
                        LATE => Step::Late,
                        _ => Step::Failed(why),
                    };
                }
            }
            (What::Read, CloudNews::Failed { why, .. }) => self.why = Some(why),
            (what, CloudNews::Failed { why, .. }) => failed(window, what.failed(), &why),
            (What::Payment, CloudNews::Done { body }) => {
                if let Some(window) = window {
                    self.pay(panel, view, window, body["url"].as_str().unwrap_or_default());
                }
            }
            (What::Quote(plan), CloudNews::Done { body }) => match serde_json::from_value(body) {
                Ok(quote) => {
                    if let Some(window) = window {
                        window.account.sure = Some(Sure::Upgrade(plan, quote));
                    }
                }
                Err(error) => {
                    eprintln!("what Paperboard Cloud says a plan costs can't be read: {error}");
                    failed(window, "subscribeFailed", &Words::from(&Problem::new(&WORDS, "account")));
                }
            },
            (What::Unlink | What::RemovePasskey, CloudNews::Done { .. }) => {
                if let Some(window) = window {
                    window.account.sure = None;
                }
            }
            (What::SignIn | What::SignOut | What::RevokeApp(_), CloudNews::Done { .. }) => {}
            (what, CloudNews::Done { mut body }) => {
                let pay = body.get("pay").cloned().unwrap_or_default();
                let state = if what == What::Read { body } else { body["state"].take() };
                match serde_json::from_value(state) {
                    Ok(state) => {
                        self.drop_reads();
                        (self.state, self.why) = (Some(state), None);
                    }
                    Err(error) => {
                        eprintln!("what Paperboard Cloud says of the account can't be read: {error}");
                        let why = Words::from(&Problem::new(&WORDS, "account"));
                        if what == What::Read {
                            self.why = Some(why);
                        } else {
                            failed(window, what.failed(), &why);
                        }
                        return;
                    }
                }
                if let Some(window) = window {
                    match what {
                        // A first plan is theirs once it's paid
                        What::Choose(_) if let Some(address) = pay.as_str() => self.pay(panel, view, window, address),
                        What::Name => window.account.naming = None,
                        What::CancelPlan | What::Choose(_) => window.account.sure = None,
                        _ => {}
                    }
                }
            }
            (_, CloudNews::State { .. } | CloudNews::Page { .. }) => unreachable!("those are done with above"),
        }
    }

    /// Nobody waits for a sign-in whose window is gone.
    pub fn settle(&mut self, panel: &Panel, windows: &HashMap<u64, Window>) {
        let left = |(view, what): &(u64, What)| *what == What::SignIn && !windows.get(view).is_some_and(shows);
        if self.asked.values().any(left) {
            self.asked.retain(|_, own| !left(own));
            panel.control(&Control::Cloud { ask: 0, want: CloudWant::StopLink });
        }
    }

    pub fn draw(&self, window: &Window) -> Vec<Node> {
        if self.here.signed_in { self.menu(window) } else { vec![self.sign_in(window)] }
    }

    fn banner(&self) -> Node {
        PaperImage { src: self.banner.clone(), plain: true, round: true, ..Default::default() }.into()
    }

    fn sign_in(&self, window: &Window) -> Node {
        let say = |key: &str| say(window, key);
        let busy = self.waits(&What::SignIn);
        let text = |preset, key: &str| PaperText { preset, children: say(key), ..Default::default() };
        let ended = |symbol: &str, key: &str| {
            let quote = PaperQuote { variant: Some(PaperRole::Warning), icon: symbol.into(), children: nodes![say(key)], ..Default::default() };
            let again = PaperButton {
                key: "again".into(),
                variant: PaperButtonVariant::Primary,
                busy,
                on_click: act(Act::SignIn),
                children: nodes![say("signInAgain")],
                ..Default::default()
            };
            nodes![quote, again]
        };
        let children = match &window.account.step {
            Step::Intro => {
                let words = nodes![text(PaperTextPreset::Title, "cloudTagline"), text(PaperTextPreset::Hint, "signInBody")];
                let sign_in = PaperButton {
                    key: "sign in".into(),
                    size: ControlSize::Large,
                    variant: PaperButtonVariant::Primary,
                    effect: true,
                    full_width: true,
                    busy,
                    on_click: act(Act::SignIn),
                    children: nodes![icon("passkey"), say("signIn")],
                    ..Default::default()
                };
                nodes![self.banner(), PaperFlex { gap: PaperSpacing::Onefourth, children: words, ..Default::default() }, sign_in]
            }
            Step::Code { address, code } => {
                let code = PaperText {
                    size: Some(10),
                    weight: Some(700),
                    family: TextFamily::Rounded,
                    align: Align::Center,
                    children: code.clone(),
                    ..Default::default()
                };
                let code = PaperCard {
                    key: "code".into(),
                    surface: CardSurface::Back,
                    padding: Some(PaperSpacing::Full),
                    children: nodes![code],
                    ..Default::default()
                };
                let open = PaperButton {
                    key: "open".into(),
                    variant: PaperButtonVariant::Outline,
                    href: address.clone(),
                    children: nodes![icon("open_in_new"), say("openSignIn")],
                    ..Default::default()
                };
                let copy = PaperCopyButton { text: address.clone(), label: say("copySignInLink"), ..Default::default() };
                let tools =
                    PaperFlex { direction: FlexDirection::Row, gap: PaperSpacing::Half, wrap: true, children: nodes![open, copy], ..Default::default() };
                let waits =
                    PaperLoader { loader_status: LoaderStatus::Indeterminate, size: ControlSize::Small, label: say("waitingForSignIn"), ..Default::default() };
                nodes![text(PaperTextPreset::Text, "codeIntro"), code, text(PaperTextPreset::Hint, "codeMatch"), tools, waits]
            }
            Step::Failed(why) => nodes![PaperError {
                title: say("signInFailed"),
                error: in_words(why, &window.lang),
                action: say("signInAgain"),
                busy,
                on_action: act(Act::SignIn),
                ..Default::default()
            }],
            Step::Denied => ended("block", "signInDenied"),
            Step::Late => ended("timer_off", "signInExpired"),
        };
        PaperModal {
            key: "sign in".into(),
            title: say("cloudTitle"),
            size: ModalSize::Small,
            on_close: Action::new(crate::Act::Close),
            children: nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }],
            ..Default::default()
        }
        .into()
    }

    fn menu(&self, window: &Window) -> Vec<Node> {
        let (_, name, _) = *SECTIONS.iter().find(|(own, ..)| *own == window.account.section).expect("every section is listed");
        let title = |name: &str| say(window, &format!("sections.{name}"));
        let item = |(_, name, symbol): (Section, &str, &str)| {
            Node::from(PaperListItem { value: name.into(), icon: symbol.into(), children: title(name), ..Default::default() })
        };
        let menu = PaperList {
            key: "sections".into(),
            variant: ListVariant::Menu,
            direction: Direction::Horizontal,
            value: name.into(),
            on_value_change: act(Act::Go),
            children: SECTIONS.map(item).into(),
            ..Default::default()
        };
        let page: Node = match (&self.state, &self.why) {
            (Some(state), _) => {
                let children = match window.account.section {
                    Section::Account => self.account(window, state),
                    Section::Subscription => self.subscription(window, state),
                    Section::Billing => self.billing(window, state),
                    Section::Computers => self.computers(window, state),
                    Section::Devices => self.devices(window, state),
                    Section::Passkeys => self.passkeys(window, state),
                    Section::Apps => self.apps(window),
                };
                PaperPage { key: name.into(), children, ..Default::default() }.into()
            }
            (None, why) => {
                let child: Node = match why {
                    Some(why) => PaperError {
                        title: say(window, "loadFailed"),
                        error: in_words(why, &window.lang),
                        action: window.say("preferences.tryAgain"),
                        busy: self.waits(&What::Read),
                        on_action: act(Act::Again),
                        ..Default::default()
                    }
                    .into(),
                    None => PaperLoader { loader_status: LoaderStatus::Indeterminate, label: say(window, "loading"), ..Default::default() }.into(),
                };
                PaperFlex {
                    key: "state".into(),
                    grow: true,
                    align: Align::Center,
                    justify: Justify::Center,
                    padding: PaperSpacing::Double,
                    children: vec![child],
                    ..Default::default()
                }
                .into()
            }
        };
        let modal = PaperModal {
            key: "account".into(),
            title: say(window, "title"),
            size: ModalSize::Full,
            fill: true,
            crumbs: vec![title(name)],
            on_close: Action::new(crate::Act::Close),
            children: nodes![PaperPanel { key: "sections".into(), menu: nodes![menu], children: vec![page] }],
            ..Default::default()
        };
        [Some(modal.into()), self.sure(window)].into_iter().flatten().collect()
    }

    fn sure(&self, window: &Window) -> Option<Node> {
        let say = |key: &str| say(window, key);
        let (title, body, keep, go, what) = match window.account.sure.as_ref()? {
            Sure::CancelPlan => {
                let end = self.state.as_ref().and_then(|own| own.subscription.current_period_end);
                let body = end.map_or_else(|| say("cancelBodyNoDate"), |end| say_with(window, "cancelBody", &[("date", &lang::day_of(end))]));
                (say("cancelTitle"), body, say("keepIt"), say("cancelPlan"), What::CancelPlan)
            }
            Sure::Unlink => (say("unlinkLocal"), say("unlinkBody"), window.say("cancel"), say("unlink"), What::Unlink),
            Sure::RemovePasskey(_, name) => {
                let title = say_with(window, "removePasskeyTitle", &[("name", name)]);
                (title, say("removeLocalPasskeyBody"), window.say("cancel"), say("removePasskey"), What::RemovePasskey)
            }
            Sure::Upgrade(id, quote) => {
                let plan = plan_name(window, id);
                let (now, price) = (money(window, quote.immediate_charge_cents), money(window, quote.recurring_cents));
                let body = say_with(window, "upgradeBody", &[("amount", &now), ("plan", &plan), ("price", &price)]);
                (
                    say_with(window, "upgradeTitle", &[("plan", &plan)]),
                    body,
                    window.say("cancel"),
                    say_with(window, "pay", &[("amount", &now)]),
                    What::Choose(id.clone()),
                )
            }
        };
        let busy = self.waits(&what);
        let variant = if matches!(what, What::Choose(_)) { PaperButtonVariant::Primary } else { PaperButtonVariant::Danger };
        let button = |key: &str, variant, disabled, busy, on, words| PaperButton {
            key: key.into(),
            variant,
            disabled,
            busy,
            on_click: act(on),
            children: nodes![words],
            ..Default::default()
        };
        let modal = PaperModal {
            key: "sure".into(),
            title,
            size: ModalSize::Small,
            on_close: act(Act::Close),
            children: nodes![PaperText { preset: PaperTextPreset::Text, children: body, ..Default::default() }],
            footer: nodes![button("keep", PaperButtonVariant::Text, busy, false, Act::Close, keep), button("do", variant, false, busy, Act::Do, go)],
            ..Default::default()
        };
        Some(modal.into())
    }

    /// Goes to the account on Cloud's site, for what needs a passkey.
    fn there(&self, window: &Window, key: &str, section: &str, variant: PaperButtonVariant) -> Node {
        PaperButton {
            key: key.into(),
            size: ControlSize::Small,
            variant,
            title: say(window, "opensBrowser"),
            href: format!("{}/account#{section}", self.here.app),
            children: nodes![icon("open_in_new"), say(window, key)],
            ..Default::default()
        }
        .into()
    }

    fn button(&self, window: &Window, key: &str, symbol: &str, variant: PaperButtonVariant, what: Option<What>, on: Act) -> Node {
        let symbol = Some(symbol).filter(|own| !own.is_empty()).map(|own| icon(own).into());
        PaperButton {
            key: key.into(),
            size: ControlSize::Small,
            variant,
            busy: what.is_some_and(|what| self.waits(&what)),
            on_click: act(on),
            children: symbol.into_iter().chain([say(window, key).into()]).collect(),
            ..Default::default()
        }
        .into()
    }

    /// One that's only a symbol, in a row.
    fn tool(&self, key: String, symbol: &str, title: String, what: Option<What>, on: Act) -> Node {
        PaperButton {
            key,
            size: ControlSize::Tiny,
            icon: true,
            title,
            busy: what.is_some_and(|what| self.waits(&what)),
            on_click: act(on),
            children: nodes![icon(symbol)],
            ..Default::default()
        }
        .into()
    }

    fn account(&self, window: &Window, state: &State) -> Vec<Node> {
        let say = |key: &str| say(window, key);
        let shown = window.account.shown;
        let email = &state.account.email;
        // As dots, so that a shared screen doesn't show it
        let masked = || email.chars().map(|own| if "@.".contains(own) { own } else { '•' }).collect();
        let (symbol, key) = if shown { ("visibility_off", "hideEmail") } else { ("visibility", "showEmail") };
        let reveal = self.tool("reveal".into(), symbol, say(key), None, Act::Reveal);
        let item = |key: &str, title, description, children| PaperSettingItem { key: key.into(), title, description, children, ..Default::default() };
        let who = nodes![
            item(
                "email",
                say("email"),
                if shown { email.clone() } else { masked() },
                vec![reveal, self.there(window, "changeEmail", "account", PaperButtonVariant::default())]
            ),
            item(
                "since",
                say("memberSince"),
                lang::day_of(state.account.created_at),
                vec![self.button(window, "signOut", "logout", PaperButtonVariant::default(), Some(What::SignOut), Act::SignOut)]
            )
        ];
        let delete = item("delete", say("delete"), say("deleteHint"), vec![self.there(window, "delete", "account", PaperButtonVariant::Danger)]);
        nodes![
            header("account_circle", say("sections.account"), vec![]),
            PaperSettingList { key: "account".into(), children: who },
            header("warning", say("dangerZone"), vec![]),
            PaperSettingList { key: "danger".into(), children: nodes![delete] }
        ]
    }

    fn subscription(&self, window: &Window, state: &State) -> Vec<Node> {
        let say = |key: &str| say(window, key);
        let own = &state.subscription;
        let words = nodes![
            PaperText { preset: PaperTextPreset::Title, children: say("cloudTitle"), ..Default::default() },
            PaperText { preset: PaperTextPreset::Hint, children: say("cloudTagline"), ..Default::default() }
        ];
        let mut children = nodes![self.banner(), PaperFlex { gap: PaperSpacing::Onefourth, children: words, ..Default::default() }];
        if let Some(plan) = own.plan() {
            let end = own.current_period_end.map(lang::day_of).unwrap_or_default();
            let doing = match (own.status.as_str(), &own.pending_plan_id) {
                ("past_due", _) => say("planPastDue"),
                ("disputed", _) => say("planDisputed"),
                ("suspended", _) => say("planSuspended"),
                _ if own.cancel_at_period_end => say_with(window, "planEnds", &[("date", &end)]),
                (_, Some(next)) => say_with(window, "planChanges", &[("plan", &plan_name(window, next)), ("date", &end)]),
                _ => say_with(window, "planRenews", &[("date", &end)]),
            };
            let change = if own.cancel_at_period_end {
                self.button(window, "resumePlan", "autorenew", PaperButtonVariant::Outline, Some(What::Resume), Act::Resume)
            } else {
                self.button(window, "cancelPlan", "event_busy", PaperButtonVariant::Outline, None, Act::Sure(Sure::CancelPlan))
            };
            let item = PaperSettingItem {
                title: say_with(window, "yourPlan", &[("plan", &plan_name(window, plan))]),
                description: doing,
                children: vec![change],
                ..Default::default()
            };
            children.push(PaperSettingList { key: "plan".into(), children: nodes![item] }.into());
        }
        let mut plans: Vec<_> = state.plans.iter().collect();
        plans.sort_by_key(|own| own.price_cents);
        let plans = plans.into_iter().map(|plan| self.plan(window, own, plan)).collect();
        children.extend(nodes![
            header("workspace_premium", say("plansTitle"), vec![]),
            PaperGrid { key: "plans".into(), columns: Some(3), phone: Some(1), even: true, children: plans, ..Default::default() },
            PaperText { preset: PaperTextPreset::Hint, children: say("plansFinePrint"), ..Default::default() }
        ]);
        children
    }

    fn plan(&self, window: &Window, now: &Subscription, plan: &Plan) -> Node {
        let is_own = now.plan() == Some(&plan.id);
        let name = plan_name(window, &plan.id);
        let price =
            PaperText { size: Some(8), weight: Some(700), family: TextFamily::Rounded, children: money(window, plan.price_cents), ..Default::default() };
        let price = PaperFlex {
            direction: FlexDirection::Row,
            align: Align::Baseline,
            gap: PaperSpacing::Onefourth,
            children: nodes![price, PaperText { preset: PaperTextPreset::Hint, children: say(window, "perMonth"), ..Default::default() }],
            ..Default::default()
        };
        let line = |symbol: &str, children: String| {
            let words = PaperText { preset: PaperTextPreset::Text, children, ..Default::default() };
            let words = PaperFlex { grow: true, children: nodes![words], ..Default::default() };
            let symbol = PaperIcon { symbol: symbol.into(), color: Some(PaperColor::Primary), ..Default::default() };
            Node::from(PaperFlex {
                direction: FlexDirection::Row,
                align: Align::Center,
                gap: PaperSpacing::Half,
                children: nodes![symbol, words],
                ..Default::default()
            })
        };
        let domains = line("language", say_with(window, "features.domains", &[("count", &plan.domain_limit)]));
        let features = plan.features.iter().filter_map(|own| Some(line("check", feature(window, own)?)));
        let features = PaperFlex { grow: true, gap: PaperSpacing::Onefourth, children: [domains].into_iter().chain(features).collect(), ..Default::default() };
        let words = match now.plan() {
            _ if is_own => say(window, "currentPlan"),
            None => say_with(window, "choosePlan", &[("plan", &name)]),
            Some(_) => say_with(window, "switchPlan", &[("plan", &name)]),
        };
        let choose = PaperButton {
            key: "choose".into(),
            variant: if is_own { PaperButtonVariant::Outline } else { PaperButtonVariant::Primary },
            effect: !is_own,
            full_width: true,
            disabled: is_own,
            busy: self.waits(&What::Quote(plan.id.clone())) || self.waits(&What::Choose(plan.id.clone())),
            on_click: act(Act::Choose(plan.id.clone())),
            children: nodes![words],
            ..Default::default()
        };
        let heading = PaperText { preset: PaperTextPreset::Heading, children: name, ..Default::default() };
        let all = PaperFlex { grow: true, gap: PaperSpacing::Half, children: nodes![heading, price, features, choose], ..Default::default() };
        PaperCard {
            key: plan.id.clone(),
            accent: is_own.then_some(PaperRole::Primary),
            padding: Some(PaperSpacing::Full),
            children: nodes![all],
            ..Default::default()
        }
        .into()
    }

    fn billing(&self, window: &Window, state: &State) -> Vec<Node> {
        let say = |key: &str| say(window, key);
        let own = &state.subscription;
        let mut children = Vec::new();
        if let Some(issue) = &own.billing_issue {
            let title = match issue.kind.as_str() {
                "disputed" => "issueDisputed",
                "suspended" => "issueSuspended",
                _ => "issuePaymentFailed",
            };
            let since = lang::day_of(issue.since);
            let error = match issue.amount_cents {
                Some(amount) => say_with(window, "issueBodyAmount", &[("amount", &money(window, amount)), ("since", &since)]),
                None => say_with(window, "issueBody", &[("since", &since)]),
            };
            let can = issue.can_update_payment;
            let error = PaperError {
                title: say(title),
                error,
                action: if can { say("updatePayment") } else { String::new() },
                busy: self.waits(&What::Payment),
                on_action: act(Act::Payment),
                ..Default::default()
            };
            children.push(error.into());
        }
        // One that failed has this in its banner
        let update = !own.billing_issue.as_ref().is_some_and(|issue| issue.can_update_payment);
        let update = update.then(|| self.button(window, "updatePayment", "open_in_new", PaperButtonVariant::default(), Some(What::Payment), Act::Payment));
        let method = PaperSettingItem {
            title: say("paymentMethod"),
            description: match &own.payment_summary {
                Some(card) => say_with(window, "cardEnding", &[("brand", &card.brand), ("last4", &card.last4)]),
                None => say("noCard"),
            },
            children: update.into_iter().collect(),
            ..Default::default()
        };
        children.extend(nodes![
            header("credit_card", say("sections.billing"), vec![]),
            PaperSettingList { key: "method".into(), children: nodes![method] },
            header("receipt_long", say("history.title"), vec![])
        ]);
        let mut history: Vec<_> = state.billing_history.iter().collect();
        history.sort_by_key(|own| std::cmp::Reverse(own.created_at));
        let rows = history.into_iter().filter_map(|own| Some((own, charge(window, own)?))).map(|(own, (symbol, title))| {
            let date = lang::day_of(own.created_at);
            let receipt = own.receipt_url.as_ref().and_then(|address| paying(address, &self.here.app, true)).map(|href| PaperButton {
                key: format!("receipt {}", own.id),
                size: ControlSize::Tiny,
                icon: true,
                title: say("history.receipt"),
                href,
                children: nodes![icon("receipt")],
                ..Default::default()
            });
            Node::from(PaperListItem {
                value: own.id.clone(),
                icon: symbol.into(),
                description: match own.amount_cents {
                    Some(amount) => say_with(window, "history.line", &[("date", &date), ("amount", &money(window, amount))]),
                    None => date,
                },
                children: title,
                actions: receipt.into_iter().map(Node::from).collect(),
                ..Default::default()
            })
        });
        children.push(list("history", rows.collect(), || PaperEmptyState {
            icon: "receipt_long".into(),
            description: say("history.empty"),
            ..Default::default()
        }));
        children
    }

    fn computers(&self, window: &Window, state: &State) -> Vec<Node> {
        let say = |key: &str| say(window, key);
        let mut groups: Vec<(&str, Vec<&Computer>)> = Vec::new();
        for own in &state.computers {
            match groups.iter_mut().find(|(id, _)| *id == own.mesh_id) {
                Some((_, all)) => all.push(own),
                None => groups.push((&own.mesh_id, vec![own])),
            }
        }
        let end = (!groups.is_empty()).then(|| self.there(window, "endBrowserAccess", "computers", PaperButtonVariant::default()));
        let unlink = self.here.mesh.is_some().then(|| self.button(window, "unlink", "", PaperButtonVariant::default(), None, Act::Sure(Sure::Unlink)));
        let mut children = nodes![header("devices", say("sections.computers"), end.into_iter().chain(unlink).collect())];
        if groups.is_empty() {
            let (title, description) = (say("noComputers"), say("noComputersHint"));
            children.push(PaperEmptyState { icon: "devices".into(), title, description, ..Default::default() }.into());
        }
        let several = groups.len() > 1;
        for (id, all) in groups {
            if several {
                let title = say_with(window, "meshTitle", &[("name", &all[0].name), ("count", &all.len()), ("more", &(all.len() - 1))]);
                children.push(PaperSectionHeader { title, ..Default::default() }.into());
            }
            let row = |own: &&Computer| {
                let os = match own.os.to_lowercase().as_str() {
                    "win32" | "windows" => "Windows".into(),
                    "darwin" | "macos" => "macOS".into(),
                    "linux" => "Linux".into(),
                    _ => own.os.clone(),
                };
                let (variant, key) = if own.online { (PaperBadgeVariant::Success, "online") } else { (PaperBadgeVariant::Monochrome, "offline") };
                let seen = || say_with(window, "computerSeen", &[("os", &os), ("when", &lang::when(own.last_seen_at))]);
                let about = badged(Some((variant, say(key))), if own.online { os.clone() } else { seen() });
                Node::from(PaperListItem {
                    value: own.id.clone(),
                    icon: "computer".into(),
                    children: own.name.clone(),
                    about: vec![about],
                    ..Default::default()
                })
            };
            children
                .push(PaperList { key: id.into(), standalone: true, full_width: true, children: all.iter().map(row).collect(), ..Default::default() }.into());
        }
        children
    }

    fn devices(&self, window: &Window, state: &State) -> Vec<Node> {
        let say = |key: &str| say(window, key);
        let others = state.sessions.iter().any(|own| !own.current);
        let end = others.then(|| self.there(window, "signOutOthers", "devices", PaperButtonVariant::default()));
        let row = |own: &Session| {
            let (symbol, kind) = match own.kind.as_str() {
                "desktop" => ("computer", "desktop"),
                "mobile" => ("smartphone", "mobile"),
                "recovery" => ("mail_lock", "recovery"),
                _ => ("language", "browser"),
            };
            let kind = say(&format!("sessions.{kind}"));
            let naming = window.account.naming.as_ref().filter(|(id, _)| *id == own.id);
            let about: Node = match naming {
                Some((_, name)) => {
                    let save = PaperButton {
                        size: ControlSize::Small,
                        icon: true,
                        title: say("save"),
                        busy: self.waits(&What::Name),
                        on_click: act(Act::Save),
                        children: nodes![icon("check")],
                        ..Default::default()
                    };
                    PaperInput {
                        key: "name".into(),
                        value: name.clone(),
                        placeholder: say("deviceName"),
                        size: ControlSize::Small,
                        auto_focus: true,
                        max_length: Some(64),
                        on_input: act(Act::Typed),
                        on_submit: act(Act::Save),
                        on_escape: act(Act::KeepName),
                        action: nodes![save],
                        ..Default::default()
                    }
                    .into()
                }
                None if own.current => badged(Some((PaperBadgeVariant::Primary, say("thisDevice"))), kind),
                None => badged(None, say_with(window, "deviceSeen", &[("kind", &kind), ("when", &lang::when(own.last_seen_at))])),
            };
            let rename = self.tool(format!("rename {}", own.id), "edit", say("rename"), None, Act::Rename(own.id.clone()));
            let what = What::EndSession(own.id.clone());
            let end = (!own.current).then(|| self.tool(format!("end {}", own.id), "logout", say("signOutDevice"), Some(what), Act::EndSession(own.id.clone())));
            Node::from(PaperListItem {
                value: own.id.clone(),
                icon: symbol.into(),
                children: own.name.clone(),
                about: vec![about],
                actions: [rename].into_iter().filter(|_| naming.is_none()).chain(end).collect(),
                ..Default::default()
            })
        };
        let rows = state.sessions.iter().map(row).collect();
        let mut children = nodes![
            header("phonelink_lock", say("sections.devices"), end.into_iter().collect()),
            PaperList { key: "devices".into(), standalone: true, full_width: true, children: rows, ..Default::default() }
        ];
        if !others {
            children.push(PaperEmptyState { icon: "devices_other".into(), description: say("onlyThisDevice"), ..Default::default() }.into());
        }
        children
    }

    fn passkeys(&self, window: &Window, state: &State) -> Vec<Node> {
        let say = |key: &str| say(window, key);
        let trusted = &self.here.passkeys;
        let is_trusted = |id: &str| trusted.iter().any(|own| own == id);
        let remove = |id: &str, name: &str| {
            self.tool(format!("remove {id}"), "delete", say("removePasskey"), None, Act::Sure(Sure::RemovePasskey(id.into(), name.into())))
        };
        let row = |own: &Passkey| {
            // One to plug in or tap, not one that a phone or a computer keeps
            let is_thing = !own.backed_up || own.transports.iter().any(|how| matches!(how.as_str(), "usb" | "nfc" | "ble"));
            let added = lang::day_of(own.created_at);
            let there = PaperButton {
                key: format!("remove {}", own.id),
                size: ControlSize::Tiny,
                icon: true,
                title: say("opensBrowser"),
                href: format!("{}/account#passkeys", self.here.app),
                children: nodes![icon("delete")],
                ..Default::default()
            };
            let actions = match is_trusted(&own.id) {
                true if trusted.len() > 1 => vec![remove(&own.id, &own.name)],
                false if state.passkeys.len() > 1 => nodes![there],
                _ => vec![],
            };
            Node::from(PaperListItem {
                value: own.id.clone(),
                icon: if is_thing { "key" } else { "passkey" }.into(),
                description: match own.last_used_at {
                    Some(used) => say_with(window, "passkeyUsed", &[("when", &added), ("used", &lang::when(used))]),
                    None => say_with(window, "passkeyAdded", &[("when", &added)]),
                },
                children: own.name.clone(),
                actions,
                ..Default::default()
            })
        };
        // Those that only the computers know
        let more = trusted.iter().filter(|id| !state.passkeys.iter().any(|own| own.id == **id)).map(|id| {
            let name = say_with(window, "localPasskey", &[("id", &id.chars().take(8).collect::<String>())]);
            let actions = if trusted.len() > 1 { vec![remove(id, &name)] } else { vec![] };
            PaperListItem { value: id.clone(), icon: "passkey".into(), children: name, actions, ..Default::default() }.into()
        });
        let rows = state.passkeys.iter().map(row).chain(more).collect();
        nodes![
            header("passkey", say("sections.passkeys"), vec![self.there(window, "addPasskey", "passkeys", PaperButtonVariant::Primary)]),
            PaperQuote { icon: "info".into(), children: nodes![say("passkeysElsewhere")], ..Default::default() },
            PaperList { key: "passkeys".into(), standalone: true, full_width: true, children: rows, ..Default::default() }
        ]
    }

    fn apps(&self, window: &Window) -> Vec<Node> {
        let say = |key: &str| say(window, key);
        let row = |own: &cloud::CloudApp| {
            let what = What::RevokeApp(own.id.clone());
            Node::from(PaperListItem {
                value: own.id.clone(),
                icon: "smart_toy".into(),
                description: say_with(window, "grantUntil", &[("until", &lang::day_of(own.until))]),
                children: own.name.clone(),
                actions: vec![self.button(window, "revoke", "", PaperButtonVariant::Danger, Some(what), Act::RevokeApp(own.id.clone()))],
                ..Default::default()
            })
        };
        let none = || PaperEmptyState { icon: "extension".into(), title: say("noApps"), description: say("noAppsHint"), ..Default::default() };
        nodes![header("extension", say("sections.apps"), vec![]), list("apps", self.here.apps.iter().map(row).collect(), none)]
    }
}

fn header(symbol: &str, title: String, children: Vec<Node>) -> PaperSectionHeader {
    PaperSectionHeader { icon: symbol.into(), title, children, ..Default::default() }
}

fn list(key: &str, children: Vec<Node>, none: impl Fn() -> PaperEmptyState) -> Node {
    if children.is_empty() {
        return none().into();
    }
    PaperList { key: key.into(), standalone: true, full_width: true, children, ..Default::default() }.into()
}

/// A line under a row's name, after a badge if there is one.
fn badged(badge: Option<(PaperBadgeVariant, String)>, words: String) -> Node {
    let badge = badge.map(|(variant, children)| PaperBadge { variant, children, ..Default::default() }.into());
    let words = PaperText { preset: PaperTextPreset::Hint, children: words, ..Default::default() };
    PaperFlex {
        direction: FlexDirection::Row,
        align: Align::Center,
        gap: PaperSpacing::Half,
        wrap: true,
        children: badge.into_iter().chain([words.into()]).collect(),
        ..Default::default()
    }
    .into()
}

/// What a plan has. One that this version doesn't know is left out.
fn feature(window: &Window, own: &str) -> Option<String> {
    let numbered = |key: &str, name: &str, number: &str| {
        let number: u32 = number.parse().ok()?;
        Some(say_with(window, key, &[(name, &number)]))
    };
    Some(match own {
        "remote_access" => say(window, "features.remoteAccess"),
        "mesh_sync" => say(window, "features.meshSync"),
        "mcp_access" => say(window, "features.mcp"),
        "full_tunnels" => say(window, "features.fullTunnels"),
        "higher_bandwidth" => say(window, "features.bandwidth"),
        own => {
            return match own.strip_prefix("http_tunnels_") {
                Some(count) => numbered("features.httpTunnels", "count", count),
                None => numbered("features.backupStorage", "size", own.strip_prefix("backup_storage_")?.strip_suffix("gb")?),
            };
        }
    })
}

/// A line of the billing history: its symbol, and what happened. One that this version doesn't know is left out.
fn charge(window: &Window, own: &Charge) -> Option<(&'static str, String)> {
    let say = |key: &str| say(window, &format!("history.{key}"));
    let plan = own.plan_id.as_ref().map(|id| plan_name(window, id)).unwrap_or_default();
    Some(match own.kind.as_str() {
        "subscribed" => ("workspace_premium", say_with(window, "history.subscribed", &[("plan", &plan)])),
        "plan_changed" => {
            let title = match &own.previous_plan_id {
                Some(from) => say_with(window, "history.planChangedFrom", &[("from", &plan_name(window, from)), ("plan", &plan)]),
                None => say_with(window, "history.planChanged", &[("plan", &plan)]),
            };
            ("workspace_premium", title)
        }
        "renewal_cancelled" => ("event_busy", say("renewalCancelled")),
        "renewal_resumed" => ("workspace_premium", say("renewalResumed")),
        "cancelled_immediately" => ("event_busy", say("cancelledNow")),
        "payment_succeeded" => ("receipt_long", say("paid")),
        "payment_failed" => ("error", say("paymentFailed")),
        "dispute_opened" => ("error", say("disputeOpened")),
        "dispute_resolved" => ("workspace_premium", say("disputeResolved")),
        "refunded" => ("undo", say("refunded")),
        "payment_method_updated" => ("credit_card", say("methodUpdated")),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_clouds_own_pages_are_for_paying() {
        let site = "https://app.example";
        for (address, receipt) in [("https://app.example/billing/payment-method", false), ("https://app.example/billing/receipts/r_1-a", true)] {
            assert_eq!(paying(address, site, receipt).as_deref(), Some(address));
            assert_eq!(paying(address, site, !receipt), None);
        }
        let others = [
            "https://app.example.evil/billing/payment-method",
            "http://app.example/billing/payment-method",
            "https://someone@app.example/billing/payment-method",
            "https://app.example/billing/payment-method#x",
            "https://app.example/billing/payment-method/../../x",
            "javascript:alert(1)",
            "",
        ];
        assert_eq!(others.map(|address| paying(address, site, false)), [const { None }; 7]);
        assert_eq!(paying("https://app.example/billing/receipts/../x", site, true), None);
    }
}
