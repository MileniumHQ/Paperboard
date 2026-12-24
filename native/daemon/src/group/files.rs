//! Backups that computers keep for each other, as v0.5 has them do it. What's there is asked for like
//! everything else between them, and the files themselves go over HTTP.
use std::{
    cell::RefCell,
    convert::Infallible,
    fs::File,
    io::{self, Cursor, Read, Write},
    path::Path,
    pin::Pin,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    task::{Context, Poll},
    time::{Duration, Instant},
};

use anyhow::ensure;
use backups::{Arriving, Folder, News, Shelf, Slice, is_name, problem};
use futures_util::stream::try_unfold;
use http_body_util::{BodyExt, Full, StreamBody, combinators::UnsyncBoxBody};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Body, Bytes, Frame, Incoming, SizeHint},
    client::conn::http1 as client,
    header::{AUTHORIZATION, CONTENT_LENGTH, HOST},
    server::conn::http1 as server,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use paper::{
    Trouble,
    problem::{Problem, Result},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, Chain, Join, ReadHalf, WriteHalf, join, split},
    pin,
    runtime::Handle,
    select,
    task::spawn_blocking,
    time::{sleep, timeout},
};

use super::{
    door::Cert,
    group::Computer,
    peers::{Count, Peers, QUIET, refused},
    tls::{ANSWER, Expected, Secure, call},
    v05::{Asking, trouble},
};

/// Where the files are, before their names.
const AT: &str = "/dav/backups/panels/";
/// How much goes at once.
const PIECE: usize = 256 << 10;
/// How long nothing may go either way.
const STALLED: Duration = Duration::from_secs(60);
/// How often whoever waits hears how far it is.
const TICK: Duration = Duration::from_millis(100);
/// A connection is used again for so long. The other side ends it later.
const IDLE: Duration = Duration::from_secs(20);

// Asking another computer

/// How another computer is reached, from any thread.
#[derive(Clone, PartialEq)]
pub struct Way {
    cert: Cert,
    places: Vec<(String, u16)>,
    token: String,
}

impl Way {
    pub(super) fn new(other: Computer, token: String) -> Self {
        Self { cert: other.cert, places: other.places, token }
    }
}

/// The backups folder of another computer.
pub struct Far {
    way: Way,
    name: String,
    runtime: Handle,
    open: Mutex<Vec<Open>>,
}

/// A connection that nothing goes over right now.
struct Open {
    asks: client::SendRequest<Sending>,
    line: Pin<Box<dyn Future<Output = hyper::Result<()>> + Send>>,
    is_over: bool,
    /// Where it leads. v0.5 answers only what's asked of an address of its own.
    host: String,
    used: Instant,
}

impl Open {
    /// Keeps the connection going until this is done, or nothing comes for too long.
    async fn until<T>(&mut self, done: impl Future<Output = T>, mut waits: impl FnMut() -> Result<()>) -> Result<T> {
        pin!(done);
        loop {
            select! {
                biased;
                done = &mut done => return Ok(done),
                _ = &mut self.line, if !self.is_over => self.is_over = true,
                () = sleep(TICK) => waits()?,
            }
        }
    }
}

/// What's sent with a request. It's read on the thread that waits for the answer.
struct Sending {
    from: Option<io::Take<File>>,
    sent: Arc<AtomicU64>,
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

/// What `backup:stored` answers.
#[derive(Deserialize)]
struct Stored {
    files: Vec<StoredFile>,
    available: Option<u64>,
}

#[derive(Deserialize)]
struct StoredFile {
    name: String,
    size: u64,
}

impl Far {
    /// `name` is what people call the computer.
    pub fn new(way: Way, name: String, runtime: Handle) -> Self {
        Self { way, name, runtime, open: Mutex::default() }
    }

    fn away(&self, why: impl std::fmt::Display) -> Problem {
        eprintln!("papercrane: {} can't be reached for backups: {why}", self.name);
        problem("away").of(&self.name)
    }

    fn said(&self, what: impl std::fmt::Display) -> Problem {
        problem("said").of(&self.name).with("error", what)
    }

