//! Getting things from the web: small records, and files that are checked before they're used.
use std::{
    fmt, fs,
    io::{self, Read, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        Arc, LazyLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use aws_lc_rs::digest::{Algorithm, Context, SHA1_FOR_LEGACY_USE_ONLY, SHA256, SHA512};
use paper::{lang::Strings, problem::Problem, strings};
use percent_encoding::percent_decode_str;
pub use reqwest::{Client, Error, Method, Url};
use reqwest::{
    ClientBuilder, RequestBuilder, Response, StatusCode,
    header::{CONTENT_RANGE, CONTENT_TYPE, RANGE},
    redirect::Policy,
};
use serde::{Serialize, de::DeserializeOwned};
use tokio::{
    io::{AsyncSeekExt, AsyncWriteExt, BufWriter},
    sync::mpsc,
    task::{JoinSet, spawn_blocking},
    time::timeout,
};

mod public;

pub use public::public;

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// How long a host may take to be there, and say nothing once it is.
const CONNECT: Duration = Duration::from_secs(10);
const SILENCE: Duration = Duration::from_secs(45);
/// How long all of it may take.
const RECORD: Duration = Duration::from_secs(30);
const FILE: Duration = Duration::from_secs(30 * 60);
/// How large it may be.
const LARGEST_RECORD: usize = 8 << 20;
const LARGEST_FILE: u64 = 2 << 30;
/// A file this large comes in parts, several at once: some hosts, GitHub among them, give each connection only
/// so much, however fast this computer's is.
const SPLIT: u64 = 32 << 20;
const PART: u64 = 8 << 20;
const AT_ONCE: usize = 4;
const REDIRECTS: usize = 10;

// HTTP/1.1, so each part of a large file has a connection of its own: HTTP/2 would send them all over one
static CLIENT: LazyLock<Client> = LazyLock::new(|| client().read_timeout(SILENCE).http1_only().build().expect("a web client"));

/// What asks for things on the web. Those it asks want to know who they talk to, and nobody on the way
/// can read or change what's said.
pub fn client() -> ClientBuilder {
    let redirects = Policy::custom(|to| match to.previous().len() > REDIRECTS || !is_safe(to.url()) {
        true => to.stop(),
        false => to.follow(),
    });
    trusting(Client::builder())
        .user_agent(concat!("MileniumHQ/Paperboard/", env!("CARGO_PKG_VERSION"), " (+https://paperboard.dev)"))
        .connect_timeout(CONNECT)
        .redirect(redirects)
}

/// Who's believed about who a host is: whoever the computer believes.
#[cfg(not(target_os = "android"))]
fn trusting(client: ClientBuilder) -> ClientBuilder {
    client
}

/// Android only says that through Java, which Paperboard's programs don't run in. The same certificates
/// are in a folder: since Android 14 in the first one.
#[cfg(target_os = "android")]
fn trusting(client: ClientBuilder) -> ClientBuilder {
    let folder = ["/apex/com.android.conscrypt/cacerts", "/system/etc/security/cacerts"].into_iter().find(|folder| Path::new(folder).is_dir());
    let folder = folder.expect("Android's certificates");
    let certificates = fs::read_dir(folder).expect("Android's certificates can't be listed").map(|own| {
        let pem = fs::read(own.expect("a certificate").path()).expect("a certificate can't be read");
        reqwest::Certificate::from_pem(&pem).expect("a certificate that can't be understood")
    });
    client.tls_certs_only(certificates)
}

/// The same, for what may only be told to the host that's asked: it isn't sent on to another.
pub fn straight() -> ClientBuilder {
    client().redirect(Policy::none())
}

/// Why something didn't come.
#[derive(Debug, PartialEq)]
pub enum Trouble {
    Unreachable {
        host: String,
        detail: String,
    },
    /// It was there, and then said nothing more.
    Stalled {
        host: String,
    },
    Refused {
        host: String,
        status: u16,
    },
    Unexpected {
        host: String,
        detail: String,
    },
    /// It isn't what it was said to be.
    Damaged {
        host: String,
    },
    TooLarge {
        host: String,
    },
    /// Not an address, or one that anyone on the way could change.
    Address {
        address: String,
    },
    /// It couldn't be written here.
    File {
        detail: String,
    },
}

impl Trouble {
    /// For a person who reads this language.
    pub fn say(&self, lang: &str) -> String {
        Problem::from(self).say(lang)
    }
}

impl From<&Trouble> for Problem {
    fn from(trouble: &Trouble) -> Self {
        let of = |key, host: &String| Self::new(&WORDS, key).with("host", host);
        match trouble {
            Trouble::Unreachable { host, .. } => of("unreachable", host),
            Trouble::Stalled { host } => of("stalled", host),
            Trouble::Refused { host, status } => of("refused", host).with("status", status),
            Trouble::Unexpected { host, .. } => of("unexpected", host),
            Trouble::Damaged { host } => of("damaged", host),
            Trouble::TooLarge { host } => of("tooLarge", host),
            Trouble::Address { address } => Self::new(&WORDS, "address").with("address", address),
            Trouble::File { detail } => Self::new(&WORDS, "file").with("error", detail),
        }
    }
}

/// For the log.
impl fmt::Display for Trouble {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.say("en"))?;
        match self {
            Self::Unreachable { detail, .. } | Self::Unexpected { detail, .. } => write!(f, " ({detail})"),
            _ => Ok(()),
        }
    }
}

