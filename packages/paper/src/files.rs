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
    path::{Path, PathBuf},
    pin::Pin,
    sync::Arc,
    time::{Duration, Instant, UNIX_EPOCH},
};

use tokio::{
    fs::{self, File},
    io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, DuplexStream},
    runtime::Handle,
    sync::{mpsc, watch},
    task::JoinHandle,
    time::timeout,
};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::{
    FileInfo, FileOffered, FilesOffered, Frame, FrameKind, ViewMessage,
    link::Sender,
    message::WORDS,
    panel::{Event, Panel},
};

/// One end of a stream: a view or line, and its number there.
pub type At = (u64, u32);

/// Whoever fetches numbers the stream, apart from the terminals' and from those of the other side.
/// This is for the one who opened the view or line, so also for windows.
pub const OPENER: u32 = 1 << 30;
/// And this for whoever it was opened to.
pub const OPENED: u32 = 1 << 31;
/// Before the name of what a window has.
pub(crate) const WINDOWS: char = '@';

/// Before the path of a file that a block gave, which the same panel on another computer may have as it is.
pub(crate) const GIVEN: char = '=';

const PIECE: usize = 256 * 1024;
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
        // On a slow line, whatever else goes over it doesn't have to wait for much
        let most = usize::try_from(room).map_or(PIECE, |room| room.min(PIECE));
        match from.read(&mut piece[..most]).await? {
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

impl Wanted {
    /// One for whoever asks for it here, and where its bytes will come.
    fn own(file: String, lang: &str) -> (Self, mpsc::UnboundedReceiver<Piece>) {
        let (to, pieces) = mpsc::unbounded_channel();
        (Self { file, from: 0, upto: None, lang: lang.into(), to: To::Own(to) }, pieces)
    }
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
        let (wanted, pieces) = Wanted::own(file, lang);
        self.orders.send(wanted).map_err(|_| say(lang, "slow"))?;
        Incoming::begin(pieces, self.sender.clone(), lang.into()).await
    }
}

/// A name for comparing: without case and accents, and with each number after its length.
pub fn natural(name: &str) -> String {
    let plain: Vec<char> = name.nfd().filter(|char| !is_combining_mark(*char)).flat_map(char::to_lowercase).collect();
    let mut out = String::with_capacity(plain.len() + 4);
    for run in plain.chunk_by(|a, b| a.is_ascii_digit() && b.is_ascii_digit()) {
        if run[0].is_ascii_digit() {
            let zeros = run.iter().take_while(|digit| **digit == '0').count().min(run.len() - 1);
            out.push('0');
            out.extend(char::from_u32((run.len() - zeros) as u32));
            out.extend(&run[zeros..]);
        } else {
            out.extend(run);
        }
    }
    out
}

/// A file on its way here. Dropping it stops that.
pub struct Incoming {
    pub info: FileInfo,
    pieces: mpsc::UnboundedReceiver<Piece>,
    sender: Sender,
    lang: String,
}

impl Incoming {
    async fn begin(mut pieces: mpsc::UnboundedReceiver<Piece>, sender: Sender, lang: String) -> Result<Self, Why> {
        match timeout(PATIENCE, pieces.recv()).await {
            Ok(Some(Piece::Info(info))) => Ok(Self { info, pieces, sender, lang }),
            Ok(Some(Piece::Failed(why))) => Err(why),
            _ => Err(say(&lang, "slow")),
        }
    }

    /// The first bytes of it, at most so many.
    pub async fn start(mut self, most: usize) -> Result<Vec<u8>, Why> {
        let mut start = Vec::new();
        while start.len() < most
            && let Some(bytes) = self.next().await?
        {
            start.extend(bytes);
        }
        start.truncate(most);
        Ok(start)
    }

    /// Writes it here, and puts it in place once it's whole. `got` hears how much there is, and
    /// letting go of its other end stops this.
    pub async fn save(mut self, path: PathBuf, got: watch::Sender<u64>) -> Result<(), Why> {
        let mut part = path.clone().into_os_string();
        part.push(".part");
        let part = PathBuf::from(part);
        let written = async {
            let mut file = File::create(&part).await.map_err(|error| error.to_string())?;
            let mut sum = 0;
            while let Some(bytes) = self.next().await? {
                file.write_all(&bytes).await.map_err(|error| error.to_string())?;
                sum += bytes.len() as u64;
                if got.send(sum).is_err() {
                    return Ok(false);
                }
            }
            file.sync_all().await.map_err(|error| error.to_string())?;
            Ok(true)
        };
        let whole = written.await;
        if whole == Ok(true) {
            return fs::rename(&part, &path).await.map_err(|error| error.to_string());
        }
        // quiet: when it couldn't even be made, there's nothing to take away
        let _ = fs::remove_file(&part).await;
        whole.map(drop)
    }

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

