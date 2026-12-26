//! What a window shows of the folders that are backed up: which ones are, how one is, and how it's to be.
use folders::{short, split};
use paper::{
    BackupPlace,
    backups::{Routine, kept_at},
    everywhere::{key, place_of},
    lang::when,
    *,
};

use crate::{
    WORDS,
    guard::now,
    window::{Act, Computer, Dialog, Menu, Window, find, quiet},
    words::{Guarded, Guarding, Kind},
};

pub fn of<'a>(computers: &'a [Computer], computer: &str, id: &str) -> Option<(&'a Computer, &'a Guarded)> {
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    Some((computer, computer.state.guarded.iter().find(|own| own.id == id)?))
}

/// The folder at this path of a place, while it's backed up itself.
pub fn guarded<'a>(computers: &'a [Computer], place: &str, path: &str) -> Option<&'a Guarded> {
    let (computer, id) = place_of(place);
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    computer.state.guarded.iter().find(|own| !own.stopped && (own.place.as_str(), own.path.as_str()) == (id, path))
}

impl Window {
    pub fn has_backups(&self, computers: &[Computer]) -> bool {
        computers.iter().any(|own| !own.state.guarded.is_empty() || own.state.unguarded.is_some())
    }

    /// What a folder is called, or the place that is one. Its disk may be gone.
    pub fn name_of(&self, computers: &[Computer], place: &str, path: &str) -> String {
        if !path.is_empty() {
            return split(path).1.into();
        }
        let (computer, id) = place_of(place);
        let gone = || {
            computers.iter().find(|own| own.info.id == computer)?.state.guarded.iter().find(|own| own.place == id)?.disk.as_ref().map(|disk| disk.name.clone())
        };
        match find(computers, place) {
            Some((computer, place)) => self.title(computers, computer, &place),
            None => gone().unwrap_or_else(|| self.say("guard.aFolder")),
        }
    }

    /// How far the backup is that's being made of it.
    fn how_far(&self, computer: &Computer, own: &Guarded) -> Option<String> {
        let backing = computer.state.backing.as_ref().filter(|backing| backing.id == own.id)?;
        Some(match backing.percent {
            Some(percent) => WORDS.get(&self.lang, "guard.goingFar", &[("percent", &percent)]),
            None => self.say("guard.going"),
        })
    }

    /// When it was backed up, and when it will be.
    fn times(&self, own: &Guarded) -> String {
        let last = own.last.as_ref().filter(|last| last.error.is_none()).map(|last| match last.left_out {
            0 => WORDS.get(&self.lang, "guard.last", &[("when", &when(last.at))]),
            count => WORDS.get(&self.lang, "guard.lastWithout", &[("when", &when(last.at)), ("count", &count)]),
        });
        let next = match own.next {
            _ if own.stopped => self.say("guard.noMore"),
            next if next <= now() => self.say("guard.nextSoon"),
            next => WORDS.get(&self.lang, "guard.next", &[("when", &when(next))]),
        };
        last.into_iter().chain([next]).collect::<Vec<_>>().join(" ")
    }

    /// How a folder is backed up, or would be.
    pub fn ask_guard(&mut self, computers: &[Computer], place: String, path: String) {
        let (id, own) = place_of(&place);
        let Some(computer) = computers.iter().find(|own| own.info.id == id) else { return };
        let state = &computer.state;
        let was = state.guarded.iter().find(|was| was.place == own && was.path == path);
        let (every_hours, keep) = was.map_or((24, 14), |was| (was.every_hours, was.keep));
        // Nobody chose it for this one yet, and not for whatever has none of its own either
        let chosen = [was.map_or("", |was| &was.id), ""].iter().find_map(|id| state.kept_at.get(*id));
        let at = chosen.cloned().unwrap_or_default();
        self.dialogs.push_front(Dialog::Guard { place, path, every_hours, keep, at });
    }

    /// Where its backups go, which begins as where they do now or where they could best.
    pub fn ask_where(&mut self, computers: &[Computer], begin: bool) {
        let Some(Dialog::Guard { place, path, at, .. }) = self.dialogs.front() else { return };
        let Some((computer, own)) = find(computers, place) else { return };
        let state = &computer.state;
        // Not on the disk itself
        let id = guarded(computers, place, path).map_or("", |own| &own.id);
        let at = if at.is_empty() { kept_at(&state.keeps, &state.kept_at, id, |keep| keep.name != own.name).into() } else { at.clone() };
        self.dialogs.push_front(Dialog::Where { at, begin });
    }

