//! Photos, drawings and the pages of PDFs as pixels: for the app that shows them, and for panels that
//! make small ones. All of it takes long enough to do away from whatever has to stay quick.
mod about;

use std::{
    io::Cursor,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{Arc, LazyLock},
    time::Duration,
};

pub use about::{About, Kind as Special, Spot, about, in_utc};
use hayro::{
    PixmapSettings, RenderCache, RenderSettings,
    hayro_interpret::InterpreterSettings,
    hayro_syntax::Pdf,
    vello_cpu::{Pixmap, color::palette::css::WHITE},
};
pub use image::{self, RgbaImage};
use image::{
    AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader,
    codecs::{gif::GifDecoder, webp::WebPDecoder},
};
use resvg::{tiny_skia, usvg};

pub type Error = Box<dyn std::error::Error + Send + Sync>;
pub type Result<T> = std::result::Result<T, Error>;

/// How much of one that moves is kept, in bytes. The rest of it isn't shown.
const MOVING: usize = 256 * 1024 * 1024;

/// What a file can be read as.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Photo,
    Drawing,
    Pages,
}

impl Kind {
    pub fn of(name: &str) -> Option<Self> {
        let ending = name.rsplit_once('.')?.1.to_ascii_lowercase();
        match ending.as_str() {
            "svg" => Some(Self::Drawing),
            "pdf" => Some(Self::Pages),
            "jfif" | "apng" | "heic" | "heif" => Some(Self::Photo),
            _ => ImageFormat::from_extension(ending).is_some_and(|format| format.reading_enabled()).then_some(Self::Photo),
        }
    }
}

/// Runs what reads a file that may be anything. When it stumbles over it, that's an error and not the end of
/// the program: `paper::end_on_mistakes` makes an exception for these threads.
fn careful<T: Send>(read: impl FnOnce() -> Result<T> + Send) -> Result<T> {
    static THREADS: LazyLock<rayon::ThreadPool> =
        LazyLock::new(|| rayon::ThreadPoolBuilder::new().thread_name(|_| paper::CAREFUL.into()).build().expect("threads for pictures"));
    catch_unwind(AssertUnwindSafe(|| THREADS.install(read))).unwrap_or_else(|_| Err("it's damaged in a way that nobody thought of".into()))
}

fn is_heic(file: &[u8]) -> bool {
    file.get(4..8) == Some(b"ftyp")
}

/// A photo the way up that the camera held it.
pub fn photo(file: &[u8]) -> Result<DynamicImage> {
    careful(|| if is_heic(file) { heic(file) } else { other(file) })
}

fn heic(file: &[u8]) -> Result<DynamicImage> {
    let own = heic_decoder::decode(file)?;
    let (width, height) = (own.width.try_into()?, own.height.try_into()?);
    let made = if own.alpha.is_some() {
        RgbaImage::from_raw(width, height, own.to_rgba8()?.data).map(DynamicImage::from)
    } else {
        image::RgbImage::from_raw(width, height, own.to_rgb8()?.data).map(DynamicImage::from)
    };
    Ok(made.ok_or("it has no size")?)
}

fn other(file: &[u8]) -> Result<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(file)).with_guessed_format()?.into_decoder()?;
    let turned = reader.orientation()?;
    let mut own = DynamicImage::from_decoder(reader)?;
    own.apply_orientation(turned);
    Ok(own)
}

/// A photo, and when it moves, every picture of it with how long it's shown.
pub fn moving(file: &[u8]) -> Result<Vec<(RgbaImage, Duration)>> {
    if is_heic(file) { still(file) } else { careful(|| frames(file)) }
}

fn frames(file: &[u8]) -> Result<Vec<(RgbaImage, Duration)>> {
    let frames = match image::guess_format(file)? {
        ImageFormat::Gif => GifDecoder::new(Cursor::new(file))?.into_frames(),
        ImageFormat::WebP => {
            let reader = WebPDecoder::new(Cursor::new(file))?;
            if !reader.has_animation() {
                return still(file);
            }
            reader.into_frames()
        }
        _ => return still(file),
    };
    let (mut all, mut sum) = (Vec::new(), 0);
    for frame in frames {
        let frame = frame?;
        let shown = Duration::from(frame.delay());
        let own = frame.into_buffer();
        sum += own.len();
        if sum > MOVING && !all.is_empty() {
            break;
        }
        // Browsers show what asks for no time at all, or hardly any, this long
        all.push((own, if shown < Duration::from_millis(20) { Duration::from_millis(100) } else { shown }));
    }
    if all.is_empty() { still(file) } else { Ok(all) }
}

fn still(file: &[u8]) -> Result<Vec<(RgbaImage, Duration)>> {
    Ok(vec![(photo(file)?.into_rgba8(), Duration::MAX)])
}

/// An SVG, which can be drawn at any size.
pub struct Drawing(usvg::Tree);