impl std::error::Error for Trouble {}

impl From<io::Error> for Trouble {
    fn from(error: io::Error) -> Self {
        Self::File { detail: error.to_string() }
    }
}

/// What a file has to be, in hexadecimal.
#[derive(Clone, Debug, PartialEq)]
pub enum Check {
    /// Its maker publishes nothing to check it with.
    Nothing,
    Sha1(String),
    Sha256(String),
    Sha512(String),
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The SHA-512 of a file that's here.
pub fn sha512(path: &Path) -> io::Result<String> {
    sum(path, &SHA512)
}

/// Its SHA-1, for programs that know nothing better.
pub fn sha1(path: &Path) -> io::Result<String> {
    sum(path, &SHA1_FOR_LEGACY_USE_ONLY)
}

fn sum(path: &Path, of: &'static Algorithm) -> io::Result<String> {
    let (mut file, mut sum, mut part) = (fs::File::open(path)?, Context::new(of), vec![0; 1 << 18]);
    loop {
        match file.read(&mut part)? {
            0 => return Ok(hex(sum.finish().as_ref())),
            length => sum.update(&part[..length]),
        }
    }
}

/// How much of a file is here.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Progress {
    pub bytes: u64,
    /// `None` when the host doesn't say.
    pub of: Option<u64>,
}

/// Nobody on the way can read or change it. On this computer there's nobody on the way.
pub fn is_safe(url: &Url) -> bool {
    let here = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    url.scheme() == "https" || url.scheme() == "http" && here
}

fn host_of(url: &Url) -> String {
    url.host_str().unwrap_or_default().into()
}

pub fn trouble(host: &str, error: &reqwest::Error) -> Trouble {
    let host = host.into();
    if error.is_timeout() && !error.is_connect() {
        return Trouble::Stalled { host };
    }
    Trouble::Unreachable { host, detail: why(error) }
}

/// For the log. Its own words end where the reason would begin.
pub fn why(error: &reqwest::Error) -> String {
    let mut detail = error.to_string();
    let mut why = std::error::Error::source(error);
    while let Some(next) = why {
        detail = format!("{detail}: {next}");
        why = next.source();
    }
    detail
}

/// What a file at this address is called, as people read it.
pub fn name_in(address: &str) -> String {
    let url = Url::parse(address).ok();
    let name = url.as_ref().and_then(|url| url.path_segments()?.rfind(|part| !part.is_empty()));
    percent_decode_str(name.unwrap_or(address)).decode_utf8_lossy().into()
}

/// An address that asks for these.
pub fn with(address: &str, values: &[(&str, &str)]) -> Result<String, Trouble> {
    let mut url = Url::parse(address).map_err(|_| Trouble::Address { address: address.into() })?;
    url.query_pairs_mut().extend_pairs(values);
    Ok(url.into())
}

/// What's there, once it began to come. `sent` is what it's told in JSON, when it's told something.
async fn ask(address: &str, sent: Option<String>, largest: u64) -> Result<(String, Response), Trouble> {
    let url = safe(address)?;
    let asked = host_of(&url);
    let asks = match sent {
        Some(sent) => CLIENT.post(url).header(CONTENT_TYPE, "application/json").body(sent),
        None => CLIENT.get(url),
    };
    receive(asked, asks, largest).await
}

fn safe(address: &str) -> Result<Url, Trouble> {
    Url::parse(address).ok().filter(is_safe).ok_or_else(|| Trouble::Address { address: address.into() })
}

