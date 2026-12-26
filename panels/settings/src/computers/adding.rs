//! The steps to another computer: choosing it, typing its address, setting it up over SSH or typing
//! its code, and seeing all of them pair with each other.
use std::{collections::HashMap, fmt::Display, time::Duration};

use paper::{lang::in_words, panel::Panel, *};
use tokio::{sync::mpsc::UnboundedSender, task::spawn, time::sleep};

use super::{Act, Computers, Dialog, digits, on, parts};
use crate::{Window, icon};

/// Where a computer listens unless it's told otherwise.
const PORT: &str = "45464";
/// One that isn't listed.
const TYPED: &str = "typed";
/// How long nobody types before an address is looked at.
const PAUSE: Duration = Duration::from_millis(400);
/// What's shorter isn't looked at.
const SHORTEST: usize = 3;

/// Which computer to add.
#[derive(Default)]
pub struct Draft {
    pub at: Step,
    /// The address of the one that's chosen, `TYPED`, or nothing yet.
    chosen: String,
    /// Of the one that's chosen.
    name: String,
    host: String,
    port: String,
    look: Look,
    /// How often it was typed at.
    changes: u32,
    /// Why it's its code that's left.
    hint: Option<Words>,
    code: String,
    user: String,
    /// Forgotten once it's sent.
    password: String,
    /// Whether adding it was tried from this window, which is where it says how that went.
    asked: bool,
    /// They get to know each other, which goes on by itself.
    paired: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Step {
    #[default]
    Choose,
    Address,
    SetUp,
    Code,
    Closing,
}

/// What's known of the address.
#[derive(Default)]
enum Look {
    #[default]
    None,
    /// It's still being typed. The last change has this number.
    Typing(u32),
    Looking,
    Found(AtAddress),
}

/// A window whose address wasn't changed since this number.
pub type Paused = (u64, u32);

impl Draft {
    pub fn new() -> Self {
        Self { port: PORT.into(), ..Self::default() }
    }

    /// Nothing is chosen yet.
    pub fn is_open(&self) -> bool {
        self.chosen.is_empty()
    }

    fn address(&self) -> String {
        let (host, port) = (self.host.trim(), self.port.trim());
        let port = if port.is_empty() { PORT } else { port };
        if host.contains(':') && !host.starts_with('[') { format!("[{host}]:{port}") } else { format!("{host}:{port}") }
    }

    /// As it's called here before it says so itself.
    fn name(&self) -> &str {
        if self.name.is_empty() { self.host.trim() } else { &self.name }
    }

    fn found(&self) -> Option<&AtAddress> {
        if let Look::Found(found) = &self.look { Some(found) } else { None }
    }

    /// Where it goes from its address: SSH sets it up without a code.
    fn after_address(&self) -> Step {
        match self.found() {
            Some(found) if found.ssh => Step::SetUp,
            Some(found) if found.version.is_some() && !found.older => Step::Code,
            _ => Step::Address,
        }
    }

    pub fn address_typed(&mut self, typed: &str, view: u64, news: &UnboundedSender<Paused>) {
        let (host, port) = parts(typed);
        self.host = host.into();
        if let Some(port) = port {
            self.port = port.into();
        }
        self.look_later(view, news);
    }

    pub fn port_typed(&mut self, typed: &str, view: u64, news: &UnboundedSender<Paused>) {
        self.port = typed.into();
        self.look_later(view, news);
    }

    fn look_later(&mut self, view: u64, news: &UnboundedSender<Paused>) {
        if self.host.trim().chars().count() < SHORTEST {
            self.look = Look::None;
            return;
        }
        self.changes += 1;
        let change = self.changes;
        self.look = Look::Typing(change);
        let news = news.clone();
        spawn(async move {
            sleep(PAUSE).await;
            // quiet: fails only when Settings itself is ending
            let _ = news.send((view, change));
        });
    }

    pub fn paused(&mut self, panel: &Panel, change: u32) {
        if matches!(self.look, Look::Typing(last) if last == change) {
            self.look_now(panel);
        }
    }

