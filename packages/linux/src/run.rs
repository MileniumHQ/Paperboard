//! The program that stands for another in a small Linux.
use std::{
    env,
    fs::{self, File},
    io::{BufRead, BufReader, Write, pipe},
    os::{
        fd::{AsFd, OwnedFd},
        unix::fs::PermissionsExt,
    },
    path::{Path, PathBuf},
    process::{Command, ExitCode},
    sync::{Arc, mpsc},
    thread,
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use tokio::{
    runtime,
    signal::unix::{SignalKind, signal},
    task::JoinSet,
};

use crate::{boot, forward::Port, machine};

/// It has half of the computer's memory, up to this, and takes what it uses.
const MOST: u64 = 16 << 30;
const MEGABYTE: u64 = 1 << 20;
/// What programs load first there, when they're for another processor.
const LOW: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/low.so"));
/// A library that Debian has in a package of its own, as far as games use it.
const CURL: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/curl.so"));
/// Whom the Mac trusts, for programs that speak with websites.
const TRUSTED: &str = "/etc/ssl/cert.pem";
/// How long its last words may take, once it's off.
const LAST: Duration = Duration::from_secs(2);
/// What it's told as on Linux. No other has a meaning for a program that nobody sits at.
const SIGNALS: [(&str, SignalKind); 3] = [("TERM", SignalKind::terminate()), ("INT", SignalKind::interrupt()), ("HUP", SignalKind::hangup())];

#[derive(Default)]
struct Asked {
    files: PathBuf,
    folders: Vec<PathBuf>,
    /// And whether only this computer reaches them.
    ports: Vec<(u16, bool)>,
    /// Its columns and rows.
    terminal: Option<String>,
    env: Vec<(String, String)>,
    words: Vec<String>,
}

fn read(mut words: impl Iterator<Item = String>) -> Result<Asked> {
    let mut own = Asked { files: words.next().context("where are its files?")?.into(), ..Default::default() };
    while let Some(word) = words.next() {
        if word == "--" {
            own.words = words.collect();
            break;
        }
        let of = words.next().with_context(|| format!("{word} of what?"))?;
        match word.as_str() {
            "--folder" => own.folders.push(of.into()),
            "--port" | "--private" => own.ports.push((of.parse()?, word == "--private")),
            "--terminal" => own.terminal = Some(of),
            "--env" => own.env.push((of.clone(), env::var(&of)?)),
            _ => bail!("{word} isn't known"),
        }
    }
    ensure!(!own.words.is_empty(), "there's nothing to run");
    Ok(own)
}

/// Lets this account do anything with what's made in these folders, however that's made. A program may make a file
/// that it can't read, and go on reading it: on Linux it has it open, but here the Mac opens it once more.
fn open_up(folder: &Path) -> Result<()> {
    let rights = "list,add_file,search,delete,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,read,write,append,execute";
    let name = Command::new("/usr/bin/id").arg("-un").output()?.stdout;
    let rule = format!("user:{} allow {rights},file_inherit,directory_inherit", String::from_utf8(name)?.trim());
    let went = Command::new("/usr/bin/find").arg(folder).args(["-type", "d", "-exec", "/bin/chmod", "+a", &rule, "{}", "+"]).output()?;
    ensure!(went.status.success(), "{}", String::from_utf8_lossy(&went.stderr).trim());
    Ok(())
}

fn memory() -> Result<u64> {
    let (mut bytes, mut size) = (0_u64, size_of::<u64>());
    // SAFETY: there's room for the number that this has, and it's told how much
    let went = unsafe { libc::sysctlbyname(c"hw.memsize".as_ptr(), (&raw mut bytes).cast(), &raw mut size, std::ptr::null_mut(), 0) };
    ensure!(went == 0, "{}", std::io::Error::last_os_error());
    Ok((bytes / 2).min(MOST) / MEGABYTE * MEGABYTE)
}

/// Has the terminal that this is in change nothing of what's typed and printed, as the one in there does all of that.
fn pass_all() -> Result<()> {
    // SAFETY: it's filled in before it's read, and changed and given back as the C library has it
    let went = unsafe {
        let mut now = std::mem::zeroed();
        libc::tcgetattr(libc::STDIN_FILENO, &raw mut now) == 0 && {
            libc::cfmakeraw(&raw mut now);
            libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &raw const now) == 0
        }
    };
    ensure!(went, "it's in no terminal: {}", std::io::Error::last_os_error());
    Ok(())
}

