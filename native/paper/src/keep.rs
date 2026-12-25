//! Programs that go on when their panel, the daemon or an update ends. Each has a keeper, which is
//! `papercrane keep`: a process that holds the program's terminal, or its input and output, and what it printed. A panel
//! talks to its keepers itself.
//!
//! A keeper's folder is `keep/<panel>/<name>/` in Paperboard's own, with its socket in it. It's
//! there for as long as there's something to come back to: a program that runs, one that ended
//! while nobody was listening, or one that was still wanted when the computer shut down or lost power. The panel's
//! last note is beside the socket. On the socket, frames of kind control hold an `Ask` or a `Tell`, and
//! those of kind stream what's typed or printed.
use std::{
    env, fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process,
    sync::mpsc,
};

use crate::{
    Frame, FrameKind,
    link::{self, Reader, Sender},
    place,
};

/// From a panel to a keeper.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Ask {
    Resize {
        cols: u16,
        rows: u16,
    },
    /// Something for the panel's next start to know. The keeper only holds it, and it outlives the computer.
    Note {
        text: String,
    },
    /// Asks the program to end, and makes it after so many seconds.
    End {
        within: u32,
    },
}

/// From a keeper to a panel. First comes what was printed so far, each piece after the size its
/// screen had, and then `Now`. Without a terminal the sizes are zero.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Tell {
    Past {
        cols: u16,
        rows: u16,
    },
    Now {
        cols: u16,
        rows: u16,
        note: String,
    },
    /// The program the keyboard reaches, in a terminal.
    Program {
        name: String,
    },
    /// The last thing it says.
    Ended {
        code: u32,
    },
}

#[derive(Debug, PartialEq)]
pub enum Heard {
    Told(Tell),
    Printed(Vec<u8>),
    /// It couldn't start, or its keeper is gone.
    Failed(String),
}

/// A program with a keeper. Dropping this leaves it running.
pub struct Kept(mpsc::UnboundedSender<Frame>);

/// What there is of a program that was started before.
pub enum Found {
    Nothing,
    Runs(Kept, Hearing),
    /// It's gone, and not because this panel wanted that or it ended by itself. This was its last note.
    Lost(String),
}

/// What a keeper says. It waits, and its program with it, while nobody asks for the next.
pub struct Hearing(mpsc::Receiver<Heard>);

impl Hearing {
    /// `None` once there's nothing more to come.
    pub async fn next(&mut self) -> Option<Heard> {
        self.0.recv().await
    }
}

