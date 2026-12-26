//! Valve's archives. A listing (`..._dir.vpk`) has every file by its ending, folder and name, and says where its bytes
//! are: in a numbered archive beside it, behind the listing, or in the listing itself.
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::SystemTime,
};

use anyhow::{Context, Result, ensure};

const SIGNATURE: u32 = 0x55aa_1234;
/// The number that stands for the listing's own file.
const BESIDE: u16 = 0x7fff;
/// The largest listing, and the largest file that's wanted out of one.
const MOST: u64 = 256 << 20;
const FILE_MOST: usize = 4 << 20;

#[derive(Debug)]
struct Place {
    archive: u16,
    from: u64,
    long: usize,
    /// What's in the listing already.
    first: Vec<u8>,
}

#[derive(Debug)]
pub struct Archive {
    path: PathBuf,
    /// Where files begin that are behind the listing.
    behind: u64,
    files: HashMap<String, Place>,
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, many: usize) -> Option<&'a [u8]> {
        let (own, rest) = self.0.split_at_checked(many)?;
        self.0 = rest;
        Some(own)
    }

    fn u16(&mut self) -> Option<u16> {
        self.take(2)?.try_into().ok().map(u16::from_le_bytes)
    }

    fn u32(&mut self) -> Option<u32> {
        self.take(4)?.try_into().ok().map(u32::from_le_bytes)
    }

    /// A text that ends with a zero. `None` for nothing, which ends a list of them.
    fn text(&mut self) -> Option<Option<String>> {
        let end = self.0.iter().position(|own| *own == 0)?;
        let own = self.take(end + 1)?;
        Some((end > 0).then(|| own[..end].iter().map(|own| char::from(*own)).collect()))
    }
}

fn read(path: &Path, data: &[u8]) -> Option<Archive> {
    let mut all = Reader(data);
    if all.u32()? != SIGNATURE {
        return None;
    }
    let head = match all.u32()? {
        1 => 12,
        2 => 28,
        _ => return None,
    };
    let long = all.u32()? as usize;
    let mut list = Reader(data.get(head..)?.get(..long)?);
    let mut files = HashMap::new();
    while let Some(ending) = list.text()? {
        while let Some(folder) = list.text()? {
            while let Some(name) = list.text()? {
                list.u32()?;
                let (first, archive, from, long, end) = (list.u16()?, list.u16()?, list.u32()?, list.u32()?, list.u16()?);
                if end != 0xffff {
                    return None;
                }
                let first = list.take(first.into())?.to_vec();
                let folder = if folder == " " { String::new() } else { format!("{folder}/") };
                let ending = if ending == " " { String::new() } else { format!(".{ending}") };
                files.insert(format!("{folder}{name}{ending}").to_lowercase(), Place { archive, from: from.into(), long: long as usize, first });
            }
        }
    }
    Some(Archive { path: path.into(), behind: (head + long) as u64, files })
}

/// What's in an archive. It's read again once its file is another one.
pub fn open(path: &Path) -> Result<Arc<Archive>> {
    type Kept = HashMap<PathBuf, ((SystemTime, u64), Arc<Archive>)>;
    static KEPT: Mutex<Option<Kept>> = Mutex::new(None);
    let about = path.metadata().with_context(|| path.display().to_string())?;
    let is = (about.modified()?, about.len());
    // One at a time, as all of a server's maps ask for the same
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    let kept = kept.get_or_insert_default();
    if let Some((_, own)) = kept.get(path).filter(|(was, _)| *was == is) {
        return Ok(own.clone());
    }
    ensure!(is.1 <= MOST, "{} is too large", path.display());
    let own = Arc::new(read(path, &fs::read(path)?).with_context(|| format!("{} can't be read", path.display()))?);
    kept.insert(path.into(), (is, own.clone()));
    Ok(own)
}

impl Archive {
    /// A file in it. `None` when it has no such file.
    pub fn file(&self, name: &str) -> Result<Option<Vec<u8>>> {
        let Some(own) = self.files.get(&name.to_lowercase()) else { return Ok(None) };
        ensure!(own.long <= FILE_MOST, "{name} is too large");
        let mut whole = own.first.clone();
        if own.long > 0 {
            let (path, from) = if own.archive == BESIDE {
                (self.path.clone(), self.behind + own.from)
            } else {
                let listing = self.path.to_string_lossy();
                (PathBuf::from(format!("{}_{:03}.vpk", listing.trim_end_matches("_dir.vpk"), own.archive)), own.from)
            };
            let mut file = File::open(&path).with_context(|| path.display().to_string())?;
            file.seek(SeekFrom::Start(from))?;
            let had = whole.len();
            whole.resize(had + own.long, 0);
            file.read_exact(&mut whole[had..]).with_context(|| format!("{} ends before {name}", path.display()))?;
        }
        Ok(Some(whole))
    }
}

/// An archive with these files, each with whether it's in a file of its own.
#[cfg(test)]
pub fn made(path: &Path, files: &[(&str, &str, &str, &[u8], bool)]) {
    let (mut list, mut behind, mut apart) = (Vec::new(), Vec::new(), Vec::new());
    for (ending, folder, name, bytes, own) in files {
        for text in [ending, folder, name] {
            list.extend([text.as_bytes(), &[0]].concat());
        }
        let place: &mut Vec<u8> = if *own { &mut apart } else { &mut behind };
        // The first two bytes are in the listing
        list.extend([0; 4]);
        list.extend(2u16.to_le_bytes());
        list.extend(if *own { 7 } else { BESIDE }.to_le_bytes());
        list.extend((place.len() as u32).to_le_bytes());
        list.extend((bytes.len() as u32 - 2).to_le_bytes());
        list.extend([0xff, 0xff]);
        list.extend(&bytes[..2]);
        list.extend([0; 2]);
        place.extend(&bytes[2..]);
    }
    list.push(0);
    let head = [SIGNATURE.to_le_bytes(), 1u32.to_le_bytes(), (list.len() as u32).to_le_bytes()].concat();
    fs::write(path, [head, list, behind].concat()).unwrap();
    fs::write(path.to_str().unwrap().replace("_dir", "_007"), apart).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_found_wherever_its_bytes_are() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("pak_dir.vpk");
        made(&path, &[("png", "maps/thumb", "GM_One", b"first", false), ("png", "maps/thumb", "two", b"second", true), (" ", " ", "bare", b"third", false)]);
        let own = open(&path).unwrap();
        let file = |name: &str| own.file(name).unwrap().map(|own| String::from_utf8(own).unwrap());
        assert_eq!(["maps/thumb/gm_one.png", "maps/thumb/two.png", "bare"].map(file), ["first", "second", "third"].map(|own| Some(own.into())));
        assert_eq!(file("maps/thumb/none.png"), None);
        // One that's cut off anywhere is refused, and never read past its end
        let whole = fs::read(&path).unwrap();
        for end in 0..whole.len() - 6 {
            assert!(read(&path, &whole[..end]).is_none(), "{end}");
        }
    }
}
