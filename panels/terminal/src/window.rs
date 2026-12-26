//! What a window shows of the terminals: its own tab, menu and dialog, and the tree of components.
use std::collections::{HashMap, HashSet};

use paper::{
    everywhere::{self, Away, key},
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS, saved,
    tabs::{Beside, Layout, Session, Tab},
    words::{Part, State},
};

pub type Computer = everywhere::Computer<State, Then>;

/// A tab in the bar.
pub struct Placed<'a> {
    pub key: String,
    pub computer: &'a Computer,
    pub tab: &'a Tab,
}

impl Placed<'_> {
    fn key_of(&self, session: &Session) -> String {
        key(&self.computer.info.id, &session.id)
    }
}

/// Everything a person can do here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// The session is the value.
    Choose,
    Focused(String),
    /// Every session in the list is the value.
    Reorder,
    /// On this computer, or else the one in front, with this shell.
    New(Option<String>, Option<String>),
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
    /// Runs this saved command on the computer in front.
    RunSaved(String),
    ManageSaved,
    RemoveSaved(String),
    /// What's written for the next one.
    NameSaved,
    WriteSaved,
    KeepSaved,
    /// Reads them again, after they couldn't be.
    ReadSaved,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Menu {
    Shells,
    Split,
    Saved,
    Tab(String),
}

pub enum Dialog {
    Rename { tab: String, name: String },
    Close { tab: String, part: Part, commands: Vec<String> },
    Saved(saved::Draft),
}

/// What a tab did while this window showed another.
#[derive(Default)]
pub struct Missed {
    pub ended: Option<LoaderStatus>,
    pub rang: bool,
}

/// What to do in a window once something is done.
#[derive(Clone, Debug, PartialEq)]
pub enum Then {
    Nothing,
    /// Shows this tab.
    Show(String),
    CloseDialog,
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
    pub tab: String,
    /// Where that was in the bar.
    pub place: usize,
    /// The tab to show as soon as it's there.
    pub wants: Option<String>,
    /// It just opened, and gets a tab when there's none at all.
    pub fresh: bool,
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

/// A folder as a prompt shows it, with `~` for the home folder.
fn short_folder(folder: &str, home: &str) -> String {
    match folder.strip_prefix(home).filter(|_| !home.is_empty()) {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => format!("~{rest}"),
        _ => folder.into(),
    }
}

fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

/// What a window's drawn from.
struct Bar<'a> {
    computers: &'a [Computer],
    tabs: &'a [Placed<'a>],
    vertical: bool,
    saved: &'a saved::Shown<'a>,
}

impl Bar<'_> {
    fn several(&self) -> bool {
        self.computers.len() > 1
    }

    /// The icon of a tab says which computer it's on, unless that's this one.
    fn icon<'a>(&self, tab: &'a Placed) -> &'a str {
        if tab.computer.away.is_some() {
            "cloud_off"
        } else if tab.computer.info.id == self.computers[0].info.id {
            "terminal"
        } else {
            &tab.computer.info.icon
        }
    }

    /// Another one looks the same, so its name has to tell.
    fn is_alike(&self, computer: &Computer) -> bool {
        let is = |other: &&Computer| other.info.icon == computer.info.icon;
        computer.info.id != self.computers[0].info.id && self.computers[1..].iter().filter(is).count() > 1
    }
}

