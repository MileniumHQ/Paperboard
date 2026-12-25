//! The icons and emoji someone can pick, by what they're called, and what a symbol is.
use std::{collections::HashMap, ops::Range, sync::LazyLock};

use gpui::SharedString;
use serde::Deserialize;
use unicode_segmentation::UnicodeSegmentation;

/// The most letters of a monogram.
pub const LETTERS: usize = 3;

pub struct Choice {
    /// As it's kept: an icon's name, or `emoji:` with it.
    pub symbol: SharedString,
    pub name: SharedString,
    /// Its name in small letters, and what else it's found by.
    title: String,
    words: String,
    /// The same emoji in the five colors of skin, from the lightest.
    pub tones: Vec<SharedString>,
}

/// Those there are to choose from, the most used first.
pub struct Choices {
    pub all: Vec<Choice>,
    /// The parts that emoji come in, by the key of what each is called.
    pub parts: Vec<(&'static str, Range<usize>)>,
    places: HashMap<SharedString, usize>,
}

fn sentence(text: &str) -> SharedString {
    let mut letters = text.chars();
    letters.next().map(|first| first.to_uppercase().chain(letters).collect::<String>()).unwrap_or_default().into()
}

impl Choices {
    fn new(all: Vec<Choice>, parts: Vec<(&'static str, Range<usize>)>) -> Self {
        let own = |(place, own): (usize, &Choice)| [&own.symbol].into_iter().chain(&own.tones).map(|own| (own.clone(), place)).collect::<Vec<_>>();
        let places = all.iter().enumerate().flat_map(own).collect();
        Self { all, parts, places }
    }

    pub fn icons() -> &'static Self {
        static ICONS: LazyLock<Choices> = LazyLock::new(|| {
            type Row = (String, String, serde::de::IgnoredAny);
            let rows: Vec<Row> = read(include_str!("../../../packages/paperui/src/symbols/data/icons.json"));
            let all = rows.into_iter().map(|(name, words, _)| {
                let title = name.replace('_', " ");
                Choice { name: sentence(&title), symbol: name.into(), title, words, tones: Vec::new() }
            });
            Choices::new(all.collect(), Vec::new())
        });
        &ICONS
    }

    pub fn emoji(lang: &str) -> &'static Self {
        static ENGLISH: LazyLock<Choices> = LazyLock::new(|| emoji(include_str!("../../../packages/paperui/src/symbols/data/emoji.en.json")));
        static SPANISH: LazyLock<Choices> = LazyLock::new(|| emoji(include_str!("../../../packages/paperui/src/symbols/data/emoji.es-419.json")));
        static FRENCH: LazyLock<Choices> = LazyLock::new(|| emoji(include_str!("../../../packages/paperui/src/symbols/data/emoji.fr-CA.json")));
        match lang.split('-').next() {
            Some("es") => &SPANISH,
            Some("fr") => &FRENCH,
            _ => &ENGLISH,
        }
    }

    pub fn find(&self, symbol: &str) -> Option<usize> {
        self.places.get(symbol).copied()
    }

    /// Those that a search finds. First come those with that name, then those whose name begins with it or has it in it, and
    /// then those that are only found by their other words.
    pub fn search(&self, typed: &str) -> Vec<usize> {
        let typed = typed.to_lowercase().replace('_', " ");
        let words: Vec<&str> = typed.split_whitespace().collect();
        let phrase = words.join(" ");
        let begins = |text: &str, word: &str| text.match_indices(word).any(|(at, _)| at == 0 || text[..at].ends_with(' '));
        let rank = |own: &Choice| match () {
            () if own.title == phrase => Some(0),
            () if own.title.starts_with(&phrase) => Some(1),
            () if begins(&own.title, &phrase) => Some(2),
            () if own.title.contains(&phrase) => Some(3),
            () if words.iter().all(|word| begins(&own.title, word) || begins(&own.words, word)) => Some(4),
            () if words.iter().all(|word| own.title.contains(word) || own.words.contains(word)) => Some(5),
            () => None,
        };
        let mut found: Vec<(u8, usize)> = self.all.iter().enumerate().filter_map(|(place, own)| Some((rank(own)?, place))).collect();
        found.sort_unstable();
        found.into_iter().map(|(_, place)| place).collect()
    }
}

fn read<T: for<'a> Deserialize<'a>>(file: &str) -> T {
    serde_json::from_str(file).expect("it's a file of PaperUI's")
}

fn emoji(file: &str) -> Choices {
    #[derive(Deserialize)]
    struct Part {
        id: String,
        emoji: Vec<Row>,
    }
    #[derive(Deserialize)]
    struct Row(String, String, String, #[serde(default)] Vec<String>);

    let (mut all, mut parts) = (Vec::new(), Vec::new());
    for Part { id, emoji } in read::<Vec<Part>>(file) {
        let key = match id.as_str() {
            "smileys-emotion" => "smileys",
            "people-body" => "people",
            "animals-nature" => "animals",
            "food-drink" => "food",
            "travel-places" => "travel",
            "activities" => "activities",
            "objects" => "objects",
            "symbols" => "symbols",
            "flags" => "flags",
            _ => unreachable!("PaperUI has no other part than these"),
        };
        parts.push((key, all.len()..all.len() + emoji.len()));
        let symbol = |own: &String| SharedString::from(format!("emoji:{own}"));
        all.extend(emoji.into_iter().map(|Row(own, name, words, tones)| Choice {
            symbol: symbol(&own),
            title: name.to_lowercase(),
            name: sentence(&name),
            words,
            tones: tones.iter().map(symbol).collect(),
        }));
    }
    Choices::new(all, parts)
}

/// One letter or number, or a few, in any script.
pub fn is_monogram(text: &str) -> bool {
    let letters: Vec<&str> = text.graphemes(true).collect();
    (1..=LETTERS).contains(&letters.len()) && letters.iter().all(|own| own.starts_with(char::is_alphanumeric))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_symbol_is_found_by_its_name_first() {
        let icons = Choices::icons();
        let names = |typed: &str| icons.search(typed).into_iter().map(|own| icons.all[own].symbol.to_string()).collect::<Vec<_>>();
        assert_eq!(names("computer")[0], "computer");
        assert_eq!(names(" Laptop_MAC ")[0], "laptop_mac");
        // By a word that isn't in its name
        assert!(names("macbook").contains(&"laptop_mac".to_string()));
        assert!(names("zzzz").is_empty());
    }

    #[test]
    fn emoji_have_names_in_every_language() {
        for (lang, name) in [("en", "Waving hand"), ("es-419", "Mano saludando"), ("fr-CA", "Signe de la main")] {
            let emoji = Choices::emoji(lang);
            assert_eq!(emoji.parts.len(), 9);
            let own = |symbol| &emoji.all[emoji.find(symbol).unwrap()];
            assert_eq!(own("emoji:👋").name, name);
            // One in a color of skin is the same emoji
            assert_eq!(own("emoji:👋🏽").name, name);
        }
    }

    #[test]
    fn a_monogram_is_a_few_letters() {
        assert!(["P", "ab1", "é", "日本"].into_iter().all(is_monogram));
        assert!(!["", "abcd", "a b", "a!", "😀"].into_iter().any(is_monogram));
    }
}
