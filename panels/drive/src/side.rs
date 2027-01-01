//! The menu at the side: the places of every computer, and what gathers files from all of them.
use folders::sync::Status;
use paper::{everywhere::key, lang::size, *};

use crate::{
    WORDS,
    window::{Act, BACKUPS, Computer, Menu, Window, can_sync, find, icon_of, list_of, places_of},
    words::{Effect, Kind, PHOTOS, Place, RECENT, STARRED, TRASH},
};

impl Window {
    /// What a place is busy with.
    fn doing(&self, computer: &Computer, place: &Place) -> Option<String> {
        let jobs = || computer.state.jobs.iter().filter(|job| job.place == place.id);
        if jobs().any(|job| job.failed.is_some()) {
            return Some(self.say("places.busy.failed"));
        }
        let of = |effect: Effect| jobs().filter(|job| job.effect == effect).map(|job| job.count).sum::<u32>();
        let first = jobs().next()?.effect;
        let (words, count) = match (of(Effect::Upload), jobs().map(|job| job.count).sum()) {
            (0, all) if of(first) < all => ("copying", all),
            (0, all) => match first {
                Effect::Move => ("moving", all),
                Effect::Restore => ("restoring", all),
                _ => ("copying", all),
            },
            (uploading, _) => ("uploading", uploading),
        };
        Some(WORDS.get(&self.lang, &format!("places.busy.{words}"), &[("count", &count)]))
    }

    fn syncing(&self, place: &Place) -> Option<String> {
        Some(match &place.sync.as_ref()?.status {
            Status::Checking => self.say("sync.checking"),
            Status::Waiting => self.say("sync.waiting"),
            Status::Syncing(count) => WORDS.get(&self.lang, "sync.syncing", &[("count", count)]),
            Status::Same => self.say("sync.same"),
            Status::Paused => self.say("sync.paused"),
        })
    }

    fn place(&self, computers: &[Computer], computer: &Computer, place: &Place) -> Node {
        let several = computers.len() > 1;
        let id = key(&computer.info.id, &place.id);
        let on = (several && place.kind != Kind::Own).then(|| computer.info.name.clone());
        let how = if computer.away.is_some() {
            Some(self.say("places.away"))
        } else if !place.available {
            Some(self.say("places.missing"))
        } else {
            self.doing(computer, place)
                .or_else(|| self.syncing(place))
                .or_else(|| Some(WORDS.get(&self.lang, "places.free", &[("size", &size(&self.lang, place.free?))])))
        };
        let beside = places_of(computer).into_iter().filter(|own| own.id == place.id || own.volume.is_some() && own.volume == place.volume);
        PaperListItem {
            value: id.clone(),
            icon: icon_of(computers, computer, place),
            description: [on, how].into_iter().flatten().collect::<Vec<_>>().join(" · "),
            on_context_menu: if computer.away.is_some() { Action::default() } else { Action::new(Act::Menu(Menu::Place(id.clone()))) },
            on_put: if computer.away.is_none() && place.available { Action::new(Act::PutOn(id)) } else { Action::default() },
            fixed: place.kind != Kind::Folder,
            moves: beside.map(|own| list_of(computer, &own)).collect(),
            children: self.title(computers, computer, place),
            ..Default::default()
        }
        .into()
    }

    pub fn places(&self, computers: &[Computer]) -> Node {
        let of = |kind: Kind| {
            let places = computers.iter().flat_map(|computer| places_of(computer).into_iter().map(move |place| (computer, place)));
            places.filter(|(_, place)| place.kind == kind).map(|(computer, place)| self.place(computers, computer, &place)).collect::<Vec<_>>()
        };
        let of_all = |value: &str, icon: &str, words: &str| PaperListItem {
            value: value.into(),
            icon: icon.into(),
            fixed: true,
            children: self.say(words),
            ..Default::default()
        };
        let label = |words: &str| Node::from(PaperListLabel { children: self.say(words) });
        let mut children = of(Kind::Own);
        children.extend(nodes![
            of_all(RECENT, "schedule", "recents.title"),
            of_all(STARRED, "star", "starred.title"),
            of_all(PHOTOS, "photo_library", "photos.title"),
            PaperListItem {
                on_put: Action::new(Act::PutOn(TRASH.into())),
                moves: computers.iter().flat_map(|computer| places_of(computer).into_iter().map(|place| list_of(computer, &place))).collect(),
                ..of_all(TRASH, "delete", "trash.title")
            }
        ]);
        let disks = of(Kind::Disk);
        if !disks.is_empty() {
            children.push(label("places.disks"));
            children.extend(disks);
        }
        children.push(label("places.folders"));
        let mut folders = of(Kind::Folder);
        let place = |node: &Node| match node {
            Node::PaperListItem(item) => self.order.iter().position(|own| *own == item.value).unwrap_or(usize::MAX),
            _ => usize::MAX,
        };
        folders.sort_by_key(place);
        children.extend(folders);
        children.push(
            PaperListAction {
                key: "link".into(),
                icon: "add".into(),
                on_click: Action::new(Act::AskLink),
                children: self.say("places.link"),
                ..Default::default()
            }
            .into(),
        );
        if self.has_backups(computers) {
            let failed = computers.iter().flat_map(|own| &own.state.guarded).filter(|own| own.failed().is_some()).count();
            let description = if failed > 0 { WORDS.get(&self.lang, "guard.failing", &[("count", &failed)]) } else { String::new() };
            children.push(label("backups.title"));
            children.push(PaperListItem { description, ..of_all(BACKUPS, "shield", "backups.folders") }.into());
        }
        PaperList {
            key: "places".into(),
            variant: ListVariant::Menu,
            value: self.liking.place.clone(),
            scrollable: true,
            on_value_change: Action::new(Act::Show),
            on_reorder: Action::new(Act::Reorder),
            children,
            ..Default::default()
        }
        .into()
    }

    /// What can be done with a place itself.
    pub fn place_items(&self, computers: &[Computer], id: &str) -> Vec<Node> {
        let Some((_, place)) = find(computers, id) else { return Vec::new() };
        let mut items = Vec::new();
        if place.available {
            items.push(self.guard_item(computers, id, "").into());
        }
        match place.kind {
            Kind::Own => {}
            Kind::Disk => items.push(self.item("eject", "places.eject", "", Act::Eject(id.into())).into()),
            Kind::Folder => {
                if place.available && can_sync(computers, id).next().is_some() {
                    items.push(self.item("sync", if place.sync.is_some() { "sync.more" } else { "sync.ask" }, "", Act::AskSync(id.into())).into());
                }
                if place.sync.is_some() {
                    items.push(self.item("sync_disabled", "sync.stop", "", Act::StopSync(id.into())).into());
                }
                items.extend(nodes![
                    self.item("palette", "places.changeIcon", "", Act::AskIcon(id.into())),
                    self.item("link_off", "places.unlink", "", Act::AskUnlink(id.into()))
                ]);
            }
        }
        items
    }
}
