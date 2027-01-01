//! An archive: a gzipped tar with each file under `files/`, cut into parts that are the `.tar.gz` again
//! when put together. It's gzipped in sections that begin with a file each, so a file comes back without
//! the rest. Links are never in one.
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use flate2::{
    Compression,
    read::{GzDecoder, MultiGzDecoder},
    write::GzEncoder,
};
use paper::problem::{Problem, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    News,
    format::{FILES, List, Listed, Part, Seen, hex, is_in, is_path},
    problem,
    shelf::Slice,
};

const INSIDE: &str = "files/";
/// A section ends with the file that takes it past this.
const SECTION: u64 = 4 << 20;
/// One that fails costs little, one file needs little, and every place takes it.
pub const PART: u64 = 64 << 20;

/// What was found to back up.
#[derive(Default)]
pub struct Found {
    pub files: Vec<Seen>,
    pub folders: Vec<String>,
    /// What can't be read.
    pub left_out: Vec<String>,
}

fn millis(time: io::Result<SystemTime>) -> f64 {
    let since = time.ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
    // As Node does it, so that v0.5's times are the same ones
    since.as_secs() as f64 * 1000. + f64::from(since.subsec_nanos()) / 1e6
}

pub fn seen(path: String, about: &fs::Metadata) -> Seen {
    let modified = millis(about.modified());
    #[cfg(unix)]
    let (changed, mode) = {
        use std::os::unix::fs::MetadataExt;
        (about.ctime() as f64 * 1000. + about.ctime_nsec() as f64 / 1e6, about.mode() & 0o777)
    };
    #[cfg(not(unix))]
    let (changed, mode) = (modified, 0o644);
    Seen { path, size: about.len(), modified, changed, mode }
}

pub fn at(root: &Path, path: &str) -> PathBuf {
    if path.is_empty() { root.into() } else { path.split('/').fold(root.into(), |all, name| all.join(name)) }
}

/// Every file and folder in these paths, but for what's left out: whole paths, or names anywhere.
pub fn look(root: &Path, paths: &[String], exclude: &[String], skip: &[String]) -> Result<Found> {
    let mut found = Found::default();
    let mut open: Vec<String> = paths.to_vec();
    for path in paths {
        if let Err(error) = fs::symlink_metadata(at(root, path)) {
            return Err(Problem::from(error));
        }
    }
    while let Some(path) = open.pop() {
        let own = at(root, &path);
        let about = match fs::symlink_metadata(&own) {
            // Gone since its folder was read
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            about => about?,
        };
        if about.is_file() {
            found.files.push(seen(path, &about));
            if found.files.len() > FILES {
                return Err(problem("tooLarge"));
            }
            continue;
        }
        if about.is_symlink() {
            found.left_out.push(path);
            continue;
        }
        if !about.is_dir() {
            continue;
        }
        let inside = match fs::read_dir(&own) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            // Without the whole of it there's no backup
            Err(error) if path.is_empty() => return Err(error.into()),
            Err(_) => {
                found.left_out.push(path);
                continue;
            }
            Ok(inside) => inside,
        };
        for entry in inside {
            let name = entry?.file_name();
            let is_text = name.to_str().is_some_and(is_path);
            let name = name.to_string_lossy();
            let inner = if path.is_empty() { name.to_string() } else { format!("{path}/{name}") };
            if !is_text {
                found.left_out.push(inner);
            } else if !skip.iter().any(|out| *out == name) && !exclude.contains(&inner) {
                open.push(inner);
            }
        }
        if !path.is_empty() {
            found.folders.push(path);
        }
    }
    found.files.sort_by(|a, b| a.path.cmp(&b.path));
    found.folders.sort();
    Ok(found)
}

// Packing

/// A file that counts, and digests each part of it.
struct Parts {
    file: File,
    done: Vec<Part>,
    size: u64,
    sum: Sha256,
}

impl Parts {
    fn written(&self) -> u64 {
        self.done.len() as u64 * PART + self.size
    }

    fn end(&mut self) {
        if self.size > 0 {
            self.done.push(Part { size: self.size, sha256: hex(self.sum.finalize_reset()) });
            self.size = 0;
        }
    }
}

