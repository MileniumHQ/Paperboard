//! What a window shows: every computer's scripts, or one with what it printed.
use std::collections::HashMap;

use paper::{
    console,
    everywhere::{self, Away, key, place_of},
    lang::date_only,
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    NAME, WORDS, language,
    saved::{self, Script},
    words::{Change, Shown, State, Status},
};

pub type Computer = everywhere::Computer<State, Then>;

const AGENTS: &str = "https://paperboard.dev/docs/paperboard/ai-agents/";

/// Everything a person can do here. Scripts go by their `key`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    Open(String),
    Home,
    /// Whether it's on is the value.
    Turn(String),
    Restart(String),
    Menu(String),
    CloseMenu,
    Describe(String),
    AskDelete(String),
    /// The `FilesOffered` are.
    Pick,
    // What's written in the dialog
    Title,
    Description,
    MadeBy,
    RunsOn,
    CloseDialog,
    /// What the dialog is about.
    Do,
}

/// What a window does once something it asked for is done.
pub enum Then {
    Nothing,
    /// A new one is on this computer.
    Added(String),
    Described,
    Deleted,
}

/// A file that someone chose, or why it can't be one.
pub struct Read {
    pub view: u64,
    /// The window's name for it, which isn't needed anymore.
    pub offer: String,
    pub name: String,
    pub code: Result<String, String>,
}

/// What someone writes about a script.
#[derive(Default)]
pub struct Draft {
    pub title: String,
    pub description: String,
    pub made_by: String,
    /// The ID of the one that a new script is for.
    pub computer: String,
}

pub enum Dialog {
    Add { draft: Draft, file: String, code: String, waits: bool },
    Describe { script: String, draft: Draft, waits: bool },
    Delete { script: String, waits: bool },
}

impl Dialog {
    pub fn new(computer: &str, file: String, code: String) -> Self {
        // "greet-players.ts" is probably about that
        let name = file.rsplit_once('.').map_or(file.as_str(), |(name, _)| name).replace(['-', '_'], " ");
        let mut letters = name.chars();
        let title = letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default();
        Self::Add { draft: Draft { title, computer: computer.into(), ..Default::default() }, file, code, waits: false }
    }

    pub fn of(script: String, about: &Script) -> Self {
        let draft = Draft { title: about.title.clone(), description: about.description.clone(), made_by: about.made_by.clone(), computer: String::new() };
        Self::Describe { script, draft, waits: false }
    }

    fn waits(&mut self) -> &mut bool {
        match self {
            Self::Add { waits, .. } | Self::Describe { waits, .. } | Self::Delete { waits, .. } => waits,
        }
    }

    /// The one that it's about, which can go meanwhile.
    fn script(&self) -> Option<&str> {
        match self {
            Self::Add { .. } => None,
            Self::Describe { script, .. } | Self::Delete { script, .. } => Some(script),
        }
    }
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
    /// The one that's shown by itself.
    pub open: Option<String>,
    pub menu: Option<String>,
    pub dialog: Option<Dialog>,
    /// A file is on its way here.
    pub reads: bool,
}

pub fn find<'a>(computers: &'a [Computer], script: &str) -> Option<(&'a Computer, &'a Shown)> {
    let (computer, id) = place_of(script);
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    Some((computer, computer.state.scripts.iter().find(|own| own.id == id)?))
}

fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

fn hint(children: String) -> PaperText {
    PaperText { preset: PaperTextPreset::Hint, break_word: true, children, ..Default::default() }
}

fn row(gap: PaperSpacing, children: Vec<Node>) -> PaperFlex {
    PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap, children, ..Default::default() }
}

impl Window {
    pub fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    pub fn write(&mut self, write: impl FnOnce(&mut Draft)) {
        if let Some(Dialog::Add { draft, .. } | Dialog::Describe { draft, .. }) = &mut self.dialog {
            write(draft);
        }
    }

    pub fn close_dialog(&mut self) {
        // What was asked can't be taken back
        self.dialog.take_if(|own| !*own.waits());
    }

