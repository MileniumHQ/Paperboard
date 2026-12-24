//! What a window shows of a server's backups, and of making a server from one.
use std::collections::BTreeMap;

use paper::{
    backups::{Routine, Version, Versions, kept_at},
    everywhere::key,
    lang::{size, when},
    *,
};

use crate::{
    WORDS,
    list::Schedule,
    server::ROUTINE,
    window::{Act, Computer, Dialog, Page, Window, find, icon, row},
    words::{Backing, BackingStep, Look, Place, Seen, Server, To},
};

/// How often and how many, until someone chooses.
const OFTEN: (u32, u32) = (24, 7);

/// The servers that there are backups of, each with the last one first.
fn servers(all: &[Version]) -> BTreeMap<&str, Vec<&Version>> {
    let mut found: BTreeMap<_, Vec<_>> = BTreeMap::new();
    for own in all.iter().filter(|own| !own.info.damaged) {
        if let Some(target) = &own.info.target {
            found.entry(target.as_str()).or_default().push(own);
        }
    }
    found
}

impl Window {
    /// Where a server's backups go, and whether that still has to be said.
    fn place_of(computer: &Computer, server: &Server) -> (String, Place) {
        let state = &computer.state;
        let at = kept_at(&state.keeps, &state.kept_at, &server.id, |_| true).to_string();
        let chosen = state.kept_at.contains_key(&server.id) || state.kept_at.contains_key("");
        (at.clone(), (!chosen && !at.is_empty()).then_some(at))
    }

    pub fn looks_at_backups(&self, server: &Server) -> Look {
        Look::Backups { server: server.id.clone(), lang: self.lang.clone() }
    }

    /// What changing how a server is backed up comes down to. `how` gets how many hours are between two, and how many
    /// are kept.
    pub fn routine(&self, computers: &[Computer], server: &str, how: impl FnOnce((u32, u32)) -> Option<(u32, u32)>) -> Option<To> {
        let (computer, server) = find(computers, server)?;
        let now = server.schedule.as_ref().map_or(OFTEN, |own| (own.every_hours, own.keep));
        Some(To::Routine { on: how(now), place: Self::place_of(computer, server).1 })
    }

    pub fn back_up_now(&self, computers: &[Computer], server: &str) -> Option<To> {
        let (computer, server) = find(computers, server)?;
        Some(To::BackUp { place: Self::place_of(computer, server).1 })
    }

