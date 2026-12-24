//! What a window shows of a server's worlds.
use paper::{
    everywhere::key,
    lang::{size, when},
    *,
};
use serde_json::{Map, Value};

use crate::{
    WORDS,
    choosing::fields,
    games::{
        Runs, Worlds,
        options::{Kind, Page},
    },
    window::{Act, Computer, Dialog, Window, find, icon, row},
    words::{Deed, Look, Seen, Server, Status, To, World},
};

/// How a new world is to be.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Draft {
    pub server: String,
    pub name: String,
    /// What was chosen, by option.
    pub how: Map<String, Value>,
}

/// "world", then "world 2".
fn free_name(all: &[World], wanted: &str) -> String {
    let taken = |name: &str| all.iter().any(|own| own.deleted.is_none() && own.made && own.name.eq_ignore_ascii_case(name));
    let mut name = wanted.to_string();
    for number in 2.. {
        if !taken(&name) {
            break;
        }
        name = format!("{wanted} {number}");
    }
    name
}

/// What a world that's uploaded is called, unless someone wants another name.
fn name_of(worlds: &dyn Worlds, offered: &FilesOffered) -> Option<String> {
    let first = offered.files.first()?;
    let own = first.path.split('/').next()?;
    let own = if first.path.contains('/') { own } else { own.rsplit_once('.').map_or(own, |(name, _)| name) };
    let plain: String = own.chars().map(|own| if own.is_ascii_alphanumeric() || " _-.()'".contains(own) { own } else { '_' }).take(60).collect();
    let plain = plain.trim_matches(|own: char| !own.is_ascii_alphanumeric() && own != ')');
    Some(if worlds.is_name(plain) { plain.into() } else { "world".into() })
}

impl Window {
    fn worlds_of(server: &Server) -> Option<(&'static dyn Runs, &'static dyn Worlds)> {
        let runs = Self::game(server)?.runs?;
        Some((runs, runs.worlds()?))
    }

