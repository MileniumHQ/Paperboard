//! What a window shows of a server's backups, and of making a server from one.
use std::collections::BTreeMap;

use paper::{
    backups::{Routine, Version, Versions, kept_at},
    everywhere::key,
    lang::{date, size, when},
    *,
};

use crate::{
    WORDS,
    list::Schedule,
    server::ROUTINE,
    window::{Act, Computer, Dialog, Notice, Window, find, icon, row},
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
    pub fn place_of(computer: &Computer, server: &Server) -> (String, Place) {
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
        Some(To::BackUp { place: Self::place_of(computer, server).1, label: None })
    }

    /// How a backup goes that's made, or put back.
    pub fn backing(&self, id: &str, server: &Server, away: bool) -> Option<Node> {
        let Backing { step, percent, world } = server.backing.as_ref()?;
        let words = match step {
            BackingStep::Uploading if world.is_empty() => self.say("files.going"),
            BackingStep::Uploading => WORDS.get(&self.lang, "worlds.going.uploading", &[("name", world)]),
            BackingStep::Unpacking => WORDS.get(&self.lang, "worlds.going.unpacking", &[("name", world)]),
            BackingStep::Making => return None,
            _ if !world.is_empty() => WORDS.get(&self.lang, "worlds.going.packing", &[("name", world)]),
            _ => self.doing(server)?,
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
        let top = PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::Half, nodes![words, cancel]) };
        let bar = PaperProgress { value: percent.map(f32::from), variant: None };
        Some(PaperCard { key: "backing".into(), gap: PaperSpacing::Half, children: nodes![top, bar], ..Default::default() }.into())
    }

    /// What's being done with its files, as the button that began it says.
    fn doing(&self, server: &Server) -> Option<String> {
        let Backing { step, percent, .. } = server.backing.as_ref()?;
        let step = self.say(match step {
            BackingStep::Waiting | BackingStep::Pausing | BackingStep::Halting | BackingStep::Stopping => "backups.steps.preparing",
            BackingStep::Copying => "backups.steps.packing",
            BackingStep::Saving => "backups.steps.saving",
            BackingStep::Loading => "backups.steps.downloading",
            BackingStep::Unpacking => "backups.steps.unpacking",
            BackingStep::Replacing => "backups.steps.restoring",
            BackingStep::Uploading => "files.going",
            // The dialog that it was asked for in waits for it
            BackingStep::Making => return None,
        });
        Some(percent.map_or_else(|| format!("{step}…"), |percent| format!("{step} {percent}%")))
    }

    fn done(&self, notice: &Notice, versions: Option<&Versions>) -> Option<PaperQuote> {
        let (title, message) = match notice {
            Notice::BackedUp => {
                let last = versions.and_then(|own| own.all.first()).map(|own| self.how_big(&own.info)).unwrap_or_default();
                ("backups.backedUp.title", WORDS.get(&self.lang, "backups.backedUp.message", &[("size", &last)]))
            }
            Notice::Restored(made) => ("backups.restored.title", WORDS.get(&self.lang, "backups.restored.message", &[("date", &date(*made))])),
            Notice::Deleted => ("backups.deleted.title", self.say("backups.deleted.message")),
            Notice::KeptAt(place, again) => {
                let words = if *again { "backups.locationChanged" } else { "backups.locationChosen" };
                let message = WORDS.get(&self.lang, &format!("{words}.message"), &[("location", place)]);
                return Some(self.success(self.say(&format!("{words}.title")), message));
            }
            _ => return None,
        };
        Some(self.success(self.say(title), message))
    }

    fn success(&self, title: String, message: String) -> PaperQuote {
        PaperQuote { variant: Some(PaperRole::Success), icon: "check".into(), title, children: nodes![message], ..Default::default() }
    }

    /// All its files, and how much of them earlier ones didn't have.
    fn how_big(&self, info: &BackupInfo) -> String {
        let all = size(&self.lang, info.size);
        if info.added == info.size {
            return all;
        }
        let new = if info.added == 0 { self.say("backups.nothingNew") } else { size(&self.lang, info.added) };
        WORDS.get(&self.lang, "backups.sizeNew", &[("size", &all), ("added", &new)])
    }

    /// When the next one is made, and how the last one went.
    fn times(&self, own: &Schedule, place: &str) -> Node {
        let time = |time: jiff::Timestamp| date(time.as_millisecond().max(0) as u64);
        let next = match own.waiting {
            None => WORDS.get(&self.lang, "backups.next", &[("date", &time(own.next))]),
            Some(_) => WORDS.get(&self.lang, "backups.waits", &[("location", &place)]),
        };
        let line = |color, children| PaperText { size: Some(2), color: Some(color), children, ..Default::default() };
        let mut children = nodes![line(PaperColor::TextSubtle, next)];
        if let Some(last) = &own.last {
            let (at, why) = (time(last.at), last.message.clone().unwrap_or_else(|| self.say("backups.noReason")));
            let (color, words) = if last.ok { (PaperColor::TextSubtle, "backups.last") } else { (PaperColor::DangerInk, "backups.lastFailed") };
            children.extend(nodes![line(color, WORDS.get(&self.lang, words, &[("date", &at), ("reason", &why)]))]);
        }
        PaperFlex { gap: PaperSpacing::Half, padding: PaperSpacing::Full, children, ..Default::default() }.into()
    }

    /// Where its backups go, which someone chooses before the first one.
    pub fn places_dialog(&self, computers: &[Computer], server: &str, at: &str) -> Option<Node> {
        let (computer, _) = find(computers, server)?;
        let own = Routine { places: &computer.state.keeps, at, every_hours: OFTEN.0, keep: OFTEN.1 };
        let (choose, sure, close) = (Action::new(Act::PickPlace), Action::new(Act::KeptIn), Action::new(Act::CloseDialog));
        Some(own.chooser(&self.lang, "Game Server", &computer.info.name, choose, sure, close).into())
    }

    pub fn backups_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let away = computer.away.is_some();
        let (at, unchosen) = Self::place_of(computer, server);
        let place = computer.state.keeps.iter().find(|own| own.id == at);
        let doing = self.doing(server);
        let busy = doing.is_some();
        let now = PaperButton {
            key: "back up".into(),
            disabled: away || busy || at.is_empty(),
            on_click: Action::new(Act::BackUp(id.into())),
            children: nodes![icon(if busy { "progress_activity" } else { "backup" }), doing.unwrap_or_else(|| self.say("backups.now"))],
            ..Default::default()
        };
        let mut children = nodes![PaperPageHeader { icon: "backup".into(), title: self.say("backups.title"), children: nodes![now], ..Default::default() }];
        children.extend(self.away(computer));
        let versions = match computer.seen(&self.looks_at_backups(server)) {
            Some(Seen::Backups(versions)) => Some(versions),
            _ => None,
        };
        children.extend(self.notice.iter().filter_map(|own| self.done(own, versions)).map(Node::from));
        let schedule = server.schedule.as_ref();
        let (every_hours, keep) = schedule.map_or(OFTEN, |own| (own.every_hours, own.keep));
        let own = Routine { places: &computer.state.keeps, at: &at, every_hours, keep };
        let choose = PaperButton {
            key: "where".into(),
            size: ControlSize::Small,
            disabled: away || busy || at.is_empty(),
            on_click: Action::new(Act::Ask(Dialog::KeepAt { server: id.into(), at: at.clone(), then: None })),
            children: nodes![self.say(if unchosen.is_some() { "backups.choose" } else { "backups.change" })],
            ..Default::default()
        };
        let toggle = PaperToggle {
            key: "routine".into(),
            checked: schedule.is_some(),
            disabled: away || at.is_empty(),
            title: self.say("backups.routine"),
            on_change: Action::new(Act::Routine(id.into())),
        };
        let name = place.map(|own| own.name.as_str()).unwrap_or_default();
        let kept_in = match place.filter(|_| unchosen.is_none()) {
            Some(own) if own.at.is_empty() => own.name.clone(),
            Some(own) => WORDS.get(&self.lang, "backups.location", &[("label", &own.name), ("detail", &own.at)]),
            None => self.say("backups.chooseWhere"),
        };
        let mut settings = nodes![
            PaperSettingItem { key: "where".into(), title: self.say("backups.keptIn"), description: kept_in, children: nodes![choose], ..Default::default() },
            PaperSettingItem {
                key: "routine".into(),
                title: self.say("backups.routine"),
                description: self.say(if Self::has_commands(server) { "backups.aboutRoutine" } else { "backups.aboutRoutineStops" }),
                children: nodes![toggle],
                ..Default::default()
            }
        ];
        if let Some(schedule) = schedule {
            settings.push(own.how_often(&self.lang, Action::new(Act::Every(id.into()))));
            settings.push(own.how_many(&self.lang, Action::new(Act::Keep(id.into()))));
            settings.push(self.times(schedule, name));
        }
        children.extend(nodes![PaperSettingList { key: "settings".into(), children: settings }]);
        let count = versions.map(|own| own.all.len() as u32).filter(|count| *count > 0);
        let mut saved = nodes![PaperSectionHeader { icon: "history".into(), title: self.say("backups.saved"), count, ..Default::default() }];
        saved.extend(self.saved(id, computer, server, versions, unchosen.is_some()));
        children.extend(nodes![PaperFlex { key: "saved".into(), gap: PaperSpacing::Half, children: saved, ..Default::default() }]);
        PaperPage { key: "backups".into(), children, ..Default::default() }.into()
    }

    /// Words under the title of a section, in line with it.
    fn under_title(&self, words: String) -> Node {
        let words = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: words, ..Default::default() };
        PaperFlex { padding_x: Some(PaperSpacing::Full), children: nodes![words], ..Default::default() }.into()
    }

    fn unread(&self, computer: &Computer, versions: &Versions) -> Vec<Node> {
        let name = |id: &str| computer.state.keeps.iter().find(|own| own.id == id).map(|own| own.name.clone()).unwrap_or_default();
        let unread = versions.unread.iter().map(|(place, why)| {
            let title = WORDS.get(&self.lang, "backups.unread", &[("place", &name(place))]);
            PaperError { title, error: why.clone(), ..Default::default() }.into()
        });
        unread.collect()
    }

    fn saved(&self, id: &str, computer: &Computer, server: &Server, versions: Option<&Versions>, unchosen: bool) -> Vec<Node> {
        let Some(versions) = versions else {
            return if computer.away.is_some() { Vec::new() } else { vec![self.under_title(self.say("backups.loading"))] };
        };
        let mut children = self.unread(computer, versions);
        if versions.all.is_empty() {
            children.push(self.under_title(self.say(if unchosen { "backups.noneChosen" } else { "backups.none" })));
            return children;
        }
        let many = versions.all.iter().any(|own| own.place != versions.all[0].place);
        let disabled = computer.away.is_some() || server.backing.is_some();
        let item = |own: &Version| {
            let info = &own.info;
            let place = computer.state.keeps.iter().find(|place| many && place.id == own.place).map(|place| place.name.clone());
            let by = self.say(if info.label.as_deref() == Some(ROUTINE) { "backups.byItself" } else { "backups.byHand" });
            let what = if info.damaged { self.say("backups.damaged") } else { self.how_big(info) };
            let ask = |restore| Action::new(Act::Ask(Dialog::Backup { server: id.into(), at: own.at(), made: info.made, restore }));
            let restore = PaperButton {
                key: "restore".into(),
                size: ControlSize::Small,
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
            Node::from(PaperSettingItem {
                key: key(&own.place, &info.id),
                title: date(info.made),
                description: [Some(by), Some(what), place].into_iter().flatten().collect::<Vec<_>>().join(" · "),
                children: nodes![row(PaperSpacing::Half, nodes![restore, remove])],
                ..Default::default()
            })
        };
        children.extend(nodes![PaperSettingList { key: "saved".into(), children: versions.all.iter().map(item).collect() }]);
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

    /// Chooses the server that a new one is to be like.
    pub fn choose_backed_up(&mut self, computers: &[Computer], of: String) {
        (self.draft.of, self.draft.backup) = (of, String::new());
        self.draft.name = self.chosen_backup(computers).and_then(|own| own.info.name.clone()).unwrap_or_default();
    }

    /// The one that the dialog makes is shown once it's there, or can't be.
    pub fn adopted(&mut self, computers: &[Computer]) {
        let id = self.draft.key();
        if self.dialog == Some(Dialog::FromBackup) && find(computers, &id).is_some_and(|(_, server)| server.is_set_up || server.setup.is_some()) {
            self.open(computers, id);
        }
    }

    /// Makes a new server from a backup.
    pub fn backup_dialog(&self, computers: &[Computer]) -> Node {
        let new = find(computers, &self.draft.key()).map(|(_, server)| server);
        let restoring = self.waits || new.is_some();
        let mut children: Vec<Node> = self.computers(computers, restoring).into_iter().collect();
        let away = computers.iter().find(|own| own.info.id == self.draft.computer).and_then(|own| self.away(own));
        let is_away = away.is_some();
        children.extend(away);
        match self.found(computers) {
            Some((computer, versions)) => children.extend(self.to_restore(computers, computer, versions, restoring)),
            None if is_away => {}
            None => {
                let words = self.say("fromBackup.looking");
                children.extend(nodes![PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: words, ..Default::default() }]);
            }
        }
        let words = match new.and_then(|server| self.doing(server)) {
            Some(words) => words,
            None if restoring => self.say("fromBackup.restoring"),
            None => self.say("backups.restore"),
        };
        let cancel = PaperButton {
            variant: PaperButtonVariant::Text,
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say(if restoring { "common.close" } else { "common.cancel" })],
            ..Default::default()
        };
        let sure = PaperButton {
            key: "sure".into(),
            disabled: restoring || is_away || self.chosen_backup(computers).is_none() || self.draft.name.trim().is_empty(),
            on_click: Action::new(Act::Adopt),
            children: nodes![words],
            ..Default::default()
        };
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        Self::modal(self.say("fromBackup.title"), ModalSize::Medium, children, nodes![cancel, sure])
    }

    /// The servers that there are backups of, and which one of those it's to be.
    fn to_restore(&self, computers: &[Computer], computer: &Computer, versions: &Versions, restoring: bool) -> Vec<Node> {
        let mut children = self.unread(computer, versions);
        let all = servers(&versions.all);
        if all.is_empty() {
            if children.is_empty() {
                children.extend(nodes![PaperEmptyState {
                    icon: "backup".into(),
                    title: self.say("fromBackup.none"),
                    description: self.say("fromBackup.aboutNone"),
                    ..Default::default()
                }]);
            }
            return children;
        }
        let mut servers: Vec<_> = all.iter().collect();
        servers.sort_by_key(|(_, all)| std::cmp::Reverse(all[0].info.made));
        let rows = servers.into_iter().map(|(target, all)| {
            let info = &all[0].info;
            let description = [info.computer.clone(), Some(when(info.made))].into_iter().flatten().collect::<Vec<_>>().join(" · ");
            let name = info.name.clone().unwrap_or_else(|| target.to_string());
            PaperListItem { value: target.to_string(), icon: "dns".into(), description, disabled: restoring, children: name, ..Default::default() }.into()
        });
        children.extend(nodes![PaperList {
            key: "server".into(),
            standalone: true,
            value: self.draft.of.clone(),
            on_value_change: Action::new(Act::Of),
            children: rows.collect(),
            ..Default::default()
        }]);
        let (Some(chosen), Some(all)) = (self.chosen_backup(computers), all.get(self.draft.of.as_str())) else { return children };
        let place = |id: &str| computer.state.keeps.iter().find(|own| own.id == id).map(|own| own.name.clone()).unwrap_or_default();
        let item = |own: &&Version| {
            let description = [size(&self.lang, own.info.size), place(&own.place)].join(" · ");
            PaperSelectMenuItem { value: key(&own.place, &own.info.id), description, children: when(own.info.made), ..Default::default() }.into()
        };
        let backup = PaperSelectMenu {
            key: "backup".into(),
            label: self.say("fromBackup.backup"),
            value: key(&chosen.place, &chosen.info.id),
            disabled: restoring,
            full_width: true,
            on_value_change: Action::new(Act::Which),
            children: all.iter().map(item).collect(),
            ..Default::default()
        };
        let note = self.say("fromBackup.note");
        let note = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: note, ..Default::default() };
        children.extend(nodes![backup, PaperInput { on_submit: Action::new(Act::Adopt), ..self.name_input(restoring) }, note]);
        children
    }
}
