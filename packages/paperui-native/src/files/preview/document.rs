//! Markdown, as a page to read.
mod html;

use std::{collections::HashMap, ops::Range};

use gpui::{prelude::FluentBuilder, *};
use paper::PaperTextPreset;
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};

use super::{column, cut, paper};
use crate::{
    FONT_CODE, FONT_ICONS,
    draw::icon,
    picture::Picture,
    scroll::{Scrolled, bar, rolls},
    tokens::{self as t, Theme},
};

/// One with more than this many parts only lays out those in view.
const MANY: usize = 200;
/// A quote or a list isn't followed deeper than this.
const DEEP: usize = 16;

#[derive(Clone, Copy, Default, PartialEq, Debug)]
struct Mark {
    strong: bool,
    slanted: bool,
    struck: bool,
    code: bool,
    link: bool,
}

/// Text, with how each part of it looks and where it leads.
#[derive(Clone, Default, Debug)]
pub struct Words {
    text: String,
    marks: Vec<(usize, Mark)>,
    links: Vec<(Range<usize>, String)>,
}

impl Words {
    fn push(&mut self, text: &str, mark: Mark) {
        self.text.push_str(text);
        match self.marks.last_mut() {
            Some((length, last)) if *last == mark => *length += text.len(),
            _ if text.is_empty() => {}
            _ => self.marks.push((text.len(), mark)),
        }
    }
}

#[derive(Debug)]
pub enum Block {
    Heading(usize, Words),
    Text(Words),
    Code(SharedString),
    Quote(Vec<Block>),
    /// The first number, when they have one, and whether each is ticked, when it can be.
    List(Option<u64>, Vec<(Option<bool>, Vec<Block>)>),
    /// The first row is its head.
    Table(Vec<Vec<Words>>),
    Pictures(Vec<Shown>),
    Rule,
}

/// A picture: where it is, what's said instead of it, and where it leads.
#[derive(Debug)]
pub struct Shown {
    pub address: String,
    words: String,
    to: Option<String>,
}

/// Every picture in these.
pub fn pictures(blocks: &[Block], see: &mut impl FnMut(&Shown)) {
    for own in blocks {
        match own {
            Block::Pictures(all) => all.iter().for_each(&mut *see),
            Block::Quote(all) => pictures(all, see),
            Block::List(_, items) => items.iter().for_each(|(_, all)| pictures(all, see)),
            _ => {}
        }
    }
}

/// How blocks are drawn.
pub struct Look<'a> {
    pub theme: Theme,
    /// It's a page of the web. Or else a document on paper.
    pub page: bool,
    /// By their address.
    pub pictures: &'a HashMap<String, Picture>,
}

pub fn read(text: &str) -> Vec<Block> {
    let parser = Parser::new_ext(text, options());
    Reader { events: parser.collect::<Vec<_>>().into_iter(), whole: false }.blocks(0).1
}

/// What someone wrote for a page on the web, with the HTML and the pictures in it.
pub fn page(text: &str) -> Vec<Block> {
    Reader { events: html::events(Parser::new_ext(text, options())).into_iter(), whole: true }.blocks(0).1
}

fn options() -> Options {
    Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS
}

struct Reader<'a> {
    events: std::vec::IntoIter<Event<'a>>,
    /// Pictures are drawn too.
    whole: bool,
}

