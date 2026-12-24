//! Files on their way: to a window that shows or saves them, from a window to a panel, and from one
//! computer to another. It's one thing each time. Whoever wants a file asks for it by its name, with
//! `ViewMessage::Fetch`, and gets its bytes on a stream. A file that's asked for by a panel's window
//! and is on another computer passes through the panel here, which is why no window has to know where
//! anything is.
//!
//! - A name is `<computer>/<name>`, and what comes after the computer is of its panel's making.
//! - A file that a window has, such as one that was dropped on it, is `<computer>/@<view>/<name>`.
//! - What's fetched doesn't have to be a file on a disk: a panel can make it while it's sent. One
//!   that's `live` goes on for as long as someone wants it, such as what a folder holds.
//! - Where a connection breaks, it goes on from there once there's another. A live one begins anew.
use std::{
    collections::HashMap,
    io::{self, SeekFrom},
    path::Path,
    pin::Pin,
    time::{Duration, Instant, UNIX_EPOCH},
};

use tokio::{
    fs::File,
    io::{AsyncRead, AsyncReadExt, AsyncSeekExt, DuplexStream},
    sync::{mpsc, watch},
    task::JoinHandle,
    time::timeout,
};

use crate::{FileInfo, Frame, FrameKind, ViewMessage, link::Sender, message::WORDS};

/// One end of a stream: a view or line, and its number there.
pub type At = (u64, u32);

/// Whoever fetches numbers the stream, apart from the terminals' and from those of the other side.
/// This is for the one who opened the view or line, so also for windows.
pub const OPENER: u32 = 1 << 30;
/// And this for whoever it was opened to.
pub const OPENED: u32 = 1 << 31;
/// Before the name of what a window has.
pub(crate) const WINDOWS: char = '@';

const PIECE: usize = 64 * 1024;
/// How much may be under way, unconfirmed, at first and in the end: what gets there within `BEHIND`,
/// so that on a slow connection anything else that's said still arrives soon.
const FIRST: u64 = 256 * 1024;
const LEAST: u64 = 64 * 1024;
const MOST: u64 = 8 * 1024 * 1024;
const BEHIND: Duration = Duration::from_millis(250);
/// How long nothing may come before it's given up. A connection that broke has to be back by then.
const PATIENCE: Duration = Duration::from_secs(60);

/// Why there's no file, for whoever wants it, in their language.
pub type Why = String;

fn say(lang: &str, key: &str) -> Why {
    WORDS.get(lang, &format!("files.{key}"), &[])
}

type Making = Pin<Box<dyn Future<Output = Result<(), Why>> + Send>>;

enum Body {
    File { file: File, length: u64 },
    Made { from: DuplexStream, making: Making },
}

/// Something to send.
pub struct Source {
    pub info: FileInfo,
    body: Body,
}

impl Source {
    /// A file on this computer, or this part of it.
    pub async fn open(path: &Path, from: u64, upto: Option<u64>) -> io::Result<Self> {
        let mut file = File::open(path).await?;
        let about = file.metadata().await?;
        if !about.is_file() {
            return Err(io::ErrorKind::IsADirectory.into());
        }
        if from > 0 {
            file.seek(SeekFrom::Start(from)).await?;
        }
        let modified = about.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |time| time.as_millis() as u64);
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let length = upto.unwrap_or(u64::MAX).min(about.len()).saturating_sub(from);
        Ok(Self { info: FileInfo { name, size: Some(about.len()), modified, live: false }, body: Body::File { file, length } })
    }

    /// One that `make` writes while it's sent, no faster than it gets there.
    pub fn made<F: Future<Output = Result<(), Why>> + Send + 'static>(info: FileInfo, make: impl FnOnce(DuplexStream) -> F) -> Self {
        let (to, from) = tokio::io::duplex(PIECE);
        Self { info, body: Body::Made { from, making: Box::pin(make(to)) } }
    }
}

