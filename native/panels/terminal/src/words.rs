//! What the Terminals of two computers say to each other. Each tells the others about its own tabs
//! only, and changes them itself when asked to.
use std::collections::BTreeMap;

use paper::ViewMessage;
use serde::{Deserialize, Serialize};

use crate::{
    session::Doing,
    shell::Offered,
    tabs::{Beside, Tab},
};

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[allow(clippy::large_enum_variant, reason = "most of what's sent is the large one")]
pub enum Say {
    /// All of it, at first and whenever something is different.
    State {
        state: State,
    },
    Do {
        ask: u32,
        change: Change,
    },
    /// The answer to the `Do` with this number.
    Did {
        ask: u32,
        error: Option<String>,
    },
    /// A window shows this session. Everything about it is said with this stream's number from
    /// here on, in the words a panel and a window use.
    Watch {
        stream: u32,
        session: String,
        lang: String,
    },
    Unwatch {
        stream: u32,
    },
    #[serde(untagged)]
    Window(ViewMessage),
}

/// One computer's terminals.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    pub tabs: Vec<Tab>,
    /// By session.
    pub live: BTreeMap<String, Live>,
    /// The shells it has, its default first.
    pub offered: Vec<Offered>,
    pub home: String,
    /// Why its tabs can't be read.
    pub unreadable: Option<String>,
}

/// What a session is up to.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Live {
    pub program: String,
    #[serde(flatten)]
    pub doing: Doing,
    pub busy: bool,
    /// How many times its bell rang, and its commands ended.
    pub rang: u32,
    pub ended: u32,
    /// The last of those commands failed.
    pub failed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "to", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    Open {
        id: String,
        label: String,
        shell: Option<String>,
        /// Starts in the folder that this session is in.
        beside: Option<String>,
    },
    Split {
        tab: String,
        /// The second shell's session.
        id: String,
        direction: Beside,
    },
    Rename {
        tab: String,
        name: String,
    },
    Close {
        tab: String,
        part: Part,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    Tab,
    Second,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windows_words_travel_as_they_are() {
        let said = ViewMessage::Drawn { stream: 3, bytes: 9 };
        let text = serde_json::to_string(&Say::Window(said.clone())).unwrap();
        assert_eq!(text, serde_json::to_string(&said).unwrap());
        assert!(matches!(serde_json::from_str(&text).unwrap(), Say::Window(read) if read == said));
        assert!(matches!(serde_json::from_str(r#"{"is":"unwatch","stream":4}"#).unwrap(), Say::Unwatch { stream: 4 }));
    }
}
