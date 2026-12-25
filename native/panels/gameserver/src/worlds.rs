//! What a window shows of a server's worlds.
use paper::{
    everywhere::key,
    files::Fetcher,
    lang::{size, when},
    *,
};
use serde_json::{Map, Value};

use crate::{
    WORDS,
    choosing::fields,
    games::{
        Opens, Runs, Worlds,
        options::{Kind, Page, text},
    },
    window::{Act, Computer, Dialog, Menu, Window, find, icon, row},
    words::{Deed, Given, Look, Seen, Server, Status, To, World},
    world_files,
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

/// What a server's world is called unless someone chose another name.
fn usual_name(server: &Server, worlds: &dyn Worlds) -> String {
    fields(server).iter().find(|field| field.id == worlds.option()).map(|field| text(&field.kind.usual())).unwrap_or_default()
}

/// What a world that comes from files with this in them is called, unless someone wants another name.
pub fn name_of(worlds: &dyn Worlds, all: &[World], path: &str) -> String {
    let own = path.split('/').next().unwrap_or_default();
    let own = if path.contains('/') { own } else { own.rsplit_once('.').map_or(own, |(name, _)| name) };
    let plain: String = own.chars().map(|own| if own.is_ascii_alphanumeric() || " _-.()'".contains(own) { own } else { '_' }).take(60).collect();
    let plain = plain.trim_matches(|own: char| !own.is_ascii_alphanumeric() && own != ')');
    free_name(all, if worlds.is_name(plain) { plain } else { "world" })
}

/// The same for one that's called this in the game.
pub fn name_as(worlds: &dyn Worlds, all: &[World], title: &str) -> String {
    let plain: String = title.chars().filter(|own| own.is_whitespace() || worlds.is_name(&own.to_string())).collect();
    let plain: String = plain.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(70).collect();
    free_name(all, if worlds.is_name(plain.trim()) { plain.trim() } else { "World" })
}

impl Window {
    pub(super) fn worlds_of(server: &Server) -> Option<(&'static dyn Runs, &'static dyn Worlds)> {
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
        let (away, offline) = (computer.away.is_some(), server.live.status == Status::Offline);
        let seen = computer.seen(&Look::Worlds { server: server.id.clone() });
        let disabled = away || seen.is_none() || server.backing.is_some();
        let usual = Self::worlds_of(server).map(|(_, worlds)| usual_name(server, worlds)).unwrap_or_default();
        // Where one can be made at once, the first name may be taken by now
        let is_file = Self::worlds_of(server).is_some_and(|(_, worlds)| worlds.ending().is_some());
        let name = if is_file { free_name(Self::all_worlds(computer, server), &usual) } else { usual.clone() };
        let new = Dialog::NewWorld(Draft { server: id.into(), name, ..Default::default() });
        let (picks, upload) = if is_file { (Some(FileKind::File), Act::UploadWorld(id.into())) } else { (None, Act::Menu(Menu::WorldFor(id.into()))) };
        let buttons = nodes![
            PaperButton {
                key: "upload world".into(),
                disabled,
                picks,
                on_click: Action::new(upload),
                children: nodes![icon("upload"), self.say("worlds.upload")],
                ..Default::default()
            },
            PaperButton {
                key: "new world".into(),
                variant: PaperButtonVariant::Success,
                effect: true,
                disabled: disabled || !offline,
                on_click: Action::new(Act::Ask(new)),
                children: nodes![icon("add"), self.say("worlds.new")],
                ..Default::default()
            }
        ];
        let mut children = nodes![PaperPageHeader { icon: "public".into(), title: self.say("worlds.title"), children: buttons, ..Default::default() }];
        children.extend(self.away(computer));
        if !offline {
            let (title, words) = (self.say("worlds.runningTitle"), self.say("worlds.runningBody"));
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "warning".into(),
                title,
                children: nodes![words],
                ..Default::default()
            }]);
        }
        children.extend(self.backing(id, server, away));
        match seen {
            Some(Seen::Worlds { all, trouble }) => {
                if let Some(why) = trouble {
                    let title = self.say("worlds.unreadable");
                    children.extend(nodes![PaperError { title, error: why.clone(), fill: all.is_empty(), ..Default::default() }]);
                }
                let (deleted, mut here): (Vec<_>, Vec<_>) = all.iter().partition(|own| own.deleted.is_some());
                // Nobody asked for the one that the server makes by itself
                let shows_unmade = Self::worlds_of(server).is_some_and(|(_, worlds)| worlds.shows_unmade());
                here.retain(|own| own.made || shows_unmade || own.name != usual);
                if !here.is_empty() {
                    let cards = here.into_iter().map(|own| self.world_card(id, server, own)).collect();
                    children.extend(nodes![PaperGrid {
                        key: "worlds".into(),
                        min: Some(PaperSize::CardMin),
                        even: true,
                        children: cards,
                        ..Default::default()
                    }]);
                } else if trouble.is_none() {
                    children.extend(nodes![PaperCard {
                        key: "no worlds".into(),
                        children: vec![Self::offers(Vec::new(), &self.say("worlds.empty"))],
                        ..Default::default()
                    }]);
                }
                if !deleted.is_empty() {
                    children.extend(self.deleted_worlds(id, server, away, &deleted));
                }
            }
            _ if away => {}
            _ => children.push(Self::searching()),
        }
        PaperPage { key: "worlds".into(), children, ..Default::default() }.into()
    }

    /// What a game says of its worlds, where it has words of its own for that.
    fn own_words(&self, server: &Server, words: &str) -> Option<String> {
        WORDS.find(&self.lang, &format!("worlds.{}.{words}", server.game), &[])
    }

    fn summary(&self, server: &Server, world: &World) -> String {
        match Self::worlds_of(server) {
            _ if world.trouble.is_some() => self.own_words(server, "damaged").unwrap_or_else(|| self.say("worlds.damaged")),
            _ if !world.made => self.say("worlds.unmade"),
            Some((_, worlds)) => worlds.summary(world, &self.lang),
            None => String::new(),
        }
    }

    fn tile(world: &World) -> PaperAvatar {
        PaperAvatar {
            size: AvatarSize::Large,
            shape: AvatarShape::Square,
            fallback_icon: "public".into(),
            accent: world.active.then_some(PaperRole::Success),
            ..Default::default()
        }
    }

    fn world_card(&self, id: &str, server: &Server, world: &World) -> Node {
        let active = PaperBadge { variant: PaperBadgeVariant::Success, children: self.say("worlds.active"), ..Default::default() };
        PaperMediaCard {
            key: format!("world {}", world.name),
            icon: nodes![Self::tile(world)],
            title: world.title().into(),
            subtitle: self.summary(server, world),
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

    pub fn cancel(&self) -> PaperButton {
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

    /// What there is of a world, and what can be done with it.
    pub fn world_dialog(&self, computers: &[Computer], id: &str, name: &str) -> Option<Node> {
        let (computer, server) = find(computers, id)?;
        let world = Self::world_of(computers, id, name)?;
        let worlds = Self::worlds_of(server)?.1;
        let busy = computer.away.is_some() || server.backing.is_some();
        let stopped = server.live.status == Status::Offline;
        let say = |words: &str| self.say(words);
        let text = |words: String| PaperText { size: Some(3), children: words, ..Default::default() };
        let how: Node = match world.active {
            true => PaperBadge { variant: PaperBadgeVariant::Success, children: say("worlds.activeWorld"), ..Default::default() }.into(),
            false => PaperText { color: Some(PaperColor::TextSubtle), ..text(say("worlds.inactive")) }.into(),
        };
        let beside = PaperFlex { gap: PaperSpacing::Onefourth, children: nodes![how, text(self.summary(server, world))], ..Default::default() };
        let mut children = nodes![row(PaperSpacing::Full, nodes![Self::tile(world), beside])];
        let unreadable = self.own_words(server, "damagedTitle");
        match (&world.trouble, &unreadable) {
            (None, _) => {}
            (Some(why), None) => children.extend(nodes![PaperError { title: say("worlds.damaged"), error: why.clone(), ..Default::default() }]),
            (Some(why), Some(title)) => children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "warning".into(),
                title: title.clone(),
                children: nodes![why.clone()],
                ..Default::default()
            }]),
        }
        if let Some([title, words]) = worlds.doubt(world, &server.facts.version, &self.lang) {
            children.push(self.warning(title, words));
        }
        if world.trouble.is_none() || unreadable.is_some() {
            let row = |(label, value, copied): (String, String, bool)| {
                let copy = PaperCopyButton { text: value.clone(), ..Default::default() };
                let children = if copied { nodes![row(PaperSpacing::Half, nodes![value, copy])] } else { nodes![value] };
                Node::from(PaperTableRow { label, children })
            };
            children.extend(nodes![PaperTable { children: worlds.rows(world, &self.lang).into_iter().map(row).collect(), ..Default::default() }]);
        }
        let mut footer = nodes![PaperButton { on_click: Action::new(Act::CloseDialog), children: nodes![say("common.close")], ..Default::default() }];
        if world.made {
            let packing = server.backing.as_ref().is_some_and(|own| own.world == name);
            footer.extend(nodes![PaperButton {
                key: "download world".into(),
                disabled: busy,
                on_click: Action::new(Act::DownloadWorld(id.into(), name.into())),
                children: nodes![icon("download"), say(if packing { "worlds.downloading" } else { "common.download" })],
                ..Default::default()
            }]);
        }
        if world.made || !worlds.shows_unmade() {
            footer.extend(nodes![PaperButton {
                key: "delete world".into(),
                variant: PaperButtonVariant::Danger,
                disabled: busy || !stopped || !world.made,
                on_click: Action::new(Act::Ask(Dialog::DeleteWorld { server: id.into(), name: name.into() })),
                children: nodes![icon("delete"), say("common.delete")],
                ..Default::default()
            }]);
        }
        if !world.active {
            let asks = server.live.status == Status::Online && !server.live.players.is_empty();
            let switch = if asks { Act::Ask(Dialog::SwitchWorld { server: id.into(), name: name.into() }) } else { Self::switch_world(id, name) };
            let comes_or_goes = matches!(server.live.status, Status::Stopping | Status::Restarting);
            footer.extend(nodes![PaperButton {
                key: "switch world".into(),
                variant: PaperButtonVariant::Success,
                disabled: busy || comes_or_goes || (world.trouble.is_some() && unreadable.is_some()),
                on_click: Action::new(switch),
                children: nodes![say(if stopped { "worlds.switch" } else { "worlds.switchNow" })],
                ..Default::default()
            }]);
        }
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        Some(Self::modal(world.title().into(), ModalSize::Medium, children, footer))
    }

    pub fn switch_world(server: &str, name: &str) -> Act {
        Act::Do(server.into(), To::World(Deed::Choose { name: name.into(), new: None }))
    }

    /// What deleting a world takes along.
    pub fn delete_world_words(&self, server: &Server, world: &World) -> Option<String> {
        Some(Self::worlds_of(server)?.1.delete_note(world, &self.lang))
    }

    /// Why a new one can't be called this.
    fn wrong_name(&self, computers: &[Computer], server: &str, name: &str) -> Option<String> {
        let (computer, server) = find(computers, server)?;
        let name = name.trim();
        let worlds = Self::worlds_of(server)?.1;
        if !worlds.is_name(name) {
            return Some(if name.is_empty() { String::new() } else { self.say(worlds.rule()) });
        }
        (free_name(Self::all_worlds(computer, server), name) != name).then(|| self.say("worlds.taken"))
    }

    fn name_field(&self, label: String, name: &str, wrong: Option<&String>, submit: Act) -> PaperInput {
        PaperInput {
            key: "name".into(),
            label,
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
        let mut name = nodes![self.name_field(self.say("worlds.name"), &draft.name, wrong.as_ref(), Act::MakeWorld)];
        name.extend(worlds.notes()[1].map(|note| {
            let note = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: self.say(note), ..Default::default() };
            Node::from(note)
        }));
        let mut children = nodes![PaperFlex { gap: PaperSpacing::Half, children: name, ..Default::default() }];
        let last = self.last_made(computer, server);
        let known = last.is_some() || !worlds.remembers();
        let rows = fields(server).into_iter().filter(|field| field.page == Page::NewWorld && field.id != worlds.option()).map(|field| {
            let own = draft.how.get(field.id).or_else(|| last?.get(field.id));
            let value = own.cloned().unwrap_or_else(|| field.kind.usual());
            self.setting(computer, self.row_of(server, &field, value, Act::NewWorldIs(field.id.into())))
        });
        children.extend(nodes![PaperSettingList { key: "how".into(), children: rows.collect() }]);
        let sure = PaperButton {
            key: "sure".into(),
            variant: PaperButtonVariant::Success,
            disabled: wrong.is_some() || !known || computer.away.is_some() || server.live.status != Status::Offline,
            busy: self.waits,
            on_click: Action::new(Act::MakeWorld),
            children: nodes![self.say("worlds.create")],
            ..Default::default()
        };
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        Some(Self::modal(self.say("worlds.new"), ModalSize::Medium, children, nodes![self.cancel(), sure]))
    }

    /// How the last new one was made, where the next is made the same way.
    fn last_made<'a>(&self, computer: &'a Computer, server: &Server) -> Option<&'a Map<String, Value>> {
        let remembers = Self::worlds_of(server).is_some_and(|(_, worlds)| worlds.remembers());
        match computer.seen(&Look::Options { server: server.id.clone() }).filter(|_| remembers) {
            Some(Seen::Options { all, .. }) => Some(all),
            _ => None,
        }
    }

    /// What a page of worlds has to know.
    pub fn looks_at_worlds(&self, server: &Server) -> Vec<Look> {
        let mut looks = vec![Look::Worlds { server: server.id.clone() }];
        let remembers = Self::worlds_of(server).is_some_and(|(_, worlds)| worlds.remembers());
        if remembers && matches!(self.dialog, Some(Dialog::NewWorld(_))) {
            looks.push(Look::Options { server: server.id.clone() });
        }
        looks
    }

    /// What was chosen for the new one.
    pub fn new_world_is(&mut self, computers: &[Computer], id: String, value: &Value) {
        let Some(Dialog::NewWorld(draft)) = &mut self.dialog else { return };
        let kind: Option<Kind> = find(computers, &draft.server).and_then(|(_, own)| Some(fields(own).into_iter().find(|field| field.id == id)?.kind));
        if let Some(value) = kind.and_then(|kind| kind.fit(value)) {
            draft.how.insert(id, value);
        }
    }

    pub fn upload_dialog(&self, computers: &[Computer], server: &str, name: &str, about: &str) -> Option<Node> {
        let (computer, own) = find(computers, server)?;
        let wrong = self.wrong_name(computers, server, name);
        let sure = PaperButton {
            key: "sure".into(),
            variant: PaperButtonVariant::Success,
            disabled: wrong.is_some() || computer.away.is_some(),
            on_click: Action::new(Act::AddWorld),
            children: nodes![self.say("worlds.add")],
            ..Default::default()
        };
        let first = Self::worlds_of(own)?.1.notes()[0].map(|note| self.say(note));
        let first = first.or((!about.is_empty()).then(|| about.into()));
        let note = first.into_iter().chain([self.say("worlds.uploadNote")]).collect::<Vec<_>>().join(" ");
        let note = PaperText { size: Some(3), children: note, ..Default::default() };
        let label = self.own_words(own, "fileName").unwrap_or_else(|| self.say("worlds.name"));
        let children = nodes![note, self.name_field(label, name, wrong.as_ref(), Act::AddWorld)];
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
        Some(Self::modal(self.say("worlds.addTitle"), ModalSize::Small, children, nodes![self.cancel(), sure]))
    }

    /// Asks what to call the one that was picked. `opened` is what its file says of it.
    pub fn upload_world(&mut self, computers: &[Computer], server: String, offered: FilesOffered, opened: Option<&World>) {
        let Some((computer, own)) = find(computers, &server) else { return };
        let Some((_, worlds)) = Self::worlds_of(own) else { return };
        let (Some(first), all) = (offered.files.first(), Self::all_worlds(computer, own)) else { return };
        let name = opened.map_or_else(|| name_of(worlds, all, &first.path), |own| name_as(worlds, all, &own.title));
        let about = opened.and_then(|world| {
            let values: [(&str, &dyn std::fmt::Display); 2] = [("name", &world.title), ("summary", &worlds.summary(world, &self.lang))];
            WORDS.find(&self.lang, &format!("worlds.{}.uploadNote", own.game), &values)
        });
        self.dialog = Some(Dialog::AddWorld { server, name, about: about.unwrap_or_default(), offered });
    }

    /// What reads the start of a world that someone picked, when its game says what's in there.
    pub fn opens_worlds(computers: &[Computer], server: &str) -> Option<Opens> {
        Self::worlds_of(find(computers, server)?.1)?.1.opens()
    }

    /// The new world, once it can have its name.
    pub fn make_world(&self, computers: &[Computer]) -> Option<(String, To)> {
        let Some(Dialog::NewWorld(draft)) = &self.dialog else { return None };
        let new = self.wrong_name(computers, &draft.server, &draft.name).is_none().then(|| draft.how.clone())?;
        Some((draft.server.clone(), To::World(Deed::Choose { name: draft.name.trim().into(), new: Some(new) })))
    }

    pub fn add_world(&self, computers: &[Computer], view: u64) -> Option<(String, To)> {
        let Some(Dialog::AddWorld { server, name, offered, .. }) = &self.dialog else { return None };
        if self.wrong_name(computers, server, name).is_some() {
            return None;
        }
        let (name, computer) = (name.trim().to_string(), computers.first()?.info.id.clone());
        Some((server.clone(), To::World(Deed::Add { name, given: Given::Window { computer, view, what: offered.clone() } })))
    }
}

