//! What a photo's file says of itself: how large it is, when, where and with what it was taken. Only the
//! parts that say so are read, so that thousands are looked through in seconds.
//!
//! A time is what the clock showed where the photo was taken, kept as if that were UTC. A photo from a trip
//! stays on its day, wherever it's looked at.
use std::io::{BufRead, Cursor, Read, Seek};

use exif::{DateTime, Exif, In, Reader, Tag, Value};
use image::ImageReader;
use jiff::{civil::DateTime as Clock, tz::TimeZone};
use serde::{Deserialize, Serialize};

use crate::careful;

/// The notes of a JPEG or PNG come before its pixels, and don't take more than this. Looking for them any
/// further would read all of a file that has none.
const NOTES: u64 = 256 * 1024;
/// How iPhones say what they made, in `CustomRendered`.
const PANORAMA: u32 = 6;
const PORTRAITS: [u32; 2] = [7, 8];

/// What a photo is, besides an ordinary one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Screenshot,
    Selfie,
    Portrait,
    Panorama,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Spot {
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct About {
    /// In pixels, the way up that it's looked at.
    pub width: u32,
    pub height: u32,
    /// How its pixels are turned in the file, the way EXIF numbers it. 1 is upright.
    pub turned: u32,
    /// Milliseconds since 1970.
    pub taken: Option<i64>,
    pub spot: Option<Spot>,
    pub camera: Option<String>,
    pub kinds: Vec<Kind>,
}

/// `None` for a file that isn't a photo.
pub fn about(file: &mut (impl BufRead + Seek + Send)) -> Option<About> {
    // quiet: one that's damaged isn't a photo either
    careful(|| Ok(read(file)?)).ok()
}

fn read(file: &mut (impl BufRead + Seek)) -> Result<About, Box<dyn std::error::Error + Send + Sync>> {
    let mut start = Vec::new();
    file.by_ref().take(12).read_to_end(&mut start)?;
    file.rewind()?;
    let mut reader = Reader::new();
    // Some cameras write one part wrong, and the rest right
    reader.continue_on_error(true);
    let notes = if start.starts_with(b"\xff\xd8") || start.starts_with(b"\x89PNG") {
        let mut first = Vec::new();
        file.by_ref().take(NOTES).read_to_end(&mut first)?;
        reader.read_from_container(&mut Cursor::new(first))
    } else {
        reader.read_from_container(file)
    };
    // quiet: many have none
    let notes = notes.or_else(|error| error.distill_partial_result(|_| ())).ok();
    file.rewind()?;
    let (width, height) = match imagesize::reader_size(&mut *file) {
        Ok(size) => (size.width.try_into()?, size.height.try_into()?),
        // It's quick, but doesn't know everything that's allowed in a JPEG
        Err(_) => {
            file.rewind()?;
            ImageReader::new(file).with_guessed_format()?.into_dimensions()?
        }
    };
    let mut own = About { width, height, turned: 1, ..Default::default() };
    if own.width == 0 || own.height == 0 {
        return Err("it has no size".into());
    }
    let Some(notes) = notes else { return Ok(own) };
    // A HEIC says itself how it's turned, and what its notes say of that is only a copy
    if start.get(4..8) != Some(b"ftyp") {
        own.turned = number(&notes, Tag::Orientation).filter(|own| (1..=8).contains(own)).unwrap_or(1);
        if own.turned >= 5 {
            (own.width, own.height) = (own.height, own.width);
        }
    }
    own.taken = [Tag::DateTimeOriginal, Tag::DateTimeDigitized].into_iter().find_map(|tag| clock(&text(&notes, tag)));
    own.spot = spot(&notes);
    own.camera = camera(&text(&notes, Tag::Make), &text(&notes, Tag::Model));
    own.kinds = kinds(&notes);
    Ok(own)
}

fn value(notes: &Exif, tag: Tag) -> Option<&Value> {
    notes.get_field(tag, In::PRIMARY).map(|field| &field.value)
}

fn number(notes: &Exif, tag: Tag) -> Option<u32> {
    value(notes, tag)?.get_uint(0)
}

fn text(notes: &Exif, tag: Tag) -> String {
    match value(notes, tag) {
        Some(Value::Ascii(all)) => all.first().map(|text| String::from_utf8_lossy(text).trim().to_string()).unwrap_or_default(),
        _ => String::new(),
    }
}

fn clock(text: &str) -> Option<i64> {
    // quiet: a camera whose clock was never set writes zeros
    let own = DateTime::from_ascii(text.as_bytes()).ok()?;
    let part = |part: u8| i8::try_from(part).ok();
    in_utc(Clock::new(own.year.try_into().ok()?, part(own.month)?, part(own.day)?, part(own.hour)?, part(own.minute)?, part(own.second)?, 0).ok()?)
}

/// A time on a clock, in milliseconds since 1970. `None` when there were no photos then.
pub fn in_utc(clock: Clock) -> Option<i64> {
    (clock.year() >= 1826).then(|| clock.to_zoned(TimeZone::UTC).ok().map(|own| own.timestamp().as_millisecond())).flatten()
}

fn spot(notes: &Exif) -> Option<Spot> {
    let degrees = |tag, side, back: &str| {
        let Value::Rational(parts) = value(notes, tag)? else { return None };
        let [degrees, minutes, seconds] = parts.first_chunk()?.map(|part| part.to_f64());
        let side = text(notes, side);
        let sum = degrees + minutes / 60. + seconds / 3600.;
        (!side.is_empty()).then_some(if side == back { -sum } else { sum })
    };
    let latitude = degrees(Tag::GPSLatitude, Tag::GPSLatitudeRef, "S")?;
    let longitude = degrees(Tag::GPSLongitude, Tag::GPSLongitudeRef, "W")?;
    // One that didn't know where it was writes zeros, or what isn't a number
    let is_one = latitude.abs() <= 90. && longitude.abs() <= 180. && (latitude, longitude) != (0., 0.);
    is_one.then_some(Spot { latitude, longitude })
}

/// With its maker's name once, and Apple's not at all: "iPhone 15 Pro", "Canon EOS R5", "samsung SM-S918B".
fn camera(make: &str, model: &str) -> Option<String> {
    let maker = make.split(' ').next().unwrap_or_default();
    let is_named = maker.is_empty() || maker == "Apple" || model.to_lowercase().starts_with(&maker.to_lowercase());
    (!model.is_empty()).then(|| if is_named { model.into() } else { format!("{maker} {model}") })
}

fn kinds(notes: &Exif) -> Vec<Kind> {
    let mut all = Vec::new();
    // After eight bytes that name the letters it's in
    if let Some(Value::Undefined(comment, _)) = value(notes, Tag::UserComment)
        && comment.get(8..).is_some_and(|own| own.starts_with(b"Screenshot"))
    {
        all.push(Kind::Screenshot);
    }
    if text(notes, Tag::LensModel).split(|own: char| !own.is_alphanumeric()).any(|word| word.eq_ignore_ascii_case("front")) {
        all.push(Kind::Selfie);
    }
    match number(notes, Tag::CustomRendered) {
        Some(PANORAMA) => all.push(Kind::Panorama),
        Some(how) if PORTRAITS.contains(&how) => all.push(Kind::Portrait),
        _ => {}
    }
    all
}

#[cfg(test)]
mod tests {
    use exif::{Field, Rational, experimental::Writer};
    use image::{DynamicImage, ImageFormat};

    use super::*;
    use crate::photo;

    /// 128×64, red on the left and blue on the right, with a time. v0.5's tests have it too.
    const HEIC: &[u8] = include_bytes!("../tests/two.heic");

    fn notes(fields: Vec<(Tag, Value)>) -> Vec<u8> {
        let fields: Vec<_> = fields.into_iter().map(|(tag, value)| Field { tag, ifd_num: In::PRIMARY, value }).collect();
        let (mut writer, mut made) = (Writer::new(), Cursor::new(Vec::new()));
        fields.iter().for_each(|field| writer.push_field(field));
        writer.write(&mut made, false).unwrap();
        made.into_inner()
    }

    fn jpeg(notes: &[u8]) -> Vec<u8> {
        let mut plain = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(64, 32).write_to(&mut plain, ImageFormat::Jpeg).unwrap();
        let (start, rest) = plain.get_ref().split_at(2);
        let length = (notes.len() as u16 + 8).to_be_bytes();
        [start, b"\xff\xe1", &length, b"Exif\0\0", notes, rest].concat()
    }

    fn said(text: &str) -> Value {
        Value::Ascii(vec![text.into()])
    }

    fn degrees(parts: [u32; 3]) -> Value {
        Value::Rational(parts.map(|num| Rational { num, denom: 1 }).into())
    }

    #[test]
    fn a_photo_says_when_where_and_with_what_it_was_taken() {
        let time = 1_721_412_295_000;
        let file = jpeg(&notes(vec![
            (Tag::Make, said("samsung")),
            (Tag::Model, said("SM-S918B")),
            (Tag::Orientation, Value::Short(vec![6])),
            (Tag::DateTimeOriginal, said("2024:07:19 18:04:55")),
            (Tag::CustomRendered, Value::Short(vec![7])),
            (Tag::LensModel, said("iPhone 15 front camera")),
            (Tag::GPSLatitudeRef, said("N")),
            (Tag::GPSLatitude, degrees([45, 30, 0])),
            (Tag::GPSLongitudeRef, said("W")),
            (Tag::GPSLongitude, degrees([73, 30, 36])),
        ]));
        let own = about(&mut Cursor::new(&file)).unwrap();
        let expected = About {
            width: 32,
            height: 64,
            turned: 6,
            taken: Some(time),
            spot: Some(Spot { latitude: 45.5, longitude: -73.51 }),
            camera: Some("samsung SM-S918B".into()),
            kinds: vec![Kind::Selfie, Kind::Portrait],
        };
        assert_eq!(own, expected);
        // A clock that was never set, and a phone that doesn't know where it is
        let file = jpeg(&notes(vec![
            (Tag::DateTimeOriginal, said("0000:00:00 00:00:00")),
            (Tag::GPSLatitudeRef, said("N")),
            (Tag::GPSLatitude, degrees([0; 3])),
            (Tag::GPSLongitudeRef, said("E")),
            (Tag::GPSLongitude, degrees([0; 3])),
        ]));
        assert_eq!(about(&mut Cursor::new(&file)), Some(About { width: 64, height: 32, turned: 1, ..Default::default() }));
        let own = about(&mut Cursor::new(HEIC)).unwrap();
        assert_eq!((own.width, own.height, own.taken), (128, 64, Some(time)));
        assert_eq!(about(&mut Cursor::new(b"not a photo at all")), None);
    }

    #[test]
    fn an_iphones_photo_is_read() {
        let own = photo(HEIC).unwrap().into_rgb8();
        assert_eq!(own.dimensions(), (128, 64));
        let (left, right) = (own.get_pixel(10, 30).0, own.get_pixel(110, 30).0);
        assert!(left[0] > 200 && left[2] < 60 && right[2] > 200 && right[0] < 60, "{left:?} {right:?}");
        // One that's cut short doesn't end anything
        for length in 0..HEIC.len() {
            let _ = (photo(&HEIC[..length]).is_err(), about(&mut Cursor::new(&HEIC[..length])));
        }
    }
}
