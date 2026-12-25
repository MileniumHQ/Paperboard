//! A world from above: a picture for each of its region files, with a pixel for each block. Those have had what
//! it takes since 1.18: the names of the blocks, and how high the topmost of each column is.
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Cursor, Read},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, anyhow, bail};
use flate2::read::{GzDecoder, ZlibDecoder};
use image::{
    ExtendedColorType, ImageEncoder,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};

use super::nbt;
use crate::{WORDS, games::Maps, words::Land};

/// How many blocks a chunk is wide, how many chunks a region is, and so how many blocks that is.
const CHUNK: usize = 16;
const CHUNKS: usize = 32;
const SIDE: usize = CHUNK * CHUNKS;
/// A region file is a few megabytes. One that's much larger isn't one, and neither is a chunk that is once it's unpacked.
const LARGEST: u64 = 64 << 20;
const LARGEST_CHUNK: u64 = 16 << 20;
/// A world with more of them is too large for this.
const MOST: usize = 8192;
/// How far below what a chunk says is on top the ground is looked for. The top of the Nether is its ceiling.
const DEEPEST: i32 = 160;
/// The parts of a world, where the files of each can be, with `{}` for the world's name, and how low it goes when a
/// chunk doesn't say so.
const LANDS: [(&str, [&str; 3], i32); 3] = [
    ("overworld", ["{}", "{}/dimensions/minecraft/overworld", "{}"], -64),
    ("the_nether", ["{}/DIM-1", "{}/dimensions/minecraft/the_nether", "{}_nether/DIM-1"], 0),
    ("the_end", ["{}/DIM1", "{}/dimensions/minecraft/the_end", "{}_the_end/DIM1"], 0),
];

pub struct Minecraft;

type Color = [u8; 3];

/// Where the regions of this part are. A server that was changed to other software can have what it had before, too.
fn regions(folder: &Path, world: &Path, land: &str) -> Option<PathBuf> {
    let (_, places, _) = LANDS.iter().find(|(id, ..)| *id == land)?;
    let made = |own: &PathBuf| fs::metadata(own).ok().filter(fs::Metadata::is_dir)?.modified().ok();
    let places = places.iter().map(|place| folder.join(place.replace("{}", &world.to_string_lossy())).join("region"));
    places.filter_map(|own| Some((made(&own)?, own))).max_by_key(|(made, _)| *made).map(|(_, own)| own)
}

fn place_of(file: &str) -> Option<(i32, i32)> {
    let (x, z) = file.strip_prefix("r.")?.strip_suffix(".mca")?.split_once('.')?;
    Some((x.parse().ok()?, z.parse().ok()?))
}

