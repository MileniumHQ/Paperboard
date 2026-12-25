//! The computers that act as one: adding, naming and removing them.
use std::{
    collections::HashMap,
    fmt::Display,
    time::{SystemTime, UNIX_EPOCH},
};

use paper::{panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Window, bold, icon};

fn on(act: Act) -> Action {
    Action::new(crate::Act::Computers(act))
}

/// The longest name for a computer, as v0.5 has it.
const NAME: usize = 64;

/// Where a computer listens unless it's told otherwise.
const PORT: &str = "45464";
/// The steps of adding one: choosing it, typing its address, and typing its code.
const STEPS: u8 = 3;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// To the page of this one.
    Info(String),
    ShowCode,
    Add,
    /// Others may reach this one from now on.
    Allow,
    /// The computer at this address, or one whose address is typed.
    Choose,
    AddressTyped,
    PortTyped,
    CodeTyped,
    Next,
    Back,
    AddAll,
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
    Add(Draft),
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

/// Which computer to add.
#[derive(Default)]
pub struct Draft {
    at: Step,
    /// The address of the one that's chosen, `TYPED`, or nothing yet.
    chosen: String,
    /// Of the one that's chosen.
    name: String,
    host: String,
    port: String,
    code: String,
    /// Whether adding it was tried from this window, which is where it says how that went.
    asked: bool,
}

/// One that isn't listed.
const TYPED: &str = "typed";

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Step {
    #[default]
    Choose,
    Address,
    Code,
}

impl Draft {
    fn address(&self) -> String {
        if self.chosen != TYPED {
            return self.chosen.clone();
        }
        let (host, port) = (self.host.trim(), self.port.trim());
        let port = if port.is_empty() { PORT } else { port };
        if host.contains(':') && !host.starts_with('[') { format!("[{host}]:{port}") } else { format!("{host}:{port}") }
    }

    /// Whether what's typed or chosen is enough to go on.
    fn can_go_on(&self) -> bool {
        match self.at {
            Step::Choose => !self.chosen.is_empty(),
            Step::Address => !self.host.trim().is_empty(),
            Step::Code => digits(&self.code).len() == 6,
        }
    }
}