    /// What the dialog wants done: where, what, the key of what's said when that fails, and what's next.
    pub fn wanted(&mut self) -> Option<(String, Change, &'static str, Then)> {
        let dialog = self.dialog.as_mut()?;
        if *dialog.waits() {
            return None;
        }
        let wanted = match dialog {
            Dialog::Add { draft, .. } | Dialog::Describe { draft, .. } if draft.title.trim().is_empty() => return None,
            Dialog::Add { draft, file, code, .. } => {
                let about = Script {
                    title: draft.title.clone(),
                    description: draft.description.clone(),
                    made_by: draft.made_by.clone(),
                    file: file.clone(),
                    ..Default::default()
                };
                (draft.computer.clone(), Change::Add { about, code: code.clone() }, "failed.add", Then::Added(draft.computer.clone()))
            }
            Dialog::Describe { script, draft, .. } => {
                let (computer, id) = place_of(script);
                let (title, description, made_by) = (draft.title.clone(), draft.description.clone(), draft.made_by.clone());
                (computer.into(), Change::Describe { id: id.into(), title, description, made_by }, "failed.save", Then::Described)
            }
            Dialog::Delete { script, .. } => {
                let (computer, id) = place_of(script);
                (computer.into(), Change::Delete { id: id.into() }, "failed.delete", Then::Deleted)
            }
        };
        *dialog.waits() = true;
        Some(wanted)
    }

    pub fn done(&mut self, then: &Then, said: &Value) {
        match then {
            Then::Nothing => {}
            Then::Added(computer) => (self.dialog, self.open) = (None, said.as_str().map(|id| key(computer, id))),
            Then::Described => self.dialog = None,
            Then::Deleted => (self.dialog, self.open) = (None, None),
        }
    }

    /// It wasn't done, and the window was told why.
    pub fn undone(&mut self, then: &Then) {
        if !matches!(then, Then::Nothing)
            && let Some(dialog) = &mut self.dialog
        {
            *dialog.waits() = false;
        }
    }

    pub fn draw(&mut self, computers: &[Computer], logos: &HashMap<&'static str, String>) -> Node {
        // One that was just added on another computer may be heard of a moment later
        let gone = |script: &String| find(computers, script).is_none();
        self.menu.take_if(|own| gone(own));
        self.dialog.take_if(|own| own.script().is_some_and(|own| gone(&own.into())));
        let shown = self.open.as_ref().and_then(|own| find(computers, own));
        let (page, places) = match shown {
            Some((computer, script)) => {
                let place = Place { title: script.about.title.clone(), on_back: Action::new(Act::Home) };
                (self.script(computer, script, computers.len() > 1, logos), vec![place])
            }
            None => (self.home(computers, logos), Vec::new()),
        };
        let mut children = vec![page];
        children.extend(self.menu(computers));
        children.extend(self.dialog(computers));
        PaperPlaces { key: "view".into(), places, children }.into()
    }

    fn home(&self, computers: &[Computer], logos: &HashMap<&'static str, String>) -> Node {
        let several = computers.len() > 1;
        let rows: Vec<Node> = computers.iter().flat_map(|own| own.state.scripts.iter().map(move |script| self.row(own, script, several, logos))).collect();
        let notes: Vec<Node> = computers.iter().flat_map(|own| self.notes(own, several)).collect();
        let asking = computers.iter().any(|own| matches!(own.away, Some(Away::Connecting)));
        let add = |variant| PaperButton {
            key: "add".into(),
            variant,
            busy: self.reads,
            picks: Some(FileKind::File),
            on_click: Action::new(Act::Pick),
            children: nodes![icon("upload_file"), self.say("home.add")],
            ..Default::default()
        };
        if rows.is_empty() && notes.is_empty() && !asking {
            let connect = PaperButton {
                key: "agents".into(),
                variant: PaperButtonVariant::Text,
                href: AGENTS.into(),
                children: nodes![icon("open_in_new"), self.say("home.connect")],
                ..Default::default()
            };
            let empty = PaperEmptyState {
                icon: "code".into(),
                title: self.say("home.emptyTitle"),
                description: self.say("home.emptyDescription"),
                children: nodes![PaperFlex {
                    wrap: true,
                    justify: Justify::Center,
                    ..row(PaperSpacing::Half, nodes![add(PaperButtonVariant::default()), connect])
                }],
            };
            return PaperPage { key: "home".into(), children: nodes![empty], ..Default::default() }.into();
        }
        let mut children = nodes![PaperPageHeader {
            icon: "code".into(),
            title: self.say("home.title"),
            subtitle: self.say("home.subtitle"),
            children: nodes![add(PaperButtonVariant::default())],
            ..Default::default()
        }];
        children.extend(notes);
        if !rows.is_empty() {
            children.push(PaperList { key: "scripts".into(), standalone: true, full_width: true, children: rows, ..Default::default() }.into());
        }
        PaperPage { key: "home".into(), children, ..Default::default() }.into()
    }

