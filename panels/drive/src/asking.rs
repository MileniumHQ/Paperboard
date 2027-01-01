//! What a window asks over its page: whether something should really go, and which folder to link.
use folders::{named, short, split};
use paper::{
    everywhere::{key, place_of},
    *,
};

use crate::{
    WORDS,
    host::parts,
    window::{Act, Computer, Dialog, Window, find, home_of, icon_of},
    words::{COMPUTERS, HOST, Look, Seen},
};

/// What's asked, and what's answered with.
struct Question {
    title: String,
    words: String,
    /// The words of the button that does it, and what it does.
    go: (&'static str, Act),
}

impl Window {
    pub fn cancel(&self) -> PaperButton {
        self.button("cancel", PaperButtonVariant::Text, "common.cancel", Act::CloseDialog)
    }

    pub fn dialog(&self, computers: &[Computer]) -> Option<Node> {
        let what = |count: usize, words: &str| WORDS.get(&self.lang, words, &[("count", &count)]);
        let asked = match self.dialogs.front()? {
            Dialog::Link { at, chosen } => return Some(self.link_dialog(computers, at, chosen)),
            Dialog::Add(adding) => return Some(self.add_files_dialog(computers, adding)),
            Dialog::Guard { .. } => return self.guard_dialog(computers),
            Dialog::Where { at, .. } => return self.where_dialog(computers, at),
            Dialog::Taken { names, .. } => {
                return Some(folders::taken_dialog(&self.lang, names, Action::new(Act::CloseDialog), |own| Action::new(Act::Taken(own))));
            }
            Dialog::ToAlbum { files, name } => return Some(self.add_dialog(files.len(), name)),
            Dialog::RenameAlbum { name, .. } => return Some(self.rename_dialog(name)),
            Dialog::Icon(id) => return self.icon_dialog(computers, id),
            Dialog::Stop => {
                let name = self.guarded_name(computers)?;
                Question { title: self.say_of("guard.stopTitle", &short(&name)), words: self.say("guard.stopBody"), go: ("guard.stop", Act::Stop) }
            }
            Dialog::Unlink(id) => {
                let (computer, place) = find(computers, id)?;
                let backed_up = computer.state.guarded.iter().filter(|own| !own.stopped && own.place == place.id).count();
                let stays = match computers.len() {
                    1 => self.say("places.unlinkHere"),
                    _ => WORDS.get(&self.lang, "places.unlinkOn", &[("computer", &computer.info.name)]),
                };
                let stops = (backed_up > 0).then(|| what(backed_up, "places.unlinkBackups"));
                let trash = place.trashed.then(|| self.say("places.unlinkTrash"));
                Question {
                    title: self.say_of("places.unlinkTitle", &short(&place.name)),
                    words: [Some(stays), stops, trash].into_iter().flatten().collect::<Vec<_>>().join(" "),
                    go: ("places.unlink", Act::Unlink(id.clone())),
                }
            }
            Dialog::Forget { computer, id } => {
                let own = computers.iter().find(|own| own.info.id == *computer).and_then(|own| own.state.guarded.iter().find(|own| own.id == *id))?;
                let name = self.name_of(computers, &key(computer, &own.place), &own.path);
                Question {
                    title: self.say_of("backups.forgetTitle", &short(&name)),
                    words: self.say("backups.forgetBody"),
                    go: ("versions.removeNow", Act::Change(computer.clone(), id.clone(), crate::words::Guarding::Forget)),
                }
            }
            Dialog::DeleteAlbum(album) => Question {
                title: self.say_of("albums.deleteTitle", &short(&album.name)),
                words: self.say("albums.deleteNote"),
                go: ("common.delete", Act::Delete),
            },
            Dialog::Who { which, name } => return self.who_dialog(which, name),
            Dialog::Hidden => return self.hidden_dialog(),
            Dialog::TurnOff => Question {
                title: self.say("recognize.turnOffTitle"),
                words: WORDS.get(&self.lang, "recognize.turnOffNote", &[("size", &lang::size(&self.lang, crate::recognize::SIZE))]),
                go: ("recognize.turnOffShort", Act::Recognize(false)),
            },
            Dialog::Remove { at } => {
                let (name, location) = self.version_name(computers, at)?;
                let words = WORDS.get(&self.lang, "versions.removeBody", &[("name", &name), ("location", &location)]);
                Question { title: self.say("versions.removeTitle"), words, go: ("versions.removeNow", Act::Remove) }
            }
            Dialog::Delete { paths, why, .. } => Question {
                title: self.say_what("files.deleteTitle", paths),
                words: WORDS.get(&self.lang, "files.deleteBody", &[("why", why)]),
                go: ("common.delete", Act::Delete),
            },
            Dialog::Empty(files) if files.is_empty() => {
                let count = self.total(crate::words::TRASH).count;
                let words = if count == 1 { self.say("trash.deleteOneBody") } else { what(count, "trash.emptyBody") };
                Question { title: self.say("trash.emptyTitle"), words, go: ("trash.empty", Act::Delete) }
            }
            Dialog::Empty(files) => {
                let paths: Vec<_> = files.iter().map(|file| file.path.clone()).collect();
                let words = self.say(if files.len() == 1 { "trash.deleteOneBody" } else { "trash.deleteManyBody" });
                Question { title: self.say_what("files.deleteTitle", &paths), words, go: ("common.delete", Act::Delete) }
            }
        };
        let Question { title, words, go: (go, act) } = asked;
        Some(
            PaperModal {
                key: "dialog".into(),
                title,
                size: ModalSize::Small,
                on_close: Action::new(Act::CloseDialog),
                children: nodes![PaperText { preset: PaperTextPreset::Body, children: words, ..Default::default() }],
                footer: nodes![self.cancel(), PaperButton { auto_focus: true, ..self.button("go", PaperButtonVariant::Danger, go, act) }],
                ..Default::default()
            }
            .into(),
        )
    }

