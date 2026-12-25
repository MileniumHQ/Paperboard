//! Asking a service things, from a thread that may wait for it.
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
    pin::Pin,
    sync::{
        Arc, LazyLock,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    task::{Context, Poll},
    time::{Duration, Instant},
};

use backups::{News, Slice, problem};
use bytes::Bytes;
use http_body::{Body, Frame, SizeHint};
use paper::problem::{Problem, Result};
use reqwest::{Client, Method, Response, header::RETRY_AFTER};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::{pin, runtime::Runtime, select, time::sleep};

use crate::word;

/// How much goes at once.
const PIECE: usize = 256 << 10;
/// How long nothing may go either way.
const STALLED: Duration = Duration::from_secs(90);
/// How often whoever waits hears how far it is.
const TICK: Duration = Duration::from_millis(100);
/// The most of an answer that isn't a file.
const TEXT: usize = 16 << 20;
/// How often one is asked that wants to be asked later, and how long that may be.
const TRIES: u32 = 4;
const LATER: u64 = 60;

/// Files are encrypted on their way, which is no work for the thread that runs everything else.
static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread().worker_threads(1).thread_name("online").enable_all().build().expect("a thread for online services")
});
static CLIENT: LazyLock<Client> = LazyLock::new(|| fetch::client().build().expect("a web client"));

/// Waits for this, on the thread that calls it. `waits` is called all the while, and can end it.
pub fn until<T>(done: impl Future<Output = T>, mut waits: impl FnMut() -> Result<()>) -> Result<T> {
    RUNTIME.block_on(async {
        pin!(done);
        loop {
            select! {
                biased;
                done = &mut done => return Ok(done),
                () = sleep(TICK) => waits()?,
            }
        }
    })
}

/// Part of a file, as a request sends it.
pub struct Sending {
    from: Option<io::Take<File>>,
    sent: Arc<AtomicU64>,
}

impl Sending {
    /// `sent` counts what went.
    pub fn new(from: Option<&Slice>, sent: Arc<AtomicU64>) -> io::Result<Self> {
        Ok(Self { from: from.map(Slice::open).transpose()?, sent })
    }
}

impl Body for Sending {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<io::Result<Frame<Bytes>>>> {
        let Some(from) = &mut self.from else { return Poll::Ready(None) };
        let mut bytes = vec![0; PIECE];
        let length = from.read(&mut bytes)?;
        if length == 0 {
            return Poll::Ready(None);
        }
        bytes.truncate(length);
        self.sent.fetch_add(length as u64, Relaxed);
        Poll::Ready(Some(Ok(Frame::data(bytes.into()))))
    }

    fn is_end_stream(&self) -> bool {
        self.size_hint().exact() == Some(0)
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.from.as_ref().map_or(0, io::Take::limit))
    }
}

pub enum Sends<'a> {
    Nothing,
    Text(String),
    File(&'a Slice),
}

pub struct Ask<'a> {
    pub method: Method,
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub sends: Sends<'a>,
}

impl Ask<'_> {
    pub fn get(url: String) -> Self {
        Self { method: Method::GET, url, headers: Vec::new(), sends: Sends::Nothing }
    }
}

/// Why it didn't do what was asked.
pub enum Failed {
    Refused { name: String, status: u16, text: String },
    Other(Problem),
}

impl From<Problem> for Failed {
    fn from(problem: Problem) -> Self {
        Self::Other(problem)
    }
}

impl From<Failed> for Problem {
    fn from(failed: Failed) -> Self {
        let (name, status, text) = match failed {
            Failed::Refused { name, status, text } => (name, status, text),
            Failed::Other(problem) => return problem,
        };
        if status == 507 || ["storageQuotaExceeded", "insufficient_space"].iter().any(|full| text.contains(full)) {
            return word("full").of(name);
        }
        problem("said").of(name).with("error", reason(&text).unwrap_or_else(|| format!("HTTP {status}")))
    }
}

/// What people can read in an answer that says no.
fn reason(text: &str) -> Option<String> {
    let known = serde_json::from_str::<Value>(text).ok().and_then(|said| {
        let words = [&said["error"]["message"], &said["error_description"], &said["error_summary"], &said["error"]];
        words.iter().find_map(|word| word.as_str().map(str::to_string))
    });
    let known = known.or_else(|| crate::bucket::inside(text, "Message").next()).unwrap_or_else(|| text.into());
    Some(known.trim().chars().take(300).collect()).filter(|known: &String| !known.is_empty())
}

