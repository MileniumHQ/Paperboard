//! JSON files that hold what must not be lost.
use std::{fs, io, path::Path};

use serde::{Serialize, de::DeserializeOwned};

/// What's in a file, or `None` when there's no such file.
pub fn load<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    match fs::read(path) {
        Ok(text) => Ok(Some(serde_json::from_slice(&text)?)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Replaces a file whole: whatever happens meanwhile, it holds either the old or the new. Only this
/// person can read it.
pub fn save(path: &Path, value: &impl Serialize) -> io::Result<()> {
    write(path, |file| serde_json::to_writer_pretty(file, value))
}

/// The same for one that's long, and that nobody reads.
pub fn save_dense(path: &Path, value: &impl Serialize) -> io::Result<()> {
    write(path, |file| serde_json::to_writer(file, value))
}

/// The same for what isn't one value.
pub fn write(path: &Path, value: impl FnOnce(&mut io::BufWriter<&fs::File>) -> serde_json::Result<()>) -> io::Result<()> {
    let folder = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(folder)?;
    let new = path.with_extension("new");
    let mut options = fs::File::options();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options.open(&new)?;
    let mut writer = io::BufWriter::new(&file);
    value(&mut writer)?;
    // What's left in it would be written when it's dropped, and an error then lost
    io::Write::flush(&mut writer)?;
    drop(writer);
    file.sync_all()?;
    fs::rename(new, path)
}