impl Window {
    /// The session with the keyboard in the tab with this key.
    pub fn session<'a>(&self, key: &str, tab: &'a Tab) -> &'a Session {
        match &tab.split {
            Some(split) if self.second.contains(key) => &split.session,
            _ => &tab.first,
        }
    }

    pub fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    pub fn title(&self, key: &str, tab: &Tab, state: &State) -> String {
        let program = [&tab.first, self.session(key, tab)].map(|session| state.live.get(&session.id).map_or("", |live| &live.program));
        match (program.into_iter().rfind(|name| !name.is_empty()), tab.named) {
            (None, _) => tab.label.clone(),
            (Some(program), Some(true)) => WORDS.get(&self.lang, "tabs.named", &[("name", &tab.label), ("program", &program)]),
            (Some(program), _) => program.into(),
        }
    }

    pub fn draw(&self, computers: &[Computer], tabs: &[Placed], layout: Layout, saved: &saved::Shown) -> Node {
        let bar = Bar { computers, tabs, vertical: layout == Layout::Vertical, saved };
        let unreadable = &computers[0].state.unreadable;
        let Some(tab) = tabs.iter().find(|tab| tab.key == self.tab) else {
            if let Some(error) = unreadable {
                return self.empty("error", "empty.tabsUnreadable", error.clone(), vec![]);
            }
            let new = PaperButton {
                on_click: Action::new(Act::New(None, None)),
                effect: true,
                children: nodes![icon("add"), self.say("common.newTab")],
                ..Default::default()
            };
            return self.empty("terminal", "empty.noTerminals", self.say("empty.noTerminalsDescription"), nodes![new]);
        };
        let mut children: Vec<Node> = self.notices(&bar, tab);
        children.extend(nodes![self.screens(tab)]);
        children.extend(self.menu(&bar, tab));
        children.extend(self.dialog(&bar, tab));
        let all = PaperTabs {
            key: "all".into(),
            vertical: bar.vertical,
            on_turn: Action::new(Act::ToggleLayout),
            tabs: nodes![self.tabs(&bar)],
            tools: self.tools(&bar, tab),
            children,
        };
        // It's named over the panel, with nothing before it to go back to
        let title = self.title(&tab.key, tab.tab, &tab.computer.state);
        PaperPlaces { key: "place".into(), places: vec![Place { title, on_back: Action::default() }], children: nodes![all] }.into()
    }

    fn empty(&self, symbol: &str, title: &str, description: String, children: Vec<Node>) -> Node {
        let state = PaperEmptyState { icon: symbol.into(), title: self.say(title), description, children };
        PaperFlex { align: Align::Center, justify: Justify::Center, grow: true, children: nodes![state], ..Default::default() }.into()
    }

    /// What's wrong with the computer in front, and with the tabs of any.
    fn notices(&self, bar: &Bar, tab: &Placed) -> Vec<Node> {
        let away = tab.computer.why_not(&self.lang, "Terminal").map(|(title, message)| ("cloud_off", title, message));
        let unreadable = bar.computers.iter().filter_map(|computer| {
            let title = WORDS.get(&self.lang, "notices.tabsUnreadableOn", &[("computer", &computer.info.name)]);
            Some(("error", title, computer.state.unreadable.clone()?))
        });
        let notice = |(icon, title, message): (&str, String, String)| {
            Node::from(PaperQuote { variant: Some(PaperRole::Warning), icon: icon.into(), title, children: nodes![message], ..Default::default() })
        };
        let notices: Vec<Node> = away.into_iter().chain(unreadable).map(notice).collect();
        if notices.is_empty() {
            return notices;
        }
        let all = PaperFlex {
            key: "notices".into(),
            direction: FlexDirection::Column,
            gap: PaperSpacing::Half,
            padding_x: Some(PaperSpacing::Half),
            padding_y: Some(PaperSpacing::Half),
            children: notices,
            ..Default::default()
        };
        nodes![all]
    }

    fn tabs(&self, bar: &Bar) -> PaperList {
        let mut children = Vec::new();
        let mut value = String::new();
        for placed in bar.tabs {
            let (tab, state) = (placed.tab, &placed.computer.state);
            let shown = placed.key == self.tab;
            if shown {
                value = placed.key_of(self.session(&placed.key, tab));
            }
            let missed = self.missed.get(&placed.key);
            let busy = !shown && tab.sessions().any(|session| state.live.get(&session.id).is_some_and(|live| live.busy));
            let title = self.title(&placed.key, tab, state);
            let computer = &placed.computer.info.name;
            let hint = |session: &Session, title: &str| {
                let folder = session.cwd.as_deref().map(|folder| short_folder(folder, &state.home)).unwrap_or_default();
                [title, if bar.several() { computer } else { "" }, &folder].into_iter().filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
            };
            let named = match bar.is_alike(placed.computer) {
                true => WORDS.get(&self.lang, "tabs.onComputer", &[("computer", computer), ("title", &title)]),
                false => title.clone(),
            };
            children.push(Node::from(PaperListItem {
                value: placed.key.clone(),
                front: nodes![icon(if missed.is_some_and(|missed| missed.rang) { "notifications_active" } else { bar.icon(placed) })],
                loader_status: if busy { Some(LoaderStatus::Indeterminate) } else { missed.and_then(|missed| missed.ended) },
                title: hint(&tab.first, if bar.vertical { "" } else { &title }),
                on_closed: Action::new(Act::Close(placed.key.clone(), Part::Tab)),
                on_context_menu: Action::new(Act::Menu(Menu::Tab(placed.key.clone()))),
                children: short(&named),
                ..Default::default()
            }));
            if let Some(split) = &tab.split {
                let program = state.live.get(&split.session.id).map(|live| live.program.as_str()).filter(|name| !name.is_empty());
                children.push(Node::from(PaperListItem {
                    value: placed.key_of(&split.session),
                    icon: "subdirectory_arrow_right".into(),
                    title: hint(&split.session, ""),
                    on_closed: Action::new(Act::Close(placed.key.clone(), Part::Second)),
                    on_context_menu: Action::new(Act::Menu(Menu::Tab(placed.key.clone()))),
                    children: short(program.unwrap_or(&tab.label)),
                    ..Default::default()
                }));
            }
        }
        PaperList {
            key: "tabs".into(),
            value,
            scrollable: true,
            flex: true,
            on_value_change: Action::new(Act::Choose),
            on_reorder: Action::new(Act::Reorder),
            children,
            ..Default::default()
        }
    }

    fn tools(&self, bar: &Bar, placed: &Placed) -> Vec<Node> {
        let away = placed.computer.away.is_some();
        let tool = |key: &str, symbol: &str, title: &str, disabled: bool, act: Act| {
            Node::from(PaperButton {
                // A split is for a computer's screen: a phone can only close one
                wide: key == "split" && placed.tab.split.is_none(),
                key: key.into(),
                size: ControlSize::Tiny,
                icon: true,
                title: self.say(title),
                disabled,
                on_click: Action::new(act),
                children: nodes![icon(symbol)],
                ..Default::default()
            })
        };
        let mut children = vec![tool("new", "add", "common.newTab", false, Act::New(None, None))];
        if bar.several() {
            children.push(tool("shells", "expand_more", "toolbar.newTabOnComputer", false, Act::Menu(Menu::Shells)));
        } else if placed.computer.state.offered.len() > 1 {
            children.push(tool("shells", "expand_more", "toolbar.newTabWithShell", false, Act::Menu(Menu::Shells)));
        }
        children.push(match placed.tab.split {
            Some(_) => tool("split", "close_fullscreen", "common.closeSplit", away, Act::Close(placed.key.clone(), Part::Second)),
            None => tool("split", "vertical_split", "toolbar.split", away, Act::Menu(Menu::Split)),
        });
        children.push(tool("saved", "bookmarks", "common.savedCommands", false, Act::Menu(Menu::Saved)));
        children
    }

    fn screens(&self, placed: &Placed) -> PaperFlex {
        let tab = placed.tab;
        let screen = |session: &Session| {
            Node::from(PaperTerminal {
                key: placed.key_of(session),
                stream: placed.computer.stream(&session.id),
                confirm_paste: placed.computer.state.live.get(&session.id).is_some_and(|live| live.doing.at_prompt),
                focused: self.session(&placed.key, tab) == session,
                on_focus: Action::new(Act::Focused(placed.key_of(session))),
                menu: self.split_items(placed),
            })
        };
        let mut children = vec![screen(&tab.first)];
        let mut direction = FlexDirection::Row;
        if let Some(split) = &tab.split {
            if split.direction == Beside::Down {
                direction = FlexDirection::Column;
            }
            children.push(screen(&split.session));
        }
        PaperFlex { key: format!("screens {}", placed.key), direction, grow: true, panes: true, children, ..Default::default() }
    }

    fn split_items(&self, tab: &Placed) -> Vec<Node> {
        let disabled = tab.computer.away.is_some();
        let item = |symbol: &str, words: &str, act: Act| -> Node {
            let (icon, on_click, wide) = (symbol.into(), Action::new(act), tab.tab.split.is_none());
            PaperContextMenuItem { icon, disabled, wide, on_click, children: self.say(words), ..Default::default() }.into()
        };
        match tab.tab.split {
            Some(_) => vec![item("close_fullscreen", "common.closeSplit", Act::Close(tab.key.clone(), Part::Second))],
            None => vec![
                item("splitscreen_right", "menus.splitRight", Act::Split(tab.key.clone(), Beside::Right)),
                item("splitscreen_bottom", "menus.splitDown", Act::Split(tab.key.clone(), Beside::Down)),
            ],
        }
    }

    pub fn item(&self, symbol: &str, words: &str, disabled: bool, act: Act) -> Node {
        PaperContextMenuItem { icon: symbol.into(), disabled, on_click: Action::new(act), children: self.say(words), ..Default::default() }.into()
    }

    fn menu(&self, bar: &Bar, front: &Placed) -> Option<Node> {
        let (target, children) = match self.menu.as_ref()? {
            Menu::Split => ("split", self.split_items(front)),
            Menu::Saved => ("saved", self.saved_items(bar.saved, front.computer, bar.several())),
            Menu::Tab(id) => {
                let tab = bar.tabs.iter().find(|tab| tab.key == *id)?;
                let away = tab.computer.away.is_some();
                let mut children = vec![self.item("edit", "common.renameTab", away, Act::Rename(id.clone()))];
                children.extend(self.split_items(tab));
                children.push(Node::from(PaperContextMenuItem {
                    icon: "close".into(),
                    danger: true,
                    disabled: away,
                    on_click: Action::new(Act::Close(id.clone(), Part::Tab)),
                    children: self.say("common.closeTab"),
                    ..Default::default()
                }));
                ("", children)
            }
            Menu::Shells => {
                let mut children = Vec::new();
                if bar.several() {
                    children.extend(nodes![PaperContextMenuHeader { children: self.say("menus.newTabOn") }]);
                    children.extend(bar.computers.iter().map(|computer| self.computer_item(computer)));
                }
                let there = &front.computer;
                // A computer's own row opens its default shell
                let shells = there.state.offered.iter().enumerate().skip(usize::from(bar.several()));
                if there.away.is_none() && shells.len() > 0 {
                    let title = match bar.several() {
                        true => WORDS.get(&self.lang, "menus.onComputerWith", &[("computer", &there.info.name)]),
                        false => self.say("menus.newTabWith"),
                    };
                    children.extend(nodes![PaperContextMenuHeader { children: title }]);
                    children.extend(shells.map(|(place, shell)| {
                        Node::from(PaperContextMenuItem {
                            icon: "terminal".into(),
                            description: shell.path.clone(),
                            keybind: if place == 0 { self.say("menus.defaultShell") } else { String::new() },
                            on_click: Action::new(Act::New(Some(there.info.id.clone()), Some(shell.path.clone()))),
                            children: shell.name.clone(),
                            ..Default::default()
                        })
                    }));
                }
                ("shells", children)
            }
        };
        Some(PaperContextMenu { key: "menu".into(), target: target.into(), on_close: Action::new(Act::CloseMenu), children, ..Default::default() }.into())
    }

    /// Opens a tab on a computer, or says why it can't take one.
    fn computer_item(&self, computer: &Computer) -> Node {
        let note = match &computer.away {
            None => computer.state.offered.first().map(|shell| shell.name.clone()).unwrap_or_default(),
            Some(Away::Connecting) => self.say("computerStatus.connecting"),
            Some(Away::Lost(Loss::NoPanel)) => self.say("computerStatus.missing"),
            Some(Away::Lost(Loss::Away { why: Trouble::OtherVersion })) => self.say("computerStatus.outdated"),
            Some(Away::Lost(Loss::Away { .. })) => self.say("computerStatus.off"),
            Some(Away::Lost(_)) => self.say("computerStatus.notAnswering"),
        };
        PaperContextMenuItem {
            icon: computer.info.icon.clone(),
            keybind: note,
            disabled: computer.away.is_some(),
            on_click: Action::new(Act::New(Some(computer.info.id.clone()), None)),
            children: computer.info.name.clone(),
            ..Default::default()
        }
        .into()
    }

    fn dialog(&self, bar: &Bar, front: &Placed) -> Option<Node> {
        let button = |variant, words: &str, disabled, act| {
            // Closing is what Enter does, once it's asked
            let auto_focus = variant == PaperButtonVariant::Danger;
            Node::from(PaperButton { variant, disabled, auto_focus, on_click: Action::new(act), children: nodes![self.say(words)], ..Default::default() })
        };
        let cancel = button(PaperButtonVariant::Text, "common.cancel", false, Act::CloseDialog);
        let mut size = ModalSize::Small;
        let (title, children, footer) = match self.dialog.as_ref()? {
            Dialog::Saved(draft) => {
                size = ModalSize::Medium;
                let (children, footer) = self.saved_dialog(bar.saved, front.computer, bar.several(), draft);
                (self.say("common.savedCommands"), children, footer)
            }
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
                let save = button(PaperButtonVariant::default(), "common.save", name.trim().is_empty(), Act::RenameSave);
                (self.say("common.renameTab"), nodes![input], vec![cancel, save])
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
                let mut children = nodes![PaperText { preset: PaperTextPreset::Body, children: format!("{still} {}", self.say(what)), ..Default::default() }];
                children.extend(commands.iter().map(|line| Node::from(PaperCode { children: line.clone(), ..Default::default() })));
                let children = nodes![PaperFlex { gap: PaperSpacing::Half, children, ..Default::default() }];
                (title, children, vec![cancel, button(PaperButtonVariant::Danger, close, false, Act::CloseSure)])
            }
        };
        let modal = PaperModal { key: "dialog".into(), title, size, on_close: Action::new(Act::CloseDialog), children, footer, ..Default::default() };
        Some(modal.into())
    }
}
