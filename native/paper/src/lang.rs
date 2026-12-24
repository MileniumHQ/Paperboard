//! The words people see, kept out of the code in `lang/en.jsonc` and its translations.
use std::fmt::Display;

use serde_json::Value;

use crate::message::WORDS;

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
    /// named `count` picks between its plural forms.
    pub fn get(&self, lang: &str, key: &str, values: &[(&str, &dyn Display)]) -> String {
        self.find(lang, key, values).unwrap_or_else(|| panic!("no string {key}"))
    }

    /// The same for one that there may not be.
    pub fn find(&self, lang: &str, key: &str, values: &[(&str, &dyn Display)]) -> Option<String> {
        let base = |tag: &str| tag.split(['-', '_']).next().unwrap_or_default().to_lowercase();
        let place = |tree: &Value| key.split('.').try_fold(tree, |node, part| node.get(part)).cloned();
        let own = self.0.iter().find(|(tag, _)| base(tag) == base(lang)).and_then(|(tag, tree)| Some((*tag, place(tree)?)));
        let (tag, found) = own.or_else(|| Some(("en", place(&self.0[0].1)?)))?;
        let text = match &found {
            Value::String(text) => text,
            forms => {
                let count = values.iter().find(|(name, _)| *name == "count").map(|(_, count)| count.to_string());
                let one = count.as_deref() == Some("1") || count.as_deref() == Some("0") && base(tag) == "fr";
                let form = if one { forms.get("one") } else { None };
                form.or(forms.get("other")).and_then(Value::as_str).unwrap_or_else(|| panic!("{key} is a group of strings"))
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

/// The same the way logs have it, such as "Dec 11, 2026 · 16:05".
pub fn stamp(time: u64) -> String {
    format!("{WHEN}#{time}{WHEN_ENDS}")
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

/// A number of bytes, such as "4.2 MB".
pub fn size(lang: &str, bytes: u64) -> String {
    let units = ["kb", "mb", "gb", "tb"];
    let (mut amount, mut unit) = (bytes as f64 / 1024., 0);
    // One that would be written as 1024 is one of the next
    while amount >= 1023.5 && unit < units.len() - 1 {
        (amount, unit) = (amount / 1024., unit + 1);
    }
    if bytes < 1024 {
        return WORDS.get(lang, "sizes.bytes", &[("count", &bytes)]);
    }
    let amount = if amount < 9.95 { format!("{amount:.1}") } else { format!("{amount:.0}") };
    let amount = decimal(lang, amount.strip_suffix(".0").unwrap_or(&amount));
    WORDS.get(lang, &format!("sizes.{}", units[unit]), &[("amount", &amount)])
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
