//! What a window shows of Drive: the places of every computer, and the files in one of them.
use std::{
    cell::Cell,
    collections::{HashMap, VecDeque},
    rc::Rc,
};

use folders::{Taken, split};
use paper::{
    everywhere::{self, key, place_of},
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    adding::Adding,
    photos::{AlbumInfo, Page, Section, Which},
    words::{Guarding, Kind, LIST, Look, OLD, OWN, PHOTOS, Place, RECENT, SEARCH, STARRED, State, TRASH, To},
};

/// What the window shows for the folders that are backed up, instead of a place.
pub const BACKUPS: &str = "backups";
/// How many things can be taken back.
const KEPT: usize = 50;

pub type Computer = everywhere::Computer<State, Then>;

/// Everything a person can do here. Places go by their `key`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// The place that's chosen in the menu is the value.
    Show,
    /// To a folder of the place that's shown. Its path is the value.
    Go,
    /// The same with this one, which what's shown is in.
    Up(String),
    /// These have what's done in the files as the value.
    Open,
    /// Shows the folder that it's in.
    Reveal,
    /// Gives them a star, or takes it from them.
    Star(bool),
    Name,
    Trash,
    Copy,
    Cut,
    Paste,
    Put,
    Upload,
    Download,
    /// Takes back what was done last, or this by its number.
    Undo(Option<usize>),
    /// Gives the one that's the value a field for its name.
    Rename,
    Duplicate,
    /// Makes a folder.
    New,
    /// Files were let go on a place in the menu.
    PutOn(String),
    /// The `FileViewMode` is the value.
    Mode,
    Sort,
    SortBy(FileSortKey),
    SortDown(bool),
    /// Shows a field for words to search for.
    Find,
    /// The words are the value.
    Words,
    /// Goes on with these, which more can be added to.
    Idea(String),
    /// Whether to search everywhere, and not only in the folder that's open.
    Everywhere(bool),
    StopFinding,
    /// What the files that are shown add up to is the value, by the key of their view.
    Known(String),
    /// Whether a press on a photo chooses it.
    Choosing(bool),
    Year(i16),
    /// The same with all but one of each that's there twice chosen.
    ChooseExtra,
    /// How many photos are chosen is the value.
    Counted,
    /// Shows collections of photos, or else all photos.
    Collections(bool),
    /// All of one kind, or some of each.
    Section(Option<Section>),
    Photos(Which),
    PhotosUp,
    ShowTrash,
    /// Asks which album the photos that are the value go in.
    AskAlbum,
    /// What a new one is to be called is the value.
    AlbumName,
    MakeAlbum,
    /// Puts what a dialog asked about in this one.
    PutIn(AlbumInfo),
    /// Takes the photos that are the value out of this one.
    TakeOut(String),
    /// Turns recognizing what's in photos on or off, on every computer.
    Recognize(bool),
    AskTurnOff,
    /// Has the computers go on that failed at it.
    LookAgain,
    /// Asks who this is. What's typed is the value of the second, and the third is that name.
    AskWho(Which),
    WhoName,
    SaveWho,
    /// Whoever that's asked about is this one.
    SameAs(Which),
    /// Takes their name away.
    Unname(Which),
    /// Whether they're not shown.
    Hide(Which, bool),
    AskHidden,
    /// The photos that are the value aren't of this person.
    NotThem(String),
    AskRenameAlbum(AlbumInfo),
    RenameAlbum,
    AskDeleteAlbum(AlbumInfo),
    Menu(Menu),
    CloseMenu,
    AskUnlink(String),
    Unlink(String),
    /// Asks for the icon of this place. The one that's chosen is the value of the second, and the third takes it away.
    AskIcon(String),
    Icon(String),
    NoIcon(String),
    Eject(String),
    /// Every linked folder is the value, in the order they're to be in.
    Reorder,
    /// Asks for a folder to link.
    AskLink,
    /// Shows this folder there. The computers are the top.
    LinkGo(String),
    /// The same with one of those that the folder is in, by how far it is from the top, as the value.
    LinkStep,
    /// The same with what's shown there as the value.
    LinkOpen,
    LinkChoose,
    /// Whether it's to be synced with a folder of another computer, which is asked for next, is the value.
    LinkSync,
    /// Makes a folder there that's called like the one it's to be synced with.
    LinkNew,
    Link,
    /// Asks for a folder of another computer to sync this place with.
    AskSync(String),
    StopSync(String),
    /// Asks where the `FilesOffered` that are the value go, first in the own drive of this computer.
    AskAdd(String),
    /// To what the folder is in, by how far that is from the top. That's the value when it isn't said.
    AddStep(Option<usize>),
    AddOpen,
    AddChoose,
    Add,
    /// Stops something that's on its way, or lets go of one that failed.
    End(String, u64),
    /// What to do about names that are taken.
    Taken(Taken),
    /// Deletes what a dialog asked about.
    Delete,
    PutBack,
    /// The same with these.
    PutThose(Vec<FileRef>),
    /// Asks whether to delete these of the trash for good. All of it when there are none.
    AskEmpty,
    CloseDialog,
    /// Shows this folder of a place.
    Folder(String, String),
    /// Asks how to back up a folder: this one of a place, or the one that's the value.
    AskGuard(Option<(String, String)>),
    /// What's chosen for that is the value: how often in hours, and how many are kept.
    Every,
    Kept,
    /// Asks where they're kept. What's chosen there is the value of the second, and the third goes on with it.
    AskWhere,
    PickPlace,
    KeptIn,
    Guard,
    /// Asks whether to stop that.
    AskStop,
    Stop,
    /// Of a folder that's backed up, on this computer and by its ID.
    Change(String, String, Guarding),
    /// Asks whether to remove all its backups.
    AskForget(String, String),
    /// Shows a folder as it was: this one of a place, or what's the value.
    Versions(Option<(String, String)>),
    /// The same by its computer and ID.
    VersionsOf(String),
    /// Shows the version that's the value, or how it is now when that's empty.
    At,
    Choose,
    /// Puts back what's chosen, or else all of the folder: beside what's there, or in place of it.
    Restore(Taken),
    CloseVersions,
    AskRemove(String),
    Remove,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Menu {
    Sort,
    Years,
    /// Of a place.
    Place(String),
    /// Of a folder that's backed up, by its computer and ID.
    Guarded(String),
    /// Of one of its backups, by its place and ID.
    Version(String),
    /// Of an album. It's opened by the button above its photos, or else with the album itself.
    Album(AlbumInfo, bool),
    /// The same of someone who's in photos.
    Person(Which, bool),
    /// Of recognizing what's in photos.
    Recognition,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Dialog {
    /// Which folders to link: those that are chosen, or else the one that's shown. It's a computer and a
    /// path, or nothing for the computers.
    Link {
        at: String,
        chosen: Vec<FileRef>,
        sync: bool,
        /// The place that it's to be synced with.
        with: Option<String>,
    },
    /// Where files go that Drive was opened with.
    Add(Adding),
    /// These names are taken where that goes.
    Taken {
        computer: String,
        to: To,
        names: Vec<String>,
    },
    /// The trash can't have them. It says why.
    Delete {
        place: String,
        paths: Vec<String>,
        why: String,
    },
    /// For good, out of the trash.
    Empty(Vec<FileRef>),
    /// How a folder is backed up, or is to be.
    Guard {
        place: String,
        path: String,
        every_hours: u32,
        keep: u32,
        /// Where they're kept. Empty until someone chose that.
        at: String,
    },
    /// Where the backups go of what's asked about behind this. `begin` begins them with it.
    Where {
        at: String,
        begin: bool,
    },
    /// Whether the folder that's asked about behind this isn't backed up anymore.
    Stop,
    Unlink(String),
    /// The icon of this place.
    Icon(String),
    /// All backups of one that's stopped.
    Forget {
        computer: String,
        id: String,
    },
    /// One backup, by its place and ID.
    Remove {
        at: String,
    },
    /// Which album these go in, or what a new one is called.
    ToAlbum {
        files: Vec<FileRef>,
        name: String,
    },
    RenameAlbum {
        album: AlbumInfo,
        name: String,
    },
    DeleteAlbum(AlbumInfo),
    /// Whether everything that was recognized is deleted.
    TurnOff,
    /// Who someone is.
    Who {
        which: Which,
        name: String,
    },
    /// The people and pets that aren't shown.
    Hidden,
}

/// What to do in a window once something is done.
pub enum Then {
    Nothing,
    /// What a window offered is here.
    Uploaded {
        offer: String,
        count: usize,
    },
    /// A folder was made in this place, and the answer says where. It's chosen, and named next.
    Made {
        place: String,
    },
    /// This was renamed in this place, and the answer says where it is.
    Renamed {
        place: String,
        was: String,
    },
    /// Something was taken back, on this computer.
    Back {
        computer: String,
        to: To,
        title: String,
    },
    /// The other computer let go of what was moved here from it. `back` takes the move back.
    Left {
        computer: String,
        to: To,
        paths: Vec<String>,
        back: bool,
    },
    /// These went from the trash back to where they were, by the answer.
    PutBack {
        paths: Vec<String>,
    },
    /// These went to the trash, by the answer.
    Trashed {
        place: String,
        paths: Vec<String>,
    },
    /// A folder was linked on this computer. The answer is its place.
    Linked {
        computer: String,
        /// It's asked next which folder to sync it with.
        sync: bool,
    },
    /// A folder was made on this computer for linking it. The answer is its path.
    MadeOn {
        computer: String,
    },
    /// This place is synced by this ID now, so this folder of a computer is next.
    SyncWith {
        place: String,
        sync: String,
        computer: String,
        folder: String,
    },
    /// Both are.
    Synced {
        place: String,
        computer: String,
    },
    /// The place with this name isn't linked anymore.
    Unlinked {
        computer: String,
        name: String,
    },
    Ejected {
        name: String,
    },
    /// This folder is backed up from now on, or not anymore.
    Guarded {
        name: String,
    },
    Stopped {
        name: String,
    },
    /// How a folder is backed up was changed in its dialog.
    Changed,
    /// So many photos were put in an album. The others that go there at once count them in the same place.
    InAlbum {
        name: String,
        count: usize,
        all: Rc<Cell<usize>>,
    },
    /// These were taken out of an album. It's said again to put them back.
    OutOfAlbum {
        computer: String,
        to: To,
    },
    /// These were brought to a place, or their names are taken there.
    Brought {
        computer: String,
        to: To,
    },
}

/// Files that were cut or copied.
#[derive(Clone, Debug, PartialEq)]
pub struct Clip {
    pub files: Vec<FileRef>,
    pub cut: bool,
}

/// How someone likes Drive to look. A new window begins like the last one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Liking {
    /// The place that's shown, `TRASH`, `RECENT`, `STARRED`, `PHOTOS` or `BACKUPS`. Empty until someone chooses one.
    pub place: String,
    pub mode: FileViewMode,
    /// For files from many folders.
    pub found: FileViewMode,
}

