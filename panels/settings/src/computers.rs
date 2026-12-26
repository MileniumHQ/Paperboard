//! The computers that act as one: adding, naming and removing them.
mod adding;

use std::{
    collections::{HashMap, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};

use paper::{lang::in_words, panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc::UnboundedSender;

use crate::{Page, Window, bold, computer::Pages, icon};
use adding::{Draft, Paused, Step};

pub fn on(act: Act) -> Action {
    Action::new(crate::Act::Computers(act))
}

/// The longest name for a computer, as v0.5 has it.
const NAME: usize = 64;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// To the page of this one.
    Info(String),
    /// What it says of itself, once more.
    Ask(String),
    ChooseIcon(String),
    ResetIcon(String),
    RefusePorts(String),
    ShowCode,
    Add,
    /// Others may reach this one from now on.
    Allow,
    /// The computer at this address, or one whose address is typed.
    Choose,
    AddressTyped,
    PortTyped,
    CodeTyped,
    UserTyped,
    PasswordTyped,
    Next,
    Back,
    SetUpAgain,
    /// It's added with its code instead.
    UseCode,
    Rename(String),
    NameTyped,
    RenameNow,
    Remove(String),
    RemoveNow,
    Close,
}

#[derive(Default)]
pub enum Dialog {
    #[default]
    None,
    /// Whether others may reach this one, before the first does. What was pressed goes on then.
    Open {
        then: Box<Act>,
    },
    /// This computer's code, once there is one.
    Code {
        until: Option<u64>,
    },
    /// The other computer typed it, and they all get to know each other.
    Pairing,
    Add(Box<Draft>),
    Rename {
        id: String,
        was: String,
        name: String,
    },
    Remove {
        id: String,
        name: String,
    },
}

/// How adding one goes, which is the same in every window.
pub struct Computers {
    pub pages: Pages,
    news: UnboundedSender<Paused>,
    code: Option<ShownCode>,
    adding: Option<Adding>,
    looks: bool,
    /// What's nearby, once that's known.
    nearby: Option<Nearby>,
    /// The window that last asked for something that can fail, and what that's called then.
    asked: Option<(u64, &'static str)>,
    /// The one that last chose what happens with ports that are taken.
    refused: Option<u64>,
}

struct Nearby {
    computers: Vec<NearbyComputer>,
    looking: bool,
    why: Option<Words>,
}

/// The six of a code, however they're written.
fn digits(code: &str) -> String {
    code.chars().filter(char::is_ascii_digit).take(6).collect()
}

/// As the other computer shows them.
fn grouped(digits: &str) -> String {
    let (left, right) = digits.split_at(digits.len().min(3));
    if right.is_empty() { left.into() } else { format!("{left} {right}") }
}

/// An address and its port, when it says one.
pub fn parts(address: &str) -> (&str, Option<&str>) {
    let is_port = |port: &str| (1..=5).contains(&port.len()) && port.bytes().all(|own| own.is_ascii_digit());
    match address.rsplit_once(':') {
        Some((host, port)) if is_port(port) && (host.ends_with(']') || !host.contains(':')) => (host, Some(port)),
        _ => (address, None),
    }
}

fn is_name(name: &str) -> bool {
    (1..=NAME).contains(&name.trim().chars().count())
}

impl Computers {
    pub fn new(news: UnboundedSender<Paused>) -> Self {
        Self { news, pages: Pages::default(), code: None, adding: None, looks: false, nearby: None, asked: None, refused: None }
    }

    /// Nobody types in this window anymore.
    pub fn on_pause(&self, panel: &Panel, windows: &mut HashMap<u64, Window>, (view, change): Paused) {
        if let Some(Dialog::Add(draft)) = windows.get_mut(&view).map(|window| &mut window.computers) {
            draft.paused(panel, change);
        }
    }

    pub fn act(&mut self, panel: &Panel, view: u64, window: &mut Window, act: Act, value: &Value) {
        let typed = value.as_str().unwrap_or_default();
        let act = match (act, &mut window.computers) {
            (act @ (Act::ShowCode | Act::Add), dialog) if panel.others().is_empty() && self.code.is_none() => {
                *dialog = Dialog::Open { then: Box::new(act) };
                return;
            }
            (Act::Allow, Dialog::Open { then }) => *then.clone(),
            (act, _) => act,
        };
        let name = match &act {
            Act::Rename(id) | Act::Remove(id) => all(panel).find(|own| own.id == *id).map(|own| called(panel, window, own)),
            _ => None,
        };
        match (act, &mut window.computers) {
            (Act::Info(id), _) => window.computer = id,
            (Act::Ask(id), _) => self.pages.ask(panel, &id),
            (Act::ChooseIcon(id), _) => self.choose_icon(panel, view, id, Some(typed.into())),
            (Act::ResetIcon(id), _) => self.choose_icon(panel, view, id, None),
            (Act::RefusePorts(id), _) => {
                self.refused = Some(view);
                self.pages.refuse_ports(panel, &id, value == true);
            }
            (Act::ShowCode, dialog) => {
                *dialog = Dialog::Code { until: None };
                self.asked = Some((view, "code.failed"));
                panel.control(&Control::ShowCode);
            }
            (Act::Add, dialog) => {
                *dialog = Dialog::Add(Box::new(Draft::new()));
                // How the last one went is old news
                if !matches!(self.adding, Some(Adding::Asking { .. })) {
                    self.end_add(panel);
                }
            }
            (Act::Choose, Dialog::Add(draft)) => self.choose(panel, draft, typed),
            (Act::AddressTyped, Dialog::Add(draft)) => draft.address_typed(typed, view, &self.news),
            (Act::PortTyped, Dialog::Add(draft)) => draft.port_typed(typed, view, &self.news),
            (Act::CodeTyped, Dialog::Add(draft)) => draft.code_typed(typed),
            (Act::UserTyped, Dialog::Add(draft)) => draft.user_typed(typed),
            (Act::PasswordTyped, Dialog::Add(draft)) => draft.password_typed(typed),
            (Act::Next, Dialog::Add(draft)) => self.next(panel, draft),
            (Act::Back, Dialog::Add(draft)) => self.back(panel, draft),
            (Act::SetUpAgain, Dialog::Add(draft)) => self.set_up(panel, draft),
            (Act::UseCode, Dialog::Add(draft)) => self.use_code(panel, draft),
            (Act::Rename(id), dialog) => {
                if let Some(name) = name {
                    *dialog = Dialog::Rename { id, was: name.clone(), name };
                }
            }
            (Act::NameTyped, Dialog::Rename { name, .. }) => *name = typed.into(),
            (Act::RenameNow, dialog) => {
                if let Dialog::Rename { id, was, name } = dialog
                    && is_name(name)
                {
                    if name.trim() != was {
                        self.asked = Some((view, "rename.failed"));
                        panel.control(&Control::RenameComputer { id: id.clone(), name: name.trim().into() });
                    }
                    *dialog = Dialog::None;
                }
            }
            (Act::Remove(id), dialog) => {
                if let Some(name) = name {
                    *dialog = Dialog::Remove { id, name };
                }
            }
            (Act::RemoveNow, dialog) => {
                if let Dialog::Remove { id, .. } = dialog {
                    self.asked = Some((view, "removing.failed"));
                    panel.control(&Control::RemoveComputer { id: id.clone() });
                    *dialog = Dialog::None;
                }
            }
            (Act::Close, dialog) => {
                if matches!(dialog, Dialog::Add(_)) {
                    self.end_add(panel);
                }
                *dialog = Dialog::None;
            }
            // Typed into a dialog that has closed since
            (
                Act::Allow
                | Act::Choose
                | Act::AddressTyped
                | Act::PortTyped
                | Act::CodeTyped
                | Act::UserTyped
                | Act::PasswordTyped
                | Act::Next
                | Act::Back
                | Act::SetUpAgain
                | Act::UseCode
                | Act::NameTyped,
                _,
            ) => {}
        }
    }

    fn choose_icon(&mut self, panel: &Panel, view: u64, id: String, icon: Option<String>) {
        self.asked = Some((view, "info.iconFailed"));
        panel.control(&Control::ChooseIcon { id, icon });
    }

    fn end_add(&mut self, panel: &Panel) {
        if self.adding.take().is_some() {
            panel.control(&Control::EndAdd);
        }
    }

    /// A code ends with the last window that shows it, and looking with the last that chooses.
    pub fn settle(&mut self, panel: &Panel, windows: &HashMap<u64, Window>) {
        let open: HashSet<&str> = windows.values().filter(|window| window.page == Page::Computers).map(|window| window.computer.as_str()).collect();
        self.pages.settle(panel, &all(panel).collect::<Vec<_>>(), &open);
        let looks = windows.values().any(|window| matches!(&window.computers, Dialog::Add(draft) if draft.at == Step::Choose));
        if looks != self.looks {
            self.looks = looks;
            self.nearby = None;
            panel.control(if looks { &Control::LookNearby } else { &Control::EndLookNearby });
        }
        self.settle_adding(panel, windows);
        if self.code.is_some() && !windows.values().any(|window| matches!(window.computers, Dialog::Code { .. })) {
            self.code = None;
            panel.control(&Control::HideCode);
        }
    }

    pub fn on_news(&mut self, panel: &Panel, windows: &mut HashMap<u64, Window>, news: Control) {
        match news {
            Control::Pairing { code, adding } => (self.code, self.adding) = (code, adding),
            Control::Nearby { computers, looking, why } => {
                self.nearby = self.looks.then_some(Nearby { computers, looking, why });
                let first = self.nearby.iter().flat_map(|nearby| &nearby.computers).next().map(|found| found.address.clone());
                for window in windows.values_mut() {
                    if let (Dialog::Add(draft), Some(first)) = (&mut window.computers, &first)
                        && draft.is_open()
                    {
                        self.choose(panel, draft, first);
                    }
                }
                return;
            }
            Control::Address { address, found } => return adding::on_address(windows, &address, &found),
            Control::Computer { id, about, ports, why } => return self.pages.on_answer(&id, about, ports, why),
            Control::PortsNotKept { id, why } => {
                self.pages.ports_not_kept(&id);
                if let Some((view, window)) = self.refused.take().and_then(|view| Some((view, windows.get(&view)?))) {
                    window.toast(panel, view, ToastVariant::Danger, window.say("ports.notSaved"), why.say(&window.lang));
                }
                return;
            }
            Control::GroupTrouble { why } => {
                if self.asked.is_some_and(|(_, what)| what == "info.iconFailed") {
                    self.pages.icon_not_kept();
                }
                if let Some((view, what)) = self.asked.take()
                    && let Some(window) = windows.get_mut(&view)
                {
                    window.toast(panel, view, ToastVariant::Danger, window.say(what), why.say(&window.lang));
                    window.computers = Dialog::None;
                }
                return;
            }
            _ => return,
        }
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        for (view, window) in windows.iter_mut() {
            if let (Dialog::Code { until }, Some(code)) = (&mut window.computers, &self.code) {
                *until = Some(code.until);
            }
            if self.follow(panel, *view, window) {
                window.computers = Dialog::None;
            }
            match (&window.computers, &self.adding) {
                (Dialog::Code { .. }, Some(Adding::Added { .. })) if panel.others().len() > 1 => {
                    window.computers = Dialog::Pairing;
                    continue;
                }
                (Dialog::Code { .. }, Some(Adding::Added { name, one_way, notice })) => {
                    let of = |words| window.say_with(words, &[("name", name)]);
                    let (variant, message) = match notice {
                        Some(notice) => (ToastVariant::Warning, in_words(notice, &window.lang)),
                        None if *one_way => (ToastVariant::Warning, of("adding.oneWay")),
                        None => (ToastVariant::Success, of("adding.bothWays")),
                    };
                    window.toast(panel, *view, variant, window.say("adding.done"), message);
                }
                (Dialog::Code { until: Some(until) }, _) if self.code.is_none() && *until <= now => {
                    window.toast(panel, *view, ToastVariant::Info, window.say("code.ended"), window.say("code.endedHint"));
                }
                _ => continue,
            }
            window.computers = Dialog::None;
        }
        // Whoever waited for it knows
        if matches!(self.adding, Some(Adding::Added { .. })) {
            self.end_add(panel);
        }
    }

    pub fn list(&self, panel: &Panel, window: &Window) -> Vec<Node> {
        let button = |key: &str, symbol: &str, variant, act| {
            Node::from(PaperButton {
                size: ControlSize::Small,
                variant,
                on_click: on(act),
                children: nodes![icon(symbol), window.say(key)],
                ..Default::default()
            })
        };
        let buttons =
            vec![button("list.showCode", "pin", PaperButtonVariant::Outline, Act::ShowCode), button("list.add", "add", PaperButtonVariant::Primary, Act::Add)];
        let header = PaperSectionHeader { title: window.say("computers"), children: buttons, ..Default::default() };
        let rows = all(panel).map(|computer| row(window, computer, called(panel, window, computer), computer.id == panel.own().id));
        let list = PaperList { key: "computers".into(), standalone: true, full_width: true, children: rows.collect(), ..Default::default() };
        nodes![header, list]
    }

    pub fn dialog(&self, panel: &Panel, window: &Window) -> Option<Node> {
        let button =
            |variant, key: &str, disabled, act| PaperButton { variant, disabled, on_click: on(act), children: nodes![window.say(key)], ..Default::default() };
        let cancel = || Node::from(button(PaperButtonVariant::Text, "cancel", false, Act::Close));
        let (title, children, footer) = match &window.computers {
            Dialog::None => return None,
            Dialog::Add(draft) => return Some(self.wizard(panel, window, draft)),
            Dialog::Pairing => {
                let children =
                    PaperFlex { gap: PaperSpacing::Full, padding: PaperSpacing::Full, children: nodes![Self::progress(panel, window)], ..Default::default() };
                (window.say("adding.pairingTitle"), nodes![children], nodes![button(PaperButtonVariant::Primary, "adding.finish", false, Act::Close)])
            }
            Dialog::Open { .. } => {
                let body = PaperText { preset: PaperTextPreset::Text, children: window.say("open.body"), ..Default::default() };
                let allow = button(PaperButtonVariant::Primary, "open.allow", false, Act::Allow);
                (window.say("open.title"), nodes![body], nodes![cancel(), allow])
            }
            Dialog::Code { until } => {
                let waiting = |key| nodes![PaperLoader { loader_status: LoaderStatus::Indeterminate, label: window.say(key), ..Default::default() }];
                let hint = |children| PaperText { preset: PaperTextPreset::Hint, align: Align::Center, children, ..Default::default() };
                let children = match (&self.code, until) {
                    (Some(code), _) if code.address.is_empty() => nodes![hint(window.say("code.hintNoAddress"))],
                    (Some(code), _) => {
                        let digits = PaperText { preset: PaperTextPreset::Title, children: grouped(&code.digits), ..Default::default() };
                        let how = PaperLink { href: "https://paperboard.dev/docs/paperboard/pairing/".into(), size: Some(2), children: window.say("code.how") };
                        let how = PaperFlex { direction: FlexDirection::Row, children: nodes![how], ..Default::default() };
                        nodes![digits, hint(window.say_with("code.hint", &[("name", &panel.own().name), ("address", &code.address)])), how]
                    }
                    (None, Some(_)) => waiting("code.entered"),
                    (None, None) => waiting("code.getting"),
                };
                let align = if self.code.is_some() { Align::Center } else { Align::Stretch };
                let children = PaperFlex { align, gap: PaperSpacing::Full, padding: PaperSpacing::Full, children, ..Default::default() };
                (window.say("code.title"), nodes![children], nodes![button(PaperButtonVariant::Primary, "cancel", false, Act::Close)])
            }
            Dialog::Rename { name, was, .. } => {
                let long = name.trim().chars().count() > NAME;
                let input = PaperInput {
                    key: "name".into(),
                    value: name.clone(),
                    label: window.say("rename.name"),
                    placeholder: window.say("rename.name"),
                    icon: "computer".into(),
                    full_width: true,
                    auto_focus: true,
                    error: if long { window.say_with("rename.tooLong", &[("max", &NAME)]) } else { String::new() },
                    on_input: on(Act::NameTyped),
                    on_submit: on(Act::RenameNow),
                    ..Default::default()
                };
                let save = button(PaperButtonVariant::Primary, "rename.save", !is_name(name) || name.trim() == was, Act::RenameNow);
                (window.say("info.changeName"), nodes![input], nodes![cancel(), save])
            }
            Dialog::Remove { name, .. } => {
                let sure = button(PaperButtonVariant::Danger, "info.remove", false, Act::RemoveNow);
                let body = window.say_with("removing.body", &[("name", &bold(name))]);
                let body = PaperText { preset: PaperTextPreset::Text, children: body, ..Default::default() };
                (window.say_with("removing.title", &[("name", name)]), nodes![body], nodes![cancel(), sure])
            }
        };
        let modal = PaperModal { key: "dialog".into(), title, size: ModalSize::Small, on_close: on(Act::Close), children, footer, ..Default::default() };
        Some(modal.into())
    }
}

/// This computer, and then the others.
pub fn all(panel: &Panel) -> impl Iterator<Item = &ComputerInfo> {
    [panel.own()].into_iter().chain(panel.others())
}

/// Those that can be asked something now, this one first.
pub fn reached(panel: &Panel) -> Vec<ComputerInfo> {
    all(panel).filter(|own| own.id == panel.own().id || own.online).cloned().collect()
}

/// What this window calls a computer.
pub fn called(panel: &Panel, window: &Window, computer: &ComputerInfo) -> String {
    if window.is_here && computer.id == panel.own().id && !computer.has_own_name { window.say("thisComputer") } else { computer.name.clone() }
}

/// How it is, and where it's reached.
pub fn state(window: &Window, computer: &ComputerInfo, own: bool) -> (PaperRole, String) {
    let (status, state) = match &computer.trouble {
        Some(_) if !own => (PaperRole::Danger, "state.unavailable"),
        None if !own && !computer.online => (PaperRole::Warning, "state.connecting"),
        _ => (PaperRole::Success, "state.connected"),
    };
    let words = match parts(&computer.address).0 {
        "" => window.say(state),
        host => window.say_with("state.line", &[("state", &window.say(state)), ("address", &host)]),
    };
    (status, words)
}

fn row(window: &Window, computer: &ComputerInfo, name: String, own: bool) -> Node {
    let tool = |key: &str, symbol: &str, act| {
        Node::from(PaperButton {
            key: format!("{key} {}", computer.id),
            size: ControlSize::Tiny,
            icon: true,
            title: window.say(key),
            on_click: on(act),
            children: nodes![icon(symbol)],
            ..Default::default()
        })
    };
    let (status, description) = state(window, computer, own);
    let remove = (!own).then(|| tool("list.remove", "delete", Act::Remove(computer.id.clone())));
    PaperListItem {
        value: computer.id.clone(),
        icon: computer.icon.clone(),
        children: name,
        description,
        status: Some(status),
        actions: remove.into_iter().chain([tool("list.info", "info", Act::Info(computer.id.clone()))]).collect(),
        ..Default::default()
    }
    .into()
}
