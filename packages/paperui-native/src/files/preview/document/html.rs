//! The HTML that people put in Markdown, as if they had written it that way. What it can't be is left out: only what
//! it says is there.
use pulldown_cmark::{BlockQuoteKind, Event, HeadingLevel, LinkType, Parser, Tag, TagEnd};

/// What's in these is for a program.
const HIDDEN: [&str; 7] = ["script", "style", "template", "noscript", "svg", "head", "title"];
/// These begin a line of their own, and end it.
const LINES: [&str; 24] = [
    "p",
    "div",
    "center",
    "section",
    "article",
    "header",
    "footer",
    "main",
    "nav",
    "aside",
    "figure",
    "figcaption",
    "details",
    "summary",
    "table",
    "thead",
    "tbody",
    "tr",
    "dl",
    "dt",
    "dd",
    "form",
    "video",
    "iframe",
];

struct Html<'a> {
    out: Vec<Event<'a>>,
    /// What's open, and whether HTML opened it, by its name.
    open: Vec<(TagEnd, Option<String>)>,
    /// What's left out until this ends.
    hidden: Option<String>,
    /// What's open is written in letters that are as wide as each other.
    code: usize,
    /// Nothing is in this line yet, so no space is either.
    fresh: bool,
}

/// The same events, without any that are HTML.
pub fn events<'a>(parser: Parser<'a>) -> Vec<Event<'a>> {
    let mut own = Html { out: Vec::new(), open: Vec::new(), hidden: None, code: 0, fresh: true };
    // Each line of a block comes by itself, and a tag can go over several
    let mut block: Option<String> = None;
    for event in parser {
        match event {
            Event::Start(Tag::HtmlBlock) => block = Some(String::new()),
            Event::End(TagEnd::HtmlBlock) => own.take(&block.take().unwrap_or_default()),
            Event::Html(text) if block.is_some() => block.iter_mut().for_each(|own| own.push_str(&text)),
            Event::Html(text) | Event::InlineHtml(text) => own.take(&text),
            _ if own.hidden.is_some() => {}
            Event::Start(tag) => {
                own.close_lists(&tag);
                own.open.push((tag.to_end(), None));
                own.out.push(Event::Start(tag));
                own.fresh = true;
            }
            Event::End(end) => {
                if let Some(at) = own.open.iter().rposition(|(own, by)| by.is_none() && *own == end) {
                    own.close(at);
                }
            }
            event => {
                own.fresh = false;
                own.out.push(event);
            }
        }
    }
    own.close(0);
    own.out
}