impl Default for Liking {
    fn default() -> Self {
        Self { place: String::new(), mode: FileViewMode::Icons, found: FileViewMode::List }
    }
}

/// What someone searches for.
#[derive(Clone, Debug, PartialEq)]
pub struct Finding {
    pub words: String,
    pub everywhere: bool,
}

/// Shows a folder as it was in its backups.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Past {
    pub computer: String,
    pub target: String,
    /// The version, by its place and ID. `None` until it's known which there are.
    pub at: Option<String>,
    /// Of what the backup has.
    pub folder: String,
    pub chosen: Vec<String>,
}

/// What takes back something that was done, on which computer.
pub struct Back {
    pub computer: String,
    pub to: Vec<To>,
    /// What the window says when it can't be.
    pub title: String,
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
    pub liking: Liking,
    /// The folder that's open in each place.
    pub folders: HashMap<String, String>,
    /// By what they're of: `LIST`, `TRASH`, `RECENT`, `STARRED`, `SEARCH` or `OLD`.
    pub sorts: HashMap<&'static str, FileSort>,
    pub finding: Option<Finding>,
    pub past: Option<Past>,
    pub chosen: Vec<String>,
    pub renaming: bool,
    pub photos: Page,
    /// The view that's shown, and what its files add up to.
    pub known: (String, FileTotal),
    /// Photos of this year are gone to.
    pub year: Option<i16>,
    pub clip: Option<Clip>,
    /// What was done, each with its number.
    pub done: Vec<(usize, Back)>,
    pub did: usize,
    pub menu: Option<Menu>,
    /// Of the linked folders. Those that aren't in it come last.
    pub order: Vec<String>,
    /// The first is shown, and the others wait for it.
    pub dialogs: VecDeque<Dialog>,
}