    fn all_worlds<'a>(computer: &'a Computer, server: &Server) -> &'a [World] {
        match computer.seen(&Look::Worlds { server: server.id.clone() }) {
            Some(Seen::Worlds { all, .. }) => all,
            _ => &[],
        }
    }

    pub fn worlds_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let away = computer.away.is_some();
        let seen = computer.seen(&Look::Worlds { server: server.id.clone() });
        let disabled = away || seen.is_none() || server.backing.is_some();
        let new = Dialog::NewWorld(Draft { server: id.into(), name: free_name(Self::all_worlds(computer, server), "world"), ..Default::default() });
        let buttons = nodes![
            PaperButton {
                key: "upload world".into(),
                variant: PaperButtonVariant::Outline,
                disabled,
                on_click: Action::new(Act::UploadMenu),
                children: nodes![icon("upload"), self.say("worlds.upload")],
                ..Default::default()
            },
            PaperButton {
                key: "new world".into(),
                disabled,
                on_click: Action::new(Act::Ask(new)),
                children: nodes![icon("add"), self.say("worlds.new")],
                ..Default::default()
            }
        ];
        let mut children = nodes![PaperPageHeader { icon: "public".into(), title: self.say("worlds.title"), children: buttons, ..Default::default() }];
        children.extend(self.away(computer));
        children.extend(self.backing(id, server, away));
        match seen {
            Some(Seen::Worlds { all, trouble }) => {
                if let Some(why) = trouble {
                    let title = self.say("worlds.unreadable");
                    children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![why.as_str()] }]);
                }
                let (deleted, here): (Vec<_>, Vec<_>) = all.iter().partition(|own| own.deleted.is_some());
                let cards = here.into_iter().map(|own| self.world_card(id, own)).collect();
                children.extend(nodes![PaperGrid { key: "worlds".into(), min: Some(PaperSize::CardMin), children: cards, ..Default::default() }]);
                if !deleted.is_empty() {
                    children.extend(self.deleted_worlds(id, server, away, &deleted));
                }
            }
            _ if away => {}
            _ => children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]),
        }
        if self.uploads {
            let item = |symbol: &str, words: &str, picks| PaperContextMenuItem {
                icon: symbol.into(),
                picks: Some(picks),
                on_click: Action::new(Act::UploadWorld(id.into())),
                children: self.say(words),
                ..Default::default()
            };
            let items = nodes![item("folder_zip", "worlds.uploadZip", FileKind::File), item("drive_folder_upload", "worlds.uploadFolder", FileKind::Folder)];
            children.extend(nodes![PaperContextMenu {
                key: "upload menu".into(),
                target: "upload world".into(),
                on_close: Action::new(Act::CloseMenu),
                children: items,
                ..Default::default()
            }]);
        }
        PaperPage { key: "worlds".into(), children, ..Default::default() }.into()
    }

    fn played(&self, world: &World) -> String {
        match world.played {
            _ if world.trouble.is_some() => self.say("worlds.damaged"),
            _ if !world.made => self.say("worlds.unmade"),
            Some(at) => WORDS.get(&self.lang, "worlds.played", &[("when", &when(at))]),
            None => String::new(),
        }
    }

    fn world_card(&self, id: &str, world: &World) -> Node {
        let active = PaperBadge { variant: PaperBadgeVariant::Success, children: self.say("worlds.active"), ..Default::default() };
        let avatar = PaperAvatar { size: AvatarSize::Large, shape: AvatarShape::Square, fallback_icon: "public".into(), ..Default::default() };
        PaperMediaCard {
            key: format!("world {}", world.name),
            icon: nodes![avatar],
            title: world.name.clone(),
            subtitle: self.played(world),
            badge: if world.active { nodes![active] } else { Vec::new() },
            on_click: Action::new(Act::Ask(Dialog::World { server: id.into(), name: world.name.clone() })),
            ..Default::default()
        }
        .into()
    }

    fn deleted_worlds(&self, id: &str, server: &Server, away: bool, all: &[&World]) -> Vec<Node> {
        let disabled = away || server.backing.is_some();
        let item = |world: &&World| {
            let deleted = world.deleted.clone().unwrap_or_default();
            let words = [WORDS.get(&self.lang, "worlds.deletedAt", &[("when", &when(deleted.at))]), size(&self.lang, world.size)];
            let put_back = To::World(Deed::PutBack { trash: deleted.folder.clone(), name: world.name.clone() });
            let remove = Dialog::RemoveWorld { server: id.into(), trash: deleted.folder.clone(), name: world.name.clone() };
            let offline = server.live.status == Status::Offline;
            let actions = nodes![
                PaperButton {
                    title: if offline { String::new() } else { self.say("worlds.stopFirst") },
                    size: ControlSize::Small,
                    variant: PaperButtonVariant::Outline,
                    disabled: disabled || !offline,
                    on_click: Action::new(Act::Do(id.into(), put_back)),
                    children: nodes![self.say("worlds.putBack")],
                    ..Default::default()
                },
                PaperButton {
                    size: ControlSize::Small,
                    variant: PaperButtonVariant::Text,
                    icon: true,
                    disabled,
                    title: self.say("worlds.remove"),
                    on_click: Action::new(Act::Ask(remove)),
                    children: nodes![icon("delete_forever")],
                    ..Default::default()
                }
            ];
            let value = format!("{}/{}", deleted.folder, world.name);
            Node::from(PaperListItem {
                value,
                icon: "public_off".into(),
                children: world.name.clone(),
                description: words.join(" · "),
                actions,
                ..Default::default()
            })
        };
        let mut children = nodes![PaperListLabel { children: self.say("worlds.deleted") }];
        children.extend(all.iter().map(item));
        nodes![PaperList { key: "deleted".into(), standalone: true, full_width: true, children, ..Default::default() }]
    }

    pub fn modal(title: String, size: ModalSize, children: Vec<Node>, footer: Vec<Node>) -> Node {
        PaperModal { key: "dialog".into(), title, size, on_close: Action::new(Act::CloseDialog), children, footer, ..Default::default() }.into()
    }

    fn cancel(&self) -> PaperButton {
        PaperButton {
            variant: PaperButtonVariant::Text,
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        }
    }

    pub fn world_of<'a>(computers: &'a [Computer], server: &str, name: &str) -> Option<&'a World> {
        let (computer, server) = find(computers, server)?;
        Self::all_worlds(computer, server).iter().find(|own| own.name == name && own.deleted.is_none())
    }

    /// Choosing another one has players leave.
    fn leaving(&self, server: &Server) -> Option<Node> {
        let count = server.live.players.len();
        let title = WORDS.get(&self.lang, "dialogs.playersOnline", &[("count", &count)]);
        (count > 0).then(|| PaperQuote { variant: Some(PaperRole::Warning), icon: "group".into(), title, ..Default::default() }.into())
    }

    /// What there is to know of a world, and what can be done with it.
    pub fn world_dialog(&self, computers: &[Computer], id: &str, name: &str) -> Option<Node> {
        let (computer, server) = find(computers, id)?;
        let world = Self::world_of(computers, id, name)?;
        let runs = Self::worlds_of(server)?.0;
        let (away, offline) = (computer.away.is_some(), server.live.status == Status::Offline);
        let busy = away || server.backing.is_some();
        let say = |words: &str| self.say(words);
        let mut children = Vec::new();
        if let Some(why) = &world.trouble {
            let title = say("worlds.damaged");
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![why.as_str()] }]);
        }
        if !world.version.is_empty() && runs.is_older(&server.facts.version, &world.version) {
            let words = WORDS.get(&self.lang, "worlds.newer", &[("world", &world.version), ("server", &server.facts.version)]);
            let title = say("worlds.newerTitle");
            children.extend(nodes![PaperQuote { variant: Some(PaperRole::Warning), icon: "warning".into(), title, children: nodes![words] }]);
        }
        let fact = |words: &str, value: String| {
            let text = PaperText { color: Some(PaperColor::TextSubtle), children: value, ..Default::default() };
            PaperSettingItem { key: words.into(), title: self.say(words), children: nodes![text], ..Default::default() }
        };
        let mut facts = Vec::new();
        if world.made {
            facts.extend(world.played.map(|at| fact("worlds.lastPlayed", when(at))));
            facts.push(fact("worlds.size", size(&self.lang, world.size)));
        }
        if !world.version.is_empty() {
            facts.push(fact("worlds.version", world.version.clone()));
        }
        if !world.seed.is_empty() {
            let mut seed = fact("worlds.seed", world.seed.clone());
            seed.children.extend(nodes![PaperCopyButton { text: world.seed.clone(), title: say("worlds.copySeed") }]);
            seed.children = nodes![row(PaperSpacing::Onefourth, seed.children)];
            facts.push(seed);
        }
        if world.hardcore {
            facts.push(fact("worlds.hardcore", say("common.on")));
        }
        if !facts.is_empty() {
            children.extend(nodes![PaperSettingList { key: "facts".into(), children: facts.into_iter().map(Node::from).collect() }]);
        }
        if !world.made {
            children.extend(nodes![PaperText { preset: PaperTextPreset::Body, children: say("worlds.unmade"), ..Default::default() }]);
        }
        if !world.active && !offline {
            children.extend(self.leaving(server));
        }
        let mut footer = Vec::new();
        if world.made {
            let button = |key: &str, symbol: &str, words: &str, act| PaperButton {
                key: key.into(),
                variant: PaperButtonVariant::Outline,
                disabled: busy,
                on_click: Action::new(act),
                children: nodes![icon(symbol), say(words)],
                ..Default::default()
            };
            let (server, name) = (id.to_string(), name.to_string());
            footer.extend(nodes![
                PaperButton {
                    // Why not is said on hover
                    title: if offline { String::new() } else { say("worlds.stopFirst") },
                    disabled: busy || !offline,
                    ..button("delete world", "delete", "common.delete", Act::Ask(Dialog::DeleteWorld { server: server.clone(), name: name.clone() }))
                },
                button("download world", "download", "common.download", Act::DownloadWorld(server, name))
            ]);
        }
        if !world.active {
            footer.extend(nodes![PaperButton {
                key: "sure".into(),
                disabled: busy,
                on_click: Action::new(Act::Do(id.into(), To::World(Deed::Choose { name: name.into(), new: None }))),
                children: nodes![say(if offline { "worlds.switch" } else { "worlds.switchNow" })],
                ..Default::default()
            }]);
        }
        Some(Self::modal(world.name.clone(), ModalSize::Medium, vec![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }.into()], footer))
    }

    /// Why a new one can't be called this.
    fn wrong_name(&self, computers: &[Computer], server: &str, name: &str) -> Option<String> {
        let (computer, server) = find(computers, server)?;
        let name = name.trim();
        if !Self::worlds_of(server)?.1.is_name(name) {
            return Some(if name.is_empty() { String::new() } else { self.say("worlds.badName") });
        }
        (free_name(Self::all_worlds(computer, server), name) != name).then(|| self.say("worlds.taken"))
    }

    fn name_field(&self, name: &str, wrong: Option<&String>, submit: Act) -> PaperInput {
        PaperInput {
            key: "name".into(),
            label: self.say("worlds.name"),
            value: name.into(),
            error: wrong.cloned().unwrap_or_default(),
            full_width: true,
            auto_focus: true,
            on_input: Action::new(Act::Typed),
            on_submit: Action::new(submit),
            ..Default::default()
        }
    }

    pub fn new_world_dialog(&self, computers: &[Computer], draft: &Draft) -> Option<Node> {
        let (computer, server) = find(computers, &draft.server)?;
        let worlds = Self::worlds_of(server)?.1;
        let wrong = self.wrong_name(computers, &draft.server, &draft.name);
        let offline = server.live.status == Status::Offline;
        let mut children = nodes![self.name_field(&draft.name, wrong.as_ref(), Act::MakeWorld)];
        let rows = fields(server).into_iter().filter(|field| field.page == Page::NewWorld && field.id != worlds.option()).map(|field| {
            let value = draft.how.get(field.id).cloned().unwrap_or_else(|| field.kind.usual());
            self.setting(computer, self.row_of(server, &field, value, Act::NewWorldIs(field.id.into())))
        });
        children.extend(nodes![PaperSettingList { key: "how".into(), children: rows.collect() }]);
        children.extend(self.leaving(server));
        let sure = PaperButton {
            key: "sure".into(),
            disabled: wrong.is_some() || computer.away.is_some(),
            busy: self.waits,
            on_click: Action::new(Act::MakeWorld),
            children: nodes![self.say(if offline { "worlds.create" } else { "worlds.createNow" })],
            ..Default::default()
        };
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        Some(Self::modal(self.say("worlds.new"), ModalSize::Medium, children, nodes![self.cancel(), sure]))
    }

    /// What was chosen for the new one.
    pub fn new_world_is(&mut self, computers: &[Computer], id: String, value: &Value) {
        let Some(Dialog::NewWorld(draft)) = &mut self.dialog else { return };
        let kind: Option<Kind> = find(computers, &draft.server).and_then(|(_, own)| Some(fields(own).into_iter().find(|field| field.id == id)?.kind));
        if let Some(value) = kind.and_then(|kind| kind.fit(value)) {
            draft.how.insert(id, value);
        }
    }

    pub fn upload_dialog(&self, computers: &[Computer], server: &str, name: &str) -> Option<Node> {
        let (computer, _) = find(computers, server)?;
        let wrong = self.wrong_name(computers, server, name);
        let sure = PaperButton {
            key: "sure".into(),
            disabled: wrong.is_some() || computer.away.is_some(),
            on_click: Action::new(Act::AddWorld),
            children: nodes![self.say("worlds.add")],
            ..Default::default()
        };
        let children = nodes![self.name_field(name, wrong.as_ref(), Act::AddWorld)];
        Some(Self::modal(self.say("worlds.addTitle"), ModalSize::Small, children, nodes![self.cancel(), sure]))
    }

    /// Asks what to call the one that was picked.
    pub fn upload_world(&mut self, computers: &[Computer], server: String, offered: FilesOffered) {
        let Some((computer, own)) = find(computers, &server) else { return };
        let Some((_, worlds)) = Self::worlds_of(own) else { return };
        let Some(name) = name_of(worlds, &offered) else { return };
        let name = free_name(Self::all_worlds(computer, own), &name);
        self.dialog = Some(Dialog::AddWorld { server, name, offered });
    }

    /// The new world, once it can have its name.
    pub fn make_world(&self, computers: &[Computer]) -> Option<(String, To)> {
        let Some(Dialog::NewWorld(draft)) = &self.dialog else { return None };
        let new = self.wrong_name(computers, &draft.server, &draft.name).is_none().then(|| draft.how.clone())?;
        Some((draft.server.clone(), To::World(Deed::Choose { name: draft.name.trim().into(), new: Some(new) })))
    }

    pub fn add_world(&self, computers: &[Computer], view: u64) -> Option<(String, String, To)> {
        let Some(Dialog::AddWorld { server, name, offered }) = &self.dialog else { return None };
        if self.wrong_name(computers, server, name).is_some() {
            return None;
        }
        let (name, computer) = (name.trim().to_string(), computers.first()?.info.id.clone());
        Some((server.clone(), name.clone(), To::World(Deed::Add { name, computer, view, what: offered.clone() })))
    }
}