impl Reader<'_> {
    /// Those up to the end of what they're in, and whether it's ticked.
    fn blocks(&mut self, depth: usize) -> (Option<bool>, Vec<Block>) {
        let (mut all, mut ticked) = (Vec::new(), None);
        // Text right in an item of a list, without a paragraph of its own
        let mut loose = Words::default();
        let mut within = Within::default();
        while let Some(event) = self.events.next() {
            let begins = matches!(&event, Event::Start(tag) if !is_inline(tag)) || matches!(event, Event::End(_) | Event::Rule);
            if begins && !within.is_open() {
                put_loose(&mut all, &mut loose);
            }
            match event {
                Event::Start(Tag::Paragraph) => self.words(&mut all, Block::Text),
                Event::Start(Tag::Heading { level, .. }) => self.words(&mut all, |words| Block::Heading(level_of(level), words)),
                Event::Start(Tag::CodeBlock(_)) => all.push(Block::Code(self.plain().text.trim_end().to_string().into())),
                Event::Start(Tag::BlockQuote(_)) => {
                    let inside = self.blocks(depth + 1).1;
                    if depth < DEEP {
                        all.push(Block::Quote(inside));
                    }
                }
                Event::Start(Tag::List(first)) => {
                    let mut items = Vec::new();
                    while let Some(Event::Start(Tag::Item)) = self.events.next() {
                        items.push(self.blocks(depth + 1));
                    }
                    if depth < DEEP {
                        all.push(Block::List(first, items));
                    }
                }
                Event::Start(Tag::Table(_)) => {
                    let mut rows = Vec::new();
                    loop {
                        match self.events.next() {
                            Some(Event::Start(Tag::TableHead | Tag::TableRow)) => rows.push(Vec::new()),
                            Some(Event::Start(Tag::TableCell)) => {
                                let own = self.plain();
                                rows.last_mut().into_iter().for_each(|row| row.push(own.clone()));
                            }
                            Some(Event::End(TagEnd::Table)) | None => break,
                            _ => {}
                        }
                    }
                    all.push(Block::Table(rows));
                }
                Event::Start(Tag::Image { dest_url, .. }) if self.whole => {
                    put_part(&mut all, &mut loose, &mut within, Block::Text);
                    self.picture(&mut all, dest_url.to_string(), &within);
                }
                Event::Start(tag) if is_inline(&tag) => within.begin(&tag, &mut loose),
                Event::Start(_) => drop(self.blocks(depth + 1)),
                Event::End(tag) if within.end(tag, &mut loose) => {}
                Event::End(_) => break,
                Event::Rule => all.push(Block::Rule),
                Event::TaskListMarker(is) => ticked = Some(is),
                inline => within.take(inline, &mut loose),
            }
        }
        put_loose(&mut all, &mut loose);
        (ticked, all)
    }

    /// All up to the end of what they're in, with a picture in them as one of its own.
    fn words(&mut self, all: &mut Vec<Block>, block: impl Fn(Words) -> Block) {
        let (mut own, mut within) = (Words::default(), Within::default());
        while let Some(event) = self.events.next() {
            match event {
                Event::Start(Tag::Image { dest_url, .. }) if self.whole => {
                    put_part(all, &mut own, &mut within, &block);
                    self.picture(all, dest_url.to_string(), &within);
                }
                Event::Start(tag) => within.begin(&tag, &mut own),
                Event::End(tag) if within.end(tag, &mut own) => {}
                Event::End(_) => break,
                inline => within.take(inline, &mut own),
            }
        }
        put(all, &mut own, block);
    }

    /// The same as text alone.
    fn plain(&mut self) -> Words {
        let (mut own, mut within) = (Words::default(), Within::default());
        for event in self.events.by_ref() {
            match event {
                Event::Start(tag) => within.begin(&tag, &mut own),
                Event::End(tag) if within.end(tag, &mut own) => {}
                Event::End(_) => break,
                inline => within.take(inline, &mut own),
            }
        }
        own
    }

    /// Those that follow each other are beside each other.
    fn picture(&mut self, all: &mut Vec<Block>, address: String, within: &Within) {
        let mut words = String::new();
        for event in self.events.by_ref() {
            match event {
                Event::Text(text) | Event::Code(text) => words.push_str(&text),
                Event::End(TagEnd::Image) => break,
                _ => {}
            }
        }
        let own = Shown { address, words, to: within.links.last().map(|(_, to)| to.clone()).filter(|to| leads(to)) };
        match all.last_mut() {
            Some(Block::Pictures(all)) => all.push(own),
            _ => all.push(Block::Pictures(vec![own])),
        }
    }
}

/// Text that's over, unless there's none.
fn put(all: &mut Vec<Block>, own: &mut Words, block: impl Fn(Words) -> Block) {
    let own = std::mem::take(own);
    if !own.text.trim().is_empty() {
        all.push(block(own));
    }
}