/// A service, by what people call it.
pub struct Web(pub String);

impl Web {
    fn away(&self, why: impl std::fmt::Display) -> Problem {
        eprintln!("{} can't be reached: {why}", self.0);
        word("away").of(&self.0)
    }

    /// What it says isn't what was asked for.
    pub fn odd(&self, why: impl std::fmt::Display) -> Problem {
        problem("said").of(&self.0).with("error", why)
    }

    /// Asks, again when it wants to be asked later. `went` hears how much was sent.
    pub fn ask(&self, ask: &Ask<'_>, went: &mut News<'_>) -> Result<Answer<'_>, Failed> {
        for left in (0..TRIES).rev() {
            let answer = self.ask_once(ask, went)?;
            let status = answer.0.status().as_u16();
            if answer.0.status().is_success() {
                return Ok(answer);
            }
            if left == 0 || !matches!(status, 429 | 503) {
                let text = answer.text()?;
                return Err(Failed::Refused { name: self.0.clone(), status, text });
            }
            let later = answer.0.headers().get(RETRY_AFTER).and_then(|later| later.to_str().ok()?.parse().ok()).unwrap_or(1);
            until(async { sleep(Duration::from_secs(later.min(LATER))).await }, || went(0))?;
        }
        Err(self.away("it wants to be asked later").into())
    }

    fn ask_once(&self, ask: &Ask<'_>, went: &mut News<'_>) -> Result<Answer<'_>> {
        let sent = Arc::new(AtomicU64::new(0));
        let mut request = CLIENT.request(ask.method.clone(), &ask.url);
        for (name, value) in &ask.headers {
            request = request.header(*name, value);
        }
        request = match &ask.sends {
            Sends::Nothing => request,
            Sends::Text(text) => request.body(text.clone()),
            Sends::File(from) => request.body(reqwest::Body::wrap(Sending::new(Some(from), sent.clone())?)),
        };
        let (mut last, mut since) = (0, Instant::now());
        let answer = until(request.send(), || {
            let now = sent.load(Relaxed);
            if now != last {
                (last, since) = (now, Instant::now());
            } else if since.elapsed() > STALLED {
                return Err(self.away("it stopped answering"));
            }
            went(now)
        })?;
        // Its own words have the address in them, which can have a key in it
        Ok(Answer(answer.map_err(|error| self.away(fetch::why(&error.without_url())))?, self))
    }
}

pub struct Answer<'a>(Response, &'a Web);

impl Answer<'_> {
    pub fn header(&self, name: &str) -> Option<String> {
        self.0.headers().get(name)?.to_str().ok().map(Into::into)
    }

    /// Hands over all of it, piece by piece.
    fn read(mut self, mut piece: impl FnMut(&[u8]) -> Result<()>, mut waits: impl FnMut() -> Result<()>) -> Result<()> {
        loop {
            let since = Instant::now();
            let next = until(self.0.chunk(), || if since.elapsed() > STALLED { Err(self.1.away("it stopped sending")) } else { waits() })?;
            match next.map_err(|error| self.1.away(fetch::why(&error.without_url())))? {
                Some(bytes) => piece(&bytes)?,
                None => return Ok(()),
            }
        }
    }

    pub fn text(self) -> Result<String> {
        let (mut text, web) = (Vec::new(), self.1);
        let add = |bytes: &[u8]| {
            text.extend_from_slice(bytes);
            if text.len() > TEXT { Err(web.odd("too much")) } else { Ok(()) }
        };
        self.read(add, || Ok(()))?;
        Ok(String::from_utf8_lossy(&text).into())
    }

    pub fn json<T: DeserializeOwned>(self) -> Result<T> {
        let web = self.1;
        serde_json::from_str(&self.text()?).map_err(|error| web.odd(error))
    }

    /// As a new file, which is never larger than `most`.
    pub fn save(self, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
        let mut file = File::create_new(into)?;
        let done = std::cell::Cell::new(0);
        let went = std::cell::RefCell::new(went);
        let add = |bytes: &[u8]| {
            done.set(done.get() + bytes.len() as u64);
            if done.get() > most {
                return Err(problem("damaged"));
            }
            file.write_all(bytes)?;
            (went.borrow_mut())(done.get())
        };
        self.read(add, || (went.borrow_mut())(done.get()))
    }
}
