//! What was made out of photos, kept as v0.5 keeps it: a file for each place, of records all as long. A record
//! begins with what the version of its photo is known by, so another one is only added at the end, and one that a
//! stop cut short is written over.
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use sha2::{Digest, Sha256};

const KEY: usize = 16;

/// A photo as it is now. One that's changed or moved has another.
pub type Key = [u8; KEY];

fn digest(text: &str) -> Key {
    Sha256::digest(text)[..KEY].try_into().expect("a digest is longer")
}

/// `modified` has the parts of a millisecond that v0.5 has too, or none of its records would be known.
pub fn key_of(path: &str, size: u64, modified: f64) -> Key {
    digest(&format!("{path}\0{size}\0{modified}"))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub struct Records {
    folder: PathBuf,
    /// Of each, with its key.
    length: usize,
    /// One thing at a time is done to them.
    busy: Mutex<()>,
}

/// The records of a place, in the order they were added.
pub struct All {
    bytes: Vec<u8>,
    length: usize,
}

impl All {
    pub fn iter(&self) -> impl Iterator<Item = (Key, &[u8])> {
        self.bytes.chunks_exact(self.length).map(|own| {
            let (key, record) = own.split_at(KEY);
            (key.try_into().expect("a key is this long"), record)
        })
    }
}

/// A file that isn't there is empty.
fn or_none<T: Default>(went: io::Result<T>) -> io::Result<T> {
    match went {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        went => went,
    }
}

impl Records {
    /// `length` is how long each is after its key.
    pub fn new(folder: PathBuf, length: usize) -> Self {
        Self { folder, length: KEY + length, busy: Mutex::default() }
    }

    fn file(&self, place: &str) -> PathBuf {
        self.folder.join(hex(&digest(place)))
    }

    fn lock(&self) -> MutexGuard<'_, ()> {
        self.busy.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn read(&self, file: &Path) -> io::Result<All> {
        Ok(All { bytes: or_none(fs::read(file))?, length: self.length })
    }

    pub fn all(&self, place: &str) -> io::Result<All> {
        let _own = self.lock();
        self.read(&self.file(place))
    }

    /// Adds what was made out of one photo, all of it at once.
    pub fn add<'a>(&self, place: &str, key: Key, records: impl Iterator<Item = &'a [u8]>) -> io::Result<()> {
        let mut added = Vec::new();
        for record in records {
            assert_eq!(KEY + record.len(), self.length, "a record of another kind");
            added.extend(key);
            added.extend(record);
        }
        if added.is_empty() {
            return Ok(());
        }
        let _own = self.lock();
        fs::create_dir_all(&self.folder)?;
        let mut file = File::options().read(true).write(true).create(true).truncate(false).open(self.file(place))?;
        let size = file.metadata()?.len();
        file.seek(SeekFrom::Start(size - size % self.length as u64))?;
        file.write_all(&added)
    }

    /// Lets go of what was made out of other photos of this place.
    pub fn keep(&self, place: &str, keys: &HashSet<Key>) -> io::Result<()> {
        let (_own, file) = (self.lock(), self.file(place));
        let all = self.read(&file)?;
        let kept: Vec<u8> = all.iter().filter(|(key, _)| keys.contains(key)).flat_map(|(key, record)| [&key, record].concat()).collect();
        if kept.is_empty() {
            return or_none(fs::remove_file(file));
        }
        if kept.len() < all.bytes.len() - all.bytes.len() % self.length {
            // It's the old or the new one, whatever happens meanwhile
            let new = file.with_extension("new");
            let mut out = File::create(&new)?;
            out.write_all(&kept)?;
            out.sync_all()?;
            fs::rename(new, file)?;
        }
        Ok(())
    }

    /// The same for all of other places.
    pub fn keep_places(&self, places: &[String]) -> io::Result<()> {
        let _own = self.lock();
        let names: HashSet<_> = places.iter().map(|own| hex(&digest(own))).collect();
        for file in or_none(fs::read_dir(&self.folder).map(Some))?.into_iter().flatten() {
            let file = file?;
            if !names.contains(file.file_name().to_string_lossy().as_ref()) {
                fs::remove_file(file.path())?;
            }
        }
        Ok(())
    }

    pub fn clear(&self) -> io::Result<()> {
        let _own = self.lock();
        or_none(fs::remove_dir_all(&self.folder))
    }
}

/// Some of a file.
pub fn part(file: &Path, from: u64, length: usize) -> io::Result<Vec<u8>> {
    let (mut own, mut bytes) = (File::open(file)?, vec![0; length]);
    own.seek(SeekFrom::Start(from))?;
    own.read_exact(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(records: &Records, place: &str) -> Vec<(Key, Vec<u8>)> {
        records.all(place).unwrap().iter().map(|(key, own)| (key, own.to_vec())).collect()
    }

    #[test]
    fn a_photo_goes_by_what_v05_knows_it_by() {
        // As `versionKey` and `placeName` of v0.5 say them
        assert_eq!(hex(&key_of("Trip/a.jpg", 2_345_678, 1_721_437_495_123.456_8)), "b93f9e9756725e6bc3e1592ac0e01520");
        assert_eq!(hex(&key_of("b.png", 5, 1_721_437_495_000.)), "19caf7d27898fdad74f4092556534efa");
        assert_eq!(hex(&digest("drive")), "7062520c5a0ea9deac825278c9f4f0cb");
    }

    #[test]
    fn records_are_added_at_the_end_and_kept_for_photos_that_are_there() {
        let dir = tempfile::tempdir().unwrap();
        let records = Records::new(dir.path().join("own"), 3);
        let (one, two) = (key_of("one", 1, 1.), key_of("two", 1, 1.));
        assert!(all(&records, "drive").is_empty());
        records.add("drive", one, [[1, 2, 3], [4, 5, 6]].iter().map(|own| own.as_slice())).unwrap();
        // It stopped in the middle of the next one
        File::options().append(true).open(records.file("drive")).unwrap().write_all(&[9; 7]).unwrap();
        records.add("drive", two, [[7, 8, 9]].iter().map(|own| own.as_slice())).unwrap();
        let both = [(one, vec![1, 2, 3]), (one, vec![4, 5, 6]), (two, vec![7, 8, 9])];
        assert_eq!(all(&records, "drive"), both);
        records.keep("drive", &[one, two].into()).unwrap();
        assert_eq!(all(&records, "drive"), both);
        records.keep("drive", &[two].into()).unwrap();
        assert_eq!(all(&records, "drive"), both[2..]);
        records.add("disk", one, [[1, 2, 3]].iter().map(|own| own.as_slice())).unwrap();
        records.keep_places(&["drive".into()]).unwrap();
        assert!(all(&records, "disk").is_empty() && !all(&records, "drive").is_empty());
        records.keep("drive", &HashSet::new()).unwrap();
        assert!(!records.file("drive").exists());
        records.clear().unwrap();
        records.clear().unwrap();
    }
}
