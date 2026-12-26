//! Where each file is in what's scrolled. Every one takes the same room, so that follows from its place
//! alone, and only those in view are drawn.
use std::{ops::Range, rc::Rc};

use gpui::*;
use paper::FileViewMode;

use crate::tokens as t;

/// Narrower than this, a list keeps only its names, and icons and photos are smaller.
pub const NARROW: f32 = 560.;
const ICON: f32 = 72.;
const NARROW_ICON: f32 = 56.;
pub const LIST_ICON: f32 = 28.;
/// About how wide a photo is.
const PHOTO: f32 = 168.;
const NARROW_PHOTO: f32 = 124.;
/// How many photos are beside each other.
const PHOTOS: (f32, f32) = (3., 16.);

/// Files that are under a heading, or all of them.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Part {
    /// The place of its first.
    from: usize,
    /// Where that is.
    top: Pixels,
}

#[derive(Clone)]
pub struct Shape {
    pub columns: usize,
    pub cell: Size<Pixels>,
    gap: Pixels,
    around: Pixels,
    pub icon: f32,
    /// How high a heading is.
    pub head: Pixels,
    parts: Rc<[Part]>,
    count: usize,
    pub height: Pixels,
}

impl Shape {
    /// Each of `starts` is the place of the first file under a heading. With none, there are no headings.
    pub fn new(mode: FileViewMode, width: Pixels, starts: &[usize], count: usize) -> Self {
        let narrow = width < px(NARROW);
        let mut own =
            Self { columns: 1, cell: size(width, px(0.)), gap: px(0.), around: px(0.), icon: LIST_ICON, head: px(0.), parts: [].into(), count, height: px(0.) };
        let mut below = px(t::UIGAP);
        match mode {
            FileViewMode::List => own.cell.height = px(t::CONTROL_SIZE_MEDIUM + if narrow { t::UIGAP } else { t::UIGAP_HALF }),
            FileViewMode::Icons => {
                own.icon = if narrow { NARROW_ICON } else { ICON };
                (own.gap, own.around, below) = (px(t::UIGAP_HALF), px(t::UIGAP), px(t::UIGAP));
                let room = (width - own.around * 2.).max(px(1.));
                own.columns = (((room + own.gap) / (px(own.icon + t::UIGAP * 5.) + own.gap)).floor() as usize).max(1);
                own.cell.width = (room - own.gap * (own.columns - 1) as f32) / own.columns as f32;
                own.cell.height = px(t::UIGAP_HALF * 2. + own.icon + t::UIGAP + t::UIGAP_HALF + name_height(2.));
            }
            FileViewMode::Photos => {
                let columns = (width / px(if narrow { NARROW_PHOTO } else { PHOTO })).round().clamp(PHOTOS.0, PHOTOS.1);
                own.columns = columns as usize;
                own.cell = size(width / columns, width / columns);
                if !starts.is_empty() {
                    (own.head, below) = (px(t::UIGAP * 1.75 + t::TEXT_SIZE_3 * t::LEADING_SNUG), px(t::UIGAP_SIXFOURTHS));
                }
            }
        }
        let mut top = own.around;
        let starts = if starts.is_empty() { &[0] } else { starts };
        let ends = starts[1..].iter().copied().chain([count]);
        let part = |(from, end): (&usize, usize)| {
            let part = Part { from: *from, top: top + own.head };
            top = part.top + (own.cell.height + own.gap) * (end - from).div_ceil(own.columns) as f32 - own.gap + below;
            part
        };
        own.parts = starts.iter().zip(ends).map(part).collect();
        own.height = if count == 0 { px(0.) } else { top };
        own
    }

    fn end(&self, part: usize) -> usize {
        self.parts.get(part + 1).map_or(self.count, |next| next.from)
    }

    pub fn at(&self, place: usize) -> Bounds<Pixels> {
        let part = self.parts[self.parts.partition_point(|part| part.from <= place).max(1) - 1];
        let (row, column) = (((place - part.from) / self.columns) as f32, ((place - part.from) % self.columns) as f32);
        Bounds::new(point(self.around + (self.cell.width + self.gap) * column, part.top + (self.cell.height + self.gap) * row), self.cell)
    }

