//! What a window shows of the terminals: its own tab, menu and dialog, and the tree of components.
use std::collections::{HashMap, HashSet};

use paper::*;
use serde::{Deserialize, Serialize};

use crate::{
    Terminal, WORDS,
    tabs::{Beside, Layout, Session, Tab},
};

/// Everything a person can do here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// The session is the value.
    Choose,
    Focused(String),
    /// Every session in the list is the value.
    Reorder,
    New(Option<String>),
    ToggleLayout,
    Menu(Menu),
    CloseMenu,
    Split(String, Beside),
    Rename(String),
    RenameTyped,
    RenameSave,
    /// Closes the tab, or the second shell in it. Asks first when that stops a command.
    Close(String, Part),
    CloseSure,
    CloseDialog,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Part {
    Tab,
    Second,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Menu {
    Shells,
    Split,
    Tab(String),
}

pub enum Dialog {
    Rename { tab: String, name: String },
    Close { tab: String, part: Part, commands: Vec<String> },
}

/// What a tab did while this window showed another.
#[derive(Default)]
pub struct Missed {
    pub busy: bool,
    pub ended: Option<LoaderStatus>,
    pub rang: bool,
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
    pub tab: String,
    /// The tabs whose second shell has the keyboard.
    pub second: HashSet<String>,
    pub missed: HashMap<String, Missed>,
    pub menu: Option<Menu>,
    pub dialog: Option<Dialog>,
}

/// The longest title of a tab along the top. One down the side is cut by its own width.
const TITLE: usize = 28;

fn short(title: &str) -> String {
    if title.chars().count() <= TITLE {
        return title.into();
    }
    let kept: String = title.chars().take(TITLE - 1).collect();
    format!("{}…", kept.trim_end())
}

fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

impl Window {
    /// The session with the keyboard.
    pub fn session<'a>(&self, tab: &'a Tab) -> &'a Session {
        match &tab.split {
            Some(split) if self.second.contains(tab.id()) => &split.session,
            _ => &tab.first,
        }
    }

    fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    pub fn title(&self, terminal: &Terminal, tab: &Tab) -> String {
        let program = [&tab.first, self.session(tab)].map(|session| terminal.live.get(&session.id).map_or("", |live| &live.program));
        match (program.into_iter().rfind(|name| !name.is_empty()), tab.named) {
            (None, _) => tab.label.clone(),
            (Some(program), Some(true)) => WORDS.get(&self.lang, "tabs.named", &[("name", &tab.label), ("program", &program)]),
            (Some(program), _) => program.into(),
        }
    }

    pub fn draw(&self, terminal: &Terminal) -> Node {
        if let Some(error) = &terminal.unreadable {
            return self.empty("error", "empty.tabsUnreadable", error.clone(), vec![]);
        }
        let Some(tab) = terminal.tabs.get(&self.tab) else {
            let new = PaperButton { on_click: Action::new(Act::New(None)), children: nodes![icon("add"), self.say("common.newTab")], ..Default::default() };
            return self.empty("terminal", "empty.noTerminals", self.say("empty.noTerminalsDescription"), nodes![new]);
        };
        let vertical = terminal.tabs.layout == Layout::Vertical;
        let bar = PaperFlex {
            key: "bar".into(),
            direction: if vertical { FlexDirection::Column } else { FlexDirection::Row },
            align: if vertical { Align::Stretch } else { Align::Center },
            background: Some(PaperBackgroundSurface::SurfaceInset),
            children: nodes![self.tabs(terminal, vertical), self.tools(terminal, tab, vertical)],
            ..Default::default()
        };
        let mut children = nodes![bar];
        if vertical {
            children.extend(nodes![PaperSeparator { direction: SeparatorDirection::Vertical }]);
        }
        children.extend(nodes![self.screens(terminal, tab)]);
        children.extend(self.menu(terminal));
        children.extend(self.dialog());
        PaperFlex { direction: if vertical { FlexDirection::Row } else { FlexDirection::Column }, grow: true, children, ..Default::default() }.into()
    }

    fn empty(&self, symbol: &str, title: &str, description: String, children: Vec<Node>) -> Node {
        let state = PaperEmptyState { icon: symbol.into(), title: self.say(title), description, children };
        PaperFlex { align: Align::Center, justify: Justify::Center, grow: true, children: nodes![state], ..Default::default() }.into()
    }

    fn tabs(&self, terminal: &Terminal, vertical: bool) -> PaperList {
        let mut children = Vec::new();
        for tab in &terminal.tabs.list {
            let missed = self.missed.get(tab.id());
            let title = self.title(terminal, tab);
            let hint = |session: &Session, title: Option<&str>| {
                let folder = session.cwd.as_deref().map(|folder| terminal.shown_folder(folder)).unwrap_or_default();
                title.into_iter().chain([folder.as_str()]).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
            };
            children.push(Node::from(PaperListItem {
                value: tab.id().into(),
                icon: if missed.is_some_and(|missed| missed.rang) { "notifications_active" } else { "terminal" }.into(),
                loader_status: missed.and_then(|missed| if missed.busy { Some(LoaderStatus::Indeterminate) } else { missed.ended }),
                title: hint(&tab.first, (!vertical).then_some(&title)),
                on_closed: Action::new(Act::Close(tab.id().into(), Part::Tab)),
                on_context_menu: Action::new(Act::Menu(Menu::Tab(tab.id().into()))),
                children: if vertical { title } else { short(&title) },
                ..Default::default()
            }));
            if let Some(split) = &tab.split {
                let program = terminal.live.get(&split.session.id).map(|live| live.program.as_str()).filter(|name| !name.is_empty());
                children.push(Node::from(PaperListItem {
                    value: split.session.id.clone(),
                    icon: "subdirectory_arrow_right".into(),
                    title: hint(&split.session, None),
                    on_closed: Action::new(Act::Close(tab.id().into(), Part::Second)),
                    on_context_menu: Action::new(Act::Menu(Menu::Tab(tab.id().into()))),
                    children: short(program.unwrap_or(&tab.label)),
                    ..Default::default()
                }));
            }
        }
        PaperList {
            key: "tabs".into(),
            direction: if vertical { Direction::Vertical } else { Direction::Horizontal },
            value: terminal.tabs.get(&self.tab).map(|tab| self.session(tab).id.clone()).unwrap_or_default(),
            compact: vertical,
            borderless: true,
            scrollable: true,
            flex: true,
            on_value_change: Action::new(Act::Choose),
            on_reorder: Action::new(Act::Reorder),
            children,
            ..Default::default()
        }
    }

    fn tools(&self, terminal: &Terminal, tab: &Tab, vertical: bool) -> PaperFlex {
        let tool = |key: &str, symbol: &str, title: &str, act: Act| {
            Node::from(PaperButton {
                key: key.into(),
                size: ControlSize::Tiny,
                icon: true,
                title: self.say(title),
                on_click: Action::new(act),
                children: nodes![icon(symbol)],
                ..Default::default()
            })
        };
        let mut children = vec![tool("new", "add", "common.newTab", Act::New(None))];
        if terminal.offered.len() > 1 {
            children.push(tool("shells", "expand_more", "toolbar.newTabWithShell", Act::Menu(Menu::Shells)));
        }
        children.push(match tab.split {
            Some(_) => tool("split", "close_fullscreen", "common.closeSplit", Act::Close(tab.id().into(), Part::Second)),
            None => tool("split", "vertical_split", "toolbar.split", Act::Menu(Menu::Split)),
        });
        children.push(match vertical {
            true => tool("layout", "top_panel_open", "toolbar.tabsAlongTop", Act::ToggleLayout),
            false => tool("layout", "side_navigation", "toolbar.tabsDownSide", Act::ToggleLayout),
        });
        PaperFlex {
            key: "tools".into(),
            direction: FlexDirection::Row,
            align: Align::Center,
            gap: PaperSpacing::Half,
            padding_x: Some(PaperSpacing::Half),
            padding_y: vertical.then_some(PaperSpacing::Half),
            children,
            ..Default::default()
        }
    }

    fn screens(&self, terminal: &Terminal, tab: &Tab) -> PaperFlex {
        let screen = |session: &Session| {
            let live = terminal.live.get(&session.id);
            Node::from(PaperTerminal {
                key: session.id.clone(),
                stream: live.map_or(0, |live| live.stream),
                confirm_paste: live.is_some_and(|live| live.doing.at_prompt),
                focused: self.session(tab) == session,
                on_focus: Action::new(Act::Focused(session.id.clone())),
                menu: self.split_items(tab),
            })
        };
        let mut children = vec![screen(&tab.first)];
        let mut direction = FlexDirection::Row;
        if let Some(split) = &tab.split {
            let line = match split.direction {
                Beside::Right => SeparatorDirection::Vertical,
                Beside::Down => SeparatorDirection::Horizontal,
            };
            if split.direction == Beside::Down {
                direction = FlexDirection::Column;
            }
            children.extend(nodes![PaperSeparator { direction: line }]);
            children.push(screen(&split.session));
        }
        PaperFlex { key: format!("screens {}", tab.id()), direction, grow: true, children, ..Default::default() }
    }

    fn split_items(&self, tab: &Tab) -> Vec<Node> {
        let item = |symbol: &str, words: &str, act: Act| self.item(symbol, words, act);
        match tab.split {
            Some(_) => vec![item("close_fullscreen", "common.closeSplit", Act::Close(tab.id().into(), Part::Second))],
            None => vec![
                item("splitscreen_right", "menus.splitRight", Act::Split(tab.id().into(), Beside::Right)),
                item("splitscreen_bottom", "menus.splitDown", Act::Split(tab.id().into(), Beside::Down)),
            ],
        }
    }

    fn item(&self, symbol: &str, words: &str, act: Act) -> Node {
        PaperContextMenuItem { icon: symbol.into(), on_click: Action::new(act), children: self.say(words), ..Default::default() }.into()
    }

    fn menu(&self, terminal: &Terminal) -> Option<Node> {
        let (target, children) = match self.menu.as_ref()? {
            Menu::Split => ("split", self.split_items(terminal.tabs.get(&self.tab)?)),
            Menu::Tab(id) => {
                let mut children = vec![self.item("edit", "common.renameTab", Act::Rename(id.clone()))];
                children.extend(self.split_items(terminal.tabs.get(id)?));
                children.push(Node::from(PaperContextMenuItem {
                    icon: "close".into(),
                    danger: true,
                    on_click: Action::new(Act::Close(id.clone(), Part::Tab)),
                    children: self.say("common.closeTab"),
                    ..Default::default()
                }));
                ("", children)
            }
            Menu::Shells => {
                let mut children = nodes![PaperContextMenuHeader { children: self.say("menus.newTabWith") }];
                children.extend(terminal.offered.iter().enumerate().map(|(place, shell)| {
                    Node::from(PaperContextMenuItem {
                        icon: "terminal".into(),
                        description: shell.path.clone(),
                        keybind: if place == 0 { self.say("menus.defaultShell") } else { String::new() },
                        on_click: Action::new(Act::New(Some(shell.path.clone()))),
                        children: shell.name.clone(),
                        ..Default::default()
                    })
                }));
                ("shells", children)
            }
        };
        Some(PaperContextMenu { key: "menu".into(), target: target.into(), on_close: Action::new(Act::CloseMenu), children }.into())
    }

    fn dialog(&self) -> Option<Node> {
        let button = |variant, words: &str, disabled, act| {
            Node::from(PaperButton { variant, disabled, on_click: Action::new(act), children: nodes![self.say(words)], ..Default::default() })
        };
        let cancel = button(PaperButtonVariant::Text, "common.cancel", false, Act::CloseDialog);
        let (title, children, footer) = match self.dialog.as_ref()? {
            Dialog::Rename { name, .. } => {
                let input = PaperInput {
                    key: "name".into(),
                    value: name.clone(),
                    label: self.say("rename.tabName"),
                    full_width: true,
                    auto_focus: true,
                    on_input: Action::new(Act::RenameTyped),
                    on_submit: Action::new(Act::RenameSave),
                    ..Default::default()
                };
                (self.say("common.renameTab"), nodes![input], button(PaperButtonVariant::default(), "common.save", name.trim().is_empty(), Act::RenameSave))
            }
            Dialog::Close { part, commands, .. } => {
                let count = commands.len();
                let title = match &commands[..] {
                    [one] => WORDS.get(&self.lang, "closeConfirm.stopCommand", &[("command", &short(one))]),
                    _ => WORDS.get(&self.lang, "closeConfirm.stopCommands", &[("count", &count)]),
                };
                let (what, close) = match part {
                    Part::Tab => ("closeConfirm.closesTab", "common.closeTab"),
                    Part::Second => ("closeConfirm.closesSplit", "common.closeSplit"),
                };
                let still = WORDS.get(&self.lang, "closeConfirm.stillRunning", &[("count", &count)]);
                let mut children = nodes![PaperText { children: format!("{still} {}", self.say(what)), ..Default::default() }];
                children.extend(commands.iter().map(|line| Node::from(PaperText { family: TextFamily::Code, children: line.clone(), ..Default::default() })));
                (title, children, button(PaperButtonVariant::Danger, close, false, Act::CloseSure))
            }
        };
        let modal = PaperModal {
            key: "dialog".into(),
            title,
            size: ModalSize::Small,
            on_close: Action::new(Act::CloseDialog),
            children,
            footer: vec![cancel, footer],
            ..Default::default()
        };
        Some(modal.into())
    }
}
