//! The dates that words can say, in English, Spanish and French: which words are one, and what times it takes
//! in. English is understood in every language, whose own words count more. Every time is what a clock showed,
//! as if that were UTC, as a photo's is.
use std::{collections::HashMap, ops::RangeInclusive, rc::Rc};

use jiff::{Timestamp, tz::TimeZone};

use super::{
    cities::plain,
    which::{DAY, Which, day_of},
};

pub struct Word<'a> {
    /// In small letters and without accents.
    pub word: String,
    /// In small letters, as it was typed.
    pub typed: String,
    pub start: usize,
    pub end: usize,
    /// What's between it and the word before.
    pub gap: &'a str,
}

/// What can come after a day's number, or a decade's.
const ENDINGS: [&str; 11] = ["st", "nd", "rd", "th", "er", "re", "º", "ª", "'s", "’s", "s"];

pub fn fold(text: &str) -> String {
    plain(text).to_lowercase().replace('\'', "")
}

/// A number, a whole date such as 2024-07-19 or 7/2024, or letters. "Mia's" is "mia" and "s".
fn word_len(text: &str) -> usize {
    let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
    let one = digits(text);
    if one == 0 {
        return text.chars().take_while(|own| own.is_alphabetic() || unicode_normalization::char::is_combining_mark(*own)).map(char::len_utf8).sum();
    }
    let (mut ends, mut end) = (vec![one], one);
    while ends.len() < 3 && text[end..].starts_with(['-', '/', '.']) && digits(&text[end + 1..]) > 0 {
        end += 1 + digits(&text[end + 1..]);
        ends.push(end);
    }
    if let Some(end) = ends.into_iter().skip(1).rev().find(|end| parts(&text[..*end]).is_some()) {
        return end;
    }
    let ending = ENDINGS.iter().find(|own| text[one..].strip_prefix(**own).is_some_and(|rest| !rest.starts_with(char::is_alphabetic)));
    one + ending.map_or(0, |own| own.len())
}

/// The numbers of a date that's all in one word, with its year first when that's how it was written.
fn parts(word: &str) -> Option<Vec<i32>> {
    let all: Vec<&str> = word.split(['-', '/', '.']).collect();
    let marks: Vec<char> = word.chars().filter(|own| !own.is_ascii_digit()).collect();
    let of_month = |own: &str| (1..=12).contains(&own.parse().unwrap_or(0));
    let is_one = match (&all.iter().map(|own| own.len()).collect::<Vec<_>>()[..], &marks[..]) {
        ([4, 2], ['-']) => of_month(all[1]),
        ([1 | 2, 4], ['/']) => of_month(all[0]),
        ([4, 1 | 2, 1 | 2], [_, _]) => true,
        ([1 | 2, 1 | 2, 2 | 4], [one, other]) => ![one, other].contains(&&'-'),
        _ => false,
    };
    is_one.then(|| all.iter().filter_map(|own| own.parse().ok()).collect())
}

pub fn words_of(text: &str) -> Vec<Word<'_>> {
    let (mut all, mut at, mut last) = (Vec::new(), 0, 0);
    while let Some(next) = text[at..].chars().next() {
        let len = word_len(&text[at..]);
        if len > 0 {
            let typed = text[at..at + len].to_lowercase();
            all.push(Word { word: fold(&typed), typed, start: at, end: at + len, gap: &text[last..at] });
            last = at + len;
        }
        at += len.max(next.len_utf8());
    }
    all
}

pub fn key_of(name: &str) -> String {
    words_of(name).into_iter().map(|own| own.word).collect::<Vec<_>>().join(" ")
}

/// Words that are often something else. A thing (summer, Christmas, May) is a date when something says so or
/// nothing else is described, and a short one (sun, mer) only when it's all that was typed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weak {
    Thing,
    Short,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Unit {
    Day,
    Week,
    Month,
    Year,
    Weekend,
}

#[derive(Clone, Copy)]
enum Holiday {
    Christmas,
    ChristmasEve,
    ChristmasDay,
    NewYear,
    NewYearEve,
    NewYearDay,
    Halloween,
    Valentine,
    Easter,
    HolyWeek,
}

#[derive(Clone, Copy)]
enum Thing {
    Month(i32),
    /// Monday is 0.
    Weekday(i32),
    Season(i32),
    Holiday(Holiday),
    Unit(Unit),
    /// Today, or so many days before.
    Day(i32),
}

/// Words that are something beside others.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Role {
    /// Before a date's word and after it, for the one that has passed and the one that is now.
    LastBefore,
    LastAfter,
    ThisBefore,
    ThisAfter,
    Between,
    And,
    From,
    To,
    Since,
    Before,
    After,
    Until,
    /// Between the parts of a date: "19th of July".
    Of,
    /// Before a decade: "les années 90".
    Decade,
    /// These say that a thing is a time: "in May".
    At,
    Article,
}

