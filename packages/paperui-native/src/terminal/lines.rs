//! The lines that boxes are made of in a terminal. A font's own leave gaps between rows, and between cells when their
//! width is no whole number.
use std::{collections::HashMap, ops::Range};

use gpui::{Bounds, Edges, Hsla, PaintQuad, Pixels, Point, Size, fill, point, px, transparent_black};

const HEAVY: u8 = 2;
const DOUBLE: u8 = 3;

/// The arms of each from U+2500 to the left, up, right and down, with two bits for how strong that is. Those without any
/// are the font's.
#[rustfmt::skip]
const ARMS: [u8; 128] = [
    0x11, 0x22, 0x44, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x50, 0x60, 0x90, 0xa0,
    0x41, 0x42, 0x81, 0x82, 0x14, 0x24, 0x18, 0x28, 0x05, 0x06, 0x09, 0x0a, 0x54, 0x64, 0x58, 0x94,
    0x98, 0x68, 0xa4, 0xa8, 0x45, 0x46, 0x49, 0x85, 0x89, 0x4a, 0x86, 0x8a, 0x51, 0x52, 0x61, 0x62,
    0x91, 0x92, 0xa1, 0xa2, 0x15, 0x16, 0x25, 0x26, 0x19, 0x1a, 0x29, 0x2a, 0x55, 0x56, 0x65, 0x66,
    0x59, 0x95, 0x99, 0x5a, 0x69, 0x96, 0xa5, 0x6a, 0xa6, 0x9a, 0xa9, 0xaa, 0x00, 0x00, 0x00, 0x00,
    0x33, 0xcc, 0x70, 0xd0, 0xf0, 0x43, 0xc1, 0xc3, 0x34, 0x1c, 0x3c, 0x07, 0x0d, 0x0f, 0x74, 0xdc,
    0xfc, 0x47, 0xcd, 0xcf, 0x73, 0xd1, 0xf3, 0x37, 0x1d, 0x3f, 0x77, 0xdd, 0xff, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x01, 0x04, 0x10, 0x40, 0x02, 0x08, 0x20, 0x80, 0x21, 0x84, 0x12, 0x48,
];

/// A rectangle of pixels in a cell: across, and down.
type Part = (Range<i32>, Range<i32>);

/// Those that were drawn before, by the size of their cell.
#[derive(Default)]
pub struct Lines(HashMap<(char, (i32, i32)), Vec<Part>>);

impl Lines {
    /// What draws a line in the cell at this place. `None` for anything else, which the font has.
    pub fn quads(&mut self, char: char, at: Point<Pixels>, cell: Size<Pixels>, ink: Hsla, scale: f32) -> Option<Vec<PaintQuad>> {
        if !('─'..='╿').contains(&char) {
            return None;
        }
        // Cells are between whole pixels, so some are one wider than others
        let whole = |own: Pixels| (f32::from(own) * scale).round() as i32;
        let (from, to) = ((whole(at.x), whole(at.y)), (whole(at.x + cell.width), whole(at.y + cell.height)));
        let area = (to.0 - from.0, to.1 - from.1);
        let place = |across: Range<i32>, down: Range<i32>| {
            let point = |x: i32, y: i32| point(px((from.0 + x) as f32 / scale), px((from.1 + y) as f32 / scale));
            Bounds::from_corners(point(across.start, down.start), point(across.end, down.end))
        };
        if let Some((right, down)) = curve(char) {
            let thick = light(area.0);
            let (x, y) = ((area.0 - thick) / 2, (area.1 - thick) / 2);
            let across = if right { x..area.0 } else { 0..x + thick };
            let round = px((across.end - across.start) as f32 / scale);
            let mut own = fill(place(across, if down { y..area.1 } else { 0..y + thick }), transparent_black());
            let line = |has: bool| px(if has { thick as f32 / scale } else { 0. });
            own.border_widths = Edges { top: line(down), bottom: line(!down), left: line(right), right: line(!right) };
            own.border_color = ink;
            *match (right, down) {
                (true, true) => &mut own.corner_radii.top_left,
                (false, true) => &mut own.corner_radii.top_right,
                (false, false) => &mut own.corner_radii.bottom_right,
                (true, false) => &mut own.corner_radii.bottom_left,
            } = round;
            return Some(vec![own]);
        }
        let own = match self.0.get(&(char, area)) {
            Some(own) => own,
            None => {
                let own = parts(char, area)?;
                self.0.entry((char, area)).or_insert(own)
            }
        };
        Some(own.iter().map(|(across, down)| fill(place(across.clone(), down.clone()), ink)).collect())
    }
}

