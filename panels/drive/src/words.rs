//! What the Drives of all computers know of each other's, and ask of each other.
use std::collections::BTreeMap;

use folders::{Taken, sync::Status};
use paper::{BackupAt, BackupPlace, FilesOffered, backups::Versions, everywhere};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{
    photos::{AlbumInfo, Sum},
    recognize::{self, Person},
};

/// Drive's own folder, among a computer's places.
pub const OWN: &str = "drive";

/// What can be fetched from a computer. Each goes before `/<place>/<path>`, and this one lists a folder.
pub const LIST: &str = "list";
/// The same with only the folders in it.
pub const FOLDERS: &str = "folders";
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
/// Photos, by when they were taken: JSON of a `Which` goes after it. The place comes before the path here too.
pub const PHOTOS: &str = "photos";
/// The square of one of some photos, which are said the same way: `<the time it was taken>/<how many are
/// later>/<Which>`. Another one that comes to its place has another name.
pub const COVER: &str = "cover";
/// A small square of a photo.
pub const SQUARE: &str = "square";
/// The square around a face that was found in a photo, by what the face goes by.
pub const FACE: &str = "face";
/// What a photo says of itself: JSON of `FileFact`s.
pub const FACTS: &str = "facts";
/// A photo as a JPEG, for windows that can't draw it as it is.
pub const DRAWN: &str = "drawn";
/// All that's known of a synced folder, which goes by its sync's ID, or a file in it: its path goes after that.
pub const SYNC: &str = "sync";
/// The folders in one that's anywhere on the computer, which goes right after it.
pub const HOST: &str = "host";
/// What a folder held in one of its backups, a file of that, and some of it as one. The backup comes before the
/// path, by `in_past`.
pub const OLD: &str = "old";
pub const WAS: &str = "was";
pub const WAS_ZIP: &str = "waszip";

/// The tag of files that are in a folder which has backups, and of that folder.
pub const GUARDED: &str = "guarded";
/// The tag of a folder that is backed up itself.
pub const BACKED: &str = "backed";
/// The note of a search that found more than it tells.
pub const MORE: &str = "more";
/// Lists the computers whose folders can be linked, or places: JSON of the ID, name and icon of each goes after it.
pub const COMPUTERS: &str = "computers";

pub fn in_past(what: &str, at: &BackupAt) -> String {
    format!("{what}/{}/{}/{}", at.target.as_deref().unwrap_or_default(), at.place, at.id)
}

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
    /// The folders that are backed up, or were.
    pub guarded: Vec<Guarded>,
    /// Why those couldn't be read.
    pub unguarded: Option<String>,
    pub backing: Option<Backing>,
    /// Where backups can be kept, and where they are: a place's ID, by the ID of what's backed up. The
    /// one for whatever isn't here has no name.
    pub keeps: Vec<BackupPlace>,
    pub kept_at: BTreeMap<String, String>,
    /// How far recognizing what's in photos is.
    pub recognition: recognize::State,
}

/// A folder that's backed up, the way v0.5 keeps it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Guarded {
    /// What its backups go by.
    pub id: String,
    pub place: String,
    pub path: String,
    /// The disk it's on, when that can be unplugged. Another one in its place isn't it.
    pub disk: Option<OnDisk>,
    pub every_hours: u32,
    /// How many of those that nobody asked for are kept.
    pub keep: u32,
    /// Milliseconds since 1970.
    pub next: u64,
    pub last: Option<Last>,
    /// There are no new ones, and it's here for those it has. v0.5 doesn't have these three.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stopped: bool,
    /// Where some were kept.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kept: Vec<String>,
    /// Of whoever wanted it last, for saying what went wrong.
    #[serde(default)]
    pub lang: String,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct OnDisk {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Last {
    pub at: u64,
    pub error: Option<String>,
    /// How many files it doesn't have, as they couldn't be read.
    #[serde(default, skip_serializing_if = "is_none")]
    pub left_out: usize,
}

impl Guarded {
    /// Why its last backup failed.
    pub fn failed(&self) -> Option<&str> {
        self.last.as_ref().filter(|_| !self.stopped)?.error.as_deref()
    }
}

fn is_none(count: &usize) -> bool {
    *count == 0
}

/// The backup that's being made.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Backing {
    pub id: String,
    /// `None` until it's known.
    pub percent: Option<u8>,
}

