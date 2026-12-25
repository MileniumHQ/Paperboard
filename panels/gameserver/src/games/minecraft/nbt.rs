//! The files of a world, in Minecraft's own format of named values.
use std::{collections::BTreeMap, io::Read, path::Path};

use anyhow::{Context, Result, bail, ensure};
use flate2::read::GzDecoder;

/// How far lists and groups can be inside each other, as in the game.
const DEEPEST: u32 = 512;
/// The largest file that's read, unpacked.
const LARGEST: u64 = 256 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub enum Tag {
    /// Also yes or no.
    Byte(i8),
    Whole(i64),
    Decimal(f64),
    Text(String),
    Bytes(Vec<u8>),
    Wholes(Vec<i64>),
    List(Vec<Tag>),
    Group(BTreeMap<String, Tag>),
}

impl Tag {
    pub fn get(&self, name: &str) -> Option<&Tag> {
        if let Self::Group(all) = self { all.get(name) } else { None }
    }
}

/// `None` when there's no such file.
pub fn load(path: &Path) -> Result<Option<Tag>> {
    let Some(file) = super::read(path)? else { return Ok(None) };
    read(&file).with_context(|| path.display().to_string()).map(Some)
}

fn read(file: &[u8]) -> Result<Tag> {
    let mut unpacked = Vec::new();
    if file.starts_with(&[0x1f, 0x8b]) {
        GzDecoder::new(file).take(LARGEST).read_to_end(&mut unpacked)?;
    }
    let mut rest = if unpacked.is_empty() { file } else { &unpacked };
    begin(&mut rest)?;
    tag(&mut rest, GROUP, 0)
}

pub const BYTE: u8 = 1;
pub const WHOLE: u8 = 3;
pub const TEXT: u8 = 8;
pub const LIST: u8 = 9;
pub const GROUP: u8 = 10;
pub const LONGS: u8 = 12;

/// Up to what's in the group that a file is.
pub fn begin(rest: &mut &[u8]) -> Result<()> {
    ensure!(number::<1>(rest)?[0] == GROUP, "it isn't a world's file");
    words(rest).map(drop)
}

/// Gets the name and kind of something, and returns whether it read that. It may not read a part of it.
type Reads<'a, 'r> = dyn FnMut(&'a [u8], u8, &mut &'a [u8]) -> Result<bool> + 'r;

/// Goes through what's in a group without keeping any of it, which is much quicker where little of it is wanted.
pub fn each<'a>(rest: &mut &'a [u8], depth: u32, reads: &mut Reads<'a, '_>) -> Result<()> {
    ensure!(depth <= DEEPEST, "it's too deep");
    loop {
        let kind = number::<1>(rest)?[0];
        if kind == 0 {
            return Ok(());
        }
        let name = words(rest)?;
        if !reads(name, kind, rest)? {
            skip(rest, kind, depth + 1)?;
        }
    }
}

/// `reads` gets the kind of each, and has to read it.
pub fn list<'a>(rest: &mut &'a [u8], reads: &mut dyn FnMut(u8, &mut &'a [u8]) -> Result<()>) -> Result<()> {
    let (kind, count) = (number::<1>(rest)?[0], count(rest)?);
    ensure!(kind != 0 || count == 0, "a list of nothing");
    (0..count).try_for_each(|_| reads(kind, rest))
}

pub fn skip(rest: &mut &[u8], kind: u8, depth: u32) -> Result<()> {
    ensure!(depth <= DEEPEST, "it's too deep");
    let long = match kind {
        1 => 1,
        2 => 2,
        3 | 5 => 4,
        4 | 6 => 8,
        7 => count(rest)?,
        8 => u16::from_be_bytes(number(rest)?).into(),
        9 => return list(rest, &mut |kind, rest| skip(rest, kind, depth + 1)),
        10 => return each(rest, depth, &mut |_, _, _| Ok(false)),
        11 => count(rest)?.saturating_mul(4),
        12 => count(rest)?.saturating_mul(8),
        other => bail!("no kind {other}"),
    };
    bytes(rest, long).map(drop)
}

/// Text as it is in the file.
pub fn words<'a>(rest: &mut &'a [u8]) -> Result<&'a [u8]> {
    let count = u16::from_be_bytes(number(rest)?);
    bytes(rest, count.into())
}