fn file(own: impl Into<OwnedFd>) -> File {
    own.into().into()
}

pub fn run(words: impl Iterator<Item = String>) -> Result<ExitCode> {
    let own = read(words)?;
    let threads = runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build()?;
    // Before the machine, as a port may be another program's
    let open = async {
        let mut open = Vec::new();
        for (port, private) in &own.ports {
            open.push(Port::open(*port, *private).await.with_context(|| format!("port {port}"))?);
        }
        Ok::<_, anyhow::Error>(open)
    };
    let open = threads.block_on(open)?;

    // Only this account may look into it, as secrets can be in there
    let beside = tempfile::tempdir()?;
    fs::set_permissions(beside.path(), fs::Permissions::from_mode(0o700))?;
    let place = env::current_dir()?;
    fs::write(beside.path().join("start"), boot::start(place.to_str().context("its folder has a name that can't be read")?, &own.env, &own.words))?;
    fs::write(beside.path().join("low.so"), LOW)?;
    fs::write(beside.path().join("curl.so"), CURL)?;
    fs::copy(TRUSTED, beside.path().join("trusted.pem")).context(TRUSTED)?;
    if let Some(terminal) = &own.terminal {
        fs::write(beside.path().join("terminal"), terminal)?;
    }
    let start = beside.path().join("files");
    fs::write(&start, boot::files(&fs::read(own.files.join("files"))?)?)?;
    let mut folders = vec![("files".into(), own.files.clone(), true), ("own".into(), beside.path().into(), true)];
    let mut shares = String::new();
    for (number, folder) in own.folders.iter().enumerate() {
        let path = folder.to_str().filter(|own| !own.contains(['\n', '\t'])).context("a folder has a name that can't be read")?;
        open_up(folder)?;
        let name = format!("folder{number}");
        shares += &format!("{name}\t{path}\n");
        folders.push((name, folder.clone(), false));
    }
    fs::write(beside.path().join("shares"), shares)?;

    let ((told, tell), (hears, says)) = (pipe()?, pipe()?);
    let lines = [(file(std::io::stdin().as_fd().try_clone_to_owned()?), file(std::io::stdout().as_fd().try_clone_to_owned()?)), (file(told), file(says))];
    let parts = machine::Parts { kernel: own.files.join("kernel"), start, folders, lines, memory: memory()? };

    let (ended, end) = mpsc::channel();
    let (forwarding, inside) = (threads.handle().clone(), beside.path().to_owned());
    thread::spawn(move || {
        let (mut open, mut forwards) = (Some(open), JoinSet::new());
        for line in BufReader::new(hears).lines().map_while(Result::ok) {
            match line.trim().split_once(' ') {
                // It has read all that it was given, and knows its address
                Some(("at", address)) => {
                    // quiet: they're away already
                    let _ = (fs::remove_file(inside.join("start")), fs::remove_file(inside.join("files")));
                    let Ok(address) = address.parse() else { continue };
                    for port in open.take().into_iter().flatten() {
                        forwards.spawn_on(port.forward(address), &forwarding);
                    }
                }
                // quiet: nobody waits for it anymore
                Some(("ended", code)) => drop(ended.send(Ok(code.parse().unwrap_or(1)))),
                // quiet: nobody waits for it anymore
                Some(("failed", what)) => drop(ended.send(Err(anyhow!("no {what}")))),
                _ => {}
            }
        }
    });
    let tell = Arc::new(tell);
    let within = threads.enter();
    for (name, kind) in SIGNALS {
        let (mut heard, tell) = (signal(kind)?, tell.clone());
        threads.spawn(async move {
            while heard.recv().await.is_some() {
                // quiet: it has ended
                let _ = writeln!(&*tell, "{name}");
            }
        });
    }
    drop(within);
    if own.terminal.is_some() {
        pass_all()?;
    }
    machine::run(parts, file(std::io::stderr().as_fd().try_clone_to_owned()?))?;
    let code: u8 = end.recv_timeout(LAST).context("it ended by itself")??;
    Ok(code.into())
}
