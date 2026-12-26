//! Shells and servers that v0.5 left running when it was updated. A supervisor of v0.5 holds each, so a keeper takes its
//! place towards the panel, and speaks with the supervisor for as long as the program runs.
use std::{
    collections::HashMap,
    env, fs,
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use paper::keep::{self, READY};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, split},
    process::Command,
    sync::{
        mpsc::{self, UnboundedSender},
        oneshot,
    },
    task::JoinSet,
    time::timeout,
};

use crate::{
    group::hex,
    keep::{Holds, Started},
};

const ANSWER: Duration = Duration::from_secs(3);
/// How many pieces of what's printed wait here before it's read no further.
const WAITING: usize = 16;

/// What a supervisor leaves beside its socket, in `sockets/<name>.json`.
#[derive(Deserialize)]
struct Record {
    id: String,
    config: Config,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    #[serde(default)]
    is_pty: bool,
    cols: Option<u16>,
    rows: Option<u16>,
    input_encoding: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum Says {
    Status {
        error: Option<String>,
    },
    History {
        data: String,
    },
    Data {
        data: String,
    },
    Foreground {
        name: String,
    },
    Exit {
        code: i64,
    },
    #[serde(other)]
    Other,
}

/// Starts a keeper for each that still runs, so that the panels find them under the names v0.5 gave them.
pub async fn take_over(home: &Path) -> Result<()> {
    let sockets = home.join("sockets");
    let records: Vec<PathBuf> = fs::read_dir(&sockets)?.map(|entry| Ok(entry?.path())).collect::<io::Result<_>>()?;
    let records = records.into_iter().filter(|path| path.extension().is_some_and(|own| own == "json"));
    let owners: HashMap<String, Option<String>> = match fs::read(home.join("local/process-owners.json")) {
        Ok(owners) => serde_json::from_slice(&owners).context("v0.5's process-owners.json is damaged")?,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let mut starting = JoinSet::new();
    for path in records {
        // quiet: what isn't a supervisor's own isn't for this
        let Some(record) = fs::read(&path).ok().and_then(|own| serde_json::from_slice::<Record>(&own).ok()) else { continue };
        let Some(Some(owner)) = owners.get(&record.id) else { continue };
        let folder = home.join("keep").join(owner).join(&record.id);
        if !is_named_so(&path, &record.id) || !keep::is_name(owner) || !keep::is_name(&record.id) || folder.exists() {
            continue;
        }
        let size = record.config.is_pty.then(|| (record.config.cols.unwrap_or(80), record.config.rows.unwrap_or(24)));
        let id = record.id;
        starting.spawn(async move { (id, start(&folder, &path, size).await) });
    }
    while let Some(started) = starting.join_next().await {
        if let (id, Err(error)) = started? {
            eprintln!("papercrane: {id} from v0.5 isn't taken over: {error:#}");
        }
    }
    Ok(())
}

fn is_named_so(record: &Path, id: &str) -> bool {
    record.file_stem().is_some_and(|name| *name == *hex(&Sha256::digest(id)[..16]))
}

async fn start(folder: &Path, record: &Path, size: Option<(u16, u16)>) -> Result<()> {
    let mut keeper = Command::new(env::current_exe()?);
    keeper.arg("keep").arg(folder);
    if let Some((cols, rows)) = size {
        keeper.arg("--terminal").args([cols.to_string(), rows.to_string()]);
    }
    keeper.arg("--older").arg(record).stdin(Stdio::null()).stdout(Stdio::piped());
    keep::on_its_own(keeper.as_std_mut());
    let mut keeper = keeper.spawn()?;
    let mut said = String::new();
    BufReader::new(keeper.stdout.take().context("it has no output")?).read_line(&mut said).await?;
    ensure!(said.trim_end() == READY, "{}", said.trim_end());
    Ok(())
}

/// Reaches the supervisor that left this record, and all its program prints from now on, after the last it did before.
pub async fn reach(record: &Path) -> Result<Started> {
    let own: Record = serde_json::from_slice(&fs::read(record)?).context("it isn't a supervisor's record")?;
    let connected = timeout(ANSWER, connect(record)).await.context("it doesn't answer")??;
    let (from, mut to) = split(connected);
    let mut lines = BufReader::new(from);
    match timeout(ANSWER, next(&mut lines)).await.context("it doesn't answer")?? {
        Some(Says::Status { error: None }) => {}
        Some(Says::Status { error: Some(error) }) => bail!(error),
        _ => bail!("it isn't a supervisor"),
    }

    let (asks, mut asked) = mpsc::unbounded_channel::<Value>();
    // quiet: `asked` is right here
    let _ = asks.send(json!({"type": "attach"}));
    tokio::spawn(async move {
        while let Some(ask) = asked.recv().await {
            if to.write_all(format!("{ask}\n").as_bytes()).await.is_err() {
                return;
            }
        }
    });
    let (print, printed) = mpsc::channel(WAITING);
    let (end, ended) = oneshot::channel();
    let name = Arc::new(Mutex::new(String::new()));
    let front = name.clone();
    tokio::spawn(async move {
        let code = loop {
            match next(&mut lines).await {
                Ok(Some(Says::History { data } | Says::Data { data })) => {
                    // quiet: the keeper reads until this ends
                    let _ = print.send(data.into_bytes()).await;
                }
                Ok(Some(Says::Foreground { name })) => *front.lock().unwrap_or_else(PoisonError::into_inner) = name,
                Ok(Some(Says::Exit { code })) => break code as u32,
                Ok(Some(Says::Status { .. } | Says::Other)) => {}
                Ok(None) => break 1,
                Err(error) => {
                    eprintln!("a supervisor of v0.5 can't be understood: {error:#}");
                    break 1;
                }
            }
        };
        // quiet: the keeper waits for it until then
        let _ = end.send(code);
    });
    let is_wide = own.config.input_encoding.is_some_and(|own| own == "utf16le");
    Ok(Started {
        from: Box::new(Prints { printed, left: Vec::new() }),
        to: Box::new(Types { asks: asks.clone(), rest: Vec::new(), is_wide }),
        ended: Box::new(move || ended.blocking_recv().unwrap_or(1)),
        held: Box::new(Held { asks, name }),
    })
}

async fn next(lines: &mut (impl AsyncBufRead + Unpin)) -> Result<Option<Says>> {
    let mut line = Vec::new();
    lines.read_until(b'\n', &mut line).await?;
    if line.is_empty() { Ok(None) } else { Ok(Some(serde_json::from_slice(&line)?)) }
}

/// Its socket's path can be longer than systems take, so it's reached by its name.
#[cfg(unix)]
async fn connect(record: &Path) -> Result<impl AsyncRead + AsyncWrite + Send + Unpin + 'static> {
    env::set_current_dir(record.parent().context("no folder")?)?;
    Ok(tokio::net::UnixStream::connect(record.with_extension("sock").file_name().context("no name")?).await?)
}

#[cfg(windows)]
async fn connect(record: &Path) -> Result<impl AsyncRead + AsyncWrite + Send + Unpin + 'static> {
    let name = record.file_stem().context("no name")?.to_string_lossy();
    Ok(tokio::net::windows::named_pipe::ClientOptions::new().open(format!(r"\\.\pipe\papercrane-{name}"))?)
}