/// The ways to write a word have "|" between them. After ";" are those that are often something else.
struct Vocabulary {
    months: [&'static str; 12],
    weekdays: [&'static str; 7],
    /// Spring is the first.
    seasons: [&'static str; 4],
    holidays: &'static [(Holiday, &'static str)],
    units: [(Unit, &'static str); 5],
    /// Today, yesterday, and the day before.
    days: [&'static str; 3],
    numbers: &'static str,
    /// "3 days ago": what's before the number, and what's after the unit.
    ago: [&'static str; 2],
    roles: &'static [(Role, &'static str)],
    /// What's worth typing besides those.
    ideas: &'static str,
}

const VOCABULARIES: [Vocabulary; 3] = [
    Vocabulary {
        months: [
            "january;jan",
            "february;feb",
            ";march|mar",
            "april;apr",
            ";may",
            "june;jun",
            "july;jul",
            "august;aug",
            "september;sep|sept",
            "october;oct",
            "november;nov",
            "december;dec",
        ],
        weekdays: [
            "monday|mondays;mon",
            "tuesday|tuesdays;tue|tues",
            "wednesday|wednesdays;wed",
            "thursday|thursdays;thu|thur|thurs",
            "friday|fridays;fri",
            "saturday|saturdays;sat",
            "sunday|sundays;sun",
        ],
        seasons: ["spring", "summer|summers", "autumn|fall", "winter|winters"],
        holidays: &[
            (Holiday::Christmas, ";christmas|xmas"),
            (Holiday::ChristmasEve, "christmas eve"),
            (Holiday::ChristmasDay, "christmas day"),
            (Holiday::NewYear, "new year|new years|new year's"),
            (Holiday::NewYearEve, "new year's eve|new years eve|new year eve"),
            (Holiday::NewYearDay, "new year's day|new years day|new year day"),
            (Holiday::Halloween, ";halloween"),
            (Holiday::Valentine, "valentine's day|valentines day|valentine's|valentines"),
            (Holiday::Easter, ";easter"),
        ],
        units: [
            (Unit::Day, "day|days"),
            (Unit::Week, "week|weeks"),
            (Unit::Month, "month|months"),
            (Unit::Year, "year|years"),
            (Unit::Weekend, "weekend|weekends"),
        ],
        days: ["today", "yesterday", "day before yesterday"],
        numbers: "a|an|one;two;three;four;five;six;seven;eight;nine;ten",
        ago: ["", "ago"],
        roles: &[
            (Role::LastBefore, "last"),
            (Role::ThisBefore, "this"),
            (Role::Between, "between"),
            (Role::And, "and"),
            (Role::From, "from"),
            (Role::To, "to|until|till|through"),
            (Role::Since, "since"),
            (Role::Before, "before"),
            (Role::After, "after"),
            (Role::Until, "until|till"),
            (Role::Of, "of|the"),
            (Role::At, "in|at|during"),
            (Role::Article, "the"),
        ],
        ideas: "this week|this weekend|this month|this year|last week|last weekend|last month|last year|last spring|last summer|last autumn|last winter|last Christmas",
    },
    Vocabulary {
        months: [
            "enero;ene",
            "febrero;feb",
            "marzo;mar",
            "abril;abr",
            "mayo;may",
            "junio;jun",
            "julio;jul",
            "agosto;ago",
            "septiembre|setiembre;sep|sept",
            "octubre;oct",
            "noviembre;nov",
            "diciembre;dic",
        ],
        weekdays: ["lunes;lun", "martes", "miércoles;mié", "jueves;jue", "viernes;vie", "sábado|sábados;sáb", "domingo|domingos;dom"],
        seasons: ["primavera", "verano|veranos", "otoño", "invierno|inviernos"],
        holidays: &[
            (Holiday::Christmas, ";navidad|navidades"),
            (Holiday::ChristmasEve, "nochebuena"),
            (Holiday::ChristmasDay, "día de navidad"),
            (Holiday::NewYear, "año nuevo"),
            (Holiday::NewYearEve, "nochevieja|fin de año"),
            (Holiday::NewYearDay, "día de año nuevo"),
            (Holiday::Halloween, ";halloween"),
            (Holiday::Valentine, "san valentín|día de san valentín"),
            (Holiday::Easter, ";pascua"),
            (Holiday::HolyWeek, "semana santa"),
        ],
        units: [
            (Unit::Day, "día|días"),
            (Unit::Week, "semana|semanas"),
            (Unit::Month, "mes|meses"),
            (Unit::Year, "año|años"),
            (Unit::Weekend, "fin de semana|fines de semana|finde"),
        ],
        days: ["hoy", "ayer", "anteayer|antes de ayer"],
        numbers: "un|una|uno;dos;tres;cuatro;cinco;seis;siete;ocho;nueve;diez",
        ago: ["hace", ""],
        roles: &[
            (Role::LastBefore, "pasado|pasada|último|última"),
            (Role::LastAfter, "pasado|pasada"),
            (Role::ThisBefore, "este|esta"),
            (Role::Between, "entre"),
            (Role::And, "y"),
            (Role::From, "de|del|desde"),
            (Role::To, "a|al|hasta"),
            (Role::Since, "desde"),
            (Role::Before, "antes de|antes del"),
            (Role::After, "después de|después del"),
            (Role::Until, "hasta"),
            (Role::Of, "de|del|el"),
            (Role::Decade, "años|los años|los"),
            (Role::At, "en|durante"),
            (Role::Article, "el|la"),
        ],
        ideas: "esta semana|este fin de semana|este mes|este año|la semana pasada|el fin de semana pasado|el mes pasado|el año pasado|la primavera pasada|el verano pasado|el otoño pasado|el invierno pasado|la Navidad pasada",
    },
    Vocabulary {
        months: [
            "janvier;janv",
            "février;févr|fév",
            "mars",
            "avril;avr",
            "mai",
            "juin",
            "juillet;juil",
            "août",
            "septembre;sept",
            "octobre;oct",
            "novembre;nov",
            "décembre;déc",
        ],
        weekdays: [
            "lundi|lundis;lun",
            "mardi|mardis;mar",
            "mercredi|mercredis;mer",
            "jeudi|jeudis;jeu",
            "vendredi|vendredis;ven",
            "samedi|samedis;sam",
            "dimanche|dimanches;dim",
        ],
        seasons: ["printemps", "été|étés", "automne", "hiver|hivers"],
        holidays: &[
            (Holiday::Christmas, ";noël"),
            (Holiday::ChristmasEve, "réveillon de noël|veille de noël"),
            (Holiday::ChristmasDay, "jour de noël"),
            (Holiday::NewYear, "nouvel an"),
            (Holiday::NewYearEve, "saint sylvestre|réveillon du nouvel an"),
            (Holiday::NewYearDay, "jour de l'an"),
            (Holiday::Halloween, ";halloween"),
            (Holiday::Valentine, "saint valentin"),
            (Holiday::Easter, ";pâques"),
        ],
        units: [
            (Unit::Day, "jour|jours"),
            (Unit::Week, "semaine|semaines"),
            (Unit::Month, "mois"),
            (Unit::Year, "an|ans|année|années"),
            (Unit::Weekend, "week-end|week-ends|weekend|weekends"),
        ],
        days: ["aujourd'hui", "hier", "avant-hier"],
        numbers: "un|une;deux;trois;quatre;cinq;six;sept;huit;neuf;dix",
        ago: ["il y a", ""],
        roles: &[
            (Role::LastBefore, "dernier|dernière"),
            (Role::LastAfter, "dernier|dernière"),
            (Role::ThisBefore, "ce|cet|cette"),
            (Role::ThisAfter, "ci"),
            (Role::Between, "entre"),
            (Role::And, "et"),
            (Role::From, "de|du|depuis|d"),
            (Role::To, "à|au|jusqu'à|jusqu'au|jusqu'en"),
            (Role::Since, "depuis"),
            (Role::Before, "avant"),
            (Role::After, "après"),
            (Role::Until, "jusqu'à|jusqu'au|jusqu'en"),
            (Role::Of, "de|d"),
            (Role::Decade, "années|les années"),
            (Role::At, "en|au|à|pendant"),
            (Role::Article, "le|la|l"),
        ],
        ideas: "cette semaine|ce week-end|ce mois-ci|cette année|la semaine dernière|le week-end dernier|le mois dernier|l’année dernière|le printemps dernier|l’été dernier|l’automne dernier|l’hiver dernier|Noël dernier",
    },
];

/// English is always the first.
fn vocabularies(lang: &str) -> impl Iterator<Item = &'static Vocabulary> + Clone {
    let own = match lang.get(..2) {
        Some("es") => Some(&VOCABULARIES[1]),
        Some("fr") => Some(&VOCABULARIES[2]),
        _ => None,
    };
    std::iter::once(&VOCABULARIES[0]).chain(own)
}

/// Dates worth typing, the way they're written in this language.
pub fn ideas(lang: &str) -> Vec<String> {
    let own = vocabularies(lang).last().expect("English is one");
    let capital = |name: &str| {
        let up = |word: &str| word[..1].to_uppercase() + &word[1..];
        if lang.starts_with("en") { name.split(' ').map(up).collect::<Vec<_>>().join(" ") } else { name.replace('\'', "’") }
    };
    let first = |entry: &'static str| entry.split([';', '|']).find(|own| !own.is_empty()).unwrap_or_default();
    let named = own.months.into_iter().chain(own.weekdays).chain(own.holidays.iter().map(|own| own.1));
    let plain = own.days[..2].iter().copied().chain(own.ideas.split('|')).chain(own.seasons.map(first)).map(|own| own.replace('\'', "’"));
    plain.chain(named.map(|own| capital(first(own)))).collect()
}

/// From the first moment to the one after the last.
type Span = (i64, i64);

/// Before and after anything.
const NEVER: Span = (-(1 << 52), 1 << 52);

/// A date, without what it's called.
#[derive(Clone)]
pub enum Term {
    /// North of the equator, and south of it.
    Once {
        spans: [Span; 2],
        /// The one that was typed.
        year: Option<i32>,
        /// A number beside it can be a day of the same month.
        is_day: bool,
    },
    /// Comes again every year. South of the equator it may be another time.
    Yearly { of: Rc<dyn Fn(i32, bool) -> Span>, is_day: bool },
    /// Monday is 0.
    Weekly(Vec<i32>),
}

/// The start of a day. Months, from 0, and days beyond their ends go on into the next.
fn at(year: i32, month: i32, day: i32) -> i64 {
    // The year is taken to begin in March, so that a leap day is its last
    let months = year * 12 + month - 2;
    let (year, month) = (months.div_euclid(12), months.rem_euclid(12));
    let days = year * 365 + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400) + (153 * month + 2) / 5 + day - 1;
    i64::from(days - 719_468) * DAY
}

/// The year, the month from 0, and the day.
fn civil(time: i64) -> (i32, i32, i32) {
    let own = Timestamp::from_millisecond(time).unwrap_or_default().to_zoned(TimeZone::UTC);
    (own.year().into(), i32::from(own.month()) - 1, own.day().into())
}

fn weekday(time: i64) -> i32 {
    // 1970 began on a Thursday
    (day_of(time) + 3).rem_euclid(7)
}

fn days(start: i64, count: i64) -> Span {
    (start, start + count * DAY)
}

fn once(span: Span) -> Term {
    Term::Once { spans: [span; 2], year: None, is_day: false }
}

fn yearly(of: impl Fn(i32, bool) -> Span + 'static) -> Term {
    Term::Yearly { of: Rc::new(of), is_day: false }
}

fn easter(year: i32) -> i64 {
    let (golden, century) = (year % 19, year / 100);
    let epact = (19 * golden + century - century / 4 - (century - (century + 8) / 25 + 1) / 3 + 15) % 30;
    let sunday = (32 + 2 * (century % 4) + 2 * ((year % 100) / 4) - epact - (year % 100) % 4) % 7;
    let late = (golden + 11 * epact + 22 * sunday) / 451;
    let day = epact + sunday - 7 * late + 114;
    at(year, day / 31 - 1, day % 31 + 1)
}

fn holiday(own: Holiday, year: i32) -> Span {
    match own {
        // Much of it is celebrated on its eve
        Holiday::Christmas => days(at(year, 11, 24), 2),
        Holiday::ChristmasEve => days(at(year, 11, 24), 1),
        Holiday::ChristmasDay => days(at(year, 11, 25), 1),
        // That of a year is the night it began with
        Holiday::NewYear => days(at(year - 1, 11, 31), 2),
        Holiday::NewYearEve => days(at(year, 11, 31), 1),
        Holiday::NewYearDay => days(at(year, 0, 1), 1),
        Holiday::Halloween => days(at(year, 9, 31), 1),
        Holiday::Valentine => days(at(year, 1, 14), 1),
        // Friday to Monday
        Holiday::Easter => days(easter(year) - 2 * DAY, 4),
        Holiday::HolyWeek => days(easter(year) - 7 * DAY, 8),
    }
}

impl Term {
    fn of_thing(thing: Thing) -> Option<Self> {
        Some(match thing {
            Thing::Month(month) => yearly(move |year, _| (at(year, month, 1), at(year, month + 1, 1))),
            // Spring begins in March, or in September. A winter is that of the year it begins in
            Thing::Season(season) => yearly(move |year, south| {
                let month = (2 + 3 * season + if south { 6 } else { 0 }) % 12;
                (at(year, month, 1), at(year, month + 3, 1))
            }),
            Thing::Holiday(own) => yearly(move |year, _| holiday(own, year)),
            Thing::Weekday(day) => Self::Weekly(vec![day]),
            Thing::Unit(Unit::Weekend) => Self::Weekly(vec![5, 6]),
            _ => return None,
        })
    }

