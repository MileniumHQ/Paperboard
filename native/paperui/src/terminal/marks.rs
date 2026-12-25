//! Where a shell's prompts are on its screen, and where its last command's output starts and ends,
//! from what it says among its output (OSC 133).
//!
//! Lines are counted from the first one ever printed, so that a mark stays where it is while more
//! comes. The emulator doesn't say how many lines it drops once its history is full, so it never
//! gets to be: the oldest lines are taken off here, and counted.
use std::ops::Range;

use alacritty_terminal::{
    Term,
    event::EventListener,
    grid::{Dimensions, Scroll},
    index::{Column, Line, Point},
    term::{Config, TermMode, cell::Flags},
    vte::ansi::Processor,
};

/// The lines that can be scrolled back to, at least.
const KEPT: usize = 10_000;
/// How many more there may be before the oldest are taken off.
const SPARE: usize = 4_000;
/// What the emulator reads at once. A byte adds a line at most.
const PART: usize = SPARE / 2;

const START: &[u8] = b"\x1b]133;";

#[derive(Default)]
pub struct Marks {
    /// How much of `START` has come.
    seen: usize,
    kind: Option<u8>,
    /// The lines taken off so far.
    gone: i64,
    history: usize,
    prompts: Vec<i64>,
    started: Option<i64>,
    output: Option<Range<i64>>,
}

pub fn config(history: usize) -> Config {
    let mut config = Config { scrolling_history: history, ..Default::default() };
    config.default_cursor_style.blinking = true;
    config
}

pub fn new_term<T: EventListener>(size: &impl Dimensions, heard: T) -> Term<T> {
    Term::new(config(KEPT + SPARE), size, heard)
}

fn alone<T>(term: &Term<T>) -> bool {
    !term.mode().contains(TermMode::ALT_SCREEN)
}

impl Marks {
    pub fn print<T: EventListener>(&mut self, term: &mut Term<T>, parser: &mut Processor, bytes: &[u8]) {
        let mut from = 0;
        for (at, &byte) in bytes.iter().enumerate() {
            let kind = self.read(byte);
            if kind.is_some() || at + 1 - from == PART || at + 1 == bytes.len() {
                parser.advance(term, &bytes[from..=at]);
                from = at + 1;
                self.count(term);
                if let Some(kind) = kind.filter(|_| alone(term)) {
                    self.note(kind, self.line(term));
                }
            }
        }
    }

    /// The kind of a mark, at its last byte.
    fn read(&mut self, byte: u8) -> Option<u8> {
        if self.seen == START.len() {
            if byte != 0x07 && byte != 0x1b {
                self.kind.get_or_insert(byte);
                return None;
            }
            self.seen = usize::from(byte == 0x1b);
            return self.kind.take();
        }
        self.seen = if byte == START[self.seen] { self.seen + 1 } else { usize::from(byte == START[0]) };
        None
    }

    fn count<T: EventListener>(&mut self, term: &mut Term<T>) {
        if !alone(term) {
            return;
        }
        let now = term.history_size();
        if now < self.history || now == KEPT + SPARE {
            // Cleared, or too much to have counted
            self.forget();
        } else if now > KEPT + SPARE / 2 {
            self.gone += (now - KEPT) as i64;
            term.set_options(config(KEPT));
            term.set_options(config(KEPT + SPARE));
        }
        self.history = term.history_size();
    }

    fn forget(&mut self) {
        self.prompts.clear();
        self.started = None;
        self.output = None;
    }

    fn note(&mut self, kind: u8, line: i64) {
        match kind {
            b'A' => {
                // Those further down were on a screen that has been cleared
                self.prompts.retain(|prompt| (self.gone..line).contains(prompt));
                self.prompts.push(line);
            }
            // A shell can say it twice, once by itself and once as Paperboard has it do
            b'C' => _ = self.started.get_or_insert(line),
            b'D' => self.output = self.started.take().map(|started| started..line).or(self.output.take()),
            _ => {}
        }
    }

    /// The line the cursor is on.
    fn line<T>(&self, term: &Term<T>) -> i64 {
        self.top(term) + i64::from(term.grid().cursor.point.line.0)
    }

    /// The screen's first line, scrolled all the way down.
    fn top<T>(&self, term: &Term<T>) -> i64 {
        self.gone + term.history_size() as i64
    }

    /// Where each of the lines a program printed starts, up from the cursor's. The screen may have
    /// broken them into several.
    fn starts<T>(&self, term: &Term<T>) -> Vec<i64> {
        let (top, first) = (self.top(term), term.topmost_line().0);
        let goes_on = |line: i32| line > first && term.grid()[Line(line - 1)][term.last_column()].flags.contains(Flags::WRAPLINE);
        (first..=term.grid().cursor.point.line.0).rev().filter(|line| !goes_on(*line)).map(|line| top + i64::from(line)).collect()
    }

