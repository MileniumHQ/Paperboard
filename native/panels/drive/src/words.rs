//! What the Drives of all computers know of each other's, and ask of each other.
use paper::{FilesOffered, everywhere};
use serde::{Deserialize, Serialize};

use crate::folder::Taken;

/// Drive's own folder, among a computer's places.
pub const OWN: &str = "drive";

/// What can be fetched from a computer. Each goes before `/<place>/<path>`, and this one lists a folder.
pub const LIST: &str = "list";
/// What's in the trash of a place.
pub const TRASH: &str = "trash";
pub const FILE: &str = "file";
/// A small picture of a file.
pub const SMALL: &str = "small";
/// Some files of a place as one. JSON of their paths goes after the place.
pub const ZIP: &str = "zip";
/// Everything in it, as lines of `Piece`, to make a copy of it.
pub const TREE: &str = "tree";
/// The files that were opened last or came in, of all places. In this list and the next two, the place
/// comes before a file's path.
pub const RECENT: &str = "recent";
/// Those with a star.
pub const STARRED: &str = "starred";
/// Those that a search finds: JSON of a `Search` goes after it.
pub const SEARCH: &str = "search";
/// The folders in one that's anywhere on the computer, which goes right after it.
pub const HOST: &str = "host";

/// One computer's places.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    pub places: Vec<Place>,
    /// What's on its way into them.
    pub jobs: Vec<Job>,
    /// Why the linked folders couldn't be read.
    pub trouble: Option<String>,
    /// The home folder of whoever uses the computer, as `HOST` has it.
    pub home: String,
    /// The last disk that was pulled out without being ejected, and how many were.
    pub pulled: Pulled,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Pulled {
    pub count: u32,
    pub name: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    Own,
    Disk,
    /// Linked from somewhere on the computer.
    Folder,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Place {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    /// Where it is on its computer.
    pub location: String,
    /// Its disk is there now.
    pub available: bool,
    /// In bytes, when that's known.
    pub free: Option<u64>,
    /// Which disk it's on. Files are moved between places on the same one, and copied to another.
    pub volume: Option<u64>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Effect {
    #[default]
    Copy,
    Move,
    Upload,
}

/// Files on their way into a folder.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Job {
    pub id: u64,
    pub place: String,
    pub effect: Effect,
    /// What the first is called, and how many there are.
    pub name: String,
    pub count: u32,
    /// In bytes. Nothing is known of all of it at first.
    pub done: u64,
    pub total: Option<u64>,
    /// Why it stopped, in the language of whoever wanted it.
    pub failed: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// Of whoever wants it, for saying why it can't be.
    pub lang: String,
    pub to: To,
}

/// Paths are in the place that's named with them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum To {
    /// These answer with where it is.
    Make {
        place: String,
        folder: String,
        name: String,
    },
    Rename {
        place: String,
        path: String,
        name: String,
    },
    /// Answers with what they go by in the trash, or `{cannot}` with a sentence saying why it can't have them.
    Trash {
        place: String,
        paths: Vec<String>,
    },
    /// Out of the trash.
    PutBack {
        place: String,
        ids: Vec<String>,
    },
    /// For good: these of the trash, or all in it.
    Empty {
        place: String,
        ids: Option<Vec<String>>,
    },
    /// For good, where there's no trash.
    Delete {
        place: String,
        paths: Vec<String>,
    },
    /// Answers with `Brought` once they're there.
    Bring {
        place: String,
        folder: String,
        what: What,
        taken: Option<Taken>,
    },
    /// Someone opened these.
    Opened {
        place: String,
        path: String,
    },
    /// Gives these a star, or takes it from them.
    Star {
        place: String,
        paths: Vec<String>,
        on: bool,
    },
    /// These were copied to another computer, where they're to be alone. They go if they're still as they were
    /// then, by `was`. Answers with those that had a star.
    Leave {
        place: String,
        paths: Vec<String>,
        was: String,
    },
    /// Stops one, or lets go of one that failed.
    End {
        job: u64,
    },
    /// Shows a folder of the computer as a place. Answers with its ID.
    Link {
        folder: String,
    },
    /// Its files stay where they are.
    Unlink {
        place: String,
    },
    /// So that it can be pulled out.
    Eject {
        place: String,
    },
}

/// Where what's brought into a folder comes from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    /// From a place of any computer.
    Files { computer: String, place: String, paths: Vec<String>, keep: bool },
    /// From a window of that computer.
    Offered { computer: String, view: u64, offered: FilesOffered },
}

/// How bringing something went.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Brought {
    /// These names are, and nobody said what to do then. Nothing was brought.
    Taken(Vec<String>),
    /// Where they are now, and what they were when they came from another computer that is to `Leave` them.
    Here { paths: Vec<String>, was: Option<String> },
    /// It failed or was stopped, which its job says.
    Not,
}

impl everywhere::State for State {
    type Look = ();
    type Seen = ();

    fn streams(&self) -> impl Iterator<Item = &str> {
        std::iter::empty()
    }
}