    /// The one above or below, which is the nearest one where a row is shorter. It's the first or the last
    /// one when there's no row there.
    pub fn beside(&self, place: usize, down: bool) -> usize {
        let part = self.parts.partition_point(|part| part.from <= place).max(1) - 1;
        let (from, end) = (self.parts[part].from, self.end(part));
        let (row, column) = ((place - from) / self.columns, (place - from) % self.columns);
        let last_row = |part: usize| (self.end(part) - 1 - self.parts[part].from) / self.columns;
        let in_row = |part: usize, row: usize| (self.parts[part].from + row * self.columns + column).min(self.end(part) - 1);
        match down {
            true if row < last_row(part) => in_row(part, row + 1),
            true if part + 1 < self.parts.len() => in_row(part + 1, 0),
            true => end - 1,
            false if row > 0 => in_row(part, row - 1),
            false if part > 0 => in_row(part - 1, last_row(part - 1)),
            false => 0,
        }
    }

    /// The part that has this height, and how many of its rows are above.
    fn rows(&self, height: Pixels) -> (usize, f32) {
        let part = self.parts.partition_point(|part| part.top - self.head <= height).max(1) - 1;
        (part, ((height - self.parts[part].top) / (self.cell.height + self.gap)).max(0.))
    }

    pub fn place(&self, at: Point<Pixels>) -> Option<usize> {
        let ((part, rows), column) = (self.rows(at.y), ((at.x - self.around) / (self.cell.width + self.gap)).floor());
        let place = self.parts[part].from + rows.floor() as usize * self.columns + (0. ..self.columns as f32).contains(&column).then_some(column as usize)?;
        (place < self.end(part) && self.at(place).contains(&at)).then_some(place)
    }

    /// Those between two heights.
    pub fn between(&self, top: Pixels, bottom: Pixels) -> Range<usize> {
        let of = |(part, rows): (usize, f32)| (self.parts[part].from + rows as usize * self.columns).min(self.end(part));
        let (part, rows) = self.rows(bottom);
        of(self.rows(top))..of((part, rows.ceil()))
    }

    /// The headings between two heights, by their number, with where each is. The one that `top` is under
    /// stays there, until the next one pushes it out.
    pub fn headings(&self, top: Pixels, bottom: Pixels) -> Vec<(usize, Pixels)> {
        if self.head == px(0.) || self.count == 0 {
            return Vec::new();
        }
        let own = |part: usize| self.parts[part].top - self.head;
        let (first, last) = (self.rows(top).0, self.rows(bottom).0);
        let pushed = if first + 1 < self.parts.len() { own(first + 1) - self.head } else { top };
        let held = own(first).max(top.min(pushed));
        // The one that's held is drawn over the photos and the others
        (first + 1..=last).map(|part| (part, own(part))).chain([(first, held)]).collect()
    }

    /// Where a heading is when it isn't held.
    pub fn heading(&self, number: usize) -> Pixels {
        self.parts.get(number).map_or(px(0.), |part| part.top - self.head)
    }
}

/// A name's own height, with so many lines of it.
pub fn name_height(lines: f32) -> f32 {
    (lines * t::TEXT_SIZE_3 * t::LEADING_SNUG).ceil() + t::UIGAP_SIXTH * 2.
}

#[cfg(test)]
mod tests {
    use gpui::{point, px};
    use paper::FileViewMode;

    use super::Shape;

    #[test]
    fn photos_under_headings_are_where_theyre_drawn() {
        // Four beside each other: 5 under the first heading, 1 under the next, then 9
        let own = Shape::new(FileViewMode::Photos, px(500.), &[0, 5, 6], 15);
        assert_eq!((own.columns, own.cell.width), (4, px(125.)));
        for place in 0..15 {
            let at = own.at(place);
            assert_eq!(own.place(at.center()), Some(place));
            assert!(own.between(at.top(), at.bottom()).contains(&place));
        }
        assert_eq!(own.at(4).top(), own.at(0).bottom());
        assert!(own.at(5).top() > own.at(4).bottom() + own.head);
        // From one part to another, where the row is shorter, and back
        assert_eq!([(3, true), (4, true), (5, true), (7, false), (14, true), (2, false)].map(|(place, down)| own.beside(place, down)), [4, 5, 6, 5, 14, 0]);
        // Beside the last one of a part, and on a heading
        assert_eq!(own.place(own.at(5).center() + point(px(125.), px(0.))), None);
        assert_eq!(own.place(point(px(10.), own.heading(1) + px(5.))), None);
        assert_eq!(own.between(px(0.), own.height), 0..15);
        // The first heading stays while its photos go by, and the next one pushes it out
        let (rows, next) = (own.at(4).top(), own.heading(1));
        assert_eq!(own.headings(rows, next + px(1.)), [(1, next), (0, rows)]);
        assert_eq!(own.headings(next - px(10.), next), [(1, next), (0, next - own.head)]);
    }
}
