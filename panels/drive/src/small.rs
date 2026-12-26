//! Small pictures of files, for wherever they're listed. The computer that has the files makes them, so
//! that a folder of photos doesn't have to go anywhere for that, and keeps them.
use std::{
    cmp::Reverse,
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io::{self, Cursor},
    path::{Path, PathBuf},
    sync::Arc,
    time::SystemTime,
};

use pictures::{
    Drawing, Kind, Pages,
    image::{DynamicImage, GenericImageView, ImageFormat, codecs::jpeg::JpegEncoder},
    photo,
};
use tokio::{sync::Semaphore, task::spawn_blocking};

use crate::{
    problem::{Problem, Result},
    recognize::Part,
};

/// Its longer side. It's sharp at the largest size that a file's picture is shown at, on a sharp screen.
const EDGE: u32 = 256;
/// A side of a square. It's sharp at the size that photos are shown at together, on a sharp screen.
const SQUARE: u32 = 400;
/// The longer side of one that's shown in place of the file.
const LARGE: u32 = 2560;
/// A side of the square around a face. As the photo is made smaller, it isn't larger than this.
const FACE: u32 = 200;
/// How much wider it is than the face.
const AROUND: f32 = 1.7;
/// How many are made at once. A photo keeps one core busy for a moment.
const AT_ONCE: usize = 4;
/// One of a larger file isn't worth reading all of that.
const LARGEST: u64 = 50 * 1024 * 1024;
/// How much of them is kept, in bytes.
const KEPT: u64 = 1024 * 1024 * 1024;

/// What there's a picture of, by its name.
pub fn has(name: &str, size: u64) -> bool {
    (1..=LARGEST).contains(&size) && Kind::of(name).is_some()
}

/// Whether browsers can't draw this photo.
pub fn is_rare(name: &str) -> bool {
    let ending = name.rsplit_once('.').map_or("", |own| own.1).to_ascii_lowercase();
    Kind::of(name) == Some(Kind::Photo) && !["jpg", "jpeg", "jfif", "png", "apng", "gif", "webp", "avif", "bmp", "ico"].contains(&ending.as_str())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    Whole,
    /// All of it, as large as it's any use on a screen.
    Large,
    /// Its middle.
    Square,
    /// A face in it, by its number, with some of what's around that. A photo that's changed has other faces.
    Face(u8, Part),
}

/// The small pictures that were made, in a folder of Drive's data.
#[derive(Clone)]
pub struct Small {
    folder: PathBuf,
    going: Arc<Semaphore>,
}

impl Small {
    pub fn new(folder: PathBuf) -> Self {
        let own = folder.clone();
        spawn_blocking(move || {
            if let Err(error) = tidy(&own) {
                eprintln!("the old pictures in {} can't be let go: {error}", own.display());
            }
        });
        Self { folder, going: Arc::new(Semaphore::new(AT_ONCE)) }
    }

    /// Where the picture of this file is, as the file is now.
    pub async fn of(&self, file: PathBuf, shape: Shape) -> Result<PathBuf> {
        let about = fs::metadata(&file)?;
        let mut hash = DefaultHasher::new();
        let which = match shape {
            Shape::Whole => 0,
            Shape::Large => 1,
            Shape::Square => 2,
            Shape::Face(face, _) => 3 + u16::from(face),
        };
        (&file, which, about.len(), about.modified().unwrap_or(SystemTime::UNIX_EPOCH)).hash(&mut hash);
        let kept = self.folder.join(format!("{:016x}", hash.finish()));
        if kept.exists() {
            return Ok(kept);
        }
        let _own = self.going.acquire().await.expect("it's never closed");
        let to = kept.clone();
        let made = spawn_blocking(move || {
            let part = to.with_extension("part");
            fs::create_dir_all(to.parent().unwrap_or(&to))?;
            fs::write(&part, picture(&file, shape)?)?;
            fs::rename(part, to)?;
            Ok(())
        });
        // What reads a file may stumble over what's wrong with it
        made.await.unwrap_or_else(|error| Err(Problem::system(error)))?;
        Ok(kept)
    }
}