    fn look_now(&mut self, panel: &Panel) {
        self.look = Look::Looking;
        panel.control(&Control::LookAt { address: self.address() });
    }

    pub fn code_typed(&mut self, typed: &str) {
        self.code = super::grouped(&digits(typed));
    }

    pub fn user_typed(&mut self, typed: &str) {
        self.user = typed.into();
    }

    pub fn password_typed(&mut self, typed: &str) {
        self.password = typed.into();
    }
}

impl Computers {
    /// The computer at this address, which someone chose or which was found first.
    pub(super) fn choose(&self, panel: &Panel, draft: &mut Draft, address: &str) {
        let found = self.nearby.iter().flat_map(|nearby| &nearby.computers).find(|found| found.address == address);
        *draft = Draft { changes: draft.changes, ..Draft::new() };
        let Some(found) = found else {
            draft.chosen = TYPED.into();
            return;
        };
        let (host, port) = parts(&found.address);
        (draft.chosen, draft.name) = (found.address.clone(), found.name.clone());
        (draft.host, draft.port) = (host.into(), port.unwrap_or(PORT).into());
        draft.look_now(panel);
    }

    fn setting_up(&self) -> Option<&SettingUp> {
        if let Some(Adding::SettingUp(own)) = &self.adding { Some(own) } else { None }
    }

    fn can_go_on(&self, draft: &Draft) -> bool {
        match draft.at {
            Step::Choose => draft.chosen == TYPED || !draft.chosen.is_empty() && draft.found().is_some(),
            Step::Address => draft.after_address() != Step::Address,
            Step::SetUp => match self.setting_up().and_then(|own| own.asks.as_ref()) {
                Some(SetupAsks::SignIn { .. }) => !draft.user.trim().is_empty() && !draft.password.is_empty(),
                Some(SetupAsks::HostKey { .. }) => true,
                None => false,
            },
            Step::Code => digits(&draft.code).len() == 6 && !matches!(self.adding, Some(Adding::Asking { .. })),
            Step::Closing => draft.paired || matches!(self.adding, Some(Adding::Confirm { .. })),
        }
    }

    pub(super) fn next(&mut self, panel: &Panel, draft: &mut Draft) {
        if !self.can_go_on(draft) {
            return;
        }
        match draft.at {
            Step::Choose if draft.chosen == TYPED => draft.at = Step::Address,
            Step::Choose | Step::Address => {
                draft.at = draft.after_address();
                draft.hint = None;
                if draft.at == Step::SetUp {
                    self.set_up(panel, draft);
                }
            }
            Step::SetUp => match self.setting_up().and_then(|own| own.asks.clone()) {
                Some(SetupAsks::HostKey { fingerprint, .. }) => panel.control(&Control::TrustHost { fingerprint }),
                Some(SetupAsks::SignIn { .. }) => {
                    let password = Password(std::mem::take(&mut draft.password));
                    panel.control(&Control::SignIn { user: draft.user.trim().into(), password });
                }
                None => {}
            },
            Step::Code => {
                let (address, code) = (draft.address(), digits(&draft.code));
                self.adding = Some(Adding::Asking { address: address.clone() });
                draft.asked = true;
                panel.control(&Control::AddComputer { address, code });
            }
            // Closing is for whoever holds the dialog
            Step::Closing => panel.control(&Control::ConfirmAdd),
        }
    }

    pub(super) fn set_up(&mut self, panel: &Panel, draft: &mut Draft) {
        // Each computer is signed in to as its own someone
        (draft.asked, draft.user, draft.password) = (true, String::new(), String::new());
        let host = draft.host.trim().into();
        self.adding = Some(Adding::SettingUp(Box::new(SettingUp { host, steps: Vec::new(), asks: None, failed: None })));
        panel.control(&Control::SetUp { address: draft.address() });
    }

    pub(super) fn back(&mut self, panel: &Panel, draft: &mut Draft) {
        self.end_add(panel);
        draft.password.clear();
        draft.at = if draft.at != Step::Address && draft.chosen == TYPED { Step::Address } else { Step::Choose };
    }

