//! Finding words in a terminal or in a text that's written in.
use std::ops::Range;

use paper::{Action, Align, ControlSize, FlexDirection, Node, PaperButton, PaperColor, PaperFlex, PaperIcon, PaperInput, PaperSpacing, PaperText, nodes};

use crate::WORDS;

/// What's done with the bar.
pub struct Acts {
    pub typed: Action,
    pub next: Action,
    pub previous: Action,
    pub close: Action,
}

/// How that went so far.
pub enum Went {
    /// Nothing was looked for, or nobody counts.
    Unsaid,
    Missed,
    /// This one, of so many.
    At(usize, usize),
}

pub fn bar(lang: &str, words: &str, went: &Went, acts: Acts) -> Node {
    let say = |key: &str| WORDS.get(lang, &format!("find.{key}"), &[]);
    let button = |symbol: &str, title: &str, on_click: Action| PaperButton {
        size: ControlSize::Tiny,
        icon: true,
        title: say(title),
        on_click,
        children: nodes![PaperIcon { symbol: symbol.into(), ..Default::default() }],
        ..Default::default()
    };
    let input = PaperInput {
        key: "find".into(),
        icon: "search".into(),
        value: words.into(),
        placeholder: say("placeholder"),
        invalid: matches!(went, Went::Missed),
        size: ControlSize::Small,
        full_width: true,
        auto_focus: true,
        on_input: acts.typed,
        on_submit: acts.next.clone(),
        ..Default::default()
    };
    let note = match went {
        Went::Unsaid => None,
        Went::Missed => Some(say("noMatches")),
        Went::At(place, count) => Some(WORDS.get(lang, "find.at", &[("place", place), ("count", count)])),
    };
    let note = note.map(|children| PaperText { size: Some(1), color: Some(PaperColor::TextSubtle), truncate: true, children, ..Default::default() });
    let mut children = nodes![PaperFlex { grow: true, children: nodes![input], ..Default::default() }];
    children.extend(note.map(Node::from));
    children.extend(nodes![
        button("keyboard_arrow_up", "previous", acts.previous),
        button("keyboard_arrow_down", "next", acts.next),
        button("close", "close", acts.close),
    ]);
    PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap: PaperSpacing::Half, padding: PaperSpacing::Half, children, ..Default::default() }
        .into()
}

/// Where these words are in a text, whether their letters are small or not.
pub fn places(text: &str, words: &str) -> Vec<Range<usize>> {
    let wanted: Vec<char> = words.chars().flat_map(char::to_lowercase).collect();
    let end = |at: usize| {
        let mut left = wanted.as_slice();
        for (place, char) in text[at..].char_indices() {
            for small in char.to_lowercase() {
                left = left.strip_prefix(&[small])?;
            }
            if left.is_empty() {
                return Some(at + place + char.len_utf8());
            }
        }
        None
    };
    let mut all: Vec<Range<usize>> = Vec::new();
    if wanted.is_empty() {
        return all;
    }
    for (at, _) in text.char_indices() {
        if all.last().is_none_or(|last| last.end <= at)
            && let Some(end) = end(at)
        {
            all.push(at..end);
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_found_however_they_are_written() {
        assert_eq!(places("Port port\nPORTS", "port"), [0..4, 5..9, 10..14]);
        assert_eq!(places("aaaa", "aa"), [0..2, 2..4]);
        assert_eq!(places("École ÉCOLE", "école"), [0..6, 7..13]);
        assert!(places("abc", "").is_empty() && places("ab", "abc").is_empty());
    }
}
