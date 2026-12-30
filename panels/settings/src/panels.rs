//! What's done to a panel from its tile: its menu, and what asks before it's removed or doesn't run anymore.
use std::collections::{BTreeMap, HashMap};

use paper::{blocks::BlockWant, panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{sync::watch, task::JoinSet};

use crate::{News, Window, computers, own::Own, paperboard::Paperboard};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// In its menu. The other way around on the computer with this ID.
    Turn(String),
    Restart,
    Remove,
    /// The menu went away, which is the end only when nothing in it was picked.
    Left,
    /// Whether what it keeps goes too.
    Data,
    Do,
}

#[derive(Clone, PartialEq)]
enum What {
    /// Its menu, once it's known on which computers it's disabled. Those without an answer aren't in here.
    Menu {
        disabled: Option<BTreeMap<String, bool>>,
    },
    Restart,
    /// From every computer, and with all it keeps there if that's true.
    Remove {
        data: bool,
    },
    /// So many things of it run, which isn't known at first.
    Disable {
        programs: Option<u64>,
    },
    Enable,
}

pub enum Heard {
    Disabled(BTreeMap<String, bool>),
    Programs(Result<u64, String>),
    /// It's done, unless something is here: why, and on which computer when there are others.
    Went(Vec<(Option<String>, String)>),
}

pub struct Dialog {
    what: What,
    id: String,
    /// The ID of the one that it's about.
    computer: String,
    /// It's on this computer only, whatever the others have by the same ID.
    is_uploaded: bool,
    busy: bool,
    /// Nothing is asked, so nothing is shown.
    quiet: bool,
}

fn tell(paperboard: &Paperboard, view: u64, heard: impl Future<Output = Heard> + Send + 'static) {
    let news = paperboard.news.clone();
    // quiet: fails only when the panel itself is ending
    tokio::spawn(async move { drop(news.send(News::Panel(view, heard.await))) });
}

/// What there's to know of a panel on this computer.
fn known(
    panel: &mut Panel,
    paperboard: &mut Paperboard,
    on: &ComputerInfo,
    lang: &str,
    id: &str,
) -> impl Future<Output = Result<Value, String>> + Send + use<> {
    let want = BlockWant::Read { block: "value.panels".into(), inputs: Default::default() };
    let (all, id) = (paperboard.ask(panel, on, lang, want, watch::Sender::new(0.)), id.to_string());
    async move { Ok(all.await?.as_array().into_iter().flatten().find(|own| own["id"] == *id).cloned().unwrap_or_default()) }
}

impl Dialog {
    /// The menu of a panel at `menu/<panel>`, and at `enable/<panel>` what someone sees who opens one that's disabled.
    pub fn at(panel: &mut Panel, paperboard: &mut Paperboard, parts: &Own, view: u64, lang: &str, place: &str) -> Option<Self> {
        let (what, id) = place.split_once('/')?;
        let is_uploaded = parts.parts().iter().any(|part| part.info.id == id && part.info.uploaded);
        let own = Self { what: What::Enable, id: id.into(), computer: panel.own().id.clone(), is_uploaded, busy: false, quiet: false };
        match what {
            "enable" => Some(own),
            "menu" => {
                let mut asked = JoinSet::new();
                for computer in own.reached(panel) {
                    let answer = known(panel, paperboard, &computer, lang, id);
                    asked.spawn(async move { Some((computer.id, !answer.await.ok()?["enabled"].as_bool()?)) });
                }
                tell(paperboard, view, async move { Heard::Disabled(asked.join_all().await.into_iter().flatten().collect()) });
                Some(Self { what: What::Menu { disabled: None }, ..own })
            }
            _ => None,
        }
    }

    pub fn act(&mut self, panel: &mut Panel, paperboard: &mut Paperboard, view: u64, lang: &str, act: Act, value: &Value) {
        if self.busy {
            return;
        }
        match (act, &mut self.what) {
            (Act::Turn(computer), What::Menu { disabled: Some(disabled) }) => {
                let is_disabled = disabled.get(&computer) == Some(&true);
                (self.computer, self.quiet) = (computer, true);
                if is_disabled {
                    self.what = What::Enable;
                    return self.go(panel, paperboard, view, lang);
                }
                self.what = What::Disable { programs: None };
                self.busy = true;
                let Some(on) = computers::reached(panel).into_iter().find(|own| own.id == self.computer) else { return };
                let answer = known(panel, paperboard, &on, lang, &self.id);
                tell(paperboard, view, async move { Heard::Programs(answer.await.map(|own| own["programs"].as_u64().unwrap_or_default())) });
            }
            (Act::Restart, What::Menu { .. }) => {
                (self.what, self.quiet) = (What::Restart, true);
                self.go(panel, paperboard, view, lang);
            }
            (Act::Left, What::Menu { .. }) => panel.say(view, &ViewMessage::Close),
            (Act::Remove, What::Menu { .. }) => self.what = What::Remove { data: false },
            (Act::Data, What::Remove { data }) => *data = value == true,
            (Act::Do, What::Remove { .. } | What::Disable { .. } | What::Enable) => self.go(panel, paperboard, view, lang),
            _ => {}
        }
    }

