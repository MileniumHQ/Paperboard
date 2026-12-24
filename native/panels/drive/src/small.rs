//! Small pictures of files, for wherever they're listed. The computer that has the files makes them, so
//! that a folder of photos doesn't have to go anywhere for that, and keeps them.
use std::{
    cmp::Reverse,
    collections::hash_map::DefaultHasher,
    fs::{self, File},
    hash::{Hash, Hasher},
    io::{self, BufReader, Cursor},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::SystemTime,
};

use hayro::{
    PixmapSettings, RenderCache, RenderSettings,
    hayro_interpret::InterpreterSettings,
    hayro_syntax::Pdf,
    vello_cpu::{Pixmap, color::palette::css::WHITE},
};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, RgbaImage, codecs::jpeg::JpegEncoder};
use resvg::{tiny_skia, usvg};
use tokio::{sync::Semaphore, task::spawn_blocking};

use crate::problem::{Problem, Result};

/// Its longer side. It's sharp at the largest size that a file's picture is shown at, on a sharp screen.
const EDGE: u32 = 256;
/// How many are made at once. A photo keeps one core busy for a moment.
const AT_ONCE: usize = 2;
/// One of a larger file isn't worth reading all of that.
const LARGEST: u64 = 50 * 1024 * 1024;
/// How much of them is kept, in bytes.
const KEPT: u64 = 200 * 1024 * 1024;

/// What there's a picture of, by its name.
pub fn has(name: &str, size: u64) -> bool {
    let ending = name.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase()).unwrap_or_default();
    (1..=LARGEST).contains(&size) && matches!(ending.as_str(), "pdf" | "svg") || ImageFormat::from_extension(ending).is_some_and(|format| format.can_read())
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
    pub async fn of(&self, file: PathBuf) -> Result<PathBuf> {
        let about = fs::metadata(&file)?;
        let mut hash = DefaultHasher::new();
        (&file, about.len(), about.modified().unwrap_or(SystemTime::UNIX_EPOCH)).hash(&mut hash);
        let kept = self.folder.join(format!("{:016x}", hash.finish()));
        if kept.exists() {
            return Ok(kept);
        }
        let _own = self.going.acquire().await.expect("it's never closed");
        let to = kept.clone();
        let made = spawn_blocking(move || {
            let part = to.with_extension("part");
            fs::create_dir_all(to.parent().unwrap_or(&to))?;
            fs::write(&part, picture(&file)?)?;
            fs::rename(part, to)?;
            Ok(())
        });
        // What reads a file may stumble over what's wrong with it
        made.await.unwrap_or_else(|error| Err(Problem::new("system").with("error", error)))?;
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
    Problem::new("system").with("error", error)
}

/// What to scale one of this size by.
fn scale(width: f32, height: f32) -> f32 {
    EDGE as f32 / width.max(height).max(1.)
}