/// Sends all of it, with no more under way than is wise.
async fn pump(mut from: impl AsyncRead + Unpin, mut taken: watch::Receiver<u64>, send: impl Fn(&[u8])) -> io::Result<()> {
    let (mut sent, mut room) = (0, FIRST);
    // Something that was sent, to see how long it takes to get there
    let mut mark: Option<(u64, Instant)> = None;
    let mut piece = vec![0; PIECE];
    loop {
        loop {
            let there = *taken.borrow_and_update();
            if let Some((upto, since)) = mark
                && there >= upto
            {
                let wise = room as f64 * (BEHIND.as_secs_f64() / since.elapsed().as_secs_f64().max(0.001)).clamp(0.5, 2.);
                (room, mark) = ((wise as u64).clamp(LEAST, MOST), None);
            }
            if sent < there.saturating_add(room) {
                break;
            }
            if taken.changed().await.is_err() {
                return Ok(());
            }
        }
        match from.read(&mut piece).await? {
            0 => return Ok(()),
            length => {
                send(&piece[..length]);
                sent += length as u64;
                mark.get_or_insert_with(|| (sent, Instant::now()));
            }
        }
    }
}

/// Sends a file to whoever asked for it, until it's dropped. Also for a window that has one.
pub struct Sending {
    taken: watch::Sender<u64>,
    task: JoinHandle<()>,
}

impl Sending {
    pub fn start(sender: Sender, at: At, source: impl Future<Output = Result<Source, Why>> + Send + 'static) -> Self {
        let (taken, heard) = watch::channel(0);
        let task = tokio::spawn(async move {
            let (view, stream) = at;
            let say = |message: &ViewMessage| sender.send(Frame::json(FrameKind::View, view, message));
            let sent = async {
                let Source { info, body } = source.await?;
                say(&ViewMessage::File { stream, info });
                let send = |bytes: &[u8]| sender.send(Frame::stream(view, stream, bytes));
                match body {
                    Body::File { file, length } => pump(file.take(length), heard, send).await.map_err(|error| error.to_string()),
                    Body::Made { from, making } => {
                        let pump = async { pump(from, heard, send).await.map_err(|error| error.to_string()) };
                        tokio::try_join!(making, pump).map(drop)
                    }
                }
            };
            match sent.await {
                Ok(()) => sender.send(Frame::stream(view, stream, &[])),
                Err(why) => say(&ViewMessage::NoFile { stream, why }),
            }
        });
        Self { taken, task }
    }

    /// So much more got there.
    pub fn taken(&self, bytes: u64) {
        self.taken.send_modify(|taken| *taken += bytes);
    }
}

impl Drop for Sending {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// What a panel hears of a file that it fetches.
pub(crate) enum Piece {
    Info(FileInfo),
    Bytes(At, Vec<u8>),
    End,
    Failed(Why),
}

pub(crate) enum To {
    /// Whoever asked for it shows or saves it.
    Stream(At),
    /// This panel uses it.
    Own(mpsc::UnboundedSender<Piece>),
}

/// A file that's somewhere else.
pub struct Wanted {
    pub(crate) file: String,
    pub(crate) from: u64,
    pub(crate) upto: Option<u64>,
    pub(crate) lang: String,
    pub(crate) to: To,
}

/// Gets files from other computers and from windows. It can be sent wherever that's needed, and
/// works for as long as the panel reads its events.
#[derive(Clone)]
pub struct Fetcher {
    pub(crate) orders: mpsc::UnboundedSender<Wanted>,
    pub(crate) sender: Sender,
}

impl Fetcher {
    /// `file` with the computer it's on. Fails in this language.
    pub async fn get(&self, file: String, lang: &str) -> Result<Incoming, Why> {
        let (to, mut pieces) = mpsc::unbounded_channel();
        let gone = || say(lang, "slow");
        self.orders.send(Wanted { file, from: 0, upto: None, lang: lang.into(), to: To::Own(to) }).map_err(|_| gone())?;
        match timeout(PATIENCE, pieces.recv()).await {
            Ok(Some(Piece::Info(info))) => Ok(Incoming { info, pieces, sender: self.sender.clone(), lang: lang.into() }),
            Ok(Some(Piece::Failed(why))) => Err(why),
            _ => Err(gone()),
        }
    }
}

/// A file on its way here. Dropping it stops that.
pub struct Incoming {
    pub info: FileInfo,
    pieces: mpsc::UnboundedReceiver<Piece>,
    sender: Sender,
    lang: String,
}

impl Incoming {
    /// The next of its bytes, or `None` after the last.
    pub async fn next(&mut self) -> Result<Option<Vec<u8>>, Why> {
        loop {
            match timeout(PATIENCE, self.pieces.recv()).await {
                Ok(Some(Piece::Bytes((view, stream), bytes))) => {
                    self.sender.send(Frame::json(FrameKind::View, view, &ViewMessage::Drawn { stream, bytes: bytes.len() as u64 }));
                    return Ok(Some(bytes));
                }
                Ok(Some(Piece::End)) => return Ok(None),
                Ok(Some(Piece::Failed(why))) => return Err(why),
                Ok(Some(Piece::Info(_))) => {}
                Ok(None) | Err(_) => return Err(say(&self.lang, "slow")),
            }
        }
    }
}

/// One that's asked for at one end and is at another.
struct Passing {
    wanted: Wanted,
    /// Where it comes from now. `None` while there's no way there.
    at: Option<At>,
    got: u64,
    info: Option<FileInfo>,
}

impl Passing {
    /// False when nobody wants it anymore.
    fn tell(&self, sender: &Sender, piece: Piece) -> bool {
        let (view, stream) = match &self.wanted.to {
            To::Own(own) => return own.send(piece).is_ok(),
            To::Stream(at) => *at,
        };
        let say = |message| Frame::json(FrameKind::View, view, &message);
        sender.send(match piece {
            Piece::Info(info) => say(ViewMessage::File { stream, info }),
            Piece::Bytes(_, bytes) => Frame::stream(view, stream, &bytes),
            Piece::End => Frame::stream(view, stream, &[]),
            Piece::Failed(why) => say(ViewMessage::NoFile { stream, why }),
        });
        true
    }