    /// The computers that it's on, as far as they can be reached. This one is first.
    fn reached(&self, panel: &Panel) -> Vec<ComputerInfo> {
        let mut all = computers::reached(panel);
        all.truncate(if self.is_uploaded { 1 } else { all.len() });
        all
    }

    /// Does what it's about.
    fn go(&mut self, panel: &mut Panel, paperboard: &mut Paperboard, view: u64, lang: &str) {
        let mut on = self.reached(panel);
        let several = on.len() > 1;
        let (command, data) = match self.what {
            What::Menu { .. } => return,
            What::Remove { data } => ("remove-panel", data),
            What::Disable { .. } => ("disable-panel", false),
            What::Enable => ("enable-panel", false),
            What::Restart => ("restart-panel", false),
        };
        match self.what {
            // The others hear of it, but only they can get to what it keeps there
            What::Remove { data: false } => on.truncate(1),
            What::Remove { data: true } => {}
            _ => on.retain(|own| own.id == self.computer),
        }
        self.busy = true;
        let mut asked = Vec::new();
        for own in on {
            let inputs = if command == "remove-panel" { json!({ "panel": self.id, "data": data }) } else { json!({ "panel": self.id }) };
            asked.push((own.name.clone(), paperboard.run(panel, &own, lang, command, inputs, watch::Sender::new(0.))));
        }
        tell(paperboard, view, async move {
            let mut failed = Vec::new();
            for (computer, went) in asked {
                if let Err(why) = went.await {
                    failed.push((several.then_some(computer), why));
                }
            }
            Heard::Went(failed)
        });
    }

    fn name(&self, own: &Own, lang: &str) -> String {
        own.parts().iter().find(|part| part.info.id == self.id).map_or_else(|| self.id.clone(), |part| part.info.name_in(lang).into())
    }

    /// The name of the computer it's about, when there's more than one.
    fn on(&self, panel: &Panel) -> Option<String> {
        computers::all(panel).find(|own| own.id == self.computer && !panel.others().is_empty()).map(|own| own.name.clone())
    }

    fn menu(&self, panel: &Panel, window: &Window, disabled: Option<&BTreeMap<String, bool>>) -> Node {
        let Some(disabled) = disabled else { return PaperFlex::default().into() };
        let own = &panel.own().id;
        let is = |computer: &str| disabled.get(computer) == Some(&true);
        let item = |icon: &str, key: &str, on: Act| PaperContextMenuItem {
            icon: icon.into(),
            on_click: act(on),
            children: window.say(&format!("panels.{key}")),
            ..Default::default()
        };
        let turn: Node = if panel.others().is_empty() || self.is_uploaded {
            let (icon, key) = if is(own) { ("power", "enablePanel") } else { ("power_off", "disablePanel") };
            item(icon, key, Act::Turn(own.clone())).into()
        } else {
            let on = computers::all(panel).map(|computer| {
                let children = computers::called(panel, window, computer);
                let (disabled, checked) = (!disabled.contains_key(&computer.id), is(&computer.id));
                let on_click = act(Act::Turn(computer.id.clone()));
                PaperContextMenuItem { icon: computer.icon.clone(), checked, disabled, on_click, children, ..Default::default() }.into()
            });
            PaperContextMenuSub { icon: "power_off".into(), label: window.say("panels.disableOn"), children: on.collect() }.into()
        };
        let children = nodes![
            PaperContextMenuItem { disabled: is(own), ..item("refresh", "restart", Act::Restart) },
            turn,
            PaperContextMenuItem { danger: true, ..item("delete", "remove", Act::Remove) }
        ];
        PaperContextMenu { key: "menu".into(), on_close: act(Act::Left), children, ..Default::default() }.into()
    }

