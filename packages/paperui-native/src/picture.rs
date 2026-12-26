//! Pictures from files. The graphics card reads only the four pixels around a point, so one that's
//! drawn much smaller than it is would lose most of itself. Each is therefore kept in halves of
//! halves as well, and drawn from the one that's nearest in size. Where one is drawn larger than it is,
//! the card would mix its edges with whatever is beside it in memory, so its own edge is around it once more.
use std::sync::Arc;

use gpui::{App, Bounds, Corners, DevicePixels, Element, ObjectFit, Pixels, RenderImage, Rgba, Size, Styled, Window, canvas, point, px};
use pictures::{RgbaImage, image::Frame};

/// The longest side that any graphics card takes, without the edge.
const MOST: u32 = 8192 - 2;

/// The first is as large as the file's.
#[derive(Clone)]
pub struct Picture(Arc<[Level]>);

#[derive(Clone)]
struct Level {
    own: Arc<RenderImage>,
    /// How many pixels of its edge are around it.
    edge: i32,
}

impl Level {
    /// As many points as it has pixels.
    fn size(&self) -> Size<Pixels> {
        self.own.size(0).map(|side| px((side.0 - self.edge * 2) as f32))
    }
}

impl Picture {
    /// Reads a photo. One that moves is only its first frame.
    /// Slow enough to do away from where windows are drawn.
    pub fn read(file: &[u8]) -> pictures::Result<Self> {
        Ok(Self::of(pictures::photo(file)?.into_rgba8()))
    }

    /// The same is true of this.
    pub fn of(mut own: RgbaImage) -> Self {
        let largest = own.width().max(own.height());
        if largest > MOST {
            let side = |length: u32| (u64::from(length) * u64::from(MOST) / u64::from(largest)).max(1) as u32;
            own = pictures::image::imageops::thumbnail(&own, side(own.width()), side(own.height()));
        }
        let mut all = Vec::new();
        loop {
            let half = (own.width() > 1 && own.height() > 1).then(|| half(&own));
            let edge = i32::from(all.is_empty());
            let mut drawn = if edge > 0 { edged(&own) } else { own };
            // The card wants blue first
            drawn.pixels_mut().for_each(|pixel| pixel.0.swap(0, 2));
            all.push(Level { own: Arc::new(RenderImage::new([Frame::new(drawn)])), edge });
            match half {
                Some(half) => own = half,
                None => return Self(all.into()),
            }
        }
    }

    /// Lets go of what's larger than it takes to be sharp at this size.
    pub fn at_most(self, side: Pixels) -> Self {
        let large = self.0.iter().skip(1).take_while(|own| own.size().width.min(own.size().height) >= side).count();
        if large == 0 { self } else { Self(self.0[large..].into()) }
    }

    /// Only its shape, in this color.
    pub fn shape(&self, color: Rgba) -> Self {
        let color = [color.b, color.g, color.r].map(|part| (part * 255.).round() as u8);
        let shape = |Level { own, edge }: &Level| {
            let (size, bytes) = (own.size(0), own.as_bytes(0).unwrap_or_default());
            let bytes = bytes.as_chunks::<4>().0.iter().flat_map(|pixel| [color[0], color[1], color[2], pixel[3]]).collect();
            let own = RgbaImage::from_raw(size.width.0 as u32, size.height.0 as u32, bytes).unwrap_or_default();
            Level { own: Arc::new(RenderImage::new([Frame::new(own)])), edge: *edge }
        };
        Self(self.0.iter().map(shape).collect())
    }

    /// As many points as it has pixels.
    pub fn size(&self) -> Size<Pixels> {
        self.0[0].size()
    }

    /// Fills `whole`, as far as that's in `bounds`, whose corners are round by so much. It only begins and ends at whole
    /// pixels of its own, so what moves is better cut off by the box around it.
    pub fn paint(&self, bounds: Bounds<Pixels>, whole: Bounds<Pixels>, round: Corners<Pixels>, window: &mut Window) {
        self.paint_that(bounds, whole, round, false, window);
    }