/// How adding one goes, which is the same in every window.
#[derive(Default)]
pub struct Computers {
    code: Option<ShownCode>,
    adding: Option<Adding>,
    looks: bool,
    /// What's nearby, once that's known.
    nearby: Option<Nearby>,
    /// The window that last asked for something that can fail, and what that's called then.
    asked: Option<(u64, &'static str)>,
}

struct Nearby {
    computers: Vec<NearbyComputer>,
    looking: bool,
    why: Option<String>,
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
fn parts(address: &str) -> (&str, Option<&str>) {
    let is_port = |port: &str| (1..=5).contains(&port.len()) && port.bytes().all(|own| own.is_ascii_digit());
    match address.rsplit_once(':') {
        Some((host, port)) if is_port(port) && (host.ends_with(']') || !host.contains(':')) => (host, Some(port)),
        _ => (address, None),
    }
}

fn is_about_code(why: &Trouble) -> bool {
    matches!(why, Trouble::WrongCode { .. } | Trouble::Wait { .. } | Trouble::TooManyGuesses | Trouble::NoCode)
}

fn is_name(name: &str) -> bool {
    (1..=NAME).contains(&name.trim().chars().count())
}

impl Computers {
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
        match (act, &mut window.computers) {
            (Act::Info(id), _) => window.computer = id,
            (Act::ShowCode, dialog) => {
                *dialog = Dialog::Code { until: None };
                self.asked = Some((view, "code.failed"));
                panel.control(&Control::ShowCode);
            }
            (Act::Add, dialog) => {
                *dialog = Dialog::Add(Draft { port: PORT.into(), ..Draft::default() });
                // How the last one went is old news. One that's still going on is shown.
                if matches!(self.adding, Some(Adding::Added { .. } | Adding::Failed { .. })) {
                    self.end_add(panel);
                }
            }
            (Act::Choose, Dialog::Add(draft)) => self.choose(draft, typed),
            (Act::AddressTyped, Dialog::Add(draft)) => {
                let (host, port) = parts(typed);
                draft.host = host.into();
                if let Some(port) = port {
                    draft.port = port.into();
                }
            }
            (Act::PortTyped, Dialog::Add(draft)) => draft.port = typed.into(),
            (Act::CodeTyped, Dialog::Add(draft)) => draft.code = grouped(&digits(typed)),
            (Act::Next, Dialog::Add(draft)) if draft.can_go_on() && !self.is_adding() => {
                if draft.at != Step::Code && self.adding.is_some() {
                    self.end_add(panel);
                }
                draft.at = match draft.at {
                    Step::Choose if draft.chosen == TYPED => Step::Address,
                    Step::Choose | Step::Address => Step::Code,
                    Step::Code => {
                        let (address, code) = (draft.address(), digits(&draft.code));
                        self.adding = Some(Adding::Asking { address: address.clone() });
                        draft.asked = true;
                        panel.control(&Control::AddComputer { address, code });
                        Step::Code
                    }
                };
            }
            (Act::Back, Dialog::Add(draft)) if !self.is_adding() => {
                draft.at = if draft.at == Step::Code && draft.chosen == TYPED { Step::Address } else { Step::Choose };
                self.end_add(panel);
            }
            (Act::AddAll, _) => panel.control(&Control::ConfirmAdd),
            (Act::Rename(id), dialog) => {
                if let Some(name) = name_of(panel, &id) {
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
                if let Some(name) = name_of(panel, &id) {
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
            (Act::Allow | Act::Choose | Act::AddressTyped | Act::PortTyped | Act::CodeTyped | Act::Next | Act::Back | Act::NameTyped, _) => {}
        }
    }

    fn is_adding(&self) -> bool {
        matches!(self.adding, Some(Adding::Asking { .. } | Adding::Confirm { .. }))
    }

    /// The computer at this address, which someone chose or which was found first.
    fn choose(&self, draft: &mut Draft, address: &str) {
        let found = self.nearby.iter().flat_map(|nearby| &nearby.computers).find(|found| found.address == address);
        (draft.chosen, draft.name) = found.map_or((TYPED.into(), String::new()), |found| (found.address.clone(), found.name.clone()));
    }

    fn end_add(&mut self, panel: &Panel) {
        self.adding = None;
        panel.control(&Control::EndAdd);
    }

    /// A code ends with the last window that shows it, and looking with the last that chooses.
    pub fn settle(&mut self, panel: &Panel, windows: &HashMap<u64, Window>) {
        let looks = windows.values().any(|window| matches!(&window.computers, Dialog::Add(draft) if draft.at == Step::Choose));
        if looks != self.looks {
            self.looks = looks;
            self.nearby = None;
            panel.control(if looks { &Control::LookNearby } else { &Control::EndLookNearby });
        }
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
                        && draft.chosen.is_empty()
                    {
                        self.choose(draft, first);
                    }
                }
                return;
            }
            Control::GroupTrouble { why } => {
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
            match (&mut window.computers, &self.adding) {
                (Dialog::Code { .. }, Some(Adding::Added { name, one_way })) => {
                    let (variant, message) = if *one_way { (ToastVariant::Warning, "adding.oneWay") } else { (ToastVariant::Success, "adding.bothWays") };
                    window.toast(panel, *view, variant, window.say("adding.done"), window.say_with(message, &[("name", name)]));
                }
                // The new one in the list says enough, unless something isn't right
                (Dialog::Add(_), Some(Adding::Added { name, one_way })) => {
                    if *one_way {
                        let name: &[(&str, &dyn Display)] = &[("name", name)];
                        window.toast(panel, *view, ToastVariant::Warning, window.say_with("adding.added", name), window.say_with("adding.oneWay", name));
                    }
                }
                // It's said where it's typed
                (Dialog::Add(draft), Some(Adding::Failed { why })) if draft.asked && !is_about_code(why) && draft.chosen == TYPED => {
                    draft.at = Step::Address;
                    continue;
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
        let rows = all(panel).map(|computer| row(window, computer, computer.id == panel.own().id));
        let list = PaperList { key: "computers".into(), standalone: true, full_width: true, children: rows.collect(), ..Default::default() };
        nodes![header, list]
    }

    /// The page of one computer.
    pub fn info(&self, panel: &Panel, window: &Window, computer: &ComputerInfo) -> Vec<Node> {
        let own = computer.id == panel.own().id;
        let rename =
            PaperButton { on_click: on(Act::Rename(computer.id.clone())), children: nodes![icon("edit"), window.say("info.changeName")], ..Default::default() };
        let (status, state) = state(window, computer, own);
        let header =
            PaperPageHeader { icon: computer.icon.clone(), title: computer.name.clone(), subtitle: state, status: Some(status), children: nodes![rename] };
        let mut children = Vec::new();
        if let Some(why) = computer.trouble.as_ref().filter(|_| !own) {
            let title = window.say_with("info.unreachable", &[("name", &computer.name)]);
            children.extend(nodes![PaperError { title, error: why.say(&window.lang), ..Default::default() }]);
        }
        let (host, port) = parts(&computer.address);
        let is_name = !host.contains(':') && host.contains(|own: char| own.is_ascii_alphabetic());
        let of_host = (if is_name { "info.networkName" } else { "info.ip" }, host);
        let rows = [Some(of_host).filter(|own| !own.1.is_empty()), port.filter(|_| !own).map(|port| ("info.port", port))];
        let rows: Vec<Node> = rows
            .into_iter()
            .flatten()
            .map(|(key, value)| {
                let title = window.say(key);
                let words = PaperText { preset: PaperTextPreset::Label, children: value.into(), ..Default::default() };
                let copy = PaperCopyButton { text: value.into(), title: window.say_with("info.copy", &[("what", &title)]), ..Default::default() };
                let line = PaperFlex {
                    direction: FlexDirection::Row,
                    align: Align::Center,
                    gap: PaperSpacing::Half,
                    children: nodes![words, copy],
                    ..Default::default()
                };
                PaperSettingItem { key: key.into(), title, children: nodes![line], ..Default::default() }.into()
            })
            .collect();
        if !rows.is_empty() {
            let header = PaperSectionHeader { icon: "lan".into(), title: window.say("info.address"), ..Default::default() };
            let list = PaperSettingList { children: rows, ..Default::default() };
            children.extend(nodes![PaperFlex { gap: PaperSpacing::Half, children: nodes![header, list], ..Default::default() }]);
        }
        if !own {
            let remove = PaperButton {
                variant: PaperButtonVariant::Danger,
                on_click: on(Act::Remove(computer.id.clone())),
                children: nodes![window.say("info.remove")],
                ..Default::default()
            };
            children.extend(nodes![PaperFlex { direction: FlexDirection::Row, children: nodes![remove], ..Default::default() }]);
        }
        nodes![header, PaperFlex { gap: PaperSpacing::Double, children, ..Default::default() }]
    }

    pub fn dialog(&self, panel: &Panel, window: &Window) -> Option<Node> {
        let button =
            |variant, key: &str, disabled, act| PaperButton { variant, disabled, on_click: on(act), children: nodes![window.say(key)], ..Default::default() };
        let cancel = || Node::from(button(PaperButtonVariant::Text, "cancel", false, Act::Close));
        let (title, children, footer) = match &window.computers {
            Dialog::None => return None,
            Dialog::Add(draft) => return Some(self.adding(window, draft)),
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

    /// The steps to another computer.
    fn adding(&self, window: &Window, draft: &Draft) -> Node {
        let many = if let Some(Adding::Confirm { name, also }) = &self.adding { Some((name, also)) } else { None };
        let head = |title: String, body: String| {
            let title = PaperText { preset: PaperTextPreset::Title, children: title, ..Default::default() };
            let body = PaperText { preset: PaperTextPreset::Text, children: body, ..Default::default() };
            Node::from(PaperFlex { gap: PaperSpacing::Half, children: nodes![title, body], ..Default::default() })
        };
        let field = |key: &str, value: &str, symbol: &str, on_input| PaperInput {
            key: key.into(),
            value: value.into(),
            label: window.say(key),
            icon: symbol.into(),
            full_width: true,
            on_input: on(on_input),
            on_submit: on(Act::Next),
            ..Default::default()
        };
        // Why it didn't work, when that's about the code, and when it's about anything else
        let (wrong_code, wrong) = match &self.adding {
            Some(_) if !draft.asked => Default::default(),
            Some(Adding::Failed { why }) if is_about_code(why) => (why.say(&window.lang), String::new()),
            Some(Adding::Failed { why }) => (String::new(), why.say(&window.lang)),
            _ => Default::default(),
        };
        let children = match (many, draft.at) {
            (Some((name, also)), _) => {
                let body = window.say_with("adding.manyBody", &[("name", name), ("count", &also.len())]);
                let row = |(place, name): (usize, &String)| {
                    Node::from(PaperListItem { value: place.to_string(), icon: "desktop_windows".into(), children: name.clone(), ..Default::default() })
                };
                let all = [name].into_iter().chain(also).enumerate().map(row).collect();
                let cancel = PaperButton {
                    variant: PaperButtonVariant::Text,
                    size: ControlSize::Small,
                    on_click: on(Act::Close),
                    children: nodes![window.say("cancel")],
                    ..Default::default()
                };
                nodes![
                    head(window.say_with("adding.manyTitle", &[("count", &(also.len() + 1))]), body),
                    PaperList { key: "all".into(), standalone: true, full_width: true, children: all, ..Default::default() },
                    PaperFlex { direction: FlexDirection::Row, children: nodes![cancel], ..Default::default() },
                ]
            }
            (None, Step::Choose) => self.choosing(window, draft, head(window.say("adding.chooseTitle"), window.say("adding.chooseBody"))),
            (None, Step::Address) => {
                let address = field("adding.address", &draft.host, "language", Act::AddressTyped);
                let fields = nodes![PaperInput { error: wrong, ..address }, field("adding.port", &draft.port, "numbers", Act::PortTyped)];
                let fields = PaperFlex { gap: PaperSpacing::Half, children: fields, ..Default::default() };
                nodes![head(window.say("adding.detailsTitle"), window.say("adding.detailsBody")), fields]
            }
            (None, Step::Code) => {
                let name = if draft.name.is_empty() { draft.host.trim() } else { &draft.name };
                let code = field("adding.code", &draft.code, "lock", Act::CodeTyped);
                let error = if wrong_code.is_empty() { wrong } else { wrong_code };
                let code = PaperInput { auto_focus: true, disabled: self.is_adding(), error, ..code };
                nodes![head(window.say("adding.codeTitle"), window.say_with("adding.codeBody", &[("name", &name)])), code]
            }
        };
        let ends = many.is_some() || draft.at == Step::Code;
        let (words, symbol, act) = match many {
            Some(_) => ("adding.addAll", "check_circle", Act::AddAll),
            None if ends => ("list.add", "check_circle", Act::Next),
            None => ("adding.next", "arrow_forward", Act::Next),
        };
        let on_it = PaperButton {
            key: "next".into(),
            variant: if ends { PaperButtonVariant::Success } else { PaperButtonVariant::Primary },
            effect: true,
            disabled: many.is_none() && (self.is_adding() || !draft.can_go_on()),
            on_click: on(act),
            children: nodes![window.say(words), icon(symbol)],
            ..Default::default()
        };
        let back = (many.is_none() && draft.at != Step::Choose).then(|| PaperButton {
            key: "back".into(),
            variant: PaperButtonVariant::Text,
            disabled: self.is_adding(),
            on_click: on(Act::Back),
            children: nodes![icon("arrow_back"), window.say("adding.back")],
            ..Default::default()
        });
        let step = PaperWizardStep {
            key: format!("step {:?}{}", draft.at, many.is_some()),
            width: PaperSize::PanelLarge,
            step: draft.at as u8,
            steps: STEPS,
            children: nodes![PaperFlex {
                direction: FlexDirection::Row,
                justify: Justify::Center,
                children: nodes![PaperFlex { gap: PaperSpacing::Full, up_to: Some(PaperSize::PanelSmall), children, ..Default::default() }],
                ..Default::default()
            }],
            back: back.into_iter().map(Node::from).collect(),
            footer: nodes![on_it],
            ..Default::default()
        };
        PaperModal { key: "adding".into(), size: ModalSize::Large, fill: true, on_close: on(Act::Close), children: nodes![step], ..Default::default() }.into()
    }

    fn choosing(&self, window: &Window, draft: &Draft, head: Node) -> Vec<Node> {
        let mut children = vec![head];
        let nearby = self.nearby.as_ref();
        if let Some(why) = nearby.and_then(|nearby| nearby.why.as_ref()) {
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "wifi_find".into(),
                title: window.say("adding.cantLook"),
                children: nodes![window.say_with("adding.cantLookBody", &[("reason", &why.trim_end_matches('.'))])],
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
            children.extend(nodes![PaperText { preset: PaperTextPreset::Hint, children: window.say("adding.looking"), ..Default::default() }]);
        }
        children
    }
}

/// This computer, and then the others.
pub fn all(panel: &Panel) -> impl Iterator<Item = &ComputerInfo> {
    [panel.own()].into_iter().chain(panel.others())
}

fn name_of(panel: &Panel, id: &str) -> Option<String> {
    all(panel).find(|computer| computer.id == id).map(|computer| computer.name.clone())
}

/// How it is, and where it's reached.
fn state(window: &Window, computer: &ComputerInfo, own: bool) -> (PaperRole, String) {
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

fn row(window: &Window, computer: &ComputerInfo, own: bool) -> Node {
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
        children: computer.name.clone(),
        description,
        status: Some(status),
        actions: remove.into_iter().chain([tool("list.info", "info", Act::Info(computer.id.clone()))]).collect(),
        ..Default::default()
    }
    .into()
}
