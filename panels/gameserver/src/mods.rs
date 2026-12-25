//! What a window shows of what a server loads beside its game: one switch for all of it, and its plugins.
use paper::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    addons::Doing,
    games::{self, Mods, options::Kind},
    window::{Act, Computer, Dialog, Notice, Then, Window, find, is_online, row},
    words::{Given, Look, Modding, Plugin, Seen, Server, Status, To},
};

/// What's done on that page.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum ModsAct {
    /// Whether it's on is the value of these two.
    Switch,
    Turn(String),
    /// What was picked is the value.
    Upload,
    /// What the dialog is about.
    Remove,
}

impl Window {
    pub fn modded_of(server: &Server) -> Option<&'static dyn Mods> {
        Self::game(server)?.runs?.mods()
    }

    pub fn looks_at_mods(server: &Server) -> Look {
        Look::Mods { server: server.id.clone() }
    }

    fn of_mods(&self, server: &Server, words: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        games::words(&self.lang, "mods", &server.game, words, values).unwrap_or_else(|| words.into())
    }

    /// Whether the server that runs loaded them.
    fn has_loaded(computer: &Computer, server: &Server) -> bool {
        is_online(computer, server) && Self::modded_of(server).is_some_and(|own| own.runs(&server.live))
    }

    pub fn mods_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let Some(mods) = Self::modded_of(server) else { return Node::Text(String::new()) };
        let say = |words: &str| self.of_mods(server, words, &[]);
        let does = |act: ModsAct| Action::new(Act::Mods(id.into(), act));
        let quiet = |children: String| PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children, ..Default::default() };
        let (is_away, was_on, live) = (computer.away.is_some(), mods.is_on(&server.facts), Self::has_loaded(computer, server));
        let sent = self.choosing.sent(mods.setting()).map(|own| own == true);
        let mut children = Vec::new();
        let mut upload = None;
        children.extend(self.away(computer));
        match computer.seen(&Self::looks_at_mods(server)) {
            Some(Seen::Mods { here, all, trouble }) => {
                // It's read again by itself
                children.extend(trouble.iter().map(|why| Node::from(PaperError { title: say("pageLoadFailed"), error: why.clone(), ..Default::default() })));
                let status = match sent {
                    Some(true) => "downloading",
                    Some(false) => "turningOff",
                    None if was_on => "loadWithServer",
                    None => "adminCommands",
                };
                let toggle = PaperToggle { checked: sent.unwrap_or(was_on), disabled: is_away, on_change: does(ModsAct::Switch), ..Default::default() };
                let switch = PaperSettingItem { title: mods.name().into(), description: say(status), children: nodes![toggle], ..Default::default() };
                children.extend(nodes![PaperSettingList { key: "switch".into(), children: nodes![switch] }]);
                let quote = |variant, icon: &str, title: &str, words: String| PaperQuote {
                    variant: Some(variant),
                    icon: icon.into(),
                    title: say(title),
                    children: nodes![words],
                    ..Default::default()
                };
                if let Some(Notice::Added { kind, names, .. }) = self.notice.as_ref().filter(|_| was_on)
                    && kind == mods.setting()
                {
                    let added = self.of_mods(server, "addedOn", &[("count", &names.len()), ("plugins", &self.listed(names))]);
                    let words = if live { format!("{added} {}", say("runningNow")) } else { added };
                    children
                        .extend(nodes![PaperQuote { on_dismiss: Action::new(Act::Dismiss), ..quote(PaperRole::Success, "check_circle", "addedTitle", words) }]);
                }
                if server.live.status != Status::Offline && was_on != live {
                    children.extend(nodes![quote(PaperRole::Warning, "info", "restartTitle", say(if was_on { "restartLoad" } else { "restartRuns" }))]);
                }
                if was_on && !here {
                    children.extend(nodes![quote(PaperRole::Warning, "warning", "missingTitle", say("missingBody"))]);
                }
                if was_on && *here {
                    let busy = self.browsing.doing.is_some();
                    upload = Some(PaperButton {
                        key: "upload".into(),
                        disabled: is_away || busy || sent.is_some(),
                        picks: Some(FileKind::File),
                        on_click: does(ModsAct::Upload),
                        children: nodes![self.busy_icon(busy, "upload_file"), say("uploadPlugins")],
                        ..Default::default()
                    });
                }
                // They go with it the moment that its switch does
                if was_on && *here && sent != Some(false) {
                    let title = PaperText { weight: Some(700), ..quiet(say("plugins")) };
                    let rows = all.iter().map(|own| self.plugin(id, server, own, is_away)).collect();
                    let list = PaperSettingList { key: "plugins".into(), children: rows };
                    children.extend(nodes![title, list, quiet(say(if live { "changesLive" } else { "changesNextStart" }))]);
                }
            }
            _ if is_away => {}
            _ => children.push(self.quiet("options.loading")),
        }
        let title = self.say("tabs.mods");
        children.insert(
            0,
            PaperPageHeader { icon: "extension".into(), title, children: upload.into_iter().map(Node::from).collect(), ..Default::default() }.into(),
        );
        PaperPage { key: "mods".into(), children, ..Default::default() }.into()
    }

    fn plugin(&self, id: &str, server: &Server, own: &Plugin, is_away: bool) -> Node {
        let words = if own.own {
            format!("{} · {}", own.file, self.of_mods(server, "uploadedByYou", &[]))
        } else {
            self.of_mods(server, &format!("about.{}", own.file.trim_end_matches(".smx")), &[])
        };
        let asks = Dialog::RemovePlugin { server: id.into(), file: own.file.clone(), title: own.title.clone() };
        let remove = PaperButton {
            key: "remove".into(),
            variant: PaperButtonVariant::Text,
            disabled: is_away || self.browsing.doing.is_some(),
            on_click: Action::new(Act::Ask(asks)),
            children: nodes![self.say("common.remove")],
            ..Default::default()
        };
        let toggle = PaperToggle {
            key: "on".into(),
            checked: self.choosing.sent(&own.file).map_or(own.on, |sent| sent == true),
            disabled: is_away,
            title: self.of_mods(server, "pluginOn", &[("plugin", &own.title)]),
            on_change: Action::new(Act::Mods(id.into(), ModsAct::Turn(own.file.clone()))),
        };
        let children = own.own.then(|| remove.into()).into_iter().chain([toggle.into()]).collect();
        let children = nodes![row(PaperSpacing::Half, children)];
        PaperSettingItem { key: own.file.clone(), title: own.title.clone(), description: words, children, ..Default::default() }.into()
    }

    /// What's asked before one goes.
    pub fn remove_plugin_dialog(&self, server: &Server, file: &str, title: &str) -> [String; 2] {
        [self.of_mods(server, "removeTitle", &[("plugin", &title)]), self.of_mods(server, "removeBody", &[("file", &file)])]
    }

    /// What's to be done, and what it says when that didn't work.
    pub fn modify(&mut self, computers: &[Computer], view: u64, id: &str, act: ModsAct, value: Value) -> Option<(String, To, Then)> {
        let (computer, server) = find(computers, id)?;
        let mods = Self::modded_of(server)?;
        let mut turn = |of: &str, name: &str| {
            let (value, then) = self.choosing.choose(Kind::Switch { usual: false }, of, &value)?;
            let on = value == true;
            Some((on, self.of_mods(server, if on { "turnOnFailed" } else { "turnOffFailed" }, &[("what", &name)]), then))
        };
        let (title, modding, then) = match act {
            ModsAct::Switch => {
                let (on, title, then) = turn(mods.setting(), mods.name())?;
                (title, Modding::Switch(on), then)
            }
            ModsAct::Turn(file) => {
                let Some(Seen::Mods { all, .. }) = computer.seen(&Self::looks_at_mods(server)) else { return None };
                let (on, title, then) = turn(&file, &all.iter().find(|own| own.file == file)?.title)?;
                (title, Modding::Turn { file, on }, then)
            }
            ModsAct::Upload => {
                let what: FilesOffered = serde_json::from_value(value).ok()?;
                let then = Then::AddonsAdded { offer: what.offer.clone(), server: id.into(), kind: mods.setting().into() };
                self.browsing.doing = Some(Doing::Uploading);
                (self.of_mods(server, "addFailed", &[]), Modding::Add(Given::Window { computer: computers[0].info.id.clone(), view, what }), then)
            }
            ModsAct::Remove => {
                let Some(Dialog::RemovePlugin { file, title, .. }) = &self.dialog else { return None };
                (self.of_mods(server, "removeFailed", &[("plugin", title)]), Modding::Remove(file.clone()), Then::CloseDialog)
            }
        };
        self.notice = None;
        Some((title, To::Mods(modding), then))
    }
}
