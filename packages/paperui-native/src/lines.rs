//! What the keys that make lines do to a text, as PaperUI's `PaperEditor` does it (`edit.ts`).
use std::ops::Range;

/// What takes the place of a part, and what's selected then.
#[derive(Debug, PartialEq)]
pub struct Edit {
    pub range: Range<usize>,
    pub with: String,
    pub select: Range<usize>,
}

/// So many lines say how a text is indented.
const LOOKED_AT: usize = 2000;
/// How a text is indented that isn't yet.
const USUAL: &str = "    ";

/// What a text is indented with: tabs when most of its lines are, or else the fewest spaces that one has.
pub fn unit_of(text: &str) -> String {
    let (mut tabs, mut spaced, mut least) = (0, 0, usize::MAX);
    for line in text.lines().take(LOOKED_AT) {
        let spaces = line.len() - line.trim_start_matches(' ').len();
        if line.starts_with('\t') {
            tabs += 1;
        } else if spaces > 0 && spaces < line.len() {
            spaced += 1;
            if spaces > 1 {
                least = least.min(spaces);
            }
        }
    }
    match (tabs > spaced, spaced) {
        (true, _) => "\t".into(),
        (_, 0) => USUAL.into(),
        _ => " ".repeat(if least == usize::MAX { 2 } else { least.min(8) }),
    }
}

fn start_of(text: &str, at: usize) -> usize {
    text[..at].rfind('\n').map_or(0, |end| end + 1)
}

/// Moves all lines that the selection is in, or puts one step where the caret is.
pub fn indent(text: &str, selection: Range<usize>, back: bool) -> Option<Edit> {
    let unit = unit_of(text);
    let several = text[selection.clone()].contains('\n');
    if !back && !several {
        let end = selection.start + unit.len();
        return Some(Edit { range: selection, with: unit, select: end..end });
    }
    // A selection that ends where a line starts isn't in that one
    let last = if several && text[..selection.end].ends_with('\n') { selection.end - 1 } else { selection.end };
    let range = start_of(text, selection.start)..text[last..].find('\n').map_or(text.len(), |length| last + length);
    let less = |line: &str| match line.strip_prefix('\t') {
        Some(_) => 1,
        None => line.bytes().take(if unit == "\t" { 4 } else { unit.len() }).take_while(|byte| *byte == b' ').count(),
    };
    let was = &text[range.clone()];
    let moved = |line: &str| match back {
        true => line[less(line)..].to_string(),
        false if line.trim().is_empty() => line.into(),
        false => format!("{unit}{line}"),
    };
    let with = was.split('\n').map(moved).collect::<Vec<_>>().join("\n");
    if with == was {
        return None;
    }
    let select = if several {
        range.start..range.start + with.len()
    } else {
        // One line that moves back takes the caret along
        let gone = less(was);
        let there = |at: usize| at.saturating_sub(gone).max(range.start);
        there(selection.start)..there(selection.end)
    };
    Some(Edit { range, with, select })
}

/// A new line is as far in as this one, or further after what opens something.
pub fn new_line(text: &str, selection: Range<usize>, yaml: bool) -> Edit {
    let before = &text[start_of(text, selection.start)..selection.start];
    let own = &before[..before.len() - before.trim_start_matches([' ', '\t']).len()];
    let words = before.trim();
    let opens = words.ends_with(['{', '[']) || yaml && words.ends_with(':') && !words.starts_with('#');
    let with = format!("\n{own}{}", if opens { unit_of(text) } else { String::new() });
    let end = selection.start + with.len();
    Edit { range: selection, with, select: end..end }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_indented_as_the_text_is() {
        let text = "a:\n  b: 1\n    c: 2\n";
        assert_eq!((unit_of(text), unit_of("x"), unit_of("\ta\n\tb\n  c")), ("  ".into(), USUAL.into(), "\t".into()));
        let out = |own: Option<Edit>| own.map(|own| (own.with, own.select));
        assert_eq!(out(indent(text, 0..0, false)), Some(("  ".into(), 2..2)));
        // The last line only begins where it ends
        assert_eq!(out(indent(text, 0..10, false)), Some(("  a:\n    b: 1".into(), 0..13)));
        assert_eq!(out(indent(text, 5..5, true)), Some(("b: 1".into(), 3..3)));
        assert_eq!(out(indent(text, 0..0, true)), None);
        assert_eq!(new_line(text, 2..2, true).with, "\n  ");
        assert_eq!(new_line(text, 9..9, true).with, "\n  ");
        assert_eq!(new_line("{", 1..1, false).with, format!("\n{USUAL}"));
    }
}
