//! The window that shows a folder as it was in its backups.
use folders::{short, split};
use paper::{
    backups::{Version, Versions},
    everywhere::{key, place_of},
    lang::{size, when},
    *,
};

use crate::{
    WORDS,
    guard::{SCHEDULED, guards},
    guarding::of,
    window::{Act, Computer, Menu, Past, Window},
    words::{Guarded, Look, OLD, Seen, WAS, in_past},
};

fn id_of(own: &Version) -> String {
    key(&own.place, &own.info.id)
}

impl Window {
    /// Shows the folder of a place as it was, or the one that a file is in.
    pub fn look_back(&mut self, computers: &[Computer], place: &str, path: &str, is_folder: bool) {
        let (computer, id) = place_of(place);
        let Some(computer) = computers.iter().find(|own| own.info.id == computer) else { return };
        let Some(own) = guards(&computer.state.guarded, id, path) else { return };
        let inside = own.inside(path);
        let (folder, chosen) = if is_folder { (inside, Vec::new()) } else { (split(&inside).0.to_string(), vec![inside]) };
        self.past = Some(Past { computer: computer.info.id.clone(), target: own.id.clone(), at: None, folder, chosen });
    }

    /// Hears which versions there are of what's shown.
    pub fn looks_back(&self) -> Option<(String, Look)> {
        self.past.as_ref().map(|past| (past.computer.clone(), Look::Versions { target: past.target.clone(), lang: self.lang.clone() }))
    }