impl Html<'_> {
    /// Ends all from this one on.
    fn close(&mut self, at: usize) {
        for (end, _) in self.open.drain(at..).rev() {
            self.out.push(Event::End(end));
        }
    }

    /// Whether what's open is text, which no block can be in.
    fn is_inline(&self) -> bool {
        self.open.iter().any(|(own, _)| matches!(own, TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::TableCell))
    }

    /// Nothing but items is in a list.
    fn close_lists(&mut self, next: &Tag) {
        if matches!(self.open.last(), Some((TagEnd::List(_), Some(_)))) && !matches!(next, Tag::Item) {
            self.close(self.open.len() - 1);
        }
    }

    fn start(&mut self, name: &str, tag: Tag<'static>) {
        self.close_lists(&tag);
        self.open.push((tag.to_end(), Some(name.into())));
        self.out.push(Event::Start(tag));
    }

    /// The last one of this name that HTML opened in what's open now.
    fn end(&mut self, is: impl Fn(&str) -> bool) {
        let found = self.open.iter().rposition(|(_, by)| by.as_deref().is_none_or(&is));
        if let Some(at) = found.filter(|at| self.open[*at].1.is_some()) {
            self.close(at);
        }
    }

    fn line(&mut self) {
        if self.is_inline() {
            return;
        }
        self.out.extend([Event::Start(Tag::Paragraph), Event::End(TagEnd::Paragraph)]);
        self.fresh = true;
    }

    fn say(&mut self, text: &str) {
        if matches!(self.open.last(), Some((TagEnd::List(_), _))) {
            return;
        }
        if self.code > 0 {
            self.out.push(Event::Code(entities(text).into()));
            return;
        }
        let mut said = String::new();
        for letter in entities(text).chars() {
            let is_space = letter.is_ascii_whitespace();
            if !(is_space && (self.fresh || said.ends_with(' '))) {
                said.push(if is_space { ' ' } else { letter });
                self.fresh = false;
            }
        }
        if !said.is_empty() {
            self.out.push(Event::Text(said.into()));
        }
    }

    fn take(&mut self, mut text: &str) {
        while !text.is_empty() {
            if let Some(name) = &self.hidden {
                let Some(at) = text.to_ascii_lowercase().find(&format!("</{name}")) else { return };
                text = text[at..].split_once('>').map_or("", |(_, rest)| rest);
                self.hidden = None;
                continue;
            }
            let Some(at) = text.find('<') else { return self.say(text) };
            if at > 0 {
                self.say(&text[..at]);
                text = &text[at..];
            }
            if let Some(rest) = text.strip_prefix("<!--") {
                text = rest.split_once("-->").map_or("", |(_, rest)| rest);
                continue;
            }
            let Some(length) = length(text) else {
                self.say("<");
                text = &text[1..];
                continue;
            };
            self.tag(&text[1..length - 1]);
            text = &text[length..];
        }
    }

    fn tag(&mut self, own: &str) {
        let (ends, own) = own.strip_prefix('/').map_or((false, own), |own| (true, own));
        let name = own.split(|own: char| own.is_whitespace() || own == '/').next().unwrap_or_default().to_ascii_lowercase();
        let value = |of: &str| value(own, of).unwrap_or_default();
        let heading = match name.strip_prefix('h').and_then(|level| level.parse().ok()) {
            Some(1) => Some(HeadingLevel::H1),
            Some(2) => Some(HeadingLevel::H2),
            Some(3) => Some(HeadingLevel::H3),
            Some(4) => Some(HeadingLevel::H4),
            Some(5) => Some(HeadingLevel::H5),
            Some(6) => Some(HeadingLevel::H6),
            _ => None,
        };
        let simple = match name.as_str() {
            "b" | "strong" => Some(Tag::Strong),
            "i" | "em" | "cite" | "var" => Some(Tag::Emphasis),
            "s" | "del" | "strike" => Some(Tag::Strikethrough),
            "a" => Some(Tag::Link { link_type: LinkType::Inline, dest_url: value("href").into(), title: "".into(), id: "".into() }),
            _ => None,
        };
        let block = match name.as_str() {
            "ul" => Some(Tag::List(None)),
            "ol" => Some(Tag::List(Some(value("start").parse().unwrap_or(1)))),
            "blockquote" => Some(Tag::BlockQuote(None::<BlockQuoteKind>)),
            _ => heading.map(|level| Tag::Heading { level, id: None, classes: Vec::new(), attrs: Vec::new() }),
        };
        match name.as_str() {
            _ if simple.is_some() && ends => self.end(|own| own == name),
            _ if simple.is_some() => simple.into_iter().for_each(|tag| self.start(&name, tag)),
            "br" => {
                self.out.push(Event::HardBreak);
                self.fresh = true;
            }
            "img" if !ends => {
                self.start(&name, Tag::Image { link_type: LinkType::Inline, dest_url: value("src").into(), title: "".into(), id: "".into() });
                self.out.push(Event::Text(value("alt").into()));
                self.end(|own| own == name);
                self.fresh = false;
            }
            "code" | "kbd" | "tt" | "pre" => self.code = if ends { self.code.saturating_sub(1) } else { self.code + 1 },
            "td" | "th" => self.say(" "),
            hidden if HIDDEN.contains(&hidden) && !ends && !own.ends_with('/') => self.hidden = Some(name),
            line if LINES.contains(&line) => self.line(),
            _ if self.is_inline() && !heading.is_some_and(|_| ends) => {}
            "hr" => self.out.push(Event::Rule),
            // One ends the one before it
            "li" => {
                if let Some(at) = self.open.iter().rposition(|(own, by)| by.is_none() || matches!(own, TagEnd::List(_) | TagEnd::Item))
                    && matches!(self.open[at], (TagEnd::Item, Some(_)))
                {
                    self.close(at);
                }
                if !ends && matches!(self.open.last(), Some((TagEnd::List(_), Some(_)))) {
                    self.start(&name, Tag::Item);
                }
                self.fresh = true;
            }
            _ if block.is_some() => {
                match ends {
                    true => self.end(|own| own == name),
                    false => block.into_iter().for_each(|tag| self.start(&name, tag)),
                }
                self.fresh = true;
            }
            _ => {}
        }
    }
}

/// How long the tag is that this begins with.
fn length(text: &str) -> Option<usize> {
    let first = text[1..].trim_start_matches('/').chars().next()?;
    if !first.is_ascii_alphabetic() && !text.starts_with("<!") {
        return None;
    }
    let mut quote = None;
    for (at, letter) in text.char_indices().skip(1) {
        match (quote, letter) {
            (Some(own), _) if own == letter => quote = None,
            (None, '"' | '\'') => quote = Some(letter),
            (None, '>') => return Some(at + 1),
            _ => {}
        }
    }
    None
}

/// What a tag says of this.
fn value(tag: &str, name: &str) -> Option<String> {
    let mut rest = tag.split_once(char::is_whitespace)?.1.trim_start();
    while !rest.is_empty() {
        let end = rest.find(|own: char| own.is_whitespace() || own == '=').unwrap_or(rest.len());
        let own = &rest[..end];
        rest = rest[end..].trim_start();
        let mut value = "";
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start();
            (value, rest) = match after.chars().next().filter(|own| "\"'".contains(*own)) {
                Some(quote) => after[1..].split_once(quote).unwrap_or((&after[1..], "")),
                None => after.split_at(after.find(char::is_whitespace).unwrap_or(after.len())),
            };
            rest = rest.trim_start();
        }
        if own.eq_ignore_ascii_case(name) {
            return Some(entities(value));
        }
        if own.is_empty() && value.is_empty() {
            return None;
        }
    }
    None
}

/// Letters that HTML has names for.
fn entities(text: &str) -> String {
    let (mut out, mut rest) = (String::new(), text);
    while let Some((before, after)) = rest.split_once('&') {
        out.push_str(before);
        let found = after.split_once(';').and_then(|(name, rest)| {
            let number = name.strip_prefix('#').and_then(|own| match own.strip_prefix(['x', 'X']) {
                Some(own) => u32::from_str_radix(own, 16).ok(),
                None => own.parse().ok(),
            });
            let letter = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => '\u{a0}',
                "copy" => '©',
                "reg" => '®',
                "trade" => '™',
                "hellip" => '…',
                "mdash" => '—',
                "ndash" => '–',
                "bull" => '•',
                "middot" => '·',
                "times" => '×',
                _ => char::from_u32(number?)?,
            };
            Some((letter, rest))
        });
        match found {
            Some((letter, after)) => {
                out.push(letter);
                rest = after;
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out + rest
}
