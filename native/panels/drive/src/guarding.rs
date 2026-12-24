//! What a window shows of backups: which folders have them, how they're made, and a folder as it was.
use paper::{
    everywhere::{key, place_of},
    lang::{size, when},
    *,
};

use crate::{
    WORDS,
    folder::{short, split},
    guard::{HOURS, SCHEDULED, guards, now},
    window::{Act, Computer, Dialog, Menu, Past, Window, find, icon, row},
    words::{Guarded, Guarding, Kind, Look, OLD, Seen, Version, Versions, WAS, in_past},
};

/// How many can be kept, to choose from.
const KEEPS: [u32; 6] = [3, 7, 14, 30, 60, 100];

fn of<'a>(computers: &'a [Computer], computer: &str, id: &str) -> Option<(&'a Computer, &'a Guarded)> {
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    Some((computer, computer.state.guarded.iter().find(|own| own.id == id)?))
}

/// The folder at this path of a place, while it's backed up itself.
pub fn guarded<'a>(computers: &'a [Computer], place: &str, path: &str) -> Option<&'a Guarded> {
    let (computer, id) = place_of(place);
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    computer.state.guarded.iter().find(|own| !own.stopped && (own.place.as_str(), own.path.as_str()) == (id, path))
}

fn quiet(children: String) -> PaperText {
    PaperText { preset: PaperTextPreset::Caption, color: Some(PaperColor::TextMuted), children, ..Default::default() }
}

impl Window {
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

    fn every(&self, hours: u32) -> String {
        match hours {
            1 => self.say("guard.everyHour"),
            24 => self.say("guard.everyDay"),
            168 => self.say("guard.everyWeek"),
            _ => WORDS.get(&self.lang, "guard.everyHours", &[("count", &hours)]),
        }
    }

    /// How one's backups go.
    fn note(&self, computers: &[Computer], computer: &Computer, own: &Guarded) -> String {
        if let Some(backing) = computer.state.backing.as_ref().filter(|backing| backing.id == own.id) {
            return match backing.percent {
                Some(percent) => WORDS.get(&self.lang, "guard.goingFar", &[("percent", &percent)]),
                None => self.say("guard.going"),
            };
        }
        let last = own.last.as_ref();
        if let Some(error) = last.and_then(|last| last.error.as_ref()).filter(|_| !own.stopped) {
            return WORDS.get(&self.lang, "guard.lastFailed", &[("error", error)]);
        }
        let mut said = Vec::new();
        if let Some(last) = last.filter(|last| last.error.is_none()) {
            said.push(match last.left_out {
                0 => WORDS.get(&self.lang, "guard.last", &[("when", &when(last.at))]),
                count => WORDS.get(&self.lang, "guard.lastWithout", &[("when", &when(last.at)), ("count", &count)]),
            });
        }
        let place = key(&computer.info.id, &own.place);
        said.push(match find(computers, &place) {
            _ if own.stopped => self.say("guard.noMore"),
            Some((_, here)) if here.available => match own.next {
                next if next <= now() => self.say("guard.nextSoon"),
                next => WORDS.get(&self.lang, "guard.next", &[("when", &when(next))]),
            },
            _ => WORDS.get(&self.lang, "guard.waits", &[("name", &self.name_of(computers, &place, ""))]),
        });
        said.join(" · ")
    }

    /// For the menu of a folder of a place, or of that place.
    pub fn guard_items(&self, computers: &[Computer], place: &str, path: &str) -> Vec<Node> {
        let at = || (place.to_string(), path.to_string());
        let (icon, words) = if guarded(computers, place, path).is_some() { ("tune", "guard.change") } else { ("shield", "guard.menu") };
        let mut items = nodes![self.item(icon, words, "", Act::AskGuard(Some(at())))];
        let (computer, id) = place_of(place);
        if computers.iter().any(|own| own.info.id == computer && guards(&own.state.guarded, id, path).is_some()) {
            items.push(self.item("history", "versions.menu", "", Act::Versions(Some(at()))).into());
        }
        items
    }