    /// The same for good: what came from there doesn't go on.
    pub fn lose(&mut self, sender: &Sender, view: u64) {
        self.passing.retain(|own| {
            let stays = own.at.is_none_or(|at| at.0 != view);
            if !stays {
                own.tell(sender, Piece::Failed(say(&own.wanted.lang, "gone")));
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

/// Gets what windows offer, by `everywhere::offered`, for a panel without `Everywhere`. It hears every event.
#[derive(Default)]
pub struct FromWindows(Files);

impl FromWindows {
    /// Gives back what isn't about a file.
    pub fn hear(&mut self, panel: &Panel, event: Event) -> Option<Event> {
        let sender = panel.sender();
        match event {
            Event::Wanted(wanted) => {
                self.0.want(wanted);
                self.0.begin(sender, |file| {
                    let windows = file.split_once('/').and_then(|(_, name)| name.strip_prefix(WINDOWS)?.split_once('/'));
                    windows.and_then(|(view, name)| Some(Way::By(view.parse().ok()?, OPENED, name.into()))).unwrap_or(Way::Never)
                });
                None
            }
            Event::Said { view, message } => (!self.0.hear(sender, view, &message)).then_some(Event::Said { view, message }),
            Event::Stream { view, stream, bytes } => (!self.0.bytes(sender, (view, stream), &bytes)).then_some(Event::Stream { view, stream, bytes }),
            Event::Closed { view } => {
                self.0.lose(sender, view);
                Some(Event::Closed { view })
            }
            event => Some(event),
        }
    }
}

/// Something of this window's computer, for a panel to fetch.
#[derive(Clone)]
pub enum Offered {
    Path(PathBuf),
    /// One that isn't on a disk.
    Bytes(FileInfo, Arc<[u8]>),
}

impl Offered {
    async fn open(self, from: u64, upto: Option<u64>) -> Result<Source, Why> {
        match self {
            Self::Path(path) => Source::open(&path, from, upto).await.map_err(|error| error.to_string()),
            Self::Bytes(info, bytes) => {
                let end = upto.map_or(bytes.len(), |upto| bytes.len().min(upto as usize));
                Ok(Source::made(info, move |mut to| async move {
                    let part = bytes.get(from as usize..end).unwrap_or_default();
                    to.write_all(part).await.map_err(|error| error.to_string())
                }))
            }
        }
    }
}

/// Files that are offered, and the folders they came in.
pub type Given = (Vec<(Offered, FileOffered)>, Vec<String>);

/// What goes between one view and its panel, at the window's end.
pub struct Window {
    view: u64,
    sender: Sender,
    /// Where it's done, as a window has no such place of its own.
    runtime: Handle,
    files: Files,
    offers: HashMap<String, Vec<Offered>>,
    last: u32,
}

impl Window {
    pub fn new(view: u64, sender: Sender, runtime: Handle) -> Self {
        Self { view, sender, runtime, files: Files::default(), offers: HashMap::new(), last: 0 }
    }

    /// Lets the panel fetch these, until it says that they're `Taken`.
    pub fn offer(&mut self, files: Vec<(Offered, FileOffered)>, folders: Vec<String>) -> FilesOffered {
        self.last += 1;
        let offer = self.last.to_string();
        let (own, files) = files.into_iter().enumerate().map(|(place, (own, file))| (own, FileOffered { file: format!("{offer}/{place}"), ..file })).unzip();
        self.offers.insert(offer.clone(), own);
        FilesOffered { offer, files, folders }
    }

    /// Takes back what was offered, for another view to offer it.
    pub fn take_back(&mut self, offered: FilesOffered) -> Option<Given> {
        let own = self.offers.remove(&offered.offer)?;
        Some((own.into_iter().zip(offered.files).collect(), offered.folders))
    }

    /// The panel may still want some of what was offered.
    pub fn has_offers(&self) -> bool {
        !self.offers.is_empty()
    }

    /// Asks the panel for a file.
    pub fn get(&mut self, file: String, lang: &str) -> impl Future<Output = Result<Incoming, Why>> + Send + 'static {
        let (wanted, pieces) = Wanted::own(file, lang);
        self.files.want(wanted);
        self.files.begin(&self.sender, |file| Way::By(self.view, OPENER, file.into()));
        Incoming::begin(pieces, self.sender.clone(), lang.into())
    }

    /// False when it isn't about a file.
    pub fn hear(&mut self, message: &ViewMessage) -> bool {
        let (stream, file, from, upto) = match message {
            ViewMessage::Fetch { stream, file, from, upto, .. } => (stream, file, from, upto),
            ViewMessage::Taken { offer, .. } => {
                self.offers.remove(offer);
                return true;
            }
            _ => return self.files.hear(&self.sender, self.view, message),
        };
        let own = file.split_once('/').and_then(|(offer, place)| self.offers.get(offer)?.get(place.parse::<usize>().ok()?)).cloned();
        let (from, upto) = (*from, *upto);
        let _entered = self.runtime.enter();
        // Only a panel that made the name up gets to see that
        self.files.send(self.sender.clone(), (self.view, *stream), async move { own.ok_or("no such file")?.open(from, upto).await });
        true
    }

    pub fn bytes(&mut self, stream: u32, bytes: &[u8]) -> bool {
        self.files.bytes(&self.sender, (self.view, stream), bytes)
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