struct Held {
    asks: UnboundedSender<Value>,
    name: Arc<Mutex<String>>,
}

impl Holds for Held {
    fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        // quiet: fails only once it has ended, which the keeper hears
        let _ = self.asks.send(json!({"type": "resize", "cols": cols, "rows": rows}));
        Ok(())
    }

    fn in_front(&self) -> Option<String> {
        Some(self.name.lock().unwrap_or_else(PoisonError::into_inner).clone())
    }

    fn end(&self, by_force: bool) {
        // quiet: the same
        let _ = self.asks.send(json!({"type": "kill", "signal": if by_force { "SIGKILL" } else { "SIGTERM" }}));
    }
}

struct Prints {
    printed: mpsc::Receiver<Vec<u8>>,
    left: Vec<u8>,
}

impl Read for Prints {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        while self.left.is_empty() {
            let Some(more) = self.printed.blocking_recv() else { return Ok(0) };
            self.left = more;
        }
        let size = self.left.len().min(into.len());
        into[..size].copy_from_slice(&self.left[..size]);
        self.left.drain(..size);
        Ok(size)
    }
}

/// A supervisor takes text. It turns that into UTF-16 for a program that needs it, as the panel already did (`is_wide`).
struct Types {
    asks: UnboundedSender<Value>,
    /// The start of a letter whose end hasn't come yet.
    rest: Vec<u8>,
    is_wide: bool,
}

impl Write for Types {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.rest.extend(bytes);
        let whole = match std::str::from_utf8(&self.rest) {
            _ if self.is_wide => self.rest.len() / 2 * 2,
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            _ => self.rest.len(),
        };
        let own: Vec<u8> = self.rest.drain(..whole).collect();
        let text = if self.is_wide {
            String::from_utf16_lossy(&own.as_chunks().0.iter().map(|pair| u16::from_le_bytes(*pair)).collect::<Vec<_>>())
        } else {
            String::from_utf8_lossy(&own).into_owned()
        };
        if !text.is_empty() {
            self.asks.send(json!({"type": "stdin", "data": text})).map_err(|_| ErrorKind::BrokenPipe)?;
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
