//! Times, the way a person says them.
use jiff::{Timestamp, Zoned, civil::DateTime, tz::TimeZone};
use paper::lang::{WHEN, WHEN_ENDS};
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::WORDS;

/// "Today at 4:52 PM", "Nov 3" or "Mar 2, 2024".
pub fn date(time: Option<u64>, lang: &str) -> String {
    time.and_then(local).map_or_else(|| "—".into(), |time| capital(&date_from(&time, &Zoned::now(), lang, false)))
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

/// "Jul 19, 2024 at 6:04 PM".
pub fn moment(time: DateTime, lang: &str) -> String {
    WORDS.get(lang, "files.dateAt", &[("date", &day(time, true, lang)), ("time", &clock(time, lang))])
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
    fill(&mut value, &|time| match time.strip_prefix('=') {
        Some(clock) => Some(moment(Timestamp::from_millisecond(clock.parse().ok()?).ok()?.to_zoned(TimeZone::UTC).datetime(), lang)),
        None => Some(date_from(&local(time.parse().ok()?)?, &Zoned::now(), lang, true)),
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

    use super::{TimeZone, Zoned, capital, date_from, filled, moment, month, read};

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
        let taken = date(2024, 7, 19).at(18, 4, 0, 0);
        assert_eq!([month(taken, "en"), moment(taken, "en")], ["July 2024", "Jul 19, 2024 at 6:04 PM"]);
        assert_eq!([month(taken, "fr-CA"), month(taken, "es-MX")], ["Juillet 2024", "Julio de 2024"]);
    }

    #[test]
    fn a_time_in_a_text_is_said_here() {
        let say = |time: &str| (time == "5").then(|| "today".to_string());
        assert_eq!(filled(&format!("Last {}. Next {}", when(5), when(5)), &say), "Last today. Next today");
        assert_eq!(filled(&format!("{} was the last", when(5)), &say), "Today was the last");
        assert_eq!(read::<String>(serde_json::to_string(&clock(1_721_412_240_000)).unwrap().as_bytes(), "en").unwrap(), "Jul 19, 2024 at 6:04 PM");
        assert_eq!(filled("\u{e000}no time", &say), "no time");
    }
}