/// What worlds that were packed are fetched by: `world/<server>/<name>`.
pub const FILE: &str = "world";

/// The same for this one, from anywhere.
pub fn file_of(server: &str, name: &str) -> String {
    let (computer, id) = everywhere::place_of(server);
    key(computer, &format!("{FILE}/{id}/{name}"))
}

/// The key of the words for when this can't be done.
pub fn failed(deed: &Deed) -> &'static str {
    match deed {
        Deed::Choose { new: None, .. } => "errors.world.choose",
        Deed::Choose { .. } => "errors.world.create",
        Deed::Delete(_) | Deed::Remove { .. } => "errors.world.delete",
        Deed::PutBack { .. } => "errors.world.putBack",
        Deed::Add { .. } => "errors.world.add",
        Deed::Pack(_) => "errors.world.pack",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_upload_is_named_after_its_folder_or_file() {
        let runs = crate::games::find("minecraft").unwrap().runs.unwrap();
        let named = |path: &str| {
            let files = vec![FileOffered { path: path.into(), ..Default::default() }];
            name_of(runs.worlds().unwrap(), &FilesOffered { files, ..Default::default() }).unwrap()
        };
        assert_eq!(["My World.zip", "Île/region/a.mca", "v1.2 (3).zip", "日本.zip"].map(named), ["My World", "le", "v1.2 (3)", "world"]);
        let worlds = ["world", "World 2"].map(|name| World { name: name.into(), made: true, ..Default::default() });
        assert_eq!((free_name(&worlds, "world"), free_name(&worlds, "new")), ("world 3".into(), "new".into()));
    }
}
