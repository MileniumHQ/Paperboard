//! Which photos a list or a collection has, said the same way to every computer.
use std::collections::{HashMap, HashSet};

use jiff::Timestamp;
use pictures::{Special, Spot};
use serde::{Deserialize, Serialize};

use super::{
    Known, Photo,
    cities::{City, plain},
};
use paper::FileHeadings;

use crate::kept::Entry;

pub const DAY: i64 = 24 * 60 * 60 * 1000;
/// Those that came in for so long are the ones added recently.
const ADDED: i64 = 30 * DAY;
const EARTH: f64 = 6371.;
/// What's farther from home than this, in kilometers, is away.
const AWAY: f64 = 80.;
/// A degree is cut into so many areas. One is about 20 km across, as a home is a town and what's around it.
const PARTS: f64 = 5.;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Which {
    All,
    /// Taken in or near one of these.
    Cities(Vec<City>),
    Kind(Special),
    Camera(String),
    /// The last ones that came in, by when they did.
    Added,
    /// Those there are twice.
    Copies,
    Starred,
    /// By its ID.
    Album(String),
    /// Those of a day. A screenshot isn't of one.
    Day(i32),
    Trip(Trip),
    /// Taken in any of these spans of time. South of the equator they're others, as the seasons are.
    Dates {
        north: Vec<(i64, i64)>,
        south: Vec<(i64, i64)>,
    },
    /// Taken on these days of the week. Monday is 0.
    Weekdays(Vec<i32>),
    /// Each of these words is in the path.
    Words(String),
    Any(Vec<Self>),
    Every(Vec<Self>),
}

/// Days in a row away from home.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Trip {
    pub from: i32,
    pub to: i32,
    pub home: Area,
}

impl Trip {
    /// Those that don't say where they were taken were taken there too. A screenshot is of no place.
    pub fn has(&self, day: i32, area: Option<Area>, screenshot: bool) -> bool {
        !screenshot && (self.from..=self.to).contains(&day) && area.is_none_or(|area| area.is_away(self.home))
    }
}

/// A square of the world that something is in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Area(i16, i16);

impl Area {
    pub fn of(spot: Spot) -> Self {
        Self((spot.latitude * PARTS).round() as i16, (spot.longitude * PARTS).round() as i16)
    }

    pub fn is_away(self, from: Self) -> bool {
        let place = |own: Self| [own.0, own.1].map(|part| (f64::from(part) / PARTS).to_radians());
        let ([north, east], [other, there]) = (place(self), place(from));
        let half = |angle: f64| (angle / 2.).sin().powi(2);
        let across = half(there - east) * north.cos() * other.cos();
        2. * EARTH * (half(other - north) + across).sqrt().min(1.).asin() >= AWAY
    }
}

/// A day, by how many there were since 1970. A photo's time is what a clock showed, and so is its day.
pub fn day_of(taken: i64) -> i32 {
    taken.div_euclid(DAY) as i32
}

#[derive(Clone, Copy)]
pub(super) struct One<'a> {
    pub place: &'a str,
    pub path: &'a str,
    pub known: &'a Known,
    pub photo: &'a Photo,
}

impl One<'_> {
    pub fn is_screenshot(&self) -> bool {
        self.photo.kinds.contains(&Special::Screenshot)
    }

    pub fn area(&self) -> Option<Area> {
        self.photo.at.map(|at| Area::of(at.spot))
    }
}

/// What's kept of files beside them: those with a star, and those in albums.
#[derive(Default)]
pub struct Marked {
    pub starred: Vec<Entry>,
    pub albums: Vec<Entry>,
}

fn paths<'a>(kept: impl Iterator<Item = &'a Entry>) -> HashSet<(&'a str, &'a str)> {
    kept.filter(|own| own.trash.is_none()).map(|own| (own.place.as_str(), own.path.as_str())).collect()
}

/// Those there are more than once, each with its copies. The one that came first is the one to keep.
pub fn copies<'a>(all: &[One<'a>]) -> Vec<Vec<One<'a>>> {
    let mut same: HashMap<_, Vec<_>> = HashMap::new();
    // Two photos never have all of these in common by chance
    all.iter().for_each(|own| same.entry((own.photo.taken, own.known.size, own.photo.width, own.photo.height)).or_default().push(*own));
    let mut same: Vec<_> = same.into_values().filter(|own| own.len() > 1).collect();
    same.iter_mut().for_each(|own| own.sort_by_key(|own| (own.photo.added, own.place, own.path)));
    same
}

impl Which {
    /// What they're under. Those that were searched for by name aren't in the order of when they were taken.
    pub fn headings(&self) -> FileHeadings {
        match self {
            Self::Words(_) => FileHeadings::Nothing,
            Self::Every(all) if all.iter().any(|own| matches!(own, Self::Words(_))) => FileHeadings::Nothing,
            Self::Added => FileHeadings::Nothing,
            Self::Copies => FileHeadings::Moment,
            _ => FileHeadings::Month,
        }
    }

    /// Whether each of these is one of them.
    pub(super) fn of(&self, all: &[One], marked: &Marked) -> Vec<bool> {
        let each = |is: &dyn Fn(&One) -> bool| all.iter().map(is).collect();
        let join = |some: &[Self], begin: bool, how: fn(bool, bool) -> bool| {
            let join = |own: Vec<bool>, next: &Self| own.into_iter().zip(next.of(all, marked)).map(|(a, b)| how(a, b)).collect();
            some.iter().fold(vec![begin; all.len()], join)
        };
        match self {
            Self::All => vec![true; all.len()],
            Self::Cities(some) => each(&|own| own.photo.at.and_then(|at| at.city).is_some_and(|city| some.contains(&city))),
            Self::Kind(kind) => each(&|own| own.photo.kinds.contains(kind)),
            Self::Camera(camera) => each(&|own| own.photo.camera.as_ref() == Some(camera)),
            Self::Added => {
                let since = Timestamp::now().as_millisecond() - ADDED;
                each(&|own| own.photo.added >= since)
            }
            Self::Copies => {
                let copies = copies(all);
                let some: HashSet<_> = copies.iter().flatten().map(|own| (own.place, own.path)).collect();
                each(&|own| some.contains(&(own.place, own.path)))
            }
            Self::Starred => {
                let some = paths(marked.starred.iter());
                each(&|own| some.contains(&(own.place, own.path)))
            }
            Self::Album(id) => {
                let some = paths(marked.albums.iter().filter(|own| own.album.as_ref() == Some(id)));
                each(&|own| some.contains(&(own.place, own.path)))
            }
            Self::Day(day) => each(&|own| day_of(own.photo.taken) == *day && !own.is_screenshot()),
            Self::Trip(trip) => each(&|own| trip.has(day_of(own.photo.taken), own.area(), own.is_screenshot())),
            Self::Dates { north, south } => each(&|own| {
                let spans = if own.photo.at.is_some_and(|at| at.spot.latitude < 0.) { south } else { north };
                spans.iter().any(|(from, to)| (*from..*to).contains(&own.photo.taken))
            }),
            // 1970 began on a Thursday
            Self::Weekdays(days) => each(&|own| days.contains(&(day_of(own.photo.taken) + 3).rem_euclid(7))),
            Self::Words(words) => {
                let words: Vec<_> = words.split_whitespace().map(|own| plain(own).to_lowercase()).collect();
                each(&|own| {
                    let path = plain(own.path).to_lowercase();
                    words.iter().all(|word| path.contains(word))
                })
            }
            Self::Any(some) => join(some, false, |a, b| a || b),
            Self::Every(some) => join(some, true, |a, b| a && b),
        }
    }
}