    /// Why some of a computer's can't be shown.
    fn notes(&self, computer: &Computer, several: bool) -> Vec<Node> {
        let lost = computer.state.lost.iter().map(|own| {
            let title = match own.folder.as_str() {
                "" => self.say("home.unreadable"),
                folder => WORDS.get(&self.lang, "home.unreadableFolder", &[("folder", &folder)]),
            };
            let error = if several { format!("{}: {}", computer.info.name, own.why) } else { own.why.clone() };
            PaperError { title, error, ..Default::default() }.into()
        });
        let mut all: Vec<Node> = lost.collect();
        if let Some(Away::Lost(why)) = &computer.away
            && !matches!(why, Loss::NoPanel)
            && let Some((title, message)) = computer.why_not(&self.lang, NAME)
        {
            all.push(PaperQuote { icon: "cloud_off".into(), title, children: nodes![message], ..Default::default() }.into());
        }
        all
    }

    fn logo(&self, script: &Shown, size: AvatarSize, logos: &HashMap<&'static str, String>) -> PaperAvatar {
        let language = language::of(&script.about.file);
        PaperAvatar {
            src: language.and_then(|own| logos.get(own.id)).cloned().unwrap_or_default(),
            alt: language.map_or("", |own| own.name).into(),
            size,
            shape: AvatarShape::Sharp,
            fallback_icon: "code".into(),
            ..Default::default()
        }
    }

    /// How it's doing: the color and the key of the words for that.
    fn status(&self, computer: &Computer, script: &Shown) -> (Option<PaperRole>, &'static str) {
        match (&computer.away, script.status) {
            (Some(Away::Lost(_)), _) => (None, "status.away"),
            (_, Status::Off) => (None, "status.off"),
            (_, Status::Starting) => (None, "status.starting"),
            (_, Status::Running) => (Some(PaperRole::Success), "status.running"),
            (_, Status::Stopping) => (None, "status.stopping"),
            (_, Status::Done) if script.trouble.is_none() => (None, "status.done"),
            (_, Status::Waiting | Status::Done) => (Some(PaperRole::Danger), "status.failing"),
        }
    }

    /// "Made by Claude Opus 5.6 · Claude Code", and where it is when there are several computers.
    fn origin(&self, computer: &Computer, script: &Shown, several: bool) -> String {
        let by = Some(&script.about.made_by).filter(|own| !own.is_empty()).map(|own| WORDS.get(&self.lang, "script.madeBy", &[("name", own)]));
        let on = several.then(|| WORDS.get(&self.lang, "script.on", &[("computer", &computer.info.name)]));
        by.into_iter().chain(on).collect::<Vec<_>>().join(" · ")
    }

    fn controls(&self, computer: &Computer, script: &Shown) -> Vec<Node> {
        let id = key(&computer.info.id, &script.id);
        let away = computer.away.is_some();
        nodes![
            PaperToggle {
                key: format!("on {id}"),
                checked: script.about.on,
                disabled: away,
                title: self.say(if script.about.on { "script.turnOff" } else { "script.turnOn" }),
                on_change: Action::new(Act::Turn(id.clone())),
            },
            PaperButton {
                key: format!("more {id}"),
                variant: PaperButtonVariant::Text,
                icon: true,
                title: self.say("script.more"),
                disabled: away,
                on_click: Action::new(Act::Menu(id)),
                children: nodes![icon("more_vert")],
                ..Default::default()
            }
        ]
    }

    fn row(&self, computer: &Computer, script: &Shown, several: bool, logos: &HashMap<&'static str, String>) -> Node {
        let id = key(&computer.info.id, &script.id);
        let (status, words) = self.status(computer, script);
        let origin = Some(self.origin(computer, script, several)).filter(|own| !own.is_empty());
        PaperListItem {
            front: nodes![self.logo(script, AvatarSize::Medium, logos)],
            status,
            description: [self.say(words)].into_iter().chain(origin).collect::<Vec<_>>().join(" · "),
            more: script.about.description.clone(),
            on_click: Action::new(Act::Open(id.clone())),
            value: id,
            children: script.about.title.clone(),
            actions: self.controls(computer, script),
            ..Default::default()
        }
        .into()
    }