impl Kept {
    /// Starts a program, in a terminal of this size or without one. It gets the environment and
    /// folder that `command` says, but nothing that's only this panel's to know.
    pub fn start(name: &str, command: &Command, terminal: Option<(u16, u16)>) -> io::Result<(Self, Hearing)> {
        let folder = folder(name)?;
        let mut keeper = process::Command::new(var(place::KEEPER_VAR)?);
        for (name, _) in env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("PAPERBOARD_")) {
            keeper.env_remove(name);
        }
        for (name, value) in command.get_envs() {
            match value {
                Some(value) => keeper.env(name, value),
                None => keeper.env_remove(name),
            };
        }
        if let Some(folder) = command.get_current_dir() {
            keeper.current_dir(folder);
        }
        keeper.arg("keep").arg(&folder);
        if let Some((cols, rows)) = terminal {
            keeper.arg("--terminal").args([cols.to_string(), rows.to_string()]);
        }
        // One that an app started has nobody to come back to it once the app is gone
        if env::var_os(place::WITH_APP_VAR).is_some() {
            keeper.arg("--with").arg(var(place::SOCKET_VAR)?);
        }
        keeper.arg("--").arg(command.get_program()).args(command.get_args());
        keeper.stdin(Stdio::null()).stdout(Stdio::piped());
        on_its_own(keeper.as_std_mut());
        Ok(Self::with(async move {
            let mut keeper = keeper.spawn()?;
            let mut said = String::new();
            BufReader::new(keeper.stdout.take().ok_or(ErrorKind::BrokenPipe)?).read_line(&mut said).await?;
            if said.trim_end() != READY {
                return Err(io::Error::other(if said.is_empty() { "its keeper ended".into() } else { said.trim_end().to_string() }));
            }
            link::connect(&place::reachable(&folder.join(SOCKET))).await
        }))
    }

    /// The program that was started with this name. That one was lost is only said once.
    pub async fn find(name: &str) -> io::Result<Found> {
        let folder = folder(name)?;
        if !folder.exists() {
            return Ok(Found::Nothing);
        }
        match link::connect(&place::reachable(&folder.join(SOCKET))).await {
            Ok(link) => {
                let (kept, hearing) = Self::with(async { Ok(link) });
                Ok(Found::Runs(kept, hearing))
            }
            Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => {
                let note =
                    fs::read_to_string(folder.join(NOTE)).or_else(|error| if error.kind() == ErrorKind::NotFound { Ok(String::new()) } else { Err(error) })?;
                fs::remove_dir_all(folder)?;
                Ok(Found::Lost(note))
            }
            Err(error) => Err(error),
        }
    }

    /// The names of all of this panel's.
    pub fn names() -> io::Result<Vec<String>> {
        match fs::read_dir(all()?) {
            Ok(found) => found.map(|entry| Ok(entry?.file_name().to_string_lossy().into())).collect(),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(error),
        }
    }

    fn with(link: impl Future<Output = io::Result<(Sender, Reader)>> + Send + 'static) -> (Self, Hearing) {
        let (asks, mut waiting) = mpsc::unbounded_channel();
        let (tell, heard) = mpsc::channel(1);
        tokio::spawn(async move {
            let heard = async {
                let (sender, mut reader) = link.await?;
                tokio::spawn(async move {
                    while let Some(frame) = waiting.recv().await {
                        sender.send(frame);
                    }
                });
                while let Some(frame) = reader.next().await? {
                    let heard = match frame.read_stream() {
                        Some((_, bytes)) if frame.kind == FrameKind::Stream => Heard::Printed(bytes.into()),
                        _ => Heard::Told(frame.read_json()?),
                    };
                    let last = matches!(heard, Heard::Told(Tell::Ended { .. }));
                    if tell.send(heard).await.is_err() || last {
                        return Ok(());
                    }
                }
                Err(io::Error::other("its keeper is gone"))
            };
            if let Err(error) = heard.await {
                // quiet: fails only when nobody listens anymore
                let _ = tell.send(Heard::Failed(error.to_string())).await;
            }
        });
        (Self(asks), Hearing(heard))
    }

    pub fn write(&self, bytes: &[u8]) {
        self.send(Frame::stream(0, 0, bytes));
    }

    pub fn ask(&self, ask: &Ask) {
        self.send(Frame::json(FrameKind::Control, 0, ask));
    }

    fn send(&self, frame: Frame) {
        // quiet: fails only once it has ended, which `Hearing` says
        let _ = self.0.send(frame);
    }
}

/// Makes a program outlive the one that starts it: what's typed where that runs, such as Ctrl+C,
/// isn't for it. On Windows it gets a console that nobody sees.
pub fn on_its_own(command: &mut Command) {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(command, 0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(command, windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
}

/// What a keeper prints once its program runs. Anything else is why it doesn't.
pub const READY: &str = "ready";
/// The socket in a keeper's folder.
pub const SOCKET: &str = "s";
/// And what a panel noted last.
pub const NOTE: &str = "note";

fn var(name: &str) -> io::Result<std::ffi::OsString> {
    env::var_os(name).ok_or_else(|| io::Error::other(format!("{name} isn't set: Paperboard starts this program")))
}

fn all() -> io::Result<PathBuf> {
    Ok(var(place::KEEP_VAR)?.into())
}

/// Whether a program can be called so.
pub fn is_name(name: &str) -> bool {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte);
    (1..=64).contains(&name.len()) && !name.starts_with('.') && name.bytes().all(plain)
}

fn folder(name: &str) -> io::Result<PathBuf> {
    if !is_name(name) {
        return Err(io::Error::other(format!("{name:?} can't name a program")));
    }
    Ok(Path::new(&all()?).join(name))
}
