//! Widgets of other panels. Each panel shows its own on a line, as it would in a window, and Home puts that in the
//! widget's tile.
use std::collections::{HashMap, HashSet};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::{Action, Loss, Node, Opening, ViewMessage, WidgetAsk, panel::Panel};
use serde_json::{Value, json};

use crate::Act;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Key {
    pub computer: String,
    pub panel: String,
    pub lang: String,
    pub ask: WidgetAsk,
}

#[derive(Default)]
pub struct Guest {
    line: Option<u64>,
    /// As the panel said it, for what it changes in that.
    said: Value,
    pub root: Option<Node>,
    pub lost: Option<Loss>,
    /// The window that something was done in last.
    window: Option<u64>,
}

#[derive(Default)]
pub struct Guests {
    all: HashMap<Key, Guest>,
    /// The pictures that these lines were asked for.
    pictures: HashSet<(u64, String)>,
}

/// What a window is to do for a panel.
pub struct Wish {
    pub window: u64,
    pub message: ViewMessage,
}

impl Guests {
    pub fn get(&self, key: &Key) -> Option<&Guest> {
        self.all.get(key)
    }

    /// `placed` are shown, or are once someone looks at Home again. Only `seen` ones have a line.
    pub fn settle(&mut self, panel: &mut Panel, placed: &HashSet<Key>, seen: &HashSet<Key>) {
        for (key, guest) in &mut self.all {
            if !seen.contains(key)
                && let Some(line) = guest.line.take()
            {
                panel.hang_up(line);
            }
        }
        self.all.retain(|key, _| placed.contains(key));
        for key in seen {
            let guest = self.all.entry(key.clone()).or_default();
            if guest.line.is_none() {
                let computer = if key.computer == panel.own().id { String::new() } else { key.computer.clone() };
                let (of, lang, widget) = (key.panel.clone(), key.lang.clone(), Some(key.ask.clone()));
                guest.line = Some(panel.open_line(Opening { panel: of, computer, lang, widget, ..Default::default() }));
            }
        }
        let lines: Vec<_> = self.all.values().filter_map(|guest| guest.line).collect();
        self.pictures.retain(|(line, _)| lines.contains(line));
        for name in panel.missing_pictures() {
            for line in &lines {
                if self.pictures.insert((*line, name.into())) {
                    panel.tell(*line, &ViewMessage::AskPicture { name: name.into() });
                }
            }
        }
    }

    fn on(&mut self, line: u64) -> Option<(&Key, &mut Guest)> {
        self.all.iter_mut().find(|(_, guest)| guest.line == Some(line))
    }

    pub fn is_up(&mut self, line: u64) {
        self.pictures.retain(|(own, _)| *own != line);
        if let Some((_, guest)) = self.on(line) {
            guest.lost = None;
        }
    }

    pub fn lost(&mut self, line: u64, why: Loss) {
        if let Some((_, guest)) = self.on(line) {
            (guest.lost, guest.root) = (Some(why), None);
        }
    }

    /// Starts it anew.
    pub fn again(&mut self, panel: &mut Panel, key: &Key) {
        if let Some(line) = self.all.remove(key).and_then(|guest| guest.line) {
            panel.hang_up(line);
        }
    }

    pub fn act(&mut self, panel: &Panel, window: u64, line: u64, on: Value, value: Value) {
        if let Some((_, guest)) = self.on(line) {
            guest.window = Some(window);
            panel.tell(line, &ViewMessage::Act { on: Action::new(on), value });
        }
    }

    /// What a panel said on a line, and what a window is to do about that.
    pub fn hear(&mut self, panel: &mut Panel, line: u64, mut message: Value) -> Option<Wish> {
        let (key, guest) = self.on(line)?;
        match message["is"].as_str() {
            Some("show") => guest.said = message["root"].take(),
            Some("change") => {
                let place = message["at"].as_str().and_then(|at| guest.said.pointer_mut(at))?;
                *place = message["to"].take();
            }
            Some("picture") => {
                if let Ok(ViewMessage::Picture { name, data }) = serde_json::from_value(message)
                    && let Ok(file) = BASE64.decode(data)
                {
                    panel.take_picture(name, file);
                }
                return None;
            }
            _ => {
                if let Some(action) = message.pointer_mut("/action/1") {
                    *action = wrapped(line, action.take());
                }
                let mut message = serde_json::from_value(message).inspect_err(|error| eprintln!("not a message of a widget: {error}")).ok()?;
                // From a widget, it's without the panel
                if let ViewMessage::Open { panel, .. } = &mut message {
                    panel.clone_from(&key.panel);
                }
                let allowed = matches!(message, ViewMessage::Toast(_) | ViewMessage::Browse { .. } | ViewMessage::Copy { .. } | ViewMessage::Open { .. });
                return guest.window.filter(|_| allowed).map(|window| Wish { window, message });
            }
        }
        let mut root = guest.said.clone();
        wrap(line, &mut root);
        guest.root = serde_json::from_value(root).inspect_err(|error| eprintln!("not a widget of {}: {error}", key.panel)).ok();
        None
    }
}

fn wrapped(line: u64, on: Value) -> Value {
    json!(Act::Guest { line, on })
}

/// What's done with it comes to Home, which tells the panel.
fn wrap(line: u64, value: &mut Value) {
    match value {
        Value::Object(own) => {
            for (key, value) in own {
                let is_handler = key.strip_prefix("on").is_some_and(|rest| rest.starts_with(char::is_uppercase));
                match value {
                    Value::Null => {}
                    value if is_handler => *value = wrapped(line, value.take()),
                    value => wrap(line, value),
                }
            }
        }
        Value::Array(own) => own.iter_mut().for_each(|value| wrap(line, value)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use paper::{PaperButton, PaperWidget, PaperWidgetRows, WidgetRow, nodes};

    use super::*;

    #[test]
    fn what_is_done_with_a_widget_goes_through_home() {
        let on = |own: &str| Action::new(json!({ "Start": own, "onto": { "onClick": 1 } }));
        let row = WidgetRow { key: "a".into(), on_click: on("row"), ..Default::default() };
        let button = PaperButton { on_click: on("button"), children: nodes!["Start"], ..Default::default() };
        let widget: Node = PaperWidget { action: nodes![button], children: nodes![PaperWidgetRows { rows: vec![row] }], ..Default::default() }.into();
        let mut own = json!(widget);
        wrap(7, &mut own);
        let Node::PaperWidget(own) = serde_json::from_value(own).unwrap() else { panic!("it's another component") };
        let (Node::PaperButton(button), Node::PaperWidgetRows(rows)) = (&own.action[0], &own.children[0]) else { panic!("they're others") };
        assert!(own.on_press.is_none());
        for (action, name) in [(&button.on_click, "button"), (&rows.rows[0].on_click, "row")] {
            let Ok(Act::Guest { line: 7, on: of }) = action.clone().read() else { panic!("it's not Home's") };
            assert_eq!(Action::new(of), on(name));
        }
    }
}
