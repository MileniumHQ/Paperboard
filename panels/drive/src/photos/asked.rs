//! What someone types to find photos: "paris last summer" is the city and a time. Names and dates are picked
//! out, and each is something that a photo has to match. The words that are left are looked for in the names
//! of its file and folders.
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ops::{Range, RangeInclusive},
};

use super::{
    dates::{self, Reader, Term, Weak, Word, fold, key_of, words_of},
    which::Which,
};

/// So many ways to go on are offered.
const IDEAS: usize = 6;

/// An album, a place, a camera or a kind of photos, and what it's called.
#[derive(Debug)]
pub struct Known {
    pub icon: &'static str,
    pub which: Which,
    pub names: Vec<String>,
}

/// How what's typed could go on.
#[derive(Clone, Debug, PartialEq)]
pub struct Idea {
    pub text: String,
    pub icon: &'static str,
}

/// Words that only join a part to the others, and go with it.
fn is_joining(word: &str, lang: &str) -> bool {
    let list = match lang.get(..2) {
        Some("es") => "foto fotos imagen imagenes de del en con y tomada tomadas sacada sacadas hecha hechas durante el la los las a al",
        Some("fr") => "photo photos image images de des du d en a au aux avec et prise prises pendant dans chez le la les l",
        _ => "",
    };
    let english = "photo photos picture pictures pic pics image images of in from at on with and taken the a an during";
    [english, list].iter().any(|own| own.split(' ').any(|own| own == word))
}

/// By their words.
struct Names<'a> {
    all: HashMap<String, Vec<&'a Known>>,
    /// The most words that a name has.
    longest: usize,
}

impl<'a> Names<'a> {
    fn new(known: &'a [Known]) -> Self {
        let mut own = Self { all: HashMap::new(), longest: 0 };
        for one in known {
            let keys: HashSet<_> = one.names.iter().map(|name| key_of(name)).filter(|own| !own.is_empty()).collect();
            for key in keys {
                own.longest = own.longest.max(key.split(' ').count());
                own.all.entry(key).or_default().push(one);
            }
        }
        own
    }

    /// The longest name that begins with this word, of one or of many: "dogs" is "dog" too.
    fn at(&self, words: &[Word], from: usize) -> Option<(usize, &[&'a Known])> {
        (from + 1..=words.len().min(from + self.longest)).rev().find_map(|end| {
            let key = words[from..end].iter().map(|own| own.word.as_str()).collect::<Vec<_>>().join(" ");
            let last = &words[end - 1].word;
            let one = key.strip_suffix('s').filter(|_| last.len() > 3).and_then(|own| self.all.get(own));
            let many = || (last.len() > 2).then(|| self.all.get(&format!("{key}s"))).flatten();
            Some((end, self.all.get(&key).or(one).or_else(many)?.as_slice()))
        })
    }
}

enum Part<'a> {
    Date(Term, Option<Weak>),
    Named(Vec<&'a Known>),
}

type Found<'a> = (Range<usize>, Part<'a>);

/// The parts that a text has with the words they are, and the words that are left.
fn parts<'a>(text: &str, lang: &str, now: i64, known: &'a [Known]) -> (Vec<Found<'a>>, String) {
    let words = words_of(text);
    let (names, reader) = (Names::new(known), Reader::new(&words, lang, now));
    let is_possessive = |at: usize| words.get(at).is_some_and(|own| own.word == "s" && ["'", "’"].contains(&own.gap));
    let (mut found, mut from) = (Vec::new(), 0);
    while from < words.len() {
        let (name, date) = (names.at(&words, from), reader.read(from));
        // The longer one, and a name when they're the same words
        let (end, part) = match (name, date) {
            (name, Some(date)) if name.is_none_or(|own| date.end > own.0) => (date.end, Part::Date(date.term, date.weak)),
            (Some((end, all)), _) => (end + usize::from(is_possessive(end)), Part::Named(all.to_vec())),
            _ => {
                from += 1;
                continue;
            }
        };
        found.push((from..end, part));
        from = end;
    }
    let is_left = |at: usize, some: &[Found]| !some.iter().any(|own| own.0.contains(&at));
    let describes = (0..words.len()).any(|at| is_left(at, &found) && !is_joining(&words[at].word, lang));
    found.retain(|(range, part)| match part {
        Part::Date(_, Some(Weak::Short)) => words.len() == 1,
        Part::Date(_, Some(Weak::Thing)) => !describes || reader.is_said_as_time(range.start),
        _ => true,
    });
    if found.is_empty() {
        return (Vec::new(), text.trim().into());
    }
    let mut left: Vec<bool> = (0..words.len()).map(|at| is_left(at, &found)).collect();
    let joins = |at: usize| is_joining(&words[at].word, lang) || is_possessive(at);
    for (range, _) in &found {
        let before = (0..range.start).rev().take_while(|at| left[*at] && joins(*at)).count();
        let after = (range.end..words.len()).take_while(|at| left[*at] && joins(*at)).count();
        left[range.start - before..range.end + after].fill(false);
    }
    // What's together stays as it was typed
    let mut rest: Vec<(usize, usize)> = Vec::new();
    for at in (0..words.len()).filter(|at| left[*at]) {
        match rest.last_mut() {
            Some(last) if at > 0 && left[at - 1] => last.1 = words[at].end,
            _ => rest.push((words[at].start, words[at].end)),
        }
    }
    let rest = rest.into_iter().map(|(start, end)| &text[start..end]).collect::<Vec<_>>().join(" ");
    (found, rest)
}