/// The same between blocks, where a line break alone leaves a line empty.
fn put_loose(all: &mut Vec<Block>, own: &mut Words) {
    let empty = own.text.matches('\n').count();
    if empty > 0 && own.text.trim().is_empty() && !matches!(all.last(), None | Some(Block::Pictures(_))) {
        let text = vec!["\u{a0}"; empty].join("\n");
        (own.marks, own.text) = (vec![(text.len(), Mark::default())], text);
        all.push(Block::Text(std::mem::take(own)));
    }
    put(all, own, Block::Text);
}

/// The same for text that goes on after this.
fn put_part(all: &mut Vec<Block>, own: &mut Words, within: &mut Within, block: impl Fn(Words) -> Block) {
    for (from, to) in &mut within.links {
        if *from < own.text.len() && leads(to) {
            own.links.push((*from..own.text.len(), to.clone()));
        }
        *from = 0;
    }
    put(all, own, block);
}

fn level_of(level: HeadingLevel) -> usize {
    level as usize
}

fn is_inline(tag: &Tag) -> bool {
    matches!(tag, Tag::Emphasis | Tag::Strong | Tag::Strikethrough | Tag::Link { .. } | Tag::Image { .. })
}

/// How text looks where the reading has got to.
#[derive(Default)]
struct Within {
    strong: usize,
    slanted: usize,
    struck: usize,
    /// Where a link began, and where it leads.
    links: Vec<(usize, String)>,
}

impl Within {
    fn is_open(&self) -> bool {
        self.strong + self.slanted + self.struck + self.links.len() > 0
    }

    fn begin(&mut self, tag: &Tag, words: &mut Words) {
        match tag {
            Tag::Strong => self.strong += 1,
            Tag::Emphasis => self.slanted += 1,
            Tag::Strikethrough => self.struck += 1,
            // Of a picture it's only said what's in it, as getting it would tell someone that this was read
            Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. } => self.links.push((words.text.len(), dest_url.to_string())),
            _ => {}
        }
    }

    /// False for one that isn't of the text.
    fn end(&mut self, tag: TagEnd, words: &mut Words) -> bool {
        match tag {
            TagEnd::Strong => self.strong -= 1,
            TagEnd::Emphasis => self.slanted -= 1,
            TagEnd::Strikethrough => self.struck -= 1,
            TagEnd::Link | TagEnd::Image => {
                if let Some((from, to)) = self.links.pop()
                    && leads(&to)
                {
                    words.links.push((from..words.text.len(), to));
                }
            }
            _ => return false,
        }
        true
    }

    fn take(&self, event: Event, words: &mut Words) {
        let mark = Mark {
            strong: self.strong > 0,
            slanted: self.slanted > 0,
            struck: self.struck > 0,
            code: false,
            link: self.links.last().is_some_and(|(_, to)| leads(to)),
        };
        match event {
            Event::Text(text) => words.push(&text, mark),
            Event::Code(text) => words.push(&text, Mark { code: true, ..mark }),
            Event::SoftBreak => words.push(" ", mark),
            Event::HardBreak => words.push("\n", mark),
            // What HTML is in it isn't drawn
            _ => {}
        }
    }
}

/// Somewhere that a browser or a mail program goes to, and nothing on this computer.
fn leads(to: &str) -> bool {
    ["https://", "http://", "mailto:"].iter().any(|own| to.to_ascii_lowercase().starts_with(own))
}

pub struct Document {
    blocks: std::rc::Rc<Vec<Block>>,
    note: SharedString,
    list: ListState,
    scroll: ScrollHandle,
}

impl Document {
    pub fn new(blocks: Vec<Block>, note: SharedString) -> Self {
        Self { list: ListState::new(blocks.len(), ListAlignment::Top, px(400.)), scroll: ScrollHandle::new(), blocks: blocks.into(), note }
    }

