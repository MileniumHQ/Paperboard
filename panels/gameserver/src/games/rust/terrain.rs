//! The world of a server, which it makes from a size and a seed. All of it, and a picture that the server draws, is in
//! files that begin with those two.
use std::{fs, io::Cursor, path::Path};

use anyhow::{Context, Result, bail, ensure};
use image::{DynamicImage, ImageFormat};
use serde_json::Value;

use super::{IDENTITY, SERVER, options, rcon};
use crate::{
    WORDS,
    games::{Terrain, release::FOLDER},
    list::Saved,
    words::Ground,
    world_files::new_trash,
};

/// What it says when it drew it, before the file that's in, or when it didn't.
pub const DRAWN: &str = "Saved map render to:";
pub const NOT_DRAWN: &str = "Failed to render";
/// How much sea it draws on each side, in dots, however large the world is.
const SEA: u32 = 500;
/// How wide the picture is without that.
const WIDE: f64 = 1024.;

/// What's of one world: that itself, where players were and what they had, how they died, and what they drew.
const OF_WORLD: [&str; 4] = ["proceduralmap.", "player.states.", "player.deaths.", "sv.files."];
/// What players learned to make.
const LEARNED: &str = "player.blueprints.";

pub struct Rust;

fn picture(size: u32, seed: &str) -> String {
    format!("{SERVER}/{IDENTITY}/proceduralmap.{size}.{seed}.png")
}

fn size(saved: &Saved) -> u32 {
    options::value(&saved.settings, options::SIZE).as_f64().unwrap_or_default() as u32
}

fn names(folder: &Path) -> Result<Vec<String>> {
    let folder = folder.join(SERVER).join(IDENTITY);
    match fs::read_dir(&folder) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        all => all?.map(|own| Ok(own?.file_name().to_string_lossy().into_owned())).collect(),
    }
}

/// Keeps the picture that it drew as this answer says, without the sea around the world.
pub fn keep(folder: &Path, answer: &str, lang: &str) -> Result<()> {
    let say = |words: &str, values: &[(&str, &dyn std::fmt::Display)]| WORDS.get(lang, &format!("rust.map.{words}"), values);
    let Some(path) = answer.lines().find_map(|own| own.strip_prefix(DRAWN)).map(|own| Path::new(own.trim())) else {
        bail!(say("notDrawn", &[("reply", &answer.trim())]));
    };
    let file = path.file_name().and_then(|own| own.to_str()).unwrap_or_default();
    // Someone may have set another size or seed by now, for the next world
    let of = file.strip_prefix("map_").and_then(|own| own.strip_suffix(".png")?.split_once('_'));
    let of = of.and_then(|(size, seed)| Some((size.parse::<u32>().ok()?, seed))).filter(|(_, seed)| seed.bytes().all(|own| own.is_ascii_digit()));
    let install = folder.join(FOLDER);
    let is_there = path.parent().is_some_and(|own| own.canonicalize().ok() == install.canonicalize().ok());
    let Some((size, seed)) = of.filter(|_| is_there) else { bail!(say("elsewhere", &[("path", &path.display())])) };
    let drawn = install.join(file);
    let made = fs::read(&drawn).map_err(Into::into).and_then(|own| world_of(&own, lang));
    fs::remove_file(&drawn)?;
    Ok(fs::write(folder.join(picture(size, seed)), made?)?)
}

fn world_of(drawn: &[u8], lang: &str) -> Result<Vec<u8>> {
    let whole = image::load_from_memory_with_format(drawn, ImageFormat::Png);
    let whole = whole.map_err(|error| anyhow::anyhow!(WORDS.get(lang, "rust.map.notPng", &[("error", &error)])))?;
    let (width, height) = (whole.width(), whole.height());
    ensure!(width == height && width > SEA * 2, WORDS.get(lang, "rust.map.badSize", &[("width", &width), ("height", &height)]));
    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(whole.crop_imm(SEA, SEA, width - SEA * 2, height - SEA * 2).to_rgb8()).write_to(&mut out, ImageFormat::Png)?;
    Ok(out.into_inner())
}

/// Any from which it makes one.
pub fn seed() -> Result<Value> {
    let mut chance = [0; 4];
    getrandom::fill(&mut chance).map_err(|error| anyhow::Error::msg(error.to_string()))?;
    Ok((u32::from_le_bytes(chance) % i32::MAX as u32).max(1).into())
}

impl Terrain for Rust {
    fn words(&self) -> &'static str {
        "rust.map"
    }

    fn read(&self, saved: &Saved, folder: &Path) -> Result<Ground> {
        let (size, seed) = (size(saved), options::value(&saved.settings, options::SEED).to_string());
        let made = names(folder)?.iter().any(|own| own.starts_with(&format!("proceduralmap.{size}.{seed}.")));
        let picture = picture(size, &seed);
        let is_there = folder.join(&picture).is_file();
        Ok(Ground { size, seed, made, picture: is_there.then_some(picture) })
    }

    fn draw(&self, saved: &Saved) -> String {
        format!("{} {:.4}", rcon::DRAW, WIDE / f64::from(size(saved).max(1)))
    }

    fn wipe(&self, saved: &mut Saved, folder: &Path, learned: bool) -> Result<bool> {
        let new = seed()?;
        let goes = |own: &String| OF_WORLD.iter().any(|start| own.starts_with(start)) || learned && own.starts_with(LEARNED);
        let gone: Vec<String> = names(folder)?.into_iter().filter(goes).collect();
        if !gone.is_empty() {
            let own = Path::new(SERVER).join(IDENTITY);
            let trash = new_trash(folder).join(&own);
            fs::create_dir_all(&trash)?;
            for file in &gone {
                fs::rename(folder.join(&own).join(file), trash.join(file)).with_context(|| file.clone())?;
            }
        }
        saved.settings.insert(options::SEED.into(), new);
        Ok(gone.iter().any(|own| own.starts_with(OF_WORLD[0])))
    }
}

#[cfg(test)]
mod tests {
    use image::{GenericImageView, Rgba, RgbaImage};

    use super::*;

    #[test]
    fn the_sea_is_cut_off_and_only_its_own_picture_is_kept() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path();
        fs::create_dir_all(folder.join(SERVER).join(IDENTITY)).unwrap();
        fs::create_dir_all(folder.join(FOLDER)).unwrap();
        let drawn = |size: u32| {
            let own =
                RgbaImage::from_fn(size, size, |x, y| if x.min(y) >= SEA && x.max(y) < size - SEA { Rgba([9, 200, 9, 255]) } else { Rgba([0, 0, 255, 255]) });
            let at = folder.join(FOLDER).join("map_3000_77.png");
            own.save(&at).unwrap();
            format!("{DRAWN} {}", at.display())
        };
        keep(folder, &drawn(1004), "en").unwrap();
        let kept = image::open(folder.join(picture(3000, "77"))).unwrap();
        assert_eq!(kept.dimensions(), (4, 4));
        assert!(kept.pixels().all(|(_, _, own)| own == Rgba([9, 200, 9, 255])));
        assert!(!folder.join(FOLDER).join("map_3000_77.png").exists());

        assert!(keep(folder, &drawn(900), "en").is_err());
        fs::write(folder.join("map_1_1.png"), "mine").unwrap();
        for bad in [format!("{DRAWN} {}", folder.join("map_1_1.png").display()), format!("{DRAWN} ../server/x.png"), "Failed to render".into()] {
            assert!(keep(folder, &bad, "en").is_err(), "{bad}");
        }
        assert!(folder.join("map_1_1.png").exists());
    }
}