/// So much of a file has all that it says of its world.
pub const START: usize = 64 * 1024;

/// What a file that a window offers says of the world in it.
pub async fn opened(fetcher: Fetcher, file: String, opens: Opens, lang: String) -> Result<World, String> {
    let start = fetcher.get(file, &lang).await?.start(START).await?;
    opens(&start, &lang).map_err(|error| format!("{error:#}"))
}

/// What worlds that were packed are fetched by: `world/<server>/<name>`.
pub const FILE: &str = "world";

/// The same for this one, from anywhere.
pub fn file_of(computers: &[Computer], server: &str, name: &str) -> String {
    let (computer, id) = everywhere::place_of(server);
    let worlds = find(computers, server).and_then(|(_, own)| Window::worlds_of(own));
    let file = worlds.map_or_else(|| name.into(), |(_, worlds)| world_files::file_of(worlds, name));
    key(computer, &format!("{FILE}/{id}/{file}"))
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
        let named = |path: &str| name_of(runs.worlds().unwrap(), &[], path);
        assert_eq!(["My World.zip", "Île/region/a.mca", "v1.2 (3).zip", "日本.zip"].map(named), ["My World", "le", "v1.2 (3)", "world"]);
        let worlds = ["world", "World 2"].map(|name| World { name: name.into(), made: true, ..Default::default() });
        assert_eq!((free_name(&worlds, "world"), free_name(&worlds, "new")), ("world 3".into(), "new".into()));
    }
}