    fn ask(&self, action: &str, with: Value) -> Result<Value> {
        let asked = async {
            let called = call(&self.way.places, Expected::This(self.way.cert.clone()), false).await?;
            Asking::open(called, &self.way.token).await?.ask(action, with).await
        };
        self.runtime.block_on(asked).map_err(|error| match trouble(&error) {
            Trouble::Unreachable { detail } => self.away(detail),
            // Said again to whoever reads it, in the words of the other computer
            trouble => self.said(trouble.say("en")),
        })
    }

    fn stored(&self, start: &str) -> Result<Stored> {
        let answer = self.ask("backup:stored", json!({ "prefix": start }))?;
        serde_json::from_value(answer).map_err(|error| self.said(error))
    }

    async fn connect(&self) -> Result<Open> {
        let called = call(&self.way.places, Expected::This(self.way.cert.clone()), false).await.map_err(|error| self.away(format!("{error:#}")))?;
        let host = called.address();
        let opened = timeout(ANSWER, client::handshake(TokioIo::new(called.connection))).await.map_err(|error| self.away(error))?;
        let (asks, line) = opened.map_err(|error| self.away(error))?;
        Ok(Open { asks, line: Box::pin(line), is_over: false, host, used: Instant::now() })
    }

    /// Asks for a file, or sends one. Returns the connection too, which the answer still comes over.
    async fn request(&self, name: &str, from: Option<&Slice>, went: &mut News<'_>) -> Result<(Open, Response<Incoming>)> {
        loop {
            let idle = self.open.lock().unwrap_or_else(PoisonError::into_inner).pop().filter(|open| open.used.elapsed() < IDLE);
            let is_used = idle.is_some();
            let mut open = match idle {
                Some(open) => open,
                None => self.connect().await?,
            };
            let sent = Arc::new(AtomicU64::new(0));
            let body = Sending { from: from.map(Slice::open).transpose()?, sent: sent.clone() };
            let request = Request::builder()
                .method(if from.is_some() { Method::PUT } else { Method::GET })
                .uri(format!("{AT}{name}"))
                .header(HOST, &open.host)
                .header(AUTHORIZATION, format!("Bearer {}", self.way.token))
                .body(body)
                .map_err(Problem::system)?;
            let asked = open.asks.send_request(request);
            let (mut last, mut since) = (0, Instant::now());
            let answer = open.until(asked, || {
                let now = sent.load(Relaxed);
                if now != last {
                    (last, since) = (now, Instant::now());
                } else if since.elapsed() > STALLED {
                    return Err(self.away("it stopped answering"));
                }
                went(now)
            });
            match answer.await? {
                Ok(answer) if answer.status().is_success() => return Ok((open, answer)),
                Ok(answer) => {
                    let status = answer.status();
                    let text = open.until(answer.into_body().collect(), || Ok(()));
                    let text = timeout(ANSWER, text).await.ok().and_then(Result::ok).and_then(|text| text.ok());
                    let text = text.and_then(|text| String::from_utf8(text.to_bytes().into()).ok()).filter(|text| !text.trim().is_empty());
                    return Err(self.said(text.map_or(status.to_string(), |text| text.chars().take(500).collect())));
                }
                // The other side ended it meanwhile
                Err(_) if is_used => {}
                Err(error) => return Err(self.away(error)),
            }
        }
    }

    fn done(&self, mut open: Open) {
        if !open.is_over {
            open.used = Instant::now();
            self.open.lock().unwrap_or_else(PoisonError::into_inner).push(open);
        }
    }
}

impl Shelf for Far {
    fn list(&self, start: &str) -> Result<Vec<(String, u64)>> {
        Ok(self.stored(start)?.files.into_iter().map(|file| (file.name, file.size)).collect())
    }

    fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()> {
        self.ask("backup:stored-folder", json!({ "name": name }))?;
        let (mut open, answer) = self.runtime.block_on(self.request(name, Some(from), went))?;
        // The next can only be asked once all of this answer is here
        let rest = self.runtime.block_on(async { timeout(ANSWER, open.until(answer.into_body().collect(), || Ok(()))).await });
        if matches!(rest, Ok(Ok(Ok(_)))) {
            self.done(open);
        }
        Ok(())
    }

    fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
        let mut file = File::create_new(into)?;
        self.runtime.block_on(async {
            let (mut open, answer) = self.request(name, None, &mut |_| Ok(())).await?;
            let mut body = answer.into_body();
            let (mut done, mut since) = (0, Instant::now());
            loop {
                let waits = || if since.elapsed() > STALLED { Err(self.away("it stopped sending")) } else { went(done) };
                let Some(frame) = open.until(body.frame(), waits).await? else { break };
                let Ok(bytes) = frame.map_err(|error| self.away(error))?.into_data() else { continue };
                (done, since) = (done + bytes.len() as u64, Instant::now());
                if done > most {
                    return Err(problem("damaged"));
                }
                file.write_all(&bytes)?;
                went(done)?;
            }
            self.done(open);
            Ok(())
        })
    }

    fn remove(&self, name: &str) -> Result<()> {
        self.ask("backup:stored-remove", json!({ "name": name })).map(drop)
    }

    fn free(&self) -> Result<Option<u64>> {
        Ok(self.stored("-")?.available)
    }
}

// Answering

/// A connection, with what was read of it already.
pub type Line = Join<Chain<Cursor<Vec<u8>>, ReadHalf<Secure>>, WriteHalf<Secure>>;

/// Whether it asks for a file, or wants to talk.
pub async fn wants_file(mut connection: Secure) -> anyhow::Result<(bool, Line)> {
    let mut said = Vec::new();
    let begins = b"GET /dav/".len();
    let read = async {
        while said.len() < begins {
            let mut bytes = [0; 9];
            let length = connection.read(&mut bytes[said.len()..]).await?;
            ensure!(length > 0, "it hung up");
            said.extend_from_slice(&bytes[said.len()..][..length]);
        }
        Ok(())
    };
    timeout(ANSWER, read).await??;
    let wants = matches!(&said[..], b"GET /dav/" | b"PUT /dav/");
    let (read, write) = split(connection);
    Ok((wants, join(AsyncReadExt::chain(Cursor::new(said), read), write)))
}

type Answer = Response<UnsyncBoxBody<Bytes, io::Error>>;

fn answer(status: StatusCode, text: String) -> Answer {
    let mut answer = Response::new(Full::from(text).map_err(|never| match never {}).boxed_unsync());
    *answer.status_mut() = status;
    answer
}