    /// How a backup goes that's made, or put back.
    pub fn backing(&self, id: &str, server: &Server, away: bool) -> Option<Node> {
        let Backing { step, percent, world } = server.backing.as_ref()?;
        let words = match step {
            BackingStep::Uploading if world.is_empty() => "files.going",
            BackingStep::Uploading => "worlds.going.uploading",
            BackingStep::Unpacking => "worlds.going.unpacking",
            _ if !world.is_empty() => "worlds.going.packing",
            BackingStep::Waiting => "backups.going.waiting",
            BackingStep::Pausing => "backups.going.pausing",
            BackingStep::Copying => "backups.going.copying",
            BackingStep::Saving => "backups.going.saving",
            BackingStep::Loading => "backups.going.loading",
            BackingStep::Stopping => "backups.going.stopping",
            BackingStep::Replacing => "backups.going.replacing",
        };
        let cancel = PaperButton {
            key: "cancel backup".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Text,
            disabled: away || *step == BackingStep::Replacing,
            on_click: Action::new(Act::Do(id.into(), To::StopBackup)),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        };
        let top = PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::Half, nodes![WORDS.get(&self.lang, words, &[("name", world)]), cancel]) };
        let bar = PaperProgress { value: percent.map(f32::from), variant: None };
        Some(PaperCard { key: "backing".into(), gap: PaperSpacing::Half, children: nodes![top, bar], ..Default::default() }.into())
    }

    /// When the next one is made.
    fn next(&self, computer: &Computer, own: &Schedule, at: &str) -> String {
        if own.waiting.is_some() {
            let place = computer.state.keeps.iter().find(|own| own.id == at).map(|own| own.name.clone()).unwrap_or_default();
            return WORDS.get(&self.lang, "backups.waits", &[("place", &place)]);
        }
        WORDS.get(&self.lang, "backups.next", &[("when", &when(own.next.as_millisecond().max(0) as u64))])
    }

    fn failed(&self, own: &Schedule) -> Option<Node> {
        let last = own.last.as_ref().filter(|last| !last.ok)?;
        let title = WORDS.get(&self.lang, "backups.lastFailed", &[("when", &when(last.at.as_millisecond().max(0) as u64))]);
        let children = last.message.iter().map(|why| why.as_str().into()).collect();
        Some(PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children }.into())
    }

    pub fn backups_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let away = computer.away.is_some();
        let (at, _) = Self::place_of(computer, server);
        let now = PaperButton {
            key: "back up".into(),
            disabled: away || server.backing.is_some() || at.is_empty(),
            on_click: Action::new(Act::BackUp(id.into())),
            children: nodes![icon("backup"), self.say("backups.now")],
            ..Default::default()
        };
        let mut children = nodes![PaperPageHeader { icon: "backup".into(), title: self.say("backups.title"), children: nodes![now], ..Default::default() }];
        children.extend(self.away(computer));
        children.extend(self.backing(id, server, away));
        let schedule = server.schedule.as_ref();
        children.extend(schedule.and_then(|own| self.failed(own)));
        let (every_hours, keep) = schedule.map_or(OFTEN, |own| (own.every_hours, own.keep));
        let own = Routine { places: &computer.state.keeps, at: &at, every_hours, keep };
        let toggle = PaperToggle {
            key: "routine".into(),
            checked: schedule.is_some(),
            disabled: away || at.is_empty(),
            title: self.say("backups.routine"),
            on_change: Action::new(Act::Routine(id.into())),
        };
        let mut settings = vec![own.where_to(&self.lang, Action::new(Act::KeptIn(id.into())))];
        settings.extend(nodes![PaperSettingItem {
            key: "routine".into(),
            title: self.say("backups.routine"),
            description: schedule.map_or_else(|| self.say("backups.aboutRoutine"), |own| self.next(computer, own, &at)),
            children: nodes![toggle]
        }]);
        if schedule.is_some() {
            settings.push(own.how_often(&self.lang, Action::new(Act::Every(id.into()))));
            settings.push(own.how_many(&self.lang, Action::new(Act::Keep(id.into()))));
        }
        children.extend(nodes![PaperSettingList { key: "settings".into(), children: settings }]);
        children.extend(self.saved(id, computer, server));
        PaperPage { key: "backups".into(), children, ..Default::default() }.into()
    }

    fn unread(&self, computer: &Computer, versions: &Versions) -> Vec<Node> {
        let name = |id: &str| computer.state.keeps.iter().find(|own| own.id == id).map(|own| own.name.clone()).unwrap_or_default();
        let unread = versions.unread.iter().map(|(place, why)| {
            let title = WORDS.get(&self.lang, "backups.unread", &[("place", &name(place))]);
            PaperQuote { icon: "cloud_off".into(), title, children: nodes![why.as_str()], ..Default::default() }.into()
        });
        unread.collect()
    }

    fn looking(&self) -> Node {
        PaperLoader { loader_status: LoaderStatus::Indeterminate, label: self.say("backups.looking"), ..Default::default() }.into()
    }

    fn saved(&self, id: &str, computer: &Computer, server: &Server) -> Vec<Node> {
        let Some(Seen::Backups(versions)) = computer.seen(&self.looks_at_backups(server)) else {
            return if computer.away.is_some() { Vec::new() } else { vec![self.looking()] };
        };
        let mut children = self.unread(computer, versions);
        if versions.all.is_empty() {
            // What it's doing about that is above
            let none = PaperEmptyState { icon: "backup".into(), title: self.say("backups.none"), ..Default::default() };
            children.extend(server.backing.is_none().then(|| none.into()));
            return children;
        }
        children.extend(nodes![PaperSectionHeader { icon: "history".into(), title: self.say("backups.saved"), ..Default::default() }]);
        let many = versions.all.iter().any(|own| own.place != versions.all[0].place);
        let disabled = computer.away.is_some() || server.backing.is_some();
        let item = |own: &Version| {
            let info = &own.info;
            let place = computer.state.keeps.iter().find(|place| many && place.id == own.place).map(|place| place.name.clone());
            let what = match info.damaged {
                true => self.say("backups.damaged"),
                false if info.added == info.size => size(&self.lang, info.size),
                false if info.added == 0 => WORDS.get(&self.lang, "backups.sizeNothingNew", &[("size", &size(&self.lang, info.size))]),
                false => WORDS.get(&self.lang, "backups.sizeNew", &[("size", &size(&self.lang, info.size)), ("added", &size(&self.lang, info.added))]),
            };
            let by_hand = (!info.damaged && info.label.as_deref() != Some(ROUTINE)).then(|| self.say("backups.byHand"));
            let ask = |restore| Action::new(Act::Ask(Dialog::Backup { server: id.into(), at: own.at(), made: info.made, restore }));
            let restore = PaperButton {
                key: "restore".into(),
                size: ControlSize::Small,
                variant: PaperButtonVariant::Outline,
                disabled: disabled || info.damaged,
                on_click: ask(true),
                children: nodes![self.say("backups.restore")],
                ..Default::default()
            };
            let remove = PaperButton {
                key: "remove".into(),
                size: ControlSize::Small,
                variant: PaperButtonVariant::Text,
                icon: true,
                disabled,
                title: self.say("backups.remove"),
                on_click: ask(false),
                children: nodes![icon("delete")],
                ..Default::default()
            };
            Node::from(PaperListItem {
                value: key(&own.place, &info.id),
                icon: if info.damaged { "error" } else { "history" }.into(),
                description: [Some(what), by_hand, place].into_iter().flatten().collect::<Vec<_>>().join(" · "),
                children: when(info.made),
                actions: nodes![restore, remove],
                ..Default::default()
            })
        };
        children.extend(nodes![PaperList {
            key: "saved".into(),
            full_width: true,
            standalone: true,
            children: versions.all.iter().map(item).collect(),
            ..Default::default()
        }]);
        children
    }

    // A server from a backup

    pub fn looks_for_servers(&self) -> (String, Look) {
        (self.draft.computer.clone(), Look::AllBackups { lang: self.lang.clone() })
    }

    /// All backups that the computer which is chosen can reach.
    fn found<'a>(&self, computers: &'a [Computer]) -> Option<(&'a Computer, &'a Versions)> {
        let (computer, look) = self.looks_for_servers();
        let computer = computers.iter().find(|own| own.info.id == computer)?;
        if let Some(Seen::Backups(versions)) = computer.seen(&look) { Some((computer, versions)) } else { None }
    }

    /// Which one a server would be made from: the last of whichever server is chosen, or another one of that.
    pub fn chosen_backup<'a>(&self, computers: &'a [Computer]) -> Option<&'a Version> {
        let all = servers(&self.found(computers)?.1.all).remove(self.draft.of.as_str())?;
        all.iter().find(|own| key(&own.place, &own.info.id) == self.draft.backup).or(all.first()).copied()
    }

    /// The server that was backed up last is the one it's to be like, until someone chooses.
    pub fn choose_last_backup(&mut self, computers: &[Computer]) {
        if self.page != Page::FromBackup || self.chosen_backup(computers).is_some() {
            return;
        }
        let Some((_, versions)) = self.found(computers) else { return };
        let last = servers(&versions.all).into_iter().max_by_key(|(_, all)| all[0].info.made);
        if let Some(of) = last.map(|(of, _)| of.to_string()) {
            self.choose_backed_up(computers, of);
        }
    }

    /// Chooses the server that a new one is to be like.
    pub fn choose_backed_up(&mut self, computers: &[Computer], of: String) {
        (self.draft.of, self.draft.backup) = (of, String::new());
        self.draft.name = self.chosen_backup(computers).and_then(|own| own.info.name.clone()).unwrap_or_default();
    }

    pub fn adopting(&self, computers: &[Computer]) -> Node {
        let title = PaperText { preset: PaperTextPreset::Title, children: self.say("fromBackup.title"), ..Default::default() };
        let mut children = nodes![row(PaperSpacing::Half, nodes![self.back(), title])];
        children.extend(self.computers(computers));
        let away = computers.iter().find(|own| own.info.id == self.draft.computer).and_then(|own| self.away(own));
        let is_away = away.is_some();
        children.extend(away);
        let Some((computer, versions)) = self.found(computers) else {
            children.extend((!is_away).then(|| self.looking()));
            return PaperPage { key: "from backup".into(), children, ..Default::default() }.into();
        };
        children.extend(self.unread(computer, versions));
        let all = servers(&versions.all);
        if all.is_empty() {
            children.extend(nodes![PaperEmptyState {
                icon: "backup".into(),
                title: self.say("fromBackup.none"),
                description: self.say("fromBackup.aboutNone"),
                ..Default::default()
            }]);
            return PaperPage { key: "from backup".into(), children, ..Default::default() }.into();
        }
        let mut servers: Vec<_> = all.iter().collect();
        servers.sort_by_key(|(_, all)| std::cmp::Reverse(all[0].info.made));
        let items = servers.into_iter().map(|(target, all)| {
            let info = &all[0].info;
            let computer = info.computer.clone().filter(|_| computers.len() > 1 || info.computer.as_ref() != Some(&computer.info.name));
            PaperSelectorItem {
                value: target.to_string(),
                icon: nodes![icon("dns")],
                description: [computer, Some(when(info.made))].into_iter().flatten().collect::<Vec<_>>().join(" · "),
                children: info.name.clone().unwrap_or_else(|| target.to_string()),
                ..Default::default()
            }
            .into()
        });
        let of = PaperSelector {
            key: "server".into(),
            direction: Direction::Vertical,
            value: self.draft.of.clone(),
            on_value_change: Action::new(Act::Of),
            children: items.collect(),
        };
        children.extend(nodes![self.field("fromBackup.server", of)]);
        let chosen = self.chosen_backup(computers);
        if let (Some(chosen), Some(all)) = (chosen, all.get(self.draft.of.as_str())) {
            let name = |place: &str| computer.state.keeps.iter().find(|own| own.id == place).map(|own| own.name.clone()).unwrap_or_default();
            let item = |own: &&Version| {
                let words = [when(own.info.made), size(&self.lang, own.info.size), name(&own.place)].join(" · ");
                PaperSelectMenuItem { value: key(&own.place, &own.info.id), children: words, ..Default::default() }.into()
            };
            children.extend(nodes![
                PaperSelectMenu {
                    key: "backup".into(),
                    label: self.say("fromBackup.backup"),
                    value: key(&chosen.place, &chosen.info.id),
                    full_width: true,
                    on_value_change: Action::new(Act::Which),
                    children: all.iter().map(item).collect(),
                    ..Default::default()
                },
                self.name_input()
            ]);
        }
        let button = PaperButton {
            key: "adopt".into(),
            disabled: is_away || chosen.is_none() || self.draft.name.trim().is_empty(),
            on_click: Action::new(Act::Adopt),
            children: nodes![self.say("backups.restore")],
            ..Default::default()
        };
        children.extend(nodes![PaperFlex { justify: Justify::End, ..row(PaperSpacing::Half, nodes![button]) }]);
        PaperPage { key: "from backup".into(), children, ..Default::default() }.into()
    }
}
