//! What the photos of every computer make up by themselves: the days and trips they were taken on, the places
//! and the kinds. Albums are among them.
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap},
    ops::RangeInclusive,
};

use jiff::{Timestamp, tz::TimeZone};
use paper::{
    everywhere::key,
    lang::{day, days},
};
use pictures::Special;

use super::{
    asked::Known,
    cities::{City, Named},
    people::Someone,
    sum::{AlbumInfo, Group, Sum, TILES},
    which::{Area, DAY, Trip, Which, day_of},
};
use crate::{WORDS, recognize::Topic, words::COVER};

/// So many days are shown.
const DAYS: usize = 60;
/// So many days without a photo don't end a trip.
const QUIET: i32 = 3;
/// Fewer photos than this don't make one.
const LEAST: usize = 6;
/// Where home was is known by the photos of so many months before and after.
const NEAR: i32 = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Section {
    Days,
    People,
    Albums,
    Trips,
    Places,
    Kinds,
    More,
}

/// Photos that belong together.
#[derive(Clone, Debug, PartialEq)]
pub struct Collection {
    pub which: Which,
    pub section: Section,
    /// Empty for someone who has none.
    pub name: String,
    /// When it was, or where it is.
    pub note: String,
    pub icon: &'static str,
    pub count: usize,
    /// Its last photos, by what they're fetched by.
    pub covers: Vec<String>,
    pub album: Option<AlbumInfo>,
}

/// What's known of each computer's photos, by its ID.
pub type Sums = Vec<(String, Sum)>;

/// A group with the place of its computer.
type Here<'a> = (usize, &'a Group);