    pub(super) fn use_code(&mut self, panel: &Panel, draft: &mut Draft) {
        self.end_add(panel);
        draft.password.clear();
        (draft.at, draft.hint) = (Step::Code, None);
    }

    /// Nobody is there anymore who'd answer.
    pub(super) fn settle_adding(&mut self, panel: &Panel, windows: &HashMap<u64, Window>) {
        let seen = || windows.values().any(|window| matches!(&window.computers, Dialog::Add(draft) if draft.asked));
        if matches!(self.adding, Some(Adding::SettingUp(_) | Adding::Confirm { .. })) && !seen() {
            self.end_add(panel);
        }
    }

    /// How it goes, for one window. Returns whether its dialog is done.
    pub(super) fn follow(&self, panel: &Panel, view: u64, window: &mut Window) -> bool {
        let Dialog::Add(draft) = &mut window.computers else { return false };
        let Some(adding) = self.adding.as_ref().filter(|_| draft.asked) else { return false };
        let is_closing = draft.at == Step::Closing;
        let trouble = match adding {
            Adding::Confirm { .. } => {
                draft.at = Step::Closing;
                return false;
            }
            Adding::SettingUp(own) => {
                if let (true, Some(SetupAsks::SignIn { user, .. })) = (draft.user.is_empty(), &own.asks) {
                    draft.user.clone_from(user);
                }
                own.failed.as_ref().map(|why| in_words(why, &window.lang))
            }
            Adding::UseCode { why } if !is_closing => {
                (draft.at, draft.hint, draft.asked) = (Step::Code, Some(why.clone()), false);
                return false;
            }
            Adding::UseCode { why } => Some(in_words(why, &window.lang)),
            Adding::Failed { why } => Some(why.say(&window.lang)),
            Adding::Asking { .. } => None,
            Adding::Added { name, one_way, notice } => {
                (draft.at, draft.asked, draft.paired) = (Step::Closing, false, true);
                let name: &[(&str, &dyn Display)] = &[("name", name)];
                let one_way = one_way.then(|| window.say_with("adding.oneWay", name));
                let notice = notice.as_ref().map(|own| in_words(own, &window.lang));
                let notices: Vec<String> = [notice, one_way].into_iter().flatten().collect();
                if !notices.is_empty() {
                    window.toast(panel, view, ToastVariant::Warning, window.say_with("adding.added", name), notices.join(" "));
                }
                // Two that know each other have nothing left to do
                return panel.others().len() < 2;
            }
        };
        // Past the question there's no step to go back to
        if let Some(why) = trouble.filter(|_| is_closing) {
            window.toast(panel, view, ToastVariant::Danger, window.say("adding.addAllFailed"), why);
            return true;
        }
        false
    }

    /// Each of the others, as this one gets to know it. One that's off does so when it's back.
    pub(super) fn progress(panel: &Panel, window: &Window) -> Node {
        let row = |other: &ComputerInfo| {
            let say = |words| window.say_with(words, &[("name", &other.name)]);
            let (loader_status, label) = match &other.trouble {
                None if other.online => (LoaderStatus::Success, other.name.clone()),
                None => (LoaderStatus::Indeterminate, say("adding.pairing")),
                Some(_) => (LoaderStatus::Waiting, say("adding.whenBack")),
            };
            Node::from(PaperLoader { loader_status, label, ..Default::default() })
        };
        PaperLoaderGroup { children: panel.others().iter().map(row).collect() }.into()
    }

