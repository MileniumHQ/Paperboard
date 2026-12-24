//! Getting things from the web: small records, and files that are checked before they're used.
use std::{
    fmt, fs, io,
    path::Path,
    sync::LazyLock,
    time::{Duration, Instant},
};

use aws_lc_rs::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY, SHA256};
use paper::{lang::Strings, strings};
use reqwest::{Client, ClientBuilder, Response, Url, redirect::Policy};
use serde::de::DeserializeOwned;
use tokio::{
    io::{AsyncWriteExt, BufWriter},
    time::timeout,
};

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
const REDIRECTS: usize = 10;

static CLIENT: LazyLock<Client> = LazyLock::new(|| client().read_timeout(SILENCE).build().expect("a web client"));

/// What asks for things on the web. Those it asks want to know who they talk to, and nobody on the way
/// can read or change what's said.
pub fn client() -> ClientBuilder {
    let redirects = Policy::custom(|to| match to.previous().len() > REDIRECTS || !is_safe(to.url()) {
        true => to.stop(),
        false => to.follow(),
    });
    Client::builder()
        .user_agent(concat!("MileniumHQ/Paperboard/", env!("CARGO_PKG_VERSION"), " (+https://paperboard.dev)"))
        .connect_timeout(CONNECT)
        .redirect(redirects)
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
        let say = |key: &str, values: &[(&str, &dyn fmt::Display)]| WORDS.get(lang, &format!("trouble.{key}"), values);
        match self {
            Self::Unreachable { host, .. } => say("unreachable", &[("host", host)]),
            Self::Stalled { host } => say("stalled", &[("host", host)]),
            Self::Refused { host, status } => say("refused", &[("host", host), ("status", status)]),
            Self::Unexpected { host, .. } => say("unexpected", &[("host", host)]),
            Self::Damaged { host } => say("damaged", &[("host", host)]),
            Self::TooLarge { host } => say("tooLarge", &[("host", host)]),
            Self::Address { address } => say("address", &[("address", address)]),
            Self::File { detail } => say("file", &[("error", detail)]),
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

fn trouble(host: &str, error: &reqwest::Error) -> Trouble {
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

/// What's there, once it began to come.
async fn ask(address: &str, largest: u64) -> Result<(String, Response), Trouble> {
    let url = Url::parse(address).ok().filter(is_safe).ok_or_else(|| Trouble::Address { address: address.into() })?;
    let asked = host_of(&url);
    let answer = CLIENT.get(url).send().await.map_err(|error| trouble(&asked, &error))?;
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
    record(address, |host, bytes| String::from_utf8(bytes).map_err(|error| Trouble::Unexpected { host, detail: error.to_string() })).await
}

/// A small record.
pub async fn json<T: DeserializeOwned>(address: &str) -> Result<T, Trouble> {
    record(address, |host, bytes| serde_json::from_slice(&bytes).map_err(|error| Trouble::Unexpected { host, detail: error.to_string() })).await
}

/// A small file.
pub async fn bytes(address: &str) -> Result<Vec<u8>, Trouble> {
    record(address, |_, bytes| Ok(bytes)).await
}

async fn record<T>(address: &str, read: impl FnOnce(String, Vec<u8>) -> Result<T, Trouble>) -> Result<T, Trouble> {
    let all = async {
        let (host, mut answer) = ask(address, LARGEST_RECORD as u64).await?;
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
    let (host, mut answer) = ask(address, LARGEST_FILE).await?;
    let mut file = BufWriter::with_capacity(1 << 20, tokio::fs::File::create(to).await?);
    let mut sum = Context::new(if matches!(check, Check::Sha1(_)) { &SHA1_FOR_LEGACY_USE_ONLY } else { &SHA256 });
    let mut now = Progress { bytes: 0, of: answer.content_length() };
    progress(now);
    let mut said = Instant::now();
    while let Some(more) = answer.chunk().await.map_err(|error| trouble(&host, &error))? {
        now.bytes += more.len() as u64;
        if now.bytes > LARGEST_FILE {
            return Err(Trouble::TooLarge { host });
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
    let sum: String = sum.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    match check {
        Check::Sha1(own) | Check::Sha256(own) if !own.eq_ignore_ascii_case(&sum) => Err(Trouble::Damaged { host }),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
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
        for check in [&sha256, &sha1] {
            let mut last = None;
            file(&format!("{host}/good"), &to, check, |now| last = Some(now)).await.unwrap();
            assert_eq!((fs::read_to_string(&to).unwrap().as_str(), last.unwrap().of), ("hello", Some(5)));
        }
        let own = || "127.0.0.1".to_string();
        for (path, check, why) in [
            ("good", Check::Sha256("00".into()), Trouble::Damaged { host: own() }),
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
        assert_eq!(text("http://example.com/").await, Err(Trouble::Address { address: "http://example.com/".into() }));
    }
}