pub fn made(sums: &Sums, people: &[Someone], lang: &str) -> Vec<Collection> {
    let say = |key: &str| WORDS.get(lang, key, &[]);
    let groups: Vec<Here> = sums.iter().enumerate().flat_map(|(place, (_, sum))| sum.groups.iter().map(move |own| (place, own))).collect();
    let cities: HashMap<City, &Named> = sums.iter().flat_map(|(_, sum)| &sum.cities).map(|(city, named)| (*city, named)).collect();
    // The nth photo of a computer, which was taken then
    let cover = |place: usize, taken: i64, nth: usize, which: &Which| {
        key(&sums[place].0, &format!("{COVER}/{taken}/{nth}/{}", serde_json::to_string(which).expect("which photos is JSON")))
    };
    let of_groups = |which: Which, section: Section, icon: &'static str, some: &[Here]| {
        let last = some.iter().max_by_key(|own| own.1.last);
        let covers = last.map(|(place, own)| cover(*place, own.last, 0, &which)).into_iter().collect();
        let count = some.iter().map(|own| own.1.count).sum();
        Collection { which, section, name: String::new(), note: String::new(), icon, count, covers, album: None }
    };
    let mut all = Vec::new();

    let mut of_day: BTreeMap<i32, Vec<Here>> = BTreeMap::new();
    groups.iter().filter(|own| !own.1.is_screenshots).for_each(|own| of_day.entry(own.1.day).or_default().push(*own));
    for (number, some) in of_day.iter().rev().take(DAYS) {
        let own = of_groups(Which::Day(*number), Section::Days, "calendar_today", some);
        all.push(Collection { name: day(i64::from(*number) * DAY), ..own });
    }

    all.extend(people.iter().filter(|own| !own.is_hidden()).map(|own| Collection {
        which: own.which(),
        section: Section::People,
        name: own.name().into(),
        note: String::new(),
        icon: own.icon(),
        count: own.count,
        covers: vec![own.cover.clone()],
        album: None,
    }));

    let mut albums = Vec::new();
    for info in albums_of(sums) {
        let which = Which::Album(info.id.clone());
        let parts = sums.iter().enumerate().flat_map(|(place, (_, sum))| sum.albums.iter().filter(|own| own.info.id == info.id).map(move |own| (place, own)));
        let count = parts.clone().map(|own| own.1.count).sum();
        let mut last: Vec<_> = parts.flat_map(|(place, own)| own.last.iter().enumerate().map(move |(nth, taken)| (Reverse(*taken), place, nth))).collect();
        last.sort_unstable();
        // One photo is shown whole, and four in a square
        last.truncate(if last.len() < TILES { 1 } else { TILES });
        if count > 0 {
            let covers = last.iter().map(|(taken, place, nth)| cover(*place, taken.0, *nth, &which)).collect();
            let name = info.name.clone();
            let own = Collection { which, section: Section::Albums, name, note: String::new(), icon: "photo_album", count, covers, album: Some(info) };
            albums.push((last[0].0, own));
        }
    }
    albums.sort_by_key(|own| own.0);
    all.extend(albums.into_iter().map(|own| own.1));

    let named = |city: &City| cities.get(city).map(|own| own.name.as_str());
    for (trip, some, to) in trips(&groups) {
        let names: Vec<_> = to.iter().filter_map(named).collect();
        let name = match names[..] {
            [] => continue,
            [one] => one.to_string(),
            [one, other, ..] => WORDS.get(lang, "collections.twoCities", &[("one", &one), ("other", &other)]),
        };
        let own = of_groups(Which::Trip(trip), Section::Trips, "luggage", &some);
        all.push(Collection { name, note: days(i64::from(trip.from) * DAY, i64::from(trip.to) * DAY), ..own });
    }

    for (city, some) in by_city(&groups) {
        let Some(own) = cities.get(&city) else { continue };
        let region = if own.region == own.name { "" } else { &own.region };
        let note = [region, &own.country].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(", ");
        all.push(Collection { name: own.name.clone(), note, ..of_groups(Which::Cities(vec![city]), Section::Places, "location_on", &some) });
    }

    let of_some = |which: Which, section: Section, words: &str, icon: &'static str| {
        let count: usize = sums.iter().flat_map(|(_, sum)| &sum.some).filter(|own| own.0 == which).map(|own| own.1).sum();
        (count > 0).then(|| Collection { which, section, name: say(words), note: String::new(), icon, count, covers: Vec::new(), album: None })
    };
    all.extend(
        [
            of_some(Which::Kind(Special::Selfie), Section::Kinds, "kinds.selfies", "account_box"),
            of_some(Which::Kind(Special::Portrait), Section::Kinds, "kinds.portraits", "filter_vintage"),
            of_some(Which::Kind(Special::Panorama), Section::Kinds, "kinds.panoramas", "panorama_horizontal"),
            of_some(Which::Kind(Special::Screenshot), Section::Kinds, "kinds.screenshots", "screenshot"),
            of_some(Which::Starred, Section::More, "starred.title", "star"),
            of_some(Which::Added, Section::More, "collections.added", "download_done"),
            of_some(Which::Copies, Section::More, "collections.copies", "content_copy"),
            of_some(Which::Topic(Topic::Receipts), Section::More, "topics.receipts", "receipt_long"),
            of_some(Which::Topic(Topic::Documents), Section::More, "topics.documents", "description"),
            of_some(Which::Topic(Topic::Handwriting), Section::More, "topics.handwriting", "draw"),
            of_some(Which::Topic(Topic::Illustrations), Section::More, "topics.illustrations", "palette"),
            of_some(Which::Topic(Topic::QrCodes), Section::More, "topics.qrCodes", "qr_code"),
            of_some(Which::Topic(Topic::Maps), Section::More, "topics.maps", "map"),
        ]
        .into_iter()
        .flatten(),
    );
    all
}