    pub(super) fn wizard(&self, panel: &Panel, window: &Window, draft: &Draft) -> Node {
        let children = match draft.at {
            Step::Choose => self.choosing(window, draft),
            Step::Address => self.typing(window, draft),
            Step::SetUp => self.setup(window, draft),
            Step::Code => self.code(window, draft),
            Step::Closing => self.closing(panel, window, draft),
        };
        let asks = self.setting_up().and_then(|own| own.asks.as_ref());
        let is_last = matches!(draft.at, Step::Code | Step::Closing);
        let words = match (draft.at, asks) {
            (Step::Closing, _) if draft.paired => "adding.finish",
            (Step::Closing, _) if self.can_go_on(draft) => "adding.addAll",
            (Step::Closing, _) => "adding.busy",
            (Step::Code, _) => "list.add",
            (Step::SetUp, Some(SetupAsks::SignIn { .. })) => "adding.signIn",
            (Step::SetUp, Some(SetupAsks::HostKey { .. })) => "adding.trust",
            _ => "adding.next",
        };
        let next = PaperButton {
            key: "next".into(),
            variant: if is_last { PaperButtonVariant::Success } else { PaperButtonVariant::Primary },
            effect: true,
            disabled: !self.can_go_on(draft),
            on_click: on(if draft.paired { Act::Close } else { Act::Next }),
            children: nodes![window.say(words), icon(if is_last { "check_circle" } else { "arrow_forward" })],
            ..Default::default()
        };
        let back = (!matches!(draft.at, Step::Choose | Step::Closing)).then(|| PaperButton {
            key: "back".into(),
            variant: PaperButtonVariant::Text,
            on_click: on(Act::Back),
            children: nodes![icon("arrow_back"), window.say("adding.back")],
            ..Default::default()
        });
        let step = PaperWizardStep {
            key: format!("step {:?}", draft.at),
            width: PaperSize::PanelLarge,
            step: draft.at as u8,
            // The last is only there when there's something to see on it
            steps: Step::Closing as u8 + u8::from(draft.at == Step::Closing),
            children: nodes![PaperFlex {
                direction: FlexDirection::Row,
                justify: Justify::Center,
                children: nodes![PaperFlex { gap: PaperSpacing::Full, up_to: Some(PaperSize::PanelSmall), children, ..Default::default() }],
                ..Default::default()
            }],
            back: back.into_iter().map(Node::from).collect(),
            footer: nodes![next],
            ..Default::default()
        };
        PaperModal { key: "adding".into(), size: ModalSize::Large, fill: true, on_close: on(Act::Close), children: nodes![step], ..Default::default() }.into()
    }

