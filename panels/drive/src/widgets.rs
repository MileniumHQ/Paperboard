//! What Home shows of Drive. Each widget is about every computer, as Drive is one.
use std::collections::HashMap;

use paper::{
    everywhere::key,
    lang::{lately, size},
    widget::Shown,
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    window::{Computer, title_of},
    words::{Few, Kind, Look, RECENT, STARRED, Seen},
};

pub const STORAGE: &str = "storage";
pub const RECENTS: &str = "recents";
pub const DROP: &str = "drop";

#[derive(Serialize, Deserialize)]
pub enum Act {
    Open,
    /// Drive opens with the `FilesOffered` that are the value, and asks where they go.
    Offer,
}

/// How full a disk is.
#[derive(Debug, PartialEq)]
struct Room {
    id: String,
    name: String,
    free: u64,
    total: u64,
}

impl Room {
    fn used(&self) -> f32 {
        self.total.saturating_sub(self.free) as f32 / self.total as f32
    }

    fn tone(&self) -> PaperRole {
        match self.used() {
            0.9.. => PaperRole::Danger,
            0.8.. => PaperRole::Warning,
            _ => PaperRole::Success,
        }
    }
}

fn say(shown: &Shown, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
    WORDS.get(&shown.lang, key, values)
}

/// Those that answer, in an order that's the same on each of them.
fn answering(computers: &[Computer]) -> Vec<&Computer> {
    let mut all: Vec<_> = computers.iter().filter(|own| own.away.is_none()).collect();
    all.sort_by_key(|own| (&own.info.name, &own.info.id));
    all
}

/// Every disk once. Drive's own folder names the one it's on, and a linked folder only one that nothing else is on.
fn rooms(lang: &str, computers: &[Computer]) -> Vec<Room> {
    let rank = |kind: Kind| [Kind::Own, Kind::Disk, Kind::Folder].iter().position(|own| *own == kind);
    let places = answering(computers).into_iter().flat_map(|own| own.state.places.iter().map(move |place| (own, place)));
    let mut places: Vec<_> = places.filter(|(_, place)| place.available).collect();
    places.sort_by_key(|(_, place)| rank(place.kind));
    let mut known = HashMap::new();
    let mut rooms = Vec::new();
    for (computer, place) in places {
        let (Some(free), Some(total)) = (place.free, place.total.filter(|total| *total > 0)) else { continue };
        let id = key(&computer.info.id, &place.id);
        let disk = place.volume.map_or_else(|| id.clone(), |volume| format!("{} {volume}", computer.info.id));
        if known.insert(disk, ()).is_none() {
            rooms.push(Room { id, name: title_of(lang, computers, computer, place), free, total });
        }
    }
    rooms
}

fn look_of(shown: &Shown) -> Option<Look> {
    let of = match shown.ask.id.as_str() {
        STORAGE | DROP => return None,
        RECENTS => RECENT,
        _ => STARRED,
    };
    Some(Look::Few { of: of.into(), lang: shown.lang.clone() })
}

/// What it shows that's found out only for whoever looks.
pub fn looks(shown: &Shown, computers: &[Computer]) -> Vec<(String, Look)> {
    look_of(shown).map(|look| computers.iter().map(|own| (own.info.id.clone(), look.clone())).collect()).unwrap_or_default()
}

