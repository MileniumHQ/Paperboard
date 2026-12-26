//! Files of a place as one zip, packed while it's sent.
use std::{
    collections::HashSet,
    fs::File,
    io::{self, Write},
    sync::Arc,
};

use jiff::{Timestamp, tz::TimeZone};
use paper::{
    FileInfo,
    files::{Source, Why},
};
use tokio::{io::AsyncWriteExt, sync::mpsc, task::spawn_blocking};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

use crate::{
    Problem, Result, WORDS,
    folder::{Folder, PieceKind, join, numbered, outermost, split},
};

/// What's packed goes on in pieces of this size.
const PIECE: usize = 64 * 1024;

/// Packs what's written in pieces for someone who sends them on.
struct Out(mpsc::Sender<Vec<u8>>);

impl Write for Out {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        // Nobody wants it anymore
        self.0.blocking_send(bytes.into()).map_err(|_| io::ErrorKind::BrokenPipe)?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub fn zip(place: Arc<Folder>, paths: Vec<String>, lang: String) -> Source {
    let name = match paths.as_slice() {
        [path] => split(path).1.to_string(),
        _ => WORDS.get(&lang, "archive", &[]),
    };
    let info = FileInfo { name: format!("{name}.zip"), ..Default::default() };
    Source::made(info, move |mut out| async move {
        let (send, mut packed) = mpsc::channel(4);
        let pack = spawn_blocking(move || pack(&place, &paths, io::BufWriter::with_capacity(PIECE, Out(send))));
        while let Some(bytes) = packed.recv().await {
            out.write_all(&bytes).await.map_err(|error| error.to_string())?;
        }
        pack.await.map_err(|error| error.to_string())?.map_err(|why| -> Why { why.say(&lang) })
    })
}

pub fn pack(place: &Folder, paths: &[String], out: impl Write) -> Result<()> {
    let failed = |error: zip::result::ZipError| Problem::from(io::Error::from(error));
    let mut zip = ZipWriter::new_stream(out);
    let mut names = HashSet::new();
    for path in outermost(paths) {
        // Two from different folders can have one name
        let (folder, name) = split(path);
        let top = (1..).map(|number| numbered(name, number)).find(|name| names.insert(name.to_lowercase())).unwrap_or_default();
        place.pieces(path, &mut |piece| {
            let name = format!("{top}{}", &piece.path[name.len()..]);
            // Its size is only known once it's through
            let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated).large_file(true);
            let time = Timestamp::from_millisecond(piece.modified as i64).ok().map(|time| time.to_zoned(TimeZone::system()).datetime());
            let time = time.and_then(|time| time.try_into().ok()).unwrap_or_default();
            let options = options.last_modified_time(time);
            match &piece.kind {
                PieceKind::Folder => zip.add_directory(name, options).map_err(failed),
                PieceKind::Link(leads) => zip.add_symlink(name, leads, options).map_err(failed),
                PieceKind::File => {
                    let full = place.at(&join(folder, &piece.path))?;
                    zip.start_file(name, options.unix_permissions(mode(&full)?)).map_err(failed)?;
                    let mut file = File::open(&full).map_err(|error| Problem::from(error).of(&piece.path))?;
                    io::copy(&mut file, &mut zip)?;
                    Ok(())
                }
            }
        })?;
    }
    Ok(zip.finish().map_err(failed)?.flush()?)
}

#[cfg(unix)]
fn mode(path: &std::path::Path) -> Result<u32> {
    use std::os::unix::fs::PermissionsExt;
    Ok(path.metadata()?.permissions().mode())
}

#[cfg(not(unix))]
fn mode(_: &std::path::Path) -> Result<u32> {
    Ok(0o644)
}