    fn choosing(&self, window: &Window, draft: &Draft) -> Vec<Node> {
        let mut children = vec![head(window.say("adding.chooseTitle"), [text(window.say("adding.chooseBody"))])];
        let nearby = self.nearby.as_ref();
        if let Some(why) = nearby.and_then(|nearby| nearby.why.as_ref()) {
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "wifi_find".into(),
                title: window.say("adding.cantLook"),
                children: nodes![format!("{}.", in_words(why, &window.lang).trim_end_matches('.'))],
                ..Default::default()
            }]);
        }
        let item = |value: &str, symbol: &str, description: String, children: String| {
            Node::from(PaperSelectorItem { value: value.into(), icon: nodes![icon(symbol)], description, disabled: false, children })
        };
        let found: Vec<Node> = nearby
            .iter()
            .flat_map(|nearby| &nearby.computers)
            .map(|found| item(&found.address, &found.icon, found.address.clone(), found.name.clone()))
            .collect();
        let none = found.is_empty();
        let typed = item(TYPED, "router", window.say("adding.customHint"), window.say("adding.custom"));
        children.extend(nodes![PaperSelector {
            key: "nearby".into(),
            direction: Direction::Vertical,
            value: draft.chosen.clone(),
            on_value_change: on(Act::Choose),
            children: found.into_iter().chain([typed]).collect(),
        }]);
        if none && nearby.is_none_or(|nearby| nearby.looking) {
            children.push(hint(window.say("adding.looking")));
        }
        children.extend(checking(window, draft));
        children
    }

    fn typing(&self, window: &Window, draft: &Draft) -> Vec<Node> {
        let problem = draft.found().filter(|found| !found.ssh).and_then(|found| match &found.version {
            Some(version) if found.older => Some(window.say_with("adding.older", &[("host", &draft.host.trim()), ("version", version)])),
            Some(_) => None,
            None => {
                let why = found.why.as_ref().map(|why| in_words(why, &window.lang)).unwrap_or_default();
                Some(window.say_with("adding.cantReach", &[("address", &draft.address()), ("reason", &why)]))
            }
        });
        let address = field(window, "adding.address", &draft.host, "language", Act::AddressTyped);
        let fields = nodes![
            PaperInput { error: problem.unwrap_or_default(), auto_focus: true, ..address },
            field(window, "adding.port", &draft.port, "numbers", Act::PortTyped)
        ];
        let mut children = vec![head(window.say("adding.detailsTitle"), [text(window.say("adding.detailsBody"))]), group(fields)];
        children.extend(checking(window, draft));
        children.extend(ssh_problem(window, draft));
        children
    }

    fn setup(&self, window: &Window, draft: &Draft) -> Vec<Node> {
        let name: &[(&str, &dyn Display)] = &[("name", &draft.name())];
        let mut children = nodes![PaperText { preset: PaperTextPreset::Title, children: window.say_with("adding.settingUp", name), ..Default::default() }];
        let Some(own) = self.setting_up() else { return children };
        let row = |step: &SetupStep| {
            let label = in_words(&step.label, &window.lang);
            let running = || window.say_with("adding.stepRunning", &[("step", &label)]);
            let (loader_status, label) = match (step.state, &own.asks) {
                (StepState::Done, _) => (LoaderStatus::Success, label),
                (StepState::Failed, _) => (LoaderStatus::Error, label),
                (StepState::Going, Some(SetupAsks::SignIn { .. })) => (LoaderStatus::Waiting, window.say("adding.signInStep")),
                (StepState::Going, Some(SetupAsks::HostKey { .. })) => (LoaderStatus::Waiting, label),
                (StepState::Going, None) if step.percent.is_some() => (LoaderStatus::Loading, running()),
                (StepState::Going, None) => (LoaderStatus::Indeterminate, running()),
            };
            Node::from(PaperLoader { loader_status, percent: step.percent.map(f32::from), label, ..Default::default() })
        };
        let steps = own.steps.iter().filter(|step| own.failed.is_none() || step.state == StepState::Failed);
        children.extend(nodes![PaperLoaderGroup { children: steps.map(row).collect() }]);
        match &own.asks {
            Some(SetupAsks::SignIn { why, .. }) => {
                let password = field(window, "adding.password", &draft.password, "key", Act::PasswordTyped);
                let error = why.as_ref().map(|why| in_words(why, &window.lang)).unwrap_or_default();
                let password = PaperInput { r#type: InputType::Password, auto_focus: true, error, ..password };
                children.push(group(nodes![field(window, "adding.username", &draft.user, "person", Act::UserTyped), password]));
            }
            Some(SetupAsks::HostKey { host, kind, fingerprint }) => {
                let body = window.say_with("adding.newKeyBody", &[("host", host), ("kind", kind)]);
                children.extend(nodes![
                    PaperQuote {
                        variant: Some(PaperRole::Warning),
                        icon: "key".into(),
                        title: window.say_with("adding.newKey", name),
                        children: nodes![body],
                        ..Default::default()
                    },
                    PaperCode { wrap: true, children: fingerprint.clone() }
                ]);
            }
            None => {}
        }
        if let Some(why) = &own.failed {
            children.extend(nodes![PaperError {
                title: window.say_with("adding.setupFailed", name),
                error: in_words(why, &window.lang),
                action: window.say("adding.tryAgain"),
                on_action: on(Act::SetUpAgain),
                ..Default::default()
            }]);
        }
        children.push(small(window.say("adding.useCode"), Act::UseCode));
        children
    }

    fn code(&self, window: &Window, draft: &Draft) -> Vec<Node> {
        let mut words = vec![text(window.say_with("adding.codeBody", &[("name", &draft.name())]))];
        if let Some(why) = &draft.hint {
            words.push(hint(in_words(why, &window.lang)));
        } else if draft.found().is_some_and(|found| found.version.is_none()) {
            words.push(hint(window.say_with("adding.noAnswer", &[("address", &draft.address())])));
        }
        let mut children = vec![head(window.say("adding.codeTitle"), words)];
        children.extend(ssh_problem(window, draft));
        let (error, disabled) = match self.adding.as_ref().filter(|_| draft.asked) {
            Some(Adding::Failed { why }) => (why.say(&window.lang), false),
            Some(Adding::Asking { .. }) => (String::new(), true),
            _ => Default::default(),
        };
        let code = field(window, "adding.code", &draft.code, "lock", Act::CodeTyped);
        children.extend(nodes![PaperInput { auto_focus: true, disabled, error, ..code }]);
        children
    }

    fn closing(&self, panel: &Panel, window: &Window, draft: &Draft) -> Vec<Node> {
        if let (false, Some(Adding::Confirm { name, also })) = (draft.paired, &self.adding) {
            let body = window.say_with("adding.manyBody", &[("name", name), ("count", &also.len())]);
            let row = |(place, name): (usize, &String)| {
                Node::from(PaperListItem { value: place.to_string(), icon: "desktop_windows".into(), children: name.clone(), ..Default::default() })
            };
            let all = [name].into_iter().chain(also).enumerate().map(row).collect();
            return vec![
                head(window.say_with("adding.manyTitle", &[("count", &(also.len() + 1))]), [text(body)]),
                PaperList { key: "all".into(), standalone: true, full_width: true, children: all, ..Default::default() }.into(),
                small(window.say("cancel"), Act::Close),
            ];
        }
        let title = window.say("adding.pairingTitle");
        if draft.paired {
            return vec![head(title, [text(window.say("adding.pairingBody"))]), Self::progress(panel, window)];
        }
        let label = window.say_with("adding.adding", &[("name", &draft.name())]);
        vec![head(title, None), PaperLoaderGroup { children: nodes![PaperLoader { label, ..Default::default() }] }.into()]
    }
}

