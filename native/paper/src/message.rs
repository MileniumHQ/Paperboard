//! What's said over a connection, as JSON.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Action, Node};

pub const PROTOCOL: u32 = 1;

/// Between a program and the daemon.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Control {
    /// First thing an app says.
    HelloApp {
        protocol: u32,
    },
    /// First thing a panel says, with the one-time token it was started with.
    HelloPanel {
        protocol: u32,
        token: String,
    },
    /// The daemon's answer to an app. The view IDs it makes start at `views`.
    Welcome {
        computer: String,
        version: String,
        views: u64,
    },
    Panels {
        panels: Vec<PanelInfo>,
    },
    /// From an app: shows a panel. On to the panel, without its ID.
    OpenView {
        view: u64,
        #[serde(default)]
        panel: String,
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
    Refused {
        why: String,
    },
}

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
#[expect(clippy::large_enum_variant, reason = "most of what's sent is the large one")]
#[serde(tag = "is", rename_all = "camelCase")]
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