fn when(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

/// Grows `whole` by something that begins there and is this wide: left, top, right and bottom.
fn take(whole: &mut Option<[i32; 4]>, x: i32, z: i32, side: usize) {
    let own = [x, z, x + side as i32, z + side as i32];
    *whole = Some(whole.map_or(own, |all| [all[0].min(own[0]), all[1].min(own[1]), all[2].max(own[2]), all[3].max(own[3])]));
}

/// Where there's something of it, so that a map shows that first. Only the outermost regions can say so.
fn whole(folder: &Path, tiles: &[(i32, i32, u64)]) -> Result<[i32; 4]> {
    let mut outer = None;
    tiles.iter().for_each(|(x, z, _)| take(&mut outer, *x, *z, 1));
    let outer = outer.unwrap_or_default();
    let mut all = None;
    for (x, z, _) in tiles.iter().filter(|(x, z, _)| *x == outer[0] || *x == outer[2] - 1 || *z == outer[1] || *z == outer[3] - 1) {
        // Where each chunk is in the file, and nothing for one that was never made
        let mut places = Vec::new();
        File::open(folder.join(format!("r.{x}.{z}.mca")))?.take(4096).read_to_end(&mut places)?;
        for at in places.as_chunks::<4>().0.iter().enumerate().filter(|(_, own)| **own != [0; 4]).map(|(at, _)| at) {
            let [cx, cz] = [at % CHUNKS, at / CHUNKS].map(|own| (own * CHUNK) as i32);
            take(&mut all, x * SIDE as i32 + cx, z * SIDE as i32 + cz, CHUNK);
        }
    }
    Ok(all.unwrap_or_else(|| outer.map(|own| own * SIDE as i32)))
}

impl Maps for Minecraft {
    fn side(&self) -> u32 {
        SIDE as u32
    }

    fn lands(&self, folder: &Path, lang: &str) -> Result<Vec<Land>> {
        let world = super::players::world(folder)?;
        let mut lands = Vec::new();
        for (id, ..) in LANDS {
            let Some(place) = regions(folder, &world, id) else { continue };
            let mut tiles = Vec::new();
            for entry in fs::read_dir(&place).with_context(|| place.display().to_string())? {
                let entry = entry?;
                if let Some((x, z)) = entry.file_name().to_str().and_then(place_of) {
                    tiles.push((x, z, when(entry.metadata()?.modified()?)));
                }
            }
            if tiles.len() > MOST {
                bail!(WORDS.get(lang, "map.tooMany", &[("land", &WORDS.get(lang, &format!("map.lands.{id}"), &[])), ("count", &tiles.len()), ("max", &MOST)]));
            }
            if !tiles.is_empty() {
                tiles.sort_unstable();
                lands.push(Land { id: id.into(), whole: whole(&place, &tiles)?, tiles });
            }
        }
        Ok(lands)
    }

    fn paint(&self, folder: &Path, land: &str, x: i32, z: i32, lang: &str) -> Result<Option<Vec<u8>>> {
        let world = super::players::world(folder)?;
        let Some(place) = regions(folder, &world, land) else { return Ok(None) };
        let least = LANDS.iter().find(|(id, ..)| *id == land).map_or(0, |(.., least)| *least);
        let name = format!("r.{x}.{z}.mca");
        let path = place.join(&name);
        let Ok(about) = fs::metadata(&path) else { return Ok(None) };
        if about.len() > LARGEST {
            bail!(WORDS.get(lang, "map.tooLarge", &[("mb", &(about.len() >> 20))]));
        }
        let picture = paint(&fs::read(path)?, least).map_err(|why| match why {
            Unpainted::Packed(kinds) => {
                let kinds = kinds.iter().map(u8::to_string).collect::<Vec<_>>().join(", ");
                anyhow!(WORDS.get(lang, "map.packed", &[("region", &name), ("types", &kinds)]))
            }
            Unpainted::Broken(why) => anyhow!(WORDS.get(lang, "map.broken", &[("region", &name), ("reason", &format!("{why:#}"))])),
        })?;
        let mut file = Cursor::new(Vec::new());
        let png = PngEncoder::new_with_quality(&mut file, CompressionType::Fast, FilterType::NoFilter);
        png.write_image(&picture, SIDE as u32, SIDE as u32, ExtendedColorType::Rgba8)?;
        Ok(Some(file.into_inner()))
    }

    fn ask(&self, name: &str) -> Vec<String> {
        ["Pos", "Dimension"].map(|what| format!("data get entity {name} {what}")).into()
    }
}

/// Why there's nothing in a picture that should have something.
#[derive(Debug)]
enum Unpainted {
    /// All of its chunks are packed in these ways, which aren't known here.
    Packed(BTreeSet<u8>),
    /// What's wrong with the first that can't be read.
    Broken(anyhow::Error),
}

/// A region as it is from above, a row after another. What was never made stays clear.
fn paint(region: &[u8], least: i32) -> Result<Vec<u8>, Unpainted> {
    let mut picture = vec![0; SIDE * SIDE * 4];
    let (mut unpacked, mut painted) = (Vec::new(), false);
    let (mut packed, mut broken) = (BTreeSet::new(), None);
    for at in 0..CHUNKS * CHUNKS {
        let own = match unpack(region, at, &mut unpacked) {
            Ok(Some(own)) => own,
            Ok(None) => continue,
            Err(Unpainted::Packed(kinds)) => {
                packed.extend(kinds);
                continue;
            }
            Err(Unpainted::Broken(why)) => {
                broken.get_or_insert(why);
                continue;
            }
        };
        match Chunk::read(own, least).map(|own| own.map(|own| own.paint(&mut picture, at))) {
            Ok(done) => painted |= done.is_some(),
            // One that's damaged is a hole in the picture
            Err(why) => drop(broken.get_or_insert(why)),
        }
    }
    match broken {
        _ if painted => Ok(picture),
        _ if !packed.is_empty() => Err(Unpainted::Packed(packed)),
        Some(why) => Err(Unpainted::Broken(why)),
        None => Ok(picture),
    }
}

/// One of a region's chunks, or `None` when it was never made.
fn unpack<'a>(region: &'a [u8], at: usize, unpacked: &'a mut Vec<u8>) -> Result<Option<&'a [u8]>, Unpainted> {
    let cut = || Unpainted::Broken(anyhow!("it's cut off"));
    let number = |from: usize| region.get(from..from + 4).map(|own| u32::from_be_bytes([own[0], own[1], own[2], own[3]]) as usize);
    let Some(place) = number(at * 4).filter(|own| own >> 8 != 0 && own & 0xff != 0) else { return Ok(None) };
    let from = (place >> 8) * 4096;
    let length = number(from).ok_or_else(cut)?;
    let (kind, own) = region.get(from + 4..from + 4 + length).and_then(<[u8]>::split_first).ok_or_else(cut)?;
    unpacked.clear();
    let read = match kind {
        1 => GzDecoder::new(own).take(LARGEST_CHUNK).read_to_end(unpacked),
        2 => ZlibDecoder::new(own).take(LARGEST_CHUNK).read_to_end(unpacked),
        3 => return Ok(Some(own)),
        _ => return Err(Unpainted::Packed([*kind].into())),
    };
    read.map(|_| Some(&unpacked[..])).map_err(|error| Unpainted::Broken(error.into()))
}

/// 16 blocks of a chunk's height.
struct Section<'a> {
    /// The color of each kind of block in it, and none for what isn't ground.
    kinds: Vec<Option<Color>>,
    /// Which kind each block is, as numbers of a few bits.
    blocks: &'a [u8],
}

