//! What's said over a connection, as JSON.
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Action, Node};

pub const PROTOCOL: u32 = 1;

/// Between a program and the daemon.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Control {
    /// First thing an app says.
    HelloApp {
        protocol: u32,
        /// What an app that isn't on the daemon's own socket proves itself with.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        pass: String,
        /// The `key` of a connection that broke, to go on with its views. Each is shown again as
        /// it is now.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        again: String,
    },
    /// First thing a panel says, with the one-time token it was started with.
    HelloPanel {
        protocol: u32,
        token: String,
    },
    /// First thing another computer of the group says.
    HelloComputer {
        protocol: u32,
        /// What it signs in with here.
        token: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        again: String,
    },
    /// The daemon's answer, also to a panel. The view IDs it makes start at `views`: the same number as
    /// before when it goes on with its views.
    Welcome {
        computer: String,
        version: String,
        views: u64,
        key: String,
    },
    /// Answered with a `Pong`, so that a connection that died without a word is noticed.
    Ping,
    Pong,
    /// From an app on the daemon's own socket: where a browser opens this computer.
    AskPage,
    /// The answer. The address holds the pass, so it's only for the person who asked.
    Page {
        address: String,
    },
    Panels {
        panels: Vec<PanelInfo>,
    },
    /// From an app: shows a panel. On to the panel, without its ID.
    ///
    /// From a panel: opens itself on another computer, to talk with. Such a view carries JSON and
    /// streams of the panel's own making.
    OpenView {
        view: u64,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        panel: String,
        /// The other computer. To the panel there: the one it's from.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        computer: String,
        /// The language the window is in, as a BCP 47 tag.
        #[serde(default)]
        lang: String,
    },
    CloseView {
        view: u64,
    },
    /// From an app: what a panel's icon looks like.
    AskIcon {
        panel: String,
    },
    /// The answer: a PNG picture in base64.
    Icon {
        panel: String,
        data: String,
    },
    /// The panel behind a view stopped, so the view has nothing to show.
    ViewLost {
        view: u64,
        why: String,
    },
    /// To panels and apps, at first and whenever it changes: this computer, and the others that act
    /// as one with it.
    Computers {
        own: ComputerInfo,
        others: Vec<ComputerInfo>,
    },
    /// To whoever may change the group, at first and whenever it changes: how adding a computer goes.
    Pairing {
        code: Option<ShownCode>,
        adding: Option<Adding>,
    },
    /// Those that change the group. They're answered by `Computers` and `Pairing` as it is then.
    ShowCode,
    HideCode,
    /// Adds the computer at this address, which shows this code.
    AddComputer {
        address: String,
        code: String,
    },
    /// The answer to `Adding::Confirm`.
    ConfirmAdd,
    /// Stops adding, or has seen how it went.
    EndAdd,
    RemoveComputer {
        id: String,
    },
    RenameComputer {
        id: String,
        name: String,
    },
    /// The answer when changing the group didn't work.
    GroupTrouble {
        why: Trouble,
    },
    /// The daemon says nothing more on this connection.
    Refused {
        reason: Refusal,
        why: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Refusal {
    /// The two have versions that can't talk.
    Version,
    /// The pass isn't good, or not anymore.
    Pass,
    Mistake,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerInfo {
    /// The same on every computer.
    pub id: String,
    pub name: String,
    /// A Material Symbol.
    pub icon: String,
    /// Whether it answered last time, or why not.
    pub online: bool,
    pub trouble: Option<Trouble>,
}

/// A code that another computer can be added with, by typing it there.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownCode {
    pub digits: String,
    /// Where the other computer finds this one.
    pub address: String,
    /// Milliseconds since 1970.
    pub until: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Adding {
    Asking {
        address: String,
    },
    /// It has these others, which would be added too.
    Confirm {
        name: String,
        also: Vec<String>,
    },
    /// `one_way` when it can't reach this computer.
    Added {
        name: String,
        one_way: bool,
    },
    Failed {
        why: Trouble,
    },
}

/// Why something with another computer didn't work.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Trouble {
    /// Nobody answered.
    Unreachable {
        detail: String,
    },
    WrongCode {
        wait: u32,
    },
    /// The next try has to wait this many seconds.
    Wait {
        seconds: u32,
    },
    TooManyGuesses,
    /// The other computer shows no code.
    NoCode,
    /// The address isn't one.
    NoAddress,
    /// It's this very computer.
    Itself,
    /// It runs a version that this one can't talk to.
    OtherVersion,
    /// The other one hasn't heard of this one yet.
    NotHeardOf,
    /// One of the two was removed meanwhile.
    Interrupted,
    /// The shared list is too long to hand over.
    TooLarge,
    /// In the words of the other computer, or of the system.
    Said {
        text: String,
    },
}

impl fmt::Display for Trouble {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable { detail } => write!(f, "It can't be reached: {detail}"),
            Self::WrongCode { wait } => write!(f, "That code isn't right. Wait {wait} seconds before the next try."),
            Self::Wait { seconds } => write!(f, "Wait {seconds} seconds before the next try."),
            Self::TooManyGuesses => write!(f, "Too many wrong codes. Show a new one."),
            Self::NoCode => write!(f, "That computer shows no code, or not anymore."),
            Self::NoAddress => write!(f, "That isn't an address."),
            Self::Itself => write!(f, "A computer can't be paired with itself."),
            Self::OtherVersion => write!(f, "The two computers have versions of Paperboard that can't talk. Update both."),
            Self::NotHeardOf => write!(f, "It hasn't heard of this computer yet."),
            Self::Interrupted => write!(f, "One of the two computers was removed meanwhile. Pair them again."),
            Self::TooLarge => write!(f, "The list of computers is too long to hand over."),
            Self::Said { text } => write!(f, "{text}"),
        }
    }
}

impl std::error::Error for Trouble {}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PanelInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    /// Names the picture an `AskIcon` gets, so that one already here isn't sent again.
    pub icon: String,
}

/// Between a panel and the window showing its view.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[allow(clippy::large_enum_variant, reason = "most of what's sent is the large one")]
pub enum ViewMessage {
    /// Panel to window: the whole view as it is now.
    Show { root: Node },
    /// Panel to window: a passing note.
    Toast {
        title: String,
        #[serde(default)]
        message: String,
        #[serde(default)]
        variant: ToastVariant,
    },
    /// Panel to window: puts text on the clipboard.
    Copy { text: String },
    /// Panel to window: the size a terminal prints at from here on. `past` output is only shown:
    /// it rings no bell, and what it asks the terminal gets no answer. It starts the terminal
    /// anew, unless what came before was past too.
    Screen {
        stream: u32,
        cols: u16,
        rows: u16,
        #[serde(default)]
        past: bool,
    },
    /// Window to panel: a component was used. `on` is its handler prop, `value` what it was given.
    Act {
        on: Action,
        #[serde(default)]
        value: Value,
    },
    /// Window to panel: a terminal is in view, with room for this much.
    Resize { stream: u32, cols: u16, rows: u16 },
    /// Window to panel: this much more of a stream was drawn, so more can be sent.
    Drawn { stream: u32, bytes: u64 },
    /// Window to panel: a terminal's own answer to what its program asked it.
    Answer { stream: u32, text: String },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToastVariant {
    #[default]
    Info,
    Success,
    Warning,
    Danger,
}
