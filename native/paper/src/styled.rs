//! Words with a look, as programs have written them to terminals since the first: in front of what
//! looks different stands a code (SGR), such as `ESC [ 1 m` for bold. A `PaperText`, a line of a
//! `PaperConsole` and what a `PaperStyledInput` holds may have them.
use std::{
    fmt::{Display, Formatter, Result, Write},
    ops::Range,
};

/// A color. The window makes sure it can be read, whatever it's on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ink {
    /// One of the terminal's 16, which are the theme's.
    Named(u8),
    Rgb(u8, u8, u8),
}

impl Ink {
    /// `#55ff55`.
    pub fn from_hex(hex: &str) -> Option<Self> {
        let number = u32::from_str_radix(hex.strip_prefix('#').filter(|digits| digits.len() == 6)?, 16).ok()?;
        let [_, red, green, blue] = number.to_be_bytes();
        Some(Self::Rgb(red, green, blue))
    }

    /// One of the 256 of later terminals.
    fn numbered(number: u8) -> Self {
        let level = |step: u8| if step == 0 { 0 } else { 55 + 40 * step };
        match number {
            0..16 => Self::Named(number),
            16..232 => Self::Rgb(level((number - 16) / 36), level((number - 16) / 6 % 6), level((number - 16) % 6)),
            _ => Self::Rgb(8 + 10 * (number - 232), 8 + 10 * (number - 232), 8 + 10 * (number - 232)),
        }
    }