    /// Unlinks a place, or asks first when more than the folder goes with it.
    pub fn ask_unlink(&mut self, computers: &[Computer], id: String) -> Option<String> {
        let (computer, place) = find(computers, &id)?;
        if !place.trashed && !computer.state.guarded.iter().any(|own| !own.stopped && own.place == place.id) {
            return Some(id);
        }
        self.dialogs.push_back(Dialog::Unlink(id));
        None
    }

    fn icon_dialog(&self, computers: &[Computer], id: &str) -> Option<Node> {
        let (computer, place) = find(computers, id)?;
        let input = PaperInput {
            key: "icon".into(),
            r#type: InputType::Symbol,
            full_width: true,
            value: icon_of(computers, computer, &place),
            on_change: Action::new(Act::Icon(id.into())),
            ..Default::default()
        };
        let reset = place.icon.as_ref().map(|_| self.button("reset", PaperButtonVariant::Text, "places.folderIcon", Act::NoIcon(id.into())).into());
        let done = self.button("done", PaperButtonVariant::Primary, "common.done", Act::CloseDialog).into();
        Some(
            PaperModal {
                key: "icon".into(),
                title: self.say_of("places.iconTitle", &short(&place.name)),
                size: ModalSize::Small,
                on_close: Action::new(Act::CloseDialog),
                children: nodes![input],
                footer: reset.into_iter().chain([done]).collect(),
                ..Default::default()
            }
            .into(),
        )
    }

    // Linking a folder

    /// What to show first for that: the home folder of the only computer, or else the computers.
    pub fn ask_link(&mut self, computers: &[Computer]) {
        let at = if computers.len() > 1 { self.shown_on(computers).map(home_of).unwrap_or_default() } else { home_of(&computers[0]) };
        self.dialogs.push_back(Dialog::Link { at, chosen: Vec::new() });
    }

    /// Hears whether the folders can be linked that would be now.
    pub fn looks_at_folders(&self) -> Vec<(String, Look)> {
        let Some(Dialog::Link { at, chosen }) = self.dialogs.front() else { return Vec::new() };
        let (computer, here) = place_of(at);
        if computer.is_empty() {
            return Vec::new();
        }
        let all = if chosen.is_empty() { vec![here.to_string()] } else { chosen.iter().map(|file| file.path.clone()).collect() };
        all.into_iter().map(|folder| (computer.to_string(), Look::Linkable { folder, lang: self.lang.clone() })).collect()
    }

    /// The folders on the way to one of a computer, or the computers above it.
    pub fn link_step(computers: &[Computer], at: &str, step: usize) -> String {
        let (computer, path) = place_of(at);
        match step.checked_sub(usize::from(computers.len() > 1)) {
            None => String::new(),
            Some(count) => key(computer, &parts(path).take(count).collect::<Vec<_>>().join("/")),
        }
    }