/// All that photos can be searched by, besides when they were taken.
pub fn known(all: &[Collection], sums: &Sums) -> Vec<Known> {
    let named = [Section::People, Section::Albums, Section::Kinds, Section::More];
    let named = all.iter().filter(|own| named.contains(&own.section) && !own.name.is_empty()).map(|own| Known {
        icon: own.icon,
        which: own.which.clone(),
        names: vec![own.name.clone()],
    });
    let in_cities = |some: Vec<City>, names: Vec<String>| Known { icon: "location_on", which: Which::Cities(some), names };
    let (mut cities, mut wider) = (BTreeMap::new(), BTreeMap::new());
    for (city, own) in sums.iter().flat_map(|(_, sum)| &sum.cities) {
        cities.entry(*city).or_insert_with(|| in_cities(vec![*city], [&own.name].into_iter().chain(&own.also).cloned().collect()));
        // Two countries can have a region of the same name
        for (region, names) in [("", vec![&own.country, &own.country_also]), (&own.region, vec![&own.region])] {
            let all = wider.entry((&own.country_also, region)).or_insert_with(|| in_cities(Vec::new(), names.into_iter().cloned().collect()));
            if let Which::Cities(some) = &mut all.which
                && !some.contains(city)
            {
                some.push(*city);
            }
        }
    }
    let cameras: BTreeSet<&str> =
        sums.iter().flat_map(|(_, sum)| &sum.some).filter_map(|own| if let Which::Camera(name) = &own.0 { Some(name.as_str()) } else { None }).collect();
    let cameras = cameras.into_iter().map(|name| Known { icon: "photo_camera", which: Which::Camera(name.into()), names: vec![name.into()] });
    named.chain(cities.into_values()).chain(wider.into_values()).chain(cameras).collect()
}

/// The years that there are photos of.
pub fn years(sums: &Sums) -> RangeInclusive<i32> {
    let days = || sums.iter().flat_map(|(_, sum)| &sum.groups).map(|own| own.day);
    let year = |day: Option<i32>| (month_of(day.unwrap_or_default()) - 1) / 12;
    year(days().min())..=year(days().max())
}

/// The albums there are.
fn albums_of(sums: &Sums) -> Vec<AlbumInfo> {
    let mut all: BTreeMap<&str, &AlbumInfo> = BTreeMap::new();
    for own in sums.iter().flat_map(|(_, sum)| &sum.albums) {
        let known = all.entry(&own.info.id).or_insert(&own.info);
        if own.info.changed > known.changed {
            *known = &own.info;
        }
    }
    all.into_values().filter(|own| !own.deleted).cloned().collect()
}

/// The one with the most photos first.
fn by_city<'a>(groups: &[Here<'a>]) -> Vec<(City, Vec<Here<'a>>)> {
    let mut all: BTreeMap<City, Vec<Here>> = BTreeMap::new();
    for own in groups {
        if let Some(city) = own.1.city {
            all.entry(city).or_default().push(*own);
        }
    }
    let mut all: Vec<_> = all.into_iter().collect();
    all.sort_by_key(|(_, some)| Reverse(some.iter().map(|own| own.1.count).sum::<usize>()));
    all
}

fn month_of(day: i32) -> i32 {
    let date = Timestamp::from_millisecond(i64::from(day) * DAY).unwrap_or_default().to_zoned(TimeZone::UTC);
    i32::from(date.year()) * 12 + i32::from(date.month())
}

/// Where home was in each month that has a photo which says where it was taken: where photos were taken in
/// the most weeks around then, so that a long trip isn't one.
fn homes(groups: &[Here]) -> HashMap<i32, Area> {
    let mut weeks: BTreeMap<i32, BTreeMap<Area, BTreeSet<i32>>> = BTreeMap::new();
    for (_, own) in groups {
        if let Some(area) = own.area {
            weeks.entry(month_of(own.day)).or_default().entry(area).or_default().insert(own.day.div_euclid(7));
        }
    }
    let home = |month: i32| {
        let mut around: BTreeMap<Area, usize> = BTreeMap::new();
        for (area, weeks) in weeks.range(month - NEAR..=month + NEAR).flat_map(|(_, own)| own) {
            *around.entry(*area).or_default() += weeks.len();
        }
        around.into_iter().max_by_key(|own| own.1).map(|own| own.0)
    };
    weeks.keys().filter_map(|month| Some((*month, home(*month)?))).collect()
}