/// Words that say something more, below others or at the end of a bar.
pub fn quiet(children: String) -> PaperText {
    PaperText { preset: PaperTextPreset::Caption, color: Some(PaperColor::TextMuted), children, ..Default::default() }
}

pub fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

pub fn row(gap: PaperSpacing, children: Vec<Node>) -> PaperFlex {
    PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap, children, ..Default::default() }
}

/// The computer and place of a list's name, `<computer>/<what>/<place>`.
pub fn place_in(list: &str) -> String {
    let (computer, rest) = place_of(list);
    key(computer, split(rest).1)
}

/// The same file by its own place, when it's from files of many.
pub fn settled(file: FileRef) -> FileRef {
    let (computer, rest) = place_of(&file.list);
    if ![RECENT, STARRED, SEARCH, PHOTOS].contains(&rest.split('/').next().unwrap_or_default()) {
        return file;
    }
    let (place, path) = place_of(&file.path);
    FileRef { list: key(computer, &format!("{LIST}/{place}")), path: path.into(), kind: file.kind }
}

/// A computer's places. One that never answered has a drive of its own too, as far as anyone knows.
pub fn places_of(computer: &Computer) -> Vec<Place> {
    match computer.state.places.as_slice() {
        [] => vec![Place { id: OWN.into(), available: true, ..Default::default() }],
        places => places.into(),
    }
}