    fn link_dialog(&self, computers: &[Computer], at: &str, chosen: &[FileRef]) -> Node {
        let several = computers.len() > 1;
        let (id, path) = place_of(at);
        let here: Vec<_> = computers.iter().filter(|own| own.away.is_none()).collect();
        let computer = here.iter().find(|own| own.info.id == id);
        let list = |key: String, label: String, lists, empty| PaperFileView {
            key,
            label,
            lists,
            flat: true,
            on_open: Action::new(Act::LinkOpen),
            empty: nodes![empty],
            ..Default::default()
        };
        let (bar, inside) = match computer {
            Some(computer) => {
                let folders: Vec<_> = parts(path).map(String::from).collect();
                let name = folders.last().unwrap_or(&computer.info.name);
                let empty = PaperEmptyState {
                    icon: "folder_open".into(),
                    title: self.say("link.empty"),
                    description: self.say("link.emptyNote"),
                    ..Default::default()
                };
                let label = self.say_of("link.label", name);
                let depth = folders.len() + usize::from(several);
                let on_up = if depth == 0 { Action::default() } else { Action::new(Act::LinkGo(Self::link_step(computers, at, depth - 1))) };
                let view = PaperFileView {
                    folder: path.into(),
                    chosen: chosen.iter().map(|file| file.path.clone()).collect(),
                    on_choose: Action::new(Act::LinkChoose),
                    on_up,
                    ..list(format!("folders {id}"), label, vec![key(id, HOST)], empty)
                };
                let home = PaperButton { size: ControlSize::Tiny, ..self.tool("home", "home", "link.home", Act::LinkGo(home_of(computer))) };
                let title = if several { self.say("link.computers") } else { computer.info.name.clone() };
                let crumbs = several.then(|| computer.info.name.clone()).into_iter().chain(folders).collect();
                (PaperPageBar { title, crumbs, on_navigate: Action::new(Act::LinkStep), children: nodes![home] }, view)
            }
            None => {
                let all: Vec<_> = here.iter().map(|own| (&own.info.id, &own.info.name, &own.info.icon)).collect();
                let lists = vec![key(&computers[0].info.id, &format!("{COMPUTERS}/{}", serde_json::to_string(&all).expect("names are JSON")))];
                let empty = PaperEmptyState {
                    icon: "cloud_off".into(),
                    title: self.say("link.noComputers"),
                    description: self.say("link.notConnected"),
                    ..Default::default()
                };
                let title = self.say("link.computers");
                (PaperPageBar { title: title.clone(), ..Default::default() }, list("computers".into(), title, lists, empty))
            }
        };
        let looks = self.looks_at_folders();
        let said = |look: &Look| match computer?.seen(look) {
            Some(Seen::Linkable(why)) => Some(why.clone()),
            _ => None,
        };
        let answers: Vec<_> = looks.iter().map(|(_, look)| said(look)).collect();
        let refusal = answers.iter().flatten().find(|why| !why.is_empty()).cloned();
        let can = !answers.is_empty() && answers.iter().all(|why| why.as_ref().is_some_and(String::is_empty));
        let words = match looks.as_slice() {
            _ if !can => self.say("link.link"),
            [(_, Look::Linkable { folder, .. })] => {
                let name = Some(split(folder).1).filter(|name| !name.is_empty()).unwrap_or(computer.map_or("", |own| &own.info.name));
                self.say_of("link.named", &short(name))
            }
            many => WORDS.get(&self.lang, "link.count", &[("count", &many.len())]),
        };
        let note = match refusal {
            _ if computer.is_none() => self.say("link.openComputer"),
            Some(why) => why,
            None => WORDS.get(&self.lang, "link.note", &[("count", &looks.len())]),
        };
        let note = PaperText { preset: PaperTextPreset::Body, color: Some(PaperColor::TextMuted), children: note, ..Default::default() };
        PaperModal {
            key: "link".into(),
            title: self.say("places.link"),
            size: ModalSize::Large,
            fill: true,
            on_close: Action::new(Act::CloseDialog),
            children: nodes![
                bar,
                PaperFlex { key: "inside".into(), grow: true, children: nodes![inside], ..Default::default() },
                PaperSeparator { flush: true, ..Default::default() },
                PaperFlex {
                    key: "note".into(),
                    padding: PaperSpacing::Half,
                    padding_x: Some(PaperSpacing::Threefourths),
                    children: nodes![note],
                    ..Default::default()
                }
            ],
            footer: nodes![
                self.cancel(),
                PaperButton { disabled: !can, children: nodes![words], ..self.button("link", PaperButtonVariant::Primary, "link.link", Act::Link) }
            ],
            ..Default::default()
        }
        .into()
    }

    /// What a notice calls a place.
    pub fn place_name(computers: &[Computer], id: &str) -> String {
        find(computers, id).map(|(_, place)| short(&place.name)).unwrap_or_default()
    }

    /// "photo.jpg" in quotes.
    pub fn named(&self, path: &str) -> String {
        named(&self.lang, &short(split(path).1))
    }
}
