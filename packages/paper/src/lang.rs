//! The words people see, kept out of the code in `lang/en.jsonc` and its translations.
use std::{collections::BTreeMap, fmt::Display};

use serde_json::Value;

use crate::message::{WORDS, Words};

/// The language of a tag, without its region.
fn base(tag: &str) -> String {
    tag.split(['-', '_']).next().unwrap_or_default().to_lowercase()
}

/// Of something in several languages, the one closest to `lang`, or else the English one.
pub fn closest<'a, T>(all: &'a BTreeMap<String, T>, lang: &str) -> Option<&'a T> {
    all.iter().find(|(tag, _)| base(tag) == base(lang)).map(|(_, own)| own).or_else(|| all.get("en"))
}

/// The text in the language closest to `lang`.
pub fn in_words(words: &Words, lang: &str) -> String {
    closest(words, lang).cloned().unwrap_or_default()
}

/// One program's words, in every language it has. English comes first and has every key.
pub struct Strings(Vec<(&'static str, Value)>);

/// Reads the languages beside a crate's source: `strings!("../lang")`.
#[macro_export]
macro_rules! strings {
    ($folder:literal) => {
        $crate::lang::Strings::new([
            ("en", include_str!(concat!($folder, "/en.jsonc"))),
            ("es-419", include_str!(concat!($folder, "/es-419.jsonc"))),
            ("fr-CA", include_str!(concat!($folder, "/fr-CA.jsonc"))),
        ])
    };
}

impl Strings {
    pub fn new(files: impl IntoIterator<Item = (&'static str, &'static str)>) -> Self {
        let read = |(tag, text)| (tag, serde_json::from_str(&without_comments(text)).unwrap_or_else(|error| panic!("lang/{tag}.jsonc: {error}")));
        Self(files.into_iter().map(read).collect())
    }

    /// The tags of its languages.
    pub fn langs(&self) -> impl Iterator<Item = &'static str> {
        self.0.iter().map(|(tag, _)| *tag)
    }

    /// The string at `key` in the language closest to `lang`, with its `{gaps}` filled. A number
    /// named `count` picks between its plural forms. One that isn't there is a mistake that ends a test, but
    /// nobody's servers or bots end for a word: it's told on stderr, and its key stands for it.
    pub fn get(&self, lang: &str, key: &str, values: &[(&str, &dyn Display)]) -> String {
        self.find(lang, key, values).unwrap_or_else(|| {
            debug_assert!(false, "no string {key}");
            eprintln!("no string {key}");
            key.into()
        })
    }

    /// The same for one that there may not be.
    pub fn find(&self, lang: &str, key: &str, values: &[(&str, &dyn Display)]) -> Option<String> {
        let place = |tree: &Value| key.split('.').try_fold(tree, |node, part| node.get(part)).cloned();
        let own = self.0.iter().find(|(tag, _)| base(tag) == base(lang)).and_then(|(tag, tree)| Some((*tag, place(tree)?)));
        let (tag, found) = own.or_else(|| Some(("en", place(&self.0[0].1)?)))?;
        let text = match &found {
            Value::String(text) => text,
            forms => {
                let count = values.iter().find(|(name, _)| *name == "count").map(|(_, count)| count.to_string());
                let one = count.as_deref() == Some("1") || count.as_deref() == Some("0") && base(tag) == "fr";
                let form = if one { forms.get("one") } else { None };
                form.or(forms.get("other")).and_then(Value::as_str)?
            }
        };
        Some(values.iter().fold(text.to_string(), |text, (name, value)| text.replace(&format!("{{{name}}}"), &value.to_string())))
    }
}

/// Around a time in any text a window shows: milliseconds since 1970.
pub const WHEN: char = '\u{e000}';
pub const WHEN_ENDS: char = '\u{e001}';

/// A time to put in a text. Each window says it in its own time zone, such as "today at 4:52 PM".
pub fn when(time: u64) -> String {
    format!("{WHEN}{time}{WHEN_ENDS}")
}

/// The same with its whole date, such as "Dec 11, 2026, 8:00 AM".
pub fn date(time: u64) -> String {
    format!("{WHEN}!{time}{WHEN_ENDS}")
}

/// Only the day of that, such as "Dec 11, 2026".
pub fn day_of(time: u64) -> String {
    format!("{WHEN}*{time}{WHEN_ENDS}")
}

/// The same in numbers, such as "12/11/2026".
pub fn date_only(time: u64) -> String {
    format!("{WHEN}%{time}{WHEN_ENDS}")
}

/// The same the way logs have it, such as "Dec 11, 2026 · 16:05".
pub fn stamp(time: u64) -> String {
    format!("{WHEN}#{time}{WHEN_ENDS}")
}

/// Only the time of that, such as "4:05 PM".
pub fn time_of(time: u64) -> String {
    format!("{WHEN}^{time}{WHEN_ENDS}")
}

/// As short as a list has it: "4:05 PM" when it's today, "yesterday", "Nov 3" or "Mar 2, 2024".
pub fn lately(time: u64) -> String {
    format!("{WHEN}&{time}{WHEN_ENDS}")
}

/// The same for a time that a clock showed somewhere, in milliseconds since 1970 as if that were UTC. It's
/// the same in every time zone, such as "Jul 19, 2024 at 6:04 PM".
pub fn clock(time: i64) -> String {
    format!("{WHEN}={time}{WHEN_ENDS}")
}

/// An hour of the day, such as "4:00 AM", whichever time zone it's in.
pub fn hour(hour: u8) -> String {
    format!("{WHEN}@{hour}{WHEN_ENDS}")
}

/// Only the day of such a time: "Today", "Saturday" or "Sat, Jul 19".
pub fn day(time: i64) -> String {
    format!("{WHEN}~{time}{WHEN_ENDS}")
}

/// From one such day to another, such as "Jun 28 – Jul 4, 2024".
pub fn days(from: i64, to: i64) -> String {
    format!("{WHEN}{from}~{to}{WHEN_ENDS}")
}

/// A number with its decimals the way `lang` has them.
pub fn decimal(lang: &str, number: impl Display) -> String {
    let text = number.to_string();
    if lang.starts_with("fr") { text.replace('.', ",") } else { text }
}

/// A whole number with its thousands apart, such as "12,000".
pub fn grouped(lang: &str, number: u64) -> String {
    let (text, gap) = (number.to_string(), if lang.starts_with("fr") { '\u{a0}' } else { ',' });
    let mut out = String::new();
    for (place, digit) in text.chars().enumerate() {
        if place > 0 && (text.len() - place).is_multiple_of(3) {
            out.push(gap);
        }
        out.push(digit);
    }
    out
}

/// A number that needn't be exact, such as "12.3K", as browsers write it.
pub fn compact(lang: &str, number: u64) -> String {
    let (mut own, mut unit) = (number as f64, 0);
    // One that would be written as 1000 is one of the next
    while own >= if unit == 0 { 1000. } else { 999.95 } && unit < 3 {
        (own, unit) = (own / 1000., unit + 1);
    }
    // Spanish has no word for thousands of millions
    if unit == 3 && lang.starts_with("es") {
        (own, unit) = (own * 1000., 2);
    }
    let units = match lang.split(['-', '_']).next() {
        Some("es") => ["", if number < 9950 { "\u{a0}K" } else { "\u{a0}k" }, "\u{a0}M", ""],
        Some("fr") => ["", "\u{a0}k", "\u{a0}M", "\u{a0}G"],
        _ => ["", "K", "M", "B"],
    };
    // A half goes up, even if it isn't quite one to a computer
    let own = format!("{:.1}", own + 1e-9);
    decimal(lang, own.strip_suffix(".0").unwrap_or(&own)) + units[unit]
}

/// How much of a whole this is, from 0 to 1, such as "14%". What's hardly any is "<1%".
pub fn percent(lang: &str, share: f64) -> String {
    let own = if share > 0. && share < 0.01 { "<1".into() } else { grouped(lang, (share * 100.).round().max(0.) as u64) };
    own + if lang.starts_with("fr") { "\u{a0}%" } else { "%" }
}

const UNITS: [&str; 4] = ["kb", "mb", "gb", "tb"];

/// So much of a unit, with what comes after its point only when it's small.
fn amount(lang: &str, own: f64) -> String {
    let own = if own < 9.95 { format!("{own:.1}") } else { format!("{own:.0}") };
    decimal(lang, own.strip_suffix(".0").unwrap_or(&own))
}

/// How much of a download is here, such as "5.6 / 6 GB".
pub fn progress(lang: &str, bytes: u64, of: u64) -> String {
    let (mut unit, mut by) = (0, 1024.);
    while unit < UNITS.len() - 1 && of as f64 >= by * 1024. {
        (unit, by) = (unit + 1, by * 1024.);
    }
    let [bytes, of] = [bytes.min(of), of].map(|own| amount(lang, own as f64 / by));
    WORDS.get(lang, &format!("sizes.{}", UNITS[unit]), &[("amount", &format!("{bytes} / {of}"))])
}

/// A number of bytes, such as "4.2 MB".
pub fn size(lang: &str, bytes: u64) -> String {
    let (mut own, mut unit) = (bytes as f64 / 1024., 0);
    // One that would be written as 1024 is one of the next
    while own >= 1023.5 && unit < UNITS.len() - 1 {
        (own, unit) = (own / 1024., unit + 1);
    }
    if bytes < 1024 {
        return WORDS.get(lang, "sizes.bytes", &[("count", &bytes)]);
    }
    WORDS.get(lang, &format!("sizes.{}", UNITS[unit]), &[("amount", &amount(lang, own))])
}

fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let (mut quoted, mut rest) = (false, text.chars().peekable());
    while let Some(c) = rest.next() {
        match c {
            '\\' if quoted => out.extend([Some(c), rest.next()].into_iter().flatten()),
            '/' if !quoted && rest.peek() == Some(&'/') => while rest.next_if(|c| *c != '\n').is_some() {},
            _ => {
                quoted ^= c == '"';
                out.push(c);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_are_short() {
        let sizes = [0, 1, 1023, 1024, 1536, 10 * 1024 * 1024, 1024 * 1024 - 1].map(|bytes| size("en", bytes));
        assert_eq!(sizes, ["0 bytes", "1 byte", "1023 bytes", "1 KB", "1.5 KB", "10 MB", "1 MB"]);
        assert_eq!(size("fr-CA", 1536), "1,5\u{a0}Ko");
        assert_eq!([999, 1000, 1234567].map(|number| grouped("en", number)), ["999", "1,000", "1,234,567"]);
    }

    #[test]
    fn large_numbers_are_short() {
        let all = [999, 1000, 1240, 9950, 12_345, 123_456, 999_950, 2_147_483_648].map(|own| ["en", "es-419", "fr-CA"].map(|lang| compact(lang, own)));
        assert_eq!(all.each_ref().map(|own| own[0].as_str()), ["999", "1K", "1.2K", "10K", "12.3K", "123.5K", "1M", "2.1B"]);
        let of = |place: usize| all.each_ref().map(|own| own[place].replace('\u{a0}', " "));
        assert_eq!(of(1), ["999", "1 K", "1.2 K", "10 k", "12.3 k", "123.5 k", "1 M", "2147.5 M"]);
        assert_eq!(of(2), ["999", "1 k", "1,2 k", "10 k", "12,3 k", "123,5 k", "1 M", "2,1 G"]);
    }

    #[test]
    fn words_come_in_the_language_asked_for_or_english() {
        let strings = Strings::new([
            (
                "en",
                r#"{"a": "Say \"hi\" // now", // a note
                "n": {"one": "{count} line", "other": "{count} lines"}, "b": {"c": "{x}!"}}"#,
            ),
            ("fr-CA", r#"{"n": {"one": "{count} ligne", "other": "{count} lignes"}}"#),
        ]);
        assert_eq!(strings.get("fr", "a", &[]), r#"Say "hi" // now"#);
        assert_eq!(strings.get("en-GB", "n", &[("count", &1)]), "1 line");
        assert_eq!(strings.get("en", "n", &[("count", &0)]), "0 lines");
        assert_eq!(strings.get("fr-FR", "n", &[("count", &0)]), "0 ligne");
        assert_eq!(strings.get("de", "b.c", &[("x", &"y")]), "y!");
    }
}
