//! What the photos of a computer add up to, for putting the collections of all of them together.
use std::collections::BTreeMap;

use pictures::Special;
use serde::{Deserialize, Serialize};

use super::{
    cities::{self, City, Named},
    which::{Area, Marked, One, Which, copies, day_of},
};
use crate::recognize::{Found, Person, TOPICS};

/// An album is shown by so many of its photos.
pub const TILES: usize = 4;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Sum {
    /// All of its places were looked through.
    pub known: bool,
    pub groups: Vec<Group>,
    pub cities: Vec<(City, Named)>,
    /// Kinds, cameras, topics, and those that are starred, copies or new. Only those there are.
    pub some: Vec<(Which, usize)>,
    /// Every album this computer knows of, and those that were deleted.
    pub albums: Vec<Album>,
    /// Who's in them, and everyone who has or had a name.
    pub found: Vec<Found>,
    pub persons: Vec<Person>,
    /// Why that isn't all.
    pub trouble: Option<String>,
}

/// The photos of one day in one area.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(from = "Packed", into = "Packed")]
pub struct Group {
    pub day: i32,
    pub area: Option<Area>,
    pub city: Option<City>,
    pub is_screenshots: bool,
    pub count: usize,
    /// When the last one was taken.
    pub last: i64,
}

/// There are thousands of them.
type Packed = (i32, Option<Area>, Option<City>, bool, usize, i64);

impl From<Packed> for Group {
    fn from((day, area, city, is_screenshots, count, last): Packed) -> Self {
        Self { day, area, city, is_screenshots, count, last }
    }
}

impl From<Group> for Packed {
    fn from(own: Group) -> Self {
        (own.day, own.area, own.city, own.is_screenshots, own.count, own.last)
    }
}

/// What an album is called, the way v0.5 keeps it with every part of it. The last change of any part counts,
/// so a computer that was off says nothing old.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AlbumInfo {
    pub id: String,
    pub name: String,
    pub changed: u64,
    pub deleted: bool,
}

/// The part of an album that's on one computer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Album {
    #[serde(flatten)]
    pub info: AlbumInfo,
    pub count: usize,
    /// When the last few were taken.
    pub last: Vec<i64>,
}

pub fn of(all: &[One], marked: &Marked, infos: Vec<AlbumInfo>, lang: &str) -> Sum {
    let mut groups: BTreeMap<_, (usize, i64)> = BTreeMap::new();
    let mut cameras: BTreeMap<&str, usize> = BTreeMap::new();
    for own in all {
        let key = (day_of(own.photo.taken), own.area(), own.photo.at.and_then(|at| at.city), own.is_screenshot());
        let group = groups.entry(key).or_insert((0, i64::MIN));
        *group = (group.0 + 1, group.1.max(own.photo.taken));
        if let Some(camera) = &own.photo.camera {
            *cameras.entry(camera).or_default() += 1;
        }
    }
    let of = |which: &Which| all.iter().zip(which.of(all, marked)).filter(|own| own.1.is_some()).map(|own| own.0.photo.taken).collect::<Vec<_>>();
    let kinds = [Special::Selfie, Special::Portrait, Special::Panorama, Special::Screenshot].map(Which::Kind);
    let mut some: Vec<_> =
        kinds.into_iter().chain([Which::Starred, Which::Added]).chain(TOPICS.map(Which::Topic)).map(|which| (of(&which).len(), which)).collect();
    some.push((copies(all).iter().map(Vec::len).sum(), Which::Copies));
    some.extend(cameras.into_iter().map(|(name, count)| (count, Which::Camera(name.into()))));
    let albums = infos.into_iter().map(|info| {
        let mut last = if info.deleted { Vec::new() } else { of(&Which::Album(info.id.clone())) };
        let count = last.len();
        last.sort_unstable_by(|a, b| b.cmp(a));
        last.truncate(TILES);
        Album { info, count, last }
    });
    Sum {
        known: true,
        cities: cities::named(groups.keys().filter_map(|own| own.2).collect(), lang),
        some: some.into_iter().filter(|own| own.0 > 0).map(|(count, which)| (which, count)).collect(),
        albums: albums.collect(),
        groups: groups.into_iter().map(|((day, area, city, is_screenshots), (count, last))| Group { day, area, city, is_screenshots, count, last }).collect(),
        found: marked.recognized.everyone.found(),
        persons: marked.recognized.everyone.persons(),
        trouble: None,
    }
}