    pub fn resize<T: EventListener>(&mut self, term: &mut Term<T>, size: impl Dimensions) {
        // Other widths break lines elsewhere. A program with a screen of its own hides where.
        let breaks = size.columns() != term.columns();
        if breaks && !alone(term) {
            self.forget();
        }
        let before = if breaks && alone(term) { self.starts(term) } else { Vec::new() };
        term.resize(size);
        self.history = if alone(term) { term.history_size() } else { 0 };
        if before.is_empty() {
            return;
        }
        let after = self.starts(term);
        let moved = |line: i64| after.get(before.partition_point(|start| *start > line)).copied();
        self.prompts = self.prompts.iter().filter_map(|line| moved(*line)).collect();
        self.started = self.started.and_then(moved);
        self.output = self.output.take().and_then(|output| Some(moved(output.start)?..moved(output.end)?));
    }

    /// What the last command that ended printed.
    pub fn output<T>(&self, term: &Term<T>) -> Option<String> {
        let output = self.output.clone().filter(|output| output.start >= self.gone && alone(term))?;
        if output.is_empty() {
            return Some(String::new());
        }
        let line = |line: i64| Line((line - self.top(term)) as i32);
        let text = term.bounds_to_string(Point::new(line(output.start), Column(0)), Point::new(line(output.end - 1), term.last_column()));
        Some(text.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim_end().into())
    }

    /// Scrolls to the prompt before the first line in view, or to the one after it.
    pub fn jump<T: EventListener>(&self, term: &mut Term<T>, back: bool) {
        let offset = term.grid().display_offset() as i64;
        let view = self.top(term) - offset;
        let there = |line: &&i64| **line >= self.gone && if back { **line < view } else { **line > view };
        match if back { self.prompts.iter().rfind(there) } else { self.prompts.iter().find(there) } {
            Some(line) => term.scroll_display(Scroll::Delta((view - line) as i32)),
            None if back => {}
            None => term.scroll_display(Scroll::Bottom),
        }
    }
}

#[cfg(test)]
mod tests {
    use alacritty_terminal::{event::VoidListener, term::test::TermSize};

    use super::*;

    struct Screen(Term<VoidListener>, Processor, Marks);

    impl Screen {
        fn new() -> Self {
            Self(new_term(&TermSize::new(20, 5), VoidListener), Processor::new(), Marks::default())
        }

        fn print(&mut self, text: &str) {
            self.2.print(&mut self.0, &mut self.1, text.as_bytes());
        }

        fn run(&mut self, command: &str, output: &str) {
            self.print(&format!("\x1b]133;A\x07$ {command}\r\n\x1b]133;C;cmdline_url={command}\x1b\\{output}\x1b]133;D;0\x07"));
        }

        /// The first line in view after a jump.
        fn jump(&mut self, back: bool) -> String {
            self.2.jump(&mut self.0, back);
            let line = Line(-(self.0.grid().display_offset() as i32));
            self.0.bounds_to_string(Point::new(line, Column(0)), Point::new(line, self.0.last_column())).trim_end().into()
        }

        fn output(&self) -> Option<String> {
            self.2.output(&self.0)
        }
    }

    #[test]
    fn prompts_and_output_are_found_after_scrolling_and_at_another_width() {
        let mut screen = Screen::new();
        assert_eq!(screen.output(), None);
        screen.run("one", "1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n");
        screen.run("two", "a line that is longer than the screen\r\n  b  \r\n\r\n");
        screen.print("\x1b]133;A\x07$ ");
        for width in [20, 11, 50] {
            screen.2.resize(&mut screen.0, TermSize::new(width, 5));
            assert_eq!(screen.output().as_deref(), Some("a line that is longer than the screen\n  b"), "{width}");
            screen.0.scroll_display(Scroll::Top);
            assert_eq!(screen.jump(false), "$ two", "{width}");
            assert_eq!(screen.jump(true), "$ one", "{width}");
            assert_eq!(screen.jump(true), "$ one", "{width}");
        }
        screen.jump(false);
        screen.jump(false);
        assert_eq!(screen.0.grid().display_offset(), 0);
    }

    #[test]
    fn marks_stay_right_when_the_oldest_lines_go() {
        let mut screen = Screen::new();
        let long: String = (0..KEPT * 2).map(|line| format!("{line}\r\n")).collect();
        screen.run("old", "x\r\n");
        screen.run("long", &long);
        assert_eq!(screen.output(), None, "its start is gone");
        screen.run("last", "y\r\n");
        assert_eq!(screen.output().as_deref(), Some("y"));
        screen.0.scroll_display(Scroll::Top);
        assert_eq!(screen.jump(false), "19998", "as near as there are lines below");
        assert!(screen.0.history_size() >= KEPT);
    }

    #[test]
    fn a_cleared_screen_and_a_program_with_its_own_leave_no_wrong_marks() {
        let mut screen = Screen::new();
        screen.run("one", "1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n");
        screen.run("clear", "\x1b[H\x1b[2J\x1b[3J");
        screen.run("two", "7\r\n");
        assert_eq!(screen.output().as_deref(), Some("7"));
        screen.run("vim", "\x1b[?1049h\x1b[H\x1b]133;A\x07~\x1b[?1049l");
        screen.print("\x1b]133;A\x07$ ");
        assert_eq!(screen.output().as_deref(), Some(""));
        assert_eq!(screen.2.prompts, [0, 2, 3]);
    }
}