impl Write for Parts {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let fits = bytes.len().min((PART - self.size) as usize);
        let wrote = self.file.write(&bytes[..fits])?;
        self.sum.update(&bytes[..wrote]);
        self.size += wrote as u64;
        if self.size == PART {
            self.end();
        }
        Ok(wrote)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

struct Sections {
    /// Only gone while the next one begins.
    open: Option<GzEncoder<Parts>>,
    starts: Vec<u64>,
}

impl Sections {
    fn next(&mut self) -> io::Result<()> {
        if let Some(ended) = self.open.take() {
            let parts = ended.finish()?;
            self.starts.push(parts.written());
            self.open = Some(GzEncoder::new(parts, Compression::default()));
        }
        Ok(())
    }

    fn open(&mut self) -> io::Result<&mut GzEncoder<Parts>> {
        self.open.as_mut().ok_or_else(|| io::Error::other("the archive broke off"))
    }
}

impl Write for Sections {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.open()?.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.open()?.flush()
    }
}

/// Gives exactly as much as was said of a file, whatever happens to it meanwhile.
struct Exact<'a> {
    file: BufReader<File>,
    left: u64,
    sum: Sha256,
    broken: bool,
    went: &'a mut dyn FnMut(u64) -> Result<()>,
    stopped: Option<Problem>,
}

impl Read for Exact<'_> {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        let most = into.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let into = &mut into[..most];
        let mut read = 0;
        if !self.broken && most > 0 {
            read = self.file.read(into).unwrap_or(0);
            self.broken = read == 0;
        }
        if self.broken {
            into.fill(0);
            read = most;
        }
        self.sum.update(&into[..read]);
        self.left -= read as u64;
        if let Err(stopped) = (self.went)(read as u64) {
            self.stopped = Some(stopped);
            return Err(io::Error::other("stopped"));
        }
        Ok(read)
    }
}

#[derive(Default)]
pub struct Packed {
    pub files: Vec<Listed>,
    pub parts: Vec<Part>,
    pub sections: Vec<u64>,
    pub left_out: Vec<String>,
}

/// Packs these files as they are when they're read. One that went meanwhile isn't in it.
pub fn pack(root: &Path, files: &[Seen], to: &Path, archive: usize, went: &mut News<'_>) -> Result<Packed> {
    let mut packed = Packed::default();
    if files.is_empty() {
        return Ok(packed);
    }
    let parts = Parts { file: File::create_new(to)?, done: Vec::new(), size: 0, sum: Sha256::new() };
    let mut tar = tar::Builder::new(Sections { open: Some(GzEncoder::new(parts, Compression::default())), starts: vec![0] });
    let (mut done, mut section) = (0, 0);
    for Seen { path, .. } in files {
        let own = at(root, path);
        // Once more for one that's written to just then
        for again in [true, false] {
            let file = match File::open(&own) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                    packed.left_out.push(path.clone());
                    break;
                }
                file => file?,
            };
            let now = seen(path.clone(), &file.metadata()?);
            if section >= SECTION {
                tar.get_mut().next()?;
                section = 0;
            }
            let mut header = tar::Header::new_gnu();
            header.set_size(now.size);
            header.set_mode(now.mode);
            header.set_mtime((now.modified / 1000.) as u64);
            header.set_entry_type(tar::EntryType::Regular);
            let mut count = |more| {
                done += more;
                went(done)
            };
            let file = BufReader::with_capacity(1 << 20, file);
            let mut exact = Exact { file, left: now.size, sum: Sha256::new(), broken: false, went: &mut count, stopped: None };
            let wrote = tar.append_data(&mut header, format!("{INSIDE}{path}"), &mut exact);
            if let Some(stopped) = exact.stopped {
                return Err(stopped);
            }
            wrote?;
            section += now.size;
            if !exact.broken {
                let section = tar.get_ref().starts.len() - 1;
                packed.files.push(Listed { seen: now, sha256: hex(exact.sum.finalize()), archive, section });
                break;
            }
            if !again {
                packed.left_out.push(path.clone());
            }
        }
    }
    let Sections { open, starts } = tar.into_inner()?;
    let mut parts = open.ok_or_else(|| problem("damaged"))?.finish()?;
    parts.end();
    (packed.parts, packed.sections) = (parts.done, starts);
    Ok(packed)
}

pub fn digest(file: &Path, went: &mut News<'_>) -> Result<String> {
    let mut sum = Sha256::new();
    crate::shelf::copy(&mut File::open(file)?, &mut Hashing(&mut sum), went)?;
    Ok(hex(sum.finalize()))
}

struct Hashing<'a>(&'a mut Sha256);

impl Write for Hashing<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

// Unpacking