    pub fn draw(&self, panel: &Panel, window: &Window, own: &Own) -> Node {
        let name = self.name(own, &window.lang);
        if self.quiet {
            return PaperFlex::default().into();
        }
        let say = |key: &str| window.say(&format!("panels.{key}"));
        let text = |text: String| PaperText { preset: PaperTextPreset::Text, children: text, ..Default::default() };
        let on = self.on(panel);
        let of = |key: &str| match &on {
            Some(computer) => window.say_with(&format!("panels.{key}On"), &[("name", &name), ("computer", computer)]),
            None => window.say_with(&format!("panels.{key}"), &[("name", &name)]),
        };
        let can = !self.busy;
        let (title, children, variant, words) = match self.what {
            What::Menu { ref disabled } => return self.menu(panel, window, disabled.as_ref()),
            What::Restart => return PaperFlex::default().into(),
            What::Remove { data } => {
                let several = !panel.others().is_empty() && !self.is_uploaded;
                let is_there = |own: &&ComputerInfo| own.id == panel.own().id || own.online;
                let names = |all: Vec<&ComputerInfo>| window.names(&all.iter().map(|own| own.name.as_str()).collect::<Vec<_>>());
                let (there, off): (Vec<_>, Vec<_>) = computers::all(panel).filter(|own| several || own.id == panel.own().id).partition(is_there);
                let checkbox = PaperCheckbox {
                    key: "data".into(),
                    checked: data,
                    disabled: self.busy,
                    label: say(if several { "deleteDataEverywhere" } else { "deleteData" }),
                    description: if several { window.say_with("panels.deleteDataOn", &[("computers", &names(there))]) } else { say("deleteDataHint") },
                    on_change: act(Act::Data),
                };
                let mut children = nodes![text(say(if several { "removeEverywhere" } else { "removeHere" })), checkbox];
                if !off.is_empty() {
                    let why = window.say_with(if data { "panels.offDataStays" } else { "panels.offLater" }, &[("computers", &names(off))]);
                    let variant = data.then_some(PaperRole::Warning);
                    children.push(PaperQuote { variant, icon: "cloud_off".into(), children: nodes![why], ..Default::default() }.into());
                }
                let title = window.say_with("panels.removeTitle", &[("name", &name)]);
                (title, children, PaperButtonVariant::Danger, if self.busy { "removing" } else { "removeButton" })
            }
            What::Disable { programs } => {
                let runs = window.say_with(if on.is_some() { "panels.runningThere" } else { "panels.running" }, &[("count", &programs.unwrap_or_default())]);
                (of("disableTitle"), nodes![text(runs)], PaperButtonVariant::Danger, if self.busy { "disabling" } else { "disable" })
            }
            What::Enable => {
                let body = say(if on.is_some() { "disabledBodyThere" } else { "disabledBody" });
                (of("disabledTitle"), nodes![text(body)], PaperButtonVariant::Primary, if self.busy { "enabling" } else { "enable" })
            }
        };
        let cancel = PaperButton {
            key: "cancel".into(),
            variant: PaperButtonVariant::Text,
            disabled: self.busy,
            on_click: Action::new(crate::Act::Close),
            children: nodes![window.say("cancel")],
            ..Default::default()
        };
        let done = PaperButton { key: "do".into(), variant, disabled: !can, on_click: act(Act::Do), children: nodes![say(words)], ..Default::default() };
        PaperModal {
            key: "panel".into(),
            title,
            size: ModalSize::Small,
            on_close: if self.busy { Action::default() } else { Action::new(crate::Act::Close) },
            children: nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }],
            footer: nodes![cancel, done],
            ..Default::default()
        }
        .into()
    }
}

fn act(act: Act) -> Action {
    Action::new(crate::Act::Panel(act))
}

pub fn on_news(panel: &mut Panel, paperboard: &mut Paperboard, windows: &mut HashMap<u64, Window>, own: &Own, view: u64, heard: Heard) {
    let Some(window) = windows.get_mut(&view) else { return };
    let crate::Over::Panel(dialog) = &mut window.over else { return };
    let failed = match heard {
        Heard::Disabled(on) => {
            if let What::Menu { disabled } = &mut dialog.what {
                *disabled = Some(on);
            }
            return;
        }
        Heard::Programs(Ok(0)) => return dialog.go(panel, paperboard, view, &window.lang),
        Heard::Programs(Ok(count)) => {
            (dialog.what, dialog.busy, dialog.quiet) = (What::Disable { programs: Some(count) }, false, false);
            return;
        }
        Heard::Programs(Err(why)) => vec![(None, why)],
        Heard::Went(failed) => failed,
    };
    dialog.busy = false;
    let (what, quiet) = (dialog.what.clone(), dialog.quiet);
    if failed.is_empty() {
        let opens = what == What::Enable && !quiet;
        return panel.say(view, &if opens { ViewMessage::Open { panel: dialog.id.clone(), at: String::new(), with: None } } else { ViewMessage::Close });
    }
    let (name, on) = (dialog.name(own, &window.lang), dialog.on(panel));
    let of = |key: &str| match &on {
        Some(on) => window.say_with(&format!("panels.{key}On"), &[("name", &name), ("computer", on)]),
        None => window.say_with(&format!("panels.{key}"), &[("name", &name)]),
    };
    let title = match what {
        What::Menu { .. } | What::Restart => window.say_with("panels.restartFailed", &[("name", &name)]),
        What::Remove { .. } => window.say_with("panels.removeFailed", &[("name", &name)]),
        What::Disable { .. } => of("disableFailed"),
        What::Enable => of("enableFailed"),
    };
    let line = |(computer, why): (Option<String>, String)| match computer.filter(|_| matches!(what, What::Remove { .. })) {
        Some(computer) => window.say_with("panels.onComputer", &[("computer", &computer), ("text", &why)]),
        None => why,
    };
    let why = failed.into_iter().map(line).collect::<Vec<_>>().join("\n");
    window.toast(panel, view, ToastVariant::Danger, title, why);
    if quiet {
        panel.say(view, &ViewMessage::Close);
    }
}