/// What lists the files of a place.
pub fn list_of(computer: &Computer, place: &Place) -> String {
    key(&computer.info.id, &format!("{LIST}/{}", place.id))
}

pub fn find<'a>(computers: &'a [Computer], place: &str) -> Option<(&'a Computer, Place)> {
    let (computer, id) = place_of(place);
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    Some((computer, places_of(computer).into_iter().find(|own| own.id == id)?))
}

/// The computers that have a folder synced by this ID.
pub fn synced_by<'a>(computers: &'a [Computer], sync: &str) -> impl Iterator<Item = &'a Computer> {
    computers.iter().filter(move |own| own.state.places.iter().any(|place| place.sync.as_ref().is_some_and(|own| own.id == sync)))
}

/// Those folders, on the computers that are there.
pub fn places_synced_by(computers: &[Computer], sync: &str) -> Vec<String> {
    let of = |computer: &Computer| {
        let place = computer.state.places.iter().find(|place| place.sync.as_ref().is_some_and(|own| own.id == sync))?;
        Some(key(&computer.info.id, &place.id))
    };
    computers.iter().filter(|own| own.away.is_none()).filter_map(of).collect()
}

/// The computers that are there and can have a folder that's synced with this place.
pub fn can_sync<'a>(computers: &'a [Computer], place: &str) -> impl Iterator<Item = &'a Computer> + use<'a> {
    let sync = find(computers, place).and_then(|(_, own)| own.sync);
    let own = place_of(place).0.to_string();
    computers.iter().filter(move |other| {
        let has_it = sync.as_ref().is_some_and(|sync| synced_by(std::slice::from_ref(*other), &sync.id).next().is_some());
        other.away.is_none() && other.info.id != own && !has_it
    })
}

/// What a place is called: Drive's own folder has its computer's name when there are several.
pub fn title_of(lang: &str, computers: &[Computer], computer: &Computer, place: &Place) -> String {
    match place.kind {
        Kind::Own if computers.len() > 1 => computer.info.name.clone(),
        Kind::Own => WORDS.get(lang, "places.own", &[]),
        Kind::Disk | Kind::Folder => place.name.clone(),
    }
}

pub fn icon_of(computers: &[Computer], computer: &Computer, place: &Place) -> String {
    match place.kind {
        Kind::Own if computers.len() > 1 => computer.info.icon.clone(),
        Kind::Own => "home_storage".into(),
        Kind::Disk => "hard_drive".into(),
        Kind::Folder => place.icon.clone().unwrap_or_else(|| "folder".into()),
    }
}

/// The home folder there, for linking one.
pub fn home_of(computer: &Computer) -> String {
    key(&computer.info.id, &computer.state.home)
}

impl Window {
    pub fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    pub fn say_of(&self, key: &str, name: &str) -> String {
        WORDS.get(&self.lang, key, &[("name", &name)])
    }

    /// The same about "photo.jpg" in quotes, or about how many they are.
    pub fn say_what(&self, key: &str, paths: &[String]) -> String {
        WORDS.get(&self.lang, key, &[("what", &folders::what(&self.lang, paths))])
    }

