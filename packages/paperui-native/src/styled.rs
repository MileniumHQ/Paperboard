//! How words with a look are drawn.
use std::ops::Range;

use gpui::*;
use paper::{
    StyledColor,
    styled::{Ink, Look, Styled},
};

use crate::tokens::{self as t, Theme};

/// What's drawn for a hidden letter.
const COVER: &str = "▒";

/// The terminal's 16, as `PaperConsole` has them.
const NAMED: [u32; 16] = [
    0x000000, 0xbb0000, 0x00bb00, 0xbbbb00, 0x0000bb, 0xbb00bb, 0x00bbbb, 0xffffff, 0x555555, 0xff5555, 0x00ff00, 0xffff55, 0x5555ff, 0xff55ff, 0x55ffff,
    0xffffff,
];

/// How a color is drawn: as one of `shades` says for this theme, or just as it was written.
pub fn ink(color: Ink, shades: &[StyledColor], theme: &Theme) -> Rgba {
    let of = shades.iter().find(|own| Ink::from_hex(&own.color) == Some(color));
    match of.and_then(|own| Ink::from_hex(if theme.dark { &own.dark } else { &own.light })).unwrap_or(color) {
        Ink::Named(number) => rgb(NAMED[usize::from(number) % NAMED.len()]),
        Ink::Rgb(red, green, blue) => rgb(u32::from_be_bytes([0, red, green, blue])),
    }
}

pub fn highlight(look: Look, shades: &[StyledColor], theme: &Theme) -> HighlightStyle {
    HighlightStyle {
        color: look.ink.map(|color| ink(color, shades, theme).into()),
        background_color: look.paper.map(|paper| ink(paper, shades, theme).into()),
        font_weight: look.bold.then_some(FontWeight::BOLD),
        font_style: look.italic.then_some(FontStyle::Italic),
        underline: look.underline.then_some(UnderlineStyle { thickness: px(t::BORDER_WIDTH), color: None, wavy: false }),
        strikethrough: look.strikethrough.then_some(StrikethroughStyle { thickness: px(t::BORDER_WIDTH), color: None }),
        fade_out: None,
    }
}

/// What's read, and the look of each part of it that has one.
pub fn shown(written: &str, shades: &[StyledColor], theme: &Theme) -> (SharedString, Vec<(Range<usize>, HighlightStyle)>) {
    if !written.contains('\u{1b}') {
        return (written.into(), Vec::new());
    }
    let (mut text, mut looks) = (String::new(), Vec::new());
    let styled = Styled::read(written);
    for (range, look) in styled.runs() {
        let start = text.len();
        match look.hidden {
            true => styled.text[range].chars().for_each(|c| if c.is_whitespace() { text.push(c) } else { text.push_str(COVER) }),
            false => text.push_str(&styled.text[range]),
        }
        if look != Look::default() {
            looks.push((start..text.len(), highlight(look, shades, theme)));
        }
    }
    (text.into(), looks)
}

#[cfg(test)]
mod tests {
    // `gpui` has a `test` of its own
    use core::prelude::rust_2021::test;

    use super::*;

    #[test]
    fn a_color_with_shades_is_drawn_as_the_themes_and_others_as_they_are() {
        let gold = StyledColor { color: "#ffaa00".into(), light: "#a45f00".into(), dark: "#fea92f".into(), ..Default::default() };
        let of = |hex: &str, theme: Theme| u32::from(ink(Ink::from_hex(hex).unwrap(), std::slice::from_ref(&gold), &theme)) >> 8;
        assert_eq!((of("#ffaa00", crate::light()), of("#ffaa00", crate::dark()), of("#ffaa01", crate::dark())), (0xa45f00, 0xfea92f, 0xffaa01));
    }
}