    fn script(&self, computer: &Computer, script: &Shown, several: bool, logos: &HashMap<&'static str, String>) -> Node {
        let text = |size, color, children| PaperText { size: Some(size), color: Some(color), break_word: true, children, ..Default::default() };
        let name = PaperText { weight: Some(700), ..text(6, PaperColor::Text, script.about.title.clone()) };
        let variant = match self.status(computer, script) {
            (Some(PaperRole::Success), _) => PaperBadgeVariant::Success,
            (Some(_), _) => PaperBadgeVariant::Danger,
            (None, _) => PaperBadgeVariant::Monochrome,
        };
        let badge = PaperBadge { variant, children: self.say(self.status(computer, script).1), ..Default::default() };
        let title = PaperFlex { wrap: true, grow: true, ..row(PaperSpacing::Half, nodes![name, badge]) };
        let controls = row(PaperSpacing::Half, self.controls(computer, script));
        let mut words = nodes![row(PaperSpacing::Full, nodes![self.logo(script, AvatarSize::Large, logos), title, controls])];
        if !script.about.description.is_empty() {
            words.push(text(4, PaperColor::Text, script.about.description.clone()).into());
        }
        let language = language::of(&script.about.file).map_or(String::new(), |own| own.name.into());
        let added = (script.about.created > 0).then(|| WORDS.get(&self.lang, "script.added", &[("date", &date_only(script.about.created))]));
        let facts = [self.origin(computer, script, several), language].into_iter().chain(added).filter(|own| !own.is_empty());
        words.push(hint(facts.collect::<Vec<_>>().join(" · ")).into());
        let mut children = nodes![PaperFlex { key: "about".into(), gap: PaperSpacing::Half, children: words, ..Default::default() }];
        if let Some((title, message)) = computer.why_not(&self.lang, NAME) {
            let variant = Some(PaperRole::Warning);
            children.push(PaperQuote { variant, icon: "cloud_off".into(), title, children: nodes![message], ..Default::default() }.into());
        } else if let Some(trouble) = &script.trouble {
            let title = self.say(if script.status == Status::Running { "script.failedBefore" } else { "script.notRunning" });
            let why = trouble.problem().say(&self.lang);
            let error = if script.status == Status::Waiting { format!("{why} {}", self.say("script.again")) } else { why };
            children.push(PaperError { title, error, ..Default::default() }.into());
        }
        let empty = PaperEmptyState {
            icon: "terminal".into(),
            title: self.say(if script.about.on { "script.quietTitle" } else { "script.offTitle" }),
            description: self.say(if script.about.on { "script.quietDescription" } else { "script.offDescription" }),
            ..Default::default()
        };
        let console = PaperConsole {
            key: format!("log {} {}", computer.info.id, script.id),
            file: key(&computer.info.id, &format!("{}/{}", console::FILE, script.id)),
            empty: nodes![empty],
            ..Default::default()
        };
        children
            .push(PaperCard { key: "log".into(), flex: true, min_height: Some(PaperSize::FieldWide), children: nodes![console], ..Default::default() }.into());
        let copy = PaperCopyButton { text: script.folder.clone(), ..Default::default() };
        children.push(PaperFlex { key: "folder".into(), ..row(PaperSpacing::Half, nodes![icon("folder"), hint(script.folder.clone()), copy]) }.into());
        PaperPage { key: format!("script {}", script.id), fill: PageFill::Always, children, ..Default::default() }.into()
    }

    fn menu(&self, computers: &[Computer]) -> Option<Node> {
        let id = self.menu.as_ref()?;
        let (computer, script) = find(computers, id)?;
        let disabled = computer.away.is_some();
        let item = |symbol: &str, words: &str, act: Act| PaperContextMenuItem {
            icon: symbol.into(),
            disabled,
            on_click: Action::new(act),
            children: self.say(words),
            ..Default::default()
        };
        let mut children = Vec::new();
        if script.about.on {
            children.push(item("restart_alt", "script.restart", Act::Restart(id.clone())).into());
        }
        children.extend(nodes![
            item("edit", "script.describe", Act::Describe(id.clone())),
            PaperSeparator::default(),
            PaperContextMenuItem { danger: true, ..item("delete", "script.delete", Act::AskDelete(id.clone())) }
        ]);
        let target = format!("more {id}");
        Some(PaperContextMenu { key: "menu".into(), target, placement: MenuPlacement::BelowRight, on_close: Action::new(Act::CloseMenu), children }.into())
    }