    fn in_year(self, year: i32) -> Self {
        match self {
            Self::Yearly { of, is_day } => Self::Once { spans: [of(year, false), of(year, true)], year: Some(year), is_day },
            other => other,
        }
    }

    /// For photos of these years.
    pub fn which(&self, years: RangeInclusive<i32>) -> Which {
        match self {
            Self::Weekly(days) => Which::Weekdays(days.clone()),
            Self::Once { spans: [north, south], .. } => Which::Dates { north: vec![*north], south: vec![*south] },
            Self::Yearly { of, .. } => {
                let all = |south: bool| (years.start() - 1..=years.end() + 1).map(|year| of(year, south)).filter(|own| own.0 < own.1).collect();
                Which::Dates { north: all(false), south: all(true) }
            }
        }
    }
}

/// From one date to another. An end without a year takes the other's.
fn between(a: &Term, b: &Term) -> Option<Term> {
    let year_of = |year: &Option<i32>, span: Span| year.unwrap_or_else(|| civil(span.0).0);
    let both = |ends: &dyn Fn(usize) -> (Span, Span)| {
        let spans = [0, 1].map(ends).map(|(first, last)| (first.0, last.1));
        Some(Term::Once { spans, year: None, is_day: false })
    };
    match (a, b) {
        (Term::Weekly(_), _) | (_, Term::Weekly(_)) => None,
        (Term::Yearly { of: a, .. }, Term::Yearly { of: b, .. }) => {
            let (a, b) = (a.clone(), b.clone());
            Some(yearly(move |year, south| {
                let (start, end) = (a(year, south).0, b(year, south).1);
                (start, if end > start { end } else { b(year + 1, south).1 })
            }))
        }
        (Term::Once { spans: a, .. }, Term::Once { spans: b, .. }) => both(&|side| (a[side], b[side])),
        (Term::Once { spans, year, .. }, Term::Yearly { of, .. }) => both(&|side| {
            let (first, south) = (spans[side], side == 1);
            let last = of(year_of(year, first), south);
            (first, if last.1 > first.0 { last } else { of(year_of(year, first) + 1, south) })
        }),
        (Term::Yearly { of, .. }, Term::Once { spans, year, .. }) => both(&|side| {
            let (last, south) = (spans[side], side == 1);
            let first = of(year_of(year, last), south);
            (if first.0 < last.1 { first } else { of(year_of(year, last) - 1, south) }, last)
        }),
    }
}

/// A number alone takes the month of the day at the other end: "du 3 au 5 juillet", "July 19-21".
fn same_month(number: i32, other: &Term) -> Option<Term> {
    let of = move |own: Span| {
        let (year, month, _) = civil(own.0);
        days(at(year, month, number), 1)
    };
    match other {
        Term::Once { spans, year, is_day: true } => Some(Term::Once { spans: spans.map(of), year: *year, is_day: true }),
        Term::Yearly { of: other, is_day: true } => {
            let other = other.clone();
            Some(yearly(move |year, south| of(other(year, south))))
        }
        _ => None,
    }
}

pub struct Read {
    /// The word after its last.
    pub end: usize,
    pub term: Term,
    pub weak: Option<Weak>,
}

fn read(end: usize, term: Term) -> Read {
    Read { end, term, weak: None }
}

/// Reads dates among words.
pub struct Reader<'a> {
    words: &'a [Word<'a>],
    things: HashMap<String, (Thing, Option<Weak>)>,
    numbers: HashMap<String, i32>,
    /// The longest ways to say each are the first.
    roles: HashMap<Role, Vec<Vec<String>>>,
    ago: Vec<[Vec<String>; 2]>,
    lang: &'a str,
    today: i64,
}

