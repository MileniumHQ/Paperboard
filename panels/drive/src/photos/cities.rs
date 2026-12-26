//! The city that a photo was taken in or near, found on this computer alone: GeoNames' cities of 1000 people
//! and more (CC BY 4.0, `data/cities.LICENSE`), with their names and regions in English, Spanish and French.
//! v0.5's `update-cities.ts` makes the file.
use std::{collections::BTreeSet, sync::LazyLock};

use serde::{Deserialize, Serialize};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

/// The world is cut into squares of so many degrees, and the cities in the file are in their order.
const CELL: f64 = 0.5;
const COLUMNS: usize = 720;
const ROWS: usize = 360;
/// A degree is so many of the file's whole numbers.
const SCALE: f64 = 1e4;
/// A city reaches this many kilometers for each square root of its people: 2 million reach 8 km.
const REACH: f64 = 0.006;
const DEGREE: f64 = 111.2;
/// A photo that's farther from any city than this, in kilometers, was taken near none.
const NEAR: f64 = 50.;

pub type City = u32;

/// What a city is called.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Named {
    pub name: String,
    /// The state, province or the like. Empty where there's none.
    pub region: String,
    pub country: String,
    /// What else is worth searching for it and its country by.
    pub also: Vec<String>,
    pub country_also: String,
}

struct One {
    id: City,
    latitude: f64,
    longitude: f64,
    /// What a distance to it is multiplied by, so that a larger one counts as nearer.
    pull: f64,
    region: usize,
}

/// Its own names, then those of each language where that's another.
type Names = [Vec<&'static str>; 4];

struct Cities {
    all: Vec<One>,
    /// Where each square begins.
    squares: Vec<usize>,
    names: Names,
    regions: Names,
    countries: Vec<&'static str>,
}

static CITIES: LazyLock<Cities> = LazyLock::new(read);

fn read() -> Cities {
    let mut data = Vec::new();
    let mut packed = include_bytes!("../../data/cities.bin").as_slice();
    brotli::BrotliDecompress(&mut packed, &mut data).expect("the cities are in the program");
    let data: &'static [u8] = data.leak();
    let word = |at: usize| u32::from_le_bytes(*data[at..].first_chunk().expect("the cities are whole"));
    let half = |at: usize| u16::from_le_bytes(*data[at..].first_chunk().expect("the cities are whole"));
    let (count, regions) = (word(0) as usize, word(4) as usize);
    let degrees = |at: usize| f64::from(word(at) as i32) / SCALE;
    let one = |index: usize| One {
        id: word(8 + index * 4),
        latitude: degrees(8 + count * 4 + index * 4),
        longitude: degrees(8 + count * 8 + index * 4),
        pull: 1. / (1. + REACH * f64::from(half(8 + count * 12 + index * 2))),
        region: half(8 + count * 14 + index * 2).into(),
    };
    let all: Vec<_> = (0..count).map(one).collect();
    let mut squares = vec![0; COLUMNS * ROWS + 1];
    all.iter().for_each(|own| squares[row(own.latitude) * COLUMNS + column(own.longitude) + 1] += 1);
    (1..squares.len()).for_each(|at| squares[at] += squares[at - 1]);
    let text = std::str::from_utf8(&data[8 + count * 16..]).expect("the cities' names are text");
    let mut lines = text.split('\n');
    let mut next = |count: usize| lines.by_ref().take(count).collect::<Vec<_>>();
    let names = [(); 4].map(|()| next(count));
    let of_regions = [(); 4].map(|()| next(regions));
    Cities { all, squares, names, regions: of_regions, countries: next(regions) }
}

fn row(latitude: f64) -> usize {
    (((latitude + 90.) / CELL) as usize).min(ROWS - 1)
}

fn column(longitude: f64) -> usize {
    ((longitude + 180.) / CELL) as usize % COLUMNS
}

/// So that it's from -180 to 180.
fn around(longitude: f64) -> f64 {
    (longitude + 180.).rem_euclid(360.) - 180.
}

/// The city that this is in or near. A large one counts as nearer than it is.
pub fn nearest(latitude: f64, longitude: f64) -> Option<City> {
    let Cities { all, squares, .. } = &*CITIES;
    let narrow = latitude.to_radians().cos();
    let reach = NEAR / DEGREE;
    let (first, last) = (row((latitude - reach).max(-90.)), row((latitude + reach).min(90.)));
    // Near a pole the degrees are so narrow that it's all the way around
    let across = reach / (latitude.abs() + reach).min(90.).to_radians().cos();
    let columns: Vec<usize> = if across < 180. - CELL {
        let (from, upto) = (column(around(longitude - across)), column(around(longitude + across)));
        (0..=(upto + COLUMNS - from) % COLUMNS).map(|step| (from + step) % COLUMNS).collect()
    } else {
        (0..COLUMNS).collect()
    };
    let near = (first..=last).flat_map(|row| columns.iter().map(move |column| row * COLUMNS + column)).flat_map(|cell| &all[squares[cell]..squares[cell + 1]]);
    let scored = near.filter_map(|own| {
        let distance = (own.latitude - latitude).powi(2) + (around(own.longitude - longitude) * narrow).powi(2);
        (distance <= reach * reach).then_some((distance * own.pull * own.pull, own.id))
    });
    scored.min_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, id)| id)
}