    /// The same, without its colors if `gray`.
    pub fn paint_that(&self, bounds: Bounds<Pixels>, whole: Bounds<Pixels>, round: Corners<Pixels>, gray: bool, window: &mut Window) {
        let wanted = whole.size.width * window.scale_factor();
        let level = self.0.iter().rfind(|own| own.size().width >= wanted).unwrap_or(&self.0[0]);
        let (own, edge) = (level.size(), level.edge as f32);
        let edge = point(whole.size.width * edge / f32::from(own.width).max(1.), whole.size.height * edge / f32::from(own.height).max(1.));
        let whole = Bounds::from_corners(whole.origin - edge, whole.bottom_right() + edge);
        if let Err(error) = window.paint_image(bounds, whole, round, level.own.clone(), 0, gray) {
            eprintln!("paperboard: a picture can't be drawn: {error:#}");
        }
    }

    /// Fills the box around it, and is cut off where it's too long. The corners are round by so much.
    pub fn cover(self, round: Corners<Pixels>) -> impl Element {
        canvas(|_, _, _| {}, move |bounds, (), window, _| self.paint_cover(bounds, round, window)).size_full()
    }

    /// The same for one that's too tall, of which the top is shown.
    pub fn cover_top(self, round: Corners<Pixels>) -> impl Element {
        let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
            let whole = ObjectFit::Cover.get_bounds(bounds, self.size().map(|side| DevicePixels(f32::from(side) as i32)));
            self.paint(bounds, Bounds::new(point(whole.origin.x, bounds.origin.y), whole.size), round, window);
        };
        canvas(|_, _, _| {}, paint).size_full()
    }

    pub fn paint_cover(&self, bounds: Bounds<Pixels>, round: Corners<Pixels>, window: &mut Window) {
        self.paint(bounds, ObjectFit::Cover.get_bounds(bounds, self.size().map(|side| DevicePixels(f32::from(side) as i32))), round, window);
    }
}

/// With the pixels at its edge around it once more.
fn edged(own: &RgbaImage) -> RgbaImage {
    let (width, height) = (own.width() as usize, own.height() as usize);
    if width == 0 || height == 0 {
        return own.clone();
    }
    let mut all = Vec::with_capacity((width + 2) * (height + 2) * 4);
    for row in 0..height + 2 {
        let row = &own.as_raw()[(row.clamp(1, height) - 1) * width * 4..][..width * 4];
        all.extend(&row[..4]);
        all.extend(row);
        all.extend(&row[row.len() - 4..]);
    }
    RgbaImage::from_raw(own.width() + 2, own.height() + 2, all).unwrap_or_default()
}

/// Every four pixels as one. What can't be seen through counts for more.
fn half(whole: &RgbaImage) -> RgbaImage {
    RgbaImage::from_fn(whole.width() / 2, whole.height() / 2, |x, y| {
        let four = [(0, 0), (1, 0), (0, 1), (1, 1)].map(|(right, down)| whole.get_pixel(x * 2 + right, y * 2 + down).0.map(u32::from));
        let alpha: u32 = four.iter().map(|pixel| pixel[3]).sum();
        let part = |part: usize| (four.iter().map(|pixel| pixel[part] * pixel[3]).sum::<u32>() + alpha / 2).checked_div(alpha).unwrap_or(0) as u8;
        pictures::image::Rgba([part(0), part(1), part(2), ((alpha + 2) / 4) as u8])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edge_is_there_twice() {
        let [a, b, c, d] = [[1; 4], [2; 4], [3; 4], [4; 4]];
        let whole = RgbaImage::from_raw(2, 2, [a, b, c, d].concat()).unwrap();
        assert_eq!(edged(&whole).into_raw(), [[a, a, b, b], [a, a, b, b], [c, c, d, d], [c, c, d, d]].concat().concat());
    }

    #[test]
    fn a_half_has_the_color_of_what_can_be_seen() {
        let whole = RgbaImage::from_raw(3, 2, [[200, 0, 0, 255], [0, 0, 0, 0], [9; 4], [100, 0, 0, 255], [0, 255, 0, 0], [9; 4]].concat()).unwrap();
        assert_eq!(half(&whole).into_raw(), [150, 0, 0, 128]);
    }
}
