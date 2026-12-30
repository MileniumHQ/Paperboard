//! What a script's icon can be, as PaperUI's picker keeps it: an icon's name, or `emoji:` or `monogram:` with what to show.
use std::sync::LazyLock;

use paper::problem::Problem;
use serde::de::IgnoredAny;
use unicode_segmentation::UnicodeSegmentation;

use super::problem;

/// For one that has none of its own.
pub const DEFAULT: &str = "code";
/// The most letters of a monogram.
const LETTERS: usize = 3;
/// How many are suggested for one that isn't there.
const MOST: usize = 5;

/// Each icon's name and what else it's found by, the most used first.
static ICONS: LazyLock<Vec<(String, String, IgnoredAny)>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../../packages/paperui/src/symbols/data/icons.json")).expect("it's a file of PaperUI's"));

/// Puts it as it's kept, since agents write an emoji by itself, and says what's there instead of one that isn't.
pub fn check(icon: &str) -> Result<String, Problem> {
    let icon = icon.trim();
    let is_monogram = |own: &str| (1..=LETTERS).contains(&own.graphemes(true).count()) && own.graphemes(true).all(|own| own.starts_with(char::is_alphanumeric));
    if ICONS.iter().any(|(name, ..)| name == icon) || icon.strip_prefix("monogram:").is_some_and(is_monogram) {
        return Ok(icon.into());
    }
    let emoji = icon.strip_prefix("emoji:").unwrap_or(icon);
    // Digits and signs begin some emoji, and are none by themselves
    if emoji.graphemes(true).count() == 1 && !emoji.is_ascii() && !emoji.chars().any(char::is_alphabetic) {
        return Ok(format!("emoji:{emoji}"));
    }
    let wanted = icon.to_lowercase();
    let wanted: Vec<_> = wanted.split(|own: char| !own.is_alphanumeric()).filter(|own| !own.is_empty()).collect();
    let has = |(name, words, _): &&(String, String, IgnoredAny)| {
        !wanted.is_empty() && wanted.iter().all(|own| name.split('_').chain(words.split(' ')).any(|word| word == *own))
    };
    let like: Vec<_> = ICONS.iter().filter(has).take(MOST).map(|(name, ..)| name.as_str()).collect();
    Err(if like.is_empty() { problem("noIcon").with("icon", icon) } else { problem("noIconLike").with("icon", icon).with("icons", like.join(", ")) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_can_write_it_as_it_would() {
        for (written, kept) in [(" code ", "code"), ("👋🏽", "emoji:👋🏽"), ("emoji:❤️", "emoji:❤️"), ("1️⃣", "emoji:1️⃣"), ("monogram:PB", "monogram:PB")]
        {
            assert_eq!(check(written).unwrap(), kept);
        }
        for wrong in ["", "é", "7", "👋👋", "monogram:", "monogram:LONG", "nothing like it"] {
            assert!(check(wrong).is_err(), "{wrong}");
        }
        assert!(check("trash").unwrap_err().say("en").contains("delete"));
    }
}