/// Lets go of the oldest once there are too many.
fn tidy(folder: &Path) -> io::Result<()> {
    if !folder.exists() {
        return Ok(());
    }
    let mut all = Vec::new();
    for entry in fs::read_dir(folder)? {
        let (path, about) = (entry.as_ref().map(|entry| entry.path()), entry.as_ref().map(|entry| entry.metadata()));
        if let (Ok(path), Ok(Ok(about))) = (path, about) {
            all.push((about.modified()?, about.len(), path));
        }
    }
    all.sort_by_key(|own| Reverse(own.0));
    let mut sum = 0;
    for (_, length, path) in all {
        sum += length;
        if sum > KEPT {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn wrong(error: impl std::fmt::Display) -> Problem {
    Problem::system(error)
}

/// What to scale one of this size by.
fn scale((width, height): (f32, f32)) -> f32 {
    EDGE as f32 / width.max(height).max(1.)
}

/// A JPEG, or a PNG when some of it is clear.
fn picture(file: &Path, shape: Shape) -> Result<Vec<u8>> {
    let read = fs::read(file)?;
    let small = match Kind::of(&file.to_string_lossy()) {
        Some(Kind::Pages) => {
            let pages = Pages::read(read).map_err(wrong)?;
            pages.draw(0, scale(pages.sizes()[0])).map_err(wrong)?.into()
        }
        Some(Kind::Drawing) => {
            let drawing = Drawing::read(&read).map_err(wrong)?;
            drawing.draw(scale(drawing.size())).map_err(wrong)?.into()
        }
        _ if shape == Shape::Square => square(&photo(&read).map_err(wrong)?),
        _ if let Shape::Face(_, part) = shape => around(&photo(&read).map_err(wrong)?, part),
        _ => {
            let (whole, edge) = (photo(&read).map_err(wrong)?, if shape == Shape::Large { LARGE } else { EDGE });
            if whole.width().max(whole.height()) > edge { whole.thumbnail(edge, edge) } else { whole }
        }
    };
    let mut made = Vec::new();
    let has_clear = small.color().has_alpha() && small.to_rgba8().pixels().any(|pixel| pixel.0[3] < u8::MAX);
    if has_clear {
        small.write_to(&mut Cursor::new(&mut made), ImageFormat::Png).map_err(wrong)?;
    } else {
        JpegEncoder::new_with_quality(&mut made, 85).encode_image(&small.to_rgb8()).map_err(wrong)?;
    }
    Ok(made)
}

/// The middle of it. A small one doesn't get larger.
fn square(whole: &DynamicImage) -> DynamicImage {
    let (width, height) = whole.dimensions();
    let side = width.min(height);
    let middle = whole.crop_imm((width - side) / 2, (height - side) / 2, side, side);
    if side > SQUARE { middle.thumbnail_exact(SQUARE, SQUARE) } else { middle }
}

/// The square around a part of it, moved to be inside.
fn around(whole: &DynamicImage, part: Part) -> DynamicImage {
    let (width, height) = whole.dimensions();
    let long = (part.width * width as f32).max(part.height * height as f32) * AROUND;
    let side = (long.round() as u32).clamp(1, width.min(height));
    let from = |begin: f32, length: f32, all: u32| ((((begin + length / 2.) * all as f32) - side as f32 / 2.).max(0.) as u32).min(all - side);
    let own = whole.crop_imm(from(part.left, part.width, width), from(part.top, part.height, height), side, side);
    if side > FACE { own.thumbnail_exact(FACE, FACE) } else { own }
}

#[cfg(test)]
mod tests {
    use pictures::image;

    use super::*;

    #[test]
    fn pictures_are_small_and_show_what_the_file_does() {
        let home = tempfile::tempdir().unwrap();
        let read = |name: &str, shape: Shape| image::load_from_memory(&picture(&home.path().join(name), shape).unwrap()).unwrap();
        DynamicImage::from(image::RgbImage::from_pixel(1000, 500, image::Rgb([200_u8, 0, 0]))).save(home.path().join("wide.png")).unwrap();
        let wide = read("wide.png", Shape::Whole);
        assert_eq!(wide.dimensions(), (256, 128));
        assert!(wide.get_pixel(100, 60).0[0] > 190);
        assert_eq!(read("wide.png", Shape::Square).dimensions(), (400, 400));
        let large = read("wide.png", Shape::Large);
        assert_eq!((large.dimensions(), ["a.HEIC", "a.jpg", "a.txt"].map(is_rare)), ((1000, 500), [true, false, false]));
        // A face near the corner
        let mut whole = image::RgbImage::new(1000, 800);
        (0..200_u32 * 200).for_each(|at| whole.put_pixel(780 + at % 200, 580 + at / 200, image::Rgb([0, 250, 0])));
        whole.save(home.path().join("who.png")).unwrap();
        let face = read("who.png", Shape::Face(0, Part { left: 0.78, top: 0.725, width: 0.2, height: 0.25 }));
        assert_eq!((face.dimensions(), face.get_pixel(20, 20).0[1] < 20, face.get_pixel(130, 130).0[1] > 230), ((200, 200), true, true));
        let drawing = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="10" height="10" fill="#00f"/></svg>"##;
        fs::write(home.path().join("a.svg"), drawing).unwrap();
        let drawn = read("a.svg", Shape::Whole);
        assert_eq!((drawn.dimensions(), drawn.get_pixel(60, 60).0, drawn.get_pixel(60, 200).0[3]), ((128, 256), [0, 0, 255, 255], 0));
    }
}
