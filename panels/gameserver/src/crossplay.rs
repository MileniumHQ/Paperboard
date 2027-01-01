//! What a window shows of players of another edition of the game: one switch, and how what lets them in is set.
use paper::*;
use serde_json::Value;

use crate::{
    games::{
        Crossplay,
        options::{Kind, text},
    },
    window::{Act, Computer, Then, Window, row},
    words::{ConfigFile, Errand, Look, Seen, Server, Status, To},
};

/// What the switch goes by.
const SWITCH: &str = "crossplay";

impl Window {
    pub fn crossplay_of(server: &Server) -> Option<&'static dyn Crossplay> {
        Self::game(server)?.runs?.crossplay(&server.choice.software, &server.choice.version)
    }

    pub fn looks_at_crossplay(server: &Server) -> Look {
        Look::Crossplay { server: server.id.clone() }
    }

    /// What's to be done when the switch was pressed.
    pub fn let_in(&mut self, value: &Value) -> Option<(To, Then)> {
        let (value, then) = self.choosing.choose(Kind::Switch { usual: false }, SWITCH, value)?;
        Some((To::Addon(Errand::Crossplay(value == true)), then))
    }

    pub fn crossplay_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let mut children = nodes![PaperPageHeader { icon: "devices".into(), title: self.say("crossplay.title"), ..Default::default() }];
        children.extend(self.away(computer));
        match computer.seen(&Self::looks_at_crossplay(server)) {
            Some(Seen::Crossplay(own)) => {
                children.extend(own.trouble.iter().flat_map(|why| nodes![self.trouble_with("crossplay.unreadable", why)]));
                let sent = self.choosing.sent(SWITCH).map(|own| own == true);
                let on = sent.unwrap_or(own.on);
                let status = match sent {
                    Some(true) => "crossplay.turningOn",
                    Some(false) => "crossplay.turningOff",
                    None => "crossplay.status",
                };
                let switch =
                    PaperToggle { checked: on, disabled: computer.away.is_some(), on_change: Action::new(Act::Crossplay(id.into())), ..Default::default() };
                children.push(list("switch", nodes![item(self.say("crossplay.title"), self.say(status), nodes![switch])]));
                let quote = |title: &str, words: &str| {
                    Node::from(PaperQuote {
                        variant: Some(PaperRole::Warning),
                        icon: "info".into(),
                        title: self.say(title),
                        children: nodes![self.say(words)],
                        ..Default::default()
                    })
                };
                if own.half {
                    children.push(quote("crossplay.halfTitle", "crossplay.half"));
                }
                if own.on && on {
                    if server.live.status != Status::Offline {
                        children.push(quote("crossplay.restartTitle", "crossplay.restart"));
                    }
                    children.extend(self.where_they_join(computer, server, &own.files));
                    children.extend(own.files.iter().flat_map(|file| self.unreadable(file)));
                    let files = Self::crossplay_of(server).map(|own| own.files()).unwrap_or_default();
                    let settings = files.iter().flat_map(|file| file.settings);
                    let value = |id: &str| own.files.iter().find_map(|file| file.all.get(id)).cloned();
                    let rows = settings.filter_map(|own| Some(self.setting(computer, self.row_of_setting(id, own, value(own.id)?))));
                    children.push(list("settings", rows.collect()));
                    children.push(self.quiet("crossplay.credit"));
                }
            }
            _ if computer.away.is_some() => {}
            _ => children.push(self.quiet("options.loading")),
        }
        PaperPage { key: "crossplay".into(), children, ..Default::default() }.into()
    }

    /// What these players type to get here.
    fn where_they_join(&self, computer: &Computer, server: &Server, files: &[ConfigFile]) -> Option<Node> {
        let port = files.iter().find_map(|file| file.all.get(Self::crossplay_of(server)?.port()))?;
        let host = if computer.state.address.is_empty() { "localhost" } else { &computer.state.address };
        let address = format!("{host}:{}", text(port));
        let place = row(
            PaperSpacing::Half,
            nodes![
                PaperText { size: Some(3), weight: Some(600), children: address.clone(), ..Default::default() },
                PaperCopyButton { text: address, title: self.say("crossplay.copyAddress"), ..Default::default() }
            ],
        );
        Some(list("address", nodes![item(self.say("crossplay.address"), self.say("crossplay.addressAbout"), nodes![place])]))
    }
}

fn item(title: String, description: String, children: Vec<Node>) -> PaperSettingItem {
    PaperSettingItem { title, description, children, ..Default::default() }
}

fn list(key: &str, children: Vec<Node>) -> Node {
    PaperSettingList { key: key.into(), children }.into()
}
