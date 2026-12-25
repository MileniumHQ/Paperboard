//! What a photo's name and folder say of it. Many apps strip what the file itself says.
use jiff::civil::{Date, DateTime, Time};
use pictures::{About, Special, in_utc};
use unicode_normalization::UnicodeNormalization;

/// What systems call a screenshot, in Paperboard's languages.
const SCREENSHOTS: [&str; 10] = [
    "screenshot",
    "screenshots",
    "screen shot",
    "screen shots",
    "capture d'écran",
    "captures d'écran",
    "capture d’écran",
    "captures d’écran",
    "captura de pantalla",
    "capturas de pantalla",
];
/// One that's this many times as long as it's high was put together from several.
const PANORAMA: f64 = 2.4;

/// The photos that Drive knows, by their ending.
pub fn is_photo(name: &str) -> bool {
    let ending = name.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase());
    ending.is_some_and(|own| ["jpg", "jpeg", "jfif", "png", "webp", "heic", "heif"].contains(&own.as_str()))
}

struct Rest<'a>(&'a [u8]);

impl Rest<'_> {
    fn number(&mut self, digits: usize) -> Option<i16> {
        let (own, rest) = self.0.split_at_checked(digits)?;
        let own = own.iter().all(u8::is_ascii_digit).then(|| own.iter().fold(0, |sum, digit| sum * 10 + i16::from(digit - b'0')))?;
        self.0 = rest;
        Some(own)
    }

    fn any(&mut self, of: &[u8]) -> Option<u8> {
        let own = *self.0.first().filter(|own| of.contains(own))?;
        self.0 = &self.0[1..];
        Some(own)
    }

    fn ends(&self) -> bool {
        !self.0.first().is_some_and(u8::is_ascii_digit)
    }
}

/// The time in a name, as phones and screenshots write it: `IMG_20240719_180455.jpg`, `PXL_20240719_180455123.jpg`
/// with milliseconds, `Screenshot 2024-07-19 at 18.04.55.png`, `IMG-20240719-WA0003.jpg` with only the day.
pub fn time_in(name: &str) -> Option<i64> {
    let name = name.as_bytes();
    let begins = (0..name.len()).filter(|at| name[*at].is_ascii_digit() && (*at == 0 || !name[at - 1].is_ascii_digit()));
    begins.into_iter().find_map(|at| {
        let mut rest = Rest(&name[at..]);
        let year = rest.number(4).filter(|year| (1900..2100).contains(year))?;
        let between = rest.any(b"-_.");
        let month = rest.number(2)?;
        if rest.any(b"-_.") != between {
            return None;
        }
        let day = rest.number(2)?;
        let is_day = rest.ends();
        let time = clock(rest);
        if time.is_none() && !is_day {
            return None;
        }
        let date = Date::new(year, month as i8, day as i8).ok()?;
        in_utc(DateTime::from_parts(date, time.unwrap_or_default()))
    })
}

fn clock(mut rest: Rest) -> Option<Time> {
    if let Some(after) = rest.0.strip_prefix(b" at ") {
        rest.0 = after;
    } else {
        rest.any(b"-_ T")?;
    }
    let mut part = |last: bool| {
        let own = rest.number(2);
        if !last {
            rest.any(b"-_.:");
        }
        own
    };
    let (hour, minute, second) = (part(false)?, part(false)?, part(true)?);
    if !rest.ends() {
        rest.number(3).filter(|_| rest.ends())?;
    }
    Time::new(hour as i8, minute as i8, second as i8, 0).ok()
}

/// Whether `word` is in there with nothing of the word after it.
fn has(name: &str, word: &str) -> bool {
    name.match_indices(word).any(|(at, _)| !name[at + word.len()..].starts_with(|next: char| next.is_alphanumeric() || next == '_'))
}

/// What a photo is besides an ordinary one, by what its file says, its name and folder, and its shape.
pub fn kinds(path: &str, about: &About) -> Vec<Special> {
    let is_named = path.nfc().collect::<String>().to_lowercase().split('/').any(|part| {
        let mut words = SCREENSHOTS.iter().filter_map(|own| part.strip_prefix(own));
        words.any(|rest| rest.is_empty() || rest.starts_with(|next: char| next.is_whitespace() || "_(.-".contains(next)))
    });
    // A long one isn't a panorama
    if is_named || about.kinds.contains(&Special::Screenshot) {
        return vec![Special::Screenshot];
    }
    let name = path.rsplit('/').next().unwrap_or_default();
    let (width, height) = (f64::from(about.width), f64::from(about.height));
    let mut all = about.kinds.clone();
    if name.starts_with("PANO_") || has(name, ".PANO") || (width / height).max(height / width) >= PANORAMA {
        all.push(Special::Panorama);
    }
    if has(name, ".PORTRAIT") || has(name, "_PORTRAIT") {
        all.push(Special::Portrait);
    }
    all.sort();
    all.dedup();
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_say_when_a_photo_was_taken() {
        let (time, day) = (Some(1_721_412_295_000), Some(1_721_347_200_000));
        for (name, taken) in [
            ("IMG_20240719_180455.jpg", time),
            ("PXL_20240719_180455123.jpg", time),
            ("Screenshot 2024-07-19 at 18.04.55.png", time),
            ("IMG-20240719-WA0003.jpg", day),
            ("20240719_996100.jpg", day),
            ("IMG_0412.jpg", None),
            ("20241399.jpg", None),
            ("invoice 1202407191.jpg", None),
        ] {
            assert_eq!(time_in(name), taken, "{name}");
        }
    }

    #[test]
    fn names_say_what_a_photo_is() {
        let of = |path: &str, width, height| kinds(path, &About { width, height, ..Default::default() });
        let of_name = |path: &str| of(path, 4000, 3000);
        for name in ["Pictures/Screenshots/one.png", "Capture d’écran 2024-07-19 à 18.04.55.png", "Captura de pantalla (3).png"] {
            assert_eq!(of_name(name), [Special::Screenshot], "{name}");
        }
        assert_eq!(of("Screenshot_20240719-180455.png", 1080, 9000), [Special::Screenshot]);
        assert_eq!(of_name("screenshotting tips.jpg"), []);
        assert_eq!(of_name("PXL_20240719_180455123.PORTRAIT.jpg"), [Special::Portrait]);
        assert_eq!(of_name("PXL_20240719_180455123.PANO.jpg"), [Special::Panorama]);
        assert_eq!((of("a.jpg", 9000, 2500), of("a.jpg", 3840, 1620)), (vec![Special::Panorama], vec![]));
    }
}
