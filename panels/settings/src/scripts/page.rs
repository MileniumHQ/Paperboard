//! The page with every computer's scripts: what each does, how it's doing and who made it.
use paper::{
    everywhere::{self, Away, key, place_of},
    *,
};
use serde::{Deserialize, Serialize};

use super::{
    NAME, icon as icons,
    saved::{self, Script},
    words::{Change, Shown, State, Status},
};
use crate::{Window, icon};

pub type Computer = everywhere::Computer<State, Then>;

const AGENTS: &str = "https://paperboard.dev/docs/paperboard/ai-agents/";

/// Everything a person can do here. Scripts go by their `key`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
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
    Icon,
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
    /// The dialog that wanted it closes.
    Close,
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
#[derive(Clone, Default)]
pub struct Draft {
    pub title: String,
    pub icon: String,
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
        Self::Add { draft: Draft { title, icon: icons::DEFAULT.into(), computer: computer.into(), ..Default::default() }, file, code, waits: false }
    }

    pub fn of(script: String, about: &Script) -> Self {
        let Script { title, icon, description, made_by, .. } = about.clone();
        let draft = Draft { title, icon, description, made_by, computer: String::new() };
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

/// What's open over the page.
#[derive(Default)]
pub struct Place {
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

fn act(act: Act) -> Action {
    Action::new(crate::Act::Scripts(act))
}

impl Place {
    pub fn write(&mut self, write: impl FnOnce(&mut Draft)) {
        if let Some(Dialog::Add { draft, .. } | Dialog::Describe { draft, .. }) = &mut self.dialog {
            write(draft);
        }
    }

    pub fn close_dialog(&mut self) {
        // What was asked can't be taken back
        self.dialog.take_if(|own| !*own.waits());
    }

    /// What the dialog wants done: where, what, the key of what's said when that fails.
    pub fn wanted(&mut self) -> Option<(String, Change, &'static str)> {
        let dialog = self.dialog.as_mut()?;
        if *dialog.waits() {
            return None;
        }
        let wanted = match dialog {
            Dialog::Add { draft, .. } | Dialog::Describe { draft, .. } if draft.title.trim().is_empty() => return None,
            Dialog::Add { draft, file, code, .. } => {
                let about = Script {
                    title: draft.title.clone(),
                    icon: draft.icon.clone(),
                    description: draft.description.clone(),
                    made_by: draft.made_by.clone(),
                    file: file.clone(),
                    ..Default::default()
                };
                (draft.computer.clone(), Change::Add { about, code: code.clone() }, "scripts.failed.add")
            }
            Dialog::Describe { script, draft, .. } => {
                let (computer, id) = place_of(script);
                let Draft { title, icon, description, made_by, .. } = draft.clone();
                (computer.into(), Change::Describe { id: id.into(), title, icon, description, made_by }, "scripts.failed.save")
            }
            Dialog::Delete { script, .. } => {
                let (computer, id) = place_of(script);
                (computer.into(), Change::Delete { id: id.into() }, "scripts.failed.delete")
            }
        };
        *dialog.waits() = true;
        Some(wanted)
    }

    pub fn done(&mut self, then: &Then) {
        if matches!(then, Then::Close) {
            self.dialog = None;
        }
    }

    /// It wasn't done, and the window was told why.
    pub fn undone(&mut self, then: &Then) {
        if matches!(then, Then::Close)
            && let Some(dialog) = &mut self.dialog
        {
            *dialog.waits() = false;
        }
    }

    /// Closes what's about a script that isn't there anymore.
    pub fn settle(&mut self, computers: &[Computer]) {
        let gone = |script: &str| find(computers, script).is_none();
        self.menu.take_if(|own| gone(own));
        self.dialog.take_if(|own| own.script().is_some_and(gone));
    }
}

/// Every computer's scripts under each other.
pub fn list(window: &Window, computers: &[Computer]) -> Vec<Node> {
    let several = computers.len() > 1;
    let rows: Vec<Node> = computers.iter().flat_map(|own| own.state.scripts.iter().map(move |script| row(window, own, script, several))).collect();
    let notes: Vec<Node> = computers.iter().flat_map(|own| notes(window, own, several)).collect();
    let asking = computers.iter().any(|own| matches!(own.away, Some(Away::Connecting)));
    let add = PaperButton {
        key: "add".into(),
        size: ControlSize::Small,
        variant: PaperButtonVariant::Primary,
        busy: window.scripts.reads,
        picks: Some(FileKind::File),
        on_click: act(Act::Pick),
        children: nodes![icon("add"), window.say("scripts.add")],
        ..Default::default()
    };
    if rows.is_empty() && notes.is_empty() && !asking {
        let connect = PaperButton {
            key: "agents".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Text,
            href: AGENTS.into(),
            children: nodes![icon("open_in_new"), window.say("scripts.connect")],
            ..Default::default()
        };
        return nodes![PaperEmptyState {
            icon: "code".into(),
            title: window.say("scripts.emptyTitle"),
            description: window.say("scripts.emptyDescription"),
            children: nodes![PaperFlex {
                direction: FlexDirection::Row,
                align: Align::Center,
                justify: Justify::Center,
                gap: PaperSpacing::Half,
                wrap: true,
                children: nodes![add, connect],
                ..Default::default()
            }],
        }];
    }
    let mut children = nodes![PaperSectionHeader { title: window.say("scripts.title"), children: nodes![add], ..Default::default() }];
    children.extend(notes);
    if !rows.is_empty() {
        let between = PaperSeparator { flush: true, ..Default::default() };
        let mut all = Vec::new();
        for row in rows {
            if !all.is_empty() {
                all.push(between.clone().into());
            }
            all.push(row);
        }
        let surface = CardSurface::Frontest;
        children.push(PaperCard { key: "scripts".into(), surface, padding: Some(PaperSpacing::None), children: all, ..Default::default() }.into());
    }
    children
}

/// Why some of a computer's can't be shown.
fn notes(window: &Window, computer: &Computer, several: bool) -> Vec<Node> {
    let lost = computer.state.lost.iter().map(|own| {
        let title = match own.folder.as_str() {
            "" => window.say("scripts.unreadable"),
            folder => window.say_with("scripts.unreadableFolder", &[("folder", &folder)]),
        };
        let error = if several { format!("{}: {}", computer.info.name, own.why) } else { own.why.clone() };
        PaperError { title, error, ..Default::default() }.into()
    });
    let mut all: Vec<Node> = lost.collect();
    if let Some(Away::Lost(why)) = &computer.away
        && !matches!(why, Loss::NoPanel)
        && let Some((title, message)) = computer.why_not(&window.lang, NAME)
    {
        all.push(PaperQuote { icon: "cloud_off".into(), title, children: nodes![message], ..Default::default() }.into());
    }
    all
}

/// How it's doing: the color and the key of the words for that.
fn status(computer: &Computer, script: &Shown) -> (PaperColor, &'static str) {
    match (&computer.away, script.status) {
        (Some(Away::Lost(_)), _) => (PaperColor::TextSubtle, "away"),
        (_, Status::Off) => (PaperColor::TextSubtle, "off"),
        (_, Status::Starting) => (PaperColor::Warning, "starting"),
        (_, Status::Running) => (PaperColor::Success, "running"),
        (_, Status::Stopping) => (PaperColor::Warning, "stopping"),
        (_, Status::Done) if script.trouble.is_none() => (PaperColor::TextSubtle, "done"),
        (_, Status::Waiting | Status::Done) => (PaperColor::Danger, "failing"),
    }
}

fn row(window: &Window, computer: &Computer, script: &Shown, several: bool) -> Node {
    let id = key(&computer.info.id, &script.id);
    let away = computer.away.is_some();
    let symbol = PaperAvatar {
        size: AvatarSize::Large,
        shape: AvatarShape::Square,
        fallback_icon: script.about.icon.clone(),
        accent: Some(PaperRole::Primary),
        ..Default::default()
    };
    let (color, words) = status(computer, script);
    let beside = |gap, children| PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap, children, ..Default::default() };
    let text = |color, children| PaperText { size: Some(2), color: Some(color), break_word: true, children, ..Default::default() };
    let title = PaperText { preset: PaperTextPreset::Label, break_word: true, children: script.about.title.clone(), ..Default::default() };
    let status = beside(
        PaperSpacing::Half,
        nodes![
            PaperSwatch { color, size: AvatarSize::Small, ..Default::default() },
            PaperText { weight: Some(600), ..text(PaperColor::Text, window.say(&format!("scripts.status.{words}"))) }
        ],
    );
    let name = PaperFlex { grow: true, gap: PaperSpacing::Onefourth, children: nodes![title, status], ..Default::default() };
    let by = Some(&script.about.made_by).filter(|own| !own.is_empty()).map(|own| window.say_with("scripts.script.madeBy", &[("name", own)]));
    let on = several.then(|| window.say_with("scripts.script.on", &[("computer", &computer.info.name)]));
    let origin = by.into_iter().chain(on).collect::<Vec<_>>().join(" · ");
    let lines = [(PaperColor::Text, script.about.description.clone()), (PaperColor::TextSubtle, origin)];
    let mut about: Vec<Node> = lines.into_iter().filter(|(_, own)| !own.is_empty()).map(|(color, own)| text(color, own).into()).collect();
    if let Some(trouble) = script.trouble.as_ref().filter(|_| !away && script.status != Status::Running) {
        let why = trouble.problem().say(&window.lang);
        let why = if script.status == Status::Waiting { format!("{why} {}", window.say("scripts.script.again")) } else { why };
        about.push(PaperText { preset: PaperTextPreset::Error, size: Some(2), break_word: true, children: why, ..Default::default() }.into());
    }
    let controls = nodes![
        PaperToggle {
            key: format!("on {id}"),
            checked: script.about.on,
            disabled: away,
            title: window.say(if script.about.on { "scripts.script.turnOff" } else { "scripts.script.turnOn" }),
            on_change: act(Act::Turn(id.clone())),
        },
        PaperButton {
            key: format!("more {id}"),
            variant: PaperButtonVariant::Text,
            icon: true,
            title: window.say("scripts.script.more"),
            disabled: away,
            on_click: act(Act::Menu(id.clone())),
            children: nodes![icon("more_vert")],
            ..Default::default()
        }
    ];
    let mut children = nodes![beside(PaperSpacing::Full, nodes![symbol, name, beside(PaperSpacing::Onefourth, controls)])];
    if !about.is_empty() {
        children.push(PaperFlex { gap: PaperSpacing::Onefourth, children: about, ..Default::default() }.into());
    }
    PaperFlex { key: id, padding: PaperSpacing::Sixfourths, gap: PaperSpacing::Threefourths, children, ..Default::default() }.into()
}

pub fn menu(window: &Window, computers: &[Computer]) -> Option<Node> {
    let id = window.scripts.menu.as_ref()?;
    let (computer, script) = find(computers, id)?;
    let disabled = computer.away.is_some();
    let item = |symbol: &str, words: &str, on: Act| PaperContextMenuItem {
        icon: symbol.into(),
        disabled,
        on_click: act(on),
        children: window.say(words),
        ..Default::default()
    };
    let mut children = Vec::new();
    if script.about.on {
        children.push(item("restart_alt", "scripts.script.restart", Act::Restart(id.clone())).into());
    }
    children.extend(nodes![
        item("edit", "scripts.script.describe", Act::Describe(id.clone())),
        PaperSeparator::default(),
        PaperContextMenuItem { danger: true, ..item("delete", "scripts.script.delete", Act::AskDelete(id.clone())) }
    ]);
    let target = format!("more {id}");
    Some(PaperContextMenu { key: "script menu".into(), target, placement: MenuPlacement::BelowRight, on_close: act(Act::CloseMenu), children }.into())
}

pub fn dialog(window: &Window, computers: &[Computer]) -> Option<Node> {
    let dialog = window.scripts.dialog.as_ref()?;
    let input = |words: &str, placeholder: &str, value: &str, longest: usize, on: Act| PaperInput {
        key: words.into(),
        label: window.say(words),
        placeholder: window.say(placeholder),
        value: value.into(),
        full_width: true,
        max_length: Some(longest as u32),
        on_input: act(on),
        ..Default::default()
    };
    let fields = |draft: &Draft| {
        nodes![
            PaperInput { auto_focus: true, ..input("scripts.edit.title", "scripts.edit.titleHint", &draft.title, saved::TITLE, Act::Title) },
            PaperInput {
                key: "icon".into(),
                r#type: InputType::Symbol,
                label: window.say("scripts.edit.icon"),
                value: draft.icon.clone(),
                full_width: true,
                on_change: act(Act::Icon),
                ..Default::default()
            },
            PaperInput {
                rows: Some(3),
                ..input("scripts.edit.description", "scripts.edit.descriptionHint", &draft.description, saved::WORDS, Act::Description)
            },
            input("scripts.edit.madeBy", "scripts.edit.madeByHint", &draft.made_by, saved::WORDS, Act::MadeBy)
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
                        label: window.say("scripts.edit.runsOn"),
                        value: draft.computer.clone(),
                        full_width: true,
                        on_value_change: act(Act::RunsOn),
                        children: computers.iter().map(item).collect(),
                        ..Default::default()
                    }
                    .into(),
                );
            }
            let notice = PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "gpp_maybe".into(),
                title: window.say("scripts.edit.noticeTitle"),
                children: nodes![window.say("scripts.edit.notice")],
                ..Default::default()
            };
            children.push(notice.into());
            let title = window.say_with("scripts.edit.addTitle", &[("file", file)]);
            (title, children, PaperButtonVariant::Primary, "scripts.edit.add", !draft.title.trim().is_empty(), *waits)
        }
        Dialog::Describe { script, draft, waits } => {
            let title = window.say_with("scripts.edit.describeTitle", &[("title", &named(script))]);
            (title, fields(draft), PaperButtonVariant::Primary, "scripts.edit.save", !draft.title.trim().is_empty(), *waits)
        }
        Dialog::Delete { script, waits } => {
            let title = window.say_with("scripts.delete.title", &[("title", &named(script))]);
            let children = nodes![PaperText { children: window.say("scripts.delete.body"), ..Default::default() }];
            (title, children, PaperButtonVariant::Danger, "scripts.delete.sure", true, *waits)
        }
    };
    let is_small = matches!(dialog, Dialog::Delete { .. });
    let footer = nodes![
        PaperButton {
            key: "cancel".into(),
            variant: PaperButtonVariant::Text,
            disabled: waits,
            on_click: act(Act::CloseDialog),
            children: nodes![window.say("cancel")],
            ..Default::default()
        },
        PaperButton {
            key: "do".into(),
            variant,
            disabled: !can,
            busy: waits,
            on_click: act(Act::Do),
            children: nodes![window.say(does)],
            ..Default::default()
        }
    ];
    Some(
        PaperModal {
            key: "script dialog".into(),
            title,
            size: if is_small { ModalSize::Small } else { ModalSize::default() },
            on_close: act(Act::CloseDialog),
            children: nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }],
            footer,
            ..Default::default()
        }
        .into(),
    )
}