struct Chunk<'a> {
    sections: BTreeMap<i32, Section<'a>>,
    /// How high the topmost block of each column is, counted from the lowest there can be.
    heights: &'a [u8],
    least: i32,
}

/// One of the numbers of so many bits in a list of whole ones, none of which goes on in the next.
fn number(list: &[u8], bits: usize, at: usize) -> usize {
    let each = 64 / bits;
    let own = list.as_chunks::<8>().0.get(at / each).map_or(0, |own| u64::from_be_bytes(*own));
    (own >> (at % each * bits)) as usize & ((1 << bits) - 1)
}

impl<'a> Chunk<'a> {
    /// `None` for one that isn't finished.
    fn read(mut file: &'a [u8], least: i32) -> Result<Option<Self>> {
        let (mut whole, mut lowest) = (true, None);
        let (mut surface, mut moving, mut sections) = (None, None, None);
        nbt::begin(&mut file)?;
        nbt::each(&mut file, 0, &mut |name, kind, rest| {
            match (name, kind) {
                // The second is since 26.4
                (b"Status" | b"status", nbt::TEXT) => whole = nbt::words(rest)? == b"minecraft:full",
                (b"yPos", nbt::WHOLE) => lowest = Some(i32::from_be_bytes(nbt::number(rest)?)),
                (b"Heightmaps", nbt::GROUP) => nbt::each(rest, 1, &mut |name, kind, rest| {
                    match (name, kind) {
                        (b"WORLD_SURFACE", nbt::LONGS) => surface = Some(nbt::longs(rest)?),
                        (b"MOTION_BLOCKING", nbt::LONGS) => moving = Some(nbt::longs(rest)?),
                        _ => return Ok(false),
                    }
                    Ok(true)
                })?,
                (b"sections", nbt::LIST) => sections = Some(Section::all(rest)?),
                _ => return Ok(false),
            }
            Ok(true)
        })?;
        let (Some(heights), Some(sections), true) = (surface.or(moving), sections, whole) else { return Ok(None) };
        Ok(Some(Self { sections, heights, least: lowest.map_or(least, |own| own * CHUNK as i32) }))
    }

    fn paint(&self, picture: &mut [u8], at: usize) {
        let bits = self.heights.len() / 8 * 64 / (CHUNK * CHUNK);
        if bits == 0 {
            return;
        }
        for column in 0..CHUNK * CHUNK {
            let top = number(self.heights, bits.min(32), column) as i32 + self.least - 1;
            let [r, g, b] = self.color(top, column);
            let (x, z) = (at % CHUNKS * CHUNK + column % CHUNK, at / CHUNKS * CHUNK + column / CHUNK);
            picture[(z * SIDE + x) * 4..][..4].copy_from_slice(&[r, g, b, 255]);
        }
    }