    pub fn draw(&self, theme: Theme, window: &mut Window, cx: &mut App) -> Div {
        let page = paper(theme).text_size(px(t::TEXT_SIZE_3)).line_height(relative(t::LEADING_SNUG * 1.1));
        let page = if self.blocks.len() > MANY {
            let blocks = self.blocks.clone();
            let part = move |place: usize, window: &mut Window, _: &mut App| {
                let own = div().px(px(t::UIGAP_DOUBLE)).pt(px(if place == 0 { t::UIGAP_DOUBLE } else { t::UIGAP_HALF }));
                own.when(place + 1 == blocks.len(), |own| own.pb(px(t::UIGAP_DOUBLE)))
                    .child(draw(&blocks[place], &place.to_string(), &Look { theme, page: false, pictures: &HashMap::new() }, window))
                    .into_any_element()
            };
            let (gutter, bar) = bar(Scrolled::Lines(self.list.clone()), Axis::Vertical, "bar", window, cx);
            page.h_full().relative().pr(gutter).child(list(self.list.clone(), part).size_full()).child(bar).into_any_element()
        } else {
            let blocks = self.blocks.clone();
            let whole = Whole { blocks, theme };
            rolls(page.id("document").p(px(t::UIGAP_DOUBLE)).child(whole), Axis::Vertical, &self.scroll, "bar", window, cx).into_any_element()
        };
        column(t::SIZE_PANEL_LARGE).child(page).children(cut(&self.note, theme))
    }
}

/// All of a short one.
#[derive(IntoElement)]
struct Whole {
    blocks: std::rc::Rc<Vec<Block>>,
    theme: Theme,
}

impl RenderOnce for Whole {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        stack(&self.blocks, "", &Look { theme: self.theme, page: false, pictures: &HashMap::new() }, window)
    }
}

/// How far the lines of its texts are apart, in their size.
const BODY: f32 = 1.75;

pub fn stack(blocks: &[Block], at: &str, look: &Look, window: &Window) -> Div {
    let blocks = blocks.iter().enumerate().map(|(place, own)| draw(own, &format!("{at}.{place}"), look, window));
    div().flex().flex_col().gap(px(t::UIGAP_HALF)).min_w_0().children(blocks.collect::<Vec<_>>())
}

/// Room after a link for its mark, which is drawn over that.
const ROOM: &str = "\u{2003}";

fn draw_words(own: &Words, at: &str, weight: FontWeight, theme: Theme, window: &Window) -> AnyElement {
    let font = window.text_style().font();
    let run = |len: usize, mark: &Mark| TextRun {
        len,
        font: Font {
            family: if mark.code { FONT_CODE.into() } else { font.family.clone() },
            weight: match mark {
                Mark { strong: true, .. } => FontWeight::BOLD,
                Mark { link: true, .. } => FontWeight(t::WEIGHT_SEMIBOLD),
                _ => weight,
            },
            style: if mark.slanted { FontStyle::Italic } else { FontStyle::Normal },
            ..font.clone()
        },
        color: if mark.link { theme.primary.into() } else { theme.text.into() },
        background_color: mark.code.then(|| theme.surface_element.into()),
        underline: None,
        strikethrough: mark.struck.then(|| StrikethroughStyle { thickness: px(1.), color: None }),
    };
    // Where a mark goes, in the text as it is without them
    let ends: Vec<usize> = own.links.iter().filter(|(range, to)| to.starts_with("http") && !range.is_empty()).map(|(range, _)| range.end).collect();
    let (mut text, mut runs, mut marks, mut from) = (String::new(), Vec::new(), Vec::new(), 0);
    for (length, mark) in &own.marks {
        let to = from + length;
        for end in ends.iter().copied().filter(|end| (from + 1..=to).contains(end)).chain([to]).collect::<std::collections::BTreeSet<_>>() {
            text.push_str(&own.text[from..end]);
            runs.push(run(end - from, mark));
            if ends.contains(&end) {
                marks.push(text.len());
                text.push_str(ROOM);
                runs.push(run(ROOM.len(), &Mark::default()));
            }
            from = end;
        }
    }
    let moved = |place: usize, own: &dyn Fn(&usize) -> bool| place + ROOM.len() * ends.iter().filter(|end| own(end)).count();
    let ranges = own.links.iter().map(|(range, _)| moved(range.start, &|end| *end <= range.start)..moved(range.end, &|end| *end <= range.end)).collect();
    let text = StyledText::new(text).with_runs(runs);
    if own.links.is_empty() {
        return div().min_w_0().child(text).into_any_element();
    }
    let layout = text.layout().clone();
    let to: Vec<String> = own.links.iter().map(|(_, to)| to.clone()).collect();
    let text = InteractiveText::new(SharedString::from(format!("words {at}")), text).on_click(ranges, move |place, _, cx| cx.open_url(&to[place]));
    let draw = move |_, (), window: &mut Window, cx: &mut App| {
        let size = window.text_style().font_size.to_pixels(window.rem_size()) * 0.85;
        let name: SharedString = "open_in_new".into();
        let look = TextRun { len: name.len(), font: gpui::font(FONT_ICONS), color: theme.text_faint.into(), ..Default::default() };
        let mark = window.text_system().shape_line(name, size, &[look], None);
        for place in marks.iter().filter_map(|at| layout.position_for_index(*at)) {
            let at = place + point(px(t::UIGAP_ONEFOURTH), (layout.line_height() - size) / 2.);
            // quiet: a mark that can't be drawn is missing, and the words are there
            let _ = mark.paint(at, size, TextAlign::Left, None, window, cx);
        }
    };
    div().min_w_0().relative().child(text).child(canvas(|_, _, _| {}, draw).absolute().inset_0()).into_any_element()
}