/// What there's more to know of. It's said in this language.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Look {
    /// Which versions there are of a folder that's backed up.
    Versions { target: String, lang: String },
    /// What the photos add up to.
    Photos { lang: String },
    /// How well the photo shows the words of a `Which` that does so best: JSON of that.
    Best { which: String, lang: String },
    /// What a widget shows of `RECENT` or `STARRED`.
    Few { of: String, lang: String },
    /// Whether this folder of the computer can be linked, or synced with another: then it can be linked already.
    Linkable { folder: String, sync: bool, lang: String },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Seen {
    Versions(Versions),
    Photos(Sum),
    /// `None` when there's none, or nothing was recognized.
    Best(Result<Option<f32>, String>),
    /// Or why they can't be read.
    Few(Result<Vec<Few>, String>),
    /// Why it can't be, or nothing.
    Linkable(String),
}

/// A file, as short as a widget has it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Few {
    /// After its place.
    pub path: String,
    pub name: String,
    /// `None` for a folder.
    pub size: Option<u64>,
    /// When it was opened or came in, or was changed.
    pub at: Option<u64>,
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
    /// Chosen for a linked folder: a Material Symbol, or an emoji or a monogram as `PaperIcon` has them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Where it is on its computer.
    pub location: String,
    /// Its disk is there now.
    pub available: bool,
    /// Something is in its trash.
    pub trashed: bool,
    /// In bytes, when that's known.
    pub free: Option<u64>,
    /// How much its disk holds.
    pub total: Option<u64>,
    /// Which disk it's on. Files are moved between places on the same one, and copied to another.
    pub volume: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sync: Option<Sync>,
}

/// A linked folder that's the same on several computers.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sync {
    /// All of those folders have the same one.
    pub id: String,
    pub status: Status,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Effect {
    #[default]
    Copy,
    Move,
    Upload,
    /// From a backup.
    Restore,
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
    /// Puts photos in an album, which is new here when they're its first.
    PutInAlbum {
        album: AlbumInfo,
        place: String,
        paths: Vec<String>,
    },
    TakeFromAlbum {
        album: String,
        place: String,
        paths: Vec<String>,
    },
    /// What an album is called now, or that it's gone.
    SetAlbum(AlbumInfo),
    /// Turns recognizing what's in photos on or off, unless that was changed later.
    Recognize {
        on: bool,
        changed: u64,
    },
    /// Goes on with that after it failed.
    LookAgain,
    /// What a person is now.
    SetPerson(Person),
    /// These photos aren't of this person.
    NotThem {
        place: String,
        paths: Vec<String>,
        person: String,
    },
    /// These were copied to another computer, where they're to be alone. They go if they're still as they were
    /// then, by `was`. Answers with `Left`.
    Leave {
        place: String,
        paths: Vec<String>,
        was: String,
    },
    /// Stops one, or lets go of one that failed.
    End {
        job: u64,
    },
    /// Shows a folder of the computer as a place. Answers with its ID. With that of a `sync`, it's also synced from
    /// then on, and can be linked already.
    Link {
        folder: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sync: Option<String>,
    },
    /// Syncs a linked folder by this ID, or not anymore. Its files stay.
    Sync {
        place: String,
        sync: Option<String>,
    },
    /// Makes a folder in one of the computer. Answers with its path.
    MakeOn {
        folder: String,
        name: String,
    },
    /// Its files stay where they are.
    Unlink {
        place: String,
    },
    /// Gives a linked folder this icon, or that of a folder.
    SetIcon {
        place: String,
        icon: Option<String>,
    },
    /// So that it can be pulled out.
    Eject {
        place: String,
    },
    /// Backs up a folder from now on, and keeps its backups at this place.
    Guard {
        place: String,
        path: String,
        every_hours: u32,
        keep: u32,
        at: String,
    },
    /// Of a folder that's backed up, by its ID.
    Change {
        id: String,
        what: Guarding,
    },
    RemoveBackup(BackupAt),
}

/// What to change about a folder's backups.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Guarding {
    Every(u32),
    Keep(u32),
    At(String),
    /// Makes one now, which isn't removed for being old.
    Now,
    /// Makes no more. Those there are stay.
    Stop,
    /// Removes all of them, once it's stopped.
    Forget,
}

/// Where what's brought into a folder comes from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    /// From a place of any computer.
    Files { computer: String, place: String, paths: Vec<String>, keep: bool },
    /// From a window of that computer.
    Offered { computer: String, view: u64, offered: FilesOffered },
    /// From a backup on the computer they go to. No paths are all that was in this folder.
    Was { at: BackupAt, folder: String, paths: Vec<String> },
}

/// What was kept of files that left for another computer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Left {
    pub starred: Vec<String>,
    pub albums: Vec<(AlbumInfo, Vec<String>)>,
}

impl everywhere::State for State {
    type Look = Look;
    type Seen = Seen;

    fn streams(&self) -> impl Iterator<Item = &str> {
        std::iter::empty()
    }
}
