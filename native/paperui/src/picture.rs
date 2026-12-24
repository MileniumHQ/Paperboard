//! Pictures from files. The graphics card reads only the four pixels around a point, so one that's
//! drawn much smaller than it is would lose most of itself. Each is therefore kept in halves of
//! halves as well, and drawn from the one that's nearest in size.
use std::sync::Arc;

use gpui::{Bounds, Corners, Element, ObjectFit, Pixels, RenderImage, Rgba, Size, Styled, Window, canvas, px, size};
use pictures::{RgbaImage, image::Frame};

/// The longest side that any graphics card takes.
const MOST: u32 = 8192;

/// The first is as large as the file's.
#[derive(Clone)]
pub struct Picture(Arc<[Arc<RenderImage>]>);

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
            // The card wants blue first
            own.pixels_mut().for_each(|pixel| pixel.0.swap(0, 2));
            all.push(Arc::new(RenderImage::new([Frame::new(own)])));
            match half {
                Some(half) => own = half,
                None => return Self(all.into()),
            }
        }
    }

    /// Lets go of what's larger than it takes to be sharp at this size.
    pub fn at_most(self, side: Pixels) -> Self {
        let large = self.0.iter().skip(1).take_while(|own| px(own.size(0).width.0.min(own.size(0).height.0) as f32) >= side).count();
        if large == 0 { self } else { Self(self.0[large..].into()) }
    }

    /// Only its shape, in this color.
    pub fn shape(&self, color: Rgba) -> Self {
        let color = [color.b, color.g, color.r].map(|part| (part * 255.).round() as u8);
        let shape = |own: &Arc<RenderImage>| {
            let (size, bytes) = (own.size(0), own.as_bytes(0).unwrap_or_default());
            let bytes = bytes.as_chunks::<4>().0.iter().flat_map(|pixel| [color[0], color[1], color[2], pixel[3]]).collect();
            let own = RgbaImage::from_raw(size.width.0 as u32, size.height.0 as u32, bytes).unwrap_or_default();
            Arc::new(RenderImage::new([Frame::new(own)]))
        };
        Self(self.0.iter().map(shape).collect())
    }

    /// As many points as it has pixels.
    pub fn size(&self) -> Size<Pixels> {
        let own = self.0[0].size(0);
        size(px(own.width.0 as f32), px(own.height.0 as f32))
    }

    /// Fills `whole`, as far as that's in `bounds`, whose corners are round by so much.
    pub fn paint(&self, bounds: Bounds<Pixels>, whole: Bounds<Pixels>, round: Corners<Pixels>, window: &mut Window) {
        let wanted = f32::from(whole.size.width) * window.scale_factor();
        let own = self.0.iter().rfind(|own| own.size(0).width.0 as f32 >= wanted).unwrap_or(&self.0[0]);
        if let Err(error) = window.paint_image(bounds, whole, round, own.clone(), 0, false) {
            eprintln!("paperboard: a picture can't be drawn: {error:#}");
        }
    }

    /// Fills the box around it, and is cut off where it's too long. The corners are round by so much.
    pub fn cover(self, round: Corners<Pixels>) -> impl Element {
        canvas(|_, _, _| {}, move |bounds, (), window, _| self.paint_cover(bounds, round, window)).size_full()
    }

    pub fn paint_cover(&self, bounds: Bounds<Pixels>, round: Corners<Pixels>, window: &mut Window) {
        self.paint(bounds, ObjectFit::Cover.get_bounds(bounds, self.0[0].size(0)), round, window);
    }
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
    fn a_half_has_the_color_of_what_can_be_seen() {
        let whole = RgbaImage::from_raw(3, 2, [[200, 0, 0, 255], [0, 0, 0, 0], [9; 4], [100, 0, 0, 255], [0, 255, 0, 0], [9; 4]].concat()).unwrap();
        assert_eq!(half(&whole).into_raw(), [150, 0, 0, 128]);
    }
}