/// The answer to `asks`, which went to `asked`, when it's one with something in it.
async fn receive(asked: String, asks: RequestBuilder, largest: u64) -> Result<(String, Response), Trouble> {
    let answer = asks.send().await.map_err(|error| trouble(&asked, &error))?;
    // It may have sent this on to another
    let host = host_of(answer.url());
    if !answer.status().is_success() {
        return Err(Trouble::Refused { host, status: answer.status().as_u16() });
    }
    if answer.content_length().is_some_and(|length| length > largest) {
        return Err(Trouble::TooLarge { host });
    }
    Ok((host, answer))
}

/// A small text.
pub async fn text(address: &str) -> Result<String, Trouble> {
    record(address, None, |host, bytes| String::from_utf8(bytes).map_err(|error| Trouble::Unexpected { host, detail: error.to_string() })).await
}

/// A small record.
pub async fn json<T: DeserializeOwned>(address: &str) -> Result<T, Trouble> {
    record(address, None, |host, bytes| serde_json::from_slice(&bytes).map_err(|error| Trouble::Unexpected { host, detail: error.to_string() })).await
}

/// The record that answers this one.
pub async fn answer<T: DeserializeOwned>(address: &str, sent: &impl Serialize) -> Result<T, Trouble> {
    let sent = serde_json::to_string(sent).expect("it's always JSON");
    record(address, Some(sent), |host, bytes| serde_json::from_slice(&bytes).map_err(|error| Trouble::Unexpected { host, detail: error.to_string() })).await
}

/// A small file.
pub async fn bytes(address: &str) -> Result<Vec<u8>, Trouble> {
    record(address, None, |_, bytes| Ok(bytes)).await
}

async fn record<T>(address: &str, sent: Option<String>, read: impl FnOnce(String, Vec<u8>) -> Result<T, Trouble>) -> Result<T, Trouble> {
    let all = async {
        let (host, mut answer) = ask(address, sent, LARGEST_RECORD as u64).await?;
        let mut bytes = Vec::new();
        while let Some(more) = answer.chunk().await.map_err(|error| trouble(&host, &error))? {
            bytes.extend(more);
            if bytes.len() > LARGEST_RECORD {
                return Err(Trouble::TooLarge { host });
            }
        }
        read(host, bytes)
    };
    timeout(RECORD, all).await.unwrap_or_else(|_| Err(stalled(address)))
}

fn stalled(address: &str) -> Trouble {
    Trouble::Stalled { host: Url::parse(address).as_ref().map(host_of).unwrap_or_default() }
}

/// A file, which isn't there unless it's whole and what `check` says. `progress` hears about it a
/// few times a second.
pub async fn file(address: &str, to: &Path, check: &Check, progress: impl FnMut(Progress)) -> Result<(), Trouble> {
    let went = timeout(FILE, save(address, to, check, progress)).await.unwrap_or_else(|_| Err(stalled(address)));
    if went.is_err() {
        // quiet: it may never have been made, and why it failed is what counts
        let _ = fs::remove_file(to);
    }
    went
}

async fn save(address: &str, to: &Path, check: &Check, mut progress: impl FnMut(Progress)) -> Result<(), Trouble> {
    let algorithm = match check {
        Check::Sha1(_) => &SHA1_FOR_LEGACY_USE_ONLY,
        Check::Sha512(_) => &SHA512,
        Check::Sha256(_) | Check::Nothing => &SHA256,
    };
    // Only what can be checked is put together from parts: a host could change it between one and the next
    let (host, answer) = match *check {
        Check::Nothing => ask(address, None, LARGEST_FILE).await?,
        _ => {
            let url = safe(address)?;
            let asked = host_of(&url);
            match receive(asked, CLIENT.get(url).header(RANGE, "bytes=0-"), LARGEST_FILE).await {
                // As it is for a file with nothing in it
                Err(Trouble::Refused { status: 416, .. }) => ask(address, None, LARGEST_FILE).await?,
                other => other?,
            }
        }
    };
    let (host, sum) = match (answer.status() == StatusCode::PARTIAL_CONTENT, whole(&answer)) {
        (true, Some(all)) if all > LARGEST_FILE => return Err(Trouble::TooLarge { host }),
        (true, Some(all)) if all >= SPLIT => match in_parts(address, answer, to, all, &mut progress).await {
            Ok(()) => {
                let path = to.to_path_buf();
                let sum = spawn_blocking(move || sum(&path, algorithm)).await.map_err(|error| Trouble::File { detail: error.to_string() })??;
                (host, sum)
            }
            // A host that turns the parts away may still give all of it at once
            Err(Trouble::Refused { .. } | Trouble::Unexpected { .. }) => {
                let (host, answer) = ask(address, None, LARGEST_FILE).await?;
                let sum = in_one(&host, answer, to, algorithm, &mut progress).await?;
                (host, sum)
            }
            Err(trouble) => return Err(trouble),
        },
        // It answered with a part that isn't all of it
        (true, None) => {
            let (host, answer) = ask(address, None, LARGEST_FILE).await?;
            let sum = in_one(&host, answer, to, algorithm, &mut progress).await?;
            (host, sum)
        }
        _ => {
            let sum = in_one(&host, answer, to, algorithm, &mut progress).await?;
            (host, sum)
        }
    };
    match check {
        Check::Sha1(own) | Check::Sha256(own) | Check::Sha512(own) if !own.eq_ignore_ascii_case(&sum) => Err(Trouble::Damaged { host }),
        _ => Ok(()),
    }
}