/// How thick a light line is in a cell that's so many pixels wide.
fn light(width: i32) -> i32 {
    (width / 8).max(1)
}

/// The parts of a cell of this size that a line fills, none of them twice. `None` for what isn't one.
fn parts(char: char, size: (i32, i32)) -> Option<Vec<Part>> {
    let arms = *ARMS.get(u32::from(char).checked_sub(0x2500)? as usize).filter(|arms| **arms != 0)?;
    let arm = |at: usize| arms >> (2 * at) & 3;
    let light = light(size.0);
    let mut cell = Cell { size, filled: vec![false; usize::try_from(size.0 * size.1).ok()?] };
    // Both in light lines: across how wide a line it goes to the other side of that, and how wide it is
    let mut paint = |at: usize, over: i32, wide: i32, fill: bool| cell.fill(at, over, wide, light, fill);
    let across = |at: usize| [arm((at + 1) % 4), arm((at + 3) % 4)];
    let goes_on = |at: usize| arm((at + 2) % 4) != 0;
    let is = |at: usize, double: bool| arm(at) != 0 && (arm(at) == DOUBLE) == double;
    // Two lines are one that's three times as wide, without its middle
    for at in (0..4).filter(|at| is(*at, true)) {
        let over = if goes_on(at) {
            1
        } else if across(at).contains(&DOUBLE) {
            3
        } else {
            1
        };
        paint(at, over, 3, true);
    }
    for at in (0..4).filter(|at| is(*at, true)) {
        paint(at, 1, 1, false);
    }
    for at in (0..4).filter(|at| is(*at, false)) {
        let over = match across(at) {
            _ if goes_on(at) => 1,
            // Up to the nearer of two lines, or to the farther one where it's a corner
            [DOUBLE, DOUBLE] => -1,
            [DOUBLE, _] | [_, DOUBLE] => 3,
            [HEAVY, _] | [_, HEAVY] => 2,
            _ => 1,
        };
        paint(at, over, i32::from(arm(at)), true);
    }
    Some(cell.parts())
}

struct Cell {
    size: (i32, i32),
    filled: Vec<bool>,
}

impl Cell {
    /// Fills an arm, or empties it, up to the edge on its side.
    fn fill(&mut self, at: usize, over: i32, wide: i32, light: i32, fill: bool) {
        let is_flat = at.is_multiple_of(2);
        let (length, breadth) = if is_flat { self.size } else { (self.size.1, self.size.0) };
        // Every cell has a light line in the same place, whatever else is around that
        let band = |of: i32, wide: i32| {
            let from = (of - light) / 2 - (wide - 1) * light / 2;
            from.max(0)..(from + wide * light).min(of)
        };
        let across = band(length, over);
        let along = if at < 2 { 0..across.end } else { across.start..length };
        for along in along {
            for thick in band(breadth, wide) {
                let (x, y) = if is_flat { (along, thick) } else { (thick, along) };
                self.filled[(y * self.size.0 + x) as usize] = fill;
            }
        }
    }

    /// Runs of pixels, those under each other as one.
    fn parts(&self) -> Vec<Part> {
        let (width, height) = self.size;
        let mut all: Vec<Part> = Vec::new();
        for y in 0..height {
            let is = |x: i32| x < width && self.filled[(y * width + x) as usize];
            let mut x = 0;
            while x < width {
                let end = (x..=width).find(|x| !is(*x)).unwrap_or(width);
                if end > x {
                    match all.iter_mut().find(|(across, down)| *across == (x..end) && down.end == y) {
                        Some((_, down)) => down.end += 1,
                        None => all.push((x..end, y..y + 1)),
                    }
                }
                x = end + 1;
            }
        }
        all
    }
}

