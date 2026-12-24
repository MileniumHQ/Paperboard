//! How words with a look are drawn.
use std::ops::Range;

use gpui::*;
use paper::styled::{Ink, Look, Styled};

use crate::{
    terminal::theme_color,
    tokens::{self as t, Theme},
};

/// What's drawn for a hidden letter.
const COVER: &str = "▒";

/// Programs pick colors to be read on black. One that can't be read on the theme's surfaces is drawn
/// as light or dark as it has to be, with its hue, and is still a little lighter than one that was darker.
pub fn ink(color: Ink, theme: &Theme) -> Rgba {
    match color {
        Ink::Named(0 | 8) => theme.text_subtle,
        Ink::Named(number) => theme_color(number.into(), theme).into(),
        Ink::Rgb(..) => {
            let [lightness, a, b] = to_oklab(exact(color, theme));
            let step = lightness / 10.;
            of_oklab([if theme.dark { lightness.max(0.62 + step) } else { lightness.min(0.47 + step) }, a, b])
        }
    }
}

/// Just as it was said.
pub fn exact(color: Ink, theme: &Theme) -> Rgba {
    match color {
        Ink::Rgb(red, green, blue) => rgb(u32::from_be_bytes([0, red, green, blue])),
        Ink::Named(number) => theme_color(number.into(), theme).into(),
    }
}

/// Björn Ottosson's Oklab, which CSS has as `oklab()`.
fn to_oklab(color: Rgba) -> [f32; 3] {
    let linear = |part: f32| if part <= 0.04045 { part / 12.92 } else { ((part + 0.055) / 1.055).powf(2.4) };
    let [r, g, b] = [color.r, color.g, color.b].map(linear);
    let l = (0.412_221_46 * r + 0.536_332_55 * g + 0.051_445_995 * b).cbrt();
    let m = (0.211_903_5 * r + 0.680_699_5 * g + 0.107_396_96 * b).cbrt();
    let s = (0.088_302_46 * r + 0.281_718_85 * g + 0.629_978_7 * b).cbrt();
    [
        0.210_454_26 * l + 0.793_617_8 * m - 0.004_072_047 * s,
        1.977_998_5 * l - 2.428_592_2 * m + 0.450_593_7 * s,
        0.025_904_037 * l + 0.782_771_77 * m - 0.808_675_77 * s,
    ]
}

fn of_oklab([lightness, a, b]: [f32; 3]) -> Rgba {
    let l = (lightness + 0.396_337_78 * a + 0.215_803_76 * b).powi(3);
    let m = (lightness - 0.105_561_346 * a - 0.063_854_17 * b).powi(3);
    let s = (lightness - 0.089_484_18 * a - 1.291_485_5 * b).powi(3);
    let part = |linear: f32| {
        let part = if linear <= 0.003_130_8 { linear * 12.92 } else { 1.055 * linear.powf(1. / 2.4) - 0.055 };
        part.clamp(0., 1.)
    };
    Rgba {
        r: part(4.076_741_7 * l - 3.307_711_6 * m + 0.230_969_94 * s),
        g: part(-1.268_438 * l + 2.609_757_4 * m - 0.341_319_4 * s),
        b: part(-0.004_196_086_3 * l - 0.703_418_6 * m + 1.707_614_7 * s),
        a: 1.,
    }
}

pub fn highlight(look: Look, theme: &Theme) -> HighlightStyle {
    let paper = look.paper.map(|paper| exact(paper, theme));
    // On a color of its own it's whichever can be read
    let on = |paper: Rgba| if to_oklab(paper)[0] > 0.65 { black() } else { white() };
    HighlightStyle {
        color: paper.map(on).or(look.ink.map(|color| ink(color, theme).into())),
        background_color: paper.map(Hsla::from),
        font_weight: look.bold.then_some(FontWeight::BOLD),
        font_style: look.italic.then_some(FontStyle::Italic),
        underline: look.underline.then_some(UnderlineStyle { thickness: px(t::BORDER_WIDTH), color: None, wavy: false }),
        strikethrough: look.strikethrough.then_some(StrikethroughStyle { thickness: px(t::BORDER_WIDTH), color: None }),
        fade_out: None,
    }
}

/// What's read, and the look of each part of it that has one.
pub fn shown(written: &str, theme: &Theme) -> (SharedString, Vec<(Range<usize>, HighlightStyle)>) {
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
            looks.push((start..text.len(), highlight(look, theme)));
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
    fn colors_can_be_read_in_both_themes_and_keep_their_order() {
        for theme in [crate::dark(), crate::light()] {
            let lightness = |hex: &str| to_oklab(ink(Ink::from_hex(hex).unwrap(), &theme))[0];
            let paper = to_oklab(theme.surface)[0];
            let greys = ["#000000", "#555555", "#aaaaaa", "#ffffff"].map(lightness);
            assert!(greys.is_sorted() && greys.iter().all(|own| (own - paper).abs() > 0.35), "{greys:?} on {paper}");
        }
    }
}