    fn dialog(&self, computers: &[Computer]) -> Option<Node> {
        let dialog = self.dialog.as_ref()?;
        let input = |words: &str, placeholder: &str, value: &str, longest: usize, act: Act| PaperInput {
            key: words.into(),
            label: self.say(words),
            placeholder: self.say(placeholder),
            value: value.into(),
            full_width: true,
            max_length: Some(longest as u32),
            on_input: Action::new(act),
            ..Default::default()
        };
        let fields = |draft: &Draft| {
            nodes![
                PaperInput { auto_focus: true, ..input("edit.title", "edit.titleHint", &draft.title, saved::TITLE, Act::Title) },
                PaperInput { rows: Some(3), ..input("edit.description", "edit.descriptionHint", &draft.description, saved::WORDS, Act::Description) },
                input("edit.madeBy", "edit.madeByHint", &draft.made_by, saved::WORDS, Act::MadeBy)
            ]
        };
        let named = |script: &str| find(computers, script).map(|(_, own)| own.about.title.clone()).unwrap_or_default();
        let (title, children, variant, does, can, waits) = match dialog {
            Dialog::Add { draft, file, waits, .. } => {
                let mut children = fields(draft);
                if computers.len() > 1 {
                    let item = |own: &Computer| {
                        PaperSelectMenuItem {
                            value: own.info.id.clone(),
                            icon: own.info.icon.clone(),
                            disabled: own.away.is_some(),
                            children: own.info.name.clone(),
                            ..Default::default()
                        }
                        .into()
                    };
                    children.push(
                        PaperSelectMenu {
                            key: "runs on".into(),
                            label: self.say("edit.runsOn"),
                            value: draft.computer.clone(),
                            full_width: true,
                            on_value_change: Action::new(Act::RunsOn),
                            children: computers.iter().map(item).collect(),
                            ..Default::default()
                        }
                        .into(),
                    );
                }
                let notice = PaperQuote {
                    variant: Some(PaperRole::Warning),
                    icon: "gpp_maybe".into(),
                    title: self.say("edit.noticeTitle"),
                    children: nodes![self.say("edit.notice")],
                    ..Default::default()
                };
                children.push(notice.into());
                let title = WORDS.get(&self.lang, "edit.addTitle", &[("file", file)]);
                (title, children, PaperButtonVariant::Primary, "edit.add", !draft.title.trim().is_empty(), *waits)
            }
            Dialog::Describe { script, draft, waits } => {
                let title = WORDS.get(&self.lang, "edit.describeTitle", &[("title", &named(script))]);
                (title, fields(draft), PaperButtonVariant::Primary, "edit.save", !draft.title.trim().is_empty(), *waits)
            }
            Dialog::Delete { script, waits } => {
                let title = WORDS.get(&self.lang, "delete.title", &[("title", &named(script))]);
                let children = nodes![PaperText { children: self.say("delete.body"), ..Default::default() }];
                (title, children, PaperButtonVariant::Danger, "delete.sure", true, *waits)
            }
        };
        let is_small = matches!(dialog, Dialog::Delete { .. });
        let footer = nodes![
            PaperButton {
                key: "cancel".into(),
                variant: PaperButtonVariant::Text,
                disabled: waits,
                on_click: Action::new(Act::CloseDialog),
                children: nodes![self.say("edit.cancel")],
                ..Default::default()
            },
            PaperButton {
                key: "do".into(),
                variant,
                disabled: !can,
                busy: waits,
                on_click: Action::new(Act::Do),
                children: nodes![self.say(does)],
                ..Default::default()
            }
        ];
        Some(
            PaperModal {
                key: "dialog".into(),
                title,
                size: if is_small { ModalSize::Small } else { ModalSize::default() },
                on_close: Action::new(Act::CloseDialog),
                children: nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }],
                footer,
                ..Default::default()
            }
            .into(),
        )
    }
}