pub fn draw(shown: &Shown, computers: &[Computer]) -> Node {
    if shown.ask.id == DROP {
        return PaperWidgetDrop {
            icon: "upload".into(),
            label: say(shown, "widget.addFiles", &[]),
            on_offer: Action::new(Act::Offer),
            children: say(shown, "widget.dropFiles", &[]),
        }
        .into();
    }
    let press = PaperWidget { on_press: Action::new(Act::Open), press_label: say(shown, "widget.open", &[]), ..Default::default() };
    let Some(look) = look_of(shown) else { return storage(shown, &rooms(&shown.lang, computers), press) };
    let is_recent = shown.ask.id == RECENTS;
    let (title, icon) = if is_recent { ("widget.recentFiles", "schedule") } else { ("starred.title", "star") };
    let press = PaperWidget { title: say(shown, title, &[]), icon: icon.into(), ..press };
    let answers: Vec<_> = answering(computers)
        .into_iter()
        .filter_map(|own| match own.seen(&look)? {
            Seen::Few(files) => Some((&own.info.id, files)),
            _ => None,
        })
        .collect();
    let mut files: Vec<_> =
        answers.iter().filter_map(|(id, files)| Some((*id, files.as_ref().ok()?))).flat_map(|(id, all)| all.iter().map(move |own| (id, own))).collect();
    if files.is_empty() {
        let failed = answers.iter().find_map(|(_, files)| files.as_ref().err());
        let message = match failed {
            _ if answers.is_empty() => return loading(shown, press),
            Some(why) => PaperWidgetMessage {
                title: say(shown, if is_recent { "recents.failed" } else { "starred.failed" }, &[]),
                description: why.clone(),
                hint: why.clone(),
                tone: Some(PaperRole::Danger),
                ..Default::default()
            },
            None => {
                let [title, description] = if is_recent { ["recents.empty", "recents.emptyNote"] } else { ["starred.empty", "widget.starredEmptyNote"] };
                PaperWidgetMessage { title: say(shown, title, &[]), description: say(shown, description, &[]), ..Default::default() }
            }
        };
        return PaperWidget { children: nodes![message], ..press }.into();
    }
    if is_recent {
        files.sort_by_key(|(_, file)| std::cmp::Reverse(file.at));
    }
    let row = |(computer, file): (&String, &Few)| WidgetRow {
        key: key(computer, &file.path),
        label: file.name.clone(),
        detail: match (is_recent, file.size) {
            (true, _) => file.at.map(lately).unwrap_or_default(),
            (false, Some(own)) => size(&shown.lang, own),
            (false, None) => say(shown, "widget.folder", &[]),
        },
        ..Default::default()
    };
    PaperWidget { children: nodes![PaperWidgetRows { rows: files.into_iter().map(row).collect() }], ..press }.into()
}

/// Nobody can do anything with it yet.
fn loading(shown: &Shown, own: PaperWidget) -> Node {
    let message = PaperWidgetMessage { title: say(shown, "widget.loading", &[]), ..Default::default() };
    PaperWidget { on_press: Action::default(), children: nodes![message], ..own }.into()
}

fn storage(shown: &Shown, rooms: &[Room], press: PaperWidget) -> Node {
    let lang = &shown.lang;
    let own = PaperWidget { title: say(shown, "widget.storage", &[]), icon: "hard_drive".into(), ..press };
    let free = |room: &Room| say(shown, "places.free", &[("size", &size(lang, room.free))]);
    let stat = |room: &Room| {
        let total = size(lang, room.total);
        let caption = if rooms.len() > 1 {
            say(shown, "widget.ofTotalNamed", &[("name", &room.name), ("total", &total)])
        } else {
            say(shown, "widget.ofTotal", &[("total", &total)])
        };
        Node::from(PaperWidgetStat { value: free(room), caption, meter: Some(room.used()), meter_tone: room.tone(), ..Default::default() })
    };
    let detail = nodes![say(shown, "widget.disks", &[("count", &rooms.len())])];
    match rooms.len() {
        0 => loading(shown, own),
        1 => PaperWidget { children: vec![stat(&rooms[0])], ..own }.into(),
        // A tall one has room for a meter for each
        2 if shown.is_tall() => PaperWidget { detail, children: rooms.iter().map(stat).collect(), ..own }.into(),
        _ => {
            let row =
                |room: &Room| WidgetRow { key: room.id.clone(), label: room.name.clone(), detail: free(room), tone: Some(room.tone()), ..Default::default() };
            PaperWidget { detail, children: nodes![PaperWidgetRows { rows: rooms.iter().map(row).collect() }], ..own }.into()
        }
    }
}