/// Writes these files into a folder, from the parts of their archive that some sections of it are. Each
/// has to be what its list says.
pub fn unpack(from: &[Slice], wanted: &[&Listed], into: &Path) -> Result<()> {
    let mut left: HashMap<&str, &Listed> = wanted.iter().map(|file| (file.seen.path.as_str(), *file)).collect();
    let mut bytes: Box<dyn Read> = Box::new(io::empty());
    for slice in from {
        bytes = Box::new(bytes.chain(slice.open()?));
    }
    let mut tar = tar::Archive::new(MultiGzDecoder::new(BufReader::with_capacity(1 << 20, bytes)));
    let damaged = |_| problem("damaged");
    for entry in tar.entries().map_err(damaged)? {
        let mut entry = entry.map_err(damaged)?;
        let name = String::from_utf8(entry.path_bytes().into_owned()).unwrap_or_default();
        // One that a file is in twice has it whole the second time
        let Some(file) = name.strip_prefix(INSIDE).and_then(|name| left.get(name).copied()).filter(|file| file.seen.size == entry.size()) else { continue };
        let to = at(into, &file.seen.path);
        if let Some(folder) = to.parent() {
            fs::create_dir_all(folder)?;
        }
        let mut sum = Sha256::new();
        let mut out = io::BufWriter::with_capacity(1 << 20, File::create(&to)?);
        let mut buffer = vec![0; 1 << 16];
        loop {
            let length = entry.read(&mut buffer).map_err(damaged)?;
            if length == 0 {
                break;
            }
            sum.update(&buffer[..length]);
            out.write_all(&buffer[..length])?;
        }
        let out = out.into_inner().map_err(|error| Problem::from(error.into_error()))?;
        if hex(sum.finalize()) != file.sha256 {
            continue;
        }
        #[cfg(unix)]
        out.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(file.seen.mode | 0o200))?;
        out.set_modified(UNIX_EPOCH + Duration::from_secs_f64(file.seen.modified.max(0.) / 1000.))?;
        left.remove(file.seen.path.as_str());
        if left.is_empty() {
            return Ok(());
        }
    }
    Err(problem("damaged"))
}

/// What's in an archive from before v0.5, which has a `data.json` beside its files and no list. Those
/// that `wanted` says are written into the folder.
pub fn unpack_old(archive: &Path, into: Option<&Path>, wanted: impl Fn(&str) -> bool) -> Result<List> {
    let damaged = |_| problem("damaged");
    let mut tar = tar::Archive::new(GzDecoder::new(BufReader::with_capacity(1 << 20, File::open(archive)?)));
    let (mut data, mut files, mut folders) = (Value::Null, Vec::new(), Vec::new());
    for entry in tar.entries().map_err(damaged)? {
        let mut entry = entry.map_err(damaged)?;
        let name = String::from_utf8(entry.path_bytes().into_owned()).unwrap_or_default();
        let name = name.trim_end_matches('/');
        if name == "data.json" {
            data = serde_json::from_reader(&mut entry).map_err(|_| problem("damaged"))?;
            continue;
        }
        let kind = entry.header().entry_type();
        let Some(path) = name.strip_prefix(INSIDE).filter(|path| is_path(path) && (kind.is_file() || kind.is_dir())) else { continue };
        let into = into.filter(|_| wanted(path)).map(|folder| at(folder, path));
        if kind.is_dir() {
            folders.push(path.to_string());
            if let Some(folder) = into {
                fs::create_dir_all(folder)?;
            }
            continue;
        }
        let modified = entry.header().mtime().map_err(damaged)?;
        if let Some(to) = into {
            if let Some(folder) = to.parent() {
                fs::create_dir_all(folder)?;
            }
            let mut file = File::create(to)?;
            let wrote = io::copy(&mut entry, &mut file)?;
            if wrote != entry.size() {
                return Err(problem("damaged"));
            }
            file.set_modified(UNIX_EPOCH + Duration::from_secs(modified))?;
        }
        let modified = modified as f64 * 1000.;
        let seen = Seen { path: path.into(), size: entry.size(), modified, changed: modified, mode: 0o644 };
        files.push(Listed { seen, sha256: String::new(), archive: 0, section: 0 });
    }
    Ok(List::new(0., data, Vec::new(), folders, files))
}

/// Of the paths, those that aren't in another.
pub fn wants<'a>(only: Option<&'a [String]>) -> impl Fn(&str) -> bool + 'a {
    move |path| only.is_none_or(|only| only.iter().any(|folder| is_in(path, folder)))
}