    fn versions<'a>(&self, computers: &'a [Computer]) -> Option<&'a Versions> {
        let (computer, look) = self.looks_back()?;
        let own = computers.iter().find(|own| own.info.id == computer)?;
        if let Some(Seen::Versions(all)) = own.seen(&look) { Some(all) } else { None }
    }

    /// Stays with the version that's shown when there's a newer one.
    pub fn pin(&mut self, computers: &[Computer]) {
        let Some(versions) = self.versions(computers) else { return };
        let Some(past) = &mut self.past else { return };
        if !versions.all.iter().any(|own| Some(id_of(own)) == past.at) {
            past.at = versions.all.iter().find(|own| !own.info.damaged).map(id_of);
        }
    }

    /// The backup that's shown, and what it's of.
    pub fn version<'a>(&self, computers: &'a [Computer]) -> Option<(BackupAt, &'a Guarded)> {
        let past = self.past.as_ref()?;
        let (_, own) = of(computers, &past.computer, &past.target)?;
        let (place, id) = place_of(past.at.as_deref()?);
        Some((BackupAt { place: place.into(), target: Some(own.id.clone()), id: id.into() }, own))
    }

    /// What one is called, and where it's kept.
    pub fn version_name(&self, computers: &[Computer], at: &str) -> Option<(String, String)> {
        let made = self.versions(computers)?.all.iter().find(|own| id_of(own) == at)?.info.made;
        let computer = computers.iter().find(|own| self.past.as_ref().is_some_and(|past| past.computer == own.info.id))?;
        let place = computer.state.keeps.iter().find(|own| own.id == place_of(at).0)?;
        Some((when(made), place.name.clone()))
    }

    /// Every version there is, the last one first.
    fn timeline(&self, computer: &Computer, versions: &Versions) -> Vec<Node> {
        let all = &versions.all;
        let many = all.iter().any(|own| own.place != all[0].place);
        let item = |own: &Version| {
            let (id, info) = (id_of(own), &own.info);
            let by_hand = (!info.damaged && info.label.as_deref() != Some(SCHEDULED)).then(|| self.say("versions.byHand"));
            let place = computer.state.keeps.iter().find(|place| many && place.id == own.place).map(|place| place.name.clone());
            let what = match info {
                info if info.damaged => self.say("versions.damaged"),
                info if info.added == 0 => self.say("versions.nothingNew"),
                info => WORDS.get(&self.lang, "versions.added", &[("size", &size(&self.lang, info.added))]),
            };
            Node::from(PaperListItem {
                value: id.clone(),
                icon: if info.damaged { "error" } else { "history" }.into(),
                description: [by_hand, place, Some(what)].into_iter().flatten().collect::<Vec<_>>().join(" · "),
                disabled: info.damaged,
                on_context_menu: Action::new(Act::Menu(Menu::Version(id))),
                children: when(info.made),
                ..Default::default()
            })
        };
        let mut children: Vec<_> = self.unread(versions).and_then(|why| self.warning("versions.someUnread", vec![why])).into_iter().collect();
        children.push(
            PaperList {
                key: "timeline".into(),
                value: self.past.as_ref().and_then(|past| past.at.clone()).unwrap_or_default(),
                full_width: true,
                borderless: true,
                scrollable: true,
                flex: true,
                on_value_change: Action::new(Act::At),
                children: all.iter().map(item).collect(),
                ..Default::default()
            }
            .into(),
        );
        children
    }

    /// Where there may be more of them.
    fn unread(&self, versions: &Versions) -> Option<String> {
        let places: Vec<_> = versions.unread.iter().map(|(place, _)| place.as_str()).collect();
        (!places.is_empty()).then(|| WORDS.get(&self.lang, "versions.unreadableWhere", &[("where", &places.join(", "))]))
    }

    pub fn past(&self, computers: &[Computer]) -> Option<Node> {
        let past = self.past.as_ref()?;
        let (computer, own) = of(computers, &past.computer, &past.target)?;
        let name = self.name_of(computers, &key(&computer.info.id, &own.place), &own.path);
        let state = |icon: &str, title: &str, description: String| {
            Node::from(PaperEmptyState { icon: icon.into(), title: self.say(title), description, ..Default::default() })
        };
        let nothing = match self.versions(computers) {
            _ if computer.away.is_some() => computer
                .why_not(&self.lang, "Drive")
                .map(|(title, description)| PaperEmptyState { icon: "cloud_off".into(), title, description, ..Default::default() }.into()),
            None => Some(PaperLoader { loader_status: LoaderStatus::Indeterminate, label: self.say("versions.reading"), ..Default::default() }.into()),
            Some(versions) if versions.all.is_empty() => Some(match self.unread(versions) {
                Some(why) => state("cloud_off", "versions.unreadable", why),
                None if own.stopped => state("history", "versions.none", self.say("versions.noneNote")),
                None => state("history", "versions.noBackups", self.say("versions.noBackupsNote")),
            }),
            Some(_) => None,
        };
        let inside = match (nothing, self.versions(computers)) {
            (None, Some(versions)) => self.was(computer, own, &name, versions),
            (nothing, _) => PaperFlex {
                key: "none".into(),
                grow: true,
                justify: Justify::Center,
                align: Align::Center,
                padding: PaperSpacing::Double,
                children: nothing.into_iter().collect(),
                ..Default::default()
            }
            .into(),
        };
        Some(
            PaperModal {
                key: "versions".into(),
                title: self.say_of("versions.title", &short(&name)),
                size: ModalSize::Full,
                fill: true,
                on_close: Action::new(Act::CloseVersions),
                children: vec![inside],
                ..Default::default()
            }
            .into(),
        )
    }

    fn was(&self, computer: &Computer, own: &Guarded, name: &str, versions: &Versions) -> Node {
        let past = self.past.as_ref();
        let (at, folder) = past.map(|past| (past.at.clone().unwrap_or_default(), past.folder.clone())).unwrap_or_default();
        let made = versions.all.iter().find(|own| id_of(own) == at).map(|own| own.info.made);
        let backup = BackupAt { place: place_of(&at).0.into(), target: Some(own.id.clone()), id: place_of(&at).1.into() };
        let is_chosen = past.is_some_and(|past| !past.chosen.is_empty());
        let restore = |key: &str, variant, words: &str, how| PaperButton { size: ControlSize::Small, ..self.button(key, variant, words, Act::Restore(how)) };
        let tools = nodes![
            restore("copy", PaperButtonVariant::Text, "versions.restoreCopy", folders::Taken::Both),
            restore("restore", PaperButtonVariant::Primary, if is_chosen { "versions.restore" } else { "versions.restoreAll" }, folders::Taken::Replace)
        ];
        let bar = PaperFileBar { items: folders::crumbs(name.into(), &folder), named: true, on_navigate: Action::new(Act::Go), ..self.bar(OLD, tools) };
        let open = |symbol: &str| Node::from(self.item(symbol, "files.open", "Enter", Act::Open));
        let view = PaperFileView {
            key: format!("was {at}"),
            label: made.map_or_else(|| self.say("versions.label"), |made| WORDS.get(&self.lang, "versions.asOf", &[("time", &when(made))])),
            sources: vec![key(&computer.info.id, &in_past(WAS, &backup))],
            lists: vec![key(&computer.info.id, &in_past(OLD, &backup))],
            top: name.into(),
            mode: self.mode(OLD),
            sort: self.sort(OLD),
            chosen: past.map(|past| past.chosen.clone()).unwrap_or_default(),
            on_sort: Action::new(Act::Sort),
            on_open: Action::new(Act::Open),
            on_choose: Action::new(Act::Choose),
            on_up: if folder.is_empty() { Action::default() } else { Action::new(Act::Up(split(&folder).0.into())) },
            folder,
            file_menu: nodes![open("visibility"), self.download_item(Some(FileKind::File))],
            folder_menu: nodes![open("folder_open"), self.download_item(Some(FileKind::Folder))],
            several_menu: nodes![self.download_item(None)],
            file_tools: self.file_tools(),
            empty: nodes![PaperEmptyState { icon: "history".into(), title: self.say("versions.nothingThen"), ..Default::default() }],
            ..Default::default()
        };
        PaperAside { key: "was".into(), children: nodes![bar, view], aside: self.timeline(computer, versions) }.into()
    }
}