    pub fn guarded_items(&self, computers: &[Computer], id: &str) -> Vec<Node> {
        let (computer, target) = place_of(id);
        let Some((on, own)) = of(computers, computer, target).filter(|(on, _)| on.away.is_none()) else { return Vec::new() };
        let place = key(computer, &own.place);
        let here = find(computers, &place).is_some_and(|(_, place)| place.available);
        let change = |what| Act::Change(on.info.id.clone(), own.id.clone(), what);
        let mut items = nodes![self.item("history", "versions.menu", "", Act::VersionsOf(id.into()))];
        if here {
            items.push(self.item("folder_open", "backups.open", "", Act::Folder(place.clone(), own.path.clone())).into());
        }
        items.push(PaperSeparator::default().into());
        if own.stopped {
            if here {
                items.push(self.item("shield", "guard.again", "", Act::AskGuard(Some((place, own.path.clone())))).into());
            }
            let forget = self.item("delete_forever", "backups.forget", "", Act::AskForget(on.info.id.clone(), own.id.clone()));
            items.push(PaperContextMenuItem { danger: true, ..forget }.into());
            return items;
        }
        if here {
            items.push(self.item("backup", "guard.now", "", change(Guarding::Now)).into());
        }
        items.extend(nodes![
            self.item("tune", "guard.change", "", Act::AskGuard(Some((place, own.path.clone())))),
            self.item("remove_moderator", "guard.stop", "", change(Guarding::Stop))
        ]);
        items
    }

    // How a folder is backed up

    pub fn ask_guard(&mut self, computers: &[Computer], place: String, path: String) {
        let (id, own) = place_of(&place);
        let Some(computer) = computers.iter().find(|own| own.info.id == id) else { return };
        let state = &computer.state;
        let was = state.guarded.iter().find(|was| was.place == own && was.path == path);
        let (every_hours, keep) = was.map_or((24, 14), |was| (was.every_hours, was.keep));
        // Somewhere that's still there when this computer breaks, and isn't the disk itself
        let chosen = was.and_then(|was| state.kept_at.get(&was.id)).or_else(|| state.kept_at.get(""));
        let itself = find(computers, &place).map(|(_, place)| place.name).unwrap_or_default();
        let good = |kind: BackupPlaceKind| state.keeps.iter().find(|own| own.here && own.kind == kind && own.name != itself).map(|own| &own.id);
        let first = good(BackupPlaceKind::Disk).or_else(|| good(BackupPlaceKind::Computer)).or_else(|| good(BackupPlaceKind::Service));
        let at = chosen.filter(|chosen| was.is_some() || state.keeps.iter().any(|own| own.id == **chosen && own.here && own.name != itself)).or(first);
        let at = at.or(state.keeps.first().map(|own| &own.id)).cloned().unwrap_or_default();
        self.dialogs.push_front(Dialog::Guard { place, path, every_hours, keep, at });
    }

    pub fn guard_dialog(&self, computers: &[Computer]) -> Option<Node> {
        let Dialog::Guard { place, path, every_hours, keep, at } = self.dialogs.front()? else { return None };
        let computer = computers.iter().find(|own| own.info.id == place_of(place).0)?;
        let own = guarded(computers, place, path);
        let name = self.name_of(computers, place, path);
        let button = |key: &str, variant: PaperButtonVariant, words: &str, act: Act| {
            let disabled = act == Act::Guard && at.is_empty();
            PaperButton { key: key.into(), variant, disabled, on_click: Action::new(act), children: nodes![self.say(words)], ..Default::default() }
        };
        let option = |value: String, icon: &str, words: String| Node::from(PaperSelectMenuItem { value, icon: icon.into(), children: words });
        let select = |key: &str, value: String, act: Act, children: Vec<Node>| PaperSelectMenu {
            key: key.into(),
            value,
            on_value_change: Action::new(act),
            children,
            ..Default::default()
        };
        let keeps = computer.state.keeps.iter().map(|own| {
            let name = match own.kind {
                _ if own.here => own.name.clone(),
                BackupPlaceKind::Service => self.say_of("guard.keptLater", &own.name),
                _ => self.say_of("guard.keptAway", &own.name),
            };
            option(own.id.clone(), &own.icon, name)
        });
        let on_itself = computer.state.keeps.iter().any(|own| own.id == *at && own.kind == BackupPlaceKind::Own);
        let mut counts = KEEPS.to_vec();
        if let Err(place) = counts.binary_search(keep) {
            counts.insert(place, *keep);
        }
        let hours = HOURS.iter().map(|own| option(own.to_string(), "", self.every(*own))).collect();
        let counts = counts.iter().map(|own| option(own.to_string(), "", WORDS.get(&self.lang, "guard.newest", &[("count", own)]))).collect();
        let setting = |words: &str, note: String, control: PaperSelectMenu| {
            Node::from(PaperSettingItem { key: words.into(), title: self.say(words), description: note, children: nodes![control] })
        };
        let settings = vec![
            setting(
                "guard.keptIn",
                if on_itself { self.say("guard.keptHere") } else { String::new() },
                select("kept in", at.clone(), Act::KeptIn, keeps.collect()),
            ),
            setting("guard.howOften", String::new(), select("every", every_hours.to_string(), Act::Every, hours)),
            setting("guard.keep", self.say("guard.keepNote"), select("keep", keep.to_string(), Act::Kept, counts)),
        ];
        let words = own.map_or_else(|| self.say("guard.about"), |own| self.note(computers, computer, own));
        let children = nodes![
            PaperText { preset: PaperTextPreset::Body, children: words, ..Default::default() },
            PaperSettingList { key: "settings".into(), children: settings }
        ];
        let change = |own: &Guarded, what| Act::Change(computer.info.id.clone(), own.id.clone(), what);
        let footer = match own {
            Some(own) => nodes![
                button("stop", PaperButtonVariant::Text, "guard.stop", change(own, Guarding::Stop)),
                button("versions", PaperButtonVariant::Text, "versions.menu", Act::Versions(Some((place.clone(), path.clone())))),
                PaperButton {
                    disabled: computer.state.backing.as_ref().is_some_and(|backing| backing.id == own.id),
                    ..button("now", PaperButtonVariant::Primary, "guard.now", change(own, Guarding::Now))
                }
            ],
            None => nodes![
                button("cancel", PaperButtonVariant::Text, "common.cancel", Act::CloseDialog),
                button("guard", PaperButtonVariant::Primary, "guard.begin", Act::Guard)
            ],
        };
        let title = self.say_of(if own.is_some() { "guard.titleOf" } else { "guard.title" }, &short(&name));
        Some(
            PaperModal { key: "guard".into(), title, size: ModalSize::Medium, on_close: Action::new(Act::CloseDialog), children, footer, ..Default::default() }
                .into(),
        )
    }