/// Which photos are meant, among those of these years. The words that are left are what a photo `shows` too, once
/// that's known.
pub fn which(text: &str, lang: &str, now: i64, known: &[Known], years: &RangeInclusive<i32>, shows: bool) -> Which {
    let read = |text: &str, shows: bool| {
        let (parts, words) = parts(text, lang, now, known);
        let some = parts.into_iter().map(|(_, part)| match part {
            Part::Date(term, _) => term.which(years.clone()),
            Part::Named(all) => only(all.into_iter().map(|own| own.which.clone()).collect(), Which::Any),
        });
        let has_words = !words.is_empty();
        let words = if shows { Which::Shows { words, least: None } } else { Which::Words(words) };
        (only(some.chain(has_words.then_some(words)).collect(), Which::Every), has_words)
    };
    let (own, has_words) = read(text, shows);
    // What's typed may be the beginning of a name or a date
    let ideas = if has_words { ideas(text, lang, now, known) } else { Vec::new() };
    only([own].into_iter().chain(ideas.into_iter().map(|own| read(&own.text, false).0)).collect(), Which::Any)
}

fn only(mut all: Vec<Which>, join: fn(Vec<Which>) -> Which) -> Which {
    if all.len() == 1 { all.remove(0) } else { join(all) }
}

/// How the last words could end among the names and dates, by as many of them as any begins with.
pub fn ideas(text: &str, lang: &str, now: i64, known: &[Known]) -> Vec<Idea> {
    let (words, (parts, _)) = (words_of(text), parts(text, lang, now, known));
    let Some(last) = words.last() else { return Vec::new() };
    let mut all: BTreeMap<String, (bool, String, &'static str)> = BTreeMap::new();
    for (own, name) in known.iter().flat_map(|own| own.names.iter().map(move |name| (own, name))) {
        all.entry(key_of(name)).or_insert_with(|| (false, name.clone(), own.icon));
    }
    for name in dates::ideas(lang) {
        all.entry(key_of(&name)).or_insert((true, name, "calendar_month"));
    }
    (0..words.len())
        // One that's in the middle of a name or a date isn't the beginning of another
        .filter(|from| !parts.iter().any(|(range, _)| range.contains(from) && range.start < *from))
        .map(|from| {
            let typed = words[from..].iter().map(|own| own.word.as_str()).collect::<Vec<_>>().join(" ");
            // "a" and "in" begin half of the names there are
            if typed.len() <= 2 && is_joining(&typed, lang) {
                return Vec::new();
            }
            // A word is whole once there's something after it
            let start = if text.len() > last.end { format!("{typed} ") } else { typed.clone() };
            let some = all.range(start.clone()..).take_while(|(key, _)| key.starts_with(&start)).filter(|(key, _)| **key != typed);
            let mut some: Vec<_> = some.map(|(_, own)| own).collect();
            some.sort_by_key(|own| own.0);
            let mut seen = HashSet::new();
            let some = some.into_iter().map(|(_, name, icon)| Idea { text: format!("{}{name}", &text[..words[from].start]), icon });
            some.filter(|own| seen.insert(fold(&own.text))).take(IDEAS).collect()
        })
        .find(|some: &Vec<_>| !some.is_empty())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Monday.
    const TODAY: i64 = 1_797_866_600_000;

    fn known() -> Vec<Known> {
        let names: [(&str, &[&str]); 10] = [
            ("mia", &["Mia"]),
            ("mia-chen", &["Mia Chen"]),
            ("other-mia", &["mia"]),
            ("june", &["June"]),
            ("zoe", &["Zoé"]),
            ("paris", &["Paris"]),
            ("ny", &["New York"]),
            ("videos", &["Videos", "Vidéos"]),
            ("trip", &["Summer 2023"]),
            ("dog", &["Dog"]),
        ];
        names.map(|(id, names)| Known { icon: "", which: Which::Album(id.into()), names: names.iter().map(|own| (*own).into()).collect() }).into()
    }

    /// What a part is to be: one of these, or a date with a day it takes in and one it doesn't. A "-" before a
    /// day is south of the equator.
    enum Is {
        Named(&'static str),
        Day(&'static str, &'static str),
    }

    fn takes(term: &Term, day: &str) -> bool {
        let (day, is_south) = day.strip_prefix('-').map_or((day, false), |day| (day, true));
        let taken = format!("{day}T12:00Z").parse::<jiff::Timestamp>().unwrap().as_millisecond();
        match term.which(2015..=2026) {
            Which::Dates { north, south } => (if is_south { south } else { north }).iter().any(|own| (own.0..own.1).contains(&taken)),
            Which::Weekdays(days) => days.contains(&(super::super::which::day_of(taken) + 3).rem_euclid(7)),
            other => panic!("{other:?} is no date"),
        }
    }

    #[test]
    fn what_is_typed_is_read_as_people_mean_it() {
        use Is::{Day, Named};
        // What v0.5 understands
        let all: [(&str, &str, &[Is], &str); 84] = [
            ("en", "2024", &[Day("2024-03-01", "2023-12-31")], ""),
            ("en", "June 2024", &[Day("2024-06-30", "2024-07-01")], ""),
            ("en", "sep 2024", &[Day("2024-09-02", "2024-10-02")], ""),
            ("en", "19 July 2024", &[Day("2024-07-19", "2024-07-18")], ""),
            ("en", "July 19, 2024", &[Day("2024-07-19", "2023-07-19")], ""),
            ("en", "2024-07-19", &[Day("2024-07-19", "2024-07-20")], ""),
            ("en", "7/19/2024", &[Day("2024-07-19", "2024-07-20")], ""),
            ("es", "19/7/2024", &[Day("2024-07-19", "2024-07-20")], ""),
            ("fr", "1/7/2024", &[Day("2024-07-01", "2024-01-07")], ""),
            ("en", "2024-07", &[Day("2024-07-31", "2024-08-01")], ""),
            ("en", "07/2024", &[Day("2024-07-01", "2024-06-30")], ""),
            ("en", "4th of July", &[Day("2019-07-04", "2019-07-05")], ""),
            ("en", "today", &[Day("2026-12-21", "2026-12-20")], ""),
            ("en", "yesterday morning", &[Day("2026-12-20", "2026-12-21")], "morning"),
            ("en", "last week", &[Day("2026-12-14", "2026-12-21")], ""),
            ("en", "this month", &[Day("2026-12-01", "2026-11-30")], ""),
            ("en", "last weekend", &[Day("2026-12-19", "2026-12-12")], ""),
            ("en", "3 years ago", &[Day("2023-05-05", "2024-01-01")], ""),
            ("en", "two weeks ago", &[Day("2026-12-07", "2026-12-14")], ""),
            ("en", "last June", &[Day("2026-06-15", "2025-06-15")], ""),
            ("en", "last Saturday", &[Day("2026-12-19", "2026-12-12")], ""),
            ("en", "saturday", &[Day("2020-01-04", "2020-01-05")], ""),
            ("en", "summer 2022", &[Day("2022-08-31", "2022-09-01")], ""),
            ("en", "dog last summer", &[Named("dog"), Day("2026-07-01", "2025-07-01")], ""),
            ("en", "last summer", &[Day("-2026-01-15", "-2026-07-15")], ""),
            ("en", "winter 2023", &[Day("2024-02-01", "2023-02-01")], ""),
            ("en", "2019-2021", &[Day("2021-12-31", "2022-01-01")], ""),
            ("en", "from June to August 2023", &[Day("2023-07-01", "2022-07-01")], ""),
            ("en", "between 2019 and 2021", &[Day("2020-01-01", "2018-12-31")], ""),
            ("en", "from December to February", &[Day("2020-01-10", "2020-03-10")], ""),
            ("en", "July 19-21 2024", &[Day("2024-07-20", "2024-07-22")], ""),
            ("en", "since 2022", &[Day("2025-01-01", "2021-12-31")], ""),
            ("en", "before 2020", &[Day("2019-12-31", "2020-01-01")], ""),
            ("en", "after June 2021", &[Day("2021-07-01", "2021-06-30")], ""),
            ("en", "the 90s", &[Day("1995-01-01", "2000-01-01")], ""),
            ("en", "2010s", &[Day("2019-12-31", "2020-01-01")], ""),
            ("en", "Christmas", &[Day("2020-12-25", "2020-12-23")], ""),
            ("en", "last Christmas", &[Day("2025-12-25", "2026-12-25")], ""),
            ("en", "new year's eve 2023", &[Day("2023-12-31", "2024-01-01")], ""),
            ("en", "easter 2024", &[Day("2024-03-31", "2024-04-02")], ""),
            ("en", "halloween", &[Day("2021-10-31", "2021-10-30")], ""),
            ("en", "Valentine's Day 2025", &[Day("2025-02-14", "2025-02-13")], ""),
            ("en", "christmas tree", &[], "christmas tree"),
            ("en", "summer dress", &[], "summer dress"),
            ("en", "sunset", &[], "sunset"),
            ("en", "cat in the sun", &[], "cat in the sun"),
            ("en", "march", &[Day("2020-03-01", "2020-04-01")], ""),
            ("en", "protest march", &[], "protest march"),
            ("en", "mia in may", &[Named("mia,other-mia"), Day("2020-05-01", "2020-04-01")], ""),
            ("en", "sat", &[Day("2020-01-04", "2020-01-05")], ""),
            ("en", "woman sat down", &[], "woman sat down"),
            ("en", "dog on a beach", &[Named("dog")], "beach"),
            ("en", "kid on a beach", &[], "kid on a beach"),
            ("en", "photos of Mia in Paris in June 2024", &[Named("mia,other-mia"), Named("paris"), Day("2024-06-01", "2024-05-01")], ""),
            ("en", "Mia's birthday cake", &[Named("mia,other-mia")], "birthday cake"),
            ("en", "mia chen with dogs", &[Named("mia-chen"), Named("dog")], ""),
            ("en", "zoe in new york", &[Named("zoe"), Named("ny")], ""),
            ("en", "June", &[Named("june")], ""),
            ("en", "June 2025", &[Day("2025-06-01", "2025-07-01")], ""),
            ("en", "Summer 2023", &[Named("trip")], ""),
            ("en", "video", &[Named("videos")], ""),
            ("en", "mia beach last summer", &[Named("mia,other-mia"), Day("2026-08-01", "2025-08-01")], "beach"),
            ("es", "fotos de Mia en París el verano pasado", &[Named("mia,other-mia"), Named("paris"), Day("2026-08-01", "2025-08-01")], ""),
            ("es", "perro en la playa en Navidad", &[Day("2020-12-24", "2020-12-26")], "perro en la playa"),
            ("es", "19 de julio de 2024", &[Day("2024-07-19", "2024-07-18")], ""),
            ("es", "hace 3 días", &[Day("2026-12-18", "2026-12-19")], ""),
            ("es", "la semana pasada", &[Day("2026-12-14", "2026-12-21")], ""),
            ("es", "entre 2019 y 2021", &[Day("2019-01-01", "2022-01-01")], ""),
            ("es", "de junio a agosto de 2023", &[Day("2023-08-31", "2023-09-01")], ""),
            ("es", "antes de 2020", &[Day("2019-01-01", "2020-01-01")], ""),
            ("es", "los años 90", &[Day("1999-12-31", "2000-01-01")], ""),
            ("es", "barco en el mar", &[], "barco en el mar"),
            ("es", "last Saturday", &[Day("2026-12-19", "2026-12-12")], ""),
            ("fr", "photos de Zoé à Paris l'été dernier", &[Named("zoe"), Named("paris"), Day("2026-07-01", "2025-07-01")], ""),
            ("fr", "l'année dernière", &[Day("2025-06-01", "2026-06-01")], ""),
            ("fr", "ce mois-ci", &[Day("2026-12-01", "2026-11-30")], ""),
            ("fr", "avant-hier", &[Day("2026-12-19", "2026-12-20")], ""),
            ("fr", "il y a un an", &[Day("2025-02-01", "2026-02-01")], ""),
            ("fr", "1er juillet", &[Day("2018-07-01", "2018-07-02")], ""),
            ("fr", "du 3 au 5 juillet 2024", &[Day("2024-07-05", "2024-07-06")], ""),
            ("fr", "depuis 2022", &[Day("2022-01-01", "2021-12-31")], ""),
            ("fr", "jour de l'an 2024", &[Day("2024-01-01", "2024-01-02")], ""),
            ("fr", "chien au bord de la mer", &[], "chien au bord de la mer"),
            ("fr", "vidéos au printemps", &[Named("videos"), Day("2020-04-01", "2020-06-01")], ""),
        ];
        let known = known();
        for (lang, text, expected, rest) in all {
            let (parts, words) = parts(text, lang, TODAY, &known);
            assert_eq!((words.as_str(), parts.len()), (rest, expected.len()), "{lang}: {text}");
            for ((_, part), is) in parts.iter().zip(expected) {
                match (part, is) {
                    (Part::Named(all), Named(ids)) => {
                        let mut found: Vec<_> = all.iter().map(|own| if let Which::Album(id) = &own.which { id.as_str() } else { "" }).collect();
                        found.sort_unstable();
                        assert_eq!(found.join(","), *ids, "{lang}: {text}");
                    }
                    (Part::Date(term, _), Day(one, other)) => assert_eq!((takes(term, one), takes(term, other)), (true, false), "{lang}: {text}"),
                    _ => panic!("{lang}: {text} is read as something else"),
                }
            }
        }
    }

    #[test]
    fn there_are_ways_to_end_what_is_typed() {
        let known = known();
        let offered = |lang: &str, text: &str| ideas(text, lang, TODAY, &known).into_iter().map(|own| own.text).collect::<Vec<_>>();
        assert_eq!(offered("en", "beach mi"), ["beach Mia", "beach Mia Chen"]);
        assert_eq!(offered("en", "mia "), ["Mia Chen"]);
        assert_eq!(offered("en", "last sum"), ["last summer"]);
        assert_eq!(offered("en", "dog in"), [""; 0]);
        assert_eq!(offered("en", "last summer"), [""; 0]);
        assert_eq!(offered("fr", "chien l'été d"), ["chien l’été dernier"]);
    }

    #[test]
    fn what_has_only_begun_is_found() {
        let which = |text: &str| super::which(text, "en", TODAY, &known(), &(1970..=2026), false);
        assert_eq!(which("paris"), Which::Album("paris".into()));
        assert_eq!(which("par"), Which::Any(vec![Which::Words("par".into()), which("paris")]));
        let Which::Any(all) = which("paris last su") else { panic!("it may be the summer") };
        assert_eq!(all[1..], [which("paris last summer")]);
        assert_eq!(which("zebra"), Which::Words("zebra".into()));
        // The words that are left are what a photo shows too, but not in what's only an idea
        let shown = |text: &str| super::which(text, "en", TODAY, &known(), &(1970..=2026), true);
        let boat = Which::Shows { words: "boat".into(), least: None };
        assert_eq!(shown("boat in paris"), Which::Every(vec![which("paris"), boat]));
        assert_eq!(shown("par"), Which::Any(vec![Which::Shows { words: "par".into(), least: None }, which("paris")]));
    }

    #[test]
    fn strange_dates_are_no_trouble() {
        for text in ["9999-12-31", "9999-12", "0000-1-1", "999 years ago", "31/2/2024", "29 Feb 2023", "1.2.3.4.5", "2024-", "'", "é", "٣"] {
            which(text, "es-419", TODAY, &[], &(1970..=2026), false);
        }
    }
}
