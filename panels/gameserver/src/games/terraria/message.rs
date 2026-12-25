//! What a server says to those who join: one line, with tags that color it, as in `[c/FF5555:red]`. A tag of another
//! kind or color stays as it is.
use paper::styled::{Ink, Look, Styled};

use crate::games::colors::{COLORS, nearest};

/// The yellow that the game writes words without a color in.
pub const DEFAULT: &str = COLORS[14].2;

/// The color and words of a tag that this begins with, and what comes after it.
fn tag(own: &str) -> Option<(Ink, &str, &str)> {
    let own = own.strip_prefix("[c/").or(own.strip_prefix("[C/"))?;
    let (color, rest) = own.split_at_checked(6)?;
    let color = COLORS.iter().find(|own| own.2[1..].eq_ignore_ascii_case(color))?;
    let (words, rest) = rest.strip_prefix(':')?.split_once(']')?;
    Some((Ink::from_hex(color.2)?, words, rest))
}

pub fn read(message: &str) -> Styled {
    let (mut out, mut rest) = (Styled::default(), message);
    while let Some(next) = rest.chars().next() {
        if let Some((ink, words, after)) = tag(rest) {
            out.push(words, Look { ink: Some(ink), ..Default::default() });
            rest = after;
        } else {
            let (own, after) = rest.split_at(next.len_utf8());
            out.push(own, Look::default());
            rest = after;
        }
    }
    out
}

pub fn write(message: &Styled) -> String {
    let mut out = String::new();
    // Words that only differ in what the game doesn't show are in one tag
    let mut runs: Vec<(Option<&str>, String)> = Vec::new();
    for (range, look) in message.runs() {
        let (color, text) = (look.ink.and_then(nearest).map(|own| &own.2[1..]), message.text[range].replace('\n', " "));
        match runs.last_mut().filter(|own| own.0 == color) {
            Some(own) => own.1.push_str(&text),
            None => runs.push((color, text)),
        }
    }
    for (color, text) in runs {
        let Some(color) = color else {
            out.push_str(&text);
            continue;
        };
        // One of these would end the tag
        for (place, part) in text.split(']').enumerate() {
            out.push_str(if place > 0 { "]" } else { "" });
            if !part.is_empty() {
                out.push_str(&format!("[c/{}:{part}]", color.to_uppercase()));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_are_tags_and_all_else_stays_as_it_was_written() {
        for (own, text) in [
            ("Hi [c/FF5555:red] you", "Hi red you"),
            ("[c/123456:odd] [i:29] [c/FF5555:open", "[c/123456:odd] [i:29] [c/FF5555:open"),
            ("[c/55FF55:a]][c/55FF55:b] é", "a]b é"),
        ] {
            let message = read(own);
            assert_eq!((&*message.text, &*write(&message)), (text, own));
            // As a window sends it back
            assert_eq!(write(&Styled::read(&message.to_string())), own);
        }
        assert_eq!(read("[C/ff5555:red]"), read("[c/FF5555:red]"));
    }

    #[test]
    fn it_stays_one_line_in_the_colors_of_the_game() {
        let mut own = Styled::default();
        own.push("one\n", Look { bold: true, ..Default::default() });
        own.push("two", Look { ink: Some(Ink::Rgb(250, 90, 80)), ..Default::default() });
        own.push("three", Look { ink: Some(Ink::Rgb(255, 85, 85)), italic: true, ..Default::default() });
        assert_eq!(write(&own), "one [c/FF5555:twothree]");
    }
}