    /// Every folder that's backed up, or was.
    pub fn backups(&self, computers: &[Computer]) -> Vec<Node> {
        let item = |computer: &Computer, own: &Guarded| {
            let (id, place) = (key(&computer.info.id, &own.id), key(&computer.info.id, &own.place));
            let failed = !own.stopped && own.last.as_ref().is_some_and(|last| last.error.is_some());
            let backing = computer.state.backing.as_ref().is_some_and(|backing| backing.id == own.id);
            // Where it is, when its name doesn't say
            let mut at = if own.path.is_empty() { Vec::new() } else { vec![self.name_of(computers, &place, "")] };
            at.extend(split(&own.path).0.split('/').filter(|part| !part.is_empty()).map(String::from));
            let is_own = find(computers, &place).is_none_or(|(_, place)| place.kind == Kind::Own);
            let on = (computers.len() > 1 && !is_own).then(|| computer.info.name.clone());
            let note = if computer.away.is_some() { self.say("places.away") } else { self.note(computers, computer, own) };
            let parts = [on, Some(at.join(" › ")), Some(note)].into_iter().flatten().filter(|part| !part.is_empty());
            Node::from(PaperListItem {
                value: id.clone(),
                icon: if own.stopped { "folder" } else { "shield" }.into(),
                loader_status: backing.then_some(LoaderStatus::Indeterminate),
                status: failed.then_some(PaperRole::Danger),
                description: parts.collect::<Vec<_>>().join(" · "),
                disabled: computer.away.is_some(),
                on_click: Action::new(Act::VersionsOf(id.clone())),
                on_context_menu: Action::new(Act::Menu(Menu::Guarded(id))),
                children: self.name_of(computers, &place, &own.path),
                ..Default::default()
            })
        };
        let items: Vec<_> = computers.iter().flat_map(|computer| computer.state.guarded.iter().map(move |own| item(computer, own))).collect();
        let way = PaperBreadcrumbs {
            key: "way".into(),
            label: self.say("files.path"),
            items: vec![Crumb { value: String::new(), label: self.say("backups.title") }],
            ..Default::default()
        };
        let mut children = nodes![PaperFlex { key: "bar".into(), padding: PaperSpacing::Half, ..row(PaperSpacing::Half, nodes![way]) }];
        for (computer, error) in computers.iter().filter_map(|own| Some((own, own.state.unguarded.clone()?))) {
            let title = WORDS.get(&self.lang, "backups.unreadable", &[("computer", &computer.info.name)]);
            children.push(PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![error] }.into());
        }
        children.push(match items.is_empty() {
            true => {
                let own = key(&computers[0].info.id, crate::words::OWN);
                let button = PaperButton {
                    key: "guard drive".into(),
                    variant: PaperButtonVariant::Primary,
                    on_click: Action::new(Act::AskGuard(Some((own.clone(), String::new())))),
                    children: nodes![icon("shield"), self.say_of("guard.menuOf", &short(&self.name_of(computers, &own, "")))],
                    ..Default::default()
                };
                let empty = PaperEmptyState {
                    icon: "shield".into(),
                    title: self.say("backups.empty"),
                    description: self.say("backups.emptyNote"),
                    children: nodes![button],
                };
                PaperFlex { key: "empty".into(), grow: true, justify: Justify::Center, children: nodes![empty], ..Default::default() }.into()
            }
            false => PaperList { key: "guarded".into(), full_width: true, borderless: true, children: items, ..Default::default() }.into(),
        });
        children
    }

    // A folder as it was

    /// Shows the folder of a place as it was, or the one that a file is in.
    pub fn look_back(&mut self, computers: &[Computer], place: &str, path: &str) {
        let (computer, id) = place_of(place);
        let Some(computer) = computers.iter().find(|own| own.info.id == computer) else { return };
        let Some(own) = guards(&computer.state.guarded, id, path) else { return };
        let inside = own.inside(path);
        // What's shown is the folder something is in, with it chosen
        let folder = if place == self.liking.place && path == self.folder() { inside.clone() } else { split(&inside).0.to_string() };
        let chosen = if folder == inside { Vec::new() } else { vec![inside] };
        self.chosen.clone_from(&chosen);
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
        let is = |own: &&Version| Some(key(&own.place, &own.info.id)) == past.at;
        if !versions.all.iter().any(|own| is(&own)) {
            past.at = versions.all.iter().find(|own| !own.info.damaged).map(|own| key(&own.place, &own.info.id));
        }
    }

    /// The backup that's shown, and what it's of.
    pub fn version<'a>(&self, computers: &'a [Computer]) -> Option<(BackupAt, &'a Guarded)> {
        let past = self.past.as_ref()?;
        let (_, own) = of(computers, &past.computer, &past.target)?;
        let (place, id) = place_of(past.at.as_deref()?);
        Some((BackupAt { place: place.into(), target: Some(own.id.clone()), id: id.into() }, own))
    }

    fn past_name(&self, computers: &[Computer]) -> String {
        let past = self.past.as_ref().and_then(|past| of(computers, &past.computer, &past.target));
        past.map(|(computer, own)| self.name_of(computers, &key(&computer.info.id, &own.place), &own.path)).unwrap_or_default()
    }

    pub fn timeline(&self, computers: &[Computer]) -> Node {
        let name = self.past_name(computers);
        let words = if name.is_empty() { self.say("backups.title") } else { self.say_of("versions.now", &short(&name)) };
        let mut children = nodes![
            PaperListItem { value: String::new(), icon: "arrow_back".into(), children: words, ..Default::default() },
            PaperListLabel { children: self.say("versions.title") }
        ];
        let all = self.versions(computers).map(|own| own.all.as_slice()).unwrap_or_default();
        let keeps = self
            .past
            .as_ref()
            .and_then(|past| computers.iter().find(|own| own.info.id == past.computer))
            .map(|own| own.state.keeps.as_slice())
            .unwrap_or_default();
        let many = all.iter().any(|own| own.place != all[0].place);
        children.extend(all.iter().map(|own| {
            let (id, info) = (key(&own.place, &own.info.id), &own.info);
            let place = keeps.iter().find(|place| many && place.id == own.place).map(|place| place.name.clone());
            let what = match info {
                info if info.damaged => self.say("versions.damaged"),
                info if info.added == 0 => self.say("versions.nothingNew"),
                info => WORDS.get(&self.lang, "versions.added", &[("size", &size(&self.lang, info.added))]),
            };
            let by_hand = (!info.damaged && info.label.as_deref() != Some(SCHEDULED)).then(|| self.say("versions.byHand"));
            Node::from(PaperListItem {
                value: id.clone(),
                icon: if info.damaged { "error" } else { "history" }.into(),
                description: [Some(what), by_hand, place].into_iter().flatten().collect::<Vec<_>>().join(" · "),
                disabled: info.damaged,
                on_context_menu: Action::new(Act::Menu(Menu::Version(id))),
                children: when(info.made),
                ..Default::default()
            })
        }));
        PaperList {
            key: "timeline".into(),
            variant: ListVariant::Menu,
            value: self.past.as_ref().and_then(|past| past.at.clone()).unwrap_or_else(|| "none".into()),
            scrollable: true,
            on_value_change: Action::new(Act::At),
            children,
            ..Default::default()
        }
        .into()
    }

    pub fn past(&self, computers: &[Computer]) -> Vec<Node> {
        let middle = |child: Node| {
            nodes![PaperFlex { key: "none".into(), grow: true, justify: Justify::Center, align: Align::Center, children: vec![child], ..Default::default() }]
        };
        let Some(past) = &self.past else { return Vec::new() };
        let Some(computer) = computers.iter().find(|own| own.info.id == past.computer) else { return Vec::new() };
        if let Some(away) = self.away(computer) {
            return away;
        }
        let none =
            |symbol: &str, title: String, note: String| middle(PaperEmptyState { icon: symbol.into(), title, description: note, ..Default::default() }.into());
        let Some(versions) = self.versions(computers) else {
            return middle(PaperLoader { loader_status: LoaderStatus::Indeterminate, label: self.say("versions.reading"), ..Default::default() }.into());
        };
        let name = self.past_name(computers);
        let unread: Vec<_> = versions.unread.iter().map(|(_, why)| why.as_str()).collect();
        let Some((at, own)) = self.version(computers) else {
            return match (unread.is_empty(), computer.state.guarded.iter().find(|own| own.id == past.target)) {
                (false, _) => none("cloud_off", self.say("versions.unread"), unread.join(" ")),
                (true, Some(own)) if !own.stopped => none("history", self.say("versions.none"), self.note(computers, computer, own)),
                _ => none("history", self.say("versions.none"), self.say("versions.noneNote")),
            };
        };
        let list = key(&computer.info.id, &in_past(OLD, &at));
        let folder = &past.folder;
        let mut crumbs = vec![Crumb { value: String::new(), label: name.clone() }];
        let ends = folder.match_indices('/').map(|(end, _)| &folder[..end]).chain([folder.as_str()]).filter(|path| !path.is_empty());
        crumbs.extend(ends.map(|path| Crumb { value: path.into(), label: split(path).1.into() }));
        // It can only go back to a place that's there
        let here = find(computers, &key(&computer.info.id, &own.place)).is_some_and(|(_, place)| place.available);
        let restore = PaperButton {
            key: "restore".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Primary,
            disabled: !here,
            on_click: Action::new(Act::Restore),
            children: nodes![icon("restore"), self.say(if past.chosen.is_empty() { "versions.restoreAll" } else { "versions.restore" })],
            ..Default::default()
        };
        let made = versions.all.iter().find(|own| own.info.id == at.id).map(|own| own.info.made).unwrap_or_default();
        let mut strip = nodes![quiet(WORDS.get(&self.lang, "versions.asOf", &[("when", &when(made))]))];
        if !unread.is_empty() {
            strip.push(quiet(unread.join(" ")).into());
        }
        let menu = |open: Option<&str>, download: &str| {
            let mut items = Vec::new();
            items.extend(open.map(|symbol| self.item(symbol, "files.open", "Enter", Act::Open).into()));
            if here {
                items.push(self.item("restore", "versions.restore", "", Act::Restore).into());
            }
            items.push(self.item("download", download, "", Act::Download).into());
            items
        };
        let view = PaperFileView {
            key: format!("was {}", past.at.as_deref().unwrap_or_default()),
            label: folder.rsplit('/').next().filter(|name| !name.is_empty()).map_or(name, String::from),
            sources: vec![key(&computer.info.id, &in_past(WAS, &at))],
            lists: vec![list],
            folder: folder.clone(),
            mode: self.mode(),
            sort: self.sort(),
            chosen: self.chosen.clone(),
            on_sort: Action::new(Act::Sort),
            on_open: Action::new(Act::Open),
            on_choose: Action::new(Act::Choose),
            on_up: if folder.is_empty() { Action::default() } else { Action::new(Act::Up) },
            file_menu: menu(Some("visibility"), "files.download"),
            folder_menu: menu(Some("folder_open"), "files.downloadZip"),
            several_menu: menu(None, "files.downloadZip"),
            file_tools: self.file_tools(),
            empty: nodes![PaperEmptyState { icon: "history".into(), title: self.say("versions.nothingThen"), ..Default::default() }],
            ..Default::default()
        };
        let padding_x = Some(PaperSpacing::Full);
        let mut children = vec![
            self.bar(crumbs, "", nodes![restore]),
            PaperFlex { key: "as of".into(), padding: PaperSpacing::Half, padding_x, ..row(PaperSpacing::Full, strip) }.into(),
            view.into(),
        ];
        if let Some((_, place)) = find(computers, &key(&computer.info.id, &own.place)) {
            children.extend(self.jobs(computer, &place));
        }
        children
    }
}
