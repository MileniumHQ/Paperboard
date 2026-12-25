//! Times, the way a person says them.
use jiff::{
    Timestamp, Zoned,
    civil::{Date, DateTime},
    tz::TimeZone,
};
use paper::lang::{WHEN, WHEN_ENDS};
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::WORDS;

/// "Today at 4:52 PM", "Nov 3" or "Mar 2, 2024".
pub fn date(time: Option<u64>, lang: &str) -> String {
    time.and_then(local).map_or_else(|| "—".into(), |time| capital(&date_from(&time, &Zoned::now(), lang, false)))
}

/// "4:52 PM".
pub fn time(time: u64, lang: &str) -> String {
    local(time).map_or_else(String::new, |time| clock(time.datetime(), lang))
}

/// "Dec 11, 2026, 8:00 AM".
pub fn exact(time: Option<u64>, lang: &str) -> String {
    time.and_then(local).map_or_else(String::new, |time| whole(time.datetime(), ' ', lang))
}

fn local(time: u64) -> Option<Zoned> {
    Timestamp::from_millisecond(i64::try_from(time).ok()?).ok().map(|time| time.to_zoned(TimeZone::system()))
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// "July 2024".
pub fn month(time: DateTime, lang: &str) -> String {
    let month = WORDS.get(lang, &format!("files.wholeMonths.{}", time.month()), &[]);
    capital(&WORDS.get(lang, "files.monthOfYear", &[("month", &month), ("year", &time.year())]))
}

/// "December 11, 2026".
pub fn long_date(time: DateTime, lang: &str) -> String {
    let month = WORDS.get(lang, &format!("files.wholeMonths.{}", time.month()), &[]);
    WORDS.get(lang, "files.longDate", &[("month", &month), ("day", &time.day()), ("year", &time.year())])
}

/// What a clock shows: "10:07 PM", "Thursday", "December 24" and "Thu, Dec 24".
pub fn now(lang: &str) -> (Zoned, [String; 4]) {
    let now = Zoned::now();
    let (time, weekday) = (now.datetime(), |of: &str| WORDS.get(lang, &format!("files.{of}.{}", now.weekday().to_monday_one_offset()), &[]));
    let month = WORDS.get(lang, &format!("files.wholeMonths.{}", time.month()), &[]);
    let date = WORDS.get(lang, "files.date", &[("month", &month), ("day", &time.day())]);
    let short = WORDS.get(lang, "files.dayOf", &[("weekday", &weekday("days")), ("date", &day(time, false, lang))]);
    let words = [clock(time, lang), capital(&weekday("wholeDays")), date, short];
    (now, words)
}

/// "today", "Saturday" when that's a few days ago, "Sat, Jul 19" or "Fri, Jul 19, 2024".
fn day_name(day: Date, today: Date, lang: &str) -> String {
    let weekday = |of: &str| WORDS.get(lang, &format!("files.{of}.{}", day.weekday().to_monday_one_offset()), &[]);
    match today.since(day).map_or(-1, |own| own.get_days()) {
        0 => WORDS.get(lang, "files.thisDay", &[]),
        1 => WORDS.get(lang, "files.lastDay", &[]),
        2..7 => weekday("wholeDays"),
        _ => WORDS.get(lang, "files.dayOf", &[("weekday", &weekday("days")), ("date", &self::day(day.into(), day.year() != today.year(), lang))]),
    }
}

/// "Jul 3 – 10, 2024".
fn days(from: Date, to: Date, lang: &str) -> String {
    if from == to {
        return day(to.into(), true, lang);
    }
    if from.first_of_month() == to.first_of_month() {
        let month = WORDS.get(lang, &format!("files.months.{}", to.month()), &[]);
        return WORDS.get(lang, "files.daysOf", &[("month", &month), ("day", &from.day()), ("last", &to.day()), ("year", &to.year())]);
    }
    let first = day(from.into(), from.year() != to.year(), lang);
    WORDS.get(lang, "files.fromTo", &[("from", &first), ("to", &day(to.into(), true, lang))])
}

/// "Jul 19, 2024 at 6:04 PM".
pub fn moment(time: DateTime, lang: &str) -> String {
    WORDS.get(lang, "files.dateAt", &[("date", &day(time, true, lang)), ("time", &clock(time, lang))])
}

/// "Dec 11, 2026, 8:00 AM", "Dec 11, 2026 · 08:00" when it's `#`, "Dec 11, 2026" when it's `*`, or "12/11/2026" when it's `%`.
fn whole(time: DateTime, how: char, lang: &str) -> String {
    let date = day(time, true, lang);
    match how {
        '*' => date,
        '%' => {
            let two = |part: i8| format!("{part:02}");
            let values: [(&str, &dyn std::fmt::Display); 5] =
                [("month", &time.month()), ("day", &time.day()), ("year", &time.year()), ("month2", &two(time.month())), ("day2", &two(time.day()))];
            WORDS.get(lang, "files.plainDate", &values)
        }
        '#' => WORDS.get(lang, "files.dateAndClock", &[("date", &date), ("time", &format!("{:02}:{:02}", time.hour(), time.minute()))]),
        _ => WORDS.get(lang, "files.dateAndTime", &[("date", &date), ("time", &clock(time, lang))]),
    }
}

fn clock(time: DateTime, lang: &str) -> String {
    let (hour, minute) = (time.hour(), format!("{:02}", time.minute()));
    let clock = if hour < 12 { "files.morning" } else { "files.afternoon" };
    WORDS.get(lang, clock, &[("hour", &((hour + 11) % 12 + 1)), ("hour24", &hour), ("minute", &minute)])
}

fn day(time: DateTime, with_year: bool, lang: &str) -> String {
    let month = WORDS.get(lang, &format!("files.months.{}", time.month()), &[]);
    let words = if with_year { "files.dateOfYear" } else { "files.date" };
    WORDS.get(lang, words, &[("month", &month), ("day", &time.day()), ("year", &time.year())])
}

/// "4:05 PM" on that day, "yesterday", "Nov 3" or "Mar 2, 2024".
fn lately(time: &Zoned, now: &Zoned, lang: &str) -> String {
    match now.date().since(time.date()).map_or(-1, |own| own.get_days()) {
        0 => clock(time.datetime(), lang),
        1 => WORDS.get(lang, "files.lastDay", &[]),
        _ => day(time.datetime(), time.year() != now.year(), lang),
    }
}

/// As it's inside a sentence.
fn date_from(time: &Zoned, now: &Zoned, lang: &str, with_time: bool) -> String {
    let clock = clock(time.datetime(), lang);
    let is = |day: Result<Zoned, jiff::Error>| day.is_ok_and(|day| day.date() == time.date());
    let near = [("files.today", is(Ok(now.clone()))), ("files.yesterday", is(now.yesterday())), ("files.tomorrow", is(now.tomorrow()))];
    if let Some((words, _)) = near.into_iter().find(|(_, is)| *is) {
        return WORDS.get(lang, words, &[("time", &clock)]);
    }
    let date = day(time.datetime(), time.year() != now.year(), lang);
    if with_time { WORDS.get(lang, "files.dateAt", &[("date", &date), ("time", &clock)]) } else { date }
}

/// Reads what a panel says, with each time in it (`paper::lang::when`) the way it's said here.
pub fn read<T: DeserializeOwned>(text: &[u8], lang: &str) -> serde_json::Result<T> {
    let has = |mark: &[u8]| text.windows(mark.len()).any(|own| own.eq_ignore_ascii_case(mark));
    // Some write it as itself, and some as an escape
    if !has(WHEN.encode_utf8(&mut [0; 4]).as_bytes()) && !has(br"\ue000") {
        return serde_json::from_slice(text);
    }
    let mut value = serde_json::from_slice(text)?;
    let clock = |time: &str| Some(Timestamp::from_millisecond(time.parse().ok()?).ok()?.to_zoned(TimeZone::UTC).datetime());
    fill(&mut value, &|time| match (time.strip_prefix('='), time.split_once('~')) {
        _ if time.starts_with(['!', '#', '*', '%']) => Some(whole(local(time[1..].parse().ok()?)?.datetime(), time.chars().next()?, lang)),
        _ if time.starts_with('^') => Some(self::clock(local(time[1..].parse().ok()?)?.datetime(), lang)),
        _ if time.starts_with('&') => Some(lately(&local(time[1..].parse().ok()?)?, &Zoned::now(), lang)),
        _ if time.starts_with('@') => Some(self::clock(Date::MIN.at(time[1..].parse().ok()?, 0, 0, 0), lang)),
        (Some(time), _) => Some(moment(clock(time)?, lang)),
        (_, Some(("", day))) => Some(day_name(clock(day)?.date(), Zoned::now().date(), lang)),
        (_, Some((from, to))) => Some(days(clock(from)?.date(), clock(to)?.date(), lang)),
        _ => Some(date_from(&local(time.parse().ok()?)?, &Zoned::now(), lang, true)),
    });
    serde_json::from_value(value)
}

fn fill(value: &mut Value, say: &impl Fn(&str) -> Option<String>) {
    match value {
        Value::String(text) if text.contains(WHEN) => *text = filled(text, say),
        Value::Array(all) => all.iter_mut().for_each(|own| fill(own, say)),
        Value::Object(all) => all.values_mut().for_each(|own| fill(own, say)),
        _ => {}
    }
}

fn filled(text: &str, say: &impl Fn(&str) -> Option<String>) -> String {
    let mut parts = text.split(WHEN);
    let mut out: String = parts.next().unwrap_or_default().into();
    for part in parts {
        let said = part.split_once(WHEN_ENDS).and_then(|(time, rest)| Some((say(time)?, rest)));
        // A file can have such a name
        let Some((time, rest)) = said else {
            out.push_str(part);
            continue;
        };
        out.push_str(&if out.is_empty() { capital(&time) } else { time });
        out.push_str(rest);
    }
    out
}

#[cfg(test)]
mod tests {
    use jiff::civil::date;
    use paper::lang::{clock, when};

    use super::{TimeZone, Zoned, capital, date_from, day_name, days, filled, lately, moment, month, read, whole};

    fn at(year: i16, month: i8, day: i8, hour: i8, minute: i8) -> Zoned {
        date(year, month, day).at(hour, minute, 0, 0).to_zoned(TimeZone::UTC).unwrap()
    }

    #[test]
    fn dates_read_the_way_each_language_has_them() {
        let now = at(2026, 3, 1, 9, 0);
        assert_eq!(capital(&date_from(&at(2026, 3, 1, 0, 5), &now, "en", false)), "Today at 12:05 AM");
        assert_eq!(date_from(&at(2026, 2, 28, 16, 52), &now, "fr-CA", true), "hier à 16\u{a0}h\u{a0}52");
        assert_eq!(date_from(&at(2026, 3, 2, 1, 0), &now, "es-MX", true), "mañana, 1:00 a.m.");
        assert_eq!(date_from(&at(2026, 1, 7, 1, 0), &now, "es-MX", false), "7 ene");
        assert_eq!(date_from(&at(2026, 1, 7, 1, 0), &at(2027, 1, 7, 1, 0), "en", true), "Jan 7, 2026 at 1:00 AM");
        let short = [at(2026, 3, 1, 0, 5), at(2026, 2, 28, 16, 52), at(2026, 1, 7, 1, 0), at(2024, 3, 2, 1, 0)].map(|own| lately(&own, &now, "en"));
        assert_eq!(short, ["12:05 AM", "yesterday", "Jan 7", "Mar 2, 2024"]);
        let taken = date(2024, 7, 19).at(18, 4, 0, 0);
        assert_eq!([month(taken, "en"), moment(taken, "en")], ["July 2024", "Jul 19, 2024 at 6:04 PM"]);
        assert_eq!([month(taken, "fr-CA"), month(taken, "es-MX")], ["Juillet 2024", "Julio de 2024"]);
    }

    #[test]
    fn days_are_named_by_how_long_ago_they_are() {
        let today = date(2026, 12, 24);
        let said = |day, lang| day_name(day, today, lang);
        assert_eq!([said(today, "en"), said(date(2026, 12, 23), "fr"), said(date(2026, 12, 18), "es")], ["today", "hier", "viernes"]);
        assert_eq!([said(date(2026, 12, 17), "en"), said(date(2024, 7, 19), "fr")], ["Thu, Dec 17", "ven. 19 juill. 2024"]);
        let made = date(2026, 12, 11).at(16, 5, 0, 0);
        assert_eq!(['!', '#', '*', '%'].map(|how| whole(made, how, "en")), ["Dec 11, 2026, 4:05 PM", "Dec 11, 2026 · 16:05", "Dec 11, 2026", "12/11/2026"]);
        assert_eq!([whole(made, '%', "es-MX"), whole(date(2023, 5, 2).into(), '%', "fr-CA")], ["11/12/2026", "2023-05-02"]);
        let spans = [((2024, 7, 3), (2024, 7, 10)), ((2024, 6, 28), (2024, 7, 4)), ((2023, 12, 28), (2024, 1, 4)), ((2024, 7, 3), (2024, 7, 3))];
        let said = spans.map(|(from, to)| days(date(from.0, from.1, from.2), date(to.0, to.1, to.2), "en"));
        assert_eq!(said, ["Jul 3 – 10, 2024", "Jun 28 – Jul 4, 2024", "Dec 28, 2023 – Jan 4, 2024", "Jul 3, 2024"]);
        assert_eq!(days(date(2024, 7, 3), date(2024, 7, 10), "fr"), "3–10 juill. 2024");
    }

    #[test]
    fn a_time_in_a_text_is_said_here() {
        let say = |time: &str| (time == "5").then(|| "today".to_string());
        assert_eq!(filled(&format!("Last {}. Next {}", when(5), when(5)), &say), "Last today. Next today");
        assert_eq!(filled(&format!("{} was the last", when(5)), &say), "Today was the last");
        assert_eq!(read::<String>(serde_json::to_string(&clock(1_721_412_240_000)).unwrap().as_bytes(), "en").unwrap(), "Jul 19, 2024 at 6:04 PM");
        let read = |text: String| read::<String>(serde_json::to_string(&text).unwrap().as_bytes(), "en").unwrap();
        assert_eq!(read(paper::lang::day(1_721_412_240_000)), "Fri, Jul 19, 2024");
        assert_eq!(read(paper::lang::days(-86_400_000, 1_721_412_240_000)), "Dec 31, 1969 – Jul 19, 2024");
        assert_eq!([read(paper::lang::hour(0)), read(paper::lang::hour(16))], ["12:00 AM", "4:00 PM"]);
        assert_eq!(filled("\u{e000}no time", &say), "no time");
    }
}
