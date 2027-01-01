//! What a server wrote down of its runs.
use std::{
    collections::VecDeque,
    fs::{self, File},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use flate2::read::MultiGzDecoder;
use paper::{
    CONSOLE_LINES, ConsoleLineType, FileInfo,
    console::sent,
    files::{Source, Why},
    problem::Problem,
    styled::Styled,
};
use tokio::io::{AsyncWriteExt, DuplexStream};

use super::*;
use crate::words::{Log, Seen, WantedLog};

/// What the lines of one are fetched by: `log/<server>/<a WantedLog>`.
pub const FILE: &str = "log";
const PACKED: &str = ".gz";
/// How much of one is read at once, when it's packed and when it isn't.
const UNPACKED_MOST: u64 = 64 << 20;
const READ_MOST: u64 = 4 << 20;
/// How often it's seen whether there's more in one, and whether there are others.
const AGAIN: Duration = Duration::from_secs(1);

#[derive(Default)]
pub struct Logs {
    all: Vec<Log>,
    trouble: Option<String>,
    read: Option<Instant>,
}

impl Logs {
    pub fn stale(&mut self) {
        self.read = None;
    }
}

/// The newest first. There are none before a server ran.
fn all(folder: &Path) -> Result<Vec<Log>> {
    let files = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        files => files?,
    };
    let mut all = Vec::new();
    for file in files {
        let (file, name) = file.map(|file| (file.metadata(), file.file_name().to_string_lossy().into_owned()))?;
        let is_one = name.strip_suffix(PACKED).unwrap_or(&name).ends_with(".log");
        // quiet: one that's gone by now isn't there
        if let Some(about) = file.ok().filter(|about| is_one && about.is_file()) {
            let modified = about.modified()?.duration_since(UNIX_EPOCH)?.as_millis() as u64;
            all.push(Log { name, modified, size: about.len() });
        }
    }
    all.sort_by(|a, b| (b.modified, &b.name).cmp(&(a.modified, &a.name)));
    Ok(all)
}

/// Where one is in the server's folder.
pub fn place_of(folder: &str, name: &str) -> String {
    if folder.is_empty() { name.into() } else { format!("{folder}/{name}") }
}

/// Where the newest one is.
pub fn newest(folder: &Path) -> Result<Option<PathBuf>> {
    Ok(all(folder)?.first().map(|own| folder.join(&own.name)))
}

impl Server {
    /// Someone looks at which there are. Returns when to do so again.
    pub fn watch_logs(&mut self) -> Option<Duration> {
        let (folder, _) = self.runs()?.logs(self.saved.text("version"))?;
        if let Some(ago) = self.logs.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        let (all, trouble) = match all(&self.folder.join(folder)) {
            Ok(all) => (all, None),
            Err(error) => (std::mem::take(&mut self.logs.all), Some(format!("{error:#}"))),
        };
        self.known.news |= self.logs.read.is_none() || (&all, &trouble) != (&self.logs.all, &self.logs.trouble);
        self.logs = Logs { all, trouble, read: Some(Instant::now()) };
        Some(AGAIN)
    }

    pub(super) fn seen_logs(&self) -> Option<Seen> {
        self.logs.read?;
        Some(Seen::Logs { all: self.logs.all.clone(), trouble: self.logs.trouble.clone() })
    }

    /// The lines of one that have these words, as a console shows them, for as long as there can be more.
    pub fn log(&self, wanted: &str) -> Result<Source, Problem> {
        let WantedLog { name, find } = serde_json::from_str(wanted).map_err(|_| Problem::gone())?;
        let runs = self.runs().ok_or_else(Problem::gone)?;
        let (folder, now) = runs.logs(self.saved.text("version")).ok_or_else(Problem::gone)?;
        let path = self.files()?.at(&place_of(folder, &name))?;
        let follows = name == now;
        let reads = Reads { path, find: find.trim().to_lowercase(), runs, follows, at: None, born: None };
        Ok(Source::made(FileInfo { live: follows, ..Default::default() }, move |out| reads.run(out)))
    }
}

/// All of a log, or the end of a long one.
pub fn text_of(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut text = Vec::new();
    if path.to_string_lossy().ends_with(PACKED) {
        // It says nowhere how much is in it
        MultiGzDecoder::new(file).take(UNPACKED_MOST).read_to_end(&mut text)?;
    } else {
        let long = file.metadata()?.len() > READ_MOST;
        if long {
            file.seek(SeekFrom::End(-(READ_MOST as i64)))?;
        }
        file.take(READ_MOST).read_to_end(&mut text)?;
        if long {
            // The rest of a line
            text.drain(..text.iter().position(|byte| *byte == b'\n').map_or(0, |at| at + 1));
        }
    }
    let text = String::from_utf8_lossy(&text);
    Ok(text.lines().map(|line| Styled::read(line).text).collect::<Vec<_>>().join("\n"))
}

struct Reads {
    path: PathBuf,
    /// In small letters.
    find: String,
    runs: &'static dyn Runs,
    /// Its server still writes in it.
    follows: bool,
    /// How much of it was read.
    at: Option<u64>,
    /// When it was made. A server that starts puts another in its place.
    born: Option<SystemTime>,
}

impl Reads {
    async fn run(mut self, mut out: DuplexStream) -> Result<(), Why> {
        loop {
            let read = spawn_blocking(move || (self.more(), self));
            let more;
            (more, self) = read.await.map_err(|error| error.to_string())?;
            let more = more.map_err(|error| error.to_string())?;
            if out.write_all(more.as_bytes()).await.is_err() || !self.follows {
                return Ok(());
            }
            sleep(AGAIN).await;
        }
    }

    /// What's new since the last time, as a console gets it. All, once it's another file.
    fn more(&mut self) -> io::Result<String> {
        let mut file = match File::open(&self.path) {
            // The next one is about to be there
            Err(error) if self.at.is_some() && error.kind() == io::ErrorKind::NotFound => return Ok(String::new()),
            file => file?,
        };
        let about = file.metadata()?;
        // quiet: some disks don't say when
        let born = about.created().ok();
        let from = self.at.filter(|at| *at <= about.len() && born == self.born);
        if from == Some(about.len()) {
            return Ok(String::new());
        }
        let mut at = file.seek(SeekFrom::Start(from.unwrap_or_default()))?;
        let is_packed = self.path.to_string_lossy().ends_with(PACKED);
        let mut file = BufReader::new(if is_packed { Box::new(MultiGzDecoder::new(file)) as Box<dyn Read> } else { Box::new(file) });
        let (mut lines, mut line) = (VecDeque::new(), Vec::new());
        // What isn't a whole line yet is read the next time
        while file.read_until(b'\n', &mut line)? > 0 && (line.ends_with(b"\n") || !self.follows) {
            at += line.len() as u64;
            let own = Styled::read(String::from_utf8_lossy(&line).trim_end());
            line.clear();
            if own.text.trim().is_empty() || !own.text.to_lowercase().contains(&self.find) {
                continue;
            }
            lines.push_back(sent(self.runs.kind(&own.text), &own.to_string()));
            if lines.len() > CONSOLE_LINES {
                lines.pop_front();
            }
        }
        (self.at, self.born) = (Some(at), born);
        let clear = if from.is_none() { sent(ConsoleLineType::Clear, "") } else { String::new() };
        Ok(clear + &lines.into_iter().collect::<String>())
    }
}