    fn stop(&self, sender: &Sender) {
        if let Some((view, stream)) = self.at {
            sender.send(Frame::json(FrameKind::View, view, &ViewMessage::Unwatch { stream }));
        }
    }
}

/// How to get to a file.
pub(crate) enum Way {
    /// It's asked for on this view or line, by this name, with a number that has this in it.
    By(u64, u32, String),
    /// There's none now.
    Wait,
    /// And there won't be.
    Never,
}

/// What passes through a panel, and what it sends.
#[derive(Default)]
pub(crate) struct Files {
    sending: HashMap<At, Sending>,
    passing: Vec<Passing>,
    last: u32,
}

impl Files {
    pub fn send(&mut self, sender: Sender, by: At, source: impl Future<Output = Result<Source, Why>> + Send + 'static) {
        self.sending.retain(|_, own| !own.task.is_finished());
        self.sending.insert(by, Sending::start(sender, by, source));
    }

    /// `begin` asks for it.
    pub fn want(&mut self, wanted: Wanted) {
        self.passing.push(Passing { wanted, at: None, got: 0, info: None });
    }

    /// The computers that there's something to get from, for this panel itself.
    pub fn needed(&self) -> impl Iterator<Item = &str> {
        self.passing.iter().filter(|own| matches!(own.wanted.to, To::Own(_))).filter_map(|own| Some(own.wanted.file.split_once('/')?.0))
    }

    /// Asks for all that isn't on its way, where there's a way now.
    pub fn begin(&mut self, sender: &Sender, way: impl Fn(&str) -> Way) {
        let last = &mut self.last;
        self.passing.retain_mut(|own| {
            if own.at.is_some() {
                return true;
            }
            let lang = &own.wanted.lang;
            let (view, side, file) = match way(&own.wanted.file) {
                Way::By(view, side, file) => (view, side, file),
                Way::Wait => return true,
                Way::Never => {
                    own.tell(sender, Piece::Failed(say(lang, "gone")));
                    return false;
                }
            };
            if own.info.as_ref().is_some_and(|info| info.live) {
                (own.got, own.info) = (0, None);
            } else if own.got > 0 && own.info.as_ref().is_none_or(|info| info.size.is_none()) {
                own.tell(sender, Piece::Failed(say(lang, "slow")));
                return false;
            }
            *last = (*last + 1) % OPENER;
            let stream = *last | side;
            own.at = Some((view, stream));
            let fetch = ViewMessage::Fetch { stream, file, from: own.wanted.from + own.got, upto: own.wanted.upto, lang: lang.clone() };
            sender.send(Frame::json(FrameKind::View, view, &fetch));
            true
        });
    }