/// A list of whole numbers of 8 bytes, as they are in the file.
pub fn longs<'a>(rest: &mut &'a [u8]) -> Result<&'a [u8]> {
    let count = count(rest)?;
    bytes(rest, count.saturating_mul(8))
}

fn bytes<'a>(rest: &mut &'a [u8], count: usize) -> Result<&'a [u8]> {
    let (own, after) = rest.split_at_checked(count).context("it's cut off")?;
    *rest = after;
    Ok(own)
}

pub fn number<const N: usize>(rest: &mut &[u8]) -> Result<[u8; N]> {
    Ok(bytes(rest, N)?.try_into()?)
}

fn count(rest: &mut &[u8]) -> Result<usize> {
    Ok(i32::from_be_bytes(number(rest)?).max(0) as usize)
}

/// Java writes some rare letters in its own way, which no name has that's looked for here.
fn text(rest: &mut &[u8]) -> Result<String> {
    Ok(String::from_utf8_lossy(words(rest)?).into())
}

fn tag(rest: &mut &[u8], kind: u8, depth: u32) -> Result<Tag> {
    ensure!(depth <= DEEPEST, "it's too deep");
    Ok(match kind {
        1 => Tag::Byte(i8::from_be_bytes(number(rest)?)),
        2 => Tag::Whole(i16::from_be_bytes(number(rest)?).into()),
        3 => Tag::Whole(i32::from_be_bytes(number(rest)?).into()),
        4 => Tag::Whole(i64::from_be_bytes(number(rest)?)),
        5 => Tag::Decimal(f32::from_be_bytes(number(rest)?).into()),
        6 => Tag::Decimal(f64::from_be_bytes(number(rest)?)),
        7 => {
            let count = count(rest)?;
            Tag::Bytes(bytes(rest, count)?.into())
        }
        8 => Tag::Text(text(rest)?),
        9 => {
            let (kind, count) = (number::<1>(rest)?[0], count(rest)?);
            // One of nothing has no kind
            ensure!(kind != 0 || count == 0, "a list of nothing");
            Tag::List((0..count).map(|_| tag(rest, kind, depth + 1)).collect::<Result<_>>()?)
        }
        10 => {
            let mut all = BTreeMap::new();
            loop {
                let kind = number::<1>(rest)?[0];
                if kind == 0 {
                    break Tag::Group(all);
                }
                let name = text(rest)?;
                all.insert(name, tag(rest, kind, depth + 1)?);
            }
        }
        11 | 12 => {
            let (count, wide) = (count(rest)?, if kind == 11 { 4 } else { 8 });
            let own = bytes(rest, count.checked_mul(wide).context("it's cut off")?)?;
            // The sign is that of the first byte
            let whole = |own: &[u8]| own.iter().skip(1).fold(i64::from(own[0] as i8), |all, byte| all << 8 | i64::from(*byte));
            Tag::Wholes(own.chunks_exact(wide).map(whole).collect())
        }
        other => bail!("no kind {other}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_worlds_file_is_read_and_a_broken_one_is_refused() {
        let file = b"\x0a\0\0\x0a\0\x04Data\x01\0\x02ok\x01\x03\0\x01n\xff\xff\xff\xfe\x08\0\x01t\0\x02Hi\x09\0\x01l\x02\0\0\0\x01\0\x07\x0c\0\x01a\0\0\0\x01\xff\xff\xff\xff\xff\xff\xff\xff\0\0";
        let own = read(file).unwrap();
        let data = own.get("Data").unwrap();
        let get = |name| data.get(name).unwrap().clone();
        assert_eq!((get("ok"), get("n"), get("t")), (Tag::Byte(1), Tag::Whole(-2), Tag::Text("Hi".into())));
        assert_eq!((get("l"), get("a")), (Tag::List(vec![Tag::Whole(7)]), Tag::Wholes(vec![-1])));
        assert!(read(&file[..file.len() - 3]).is_err());
        // More than there is
        assert!(read(b"\x0a\0\0\x07\0\x01b\x7f\xff\xff\xff\0").is_err());
        let deep: Vec<u8> = b"\x0a\0\0\x09\0\0".iter().copied().chain(b"\x09\0\0\0\x01".repeat(100_000)).collect();
        assert!(read(&deep).is_err());
    }
}
