//! The colors of what's written in a file whose settings someone changes by hand, as Prism's grammars have them.
use std::ops::Range;

use gpui::{FontStyle, FontWeight, Hsla, TextRun};

use crate::tokens::{self as t, Theme};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Language {
    Properties,
    Ini,
    Toml,
    Yaml,
    Json,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Ink {
    Comment,
    Key,
    /// Of YAML.
    Name,
    Words,
    Number,
    /// What means the same everywhere, such as `true`.
    Known,
    Section,
    Between,
}

type Inks = Vec<(Range<usize>, Ink)>;

impl Language {
    pub fn of(name: &str) -> Option<Self> {
        Some(match name.rsplit_once('.')?.1.to_lowercase().as_str() {
            "properties" => Self::Properties,
            "ini" => Self::Ini,
            "toml" => Self::Toml,
            "yml" | "yaml" => Self::Yaml,
            "json" | "mcmeta" | "json5" => Self::Json,
            _ => return None,
        })
    }

    /// What has a color of its own, from the start on.
    pub fn read(self, text: &str) -> Inks {
        let mut inks = Vec::new();
        if self == Self::Json {
            json(text, &mut inks);
            return inks;
        }
        // The indent of what a text of several lines in YAML belongs to
        let mut block = None;
        let mut start = 0;
        for line in text.split_inclusive('\n') {
            let own = line.trim_end();
            let indent = own.len() - own.trim_start().len();
            let mut put = |range: Range<usize>, ink| {
                if !range.is_empty() {
                    inks.push((start + range.start..start + range.end, ink));
                }
            };
            match self {
                Self::Properties => properties(own, indent, &mut put),
                Self::Ini => ini(own, indent, &mut put),
                Self::Toml => toml(own, indent, &mut put),
                Self::Yaml | Self::Json => {
                    if block.is_some_and(|above| own.is_empty() || indent > above) {
                        put(indent..own.len(), Ink::Words);
                    } else {
                        block = yaml(own, indent, &mut put).then_some(indent);
                    }
                }
            }
            start += line.len();
        }
        inks
    }

    /// The text in its colors, where `plain` is how the rest of it looks.
    pub fn runs(self, text: &str, plain: &TextRun, theme: &Theme) -> Vec<TextRun> {
        let mut runs = Vec::new();
        let mut at = 0;
        for (range, ink) in self.read(text) {
            if range.start > at {
                runs.push(TextRun { len: range.start - at, ..plain.clone() });
            }
            let mut run = TextRun { len: range.len(), color: ink.color(theme), ..plain.clone() };
            match ink {
                Ink::Comment => run.font.style = FontStyle::Italic,
                Ink::Name => run.font.weight = FontWeight(t::WEIGHT_BOLD),
                _ => {}
            }
            runs.push(run);
            at = range.end;
        }
        if at < text.len() || runs.is_empty() {
            runs.push(TextRun { len: text.len() - at, ..plain.clone() });
        }
        runs
    }
}

impl Ink {
    fn color(self, theme: &Theme) -> Hsla {
        let own = match self {
            Self::Comment => theme.text_faint,
            Self::Key | Self::Name => theme.attention,
            Self::Words => theme.success_ink,
            Self::Number => theme.warning,
            Self::Known => theme.extra_1,
            Self::Section => theme.primary,
            Self::Between => theme.text_subtle,
        };
        own.into()
    }
}

/// How far it goes from `at` while this is true of it.
fn upto(text: &str, at: usize, goes: impl Fn(char) -> bool) -> usize {
    text[at..].find(|c| !goes(c)).map_or(text.len(), |length| at + length)
}

/// Where what's in these quotes ends, with them.
fn quoted(text: &str, at: usize, escapes: bool) -> usize {
    let quote = text.as_bytes()[at];
    let mut rest = text.as_bytes()[at + 1..].iter().enumerate();
    while let Some((place, byte)) = rest.next() {
        match byte {
            b'\\' if escapes => drop(rest.next()),
            b'\n' => return at + 1 + place,
            byte if *byte == quote => return at + place + 2,
            _ => {}
        }
    }
    text.len()
}

fn is_number(text: &str) -> bool {
    let digits = text.trim_start_matches(['+', '-']);
    digits.starts_with(|c: char| c.is_ascii_digit() || c == '.')
        && digits.chars().any(|c| c.is_ascii_digit())
        && (digits.parse::<f64>().is_ok() || digits.strip_prefix("0x").is_some_and(|own| u64::from_str_radix(own, 16).is_ok()))
}

fn properties(line: &str, indent: usize, put: &mut impl FnMut(Range<usize>, Ink)) {
    if line[indent..].starts_with(['#', '!']) {
        return put(0..line.len(), Ink::Comment);
    }
    let mut escaped = false;
    let ends = |c: char| {
        let is_escaped = escaped;
        escaped = c == '\\' && !is_escaped;
        !is_escaped && (c.is_whitespace() || c == '=' || c == ':')
    };
    let Some(end) = line[indent..].find(ends).map(|end| indent + end) else { return };
    put(0..end, Ink::Key);
    let after = upto(line, end, |c| c == ' ');
    let mark = line[after..].starts_with(['=', ':']);
    if mark {
        put(after..after + 1, Ink::Between);
    }
    put(upto(line, after + usize::from(mark), |c| c == ' ')..line.len(), Ink::Words);
}

fn section(line: &str, at: usize, put: &mut impl FnMut(Range<usize>, Ink)) {
    let start = upto(line, at, |c| c == '[' || c == ' ');
    let end = upto(line, start, |c| c != ']');
    put(at..start, Ink::Between);
    put(start..end, Ink::Section);
    put(end..upto(line, end, |c| c == ']'), Ink::Between);
}

fn ini(line: &str, indent: usize, put: &mut impl FnMut(Range<usize>, Ink)) {
    if line[indent..].starts_with(['#', ';']) {
        return put(indent..line.len(), Ink::Comment);
    }
    if line[indent..].starts_with('[') {
        return section(line, indent, put);
    }
    let Some(mark) = line.find('=') else { return };
    put(indent..line[..mark].trim_end().len().max(indent), Ink::Key);
    put(mark..mark + 1, Ink::Between);
    put(upto(line, mark + 1, char::is_whitespace)..line.len(), Ink::Words);
}

/// What's in a value: numbers, texts, lists of them. `words` is for what's in no quotes and isn't one of those.
fn value(line: &str, mut at: usize, words: Option<Ink>, put: &mut impl FnMut(Range<usize>, Ink)) {
    while at < line.len() {
        let c = line[at..].chars().next().unwrap_or_default();
        let end = match c {
            '#' => {
                put(at..line.len(), Ink::Comment);
                line.len()
            }
            '"' | '\'' => {
                let end = quoted(line, at, c == '"');
                put(at..end, Ink::Words);
                end
            }
            ',' | '[' | ']' | '{' | '}' | '=' => {
                put(at..at + 1, Ink::Between);
                at + 1
            }
            c if c.is_whitespace() => at + c.len_utf8(),
            _ => {
                let end = upto(line, at, |c| !matches!(c, ',' | '[' | ']' | '{' | '}' | '=') && !c.is_whitespace());
                let own = &line[at..end];
                let is_date = own.len() >= 8 && own.starts_with(|c: char| c.is_ascii_digit()) && own.contains(['-', ':']);
                match own {
                    "true" | "false" => put(at..end, Ink::Number),
                    own if is_number(&own.replace('_', "")) || is_date => put(at..end, Ink::Number),
                    _ => words.into_iter().for_each(|ink| put(at..end, ink)),
                }
                end
            }
        };
        at = end;
    }
}

fn toml(line: &str, indent: usize, put: &mut impl FnMut(Range<usize>, Ink)) {
    let own = &line[indent..];
    if own.starts_with('#') {
        return put(indent..line.len(), Ink::Comment);
    }
    if own.starts_with('[') && !own.contains('=') && !own.contains(',') {
        return section(line, indent, put);
    }
    let named = if own.starts_with(['"', '\'']) { quoted(line, indent, true) } else { upto(line, indent, |c| c != '=') };
    let end = line[..named].trim_end().len().max(indent);
    let mark = upto(line, end, |c| c.is_whitespace());
    if !line[mark..].starts_with('=') || own.starts_with(['=', '[', '{', ']', '}']) {
        return value(line, indent, None, put);
    }
    put(indent..end, Ink::Key);
    put(mark..mark + 1, Ink::Between);
    value(line, mark + 1, None, put);
}

/// Whether a text of several lines begins at its end.
fn yaml(line: &str, mut at: usize, put: &mut impl FnMut(Range<usize>, Ink)) -> bool {
    if line.starts_with("---") || line.starts_with("...") {
        put(0..3, Ink::Between);
        return false;
    }
    if line[at..].starts_with('%') {
        put(at..line.len(), Ink::Known);
        return false;
    }
    while line[at..].starts_with("- ") || &line[at..] == "-" {
        put(at..at + 1, Ink::Between);
        at = upto(line, at + 1, |c| c == ' ');
    }
    let own = &line[at..];
    // Its name goes to a colon that nothing or a space follows
    let from = if own.starts_with(['"', '\'']) { quoted(line, at, own.starts_with('"')) } else { at };
    let ends = |place: &usize| line[*place + 1..].starts_with(char::is_whitespace) || *place + 1 == line.len();
    let mark = line[from..].match_indices(':').map(|(place, _)| from + place).find(ends);
    let mark = mark.filter(|mark| !own.starts_with(['#', '[', '{', '&', '*', '!']) && !line[at..*mark].contains(" #"));
    if let Some(mark) = mark {
        put(at..line[..mark].trim_end().len(), Ink::Name);
        put(mark..mark + 1, Ink::Between);
        at = upto(line, mark + 1, char::is_whitespace);
    }
    let rest = &line[at..];
    let end = match rest {
        _ if rest.starts_with('#') => 0,
        _ if rest.starts_with(['"', '\'']) => quoted(line, at, rest.starts_with('"')) - at,
        _ => rest.find(" #").unwrap_or(rest.len()),
    };
    let (own, all) = (rest[..end].trim_end(), at..at + rest[..end].trim_end().len());
    let is_block = own.starts_with(['|', '>']) && own.len() <= 3;
    match own.to_lowercase().as_str() {
        "true" | "false" | "null" | "~" => put(all, Ink::Known),
        _ if own.starts_with(['"', '\'']) => put(all, Ink::Words),
        _ if is_block => put(at..at + 1, Ink::Between),
        _ if own.starts_with(['&', '*']) => put(all, Ink::Known),
        _ if is_number(own) => put(all, Ink::Number),
        _ if own.starts_with(['[', '{']) => value(&line[..all.end], at, None, put),
        _ => {}
    }
    let comment = line[at + end..].find('#').map_or(line.len(), |place| at + end + place);
    put(comment..line.len(), Ink::Comment);
    is_block
}

fn json(text: &str, inks: &mut Inks) {
    let mut at = 0;
    while at < text.len() {
        let c = text[at..].chars().next().unwrap_or_default();
        let (end, ink) = match c {
            '"' => {
                let end = quoted(text, at, true);
                (end, Some(if text[end..].trim_start().starts_with(':') { Ink::Key } else { Ink::Words }))
            }
            '/' if text[at..].starts_with("//") => (upto(text, at, |c| c != '\n'), Some(Ink::Comment)),
            '/' if text[at..].starts_with("/*") => (text[at..].find("*/").map_or(text.len(), |end| at + end + 2), Some(Ink::Comment)),
            '{' | '}' | '[' | ']' | ',' | ':' => (at + 1, Some(Ink::Between)),
            c if c.is_alphanumeric() || c == '-' => {
                let end = upto(text, at + c.len_utf8(), |c| c.is_alphanumeric() || matches!(c, '.' | '+' | '-'));
                let ink = match &text[at..end] {
                    "true" | "false" => Some(Ink::Number),
                    "null" => Some(Ink::Section),
                    own => is_number(own).then_some(Ink::Number),
                };
                (end, ink)
            }
            c => (at + c.len_utf8(), None),
        };
        inks.extend(ink.map(|ink| (at..end, ink)));
        at = end;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inks(language: Language, text: &str) -> Vec<(&str, Ink)> {
        language.read(text).into_iter().map(|(range, ink)| (&text[range], ink)).collect()
    }

    #[test]
    fn settings_have_their_colors() {
        let own = inks(Language::Properties, "# Of a server\nmotd = Hi: all\nempty=\nword\n");
        let there =
            [("# Of a server", Ink::Comment), ("motd", Ink::Key), ("=", Ink::Between), ("Hi: all", Ink::Words), ("empty", Ink::Key), ("=", Ink::Between)];
        assert_eq!(own, there);
        let own = inks(Language::Yaml, "a-b: 'é' # why\nlist:\n  - 5\n  - http://x.y\n  - on: TRUE\ntext: |\n  one: 1\nlast: ~");
        let there = [
            ("a-b", Ink::Name),
            (":", Ink::Between),
            ("'é'", Ink::Words),
            ("# why", Ink::Comment),
            ("list", Ink::Name),
            (":", Ink::Between),
            ("-", Ink::Between),
            ("5", Ink::Number),
            ("-", Ink::Between),
            ("-", Ink::Between),
            ("on", Ink::Name),
            (":", Ink::Between),
            ("TRUE", Ink::Known),
            ("text", Ink::Name),
            (":", Ink::Between),
            ("|", Ink::Between),
            ("one: 1", Ink::Words),
            ("last", Ink::Name),
            (":", Ink::Between),
            ("~", Ink::Known),
        ];
        assert_eq!(own, there);
        let own = inks(Language::Toml, "[a.b]\nkey = [1_000, \"x\"] # n\n");
        let there = [
            ("[", Ink::Between),
            ("a.b", Ink::Section),
            ("]", Ink::Between),
            ("key", Ink::Key),
            ("=", Ink::Between),
            ("[", Ink::Between),
            ("1_000", Ink::Number),
            (",", Ink::Between),
            ("\"x\"", Ink::Words),
            ("]", Ink::Between),
            ("# n", Ink::Comment),
        ];
        assert_eq!(own, there);
        let own = inks(Language::Json, r#"{"a\"b": -1.5, "c": ["d", null]}"#);
        assert_eq!(
            (own[1], own[3], own[5].0, own[8], own[10]),
            ((r#""a\"b""#, Ink::Key), ("-1.5", Ink::Number), r#""c""#, ("\"d\"", Ink::Words), ("null", Ink::Section))
        );
        assert_eq!(inks(Language::Ini, "; x\n[ My part ]\na = b c")[2].0, "My part ");
    }

    #[test]
    fn whatever_is_written_is_all_there() {
        let odd = [
            "",
            "=",
            "'",
            "\"",
            "\"\\",
            "é=ü",
            "[",
            "[[",
            "- - -",
            ":",
            "a:",
            "'a",
            "{a: [b, c]}",
            "\\",
            "a\\=b=c",
            "/*",
            "-",
            "0x",
            "\u{3000}x:\u{3000}y #",
            "|",
            ">-",
        ];
        for language in [Language::Properties, Language::Ini, Language::Toml, Language::Yaml, Language::Json] {
            for text in odd.iter().map(|own| own.to_string()).chain([odd.join("\n")]) {
                let mut at = 0;
                for (range, _) in language.read(&text) {
                    assert!(range.start >= at && range.end > range.start && text.is_char_boundary(range.end), "{language:?} {text:?} {range:?}");
                    at = range.end;
                }
                assert!(at <= text.len());
            }
        }
    }
}