/// A name without its accents, and the letters that a keyboard may not have.
pub fn plain(name: &str) -> String {
    let mut own = String::new();
    for letter in name.nfd().filter(|own| !is_combining_mark(*own)) {
        match letter {
            'Ø' => own.push('O'),
            'ø' => own.push('o'),
            'Ł' => own.push('L'),
            'ł' => own.push('l'),
            'Đ' => own.push('D'),
            'đ' => own.push('d'),
            'ß' => own.push_str("ss"),
            'Æ' => own.push_str("AE"),
            'æ' => own.push_str("ae"),
            'Œ' => own.push_str("OE"),
            'œ' => own.push_str("oe"),
            'Þ' => own.push_str("Th"),
            'þ' => own.push_str("th"),
            '’' | 'ʼ' | 'ʻ' => own.push('\''),
            letter => own.push(letter),
        }
    }
    own
}

/// What these are called in a language.
pub fn named(wanted: BTreeSet<City>, lang: &str) -> Vec<(City, Named)> {
    if wanted.is_empty() {
        return Vec::new();
    }
    let places = CITIES.all.iter().enumerate().filter(|(_, own)| wanted.contains(&own.id));
    places.map(|(index, own)| (own.id, name_of(index, lang))).collect()
}

fn name_of(index: usize, lang: &str) -> Named {
    let Cities { all, names, regions, countries, .. } = &*CITIES;
    let language = match lang.get(..2) {
        Some("es") => 2,
        Some("fr") => 3,
        _ => 1,
    };
    let of = |names: &Names, index: usize| Some(names[language][index]).filter(|own| !own.is_empty()).unwrap_or(names[0][index]);
    let name = of(names, index);
    let all_names = names.iter().map(|own| own[index]).filter(|own| !own.is_empty());
    let mut also: BTreeSet<String> = all_names.flat_map(|own| [own.to_string(), plain(own)]).collect();
    also.remove(name);
    let region = all[index].region;
    let country = include_str!("../../data/countries.tsv").lines().find(|line| line.starts_with(countries[region])).unwrap_or_default();
    let country = |language: usize| country.split('\t').nth(language).unwrap_or(countries[region]).to_string();
    Named { name: name.into(), region: of(regions, region).into(), country: country(language), also: also.into_iter().collect(), country_also: country(1) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(latitude: f64, longitude: f64, lang: &str) -> Option<Named> {
        Some(named(nearest(latitude, longitude).into_iter().collect(), lang).pop()?.1)
    }

    #[test]
    fn a_photo_says_the_city_that_people_would() {
        for (latitude, longitude, name) in [
            (40.758, -73.9855, "New York"),
            (40.744, -74.0324, "Hoboken"),
            (35.6595, 139.7005, "Tokyo"),
            (48.8049, 2.1204, "Versailles"),
            (45.55, -73.58, "Montreal"),
            (43.9116, 5.2001, "Gordes"),
            (37.7456, -119.5936, "Yosemite Valley"),
            // West of where the days meet, with the city 44 km away on its other side
            (66.32, 179.9, "Egvekinot"),
        ] {
            assert_eq!(at(latitude, longitude, "en").unwrap().name, name);
        }
        assert_eq!([(0., -160.), (90., 0.), (-90., 180.)].map(|(latitude, longitude)| nearest(latitude, longitude)), [None; 3]);
    }

    #[test]
    fn names_are_in_the_language() {
        let london = Named {
            name: "Londres".into(),
            region: "Angleterre".into(),
            country: "Royaume-Uni".into(),
            also: vec!["London".into()],
            country_also: "United Kingdom".into(),
        };
        assert_eq!(at(51.5007, -0.1246, "fr-CA"), Some(london));
        let cologne = at(50.9413, 6.9583, "es-419").unwrap();
        assert_eq!((cologne.name.as_str(), cologne.also), ("Colonia", vec!["Cologne".into(), "Koln".into(), "Köln".into()]));
    }
}
