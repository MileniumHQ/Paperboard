//! A table from a file of cells with commas, semicolons or tabs between them.
use gpui::{prelude::FluentBuilder, *};

use super::{column, cut, paper};
use crate::{
    scroll::{Scrolled, bar},
    tokens::{self as t, Theme},
};

/// How many rows are shown.
const ROWS: usize = 1000;
const HEIGHT: f32 = t::FIELD_SIZE_SMALL;
/// How many letters of a cell can be seen, at the most.
const LETTERS: usize = 200;

pub struct Rows {
    pub head: Vec<String>,
    pub rows: Vec<Vec<String>>,
    /// And how many there are after those.
    pub more: usize,
}

impl Rows {
    pub fn read(text: &str, is_cut: bool) -> Self {
        let first = text.lines().next().unwrap_or_default();
        let count = |mark| first.matches(mark).count();
        // Where the comma is for decimals, a semicolon goes between
        let between = if count('\t') > 0 && count(',') == 0 {
            '\t'
        } else if count(';') > count(',') {
            ';'
        } else {
            ','
        };
        let mut all = split(text, between);
        if is_cut {
            // It ends in the middle of one
            all.pop();
        }
        let wide = all.iter().map(Vec::len).max().unwrap_or_default();
        all.iter_mut().for_each(|row| row.resize(wide, String::new()));
        let mut all = all.into_iter();
        let head = all.next().unwrap_or_default();
        let rows: Vec<_> = all.by_ref().take(ROWS).collect();
        Self { head, rows, more: all.len() }
    }
}

/// Cells as spreadsheets write them: what's in quotes can hold any mark, and a quote is written twice.
fn split(text: &str, between: char) -> Vec<Vec<String>> {
    let (mut rows, mut row, mut cell) = (Vec::new(), Vec::new(), String::new());
    let (mut quoted, mut begins) = (false, true);
    let mut chars = text.chars().peekable();
    while let Some(char) = chars.next() {
        match char {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            '"' if quoted => quoted = false,
            char if quoted => cell.push(char),
            '"' if begins => (quoted, begins) = (true, false),
            '\r' if chars.peek() == Some(&'\n') => {}
            '\n' | '\r' => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
                begins = true;
            }
            char if char == between => {
                row.push(std::mem::take(&mut cell));
                begins = true;
            }
            char => {
                cell.push(char);
                begins = false;
            }
        }
    }
    if !begins || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows
}

pub struct Sheet {
    head: Vec<SharedString>,
    rows: Vec<Vec<SharedString>>,
    note: SharedString,
    /// Known once it's drawn.
    widths: Vec<Pixels>,
    scroll: ScrollHandle,
}

impl Sheet {
    pub fn new(own: Rows, note: SharedString) -> Self {
        // A cell is one line, however many it has
        let cells = |row: Vec<String>| {
            row.into_iter().map(|cell| cell.chars().take(LETTERS).map(|char| if char.is_control() { ' ' } else { char }).collect::<String>().into())
        };
        let rows = own.rows.into_iter().map(|row| cells(row).collect()).collect();
        Self { head: cells(own.head).collect(), rows, note, widths: Vec::new(), scroll: ScrollHandle::new() }
    }

    /// As wide as the longest in it, up to a point.
    fn measure(&mut self, window: &Window) {
        let width = |text: &SharedString| {
            let run = TextRun {
                len: text.len(),
                font: Font { weight: FontWeight::BOLD, ..window.text_style().font() },
                color: black(),
                background_color: None,
                underline: None,
                strikethrough: None,
            };
            window.text_system().shape_line(text.clone(), px(t::TEXT_SIZE_2), &[run], None).width
        };
        self.widths = (0..self.head.len())
            .map(|place| {
                let longest = self.rows.iter().map(|row| &row[place]).max_by_key(|cell| cell.chars().count());
                let own = longest.map_or(px(0.), width).max(width(&self.head[place]));
                (own.ceil() + px(t::UIGAP_THREEFOURTHS * 2.)).min(px(t::SIZE_FIELD_WIDE))
            })
            .collect();
    }

    pub fn draw(&mut self, theme: Theme, window: &mut Window, cx: &mut App) -> Div {
        if self.widths.len() != self.head.len() {
            self.measure(window);
        }
        let last = self.widths.len().saturating_sub(1);
        let line = |cells: &[SharedString], head: bool| {
            let cells = cells.iter().zip(&self.widths).enumerate().map(|(place, (cell, width))| {
                let own = div().flex_none().min_w(*width).px(px(t::UIGAP_THREEFOURTHS)).truncate().child(cell.clone());
                if place == last { own.flex_1() } else { own.w(*width) }
            });
            div()
                .flex()
                .items_center()
                .min_w_full()
                .h(px(HEIGHT))
                .border_color(theme.border)
                .when(head, |own| {
                    own.rounded_t(px(t::BORDER_RADIUS - 1.)).bg(theme.surface).border_b_1().font_weight(FontWeight::BOLD).text_color(theme.text_muted)
                })
                .children(cells.collect::<Vec<_>>())
        };
        let (top, whole) = (-self.scroll.offset().y, self.widths.iter().fold(px(0.), |sum, own| sum + *own));
        let room = Some(self.scroll.bounds().size.height).filter(|room| *room > px(0.)).unwrap_or(crate::inside(window).size.height);
        let first = (top / px(HEIGHT)).max(0.) as usize;
        let rows = self.rows.iter().enumerate().skip(first).take((room / px(HEIGHT)) as usize + 2);
        let rows =
            rows.map(|(place, row)| line(row, false).absolute().left_0().w_full().top(px(HEIGHT * place as f32)).when(place > 0, |own| own.border_t_1()));
        let height = px(HEIGHT * self.rows.len() as f32);
        let head = div().flex_none().overflow_hidden().child(div().relative().left(self.scroll.offset().x).min_w(whole).child(line(&self.head, true)));
        let cells = div()
            .id("cells")
            .min_h_0()
            .h(height)
            .track_scroll(&self.scroll)
            .overflow_scroll()
            .child(div().relative().min_w_full().w(whole).h(height).children(rows.collect::<Vec<_>>()));
        let bars = [Axis::Vertical, Axis::Horizontal].map(|axis| bar(Scrolled::Part(self.scroll.clone()), axis, ("bar", axis as usize), window, cx).1);
        let page = paper(theme).relative().flex().flex_col().overflow_hidden().text_size(px(t::TEXT_SIZE_2)).child(head).child(cells).children(bars);
        column(t::SIZE_PANEL_WIDE).child(page).children(cut(&self.note, theme))
    }
}

#[cfg(test)]
mod tests {
    use super::Rows;

    #[test]
    fn cells_are_read_as_spreadsheets_write_them() {
        let own = Rows::read("name;note\r\nFox;\"red; \"\"quick\"\"\nand small\"\nOak\n", false);
        assert_eq!(own.head, ["name", "note"]);
        assert_eq!(own.rows, [["Fox", "red; \"quick\"\nand small"], ["Oak", ""]]);
        assert_eq!(Rows::read("a,b\n1,2\n3", true).rows, [["1", "2"]]);
    }
}
