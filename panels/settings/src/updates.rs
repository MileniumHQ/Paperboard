//! Having everything be the newest there is, now.
use std::collections::HashMap;

use paper::{panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::{News, Window, computers, icon, paperboard::Paperboard};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    Now,
}

/// What looking came to on all of the computers.
#[derive(Clone, Default)]
pub struct Outcome {
    updated: u64,
    held: u64,
    linked: u64,
    failed: u64,
    why: Option<String>,
}

impl Outcome {
    fn add(&mut self, went: Result<Value, String>) {
        match went {
            Ok(own) => {
                let count = |of: &str| own[of].as_u64().unwrap_or_default();
                self.updated += count("updated");
                self.held += count("held");
                self.linked += count("linked");
                self.failed += count("failed");
                self.why = self.why.take().or(own["why"].as_str().map(String::from));
            }
            Err(why) => (self.failed, self.why) = (self.failed + 1, self.why.take().or(Some(why))),
        }
    }

    fn say(&self, window: &Window) -> String {
        let counted = |key: &str, count: u64| (count > 0).then(|| window.say_with(&format!("updates.{key}"), &[("count", &count)]));
        let failed = counted("failed", self.failed).map(|failed| {
            let why = self.why.clone().unwrap_or(failed);
            if why.ends_with(['.', '!', '?']) { why } else { format!("{why}.") }
        });
        let mut said: Vec<_> = [counted("installed", self.updated), counted("held", self.held), failed].into_iter().flatten().collect();
        if said.is_empty() {
            said.push(window.say("updates.upToDate"));
        }
        said.extend(counted("linked", self.linked));
        said.join(" ")
    }
}

/// The same in every window.
#[derive(Default)]
pub enum Updates {
    #[default]
    NotYet,
    Looking,
    Came(Outcome),
}

impl Updates {
    pub fn now(&mut self, panel: &mut Panel, paperboard: &mut Paperboard, view: u64, window: &Window) {
        if matches!(self, Self::Looking) {
            return;
        }
        *self = Self::Looking;
        panel.say(view, &ViewMessage::Update);
        let asked: Vec<_> =
            computers::reached(panel).iter().map(|own| paperboard.run(panel, own, &window.lang, "update-all", json!({}), watch::Sender::new(0.))).collect();
        let news = paperboard.news.clone();
        tokio::spawn(async move {
            let mut outcome = Outcome::default();
            for went in asked {
                outcome.add(went.await);
            }
            // quiet: fails only when the panel itself is ending
            let _ = news.send(News::Updates(view, outcome));
        });
    }

    pub fn on_news(&mut self, panel: &Panel, windows: &HashMap<u64, Window>, view: u64, outcome: Outcome) {
        if outcome.failed > 0
            && let Some(window) = windows.get(&view)
        {
            window.toast(panel, view, ToastVariant::Danger, window.say("updates.notAll"), outcome.say(window));
        }
        *self = Self::Came(outcome);
    }

    pub fn page(&self, window: &Window) -> Vec<Node> {
        let button = PaperButton {
            key: "now".into(),
            variant: PaperButtonVariant::Primary,
            effect: true,
            on_click: Action::new(crate::Act::Updates(Act::Now)),
            children: nodes![icon("update"), window.say("updates.updateNow")],
            ..Default::default()
        };
        let item = PaperSettingItem {
            key: "updates".into(),
            title: window.say("updatesPage"),
            description: match self {
                Self::NotYet => window.say("updates.note"),
                Self::Looking => window.say("updates.checking"),
                Self::Came(outcome) => outcome.say(window),
            },
            children: nodes![button],
            ..Default::default()
        };
        nodes![PaperSettingList { key: "updates".into(), children: nodes![item] }]
    }
}