impl Drawing {
    pub fn read(file: &[u8]) -> Result<Self> {
        static OPTIONS: LazyLock<usvg::Options> = LazyLock::new(|| {
            let mut options = usvg::Options::default();
            // Nothing but what's in the file itself is drawn
            options.image_href_resolver.resolve_string = Box::new(|_, _| None);
            options.fontdb_mut().load_system_fonts();
            options
        });
        careful(|| Ok(Self(usvg::Tree::from_data(file, &OPTIONS)?)))
    }

    pub fn size(&self) -> (f32, f32) {
        (self.0.size().width(), self.0.size().height())
    }

    pub fn draw(&self, scale: f32) -> Result<RgbaImage> {
        careful(|| self.drawn(scale))
    }

    fn drawn(&self, scale: f32) -> Result<RgbaImage> {
        let side = |length: f32| ((length * scale).round() as u32).max(1);
        let (width, height) = self.size();
        let mut drawn = tiny_skia::Pixmap::new(side(width), side(height)).ok_or("it's too large")?;
        resvg::render(&self.0, tiny_skia::Transform::from_scale(scale, scale), &mut drawn.as_mut());
        let pixels = drawn.pixels().iter().map(|pixel| pixel.demultiply());
        let pixels = pixels.flat_map(|pixel| [pixel.red(), pixel.green(), pixel.blue(), pixel.alpha()]).collect();
        Ok(RgbaImage::from_raw(drawn.width(), drawn.height(), pixels).ok_or("it has no size")?)
    }
}

/// A PDF.
#[derive(Clone)]
pub struct Pages(Arc<Pdf>);

impl Pages {
    pub fn read(file: Vec<u8>) -> Result<Self> {
        careful(|| {
            let own = Pdf::new(file)?;
            if own.pages().is_empty() { Err("it has no pages".into()) } else { Ok(Self(Arc::new(own))) }
        })
    }

    /// How large each page is, in points: 72 to an inch.
    pub fn sizes(&self) -> Vec<(f32, f32)> {
        self.0.pages().iter().map(|page| page.render_dimensions()).collect()
    }

    /// On white paper.
    pub fn draw(&self, page: usize, scale: f32) -> Result<RgbaImage> {
        careful(|| self.drawn(page, scale))
    }

    fn drawn(&self, page: usize, scale: f32) -> Result<RgbaImage> {
        let page = self.0.pages().get(page).ok_or("there's no such page")?;
        let size = PixmapSettings { x_scale: scale, y_scale: scale, bg_color: WHITE };
        let drawn: Pixmap = hayro::render(page, &RenderCache::new(), &InterpreterSettings::default(), &RenderSettings::default(), &size);
        let (width, height) = (drawn.width().into(), drawn.height().into());
        // As the paper is white, nothing is clear and the pixels are what they say
        Ok(RgbaImage::from_raw(width, height, drawn.data_as_u8_slice().to_vec()).ok_or("it has no size")?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn photos_drawings_and_pages_are_read_as_they_look() {
        let red = image::Rgb([200_u8, 0, 0]);
        let mut wide = Cursor::new(Vec::new());
        DynamicImage::from(image::RgbImage::from_pixel(40, 20, red)).write_to(&mut wide, ImageFormat::Png).unwrap();
        assert_eq!(moving(wide.get_ref()).unwrap()[0].0.get_pixel(10, 10).0, [200, 0, 0, 255]);
        let drawing =
            Drawing::read(br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="10" height="10" fill="#00f"/></svg>"##).unwrap();
        let drawn = drawing.draw(10.).unwrap();
        assert_eq!((drawn.dimensions(), drawn.get_pixel(60, 60).0, drawn.get_pixel(60, 150).0[3]), ((100, 200), [0, 0, 255, 255], 0));
        // A page with a green box in its lower half
        let content = "0 1 0 rg 0 0 200 100 re f";
        let objects = [
            "<</Type/Catalog/Pages 2 0 R>>".to_string(),
            "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(),
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R>>".into(),
            format!("<</Length {}>>stream\n{content}\nendstream", content.len()),
        ];
        let objects: String = objects.iter().enumerate().map(|(at, own)| format!("{} 0 obj{own}endobj\n", at + 1)).collect();
        let pages = Pages::read(format!("%PDF-1.4\n{objects}trailer<</Root 1 0 R>>").into()).unwrap();
        assert_eq!(pages.sizes(), [(200., 200.)]);
        let page = pages.draw(0, 1.5).unwrap();
        assert!(page.dimensions() == (300, 300) && page.get_pixel(100, 50).0[0] > 240 && page.get_pixel(100, 250).0[0] < 20);
        assert_eq!(["a.JPG", "b.svg", "c.pdf", "d.mp4", "e"].map(Kind::of), [Some(Kind::Photo), Some(Kind::Drawing), Some(Kind::Pages), None, None]);
    }
}
