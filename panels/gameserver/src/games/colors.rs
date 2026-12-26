//! The colors that words of games come in. They're Minecraft's.
use paper::{StyledColor, styled::Ink};

/// Each has the code that Minecraft has for it, what it's called among the words, what it looks like in the game, and how it's drawn here so that
/// it can be read, on the light theme and on the dark one.
pub const COLORS: [(char, &str, &str, [&str; 2]); 16] = [
    ('0', "black", "#000000", ["#161616", "#8c8c8c"]),
    ('1', "darkBlue", "#0000aa", ["#123eb2", "#5f8df3"]),
    ('2', "darkGreen", "#00aa00", ["#176710", "#51b148"]),
    ('3', "darkAqua", "#00aaaa", ["#006465", "#21adad"]),
    ('4', "darkRed", "#aa0000", ["#9e1618", "#ef5f55"]),
    ('5', "darkPurple", "#aa00aa", ["#7c117d", "#d163cf"]),
    ('6', "gold", "#ffaa00", ["#a45f00", "#fea92f"]),
    ('7', "gray", "#aaaaaa", ["#5d5d5d", "#cacaca"]),
    ('8', "darkGray", "#555555", ["#3d3d3d", "#ababab"]),
    ('9', "blue", "#5555ff", ["#484dd2", "#90a1ff"]),
    ('a', "green", "#55ff55", ["#1a8210", "#7bf170"]),
    ('b', "aqua", "#55ffff", ["#007d7e", "#5de9e9"]),
    ('c', "red", "#ff5555", ["#c51d28", "#ff7a73"]),
    ('d', "lightPurple", "#ff55ff", ["#a61ea7", "#f08dee"]),
    ('e', "yellow", "#ffff55", ["#7b7100", "#f6ea4d"]),
    ('f', "white", "#ffffff", ["#7a7a7a", "#ffffff"]),
];

/// How they're drawn here, and named among the words.
pub fn shades() -> Vec<StyledColor> {
    let shade = |(_, name, color, [light, dark]): &(char, &str, &str, [&str; 2])| {
        let [name, color, light, dark] = [name, color, light, dark].map(|own| own.to_string());
        StyledColor { name, color, light, dark }
    };
    COLORS.iter().map(shade).collect()
}

/// The one that's most like this.
pub fn nearest(ink: Ink) -> Option<&'static (char, &'static str, &'static str, [&'static str; 2])> {
    let Ink::Rgb(red, green, blue) = ink else { return None };
    let far = |color: &str| {
        let Some(Ink::Rgb(r, g, b)) = Ink::from_hex(color) else { return u32::MAX };
        [(r, red), (g, green), (b, blue)].iter().map(|(one, other)| u32::from(one.abs_diff(*other)).pow(2)).sum()
    };
    COLORS.iter().min_by_key(|own| far(own.2))
}