/// Which bytes of how many an answer has, from its `Content-Range`.
fn range(answer: &Response) -> Option<(u64, u64, u64)> {
    let said = answer.headers().get(CONTENT_RANGE)?.to_str().ok()?.strip_prefix("bytes ")?;
    let (part, all) = said.split_once('/')?;
    let (start, end) = part.split_once('-')?;
    Some((start.parse().ok()?, end.parse().ok()?, all.parse().ok()?))
}

/// How large the file is, when the answer has all of it.
fn whole(answer: &Response) -> Option<u64> {
    range(answer).filter(|&(start, end, all)| start == 0 && end.checked_add(1) == Some(all)).map(|(_, _, all)| all)
}

/// Writes what comes over one connection, and returns its sum.
async fn in_one(host: &str, mut answer: Response, to: &Path, algorithm: &'static Algorithm, progress: &mut impl FnMut(Progress)) -> Result<String, Trouble> {
    let mut file = BufWriter::with_capacity(1 << 20, tokio::fs::File::create(to).await?);
    let mut sum = Context::new(algorithm);
    let mut now = Progress { bytes: 0, of: answer.content_length() };
    progress(now);
    let mut said = Instant::now();
    while let Some(more) = answer.chunk().await.map_err(|error| trouble(host, &error))? {
        now.bytes += more.len() as u64;
        if now.bytes > LARGEST_FILE {
            return Err(Trouble::TooLarge { host: host.into() });
        }
        sum.update(&more);
        file.write_all(&more).await?;
        if said.elapsed() > Duration::from_millis(200) {
            progress(now);
            said = Instant::now();
        }
    }
    file.flush().await?;
    file.get_ref().sync_all().await?;
    Ok(hex(sum.finish().as_ref()))
}

/// Puts a file of `all` bytes together from parts that come at once. `first` has all of it, and gives the first.
async fn in_parts(address: &str, first: Response, to: &Path, all: u64, progress: &mut impl FnMut(Progress)) -> Result<(), Trouble> {
    let file = tokio::fs::File::create(to).await?;
    file.set_len(all).await?;
    let (came, mut arriving) = mpsc::unbounded_channel();
    let next = Arc::new(AtomicU64::new(PART));
    let mut workers = JoinSet::new();
    let mut first = Some(first);
    for _ in 0..AT_ONCE {
        workers.spawn(parts(address.to_string(), first.take(), to.to_path_buf(), next.clone(), all, came.clone()));
    }
    drop(came);
    let mut now = Progress { bytes: 0, of: Some(all) };
    progress(now);
    let mut said = Instant::now();
    loop {
        tokio::select! {
            Some(bytes) = arriving.recv() => {
                now.bytes += bytes;
                if said.elapsed() > Duration::from_millis(200) {
                    progress(now);
                    said = Instant::now();
                }
            }
            done = workers.join_next() => {
                let Some(done) = done else { break };
                if let Err(trouble) = done.map_err(|error| Trouble::File { detail: error.to_string() }).and_then(|own| own) {
                    // All of them have let go of the file before anything else is done with it
                    workers.shutdown().await;
                    return Err(trouble);
                }
            }
        }
    }
    progress(Progress { bytes: all, of: Some(all) });
    file.sync_all().await?;
    Ok(())
}

