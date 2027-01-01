//! Asks where files go that were let go on Drive's widget: a folder in a place of any computer.
use folders::{short, split};
use paper::{
    everywhere::{Away, key},
    *,
};

use crate::{
    WORDS,
    host::parts,
    window::{Act, Computer, Window, find, icon_of, places_of, title_of},
    words::{COMPUTERS, FOLDERS, Kind, OWN, Place},
};

/// Where it stands.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Adding {
    pub offered: FilesOffered,
    /// By its key. At the top, where all of them are, it's empty.
    pub place: String,
    pub folder: String,
    /// The paths that are chosen there. At the top they're places.
    pub chosen: Vec<String>,
}

fn takes(computer: &Computer, place: &Place) -> bool {
    computer.away.is_none() && place.available
}

impl Adding {
    pub fn new(offered: FilesOffered, computer: &str) -> Self {
        Self { offered, place: key(computer, OWN), ..Default::default() }
    }

    /// The names on the way there, below the top.
    fn steps(&self, title: String) -> Vec<String> {
        if self.place.is_empty() { Vec::new() } else { [title].into_iter().chain(parts(&self.folder).map(String::from)).collect() }
    }

    /// Goes back to where this many of those are left, with the next one chosen.
    pub fn back_to(&mut self, step: usize) {
        let Some(count) = step.checked_sub(1) else {
            self.chosen = vec![std::mem::take(&mut self.place)];
            self.folder.clear();
            return;
        };
        let steps: Vec<&str> = parts(&self.folder).collect();
        let (folder, next) = (steps[..count.min(steps.len())].join("/"), steps[..(count + 1).min(steps.len())].join("/"));
        (self.folder, self.chosen) = (folder, vec![next]);
    }

    pub fn open(&mut self, path: String) {
        self.chosen.clear();
        *if self.place.is_empty() { &mut self.place } else { &mut self.folder } = path;
    }

    /// The place and folder they go to: what's chosen, or else what's open.
    pub fn target(&self) -> (String, String) {
        match self.chosen.as_slice() {
            [place] if self.place.is_empty() => (place.clone(), String::new()),
            [folder] => (self.place.clone(), folder.clone()),
            _ => (self.place.clone(), self.folder.clone()),
        }
    }

    /// A place may go while it's open, such as a disk that's pulled out.
    pub fn stays(&mut self, computers: &[Computer]) {
        let is_there = |(computer, place): (&Computer, Place)| takes(computer, &place) || computer.away == Some(Away::Connecting);
        if !self.place.is_empty() && !find(computers, &self.place).is_some_and(is_there) {
            (self.place, self.folder, self.chosen) = Default::default();
        }
    }
}

impl Window {
    /// "3 files", "“Notes.txt”" or "a folder and 2 files".
    fn what_is_added(&self, offered: &FilesOffered) -> String {
        let is_top = |path: &&str| !path.contains('/');
        let files: Vec<_> = offered.files.iter().map(|file| file.path.as_str()).filter(is_top).collect();
        let folders: Vec<_> = offered.folders.iter().map(String::as_str).filter(is_top).collect();
        let count = |key: &str, count: usize| WORDS.get(&self.lang, key, &[("count", &count)]);
        match (folders.as_slice(), files.as_slice()) {
            ([one], []) | ([], [one]) => self.named(one),
            ([], files) => count("add.files", files.len()),
            (folders, []) => count("add.folders", folders.len()),
            (folders, files) => {
                let (folders, files) = (count("add.folders", folders.len()), count("add.files", files.len()));
                WORDS.get(&self.lang, "add.foldersAndFiles", &[("folders", &folders), ("files", &files)])
            }
        }
    }

    pub fn add_files_dialog(&self, computers: &[Computer], adding: &Adding) -> Node {
        let title = |id: &str| find(computers, id).map(|(computer, place)| title_of(&self.lang, computers, computer, &place)).unwrap_or_default();
        let crumbs = adding.steps(title(&adding.place));
        let view = PaperFileView {
            flat: true,
            chosen: adding.chosen.clone(),
            on_open: Action::new(Act::AddOpen),
            on_choose: Action::new(Act::AddChoose),
            ..Default::default()
        };
        let empty = |icon: &str, title: &str, description: &str| {
            nodes![PaperEmptyState { icon: icon.into(), title: self.say(title), description: self.say(description), ..Default::default() }]
        };
        let view = match find(computers, &adding.place) {
            Some((computer, place)) => PaperFileView {
                key: format!("folders {}", adding.place),
                label: self.say_of("link.label", crumbs.last().map_or("", String::as_str)),
                lists: vec![key(&computer.info.id, &format!("{FOLDERS}/{}", place.id))],
                folder: adding.folder.clone(),
                on_up: Action::new(Act::AddStep(Some(crumbs.len() - 1))),
                empty: empty("folder_open", "link.empty", "add.noFoldersNote"),
                ..view
            },
            None => {
                let places = computers.iter().flat_map(|own| places_of(own).into_iter().map(move |place| (own, place)));
                let all: Vec<_> = places
                    .filter(|(computer, place)| takes(computer, place))
                    .map(|(computer, place)| {
                        // A linked folder looks like one unless it was given an icon, and the others have a symbol of their own
                        let icon = if place.kind == Kind::Folder && place.icon.is_none() { String::new() } else { icon_of(computers, computer, &place) };
                        (key(&computer.info.id, &place.id), title_of(&self.lang, computers, computer, &place), icon)
                    })
                    .collect();
                PaperFileView {
                    key: "places".into(),
                    label: self.say("add.places"),
                    lists: vec![key(&computers[0].info.id, &format!("{COMPUTERS}/{}", serde_json::to_string(&all).expect("names are JSON")))],
                    empty: empty("cloud_off", "add.noPlaces", "link.notConnected"),
                    ..view
                }
            }
        };
        let (place, folder) = adding.target();
        let name = if folder.is_empty() { title(&place) } else { split(&folder).1.into() };
        let words = if name.is_empty() { self.say("add.add") } else { self.say_of("add.addTo", &short(&name)) };
        let can = find(computers, &place).is_some_and(|(computer, place)| takes(computer, &place));
        PaperModal {
            key: "add".into(),
            title: WORDS.get(&self.lang, "add.title", &[("what", &self.what_is_added(&adding.offered))]),
            size: ModalSize::Large,
            fill: true,
            on_close: Action::new(Act::CloseDialog),
            children: nodes![
                PaperPageBar { title: self.say("add.places"), crumbs, on_navigate: Action::new(Act::AddStep(None)), ..Default::default() },
                PaperFlex { key: "inside".into(), grow: true, children: nodes![view], ..Default::default() }
            ],
            footer: nodes![
                self.cancel(),
                PaperButton { disabled: !can, children: nodes![words], ..self.button("add", PaperButtonVariant::Primary, "add.add", Act::Add) }
            ],
            ..Default::default()
        }
        .into()
    }
}
