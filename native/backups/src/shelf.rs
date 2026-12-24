//! Somewhere files are kept: a folder, a bucket, another computer.
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

use paper::problem::{Problem, Result};

use crate::{News, problem};

/// Part of a file.
#[derive(Clone, Debug)]
pub struct Slice {
    pub file: PathBuf,
    pub start: u64,
    pub size: u64,
}

impl Slice {
    pub fn all(file: &Path) -> io::Result<Self> {
        Ok(Self { file: file.into(), start: 0, size: fs::metadata(file)?.len() })
    }

    pub fn open(&self) -> io::Result<io::Take<File>> {
        let mut file = File::open(&self.file)?;
        file.seek(SeekFrom::Start(self.start))?;
        Ok(file.take(self.size))
    }
}

/// A name there is `<panel>/<target>/<file>`, and is never written twice. All of it may take long.
pub trait Shelf: Send + Sync {
    /// Every whole file whose name begins with this, and its size.
    fn list(&self, start: &str) -> Result<Vec<(String, u64)>>;
    /// It's there once it's whole, or not at all. `went` hears how much was sent.
    fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()>;
    /// `into` isn't there yet, and is never made larger than `most`.
    fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()>;
    /// One that isn't there is removed already.
    fn remove(&self, name: &str) -> Result<()>;
    /// How much more fits, where that's known.
    fn free(&self) -> Result<Option<u64>>;
}

/// A folder on this computer.
pub struct Folder(pub PathBuf);

const ARRIVING: &str = ".part";

impl Folder {
    fn at(&self, name: &str) -> PathBuf {
        name.split('/').fold(self.0.clone(), |path, name| path.join(name))
    }
}

pub fn copy(from: &mut dyn Read, to: &mut dyn Write, went: &mut News<'_>) -> Result<()> {
    let (mut buffer, mut done) = (vec![0; 1 << 20], 0);
    loop {
        let length = from.read(&mut buffer)?;
        if length == 0 {
            return Ok(());
        }
        to.write_all(&buffer[..length])?;
        done += length as u64;
        went(done)?;
    }
}

impl Shelf for Folder {
    fn list(&self, start: &str) -> Result<Vec<(String, u64)>> {
        fn look(folder: &Path, name: &str, found: &mut Vec<(String, u64)>) -> io::Result<()> {
            let inside = match fs::read_dir(folder) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                inside => inside?,
            };
            for entry in inside {
                let entry = entry?;
                // One that isn't text isn't a backup's
                let Ok(own) = entry.file_name().into_string() else { continue };
                let name = if name.is_empty() { own } else { format!("{name}/{own}") };
                match entry.metadata() {
                    Ok(about) if about.is_dir() => look(&entry.path(), &name, found)?,
                    Ok(about) if about.is_file() && !name.ends_with(ARRIVING) => found.push((name, about.len())),
                    // Removed meanwhile
                    Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                    _ => {}
                }
            }
            Ok(())
        }
        let mut found = Vec::new();
        let folder = start.rsplit_once('/').map_or("", |(folder, _)| folder);
        look(&if folder.is_empty() { self.0.clone() } else { self.at(folder) }, folder, &mut found)?;
        found.retain(|(name, _)| name.starts_with(start));
        Ok(found)
    }

    fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()> {
        let to = self.at(name);
        let folder = to.parent().ok_or_else(Problem::gone)?;
        fs::create_dir_all(folder)?;
        let arriving = self.at(&format!("{name}{ARRIVING}"));
        let mut write = || -> Result<()> {
            let mut file = File::create(&arriving)?;
            copy(&mut from.open()?, &mut file, went)?;
            // Also on a disk that's pulled out right after
            file.sync_all()?;
            fs::rename(&arriving, &to)?;
            #[cfg(unix)]
            File::open(folder)?.sync_all()?;
            Ok(())
        };
        write().inspect_err(|_| {
            // quiet: why it failed is what counts, and it's never listed
            let _ = fs::remove_file(&arriving);
        })
    }

    fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
        let from = Slice::all(&self.at(name))?;
        if from.size > most {
            return Err(problem("damaged"));
        }
        copy(&mut from.open()?, &mut File::create_new(into)?, went)
    }

    fn remove(&self, name: &str) -> Result<()> {
        match fs::remove_file(self.at(name)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }

    fn free(&self) -> Result<Option<u64>> {
        // The disk is there before the folder is
        let there = self.0.ancestors().find(|folder| folder.is_dir()).unwrap_or(&self.0);
        Ok(Some(fs4::available_space(there)?))
    }
}
