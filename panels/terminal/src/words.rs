//! What the Terminals of all computers know of each other's, and ask of each other.
use std::collections::BTreeMap;

use paper::everywhere;
use serde::{Deserialize, Serialize};

use crate::{
    saved::Run,
    session::Doing,
    shell::Offered,
    tabs::{Beside, Tab},
};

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
    /// The last run here of each saved command, or the one that goes on.
    pub runs: BTreeMap<String, Run>,
}

impl everywhere::State for State {
    type Look = ();
    type Seen = ();

    fn streams(&self) -> impl Iterator<Item = &str> {
        self.live.keys().map(String::as_str)
    }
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
        /// Or in this one.
        #[serde(default)]
        folder: Option<String>,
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
    /// Runs the saved command with this ID.
    Run {
        id: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    Tab,
    Second,
}