    /// This view or line is gone, or begins anew.
    pub fn gone(&mut self, sender: &Sender, view: u64) {
        self.sending.retain(|at, _| at.0 != view);
        self.passing.retain_mut(|own| {
            if own.at.is_some_and(|at| at.0 == view) {
                own.at = None;
            }
            let stays = !matches!(own.wanted.to, To::Stream(at) if at.0 == view);
            if !stays {
                own.stop(sender);
            }
            stays
        });
    }

    /// False when it isn't about a file.
    pub fn hear(&mut self, sender: &Sender, view: u64, message: &ViewMessage) -> bool {
        let to = |stream: u32| move |own: &Passing| matches!(own.wanted.to, To::Stream(at) if at == (view, stream));
        match message {
            ViewMessage::Drawn { stream, bytes } => {
                if let Some(own) = self.sending.get(&(view, *stream)) {
                    own.taken(*bytes);
                } else if let Some(own) = self.passing.iter().find(|own| to(*stream)(own)) {
                    if let Some((there, stream)) = own.at {
                        sender.send(Frame::json(FrameKind::View, there, &ViewMessage::Drawn { stream, bytes: *bytes }));
                    }
                } else {
                    return stream & (OPENER | OPENED) != 0;
                }
            }
            ViewMessage::Unwatch { stream } => {
                if self.sending.remove(&(view, *stream)).is_none() {
                    let Some(place) = self.passing.iter().position(to(*stream)) else { return stream & (OPENER | OPENED) != 0 };
                    self.passing.swap_remove(place).stop(sender);
                }
            }
            ViewMessage::File { stream, info } => {
                let Some(place) = self.from((view, *stream)) else { return true };
                let own = &mut self.passing[place];
                let known = own.info.replace(info.clone());
                let piece = match known {
                    None => Piece::Info(info.clone()),
                    Some(known) if known == *info => return true,
                    Some(_) => Piece::Failed(say(&own.wanted.lang, "changed")),
                };
                let failed = matches!(piece, Piece::Failed(_));
                if !own.tell(sender, piece) || failed {
                    self.passing.swap_remove(place).stop(sender);
                }
            }
            ViewMessage::NoFile { stream, why } => {
                if let Some(place) = self.from((view, *stream)) {
                    self.passing.swap_remove(place).tell(sender, Piece::Failed(why.clone()));
                }
            }
            _ => return false,
        }
        true
    }

    /// Bytes of one that passes through. None at all means that it's over. False when it isn't one.
    pub fn bytes(&mut self, sender: &Sender, at: At, bytes: &[u8]) -> bool {
        let Some(place) = self.from(at) else { return at.1 & (OPENER | OPENED) != 0 };
        if bytes.is_empty() {
            self.passing.swap_remove(place).tell(sender, Piece::End);
            return true;
        }
        let own = &mut self.passing[place];
        own.got += bytes.len() as u64;
        if !own.tell(sender, Piece::Bytes(at, bytes.into())) {
            self.passing.swap_remove(place).stop(sender);
        }
        true
    }

    fn from(&self, at: At) -> Option<usize> {
        self.passing.iter().position(|own| own.at == Some(at))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    #[tokio::test]
    async fn no_more_is_under_way_than_was_taken_for() {
        let (taken, heard) = watch::channel(0);
        let sent = Arc::new(Mutex::new(0));
        let own = sent.clone();
        let whole = 3 * FIRST;
        let task = tokio::spawn(pump(tokio::io::repeat(7).take(whole), heard, move |bytes| *own.lock().unwrap() += bytes.len() as u64));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(*sent.lock().unwrap(), FIRST);
        taken.send_modify(|taken| *taken = FIRST);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!((FIRST + LEAST..whole).contains(&*sent.lock().unwrap()) || *sent.lock().unwrap() == whole);
        taken.send_modify(|taken| *taken = whole);
        task.await.unwrap().unwrap();
        assert_eq!(*sent.lock().unwrap(), whole);
    }
}
