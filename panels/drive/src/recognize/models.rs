//! The models that photos are recognized with. They're packages of Paperboard's registry, and only used while
//! there's something to look at.
use std::path::PathBuf;

use paper::{
    PackageState,
    panel::{Packages, Panel},
};
use pictures::{
    Result,
    image::{DynamicImage, RgbImage, imageops::FilterType},
};

use super::{
    DESCRIBED,
    faces::{Face, Finder},
    model::Model,
    numbers,
    reading::Reader,
};

/// Each with the file it holds, and how many bytes that is.
const PACKAGES: [(&str, &str, u64); 7] = [
    ("yunet-face-detector", "model.onnx", 232_589),
    ("sface-face-recognition", "model.onnx", 38_696_353),
    ("yolox-s-object-detector", "model.onnx", 35_858_002),
    ("dinov2-small-pet-recognition", "model.onnx", 89_227_604),
    ("siglip2-base-patch32-256-vision", "vision.onnx", 69_938_403),
    ("siglip2-base-patch32-256-text", "text.onnx", 442_779_433),
    ("siglip2-tokenizer", "tokenizer.model", 4_241_003),
];

/// All of them, in bytes.
pub const SIZE: u64 = {
    let (mut sum, mut at) = (0, 0);
    while at < PACKAGES.len() {
        sum += PACKAGES[at].2;
        at += 1;
    }
    sum
};

/// The picture of a photo that's looked through has a longer side of so many pixels, unless the photo is smaller.
const EDGE: u32 = 1280;
/// The one that says what a photo shows sees a square of this.
const SQUARE: usize = 256;

/// What a photo shows: the numbers to find it by, and everyone in it.
pub struct Seen {
    pub described: Vec<u8>,
    pub faces: Vec<Face>,
}

/// Where the models are from. Tests have others.
pub trait Models: Send + Sync + 'static {
    type Eyes: Eyes;
    fn are_here(&self) -> bool;
    /// `news` hears how many bytes of `SIZE` are here.
    fn get(&self, lang: String, news: impl Fn(u64) + Send + Sync) -> impl Future<Output = Result<()>> + Send;
    /// Deletes them.
    fn let_go(&self) -> impl Future<Output = Result<()>> + Send;
    fn eyes(&self) -> Result<Self::Eyes>;
    fn reader(&self) -> Result<Reader>;
}

pub trait Eyes {
    fn look(&self, photo: DynamicImage) -> Result<Seen>;
}

pub struct Packaged(pub Packages);

fn files() -> Option<[PathBuf; 7]> {
    let all: Option<Vec<_>> = PACKAGES.iter().map(|(name, file, _)| Some(Panel::package(name)?.join("bin").join(file))).collect();
    all?.try_into().ok()
}

fn there() -> Result<[PathBuf; 7]> {
    files().ok_or_else(|| "the models aren't here".into())
}

impl Models for Packaged {
    type Eyes = Opened;

    fn are_here(&self) -> bool {
        files().is_some()
    }

    async fn get(&self, lang: String, news: impl Fn(u64) + Send + Sync) -> Result<()> {
        let mut before = 0;
        for (name, _, size) in PACKAGES {
            news(before);
            let told = |state| {
                if let PackageState::Getting { bytes, .. } = state {
                    news(before + bytes.min(size));
                }
            };
            self.0.get(name, &lang, told).await?;
            before += size;
        }
        Ok(())
    }

    async fn let_go(&self) -> Result<()> {
        for (name, ..) in PACKAGES {
            self.0.let_go(name).await?;
        }
        Ok(())
    }

    fn eyes(&self) -> Result<Opened> {
        let [faces, tell_faces, pets, tell_pets, photos, ..] = there()?;
        Ok(Opened { photos: Model::open(&photos)?, finder: Finder::open([&faces, &tell_faces, &pets, &tell_pets])? })
    }

    fn reader(&self) -> Result<Reader> {
        let [.., words, pieces] = there()?;
        Reader::open(&words, &pieces)
    }
}

/// The models that look at photos.
pub struct Opened {
    photos: Model,
    finder: Finder,
}

impl Eyes for Opened {
    fn look(&self, photo: DynamicImage) -> Result<Seen> {
        let picture = drawn(photo);
        let small = DynamicImage::from(picture.clone()).resize_exact(SQUARE as u32, SQUARE as u32, FilterType::Triangle).into_rgb8();
        let mut colors = vec![0.; 3 * SQUARE * SQUARE];
        for (at, value) in small.as_raw().iter().enumerate() {
            colors[at % 3 * SQUARE * SQUARE + at / 3] = f32::from(*value) / 127.5 - 1.;
        }
        let [said] = self.photos.look("pixel_values", SQUARE, colors, ["pooler_output"])?;
        let described = numbers::kept(&said).unwrap_or_default();
        if described.len() != DESCRIBED {
            return Err("the model that describes photos said something else".into());
        }
        Ok(Seen { described, faces: self.finder.find(&picture)? })
    }
}

/// The picture that's looked at, on white where the photo is clear.
fn drawn(photo: DynamicImage) -> RgbImage {
    let (width, height) = (photo.width(), photo.height());
    let photo = if width.max(height) > EDGE { photo.resize(EDGE, EDGE, FilterType::Triangle) } else { photo };
    if !photo.color().has_alpha() {
        return photo.into_rgb8();
    }
    let photo = photo.into_rgba8();
    let on_white = |own: u8, clear: u8| (f32::from(own) * f32::from(clear) / 255. + 255. - f32::from(clear)) as u8;
    RgbImage::from_fn(photo.width(), photo.height(), |x, y| {
        let [red, green, blue, clear] = photo.get_pixel(x, y).0;
        [red, green, blue].map(|own| on_white(own, clear)).into()
    })
}

#[cfg(test)]
mod tests {
    use pictures::image::RgbaImage;

    use super::*;

    #[test]
    fn a_photo_is_looked_at_small_and_on_white() {
        let size = |width, height| drawn(DynamicImage::from(RgbImage::new(width, height))).dimensions();
        assert_eq!((size(2560, 1000), size(800, 600)), ((1280, 500), (800, 600)));
        let half = drawn(RgbaImage::from_pixel(10, 10, [0, 100, 200, 128].into()).into());
        assert_eq!(half.get_pixel(5, 5).0, [127, 177, 227]);
        assert_eq!(SIZE, 680_973_387);
    }
}
