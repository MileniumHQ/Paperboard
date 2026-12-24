//! What a window shows of Drive: the places of every computer, and the files in one of them.
use std::{
    cell::Cell,
    collections::{HashMap, VecDeque},
    rc::Rc,
};

use folders::{Taken, short, split};
use paper::{
    everywhere::{self, Away, key, place_of},
    lang::size,
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    found::Search,
    photos::{AlbumInfo, Page, Section, Which},
    words::{Effect, FILE, GUARDED, Guarding, HOST, Job, Kind, LIST, Look, OLD, OWN, PHOTOS, Place, RECENT, SEARCH, STARRED, State, TRASH, To},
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
    /// To the folder that this one is in.
    Up,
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
    Undo,
    /// Gives the one that's the value a field for its name.
    Rename,
    Duplicate,
    /// Makes a folder.
    New,
    /// Files were let go on a place in the menu.
    PutOn(String),
    Mode(FileViewMode),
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
    /// Whether a press on a photo chooses it.
    Choosing(bool),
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
    /// A step of the way there is the value.
    PhotosGo,
    /// Asks which album the photos that are the value go in.
    AskAlbum,
    /// What a new one is to be called is the value.
    AlbumName,
    MakeAlbum,
    /// Puts what a dialog asked about in this one.
    PutIn(AlbumInfo),
    /// Takes the photos that are the value out of this one.
    TakeOut(String),
    AskRenameAlbum(AlbumInfo),
    RenameAlbum,
    AskDeleteAlbum(AlbumInfo),
    Menu(Menu),
    CloseMenu,
    Unlink(String),
    Eject(String),
    /// Asks for a folder to link.
    AskLink,
    /// Shows this folder there, or the one that's the value. The computers are the top.
    LinkGo(Option<String>),
    /// The same with what's shown there as the value.
    LinkOpen,
    LinkUp,
    LinkChoose,
    Link,
    /// Stops something that's on its way, or lets go of one that failed.
    End(String, u64),
    /// What to do about names that are taken.
    Taken(Taken),
    /// Deletes what a dialog asked about.
    Delete,
    PutBack,
    /// Asks whether to delete these of the trash for good. All of it when there are none.
    AskEmpty,
    CloseDialog,
    /// Shows this folder of a place.
    Folder(String, String),
    /// Asks how to back up a folder: this one of a place, or the one that's the value.
    AskGuard(Option<(String, String)>),
    /// What's chosen for that is the value: how often in hours, how many are kept, and where.
    Every,
    Kept,
    KeptIn,
    Guard,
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
    /// Puts back what's the value, or else what's chosen, or else all of the folder.
    Restore,
    AskRemove(String),
    Remove,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Menu {
    Sort,
    /// Of a place.
    Place(String),
    /// Of a folder that's backed up, by its computer and ID.
    Guarded(String),
    /// Of one of its backups, by its place and ID.
    Version(String),
    /// Of an album. It's opened by the button above its photos, or else with the album itself.
    Album(AlbumInfo, bool),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Dialog {
    /// Which folders to link: those that are chosen, or else the one that's shown. It's a computer and a
    /// path, or nothing for the computers.
    Link {
        at: String,
        chosen: Vec<FileRef>,
    },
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
        at: String,
    },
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
}

/// What to do in a window once something is done.
pub enum Then {
    Nothing,
    /// What a window offered is here.
    Uploaded {
        offer: String,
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
    },
    /// The other computer let go of what was moved here from it. `back` takes the move back.
    Left {
        computer: String,
        to: To,
        paths: Vec<String>,
        back: bool,
    },
    /// These went to the trash, by the answer.
    Trashed {
        place: String,
        paths: Vec<String>,
    },
    /// A folder was linked on this computer. The answer is its place.
    Linked {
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
    pub clip: Option<Clip>,
    pub done: Vec<Back>,
    pub menu: Option<Menu>,
    /// The first is shown, and the others wait for it.
    pub dialogs: VecDeque<Dialog>,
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
fn places_of(computer: &Computer) -> Vec<Place> {
    match computer.state.places.as_slice() {
        [] => vec![Place { id: OWN.into(), available: true, ..Default::default() }],
        places => places.into(),
    }
}

/// What lists the files of a place.
fn list_of(computer: &Computer, place: &Place) -> String {
    key(&computer.info.id, &format!("{LIST}/{}", place.id))
}

pub fn find<'a>(computers: &'a [Computer], place: &str) -> Option<(&'a Computer, Place)> {
    let (computer, id) = place_of(place);
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    Some((computer, places_of(computer).into_iter().find(|own| own.id == id)?))
}

/// The home folder there, for linking one.
fn home_of(computer: &Computer) -> String {
    key(&computer.info.id, &computer.state.home)
}

impl Window {
    pub fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    pub fn say_of(&self, key: &str, name: &str) -> String {
        WORDS.get(&self.lang, key, &[("name", &name)])
    }

    /// "photo.jpg" in quotes, or how many they are.
    pub fn what(&self, paths: &[String]) -> String {
        match paths {
            [path] => self.say_of("files.named", split(path).1),
            _ => WORDS.get(&self.lang, "files.items", &[("count", &paths.len())]),
        }
    }

    /// Keeps how to take back what was just done.
    pub fn keep(&mut self, back: Back) {
        if self.done.len() == KEPT {
            self.done.remove(0);
        }
        self.done.push(back);
    }

    /// What it shows that's found out only for whoever looks.
    pub fn looks(&self, computers: &[Computer]) -> Vec<(String, Look)> {
        match self.shows() {
            PHOTOS => computers.iter().map(|own| (own.info.id.clone(), self.photos_look())).collect(),
            _ => self.looks_back().into_iter().collect(),
        }
    }

    /// What's shown.
    fn shows(&self) -> &'static str {
        match self.liking.place.as_str() {
            _ if self.past.is_some() => OLD,
            BACKUPS => BACKUPS,
            PHOTOS => PHOTOS,
            _ if self.is_searching() => SEARCH,
            TRASH => TRASH,
            RECENT => RECENT,
            STARRED => STARRED,
            _ => LIST,
        }
    }

    fn is_searching(&self) -> bool {
        self.finding.as_ref().is_some_and(|own| !own.words.trim().is_empty())
    }

    pub fn sort(&self) -> FileSort {
        let shows = self.shows();
        // What was there last comes first
        let newest = FileSort { by: FileSortKey::Modified, down: true };
        self.sorts.get(shows).copied().unwrap_or(if matches!(shows, RECENT | TRASH) { newest } else { FileSort::default() })
    }

    pub fn sort_by(&mut self, sort: FileSort) {
        self.sorts.insert(self.shows(), sort);
    }

    /// Whether they're shown as icons or as a list, here.
    pub fn mode(&self) -> FileViewMode {
        if matches!(self.shows(), LIST | TRASH | OLD) { self.liking.mode } else { self.liking.found }
    }

    pub fn show_as(&mut self, mode: FileViewMode) {
        *if matches!(self.shows(), LIST | TRASH | OLD) { &mut self.liking.mode } else { &mut self.liking.found } = mode;
    }

    pub fn folder(&self) -> &str {
        self.folders.get(&self.liking.place).map(String::as_str).unwrap_or_default()
    }

    /// Goes to a folder of a place, with these chosen.
    pub fn go(&mut self, place: String, folder: String, chosen: Vec<String>) {
        self.folders.insert(place.clone(), folder);
        (self.liking.place, self.chosen, self.renaming, self.finding, self.past) = (place, chosen, false, None, None);
    }

    /// What a place is called: Drive's own folder has its computer's name when there are several.
    pub fn title(&self, computers: &[Computer], computer: &Computer, place: &Place) -> String {
        match place.kind {
            Kind::Own if computers.len() > 1 => computer.info.name.clone(),
            Kind::Own => self.say("places.own"),
            Kind::Disk | Kind::Folder => place.name.clone(),
        }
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
        self.pin(computers);
        let menu = if self.past.is_some() { self.timeline(computers) } else { self.places(computers) };
        let inside = match (self.shows(), find(computers, &self.liking.place)) {
            (OLD, _) => self.past(computers),
            (BACKUPS, _) => self.backups(computers),
            (PHOTOS, _) => self.photos(computers),
            (TRASH, _) => self.trash(computers),
            (LIST, Some((computer, place))) => self.files(computers, computer, &place),
            (LIST, None) => computers.iter().find(|own| own.info.id == place_of(&self.liking.place).0).and_then(|own| self.away(own)).unwrap_or_default(),
            (_, shown) => self.found(computers, shown),
        };
        let mut children = nodes![PaperPanel { key: "drive".into(), menu: nodes![menu], children: inside }];
        children.extend(self.menu(computers));
        children.extend(self.dialog(computers));
        PaperFlex { key: "view".into(), grow: true, children, ..Default::default() }.into()
    }

    fn places(&self, computers: &[Computer]) -> Node {
        let several = computers.len() > 1;
        let item = |computer: &Computer, place: &Place| {
            let id = key(&computer.info.id, &place.id);
            let on = if several && place.kind != Kind::Own { computer.info.name.clone() } else { String::new() };
            let how = match &computer.away {
                Some(Away::Connecting) => self.say("places.connecting"),
                Some(Away::Lost(_)) => self.say("places.away"),
                None if !place.available => self.say("places.missing"),
                None => match place.free {
                    Some(free) => WORDS.get(&self.lang, "places.free", &[("size", &size(&self.lang, free))]),
                    None => String::new(),
                },
            };
            let icon = match place.kind {
                Kind::Own if several => computer.info.icon.clone(),
                Kind::Own => "home_storage".into(),
                Kind::Disk => "hard_drive".into(),
                Kind::Folder => "folder".into(),
            };
            let usable = computer.away.is_none() && place.available;
            let beside = places_of(computer).into_iter().filter(|own| own.id == place.id || own.volume.is_some() && own.volume == place.volume);
            let eject = PaperButton { size: ControlSize::Tiny, ..self.tool(&format!("eject {id}"), "eject", "places.eject", Act::Eject(id.clone())) };
            Node::from(PaperListItem {
                value: id.clone(),
                icon,
                description: [on, how].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · "),
                actions: if place.kind == Kind::Disk && usable { nodes![eject] } else { Vec::new() },
                on_context_menu: if computer.away.is_some() { Action::default() } else { Action::new(Act::Menu(Menu::Place(id.clone()))) },
                on_put: if usable { Action::new(Act::PutOn(id)) } else { Action::default() },
                moves: beside.map(|own| list_of(computer, &own)).collect(),
                children: self.title(computers, computer, place),
                ..Default::default()
            })
        };
        let of = |kind: Kind| {
            let places = computers.iter().flat_map(|computer| places_of(computer).into_iter().map(move |place| (computer, place)));
            let places = places.filter(|(_, place)| place.kind == kind);
            places.map(|(computer, place)| item(computer, &place)).collect::<Vec<_>>()
        };
        let mut children = of(Kind::Own);
        let of_all = |value: &str, symbol: &str, words: &str| PaperListItem {
            value: value.into(),
            icon: symbol.into(),
            children: self.say(words),
            ..Default::default()
        };
        children.extend(nodes![
            of_all(RECENT, "schedule", "recents.title"),
            of_all(STARRED, "star", "starred.title"),
            of_all(PHOTOS, "photo_library", "photos.title")
        ]);
        let trash = PaperListItem {
            on_put: Action::new(Act::PutOn(TRASH.into())),
            moves: computers.iter().flat_map(|computer| places_of(computer).into_iter().map(|place| list_of(computer, &place))).collect(),
            ..of_all(TRASH, "delete", "trash.title")
        };
        children.push(trash.into());
        let failed = computers.iter().any(|own| own.state.guarded.iter().any(|own| own.last.as_ref().is_some_and(|last| last.error.is_some()) && !own.stopped));
        let mut backups = of_all(BACKUPS, "shield", "backups.title");
        if failed {
            (backups.status, backups.description) = (Some(PaperRole::Danger), self.say("backups.failed"));
        }
        children.push(backups.into());
        let disks = of(Kind::Disk);
        if !disks.is_empty() {
            children.push(PaperListLabel { children: self.say("places.disks") }.into());
            children.extend(disks);
        }
        children.push(PaperListLabel { children: self.say("places.folders") }.into());
        children.extend(of(Kind::Folder));
        children.push(
            PaperListAction {
                key: "link".into(),
                icon: "add".into(),
                on_click: Action::new(Act::AskLink),
                children: self.say("places.link"),
                ..Default::default()
            }
            .into(),
        );
        PaperList {
            key: "places".into(),
            variant: ListVariant::Menu,
            value: self.liking.place.clone(),
            scrollable: true,
            on_value_change: Action::new(Act::Show),
            children,
            ..Default::default()
        }
        .into()
    }

    /// What can be done with a place itself.
    fn place_items(&self, computers: &[Computer], id: &str) -> Vec<Node> {
        let Some((_, place)) = find(computers, id) else { return Vec::new() };
        let mut items = if place.available { self.guard_items(computers, id, "") } else { Vec::new() };
        let own = match place.kind {
            Kind::Own => return items,
            Kind::Disk => self.item("eject", "places.eject", "", Act::Eject(id.into())),
            Kind::Folder => self.item("link_off", "places.unlink", "", Act::Unlink(id.into())),
        };
        if !items.is_empty() {
            items.push(PaperSeparator::default().into());
        }
        items.push(own.into());
        items
    }

    /// Why there are no files of a computer.
    pub fn away(&self, computer: &Computer) -> Option<Vec<Node>> {
        let (title, description) = computer.why_not(&self.lang, "Drive")?;
        let children = nodes![PaperEmptyState { icon: "cloud_off".into(), title, description, ..Default::default() }];
        Some(nodes![PaperFlex { key: "away".into(), grow: true, justify: Justify::Center, children, ..Default::default() }])
    }

    fn files(&self, computers: &[Computer], computer: &Computer, place: &Place) -> Vec<Node> {
        if let Some(away) = self.away(computer) {
            return away;
        }
        let title = self.title(computers, computer, place);
        if !place.available {
            let missing = PaperEmptyState {
                icon: "folder_off".into(),
                title: self.say_of("places.missingTitle", &title),
                description: WORDS.get(&self.lang, "places.missingNote", &[("location", &place.location)]),
                children: nodes![PaperButton {
                    key: "unlink".into(),
                    on_click: Action::new(Act::Unlink(self.liking.place.clone())),
                    children: nodes![icon("link_off"), self.say("places.unlink")],
                    ..Default::default()
                }],
            };
            return nodes![PaperFlex { key: "missing".into(), grow: true, justify: Justify::Center, children: nodes![missing], ..Default::default() }];
        }
        let folder = self.folder();
        let mut crumbs = vec![Crumb { value: String::new(), label: title.clone() }];
        crumbs.extend(
            folder
                .match_indices('/')
                .map(|(end, _)| &folder[..end])
                .chain([folder])
                .filter(|path| !path.is_empty())
                .map(|path| Crumb { value: path.into(), label: split(path).1.into() }),
        );
        let list = list_of(computer, place);
        let empty = match (folder, place.kind) {
            ("", Kind::Own) => self.say("files.emptyDrive"),
            ("", _) => self.say_of("files.emptyPlace", &title),
            _ => self.say("files.emptyFolder"),
        };
        let upload = |key: &str| PaperButton {
            key: key.into(),
            size: if key == "upload" { ControlSize::Small } else { ControlSize::Medium },
            variant: PaperButtonVariant::Primary,
            picks: Some(FileKind::File),
            on_click: Action::new(Act::Upload),
            children: nodes![icon("upload"), self.say("files.upload")],
            ..Default::default()
        };
        let new = self.tool("new", "create_new_folder", "files.newFolder", Act::New);
        let faded = self.clip.iter().filter(|clip| clip.cut).flat_map(|clip| clip.files.iter().cloned()).collect();
        let mut children = vec![self.bar(crumbs, &list, nodes![new, upload("upload")])];
        children.push(
            PaperFileView {
                key: format!("files {}", self.liking.place),
                label: folder.rsplit('/').next().filter(|name| !name.is_empty()).map_or(title, String::from),
                sources: vec![key(&computer.info.id, &format!("{FILE}/{}", place.id))],
                lists: vec![list],
                folder: folder.into(),
                mode: self.mode(),
                sort: self.sort(),
                faded,
                chosen: self.chosen.clone(),
                renaming: self.renaming,
                on_sort: Action::new(Act::Sort),
                on_open: Action::new(Act::Open),
                on_rename: Action::new(Act::Name),
                on_delete: Action::new(Act::Trash),
                on_copy: Action::new(Act::Copy),
                on_cut: Action::new(Act::Cut),
                on_paste: Action::new(Act::Paste),
                on_undo: Action::new(Act::Undo),
                on_up: if folder.is_empty() { Action::default() } else { Action::new(Act::Up) },
                on_put: Action::new(Act::Put),
                file_menu: self.file_menu(FileKind::File, 1),
                folder_menu: self.file_menu(FileKind::Folder, 1),
                several_menu: self.file_menu(FileKind::File, 2),
                file_tools: self.file_tools(),
                space_menu: self.space_menu(computers, place),
                empty: nodes![PaperEmptyState {
                    icon: "cloud_upload".into(),
                    title: empty,
                    description: self.say("files.emptyNote"),
                    children: nodes![upload("upload here")],
                }],
                ..Default::default()
            }
            .into(),
        );
        if let Some(error) = computer.state.trouble.clone().filter(|_| place.kind == Kind::Own) {
            let title = self.say("places.unreadable");
            children.insert(0, PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![error] }.into());
        }
        children.extend(self.jobs(computer, place));
        children
    }

    /// What can be done with a file that's over the page.
    pub fn file_tools(&self) -> Vec<Node> {
        nodes![PaperButton {
            key: "download".into(),
            size: ControlSize::Small,
            on_click: Action::new(Act::Download),
            children: nodes![icon("download"), self.say("files.download")],
            ..Default::default()
        }]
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

    /// Where someone is, how the files are shown, and what can be done there.
    pub fn bar(&self, crumbs: Vec<Crumb>, list: &str, tools: Vec<Node>) -> Node {
        let way = PaperBreadcrumbs {
            key: "way".into(),
            label: self.say("files.path"),
            items: crumbs,
            on_navigate: Action::new(Act::Go),
            on_put: if list.is_empty() { Action::default() } else { Action::new(Act::Put) },
            list: list.into(),
        };
        let shown = self.mode();
        let mode = |mode: FileViewMode, key: &str, symbol: &str, words: &str| {
            let on = shown == mode;
            let variant = if on { PaperButtonVariant::Primary } else { PaperButtonVariant::Text };
            PaperButton { variant, pressed: Some(on), ..self.tool(key, symbol, words, Act::Mode(mode)) }
        };
        let modes = nodes![mode(FileViewMode::Icons, "icons", "grid_view", "files.icons"), mode(FileViewMode::List, "list", "view_list", "files.list")];
        let sort = self.tool("sort", "swap_vert", "files.sortBy", Act::Menu(Menu::Sort));
        let first = match &self.finding {
            Some(finding) => self.find_field(finding, "search.title"),
            None => nodes![way],
        };
        let mut children = nodes![PaperFlex { grow: true, ..row(PaperSpacing::Half, first) }, row(PaperSpacing::None, modes), sort];
        if self.finding.is_none() {
            if !matches!(self.shows(), TRASH | OLD) {
                children.push(self.tool("find", "search", "search.title", Act::Find).into());
            }
            children.extend(tools);
        }
        PaperFlex { key: "bar".into(), padding: PaperSpacing::Half, ..row(PaperSpacing::Half, children) }.into()
    }

    /// Where words are typed to search for.
    pub fn find_field(&self, finding: &Finding, hint: &str) -> Vec<Node> {
        nodes![
            PaperInput {
                key: "search".into(),
                icon: "search".into(),
                placeholder: self.say(hint),
                value: finding.words.clone(),
                size: ControlSize::Small,
                full_width: true,
                auto_focus: true,
                on_input: Action::new(Act::Words),
                on_escape: Action::new(Act::StopFinding),
                ..Default::default()
            },
            self.tool("stop finding", "close", "search.close", Act::StopFinding)
        ]
    }

    pub fn item(&self, symbol: &str, words: &str, keybind: &str, act: Act) -> PaperContextMenuItem {
        PaperContextMenuItem { icon: symbol.into(), keybind: keybind.into(), on_click: Action::new(act), children: self.say(words), ..Default::default() }
    }

    fn file_menu(&self, kind: FileKind, count: usize) -> Vec<Node> {
        // Those from many folders stay as they are there
        let in_folder = self.shows() == LIST;
        let mut items = Vec::new();
        if count == 1 {
            items.push(self.item(if kind == FileKind::Folder { "folder_open" } else { "visibility" }, "files.open", "Enter", Act::Open).into());
            items.push(match in_folder {
                true => self.item("edit", "files.rename", "F2", Act::Rename).into(),
                false => self.item("folder", "files.reveal", "", Act::Reveal).into(),
            });
        }
        let download = if count == 1 && kind == FileKind::File { "files.download" } else { "files.downloadZip" };
        let star = |on: bool, words: &str| PaperContextMenuItem { tag: STARRED.into(), untagged: on, ..self.item("star", words, "", Act::Star(on)) };
        items.extend(nodes![
            self.item("download", download, "", Act::Download),
            star(true, "starred.add"),
            star(false, "starred.remove"),
            PaperSeparator::default()
        ]);
        if count == 1 {
            if kind == FileKind::Folder {
                items.push(self.item("shield", "guard.menu", "", Act::AskGuard(None)).into());
            }
            items.push(PaperContextMenuItem { tag: GUARDED.into(), ..self.item("history", "versions.menu", "", Act::Versions(None)) }.into());
            if kind == FileKind::Folder {
                items.push(PaperSeparator::default().into());
            }
        }
        if in_folder {
            items.push(self.item("content_cut", "files.cut", "Mod+X", Act::Cut).into());
        }
        items.push(self.item("content_copy", "files.copy", "Mod+C", Act::Copy).into());
        if in_folder {
            items.push(self.item("file_copy", "files.duplicate", "Mod+D", Act::Duplicate).into());
        }
        items.extend(nodes![PaperSeparator::default(), PaperContextMenuItem { danger: true, ..self.item("delete", "files.trash", "Delete", Act::Trash) }]);
        items
    }

    pub fn find_item(&self) -> PaperContextMenuItem {
        self.item("search", "search.title", "Mod+F", Act::Find)
    }

    fn space_menu(&self, computers: &[Computer], place: &Place) -> Vec<Node> {
        let mut items = nodes![
            self.find_item(),
            PaperSeparator::default(),
            self.item("create_new_folder", "files.newFolder", "Mod+Shift+N", Act::New),
            PaperContextMenuItem { picks: Some(FileKind::File), ..self.item("upload", "files.uploadFiles", "", Act::Upload) },
            PaperContextMenuItem { picks: Some(FileKind::Folder), ..self.item("drive_folder_upload", "files.uploadFolder", "", Act::Upload) }
        ];
        if let Some(clip) = &self.clip {
            let paths: Vec<_> = clip.files.iter().map(|file| file.path.clone()).collect();
            let words = WORDS.get(&self.lang, "files.paste", &[("what", &self.what(&paths))]);
            items.extend(nodes![
                PaperSeparator::default(),
                PaperContextMenuItem { children: words, ..self.item("content_paste", "files.copy", "Mod+V", Act::Paste) }
            ]);
        }
        items.push(PaperSeparator::default().into());
        items.extend(match self.folder() {
            "" if place.kind != Kind::Own => self.place_items(computers, &self.liking.place),
            folder => self.guard_items(computers, &self.liking.place, folder),
        });
        items
    }

    fn menu(&self, computers: &[Computer]) -> Option<Node> {
        let on_close = Action::new(Act::CloseMenu);
        let of = match self.menu.as_ref()? {
            Menu::Sort | Menu::Album(..) => None,
            Menu::Place(id) => Some((id, self.place_items(computers, id))),
            Menu::Guarded(id) => Some((id, self.guarded_items(computers, id))),
            Menu::Version(id) => {
                Some((id, nodes![PaperContextMenuItem { danger: true, ..self.item("delete_forever", "versions.remove", "", Act::AskRemove(id.clone())) }]))
            }
        };
        if let Menu::Album(album, above) = self.menu.as_ref()? {
            let target = if *above { "album menu".into() } else { String::new() };
            return Some(PaperContextMenu { key: format!("menu of {}", album.id), target, on_close, children: self.album_menu(album) }.into());
        }
        if let Some((id, children)) = of {
            return Some(PaperContextMenu { key: format!("menu of {id}"), on_close, children, ..Default::default() }.into());
        }
        let by = |by: FileSortKey, words: &str| PaperContextMenuItem { checked: self.sort().by == by, ..self.item("", words, "", Act::SortBy(by)) };
        let down = |down: bool, words: &str| PaperContextMenuItem { checked: self.sort().down == down, ..self.item("", words, "", Act::SortDown(down)) };
        let children = nodes![
            by(FileSortKey::Name, "files.sortName"),
            by(FileSortKey::Modified, "files.sortModified"),
            by(FileSortKey::Size, "files.sortSize"),
            by(FileSortKey::Kind, "files.sortKind"),
            PaperSeparator::default(),
            down(false, "files.ascending"),
            down(true, "files.descending")
        ];
        Some(PaperContextMenu { key: "sort menu".into(), target: "sort".into(), on_close, children }.into())
    }

    /// What's on its way into this place.
    pub fn jobs(&self, computer: &Computer, place: &Place) -> Vec<Node> {
        let here = computer.state.jobs.iter().filter(|job| job.place == place.id);
        here.flat_map(|job| nodes![PaperSeparator::default(), self.job(computer, job)]).collect()
    }

    fn job(&self, computer: &Computer, job: &Job) -> Node {
        let what = if job.count == 1 { self.say_of("files.named", &job.name) } else { WORDS.get(&self.lang, "files.items", &[("count", &job.count)]) };
        let (symbol, title) = match job.effect {
            Effect::Copy => ("content_copy", "copying"),
            Effect::Move => ("drive_file_move", "moving"),
            Effect::Upload => ("upload", "uploading"),
            Effect::Restore => ("restore", "restoring"),
        };
        let failed = job.failed.is_some();
        let title = if failed { format!("jobs.{title}Failed") } else { format!("jobs.{title}") };
        let title = PaperText {
            preset: PaperTextPreset::Label,
            size: Some(2),
            truncate: true,
            children: WORDS.get(&self.lang, &title, &[("what", &what)]),
            ..Default::default()
        };
        let quiet = |children| PaperText { preset: PaperTextPreset::Caption, color: Some(PaperColor::TextMuted), children, ..Default::default() };
        let below: Node = match (&job.failed, job.total) {
            (Some(why), _) => quiet(why.clone()).into(),
            (None, total) => PaperProgress { value: total.map(|total| job.done as f32 / total as f32 * 100.), ..Default::default() }.into(),
        };
        let mut children = nodes![
            PaperIcon { color: failed.then_some(PaperColor::DangerInk), ..icon(if failed { "error" } else { symbol }) },
            PaperFlex { gap: PaperSpacing::Onefourth, grow: true, children: nodes![title, below], ..Default::default() }
        ];
        if let (false, Some(total)) = (failed, job.total) {
            children.push(quiet(WORDS.get(&self.lang, "jobs.ofTotal", &[("done", &size(&self.lang, job.done)), ("total", &size(&self.lang, total))])).into());
        }
        children.push(
            PaperButton {
                key: format!("end {}", job.id),
                size: ControlSize::Small,
                variant: PaperButtonVariant::Text,
                on_click: Action::new(Act::End(computer.info.id.clone(), job.id)),
                children: nodes![self.say(if failed { "jobs.dismiss" } else { "common.cancel" })],
                ..Default::default()
            }
            .into(),
        );
        PaperFlex { key: format!("job {}", job.id), padding: PaperSpacing::Half, padding_x: Some(PaperSpacing::Full), ..row(PaperSpacing::Full, children) }
            .into()
    }

    /// Files from many folders of every computer: those that were opened last, those with a star, or those
    /// that are searched for. `shown` is the place whose folder can be searched alone.
    fn found(&self, computers: &[Computer], shown: Option<(&Computer, Place)>) -> Vec<Node> {
        let shows = self.shows();
        let folder = self.folder();
        let words = self.finding.as_ref().map(|own| own.words.trim().to_string()).unwrap_or_default();
        let only = shown.as_ref().filter(|_| self.finding.as_ref().is_some_and(|own| !own.everywhere));
        let list = match shows {
            SEARCH => {
                let within = only.map(|(_, place)| (place.id.clone(), folder.to_string()));
                format!("{SEARCH}/{}", serde_json::to_string(&Search { words: words.clone(), within }).expect("a search is JSON"))
            }
            other => other.into(),
        };
        let asked = computers.iter().filter(|own| only.is_none_or(|(computer, _)| computer.info.id == own.info.id));
        let (away, here): (Vec<_>, Vec<_>) = asked.partition(|own| own.away.is_some());
        let mut scope = Vec::new();
        let quiet = |children| PaperText { preset: PaperTextPreset::Caption, color: Some(PaperColor::TextMuted), children, ..Default::default() };
        if let Some((computer, place)) = shown.as_ref().filter(|_| shows == SEARCH) {
            let name = if folder.is_empty() { self.title(computers, computer, place) } else { split(folder).1.into() };
            let button = |everywhere: bool, words: String| {
                let on = only.is_none() == everywhere;
                PaperButton {
                    key: if everywhere { "everywhere" } else { "only here" }.into(),
                    size: ControlSize::Small,
                    variant: if on { PaperButtonVariant::Primary } else { PaperButtonVariant::Text },
                    pressed: Some(on),
                    on_click: Action::new(Act::Everywhere(everywhere)),
                    children: nodes![words],
                    ..Default::default()
                }
            };
            scope.extend(nodes![
                quiet(self.say("search.in")),
                button(true, self.say("search.everywhere")),
                button(false, self.say_of("files.named", &short(&name)))
            ]);
        }
        if !away.is_empty() {
            let names: Vec<_> = away.iter().map(|own| own.info.name.as_str()).collect();
            scope.push(quiet(WORDS.get(&self.lang, "search.away", &[("computers", &names.join(", "))])).into());
        }
        let (title, icon, empty, note) = match shows {
            RECENT => ("recents.title", "schedule", "recents.empty", self.say("recents.emptyNote")),
            STARRED => ("starred.title", "star", "starred.empty", self.say("starred.emptyNote")),
            _ => ("search.title", "search_off", "search.empty", WORDS.get(&self.lang, "search.emptyNote", &[("words", &short(&words))])),
        };
        let mut children = vec![self.bar(vec![Crumb { value: String::new(), label: self.say(title) }], "", Vec::new())];
        if !scope.is_empty() {
            let padding_x = Some(PaperSpacing::Full);
            children.push(PaperFlex { key: "scope".into(), padding: PaperSpacing::Half, padding_x, ..row(PaperSpacing::Half, scope) }.into());
        }
        let view = PaperFileView {
            key: shows.into(),
            label: self.say(title),
            sources: here.iter().map(|own| key(&own.info.id, FILE)).collect(),
            lists: here.iter().map(|own| key(&own.info.id, &list)).collect(),
            mode: self.mode(),
            sort: self.sort(),
            flat: true,
            date_label: if shows == RECENT { self.say("recents.date") } else { String::new() },
            on_sort: Action::new(Act::Sort),
            on_open: Action::new(Act::Open),
            on_delete: Action::new(Act::Trash),
            on_copy: Action::new(Act::Copy),
            on_undo: Action::new(Act::Undo),
            file_menu: self.file_menu(FileKind::File, 1),
            folder_menu: self.file_menu(FileKind::Folder, 1),
            several_menu: self.file_menu(FileKind::File, 2),
            file_tools: self.file_tools(),
            space_menu: if self.finding.is_none() { nodes![self.find_item()] } else { Vec::new() },
            empty: nodes![PaperEmptyState { icon: icon.into(), title: self.say(empty), description: note, ..Default::default() }],
            ..Default::default()
        };
        children.push(view.into());
        children
    }

    /// What was deleted, from every place of every computer.
    fn trash(&self, computers: &[Computer]) -> Vec<Node> {
        let here = computers.iter().filter(|computer| computer.away.is_none());
        let lists = here.flat_map(|computer| {
            computer.state.places.iter().filter(|place| place.available).map(move |place| key(&computer.info.id, &format!("{TRASH}/{}", place.id)))
        });
        let back = || self.item("restore_from_trash", "trash.putBack", "", Act::PutBack);
        let delete = || PaperContextMenuItem { danger: true, ..self.item("delete_forever", "trash.delete", "Delete", Act::AskEmpty) };
        let menu = || nodes![back(), PaperSeparator::default(), delete()];
        let empty = PaperButton { icon: false, ..self.tool("empty", "delete_forever", "trash.empty", Act::AskEmpty) };
        nodes![
            self.bar(
                vec![Crumb { value: String::new(), label: self.say("trash.title") }],
                "",
                nodes![PaperButton { children: nodes![self.say("trash.empty")], ..empty }]
            ),
            PaperFileView {
                key: "trash".into(),
                label: self.say("trash.title"),
                lists: lists.collect(),
                mode: self.mode(),
                sort: self.sort(),
                flat: true,
                date_label: self.say("trash.deleted"),
                on_sort: Action::new(Act::Sort),
                on_delete: Action::new(Act::AskEmpty),
                file_menu: menu(),
                folder_menu: menu(),
                several_menu: menu(),
                empty: nodes![PaperEmptyState {
                    icon: "delete".into(),
                    title: self.say("trash.isEmpty"),
                    description: self.say("trash.emptyNote"),
                    ..Default::default()
                }],
                ..Default::default()
            }
        ]
    }

    /// What to show first for linking a folder: the home folder of the computer whose files are shown.
    pub fn ask_link(&mut self, computers: &[Computer]) {
        let shown = find(computers, &self.liking.place).map(|(own, _)| own).filter(|own| own.away.is_none());
        let at = home_of(shown.unwrap_or(&computers[0]));
        self.dialogs.push_back(Dialog::Link { at, chosen: Vec::new() });
    }

    fn link_dialog(&self, computers: &[Computer], at: &str, chosen: &[FileRef]) -> Node {
        let several = computers.len() > 1;
        let (id, path) = place_of(at);
        let computer = computers.iter().find(|own| own.info.id == id && own.away.is_none());
        let step = |value: String, label: String| Crumb { value, label };
        let mut steps = if several { vec![step(String::new(), self.say("link.computers"))] } else { Vec::new() };
        let here = |steps: &[Crumb]| steps.last().map(|own| own.label.clone()).unwrap_or_default();
        let mut tools = Vec::new();
        let inside: Node = match computer {
            Some(computer) => {
                steps.push(step(key(id, ""), computer.info.name.clone()));
                let ends = path.match_indices('/').map(|(end, _)| &path[..end]).chain([path]).filter(|path| !path.is_empty());
                steps.extend(ends.map(|path| step(key(id, path), split(path).1.into())));
                tools.push(self.tool("home", "home", "link.home", Act::LinkGo(Some(home_of(computer)))).into());
                PaperFileView {
                    key: format!("folders {id}"),
                    label: here(&steps),
                    lists: vec![key(id, HOST)],
                    folder: path.into(),
                    flat: true,
                    on_choose: Action::new(Act::LinkChoose),
                    on_open: Action::new(Act::LinkOpen),
                    on_up: Action::new(Act::LinkUp),
                    empty: nodes![PaperEmptyState {
                        icon: "folder_open".into(),
                        title: self.say("link.empty"),
                        description: self.say("link.emptyNote"),
                        ..Default::default()
                    }],
                    ..Default::default()
                }
                .into()
            }
            None => {
                let item =
                    |own: &Computer| PaperListItem { value: home_of(own), icon: own.info.icon.clone(), children: own.info.name.clone(), ..Default::default() };
                let children = computers.iter().filter(|own| own.away.is_none()).map(|own| item(own).into()).collect();
                PaperList {
                    key: "computers".into(),
                    full_width: true,
                    borderless: true,
                    scrollable: true,
                    on_value_change: Action::new(Act::LinkGo(None)),
                    children,
                    ..Default::default()
                }
                .into()
            }
        };
        let words = match chosen {
            _ if computer.is_none() => self.say("link.link"),
            [] => self.say_of("link.named", &short(&here(&steps))),
            [file] => self.say_of("link.named", &short(split(&file.path).1)),
            files => WORDS.get(&self.lang, "link.count", &[("count", &files.len())]),
        };
        let way = PaperBreadcrumbs {
            key: "way".into(),
            label: self.say("files.path"),
            items: steps,
            on_navigate: Action::new(Act::LinkGo(None)),
            ..Default::default()
        };
        let way = PaperFlex { direction: FlexDirection::Row, align: Align::Center, grow: true, children: nodes![way], ..Default::default() };
        let mut bar = nodes![way];
        bar.extend(tools);
        let note = PaperText { preset: PaperTextPreset::Caption, color: Some(PaperColor::TextMuted), children: self.say("link.note"), ..Default::default() };
        PaperModal {
            key: "link".into(),
            title: self.say("places.link"),
            size: ModalSize::Large,
            fill: true,
            on_close: Action::new(Act::CloseDialog),
            children: nodes![
                PaperFlex { key: "way".into(), padding: PaperSpacing::Half, ..row(PaperSpacing::Half, bar) },
                PaperSeparator::default(),
                PaperFlex { key: "inside".into(), grow: true, children: vec![inside], ..Default::default() },
                PaperSeparator::default(),
                PaperFlex { key: "note".into(), padding: PaperSpacing::Threefourths, children: nodes![note], ..Default::default() }
            ],
            footer: nodes![
                PaperButton {
                    key: "cancel".into(),
                    variant: PaperButtonVariant::Text,
                    on_click: Action::new(Act::CloseDialog),
                    children: nodes![self.say("common.cancel")],
                    ..Default::default()
                },
                PaperButton {
                    key: "link".into(),
                    variant: PaperButtonVariant::Primary,
                    disabled: computer.is_none(),
                    on_click: Action::new(Act::Link),
                    children: nodes![words],
                    ..Default::default()
                }
            ],
            ..Default::default()
        }
        .into()
    }

    fn dialog(&self, computers: &[Computer]) -> Option<Node> {
        let button = |key: &str, variant: PaperButtonVariant, words: &str, act: Act| PaperButton {
            key: key.into(),
            variant,
            on_click: Action::new(act),
            children: nodes![self.say(words)],
            ..Default::default()
        };
        let cancel = button("cancel", PaperButtonVariant::Text, "common.cancel", Act::CloseDialog);
        let (title, words, footer) = match self.dialogs.front()? {
            Dialog::Link { at, chosen } => return Some(self.link_dialog(computers, at, chosen)),
            Dialog::Guard { .. } => return self.guard_dialog(computers),
            Dialog::Forget { computer, id } => {
                let own = computers.iter().find(|own| own.info.id == *computer).and_then(|own| own.state.guarded.iter().find(|own| own.id == *id))?;
                let name = self.name_of(computers, &key(computer, &own.place), &own.path);
                (
                    self.say_of("backups.forgetTitle", &name),
                    self.say("backups.forgetBody"),
                    nodes![
                        cancel,
                        button("delete", PaperButtonVariant::Danger, "versions.removeNow", Act::Change(computer.clone(), id.clone(), Guarding::Forget))
                    ],
                )
            }
            Dialog::ToAlbum { files, name } => return Some(self.add_dialog(files.len(), name)),
            Dialog::RenameAlbum { name, .. } => return Some(self.rename_dialog(name)),
            Dialog::DeleteAlbum(album) => (
                self.say_of("albums.deleteTitle", &short(&album.name)),
                self.say("albums.deleteNote"),
                nodes![cancel, button("delete", PaperButtonVariant::Danger, "albums.delete", Act::Delete)],
            ),
            Dialog::Remove { .. } => (
                self.say("versions.removeTitle"),
                self.say("versions.removeBody"),
                nodes![cancel, button("delete", PaperButtonVariant::Danger, "versions.removeNow", Act::Remove)],
            ),
            Dialog::Taken { names, .. } => (
                match names.as_slice() {
                    [name] => self.say_of("taken.titleNamed", name),
                    _ => WORDS.get(&self.lang, "taken.title", &[("count", &names.len())]),
                },
                WORDS.get(&self.lang, "taken.body", &[("count", &names.len())]),
                nodes![
                    cancel,
                    button("replace", PaperButtonVariant::Danger, "taken.replace", Act::Taken(Taken::Replace)),
                    button("both", PaperButtonVariant::Primary, "taken.keepBoth", Act::Taken(Taken::Both))
                ],
            ),
            Dialog::Delete { paths, why, .. } => (
                WORDS.get(&self.lang, "files.deleteTitle", &[("what", &self.what(paths))]),
                WORDS.get(&self.lang, "files.deleteBody", &[("why", why)]),
                nodes![cancel, button("delete", PaperButtonVariant::Danger, "common.delete", Act::Delete)],
            ),
            Dialog::Empty(files) => (
                if files.is_empty() { self.say("trash.emptyTitle") } else { WORDS.get(&self.lang, "trash.deleteTitle", &[("count", &files.len())]) },
                self.say("trash.deleteBody"),
                nodes![cancel, button("delete", PaperButtonVariant::Danger, "common.delete", Act::Delete)],
            ),
        };
        let words = PaperText { preset: PaperTextPreset::Body, children: words, ..Default::default() };
        Some(
            PaperModal {
                key: "dialog".into(),
                title,
                size: ModalSize::Small,
                on_close: Action::new(Act::CloseDialog),
                children: nodes![words],
                footer,
                ..Default::default()
            }
            .into(),
        )
    }
}