    /// Of the ground in this column. It's black where there's none.
    fn color(&self, top: i32, column: usize) -> Color {
        let lowest = self.least.max(top - DEEPEST + 1);
        let mut y = top;
        while y >= lowest {
            let height = y.div_euclid(CHUNK as i32);
            let Some(section) = self.sections.get(&height) else {
                y = height * CHUNK as i32 - 1;
                continue;
            };
            if let Some(color) = section.color(y.rem_euclid(CHUNK as i32) as usize * CHUNK * CHUNK + column) {
                return color;
            }
            y -= 1;
        }
        [0; 3]
    }
}

impl<'a> Section<'a> {
    fn all(rest: &mut &'a [u8]) -> Result<BTreeMap<i32, Self>> {
        let mut all = BTreeMap::new();
        nbt::list(rest, &mut |kind, rest| {
            let (mut height, mut kinds, mut blocks) = (None, Vec::new(), &[][..]);
            if kind != nbt::GROUP {
                bail!("a section is something else");
            }
            nbt::each(rest, 2, &mut |name, kind, rest| {
                match (name, kind) {
                    (b"Y", nbt::BYTE) => height = Some(i32::from(nbt::number::<1>(rest)?[0] as i8)),
                    (b"Y", nbt::WHOLE) => height = Some(i32::from_be_bytes(nbt::number(rest)?)),
                    (b"block_states", nbt::GROUP) => nbt::each(rest, 3, &mut |name, kind, rest| {
                        match (name, kind) {
                            (b"palette", nbt::LIST) => nbt::list(rest, &mut |kind, rest| {
                                kinds.push(color_of(kind_of_block(kind, rest)?));
                                Ok(())
                            })?,
                            (b"data", nbt::LONGS) => blocks = nbt::longs(rest)?,
                            _ => return Ok(false),
                        }
                        Ok(true)
                    })?,
                    _ => return Ok(false),
                }
                Ok(true)
            })?;
            if let Some(height) = height {
                all.insert(height, Self { kinds, blocks });
            }
            Ok(())
        })?;
        Ok(all)
    }

    fn color(&self, block: usize) -> Option<Color> {
        if self.kinds.len() < 2 || self.blocks.is_empty() {
            return *self.kinds.first()?;
        }
        let bits = (usize::BITS - (self.kinds.len() - 1).leading_zeros()).max(4) as usize;
        *self.kinds.get(number(self.blocks, bits, block))?
    }
}

/// Its name, which is in a group with what else there is to it. Since 26.1 one with nothing else is only its name.
fn kind_of_block<'a>(kind: u8, rest: &mut &'a [u8]) -> Result<&'a [u8]> {
    let mut own = &b"minecraft:air"[..];
    match kind {
        nbt::TEXT => own = nbt::words(rest)?,
        nbt::GROUP => nbt::each(rest, 4, &mut |name, kind, rest| {
            let is_name = matches!((name, kind), (b"Name" | b"id" | b"", nbt::TEXT));
            if is_name {
                own = nbt::words(rest)?;
            }
            Ok(is_name)
        })?,
        _ => nbt::skip(rest, kind, 4)?,
    }
    Ok(own)
}

