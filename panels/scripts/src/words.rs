//! What the computers know of each other's scripts, and ask of each other.
use paper::{everywhere, problem::Problem};
use serde::{Deserialize, Serialize};

use crate::{problem, saved::Script};

/// One computer's scripts.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    /// The oldest first.
    pub scripts: Vec<Shown>,
    /// Folders that can't be read.
    pub lost: Vec<Lost>,
}

impl everywhere::State for State {
    type Look = ();
    type Seen = ();

    fn streams(&self) -> impl Iterator<Item = &str> {
        std::iter::empty()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Lost {
    pub folder: String,
    pub why: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Off,
    Starting,
    Running,
    Stopping,
    /// It ended, and starts again in a while.
    Waiting,
    /// It was done right away, so there's nothing to keep running.
    Done,
}

/// Why one isn't running that should be.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Trouble {
    /// It ended by itself, with this code.
    Ended { code: u32 },
    /// It didn't even start. In the words of the computer it's on.
    Unstarted { why: String },
}

impl Trouble {
    pub fn problem(&self) -> Problem {
        match self {
            Self::Ended { code } => problem("ended").with("code", code),
            Self::Unstarted { why } => problem("unstarted").with("why", why),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Shown {
    pub id: String,
    pub about: Script,
    /// Where it is on its computer.
    pub folder: String,
    pub status: Status,
    /// When it last started, in milliseconds since 1970.
    pub since: u64,
    pub trouble: Option<Trouble>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "to", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    /// What's answered is its ID.
    Add {
        about: Script,
        code: String,
    },
    /// What's written about it.
    Describe {
        id: String,
        title: String,
        description: String,
        made_by: String,
    },
    Turn {
        id: String,
        on: bool,
    },
    Restart {
        id: String,
    },
    Delete {
        id: String,
    },
}