/// Takes one part after another until none is left. One of them begins with the answer that's already coming.
async fn parts(address: String, first: Option<Response>, to: PathBuf, next: Arc<AtomicU64>, all: u64, came: mpsc::UnboundedSender<u64>) -> Result<(), Trouble> {
    let mut file = BufWriter::with_capacity(1 << 20, tokio::fs::File::options().write(true).open(to).await?);
    let mut answer = first;
    let mut start = match answer {
        Some(_) => 0,
        None => next.fetch_add(PART, Ordering::Relaxed),
    };
    while start < all {
        let end = all.min(start + PART);
        let url = safe(&address)?;
        let (host, mut part) = match answer.take() {
            Some(answer) => (host_of(&url), answer),
            None => {
                let asks = CLIENT.get(url.clone()).header(RANGE, format!("bytes={start}-{}", end - 1));
                let (host, part) = receive(host_of(&url), asks, end - start).await?;
                if part.status() != StatusCode::PARTIAL_CONTENT || range(&part) != Some((start, end - 1, all)) {
                    return Err(Trouble::Unexpected { host, detail: "not the part that was asked for".into() });
                }
                (host, part)
            }
        };
        file.seek(SeekFrom::Start(start)).await?;
        let mut left = end - start;
        while left > 0 {
            let Some(more) = part.chunk().await.map_err(|error| trouble(&host, &error))? else {
                return Err(Trouble::Unreachable { host, detail: "it ended before all of a part came".into() });
            };
            let more = &more[..more.len().min(usize::try_from(left).unwrap_or(usize::MAX))];
            file.write_all(more).await?;
            left -= more.len() as u64;
            // quiet: nobody counts once the download is given up
            let _ = came.send(more.len() as u64);
        }
        start = next.fetch_add(PART, Ordering::Relaxed);
    }
    file.flush().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tokio::{io::AsyncReadExt, net::TcpListener};

    use super::*;

    /// Answers each path as told.
    async fn host(answer: fn(&str) -> String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (mut caller, _) = listener.accept().await.unwrap();
                let mut asked = [0; 4096];
                let length = caller.read(&mut asked).await.unwrap();
                let asked = String::from_utf8_lossy(&asked[..length]).into_owned();
                caller.write_all(answer(asked.split(' ').nth(1).unwrap()).as_bytes()).await.unwrap();
            }
        });
        address
    }

    fn whole(body: &str) -> String {
        format!("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len())
    }

    #[tokio::test]
    async fn a_file_that_is_not_what_it_should_be_is_not_kept() {
        let host = host(|path| match path {
            "/good" => whole("hello"),
            "/short" => "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 9\r\n\r\nhel".into(),
            "/away" => "HTTP/1.1 302 Found\r\nConnection: close\r\nLocation: http://example.com/\r\nContent-Length: 0\r\n\r\n".into(),
            "/huge" => "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 99999999999\r\n\r\n".into(),
            _ => "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".into(),
        })
        .await;
        let folder = tempfile::tempdir().unwrap();
        let to = folder.path().join("file");
        let sha256 = Check::Sha256("2CF24DBA5FB0A30E26E83B2AC5B9E29E1B161E5C1FA7425E73043362938B9824".into());
        let sha1 = Check::Sha1("aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d".into());
        fs::write(&to, "hello").unwrap();
        let sha512 = Check::Sha512(super::sha512(&to).unwrap());
        assert!(matches!(&sha512, Check::Sha512(own) if own.starts_with("9b71d224bd62f3785d96d46ad3ea3d73") && own.len() == 128));
        for check in [&sha256, &sha1, &sha512] {
            let mut last = None;
            file(&format!("{host}/good"), &to, check, |now| last = Some(now)).await.unwrap();
            assert_eq!((fs::read_to_string(&to).unwrap().as_str(), last.unwrap().of), ("hello", Some(5)));
        }
        let own = || "127.0.0.1".to_string();
        for (path, check, why) in [
            ("good", Check::Sha256("00".into()), Trouble::Damaged { host: own() }),
            ("good", Check::Sha512("00".into()), Trouble::Damaged { host: own() }),
            ("none", Check::Nothing, Trouble::Refused { host: own(), status: 404 }),
            // Nobody is asked over a connection that others can change
            ("away", Check::Nothing, Trouble::Refused { host: own(), status: 302 }),
            ("huge", Check::Nothing, Trouble::TooLarge { host: own() }),
        ] {
            assert_eq!(file(&format!("{host}/{path}"), &to, &check, |_| {}).await, Err(why));
            assert!(!to.exists());
        }
        assert!(matches!(file(&format!("{host}/short"), &to, &Check::Nothing, |_| {}).await, Err(Trouble::Unreachable { .. })));
        assert!(!to.exists());
        assert!(matches!(json::<u32>(&format!("{host}/good")).await, Err(Trouble::Unexpected { .. })));
        // What's asked for doesn't lead to another address
        assert_eq!(with("https://a.b/c", &[("q", "x&y=[1] é")]).unwrap(), "https://a.b/c?q=x%26y%3D%5B1%5D+%C3%A9");
        assert_eq!(text("http://example.com/").await, Err(Trouble::Address { address: "http://example.com/".into() }));
    }

    /// What a host does when it's asked for a part.
    #[derive(Clone, Copy, PartialEq)]
    enum Parts {
        Given,
        /// It answers with all of the file.
        Ignored,
        /// Only the first request may name one.
        Refused,
        /// One of them isn't of this file.
        Changed,
    }

    /// Serves one file, and tells which parts of it were asked for.
    async fn large(body: Arc<Vec<u8>>, parts: Parts) -> (String, Arc<Mutex<Vec<Option<String>>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/file", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        tokio::spawn(async move {
            loop {
                let (mut caller, _) = listener.accept().await.unwrap();
                let (body, seen) = (body.clone(), seen.clone());
                tokio::spawn(async move {
                    let mut request = [0; 4096];
                    let length = caller.read(&mut request).await.unwrap();
                    let request = String::from_utf8_lossy(&request[..length]).to_lowercase();
                    let range = request.lines().find_map(|line| line.strip_prefix("range: bytes=")).map(str::to_string);
                    seen.lock().unwrap().push(range.clone());
                    let all = body.len();
                    let range = range.filter(|_| parts != Parts::Ignored).map(|range| {
                        let (start, end) = range.split_once('-').unwrap();
                        (start.parse::<usize>().unwrap(), end.parse::<usize>().unwrap_or(all - 1))
                    });
                    let (head, mut part) = match range {
                        Some((start, _)) if parts == Parts::Refused && start > 0 => ("503 Service Unavailable\r\n".to_string(), Vec::new()),
                        Some((start, end)) => (format!("206 Partial Content\r\nContent-Range: bytes {start}-{end}/{all}\r\n"), body[start..=end].to_vec()),
                        None => ("200 OK\r\n".to_string(), body.to_vec()),
                    };
                    if parts == Parts::Changed && range.is_some_and(|(start, _)| start as u64 == PART) {
                        part[7] ^= 1;
                    }
                    let head = format!("HTTP/1.1 {head}Connection: close\r\nContent-Length: {}\r\n\r\n", part.len());
                    // A caller that has what it wanted of the first answer hangs up on the rest
                    let _ = caller.write_all(head.as_bytes()).await;
                    let _ = caller.write_all(&part).await;
                });
            }
        });
        (address, asked)
    }

    #[tokio::test]
    async fn a_large_file_comes_in_parts_and_is_still_checked() {
        let body: Arc<Vec<u8>> = Arc::new((0..SPLIT as u32 / 4 + 300_000).flat_map(u32::to_le_bytes).collect());
        let folder = tempfile::tempdir().unwrap();
        let to = folder.path().join("file");
        fs::write(&to, &*body).unwrap();
        let check = Check::Sha256(sum(&to, &SHA256).unwrap());
        for (parts, requests) in [(Parts::Given, Some(5)), (Parts::Ignored, Some(1)), (Parts::Refused, None)] {
            fs::remove_file(&to).unwrap();
            let (address, asked) = large(body.clone(), parts).await;
            let mut last = None;
            file(&address, &to, &check, |now| last = Some(now)).await.unwrap();
            assert!(fs::read(&to).unwrap() == *body);
            assert_eq!(last.unwrap().of, Some(body.len() as u64));
            let asked = asked.lock().unwrap();
            match requests {
                Some(requests) => assert_eq!(asked.len(), requests, "{asked:?}"),
                // It ends with asking for all of it, as it would have without parts
                None => assert_eq!(asked.last(), Some(&None)),
            }
        }
        let (address, _) = large(body.clone(), Parts::Changed).await;
        assert_eq!(file(&address, &to, &check, |_| {}).await, Err(Trouble::Damaged { host: "127.0.0.1".into() }));
        assert!(!to.exists());
        // One that can't be checked is never put together
        let (address, asked) = large(body.clone(), Parts::Given).await;
        file(&address, &to, &Check::Nothing, |_| {}).await.unwrap();
        assert_eq!(*asked.lock().unwrap(), [None]);
    }
}