/// Days in a row away from home, which moves when people do. The last trip first, with its photos and the one or
/// two cities it's named after.
fn trips<'a>(groups: &[Here<'a>]) -> Vec<(Trip, Vec<Here<'a>>, Vec<City>)> {
    let homes = homes(groups);
    let mut placed: Vec<_> = groups.iter().filter_map(|own| Some((own.1, own.1.area?, *homes.get(&month_of(own.1.day))?))).collect();
    placed.sort_by_key(|own| own.0.last);
    let (mut all, mut was_home): (Vec<Trip>, bool) = (Vec::new(), false);
    // Too long without a photo ends a trip, and so does a day of that at home. A photo from home alone
    // doesn't, as not everyone went
    for (own, area, home) in placed {
        let day = day_of(own.last);
        if !area.is_away(home) {
            was_home = true;
            continue;
        }
        match all.last_mut() {
            Some(trip) if day - trip.to <= if was_home { 1 } else { QUIET + 1 } => trip.to = trip.to.max(day),
            _ => all.push(Trip { from: day, to: day, home }),
        }
        was_home = false;
    }
    let with_photos = |trip: Trip| {
        let some: Vec<Here> = groups.iter().filter(|own| trip.has(own.1.day, own.1.area, own.1.is_screenshots)).copied().collect();
        let there: Vec<_> = some.iter().filter(|own| own.1.area.is_some()).copied().collect();
        let count = |some: &[Here]| some.iter().map(|own| own.1.count).sum::<usize>();
        let cities = by_city(&there);
        // It's named after where most were taken, and another city that has a fourth of them
        let named = cities.iter().enumerate().filter(|(place, own)| *place == 0 || count(&own.1) * 4 >= count(&there)).map(|(_, own)| own.0);
        (count(&there) >= LEAST).then(|| (trip, some, named.take(2).collect()))
    };
    all.into_iter().rev().filter_map(with_photos).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MONTREAL: City = 1;
    const LAVAL: City = 2;
    const ROME: City = 3;
    const FLORENCE: City = 4;
    const TOKYO: City = 5;

    /// So many photos at noon of each of these days.
    fn on(days: &[&str], city: City, count: usize) -> Vec<Group> {
        let (latitude, longitude) = [(45.5, -73.57), (45.6, -73.7), (41.9, 12.5), (43.77, 11.25), (35.68, 139.69)][city as usize - 1];
        let area = Area::of(pictures::Spot { latitude, longitude });
        days.iter().map(|day| Group { area: Some(area), city: Some(city), ..nowhere(day, count) }).collect()
    }

    fn nowhere(day: &str, count: usize) -> Group {
        let last = format!("{day}T12:00Z").parse::<Timestamp>().unwrap().as_millisecond();
        Group { day: day_of(last), area: None, city: None, is_screenshots: false, count, last }
    }

    fn found(groups: Vec<Vec<Group>>) -> Vec<(Vec<City>, usize)> {
        let groups = groups.concat();
        let here: Vec<_> = groups.iter().map(|own| (0, own)).collect();
        trips(&here).into_iter().map(|(_, some, cities)| (cities, some.iter().map(|own| own.1.count).sum())).collect()
    }

    fn home() -> Vec<Group> {
        on(&["2024-01-05", "2024-02-05", "2024-03-05", "2024-05-02", "2024-07-30"], MONTREAL, 1)
    }

    #[test]
    fn trips_are_the_days_away_from_home_and_named_after_where_most_photos_are() {
        let rome = on(&["2024-05-10", "2024-05-11", "2024-05-14"], ROME, 4);
        assert_eq!(found(vec![home(), rome, on(&["2024-05-15"], FLORENCE, 5), on(&["2024-06-20"], LAVAL, 9)]), [(vec![ROME, FLORENCE], 17)]);
        // It comes home in between, and a few photos are no trip
        let twice = on(&["2024-05-01", "2024-05-03"], ROME, 6);
        assert_eq!(found(vec![home(), twice, on(&["2024-06-01"], TOKYO, 5)]), [(vec![ROME], 6), (vec![ROME], 6)]);
        // Someone else's photo at home, on a day of the trip
        let mut other = on(&["2024-05-10"], MONTREAL, 1);
        other[0].last += 8 * 60 * 60 * 1000;
        assert_eq!(found(vec![home(), on(&["2024-05-10", "2024-05-11"], ROME, 6), other]), [(vec![ROME], 12)]);
        // A week without a photo
        assert_eq!(found(vec![home(), on(&["2024-05-10", "2024-05-18"], ROME, 6)]).len(), 2);
    }

    #[test]
    fn photos_that_dont_say_where_they_were_go_along_on_a_trip() {
        let rome = on(&["2024-05-10", "2024-05-12"], ROME, 4);
        let screenshot = Group { is_screenshots: true, ..nowhere("2024-05-11", 1) };
        assert_eq!(found(vec![home(), rome, vec![nowhere("2024-05-11", 1), nowhere("2024-05-20", 1), screenshot]]), [(vec![ROME], 9)]);
        assert_eq!(found(vec![vec![nowhere("2024-05-11", 20)]]), []);
    }

    #[test]
    fn home_moves_with_the_people() {
        let days = ["2025-01-05", "2025-02-05", "2025-03-05", "2025-04-05", "2025-05-05", "2025-06-05", "2025-07-05"];
        assert_eq!(found(vec![home(), on(&days, TOKYO, 3), on(&["2025-06-20"], MONTREAL, 7)]), [(vec![MONTREAL], 7)]);
        // A year that has only just begun, away
        let later = on(&["2024-11-02", "2024-12-02"], MONTREAL, 1);
        assert_eq!(found(vec![home(), later, on(&["2024-12-31", "2025-01-01"], ROME, 4)]), [(vec![ROME], 8)]);
    }

    #[test]
    fn collections_are_of_every_computer_together() {
        let named = Named { name: "Montreal".into(), region: "Quebec".into(), country: "Canada".into(), also: Vec::new(), country_also: "Canada".into() };
        let album = |name: &str, changed, last: &[i64]| {
            let info = AlbumInfo { id: "a".into(), name: name.into(), changed, deleted: false };
            super::super::sum::Album { info, count: last.len(), last: last.into() }
        };
        let sum = |day: &str, count, album| Sum {
            groups: on(&[day], MONTREAL, count),
            cities: vec![(MONTREAL, named.clone())],
            albums: vec![album],
            ..Default::default()
        };
        let one = sum("2024-05-11", 3, album("Old", 1, &[7, 3]));
        let sums = vec![("one".into(), one.clone()), ("two".into(), sum("2024-05-12", 2, album("New", 2, &[9, 5])))];
        let all = made(&sums, &[], "en");
        let of = |section| all.iter().filter(|own| own.section == section).collect::<Vec<_>>();
        assert_eq!(of(Section::Days).iter().map(|own| own.count).collect::<Vec<_>>(), [2, 3]);
        let [place] = of(Section::Places)[..] else { panic!("one city") };
        assert_eq!((place.name.as_str(), place.note.as_str(), place.count), ("Montreal", "Quebec, Canada", 5));
        assert_eq!(place.covers, [format!("two/cover/{}/0/{{\"cities\":[1]}}", sums[1].1.groups[0].last)]);
        let [album] = of(Section::Albums)[..] else { panic!("one album") };
        assert_eq!((album.name.as_str(), album.count), ("New", 4));
        let covers = ["two/cover/9/0/", "one/cover/7/0/", "two/cover/5/1/", "one/cover/3/1/"];
        assert_eq!(album.covers, covers.map(|own| format!("{own}{{\"album\":\"a\"}}")));
        // One that was deleted elsewhere is gone, also where the computer that has it was off
        let gone = Sum {
            albums: vec![super::super::sum::Album {
                info: AlbumInfo { id: "a".into(), changed: 3, deleted: true, ..Default::default() },
                ..Default::default()
            }],
            ..Default::default()
        };
        assert!(albums_of(&vec![("one".into(), one), ("two".into(), gone)]).is_empty());
    }
}