    /// The computer of what the dialog for that is about.
    fn guard_asked<'a>(&self, computers: &'a [Computer]) -> Option<(&'a Computer, &Dialog)> {
        let dialog = self.dialogs.iter().find(|own| matches!(own, Dialog::Guard { .. }))?;
        let Dialog::Guard { place, .. } = dialog else { return None };
        Some((computers.iter().find(|own| own.info.id == place_of(place).0)?, dialog))
    }

    /// What the folder is called that it's about.
    pub fn guarded_name(&self, computers: &[Computer]) -> Option<String> {
        let (_, Dialog::Guard { place, path, .. }) = self.guard_asked(computers)? else { return None };
        Some(self.name_of(computers, place, path))
    }

    pub fn where_dialog(&self, computers: &[Computer], at: &str) -> Option<Node> {
        let (computer, _) = self.guard_asked(computers)?;
        let routine = Routine { places: &computer.state.keeps, at, every_hours: 0, keep: 0 };
        let (choose, sure, close) = (Action::new(Act::PickPlace), Action::new(Act::KeptIn), Action::new(Act::CloseDialog));
        Some(routine.chooser(&self.lang, "Drive", &computer.info.name, choose, sure, close).into())
    }

    /// Where the backups are, as a dialog says it.
    pub fn keep_name(place: &BackupPlace) -> String {
        if place.at.is_empty() { place.name.clone() } else { format!("{}: {}", place.name, place.at) }
    }

    pub fn guard_dialog(&self, computers: &[Computer]) -> Option<Node> {
        let (computer, Dialog::Guard { place, path, every_hours, keep, at }) = self.guard_asked(computers)? else { return None };
        let own = guarded(computers, place, path);
        let name = self.name_of(computers, place, path);
        let about = PaperText {
            preset: PaperTextPreset::Body,
            color: Some(PaperColor::TextMuted),
            children: self.say_of("guard.about", &short(&name)),
            ..Default::default()
        };
        let mut children = nodes![about];
        if let Some(why) = own.and_then(Guarded::failed) {
            children.push(PaperError { title: self.say("guard.lastFailedTitle"), error: why.into(), ..Default::default() }.into());
        }
        let chosen = computer.state.keeps.iter().find(|own| !at.is_empty() && own.id == *at);
        let choose = PaperButton { size: ControlSize::Small, ..self.button("where", PaperButtonVariant::Text, "guard.choose", Act::AskWhere) };
        let choose = if chosen.is_some() { PaperButton { children: nodes![self.say("guard.change")], ..choose } } else { choose };
        let routine = Routine { places: &computer.state.keeps, at, every_hours: *every_hours, keep: *keep };
        let mut how_many = routine.how_many(&self.lang, Action::new(Act::Kept));
        if let Node::PaperSettingItem(own) = &mut how_many {
            own.description = self.say("guard.keepNote");
        }
        let settings = nodes![
            PaperSettingItem {
                key: "where".into(),
                title: self.say("guard.keptIn"),
                description: chosen.map_or_else(|| self.say("guard.chooseLocation"), Self::keep_name),
                children: nodes![choose],
                ..Default::default()
            },
            routine.how_often(&self.lang, Action::new(Act::Every)),
            how_many
        ];
        children.push(PaperSettingList { key: "settings".into(), children: settings }.into());
        children.extend(own.map(|own| quiet(self.how_far(computer, own).unwrap_or_else(|| self.times(own))).into()));
        let here = find(computers, place).is_some_and(|(_, place)| place.available) && computer.away.is_none();
        let footer = match own {
            Some(own) => {
                let mut footer =
                    nodes![self.button("stop", PaperButtonVariant::Text, "guard.stop", Act::AskStop), PaperFlex { grow: true, ..Default::default() }];
                if here {
                    let act = Act::Versions(Some((place.clone(), path.clone())));
                    footer.push(self.button("versions", PaperButtonVariant::Text, "versions.button", act).into());
                }
                let now = Act::Change(computer.info.id.clone(), own.id.clone(), Guarding::Now);
                footer.push(
                    PaperButton { disabled: self.how_far(computer, own).is_some(), ..self.button("now", PaperButtonVariant::Primary, "guard.now", now) }.into(),
                );
                footer
            }
            None => nodes![self.cancel(), self.button("guard", PaperButtonVariant::Primary, "guard.begin", Act::Guard)],
        };
        Some(
            PaperModal {
                key: "guard".into(),
                title: self.say_of(if own.is_some() { "guard.titleOf" } else { "guard.title" }, &short(&name)),
                on_close: Action::new(Act::CloseDialog),
                children: nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }],
                footer,
                ..Default::default()
            }
            .into(),
        )
    }

    /// Every folder that's backed up, or was.
    pub fn backups(&self, computers: &[Computer]) -> Vec<Node> {
        let item = |computer: &Computer, own: &Guarded| {
            let (id, place) = (key(&computer.info.id, &own.id), key(&computer.info.id, &own.place));
            // Where it is, when its name doesn't say
            let mut at = if own.path.is_empty() { Vec::new() } else { vec![self.name_of(computers, &place, "")] };
            at.extend(split(&own.path).0.split('/').filter(|part| !part.is_empty()).map(String::from));
            let found = find(computers, &place).map(|(_, place)| place);
            let on = (computers.len() > 1 && found.as_ref().is_none_or(|place| place.kind != Kind::Own)).then(|| computer.info.name.clone());
            let note = match own.failed() {
                _ if own.stopped => self.times(own),
                _ if computer.away.is_some() || found.is_none_or(|place| !place.available) => self.say("places.missing"),
                Some(error) => WORDS.get(&self.lang, "guard.lastFailed", &[("error", &error)]),
                None => self.times(own),
            };
            let parts = [on, Some(at.join(" › ")), Some(note)].into_iter().flatten().filter(|part| !part.is_empty());
            let change = Act::AskGuard(Some((place.clone(), own.path.clone())));
            Node::from(PaperListItem {
                value: id.clone(),
                icon: if own.failed().is_some() { "gpp_maybe" } else { "shield" }.into(),
                description: parts.collect::<Vec<_>>().join(" · "),
                on_click: Action::new(if own.stopped { Act::VersionsOf(id.clone()) } else { change }),
                on_context_menu: if own.stopped { Action::new(Act::Menu(Menu::Guarded(id))) } else { Action::default() },
                children: self.name_of(computers, &place, &own.path),
                ..Default::default()
            })
        };
        let mut children = Vec::new();
        for (computer, error) in computers.iter().filter_map(|own| Some((own, own.state.unguarded.clone()?))) {
            let title = WORDS.get(&self.lang, "backups.unreadable", &[("computer", &computer.info.name)]);
            let quote = PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![error], ..Default::default() };
            children.push(PaperFlex { padding: PaperSpacing::Half, children: nodes![quote], ..Default::default() }.into());
        }
        let items = computers.iter().flat_map(|computer| computer.state.guarded.iter().map(move |own| item(computer, own))).collect();
        let list = PaperList { key: "guarded".into(), full_width: true, borderless: true, scrollable: true, flex: true, children: items, ..Default::default() };
        children.push(list.into());
        children
    }

    /// What can be done with one that isn't backed up anymore.
    pub fn guarded_items(&self, computers: &[Computer], id: &str) -> Vec<Node> {
        let (computer, target) = place_of(id);
        let Some((on, own)) = of(computers, computer, target).filter(|(on, _)| on.away.is_none()) else { return Vec::new() };
        let place = key(computer, &own.place);
        let mut items = nodes![
            PaperContextMenuHeader { children: self.name_of(computers, &place, &own.path) },
            self.item("history", "versions.menu", "", Act::VersionsOf(id.into()))
        ];
        if find(computers, &place).is_some_and(|(_, place)| place.available) {
            items.push(self.guard_item(computers, &place, &own.path).into());
        }
        let forget = self.item("delete_forever", "backups.forget", "", Act::AskForget(on.info.id.clone(), own.id.clone()));
        items.extend(nodes![PaperSeparator::default(), PaperContextMenuItem { danger: true, ..forget }]);
        items
    }
}