/// To every window that waits for it.
pub fn on_address(windows: &mut HashMap<u64, Window>, address: &str, found: &AtAddress) {
    for window in windows.values_mut() {
        if let Dialog::Add(draft) = &mut window.computers
            && matches!(draft.look, Look::Looking)
            && draft.address() == address
        {
            draft.look = Look::Found(found.clone());
        }
    }
}

fn text(children: String) -> Node {
    PaperText { preset: PaperTextPreset::Text, children, ..Default::default() }.into()
}

fn hint(children: String) -> Node {
    PaperText { preset: PaperTextPreset::Hint, children, ..Default::default() }.into()
}

fn head(title: String, words: impl IntoIterator<Item = Node>) -> Node {
    let title = PaperText { preset: PaperTextPreset::Title, children: title, ..Default::default() };
    group([title.into()].into_iter().chain(words).collect())
}

fn group(children: Vec<Node>) -> Node {
    PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }.into()
}

fn small(words: String, act: Act) -> Node {
    let button = PaperButton { variant: PaperButtonVariant::Text, size: ControlSize::Small, on_click: on(act), children: nodes![words], ..Default::default() };
    PaperFlex { direction: FlexDirection::Row, children: nodes![button], ..Default::default() }.into()
}

fn field(window: &Window, key: &str, value: &str, symbol: &str, on_input: Act) -> PaperInput {
    PaperInput {
        key: key.into(),
        value: value.into(),
        label: window.say(key),
        icon: symbol.into(),
        full_width: true,
        on_input: on(on_input),
        on_submit: on(Act::Next),
        ..Default::default()
    }
}

/// While its address is looked at, which the next step waits for.
fn checking(window: &Window, draft: &Draft) -> Option<Node> {
    let label = window.say_with("adding.checking", &[("host", &draft.host.trim())]);
    let loader = || PaperLoaderGroup { children: nodes![PaperLoader { label, ..Default::default() }] }.into();
    matches!(draft.look, Look::Typing(_) | Look::Looking).then(loader)
}

/// Otherwise SSH just wouldn't be offered.
fn ssh_problem(window: &Window, draft: &Draft) -> Option<Node> {
    let why = draft.found()?.no_ssh.as_ref()?;
    Some(PaperError { title: window.say("adding.sshCheckFailed"), error: in_words(why, &window.lang), ..Default::default() }.into())
}