/// About what a block looks like from above. `None` for what's not ground: air, and what closes the Nether.
fn color_of(name: &[u8]) -> Option<Color> {
    let name = str::from_utf8(name).unwrap_or_default();
    let name = name.strip_prefix("minecraft:").unwrap_or(name);
    let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
    Some(match name {
        "air" | "cave_air" | "void_air" | "bedrock" => return None,
        "snow" | "snow_block" => [240, 240, 242],
        "powder_snow" => [248, 250, 252],
        "ice" => [160, 200, 240],
        "packed_ice" => [141, 180, 250],
        "blue_ice" => [116, 167, 253],
        "water" => [63, 118, 228],
        "grass_block" | "grass" | "short_grass" | "tall_grass" => [121, 192, 90],
        "dirt" => [134, 96, 67],
        "coarse_dirt" => [119, 85, 59],
        "rooted_dirt" => [144, 108, 82],
        "podzol" => [91, 64, 30],
        "mud" => [60, 60, 70],
        "stone" => [128, 128, 128],
        "cobblestone" => [110, 110, 110],
        "mossy_cobblestone" => [100, 115, 90],
        "deepslate" => [80, 80, 84],
        "tuff" => [108, 108, 104],
        "gravel" => [136, 132, 131],
        "andesite" => [136, 136, 136],
        "diorite" => [188, 188, 190],
        "granite" => [154, 110, 92],
        "sand" => [219, 211, 160],
        "red_sand" => [190, 110, 45],
        "sandstone" => [216, 203, 155],
        "clay" => [160, 166, 179],
        "terracotta" => [152, 94, 67],
        "oak_leaves" => [63, 111, 42],
        "spruce_leaves" => [45, 84, 58],
        "birch_leaves" => [84, 118, 56],
        "jungle_leaves" => [48, 110, 20],
        "acacia_leaves" => [110, 130, 30],
        "dark_oak_leaves" => [50, 86, 30],
        "mangrove_leaves" => [66, 110, 45],
        "cherry_leaves" => [226, 170, 197],
        "azalea_leaves" => [80, 118, 45],
        "moss_block" => [90, 130, 60],
        "fern" => [100, 160, 70],
        "oak_log" => [110, 84, 50],
        "spruce_log" => [60, 45, 26],
        "birch_log" => [216, 215, 210],
        "jungle_log" => [86, 68, 30],
        "acacia_log" => [103, 96, 86],
        "dark_oak_log" => [60, 46, 26],
        "netherrack" => [97, 38, 38],
        "end_stone" => [219, 222, 158],
        "obsidian" => [20, 18, 29],
        "magma_block" => [142, 64, 23],
        "lava" => [207, 92, 23],
        "basalt" => [73, 73, 77],
        "blackstone" => [42, 36, 40],
        "soul_sand" => [81, 62, 50],
        "crimson_nylium" => [130, 49, 51],
        "warped_nylium" => [44, 113, 106],
        "sugar_cane" => [130, 180, 100],
        "cactus" => [85, 130, 50],
        "glowstone" => [240, 210, 130],
        "sea_lantern" => [200, 220, 210],
        _ if has(&["leaves"]) => [63, 111, 42],
        _ if has(&["water"]) => [63, 118, 228],
        _ if has(&["snow"]) => [240, 240, 242],
        _ if has(&["ice"]) => [160, 200, 240],
        _ if has(&["sand"]) => [219, 211, 160],
        _ if has(&["terracotta"]) => [152, 94, 67],
        _ if has(&["log", "wood"]) => [110, 84, 50],
        _ if has(&["grass"]) => [121, 192, 90],
        _ if has(&["deepslate"]) => [80, 80, 84],
        _ if has(&["stone", "cobble", "andesite"]) => [128; 3],
        _ => [120; 3],
    })
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use flate2::{Compression, write::ZlibEncoder};

    use super::*;

    fn named(kind: u8, name: &str, own: &[u8]) -> Vec<u8> {
        [&[kind][..], &(name.len() as u16).to_be_bytes(), name.as_bytes(), own].concat()
    }

    fn text(own: &str) -> Vec<u8> {
        [&(own.len() as u16).to_be_bytes()[..], own.as_bytes()].concat()
    }

    fn list(kind: u8, all: &[Vec<u8>]) -> Vec<u8> {
        [&[kind][..], &(all.len() as i32).to_be_bytes(), &all.concat()].concat()
    }

    fn longs(all: &[u64]) -> Vec<u8> {
        [&(all.len() as i32).to_be_bytes()[..], &all.iter().flat_map(|own| own.to_be_bytes()).collect::<Vec<_>>()].concat()
    }

    fn group(parts: &[Vec<u8>]) -> Vec<u8> {
        [parts.concat(), vec![0]].concat()
    }

    /// A chunk from -64 whose lowest section has these blocks, with the first of them in every place but where
    /// `blocks` says otherwise. Each column says that this high is its top.
    fn chunk(status: &str, kinds: Vec<u8>, blocks: &[u64], top: u64) -> Vec<u8> {
        let heights = (0..7).fold(0, |all, at| all | (top + 1) << (at * 9));
        let states = group(&[named(nbt::LIST, "palette", &kinds), named(nbt::LONGS, "data", &longs(blocks))]);
        let section = group(&[named(nbt::BYTE, "Y", &[-4_i8 as u8]), named(nbt::GROUP, "block_states", &states)]);
        let own = group(&[
            named(nbt::WHOLE, "yPos", &(-4_i32).to_be_bytes()),
            named(nbt::TEXT, "Status", &text(status)),
            named(nbt::GROUP, "Heightmaps", &group(&[named(nbt::LONGS, "WORLD_SURFACE", &longs(&[heights; 37]))])),
            named(nbt::LIST, "sections", &list(nbt::GROUP, &[section])),
        ]);
        named(nbt::GROUP, "", &own)
    }

    fn packed(own: &[u8]) -> Vec<u8> {
        let mut file = ZlibEncoder::new(Vec::new(), Compression::fast());
        file.write_all(own).unwrap();
        file.finish().unwrap()
    }

    /// A region with these chunks from its first on, each packed in this way.
    fn region(chunks: &[(u8, Vec<u8>)]) -> Vec<u8> {
        let mut all = vec![0; 8192];
        for (at, (kind, own)) in chunks.iter().enumerate() {
            let (from, long) = (all.len() / 4096, (own.len() + 5).div_ceil(4096));
            all[at * 4..][..4].copy_from_slice(&((from << 8 | long) as u32).to_be_bytes());
            all.extend((own.len() as u32 + 1).to_be_bytes());
            all.push(*kind);
            all.extend(own);
            all.resize((from + long) * 4096, 0);
        }
        all
    }

    #[test]
    fn a_region_is_painted_from_above() {
        let of = |name: &str| group(&[named(nbt::TEXT, "Name", &text(name))]);
        let grass = list(nbt::GROUP, &[of("minecraft:grass_block"), of("minecraft:bedrock")]);
        // Bedrock closes it one higher than its lava, but for the first column
        let mut blocks = vec![0; 256];
        blocks[16..32].fill(0x1111_1111_1111_1111);
        blocks[16] = 0x1111_1111_1111_1110;
        let lava = list(nbt::TEXT, &[text("minecraft:lava"), text("minecraft:bedrock")]);
        let full = "minecraft:full";
        let own = region(&[
            (2, packed(&chunk(full, grass.clone(), &[], 0))),
            (3, chunk(full, lava, &blocks, 1)),
            (3, chunk("minecraft:features", grass.clone(), &[], 0)),
            (2, b"broken".to_vec()),
            (4, vec![0; 9]),
        ]);
        let picture = paint(&own, 0).unwrap();
        let at = |x: usize, z: usize| <[u8; 4]>::try_from(&picture[(z * SIDE + x) * 4..][..4]).unwrap();
        assert_eq!((at(0, 0), at(15, 15)), ([121, 192, 90, 255], [121, 192, 90, 255]));
        assert_eq!((at(16, 0), at(31, 15)), ([207, 92, 23, 255], [207, 92, 23, 255]));
        assert!([32, 48, 64, 80].iter().all(|x| at(*x, 0) == [0; 4]) && at(0, 16) == [0; 4]);

        assert!(matches!(paint(&region(&[(4, vec![0; 9])]), 0), Err(Unpainted::Packed(kinds)) if kinds == [4].into()));
        assert!(matches!(paint(&region(&[(2, b"broken".to_vec())]), 0), Err(Unpainted::Broken(_))));
        assert!(matches!(paint(&own[..8200], 0), Err(Unpainted::Broken(_))), "cut off");
        assert!(paint(&[], 0).unwrap().iter().all(|byte| *byte == 0));
    }

    #[test]
    fn the_parts_of_a_world_are_found_where_the_newest_are() {
        let home = tempfile::tempdir().unwrap();
        let put = |place: &str, x: i32, z: i32, own: &[u8]| {
            let folder = home.path().join(place).join("region");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(format!("r.{x}.{z}.mca")), own).unwrap();
        };
        assert!(Minecraft.lands(home.path(), "en").unwrap().is_empty());
        let one = region(&[(3, Vec::new()), (3, Vec::new())]);
        put("world", -1, 0, &one);
        put("world", 0, 0, &[]);
        put("world_nether/DIM-1", 2, 2, &[]);
        let lands = Minecraft.lands(home.path(), "en").unwrap();
        let ids: Vec<_> = lands.iter().map(|land| (land.id.as_str(), land.whole, land.tiles.len())).collect();
        assert_eq!(ids, [("overworld", [-512, 0, -480, 16], 2), ("the_nether", [1024, 1024, 1536, 1536], 1)]);
        assert!(Minecraft.paint(home.path(), "overworld", 5, 5, "en").unwrap().is_none());
        assert!(Minecraft.paint(home.path(), "../..", 0, 0, "en").unwrap().is_none());
    }
}