fn keys(phrase: &str) -> Vec<String> {
    words_of(phrase).into_iter().map(|own| own.word).collect()
}

fn listed(list: &str) -> impl Iterator<Item = &str> {
    list.split('|').filter(|own| !own.is_empty())
}

impl<'a> Reader<'a> {
    pub fn new(words: &'a [Word<'a>], lang: &'a str, now: i64) -> Self {
        let mut own =
            Self { words, things: HashMap::new(), numbers: HashMap::new(), roles: HashMap::new(), ago: Vec::new(), lang, today: i64::from(day_of(now)) * DAY };
        // The last one's meaning of a word stays
        for vocabulary in vocabularies(lang) {
            let mut add = |entry: &str, thing: Thing, weak: Weak| {
                let (sure, other) = entry.split_once(';').unwrap_or((entry, ""));
                own.things.extend(listed(sure).map(|name| (keys(name).join(" "), (thing, None))));
                own.things.extend(listed(other).map(|name| (keys(name).join(" "), (thing, Some(if name == "mar" { Weak::Short } else { weak })))));
            };
            // Weekdays come first, as "mar" is a month where it's both
            vocabulary.weekdays.iter().zip(0..).for_each(|(entry, day)| add(entry, Thing::Weekday(day), Weak::Short));
            vocabulary.months.iter().zip(0..).for_each(|(entry, month)| add(entry, Thing::Month(month), Weak::Thing));
            vocabulary.seasons.iter().zip(0..).for_each(|(entry, season)| add(entry, Thing::Season(season), Weak::Thing));
            vocabulary.holidays.iter().for_each(|(holiday, entry)| add(entry, Thing::Holiday(*holiday), Weak::Thing));
            vocabulary.units.iter().for_each(|(unit, entry)| add(entry, Thing::Unit(*unit), Weak::Thing));
            vocabulary.days.iter().zip(0..).for_each(|(entry, back)| add(entry, Thing::Day(back), Weak::Thing));
            own.numbers.extend(vocabulary.numbers.split(';').zip(1..).flat_map(|(names, number)| listed(names).map(move |name| (fold(name), number))));
            vocabulary.roles.iter().for_each(|(role, names)| own.roles.entry(*role).or_default().extend(listed(names).map(keys)));
            own.ago.push(vocabulary.ago.map(keys));
        }
        own.roles.values_mut().for_each(|own| own.sort_by_key(|own| std::cmp::Reverse(own.len())));
        own
    }

    fn word(&self, at: usize) -> &str {
        self.words.get(at).map_or("", |own| &own.word)
    }

    fn follows(&self, at: usize, phrase: &[String]) -> bool {
        phrase.iter().enumerate().all(|(nth, word)| self.word(at + nth) == word)
    }

    /// How many words that are this begin here. 0 for none.
    fn is(&self, role: Role, at: usize) -> usize {
        self.roles.get(&role).and_then(|all| all.iter().find(|own| self.follows(at, own))).map_or(0, Vec::len)
    }

    fn thing(&self, at: usize) -> Option<(Thing, Option<Weak>, usize)> {
        (at + 1..=self.words.len().min(at + 4)).rev().find_map(|end| {
            let key = self.words[at..end].iter().map(|own| own.word.as_str()).collect::<Vec<_>>().join(" ");
            self.things.get(&key).map(|(thing, weak)| (*thing, *weak, end))
        })
    }

    fn day_number(&self, at: usize) -> Option<i32> {
        let word = self.word(at);
        let (number, ending) = word.split_at(word.bytes().take_while(u8::is_ascii_digit).count());
        let is_one = number.len() <= 2 && (ending.is_empty() || ending != "s" && ENDINGS.contains(&ending));
        number.parse().ok().filter(|own| is_one && (1..=31).contains(own))
    }

    fn year(&self, at: usize) -> Option<i32> {
        let word = self.word(at);
        word.parse().ok().filter(|own| word.len() == 4 && (1900..2100).contains(own))
    }

    /// The year here, or after "of", and where it ends.
    fn year_after(&self, at: usize) -> Option<(i32, usize)> {
        let at = if self.year(at).is_none() && self.is(Role::Of, at) == 1 { at + 1 } else { at };
        Some((self.year(at)?, at + 1))
    }

    /// The week, month and so on that's so many before the one that is now.
    fn unit_ago(&self, unit: Unit, back: i32) -> Term {
        let (year, month, day) = civil(self.today);
        let monday = self.today - i64::from(weekday(self.today) + back * 7) * DAY;
        match unit {
            Unit::Day => once(days(at(year, month, day - back), 1)),
            Unit::Week => once(days(monday, 7)),
            Unit::Weekend => once(days(monday + 5 * DAY, 2)),
            Unit::Month => once((at(year, month - back, 1), at(year, month - back + 1, 1))),
            Unit::Year => Self::whole_year(year - back),
        }
    }

    fn whole_year(year: i32) -> Term {
        Term::Once { spans: [(at(year, 0, 1), at(year + 1, 0, 1)); 2], year: Some(year), is_day: false }
    }

    /// "last June", "this Saturday", "last summer": the one that has passed, or the one that is now.
    fn current(&self, thing: Thing, last: bool) -> Option<Term> {
        match thing {
            Thing::Unit(Unit::Day) => None,
            Thing::Unit(unit) => Some(self.unit_ago(unit, i32::from(last))),
            Thing::Weekday(day) => {
                let since = weekday(self.today) - day;
                let since = if last { (since - 1).rem_euclid(7) + 1 } else { since };
                Some(once(days(self.today - i64::from(since) * DAY, 1)))
            }
            _ => {
                let Term::Yearly { of, .. } = Term::of_thing(thing)? else { return None };
                let (year, today) = (civil(self.today).0, self.today);
                let spans = [false, true].map(|south| {
                    let mut found = [year, year - 1, year - 2].map(|year| of(year, south)).into_iter();
                    let this = of(year, south);
                    if last { found.find(|own| own.1 <= today) } else { found.find(|own| own.0 <= today && today < own.1) }.unwrap_or(this)
                });
                Some(Term::Once { spans, year: None, is_day: false })
            }
        }
    }

    fn day_of_year(&self, month: i32, day: i32, end: usize) -> Option<Read> {
        // The 29th of February is a day of some years
        let of = move |year: i32| if civil(at(year, month, day)).1 == month { days(at(year, month, day), 1) } else { (0, 0) };
        let is = |year: i32| of(year) != (0, 0);
        let term = Term::Yearly { of: Rc::new(move |year, _| of(year)), is_day: true };
        match self.year_after(end) {
            _ if !is(2000) => None,
            Some((year, end)) => is(year).then(|| read(end, term.in_year(year))),
            None => Some(read(end, term)),
        }
    }

    fn numeric(&self, i: usize) -> Option<Read> {
        let word = self.word(i);
        let all = parts(word)?;
        let begins_with_year = word.as_bytes().get(4).is_none_or(|own| !own.is_ascii_digit()) && word.bytes().take(4).all(|own| own.is_ascii_digit());
        let (year, month, day) = match all[..] {
            [year, month] if begins_with_year => (year, month, None),
            [month, year] => (year, month, None),
            [year, month, day] if begins_with_year => (year, month, Some(day)),
            [month, day, year] if self.lang.starts_with("en") => (year, month, Some(day)),
            [day, month, year] => (year, month, Some(day)),
            _ => return None,
        };
        let this = civil(self.today).0;
        let year = if year >= 100 { year } else { year + if year <= this % 100 { 2000 } else { 1900 } };
        let Some(day) = day else {
            let span = (at(year, month - 1, 1), at(year, month, 1));
            return Some(read(i + 1, Term::Once { spans: [span; 2], year: Some(year), is_day: false }));
        };
        let start = at(year, month - 1, day);
        (civil(start) == (year, month - 1, day)).then(|| read(i + 1, Term::Once { spans: [days(start, 1); 2], year: Some(year), is_day: true }))
    }

    fn decade(&self, i: usize) -> Option<Read> {
        let lead = self.is(Role::Decade, i);
        let word = self.word(i + lead);
        let digits = word.strip_suffix('s').or((lead > 0).then_some(word))?;
        let number: i32 = digits.parse().ok().filter(|own| [2, 4].contains(&digits.len()) && own % 10 == 0)?;
        let first = match number {
            0..30 => 2000 + number,
            30..100 => 1900 + number,
            1900..=2090 => number,
            _ => return None,
        };
        Some(read(i + lead + 1, once((at(first, 0, 1), at(first + 10, 0, 1)))))
    }

    fn ago(&self, i: usize) -> Option<Read> {
        self.ago.iter().filter(|[before, _]| self.follows(i, before)).find_map(|[before, after]| {
            let count = i + before.len();
            let word = self.word(count);
            let number = word.parse().ok().filter(|own| (0..1000).contains(own)).or_else(|| self.numbers.get(word).copied())?;
            let (Thing::Unit(unit), _, end) = self.thing(count + 1)? else { return None };
            self.follows(end, after).then(|| read(end + after.len(), self.unit_ago(unit, number)))
        })
    }

    /// A day, a month, a year or the like.
    fn single(&self, i: usize) -> Option<Read> {
        if let Some(own) = self.numeric(i).or_else(|| self.ago(i)).or_else(|| self.decade(i)) {
            return Some(own);
        }
        for (role, last) in [(Role::LastBefore, true), (Role::ThisBefore, false)] {
            let len = self.is(role, i);
            if len > 0
                && let Some((thing, _, end)) = self.thing(i + len)
                && let Some(term) = self.current(thing, last)
            {
                // "ce mois-ci" says it twice
                return Some(read(end + self.is(Role::ThisAfter, end), term));
            }
        }
        if let Some((thing, weak, end)) = self.thing(i) {
            if let Thing::Day(back) = thing {
                return Some(read(end, self.unit_ago(Unit::Day, back)));
            }
            for (role, last) in [(Role::LastAfter, true), (Role::ThisAfter, false)] {
                let len = self.is(role, end);
                if len > 0
                    && let Some(term) = self.current(thing, last)
                {
                    return Some(read(end + len, term));
                }
            }
            if let Thing::Month(month) = thing
                && let Some(own) = self.day_number(end).and_then(|day| self.day_of_year(month, day, end + 1))
            {
                return Some(own);
            }
            let term = Term::of_thing(thing)?;
            if let (Term::Yearly { .. }, Some((year, end))) = (&term, self.year_after(end)) {
                return Some(read(end, term.in_year(year)));
            }
            let weak = if matches!(thing, Thing::Season(_) | Thing::Unit(_)) { Some(Weak::Thing) } else { weak };
            return Some(Read { end, term, weak });
        }
        if let Some(day) = self.day_number(i) {
            let of = (i + 1..i + 3).take_while(|at| self.is(Role::Of, *at) == 1).count();
            if let Some((Thing::Month(month), _, end)) = self.thing(i + 1 + of) {
                return self.day_of_year(month, day, end);
            }
        }
        self.year(i).map(|year| read(i + 1, Self::whole_year(year)))
    }

    fn range(&self, i: usize) -> Option<Read> {
        [(Some(Role::Between), Role::And), (Some(Role::From), Role::To), (None, Role::To)].into_iter().find_map(|(opening, middle)| {
            let lead = opening.map_or(0, |role| self.is(role, i));
            if opening.is_some() && lead == 0 {
                return None;
            }
            let (start, first) = (i + lead, self.single(i + lead));
            let number = self.day_number(start);
            if first.is_none() && number.is_none() {
                return None;
            }
            let after = first.as_ref().map_or(start + 1, |own| own.end);
            let joined = self.is(middle, after);
            let is_dash = self.words.get(after).is_some_and(|own| ["-", "–", "—"].contains(&own.gap.trim()));
            if joined == 0 && !is_dash {
                return None;
            }
            let next = after + joined;
            let second = self.single(next);
            let (a, b) = match (&first, &second) {
                (Some(a), Some(b)) => (a.term.clone(), b.term.clone()),
                (Some(a), None) => (a.term.clone(), same_month(self.day_number(next)?, &a.term)?),
                (None, Some(b)) => (same_month(number?, &b.term)?, b.term.clone()),
                (None, None) => return None,
            };
            let term = between(&a, &b)?;
            Some(match (second, self.year_after(next + 1)) {
                (Some(second), _) => read(second.end, term),
                (None, Some((year, end))) if matches!(term, Term::Yearly { .. }) => read(end, term.in_year(year)),
                (None, _) => read(next + 1, term),
            })
        })
    }

    /// "since 2022", "before June", "after Christmas 2023".
    fn open(&self, i: usize) -> Option<Read> {
        [Role::Since, Role::Before, Role::After, Role::Until].into_iter().find_map(|role| {
            let len = self.is(role, i);
            let own = if len > 0 { self.single(i + len)? } else { return None };
            let spans = match &own.term {
                Term::Once { spans, .. } => *spans,
                // Without a year it's the last one that has begun
                Term::Yearly { of, .. } => [false, true].map(|south| {
                    let year = civil(self.today).0;
                    if of(year, south).0 <= self.today { of(year, south) } else { of(year - 1, south) }
                }),
                Term::Weekly(_) => return None,
            };
            let spans = spans.map(|(start, end)| match role {
                Role::Since => (start, NEVER.1),
                Role::Before => (NEVER.0, start),
                Role::After => (end, NEVER.1),
                _ => (NEVER.0, end),
            });
            Some(read(own.end, Term::Once { spans, year: None, is_day: false }))
        })
    }

    /// The date that begins with this word, if one does.
    pub fn read(&self, at: usize) -> Option<Read> {
        self.range(at).or_else(|| self.open(at)).or_else(|| self.single(at))
    }

    /// Whether what's before a word says that it's a time: "in May", "en el verano".
    pub fn is_said_as_time(&self, at: usize) -> bool {
        // As it was typed: "à" says a time, and "a" is a word of English
        let is = |role: Role, before: usize, typed: bool| {
            let Some(word) = at.checked_sub(before).map(|at| &self.words[at]) else { return false };
            let words = vocabularies(self.lang).flat_map(|own| own.roles).filter(|own| own.0 == role).flat_map(|own| listed(own.1));
            words.into_iter().any(|own| own == if typed { &word.typed } else { &word.word })
        };
        is(Role::At, if is(Role::Article, 1, false) { 2 } else { 1 }, true)
    }
}