    /// `base` is 30 for words, and 40 for what's behind them.
    fn write(self, base: u8, out: &mut impl Write) -> Result {
        match self {
            Self::Named(number @ 0..8) => write!(out, ";{}", base + number),
            Self::Named(number) => write!(out, ";{}", base + 52 + number),
            Self::Rgb(red, green, blue) => write!(out, ";{};2;{red};{green};{blue}", base + 8),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Look {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strikethrough: bool,
    /// Its place can be seen, but not what it says.
    pub hidden: bool,
    pub ink: Option<Ink>,
    /// The color behind it.
    pub paper: Option<Ink>,
}

impl Look {
    /// `codes` are what stands between `ESC [` and `m`.
    fn read(&mut self, codes: &str) {
        let mut codes = codes.split(';').map(|code| if code.is_empty() { Some(0) } else { code.parse::<u8>().ok() });
        while let Some(code) = codes.next() {
            // What isn't a number of these says nothing
            let Some(code) = code else { continue };
            match code {
                0 => *self = Self::default(),
                1 => self.bold = true,
                3 => self.italic = true,
                4 => self.underline = true,
                8 => self.hidden = true,
                9 => self.strikethrough = true,
                22 => self.bold = false,
                23 => self.italic = false,
                24 => self.underline = false,
                28 => self.hidden = false,
                29 => self.strikethrough = false,
                30..=37 => self.ink = Some(Ink::Named(code - 30)),
                39 => self.ink = None,
                40..=47 => self.paper = Some(Ink::Named(code - 40)),
                49 => self.paper = None,
                90..=97 => self.ink = Some(Ink::Named(code - 82)),
                100..=107 => self.paper = Some(Ink::Named(code - 92)),
                38 | 48 => {
                    let mut next = || codes.next().flatten();
                    let color = match next() {
                        Some(5) => next().map(Ink::numbered),
                        Some(2) => next().zip(next()).zip(next()).map(|((red, green), blue)| Ink::Rgb(red, green, blue)),
                        _ => None,
                    };
                    *(if code == 38 { &mut self.ink } else { &mut self.paper }) = color;
                }
                _ => {}
            }
        }
    }

    fn write(&self, out: &mut impl Write) -> Result {
        write!(out, "\u{1b}[0")?;
        for (code, _) in [(1, self.bold), (3, self.italic), (4, self.underline), (8, self.hidden), (9, self.strikethrough)].iter().filter(|own| own.1) {
            write!(out, ";{code}")?;
        }
        self.ink.map_or(Ok(()), |ink| ink.write(30, out))?;
        self.paper.map_or(Ok(()), |paper| paper.write(40, out))?;
        write!(out, "m")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Styled {
    pub text: String,
    /// The looks in it, one after the other, and where in the text each ends.
    runs: Vec<(usize, Look)>,
}

impl Styled {
    /// Whatever else a program tells a terminal, such as to move its cursor, is left out.
    pub fn read(written: &str) -> Self {
        let (mut own, mut look) = (Self::default(), Look::default());
        let mut rest = written;
        while let Some(at) = rest.find(|c: char| c.is_control()) {
            own.push(&rest[..at], look);
            let mut after = rest[at..].chars();
            match after.next() {
                Some(kept @ ('\n' | '\t')) => own.push(kept.encode_utf8(&mut [0; 4]), look),
                Some('\u{1b}') => match after.next() {
                    Some('[') => {
                        let codes = after.as_str();
                        let end = after.find(|c| ('@'..='~').contains(c));
                        if end == Some('m') {
                            look.read(&codes[..codes.len() - after.as_str().len() - 1]);
                        }
                    }
                    // A title, or a link. It ends in a bell, or in `ESC \`
                    Some(']') if after.find(|c| matches!(c, '\u{7}' | '\u{1b}')) == Some('\u{1b}') => _ = after.next(),
                    _ => {}
                },
                _ => {}
            }
            rest = after.as_str();
        }
        own.push(rest, look);
        own
    }

    pub fn push(&mut self, text: &str, look: Look) {
        if text.is_empty() {
            return;
        }
        self.text.push_str(text);
        match self.runs.last_mut().filter(|(_, last)| *last == look) {
            Some((end, _)) => *end = self.text.len(),
            None => self.runs.push((self.text.len(), look)),
        }
    }

    /// Each part that looks different from the one before it, and where it is.
    pub fn runs(&self) -> impl Iterator<Item = (Range<usize>, Look)> {
        let starts = std::iter::once(0).chain(self.runs.iter().map(|(end, _)| *end));
        starts.zip(&self.runs).map(|(start, (end, look))| (start..*end, *look))
    }
}

impl Styled {
    /// Each line of it, written so that it can stand alone.
    pub fn lines(&self) -> Vec<String> {
        let mut lines = vec![Self::default()];
        for (range, look) in self.runs() {
            for (place, part) in self.text[range].split('\n').enumerate() {
                if place > 0 {
                    lines.push(Self::default());
                }
                lines.last_mut().expect("there's one from the start").push(part, look);
            }
        }
        lines.iter().map(Self::to_string).collect()
    }
}

/// What `read` reads.
impl Display for Styled {
    fn fmt(&self, out: &mut Formatter) -> Result {
        let mut last = Look::default();
        for (range, look) in self.runs() {
            if look != last {
                look.write(out)?;
            }
            out.write_str(&self.text[range])?;
            last = look;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_look_is_read_and_written_and_the_rest_of_what_terminals_are_told_is_left_out() {
        let said = "\u{1b}[32m[12:00 INFO]: \u{1b}[1;38;2;255;170;0mHi\u{1b}[22m\u{1b}[2K there\u{1b}[m\u{1b}]0;title\u{7}!\u{1b}]8;;https://a\u{1b}\\\r\n";
        let own = Styled::read(said);
        assert_eq!(own.text, "[12:00 INFO]: Hi there!\n");
        let gold = Look { ink: Some(Ink::Rgb(255, 170, 0)), ..Default::default() };
        let green = Look { ink: Some(Ink::Named(2)), ..Default::default() };
        let runs: Vec<_> = own.runs().map(|(range, look)| (&own.text[range], look)).collect();
        assert_eq!(runs, [("[12:00 INFO]: ", green), ("Hi", Look { bold: true, ..gold }), (" there", gold), ("!\n", Look::default())]);
        assert_eq!(Styled::read(&own.to_string()), own);

        let all = Look { bold: true, italic: true, underline: true, strikethrough: true, hidden: true, ink: Some(Ink::Named(14)), paper: Some(Ink::Named(1)) };
        let mut own = Styled::default();
        own.push("a", all);
        assert_eq!(Styled::read(&own.to_string()), own);
        assert_eq!(Styled::read("\u{1b}[38;5;208mx\u{1b}[48;5mé\u{1b}[").text, "xé");
        assert_eq!(Styled::default().to_string(), "");
        assert_eq!(Styled::read("\u{1b}[1ma\nb\u{1b}[0m\n").lines(), ["\u{1b}[0;1ma", "\u{1b}[0;1mb", ""]);
    }
}
