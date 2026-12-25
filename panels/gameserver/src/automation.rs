//! What a window shows of what a server does by itself.
use paper::{lang::hour, *};

use crate::{
    WORDS,
    window::{Act, Computer, Window},
    words::Server,
};

/// The value for no hour.
pub const NEVER: &str = "never";

impl Window {
    pub fn automation_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let own = server.automation;
        let disabled = computer.away.is_some();
        let crash = PaperToggle {
            key: "crash".into(),
            checked: own.restart_after_crash,
            disabled,
            title: self.say("automation.crash"),
            on_change: Action::new(Act::AfterCrash(id.into())),
        };
        let never = PaperSelectMenuItem { value: NEVER.into(), children: self.say("automation.never"), ..Default::default() };
        let hours = (0..24).map(|own| PaperSelectMenuItem { value: own.to_string(), children: hour(own), ..Default::default() });
        let daily = PaperSelectMenu {
            key: "daily".into(),
            value: own.daily_restart.map_or_else(|| NEVER.into(), |hour| hour.to_string()),
            disabled,
            on_value_change: Action::new(Act::Daily(id.into())),
            children: [never].into_iter().chain(hours).map(Into::into).collect(),
            ..Default::default()
        };
        let mut settings = nodes![
            PaperSettingItem {
                key: "crash".into(),
                title: self.say("automation.crash"),
                description: self.say("automation.aboutCrash"),
                children: nodes![crash],
                ..Default::default()
            },
            PaperSettingItem {
                key: "daily".into(),
                title: self.say("automation.daily"),
                description: WORDS.get(&self.lang, "automation.aboutDaily", &[("computer", &computer.info.name), ("timeZone", &computer.state.time_zone)]),
                children: nodes![daily],
                ..Default::default()
            },
        ];
        if Self::game(server).and_then(|own| own.runs).is_some_and(|own| own.updates()) {
            let update = PaperToggle {
                key: "update".into(),
                checked: own.auto_update,
                disabled,
                title: self.say("automation.update"),
                on_change: Action::new(Act::UpdateItself(id.into())),
            };
            settings.extend(nodes![PaperSettingItem {
                key: "update".into(),
                title: self.say("automation.update"),
                description: self.say("automation.aboutUpdate"),
                children: nodes![update],
                ..Default::default()
            }]);
        }
        let mut children = nodes![PaperPageHeader { icon: "schedule".into(), title: self.say("automation.title"), ..Default::default() }];
        children.extend(self.away(computer));
        children.extend(nodes![PaperSettingList { key: "settings".into(), children: settings }]);
        PaperPage { key: "automation".into(), children, ..Default::default() }.into()
    }
}