fn failed(error: &io::Error) -> Answer {
    let status = match error.kind() {
        io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => StatusCode::INSUFFICIENT_STORAGE,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    answer(status, error.to_string())
}

impl Peers {
    /// Hands out the files of backups that are kept here, and takes new ones.
    pub(super) async fn keep_files(&self, connection: impl AsyncRead + AsyncWrite + Unpin, stranger: Count) -> hyper::Result<()> {
        let stranger = RefCell::new(Some(stranger));
        let service = service_fn(|request: Request<Incoming>| {
            let stranger = &stranger;
            async move {
                let token = request.headers().get(AUTHORIZATION).and_then(|own| own.to_str().ok()).and_then(|own| own.strip_prefix("Bearer "));
                if self.listed_with(token.unwrap_or_default()).await.is_none() {
                    return Ok::<_, Infallible>(answer(StatusCode::UNAUTHORIZED, "Unauthorized. Authentication required.".into()));
                }
                stranger.take();
                Ok(self.keep_file(request).await.unwrap_or_else(|error| failed(&error)))
            }
        });
        server::Builder::new().timer(TokioTimer::new()).header_read_timeout(QUIET).serve_connection(TokioIo::new(connection), service).await
    }

    async fn keep_file(&self, request: Request<Incoming>) -> io::Result<Answer> {
        let Some(name) = request.uri().path().strip_prefix(AT).filter(|name| is_name(name)).map(String::from) else {
            return Err(io::ErrorKind::NotFound.into());
        };
        let folder = self.kept();
        if request.method() == Method::GET {
            let file = tokio::fs::File::open(folder.at(&name)).await?;
            let size = file.metadata().await?.len();
            let pieces = try_unfold((file, size), |(mut file, left)| async move {
                let mut bytes = vec![0; left.min(PIECE as u64) as usize];
                file.read_exact(&mut bytes).await?;
                let left = left - bytes.len() as u64;
                Ok::<_, io::Error>((!bytes.is_empty()).then(|| (Frame::data(bytes.into()), (file, left))))
            });
            let mut answer = Response::new(StreamBody::new(pieces).boxed_unsync());
            answer.headers_mut().insert(CONTENT_LENGTH, size.into());
            return Ok(answer);
        }
        let (arriving, file) = spawn_blocking(move || Arriving::new(&folder, &name)).await??;
        let mut file = tokio::fs::File::from_std(file);
        let mut body = request.into_body();
        while let Some(frame) = timeout(STALLED, body.frame()).await? {
            if let Ok(bytes) = frame.map_err(io::Error::other)?.into_data() {
                file.write_all(&bytes).await?;
            }
        }
        file.flush().await?;
        let file = file.into_std().await;
        spawn_blocking(move || arriving.keep(file)).await??;
        Ok(answer(StatusCode::CREATED, String::new()))
    }

    /// Answers what another computer asks about them.
    pub(super) async fn about_files(&self, action: &str, with: &Value) -> anyhow::Result<Value> {
        let text = |name: &str| with[name].as_str().unwrap_or_default().to_string();
        let (folder, name, start) = (self.kept(), text("name"), text("prefix"));
        let action = action.to_string();
        let work = move || -> anyhow::Result<Value> {
            let said = |problem: Problem| anyhow::Error::msg(problem.say("en"));
            if action == "backup:stored" {
                let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"_.-/".contains(&byte);
                ensure!(start.bytes().all(plain) && !start.contains("..") && !start.starts_with('/'), "that isn't a folder of backups");
                let files: Vec<Value> = folder.list(&start).map_err(said)?.into_iter().map(|(name, size)| json!({ "name": name, "size": size })).collect();
                return Ok(json!({ "files": files, "available": folder.free().map_err(said)? }));
            }
            ensure!(is_name(&name), "that isn't a backup's file");
            match action.as_str() {
                "backup:stored-folder" => std::fs::create_dir_all(folder.at(&name).parent().unwrap_or(Path::new("")))?,
                "backup:stored-remove" => folder.remove(&name).map_err(said)?,
                _ => return Err(refused("NOT_FOUND", "Unknown action")),
            }
            Ok(Value::Null)
        };
        spawn_blocking(work).await?
    }

    fn kept(&self) -> Folder {
        Folder(self.backups().join("panels"))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::TempDir;
    use tokio::{sync::mpsc::unbounded_channel, task::LocalSet};

    use super::*;

    const NAME: &str = "a.panel/_panel/20261224-010203-abcdef.pbbackup";

    fn computer() -> (TempDir, Peers) {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir(home.path().join("local")).unwrap();
        fs::write(home.path().join("local/network.json"), r#"{"port":0,"nearby":false}"#).unwrap();
        let peers = Peers::start(home.path(), unbounded_channel().0).unwrap();
        (home, peers)
    }

    /// The way from one computer to another that it's paired with, whose home is the second.
    async fn paired() -> (Way, TempDir, TempDir) {
        let ((own, a), (home, b)) = (computer(), computer());
        b.show_code().unwrap();
        let paper::Control::Pairing { code: Some(code), .. } = b.pairing() else { panic!() };
        let network: Value = serde_json::from_slice(&fs::read(home.path().join("local/network.json")).unwrap()).unwrap();
        a.add(format!("127.0.0.1:{}", network["port"]), code.digits);
        while a.ways().is_empty() {
            sleep(Duration::from_millis(10)).await;
        }
        (a.ways().into_values().next().unwrap(), own, home)
    }

    fn all_in(folder: &Path) -> Vec<String> {
        let Ok(inside) = fs::read_dir(folder) else { return Vec::new() };
        inside
            .flat_map(|own| if own.as_ref().unwrap().path().is_dir() { all_in(&own.unwrap().path()) } else { vec![own.unwrap().path().display().to_string()] })
            .collect()
    }

    /// Does something with that computer's backups, on a thread of its own as they're made.
    async fn with(way: Way, does: impl FnOnce(&Far) + Send + 'static) {
        let runtime = Handle::current();
        spawn_blocking(move || does(&Far::new(way, "b".into(), runtime))).await.unwrap();
    }

    #[tokio::test]
    async fn another_computer_keeps_files() {
        let work = async {
            let (way, own, home) = paired().await;
            let (file, back) = (own.path().join("large"), own.path().join("back"));
            let bytes: Vec<u8> = (0..3_000_000_u32).map(|place| (place / 7) as u8).collect();
            fs::write(&file, &bytes).unwrap();
            let kept = home.path().join("backups/panels");
            with(way, move |far| {
                let part = Slice { file: file.clone(), start: 10, size: 2_500_000 };
                let mut last = 0;
                far.put(NAME, &part, &mut |went| {
                    last = went;
                    Ok(())
                })
                .unwrap();
                assert_eq!(fs::read(kept.join(NAME)).unwrap(), bytes[10..2_500_010]);
                assert_eq!(far.list("a.panel/").unwrap(), [(NAME.to_string(), 2_500_000)]);
                assert!(far.list("b.panel/").unwrap().is_empty() && far.free().unwrap().unwrap() > 0);
                far.get(NAME, &back, 2_500_000, &mut |_| Ok(())).unwrap();
                assert_eq!(fs::read(&back).unwrap(), bytes[10..2_500_010]);
                fs::remove_file(&back).unwrap();
                assert_eq!(far.get(NAME, &back, 100, &mut |_| Ok(())), Err(problem("damaged")));
                far.remove(NAME).unwrap();
                far.remove(NAME).unwrap();
                assert!(all_in(&kept).is_empty());
                assert_eq!(far.get(NAME, &own.path().join("none"), 100, &mut |_| Ok(())).unwrap_err().key, "said");
            })
            .await;
        };
        LocalSet::new().run_until(work).await;
    }

    #[tokio::test]
    async fn what_stops_halfway_leaves_nothing() {
        let work = async {
            let (way, own, home) = paired().await;
            let file = own.path().join("large");
            File::create(&file).unwrap().set_len(20 << 30).unwrap();
            let kept = home.path().join("backups/panels");
            with(way, {
                let kept = kept.clone();
                move |far| {
                    let stop = &mut |_| if all_in(&kept).is_empty() { Ok(()) } else { Err(problem("stopped")) };
                    assert_eq!(far.put(NAME, &Slice::all(&file).unwrap(), stop), Err(problem("stopped")));
                }
            })
            .await;
            while !all_in(&kept).is_empty() {
                sleep(Duration::from_millis(10)).await;
            }
        };
        timeout(Duration::from_secs(20), LocalSet::new().run_until(work)).await.unwrap();
    }

    #[tokio::test]
    async fn only_computers_of_the_group_and_only_backups() {
        let work = async {
            let (way, own, home) = paired().await;
            let kept = home.path().join("backups/panels");
            fs::create_dir_all(kept.join(NAME).parent().unwrap()).unwrap();
            fs::write(kept.join(NAME), "secret").unwrap();
            let file = own.path().join("file");
            fs::write(&file, "text").unwrap();
            let nobody = Way { token: "pp_nobody".into(), ..way.clone() };
            let (from, into) = (Slice::all(&file).unwrap(), own.path().join("into"));
            with(nobody, {
                let (from, into) = (from.clone(), into.clone());
                move |far| {
                    assert!(far.get(NAME, &into, 100, &mut |_| Ok(())).unwrap_err().say("en").contains("Unauthorized"));
                    let sent = far.runtime.block_on(far.request(NAME, Some(&from), &mut |_| Ok(())));
                    assert!(sent.err().unwrap().say("en").contains("Unauthorized"));
                    assert!(far.list("").is_err() && far.remove(NAME).is_err());
                }
            })
            .await;
            with(way, move |far| {
                for name in ["../../local/peers.json", "a.panel/_panel/other", "a.panel/../20261224-010203-abcdef.pbbackup", ""] {
                    fs::remove_file(&into).unwrap_or_default();
                    assert!(
                        far.get(name, &into, 1 << 20, &mut |_| Ok(())).is_err() && far.put(name, &from, &mut |_| Ok(())).is_err() && far.remove(name).is_err()
                    );
                    assert!(far.runtime.block_on(far.request(name, Some(&from), &mut |_| Ok(()))).is_err());
                }
                assert!(far.list("../").is_err() && far.list("/").is_err());
            })
            .await;
            assert_eq!(fs::read_to_string(kept.join(NAME)).unwrap(), "secret");
            assert_eq!(all_in(&home.path().join("backups")).len(), 1);
        };
        LocalSet::new().run_until(work).await;
    }
}