/// Which way the ends of a round corner lead: to the right, and down.
fn curve(char: char) -> Option<(bool, bool)> {
    match char {
        '╭' => Some((true, true)),
        '╮' => Some((false, true)),
        '╯' => Some((false, false)),
        '╰' => Some((true, false)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draw(char: char, size: (i32, i32)) -> Vec<String> {
        let parts = parts(char, size).unwrap();
        let count = |x: i32, y: i32| parts.iter().filter(|(across, down)| across.contains(&x) && down.contains(&y)).count();
        (0..size.1).map(|y| (0..size.0).map(|x| [' ', '#', '!'][count(x, y).min(2)]).collect()).collect()
    }

    #[test]
    fn lines_meet_as_they_should() {
        let all = [
            ('┼', ["    #    ", "    #    ", "    #    ", "#########", "    #    ", "    #    ", "    #    "]),
            ('┐', ["         ", "         ", "         ", "#####    ", "    #    ", "    #    ", "    #    "]),
            ('╔', ["         ", "         ", "   ######", "   #     ", "   # ####", "   # #   ", "   # #   "]),
            ('╬', ["   # #   ", "   # #   ", "#### ####", "         ", "#### ####", "   # #   ", "   # #   "]),
            ('╦', ["         ", "         ", "#########", "         ", "#### ####", "   # #   ", "   # #   "]),
            ('╟', ["   # #   ", "   # #   ", "   # #   ", "   # ####", "   # #   ", "   # #   ", "   # #   "]),
            ('╫', ["   # #   ", "   # #   ", "   # #   ", "#########", "   # #   ", "   # #   ", "   # #   "]),
            ('╓', ["         ", "         ", "         ", "   ######", "   # #   ", "   # #   ", "   # #   "]),
            ('┏', ["         ", "         ", "         ", "    #####", "    #####", "    ##   ", "    ##   "]),
            ('┛', ["    ##   ", "    ##   ", "    ##   ", "######   ", "######   ", "         ", "         "]),
            ('╒', ["         ", "         ", "    #####", "    #    ", "    #####", "    #    ", "    #    "]),
        ];
        for (char, lines) in all {
            assert_eq!(draw(char, (9, 7)), lines, "{char}");
        }
    }

    #[test]
    fn every_arm_reaches_its_edge_where_the_next_cell_goes_on() {
        for (width, height) in [(8, 17), (9, 18), (17, 35), (25, 52)] {
            for (place, arms) in ARMS.iter().enumerate().filter(|(_, arms)| **arms != 0) {
                let char = char::from_u32(0x2500 + place as u32).unwrap();
                let own = draw(char, (width, height));
                assert!(own.iter().all(|line| !line.contains('!')), "{char} is filled twice somewhere");
                let edge = |line: String| (line.find('#').is_some(), line);
                let column = |x: usize| own.iter().map(|line| line.as_bytes()[x] as char).collect::<String>();
                let edges = [edge(column(0)), edge(own[0].clone()), edge(column(width as usize - 1)), edge(own[height as usize - 1].clone())];
                for (at, (has, line)) in edges.into_iter().enumerate() {
                    let arm = arms >> (2 * at) & 3;
                    assert_eq!(has, arm != 0, "{char} {at}");
                    // The same as a whole line has there
                    let whole = [["─", "━", "═"], ["│", "┃", "║"]][at % 2][usize::from(arm.max(1)) - 1].chars().next().unwrap();
                    let whole = draw(whole, (width, height));
                    let whole = if at.is_multiple_of(2) { whole.iter().map(|line| line.as_bytes()[0] as char).collect() } else { whole[0].clone() };
                    assert!(arm == 0 || line == whole, "{char} {at}: {line:?} {whole:?}");
                }
            }
        }
        assert_eq!(parts('╭', (9, 18)), None);
        assert_eq!(parts('a', (9, 18)), None);
    }
}