/// A JPEG, or a PNG when some of it is clear.
fn picture(file: &Path) -> Result<Vec<u8>> {
    let ending = file.extension().map(|ending| ending.to_ascii_lowercase()).unwrap_or_default();
    let small = match ending.to_str() {
        Some("pdf") => page(fs::read(file)?)?,
        Some("svg") => drawing(&fs::read(file)?)?,
        _ => {
            let mut reader = ImageReader::new(BufReader::new(File::open(file)?)).with_guessed_format()?.into_decoder().map_err(wrong)?;
            let turned = reader.orientation().map_err(wrong)?;
            let whole = DynamicImage::from_decoder(reader).map_err(wrong)?;
            let mut small = if whole.width().max(whole.height()) > EDGE { whole.thumbnail(EDGE, EDGE) } else { whole };
            small.apply_orientation(turned);
            small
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

/// The first page of a PDF.
fn page(file: Vec<u8>) -> Result<DynamicImage> {
    let pdf = Pdf::new(file).map_err(|error| wrong(format!("{error:?}")))?;
    let first = pdf.pages().first().ok_or_else(|| wrong("it has no pages"))?;
    let (width, height) = first.render_dimensions();
    let scale = scale(width, height);
    let size = PixmapSettings { x_scale: scale, y_scale: scale, bg_color: WHITE };
    let drawn: Pixmap = hayro::render(first, &RenderCache::new(), &InterpreterSettings::default(), &RenderSettings::default(), &size);
    let (width, height) = (drawn.width().into(), drawn.height().into());
    // The page is white, so nothing in it is clear
    RgbaImage::from_raw(width, height, drawn.data_as_u8_slice().to_vec()).map(DynamicImage::from).ok_or_else(|| wrong("it has no size"))
}

fn drawing(file: &[u8]) -> Result<DynamicImage> {
    static OPTIONS: LazyLock<usvg::Options> = LazyLock::new(|| {
        let mut options = usvg::Options::default();
        // Nothing but what's in the file itself is drawn
        options.image_href_resolver.resolve_string = Box::new(|_, _| None);
        options.fontdb_mut().load_system_fonts();
        options
    });
    let tree = usvg::Tree::from_data(file, &OPTIONS).map_err(wrong)?;
    let scale = scale(tree.size().width(), tree.size().height());
    let side = |length: f32| ((length * scale).round() as u32).max(1);
    let mut drawn = tiny_skia::Pixmap::new(side(tree.size().width()), side(tree.size().height())).ok_or_else(|| wrong("it has no size"))?;
    resvg::render(&tree, tiny_skia::Transform::from_scale(scale, scale), &mut drawn.as_mut());
    let (width, height) = (drawn.width(), drawn.height());
    let pixels = drawn.pixels().iter().map(|pixel| pixel.demultiply()).flat_map(|pixel| [pixel.red(), pixel.green(), pixel.blue(), pixel.alpha()]).collect();
    RgbaImage::from_raw(width, height, pixels).map(DynamicImage::from).ok_or_else(|| wrong("it has no size"))
}

#[cfg(test)]
mod tests {
    use image::GenericImageView;

    use super::*;

    #[test]
    fn pictures_are_small_and_show_what_the_file_does() {
        let home = tempfile::tempdir().unwrap();
        let read = |name: &str| image::load_from_memory(&picture(&home.path().join(name)).unwrap()).unwrap();
        let red = image::Rgb([200_u8, 0, 0]);
        DynamicImage::from(image::RgbImage::from_pixel(1000, 500, red)).save(home.path().join("wide.png")).unwrap();
        let wide = read("wide.png");
        assert_eq!(wide.dimensions(), (256, 128));
        assert!(wide.get_pixel(100, 60).0[0] > 190);
        fs::write(
            home.path().join("a.svg"),
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="10" height="10" fill="#00f"/></svg>"##,
        )
        .unwrap();
        let drawn = read("a.svg");
        assert_eq!((drawn.dimensions(), drawn.get_pixel(60, 60).0, drawn.get_pixel(60, 200).0[3]), ((128, 256), [0, 0, 255, 255], 0));
        // A page with a green box in its lower half
        let content = "0 1 0 rg 0 0 200 100 re f";
        let objects = [
            "<</Type/Catalog/Pages 2 0 R>>".to_string(),
            "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(),
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R>>".into(),
            format!("<</Length {}>>stream\n{content}\nendstream", content.len()),
        ];
        let objects: String = objects.iter().enumerate().map(|(at, own)| format!("{} 0 obj{own}endobj\n", at + 1)).collect();
        fs::write(home.path().join("b.pdf"), format!("%PDF-1.4\n{objects}trailer<</Root 1 0 R>>")).unwrap();
        let page = read("b.pdf");
        assert_eq!(page.dimensions(), (256, 256));
        assert!(page.get_pixel(100, 50).0[0] > 240 && page.get_pixel(100, 200).0[0] < 20);
    }
}