fn draw(own: &Block, at: &str, look: &Look, window: &Window) -> AnyElement {
    let theme = look.theme;
    let edge = || div().rounded(px(t::BORDER_RADIUS)).border_1().border_color(theme.border).overflow_hidden();
    match own {
        Block::Heading(level, words) => {
            use PaperTextPreset::{Header, Subheader, Subtitle, Title};
            let (size, weight) = match look.page {
                true => t::preset([Header, Subheader, Title, Subtitle][level.saturating_sub(1).min(3)]),
                false => (9_u8.saturating_sub(*level as u8).max(3), t::WEIGHT_BOLD),
            };
            let size = t::TEXT_SIZES[usize::from(size)];
            let own = div().text_size(px(size)).line_height(relative(1.2)).when(at != ".0" && at != "0", |own| own.mt(px(t::UIGAP_HALF)));
            own.child(draw_words(words, at, FontWeight(weight), theme, window)).into_any_element()
        }
        Block::Text(words) => div().min_w_0().line_height(relative(BODY)).child(draw_words(words, at, FontWeight::NORMAL, theme, window)).into_any_element(),
        Block::Code(text) => {
            let own = edge().bg(theme.surface).px(px(t::UIGAP)).py(px(t::UIGAP_THREEFOURTHS)).font_family(FONT_CODE).text_size(px(t::TEXT_SIZE_2));
            own.child(text.clone()).into_any_element()
        }
        Block::Quote(blocks) => {
            let own = div().border_l_2().border_color(theme.border_strong).rounded(px(t::BORDER_RADIUS_HALF)).bg(theme.surface);
            own.px(px(t::UIGAP)).py(px(t::UIGAP_THREEFOURTHS)).child(stack(blocks, at, look, window)).into_any_element()
        }
        Block::List(first, items) => {
            let items = items.iter().enumerate().map(|(place, (ticked, blocks))| {
                let mark = div().flex_none().min_w(px(t::UIGAP * 1.5)).flex().justify_end().pr(px(t::UIGAP_HALF));
                let mark = match (ticked, first) {
                    (Some(is), _) => mark.pt(px(t::UIGAP_ONEFOURTH)).child(
                        icon(if *is { "check_box" } else { "check_box_outline_blank" }, t::ICON_SIZE_SMALL).text_color(if *is {
                            theme.primary
                        } else {
                            theme.text_muted
                        }),
                    ),
                    (None, Some(first)) => mark.child(format!("{}.", first + place as u64)),
                    (None, None) => mark.child("•"),
                };
                div().flex().items_start().child(mark).child(stack(blocks, &format!("{at}.{place}"), look, window).flex_1())
            });
            div().flex().flex_col().gap(px(t::UIGAP_HALF)).min_w_0().line_height(relative(BODY)).children(items.collect::<Vec<_>>()).into_any_element()
        }
        Block::Table(rows) => {
            let rows = rows.iter().enumerate().map(|(line, cells)| {
                let cells = cells.iter().enumerate().map(|(place, words)| {
                    let own = div().flex_1().min_w_0().px(px(t::UIGAP_THREEFOURTHS)).py(px(t::UIGAP_HALF));
                    own.child(draw_words(words, &format!("{at}.{line}.{place}"), if line == 0 { FontWeight::BOLD } else { FontWeight::NORMAL }, theme, window))
                });
                let own = div().flex().children(cells.collect::<Vec<_>>());
                if line == 0 { own.bg(theme.surface) } else { own.border_t_1().border_color(theme.border) }
            });
            edge().text_size(px(t::TEXT_SIZE_2)).children(rows.collect::<Vec<_>>()).into_any_element()
        }
        Block::Pictures(all) => {
            let all = all.iter().enumerate().map(|(place, own)| {
                let Some(picture) = look.pictures.get(&own.address) else {
                    return div().text_color(theme.text_subtle).child(own.words.clone()).into_any_element();
                };
                let size = picture.size();
                let drawn = div().w(size.width).max_w_full().aspect_ratio(size.width / size.height.max(px(1.)));
                let drawn = drawn.child(picture.clone().cover(Corners::all(px(t::BORDER_RADIUS_HALF))));
                let Some(to) = own.to.clone() else { return drawn.into_any_element() };
                let drawn = drawn.id(SharedString::from(format!("picture {at}.{place}"))).role(Role::Link).aria_label(own.words.clone());
                drawn.cursor_pointer().on_click(move |_, _, cx| cx.open_url(&to)).into_any_element()
            });
            div().flex().flex_wrap().items_center().gap(px(t::UIGAP_ONEFOURTH)).min_w_0().children(all.collect::<Vec<_>>()).into_any_element()
        }
        Block::Rule => div().h(px(1.)).my(px(t::UIGAP_HALF)).bg(theme.border).into_any_element(),
    }
}