    /// Keeps how to take back what was just done. Returns its number.
    pub fn keep(&mut self, back: Back) -> usize {
        if self.done.len() == KEPT {
            self.done.remove(0);
        }
        self.did += 1;
        self.done.push((self.did, back));
        self.did
    }

    /// What it shows that's found out only for whoever looks.
    pub fn looks(&self, computers: &[Computer]) -> Vec<(String, Look)> {
        let mut looks: Vec<_> = self.looks_back().into_iter().chain(self.looks_at_folders()).collect();
        if self.shows() == PHOTOS {
            let all = [self.photos_look()].into_iter().chain(self.best_look());
            looks.extend(all.flat_map(|look| computers.iter().map(move |own| (own.info.id.clone(), look.clone()))));
        }
        looks
    }

    /// What's shown, not counting a window over it.
    pub fn shows(&self) -> &'static str {
        match self.liking.place.as_str() {
            BACKUPS => BACKUPS,
            PHOTOS => PHOTOS,
            TRASH => TRASH,
            RECENT if !self.is_searching_everywhere() => RECENT,
            STARRED if !self.is_searching_everywhere() => STARRED,
            _ if self.is_searching() => SEARCH,
            _ => LIST,
        }
    }

    /// It's at files of all places, and not in a folder.
    pub fn gathers(&self) -> bool {
        [RECENT, STARRED].contains(&self.liking.place.as_str())
    }

    /// The same with the window that shows a folder as it was.
    pub fn in_front(&self) -> &'static str {
        if self.past.is_some() { OLD } else { self.shows() }
    }

    pub fn is_searching(&self) -> bool {
        self.finding.as_ref().is_some_and(|own| !own.words.trim().is_empty())
    }

    fn is_searching_everywhere(&self) -> bool {
        self.is_searching() && self.finding.as_ref().is_some_and(|own| own.everywhere)
    }

    pub fn sort(&self, shows: &str) -> FileSort {
        // What was there last comes first
        let newest = FileSort { by: FileSortKey::Modified, down: true };
        self.sorts.get(shows).copied().unwrap_or(if matches!(shows, RECENT | TRASH) { newest } else { FileSort::default() })
    }

    pub fn sort_by(&mut self, sort: FileSort) {
        self.sorts.insert(self.in_front(), sort);
    }

    /// Whether they're shown as icons or as a list there.
    pub fn mode(&self, shows: &str) -> FileViewMode {
        if matches!(shows, LIST | TRASH | OLD) { self.liking.mode } else { self.liking.found }
    }

    pub fn show_as(&mut self, mode: FileViewMode) {
        *if matches!(self.in_front(), LIST | TRASH | OLD) { &mut self.liking.mode } else { &mut self.liking.found } = mode;
    }

    pub fn folder(&self) -> &str {
        self.folders.get(&self.liking.place).map(String::as_str).unwrap_or_default()
    }

    /// Goes to a folder of a place, with these chosen.
    pub fn go(&mut self, place: String, folder: String, chosen: Vec<String>) {
        self.folders.insert(place.clone(), folder);
        (self.liking.place, self.chosen, self.renaming, self.finding, self.past) = (place, chosen, false, None, None);
    }

    /// What the files of a view add up to, once it said that.
    pub fn total(&self, view: &str) -> FileTotal {
        if self.known.0 == view { self.known.1.clone() } else { FileTotal::default() }
    }

    pub fn title(&self, computers: &[Computer], computer: &Computer, place: &Place) -> String {
        title_of(&self.lang, computers, computer, place)
    }

    pub fn draw(&mut self, computers: &[Computer]) -> Node {
        let of_all = [TRASH, RECENT, STARRED, PHOTOS, BACKUPS].contains(&self.liking.place.as_str());
        if !of_all && find(computers, &self.liking.place).is_none() {
            let (id, _) = place_of(&self.liking.place);
            // One that hasn't said yet which places it has may have it
            if !computers.iter().any(|own| own.info.id == id && own.away.is_some() && own.state.places.is_empty()) {
                self.liking.place = key(&computers[0].info.id, OWN);
            }
        }
        // The last folder there may be stopped, and its backups removed
        if self.liking.place == BACKUPS && !self.has_backups(computers) {
            self.liking.place = key(&computers[0].info.id, OWN);
        }
        self.pin(computers);
        if let Some(Dialog::Add(adding)) = self.dialogs.front_mut() {
            adding.stays(computers);
        }
        let (steps, inside) = match (self.shows(), find(computers, &self.liking.place)) {
            (BACKUPS, _) => (Vec::new(), self.backups(computers)),
            (PHOTOS, _) => self.photos(computers),
            (TRASH, _) => (Vec::new(), self.trash(computers)),
            _ if self.gathers() => (Vec::new(), self.gathered(computers)),
            (_, Some((computer, place))) => (self.steps(), self.files(computers, computer, &place)),
            (_, None) => {
                let computer = computers.iter().find(|own| own.info.id == place_of(&self.liking.place).0);
                (Vec::new(), computer.and_then(|own| self.away(own)).unwrap_or_default())
            }
        };
        let inside = nodes![PaperPlaces { key: "inside".into(), places: steps, children: inside }];
        self.drop_empty_dialogs();
        let mut children = nodes![PaperPanel { key: "drive".into(), menu: nodes![self.places(computers)], children: inside }];
        children.extend(self.dialog(computers).or_else(|| self.past(computers)));
        children.extend(self.menu(computers));
        PaperFlex { key: "view".into(), grow: true, children, ..Default::default() }.into()
    }

    /// The folders on the way to the one that's open. Each is left for the one it's in.
    fn steps(&self) -> Vec<paper::Place> {
        let folder = self.folder();
        let ends = folder.match_indices('/').map(|(end, _)| &folder[..end]).chain([folder]).filter(|path| !path.is_empty());
        ends.map(|path| {
            let (above, name) = split(path);
            paper::Place { title: folders::short(name), on_back: Action::new(Act::Up(above.into())) }
        })
        .collect()
    }

    pub fn tool(&self, key: &str, symbol: &str, words: &str, act: Act) -> PaperButton {
        PaperButton {
            key: key.into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.say(words),
            on_click: Action::new(act),
            children: nodes![icon(symbol)],
            ..Default::default()
        }
    }

    /// A button of a dialog.
    pub fn button(&self, key: &str, variant: PaperButtonVariant, words: &str, act: Act) -> PaperButton {
        PaperButton { key: key.into(), variant, on_click: Action::new(act), children: nodes![self.say(words)], ..Default::default() }
    }

    pub fn item(&self, symbol: &str, words: &str, keybind: &str, act: Act) -> PaperContextMenuItem {
        PaperContextMenuItem { icon: symbol.into(), keybind: keybind.into(), on_click: Action::new(act), children: self.say(words), ..Default::default() }
    }

    fn menu(&self, computers: &[Computer]) -> Option<Node> {
        let header = |children: String| Node::from(PaperContextMenuHeader { children });
        let (key, target, children) = match self.menu.as_ref()? {
            Menu::Sort => ("sort menu".into(), "sort".into(), self.sort_items()),
            Menu::Years => ("years menu".into(), "years".into(), self.year_items()),
            Menu::Album(album, above) => {
                let children = [header(album.name.clone())].into_iter().chain(self.album_menu(album)).collect();
                (format!("menu of {}", album.id), if *above { "album menu".into() } else { String::new() }, children)
            }
            Menu::Person(which, above) => {
                let who = self.photos.someone(which)?;
                let children = [header(who.called(&self.lang))].into_iter().chain(self.person_menu(who)).collect();
                ("menu of someone".into(), if *above { "person menu".into() } else { String::new() }, children)
            }
            Menu::Recognition => ("menu of recognition".into(), "recognition menu".into(), self.recognition_menu()),
            Menu::Place(id) => {
                let (computer, place) = find(computers, id)?;
                let children = [header(self.title(computers, computer, &place))].into_iter().chain(self.place_items(computers, id)).collect();
                (format!("menu of {id}"), String::new(), children)
            }
            Menu::Guarded(id) => (format!("menu of {id}"), String::new(), self.guarded_items(computers, id)),
            Menu::Version(id) => {
                let remove = self.item("delete", "versions.remove", "", Act::AskRemove(id.clone()));
                (format!("menu of {id}"), String::new(), nodes![PaperContextMenuItem { danger: true, ..remove }])
            }
        };
        let placement = MenuPlacement::BelowRight;
        Some(PaperContextMenu { key, target, placement, on_close: Action::new(Act::CloseMenu), children }.into())
    }
}
