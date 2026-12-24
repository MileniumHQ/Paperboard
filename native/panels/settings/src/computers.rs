//! The computers that act as one: adding, naming and removing them.
use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

use paper::{panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::WORDS;

/// The longest name for a computer, as v0.5 has it.
const NAME: usize = 64;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    ShowCode,
    Add,
    /// The computer at this address, or one whose address is typed.
    Choose,
    AddressTyped,
    CodeTyped,
    AddNow,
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
    /// This computer's code, once there is one.
    Code {
        until: Option<u64>,
    },
    Add {
        to: To,
        address: String,
        code: String,
    },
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
#[derive(Debug, PartialEq)]
pub enum To {
    Choosing,
    /// One nearby, by its name.
    Nearby(String),
    Address,
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
    dialog: Dialog,
}

impl Window {
    fn say(&self, key: &str) -> String {
        self.say_with(key, &[])
    }

    fn say_with(&self, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.lang, key, values)
    }

    fn toast(&self, panel: &Panel, view: u64, variant: ToastVariant, title: &str, message: String) {
        panel.say(view, &ViewMessage::Toast { title: self.say(title), message, variant });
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

fn can_add(address: &str, code: &str) -> bool {
    !address.trim().is_empty() && digits(code).len() == 6
}

fn digits(code: &str) -> String {
    code.chars().filter(char::is_ascii_digit).collect()
}

fn is_name(name: &str) -> bool {
    (1..=NAME).contains(&name.trim().chars().count())
}

impl Computers {
    pub fn act(&mut self, panel: &Panel, view: u64, window: &mut Window, act: Act, value: &Value) {
        let typed = value.as_str().unwrap_or_default();
        match (act, &mut window.dialog) {
            (Act::ShowCode, dialog) => {
                *dialog = Dialog::Code { until: None };
                self.asked = Some((view, "failed.code"));
                panel.control(&Control::ShowCode);
            }
            (Act::Add, dialog) => {
                *dialog = Dialog::Add { to: To::Choosing, address: String::new(), code: String::new() };
                // How the last one went is old news. One that's still going on is shown.
                if matches!(self.adding, Some(Adding::Added { .. } | Adding::Failed { .. })) {
                    self.end_add(panel);
                }
            }
            (Act::Choose, Dialog::Add { to, address, .. }) => {
                let found = self.nearby.iter().flat_map(|nearby| &nearby.computers).find(|found| found.address == typed);
                (*to, *address) = found.map_or((To::Address, String::new()), |found| (To::Nearby(found.name.clone()), found.address.clone()));
            }
            (Act::AddressTyped, Dialog::Add { address, .. }) => *address = typed.into(),
            (Act::CodeTyped, Dialog::Add { code, .. }) => *code = typed.into(),
            (Act::AddNow, Dialog::Add { address, code, .. }) => {
                if can_add(address, code) && !matches!(self.adding, Some(Adding::Asking { .. } | Adding::Confirm { .. })) {
                    let address = address.trim().to_string();
                    self.adding = Some(Adding::Asking { address: address.clone() });
                    panel.control(&Control::AddComputer { address, code: digits(code) });
                }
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
                        self.asked = Some((view, "failed.rename"));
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
                    self.asked = Some((view, "failed.remove"));
                    panel.control(&Control::RemoveComputer { id: id.clone() });
                    *dialog = Dialog::None;
                }
            }
            (Act::Close, dialog) => {
                if matches!(dialog, Dialog::Add { .. }) {
                    self.end_add(panel);
                }
                *dialog = Dialog::None;
            }
            // Typed into a dialog that has closed since
            (Act::Choose | Act::AddressTyped | Act::CodeTyped | Act::AddNow | Act::NameTyped, _) => {}
        }
    }

    fn end_add(&mut self, panel: &Panel) {
        self.adding = None;
        panel.control(&Control::EndAdd);
    }

    /// A code ends with the last window that shows it, and looking with the last that chooses.
    pub fn settle(&mut self, panel: &Panel, windows: &HashMap<u64, Window>) {
        let looks = windows.values().any(|window| matches!(window.dialog, Dialog::Add { to: To::Choosing, .. }));
        if looks != self.looks {
            self.looks = looks;
            self.nearby = None;
            panel.control(if looks { &Control::LookNearby } else { &Control::EndLookNearby });
        }
        if self.code.is_some() && !windows.values().any(|window| matches!(window.dialog, Dialog::Code { .. })) {
            self.code = None;
            panel.control(&Control::HideCode);
        }
    }

    pub fn on_news(&mut self, panel: &Panel, windows: &mut HashMap<u64, Window>, news: Control) {
        match news {
            Control::Pairing { code, adding } => (self.code, self.adding) = (code, adding),
            Control::Nearby { computers, looking, why } => {
                self.nearby = self.looks.then_some(Nearby { computers, looking, why });
                return;
            }
            Control::GroupTrouble { why } => {
                if let Some((view, what)) = self.asked.take()
                    && let Some(window) = windows.get_mut(&view)
                {
                    window.toast(panel, view, ToastVariant::Danger, what, why.say(&window.lang));
                    window.dialog = Dialog::None;
                }
                return;
            }
            _ => return,
        }
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        for (view, window) in windows.iter_mut() {
            if let (Dialog::Code { until }, Some(code)) = (&mut window.dialog, &self.code) {
                *until = Some(code.until);
            }
            match (&window.dialog, &self.adding) {
                (Dialog::Code { .. } | Dialog::Add { .. }, Some(Adding::Added { name, one_way })) => {
                    let (variant, message) = if *one_way { (ToastVariant::Warning, "adding.oneWay") } else { (ToastVariant::Success, "adding.bothWays") };
                    window.toast(panel, *view, variant, "adding.added", window.say_with(message, &[("name", name)]));
                }
                (Dialog::Code { until: Some(until) }, _) if self.code.is_none() && *until <= now => {
                    window.toast(panel, *view, ToastVariant::Info, "code.ended", window.say("code.endedHint"));
                }
                _ => continue,
            }
            window.dialog = Dialog::None;
        }
        // Whoever waited for it knows
        if matches!(self.adding, Some(Adding::Added { .. })) {
            self.end_add(panel);
        }
    }

    pub fn draw(&self, panel: &Panel, window: &Window) -> Node {
        let button = |key: &str, symbol: &str, variant, act| {
            Node::from(PaperButton {
                size: ControlSize::Small,
                variant,
                on_click: Action::new(act),
                children: nodes![icon(symbol), window.say(key)],
                ..Default::default()
            })
        };
        let header = PaperSectionHeader {
            title: window.say("computers"),
            children: vec![button("showCode", "pin", PaperButtonVariant::Outline, Act::ShowCode), button("add", "add", PaperButtonVariant::Primary, Act::Add)],
            ..Default::default()
        };
        let own = row(window, panel.own(), true);
        let rows = [own].into_iter().chain(panel.others().iter().map(|other| row(window, other, false)));
        let list = PaperList { key: "computers".into(), standalone: true, full_width: true, children: rows.collect(), ..Default::default() };
        let page = PaperPage { key: "page".into(), children: nodes![header, list], ..Default::default() };
        let children = [page.into()].into_iter().chain(self.dialog(panel, window)).collect();
        PaperFlex { grow: true, children, ..Default::default() }.into()
    }

    fn dialog(&self, panel: &Panel, window: &Window) -> Option<Node> {
        let button = |variant, key: &str, disabled, act| PaperButton {
            variant,
            disabled,
            on_click: Action::new(act),
            children: nodes![window.say(key)],
            ..Default::default()
        };
        let close = |key| Node::from(button(PaperButtonVariant::Text, key, false, Act::Close));
        let words = |children: String| PaperText { children, ..Default::default() };
        let (title, children, footer) = match (&window.dialog, &self.adding) {
            (Dialog::None, _) => return None,
            (Dialog::Code { until }, _) => {
                let waiting = |key| nodes![PaperLoader { loader_status: LoaderStatus::Indeterminate, label: window.say(key), ..Default::default() }];
                let children = match (&self.code, until) {
                    (Some(code), _) if code.address.is_empty() => nodes![words(window.say("code.hintNoAddress"))],
                    (Some(code), _) => {
                        let (left, right) = code.digits.split_at(code.digits.len() / 2);
                        let digits =
                            PaperText { size: Some(7), weight: Some(700), align: Align::Center, children: format!("{left} {right}"), ..Default::default() };
                        nodes![digits, words(window.say_with("code.hint", &[("name", &panel.own().name), ("address", &code.address)]))]
                    }
                    (None, Some(_)) => waiting("code.entered"),
                    (None, None) => waiting("code.getting"),
                };
                (window.say("code.title"), children, vec![close("close")])
            }
            (Dialog::Add { .. }, Some(Adding::Confirm { name, also })) => {
                let count = also.len() + 1;
                let body = window.say_with("adding.manyBody", &[("name", name), ("count", &also.len())]);
                let all = [name].into_iter().chain(also);
                let all = all.map(|name| PaperListItem { value: name.clone(), icon: "computer".into(), children: name.clone(), ..Default::default() }.into());
                let all = PaperList { key: "all".into(), compact: true, standalone: true, full_width: true, children: all.collect(), ..Default::default() };
                let sure = button(PaperButtonVariant::Primary, "adding.addAll", false, Act::AddAll);
                (window.say_with("adding.manyTitle", &[("count", &count)]), nodes![words(body), all], nodes![close("cancel"), sure])
            }
            (Dialog::Add { to: To::Choosing, .. }, _) => {
                let mut rows: Vec<Node> = Vec::new();
                let nearby = self.nearby.as_ref();
                for found in nearby.iter().flat_map(|nearby| &nearby.computers) {
                    let (value, description) = (found.address.clone(), found.address.clone());
                    rows.push(PaperListItem { value, icon: found.icon.clone(), children: found.name.clone(), description, ..Default::default() }.into());
                }
                if rows.is_empty() && nearby.is_none_or(|nearby| nearby.looking) {
                    let loader_status = Some(LoaderStatus::Indeterminate);
                    rows.push(
                        PaperListItem { value: "looking".into(), loader_status, disabled: true, children: window.say("adding.looking"), ..Default::default() }
                            .into(),
                    );
                }
                rows.push(
                    PaperListItem { value: "address".into(), icon: "keyboard".into(), children: window.say("adding.typeAddress"), ..Default::default() }.into(),
                );
                let list = PaperList {
                    key: "nearby".into(),
                    standalone: true,
                    full_width: true,
                    on_value_change: Action::new(Act::Choose),
                    children: rows,
                    ..Default::default()
                };
                let why = nearby.and_then(|nearby| nearby.why.as_ref()).map(|why| words(window.say_with("adding.cantLook", &[("why", why)])).into());
                let children = nodes![words(window.say("adding.hint"))].into_iter().chain(why).chain([list.into()]).collect();
                (window.say("add"), children, nodes![close("cancel")])
            }
            (Dialog::Add { to, address, code }, adding) => {
                let asking = matches!(adding, Some(Adding::Asking { .. }));
                let (mut wrong_address, mut wrong_code) = Default::default();
                if let Some(Adding::Failed { why }) = adding {
                    let about_code = matches!(why, Trouble::WrongCode { .. } | Trouble::Wait { .. } | Trouble::TooManyGuesses | Trouble::NoCode);
                    *(if about_code { &mut wrong_code } else { &mut wrong_address }) = why.say(&window.lang);
                }
                let field = |key: &str, value: &str, on_input| PaperInput {
                    key: key.into(),
                    value: value.into(),
                    label: window.say(key),
                    full_width: true,
                    disabled: asking,
                    on_input: Action::new(on_input),
                    on_submit: Action::new(Act::AddNow),
                    ..Default::default()
                };
                let code_field = field("adding.code", code, Act::CodeTyped);
                let children = match to {
                    To::Nearby(name) => nodes![
                        words(window.say_with("adding.codeHint", &[("name", name)])),
                        // Nobody typed the address, so what's wrong with it has no field of its own
                        PaperInput { auto_focus: true, error: if wrong_code.is_empty() { wrong_address } else { wrong_code }, ..code_field },
                    ],
                    _ => nodes![
                        words(window.say("adding.hint")),
                        PaperInput { auto_focus: true, error: wrong_address, ..field("adding.address", address, Act::AddressTyped) },
                        PaperInput { error: wrong_code, ..code_field },
                    ],
                };
                let add = PaperButton { busy: asking, ..button(PaperButtonVariant::Primary, "adding.add", !can_add(address, code), Act::AddNow) };
                (window.say("add"), children, nodes![close("cancel"), add])
            }
            (Dialog::Rename { name, .. }, _) => {
                let long = name.trim().chars().count() > NAME;
                let input = PaperInput {
                    key: "name".into(),
                    value: name.clone(),
                    label: window.say("rename.name"),
                    full_width: true,
                    auto_focus: true,
                    error: if long { window.say_with("rename.tooLong", &[("max", &NAME)]) } else { String::new() },
                    on_input: Action::new(Act::NameTyped),
                    on_submit: Action::new(Act::RenameNow),
                    ..Default::default()
                };
                let save = button(PaperButtonVariant::Primary, "rename.save", !is_name(name), Act::RenameNow);
                (window.say("changeName"), nodes![input], nodes![close("cancel"), save])
            }
            (Dialog::Remove { name, .. }, _) => {
                let sure = button(PaperButtonVariant::Danger, "removing.remove", false, Act::RemoveNow);
                let body = words(window.say_with("removing.body", &[("name", name)]));
                (window.say_with("removing.title", &[("name", name)]), nodes![body], nodes![close("cancel"), sure])
            }
        };
        let modal =
            PaperModal { key: "dialog".into(), title, size: ModalSize::Small, on_close: Action::new(Act::Close), children, footer, ..Default::default() };
        Some(modal.into())
    }
}

fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

fn name_of(panel: &Panel, id: &str) -> Option<String> {
    [panel.own()].into_iter().chain(panel.others()).find(|computer| computer.id == id).map(|computer| computer.name.clone())
}

fn row(window: &Window, computer: &ComputerInfo, own: bool) -> Node {
    let (status, state) = match &computer.trouble {
        _ if own => (PaperRole::Success, window.say("state.this")),
        None if computer.online => (PaperRole::Success, window.say("state.connected")),
        None => (PaperRole::Warning, window.say("state.connecting")),
        Some(Trouble::Unreachable { .. }) => (PaperRole::Danger, window.say("state.unavailable")),
        Some(why) => (PaperRole::Warning, why.say(&window.lang)),
    };
    let tool = |key: &str, symbol: &str, act| {
        Node::from(PaperButton {
            key: format!("{key} {}", computer.id),
            size: ControlSize::Tiny,
            icon: true,
            title: window.say(key),
            on_click: Action::new(act),
            children: nodes![icon(symbol)],
            ..Default::default()
        })
    };
    let mut actions = vec![tool("changeName", "edit", Act::Rename(computer.id.clone()))];
    if !own {
        actions.push(tool("remove", "delete", Act::Remove(computer.id.clone())));
    }
    PaperListItem {
        value: computer.id.clone(),
        icon: computer.icon.clone(),
        children: computer.name.clone(),
        description: match computer.address.as_str() {
            "" => state,
            address => window.say_with("state.line", &[("state", &state), ("address", &address)]),
        },
        status: Some(status),
        actions,
        ..Default::default()
    }
    .into()
}