#[cfg(test)]
mod tests {
    use super::{Block, page, pictures, read};

    #[test]
    fn a_page_has_what_its_html_says() {
        let own = page(concat!(
            "<!-- hidden -->\n<center>\n  <h1>A &amp; <b>B</b></h1>\n  <a href=\"https://a.example\"><img src='https://b.example/c.png' alt=\"C\"\n width=5></a>\n</center>\n\n",
            "one <i>two</i><br>three ![D](https://d.example/d.png) four\n\n<ul>\n <li>x\n <li>y</li>\n</ul>\n\n",
            "<script>\nbad()\n</script>\n\n<div>\n\n**end** `<b>`\n\n</div></p>",
        ));
        let [
            Block::Heading(1, head),
            Block::Pictures(_),
            Block::Text(first),
            Block::Pictures(_),
            Block::Text(rest),
            Block::List(None, items),
            Block::Text(end),
        ] = &own[..]
        else {
            panic!("{own:?}")
        };
        assert_eq!([&head.text, &first.text, &rest.text, &end.text], ["A & B", "one two\nthree ", " four", "end <b>"]);
        assert!(head.marks[1].1.strong && first.marks[1].1.slanted && items.len() == 2);
        let mut found = Vec::new();
        pictures(&own, &mut |own| found.push((own.address.clone(), own.words.clone(), own.to.clone())));
        let of = |own: &str| own.to_string();
        assert_eq!(found[0], (of("https://b.example/c.png"), of("C"), Some(of("https://a.example"))));
        assert_eq!(found[1], (of("https://d.example/d.png"), of("D"), None));
    }

    #[test]
    fn what_is_in_a_list_or_a_table_stays_there() {
        let own = read("# Trip\n\n- *a* [map](https://a.example)\n  1. b\n- [x] c\n\n| x | y |\n|-|-|\n| 1 | [z](file:///etc/passwd) |\n\nend");
        let [Block::Heading(1, _), Block::List(None, items), Block::Table(rows), Block::Text(end)] = &own[..] else { panic!("{own:?}") };
        let [(None, first), (Some(true), _)] = &items[..] else { panic!("{items:?}") };
        let [Block::Text(words), Block::List(Some(1), _)] = &first[..] else { panic!("{first:?}") };
        assert_eq!((words.text.as_str(), &words.links[..]), ("a map", &[(2..5, "https://a.example".to_string())][..]));
        assert!(words.marks[0].1.slanted && words.marks[2].1.link);
        assert_eq!((rows.len(), rows[1][1].text.as_str(), rows[1][1].links.len(), end.text.as_str()), (2, "z", 0, "end"));
    }
}
