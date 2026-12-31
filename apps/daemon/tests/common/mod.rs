//! Runs the daemon, with a program standing in for a panel and the test for the app.
#![allow(dead_code, reason = "each test uses its own part")]
use std::{
    ffi::OsStr,
    fs,
    path::Path,
    process::{Child, Command, ExitStatus},
    time::{Duration, Instant},
};

use paper::{
    Adding, Control, Frame, FrameKind, Opening, PROTOCOL,
    link::{self, Reader, Sender},
    place,
};
use serde_json::Value;
use tempfile::TempDir;
use tokio::time::{sleep, timeout};

/// Leaves its token where the test finds it, which then speaks as this panel. Ends when told to.
#[cfg(windows)]
pub const PANEL: &str = "@echo off\r\n>\"%PAPERBOARD_PANEL_DATA%\\token\" echo %PAPERBOARD_TOKEN%\r\n:again\r\nif exist \"%PAPERBOARD_PANEL_DATA%\\end\" exit\r\nif exist \"%PAPERBOARD_PANEL_DATA%\" goto again\r\n";
#[cfg(unix)]
pub const PANEL: &str = "#!/bin/sh\necho $PAPERBOARD_TOKEN > $PAPERBOARD_PANEL_DATA/token\nwhile [ -d $PAPERBOARD_PANEL_DATA ] && [ ! -e $PAPERBOARD_PANEL_DATA/end ]; do sleep 0.02; done\n";
pub const ID: &str = "dev.paperboard.test";

pub struct Daemon {
    pub dir: TempDir,
    pub process: Child,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        // quiet: a test may have ended it already
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Daemon {
    pub fn start(args: &[&str]) -> Self {
        Self::start_in(tempfile::tempdir().unwrap(), args)
    }

    pub fn start_in(dir: TempDir, args: &[&str]) -> Self {
        Self::start_with(dir, args, &[])
    }

    pub fn start_with(dir: TempDir, args: &[&str], vars: &[(&str, &OsStr)]) -> Self {
        let panel = dir.path().join("panels").join(ID);
        fs::create_dir_all(&panel).unwrap();
        let program = if cfg!(windows) { "run.cmd" } else { "run" };
        fs::write(panel.join("manifest.json"), format!(r#"{{"id":"{ID}","name":"Test","version":"1.0.0","program":"{program}","blocks":true}}"#)).unwrap();
        fs::write(panel.join(program), PANEL).unwrap();
        #[cfg(unix)]
        fs::set_permissions(panel.join(program), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        fs::create_dir_all(dir.path().join("web")).unwrap();
        fs::write(dir.path().join("web/index.html"), "the page").unwrap();
        // Any that's free
        fs::create_dir_all(dir.path().join("local")).unwrap();
        fs::write(dir.path().join("local/network.json"), r#"{"port":0,"nearby":false}"#).unwrap();
        // A test may have put one of its own there
        let own = dir.path().join("bin/papercrane");
        let papercrane = if own.is_file() { &own } else { Path::new(env!("CARGO_BIN_EXE_papercrane")) };
        let process = command_of(papercrane, dir.path(), args).envs(vars.iter().copied()).spawn().unwrap();
        Self { dir, process }
    }

    pub fn data(&self) -> std::path::PathBuf {
        self.dir.path().join("files").join(ID)
    }

    pub async fn connect(&self) -> Peer {
        let socket = place::socket(self.dir.path());
        let start = Instant::now();
        let (sender, reader) = loop {
            match link::connect(&socket).await {
                Ok(link) => break link,
                Err(error) => assert!(start.elapsed() < Duration::from_secs(20), "{error}"),
            }
            sleep(Duration::from_millis(10)).await;
        };
        Peer { sender, reader, views: 0, computers: None, told: Vec::new() }
    }

    /// An app that has said hello, and where its view IDs start.
    pub async fn app(&self) -> (Peer, u64) {
        let mut app = self.connect().await;
        app.say(&hello(""));
        let Control::Welcome { views, .. } = app.hear().await else { panic!("no welcome") };
        let Control::Preferences { .. } = app.hear().await else { panic!("no preferences") };
        let Control::Panels { panels } = app.hear().await else { panic!("no panels") };
        assert_eq!(panels.iter().map(|p| p.id.as_str()).filter(|id| !paper::is_own(id)).collect::<Vec<_>>(), [ID]);
        for _ in ["computers", "pairing"] {
            app.frame().await.unwrap();
        }
        (app, views)
    }

    /// The panel, once the daemon has started it.
    pub async fn panel(&self) -> Peer {
        self.panel_named(ID).await
    }

    pub async fn panel_named(&self, id: &str) -> Peer {
        let token = self.dir.path().join("files").join(id).join("token");
        until(|| fs::read_to_string(&token).is_ok_and(|text| text.ends_with('\n'))).await;
        let mut panel = self.connect().await;
        panel.say(&Control::HelloPanel { protocol: PROTOCOL, token: fs::read_to_string(&token).unwrap().trim().into() });
        // On Windows it can't be deleted while the panel that wrote it still has it open
        until(|| fs::remove_file(&token).is_ok()).await;
        let Control::Welcome { views, .. } = panel.hear().await else { panic!("no welcome") };
        panel.views = views;
        loop {
            match panel.frame().await.unwrap().read_json().unwrap() {
                Control::Shared { .. } => return panel,
                told => panel.told.push(told),
            }
        }
    }

    pub async fn ended(&mut self) -> ExitStatus {
        let mut status = None;
        until(|| {
            status = self.process.try_wait().unwrap();
            status.is_some()
        })
        .await;
        status.unwrap()
    }
}

pub struct Peer {
    pub sender: Sender,
    pub reader: Reader,
    /// Where the IDs of the views it opens start.
    pub views: u64,
    /// The group as it was last heard.
    pub computers: Option<Control>,
    /// What a panel was told before anything happened.
    pub told: Vec<Control>,
}

impl Peer {
    pub fn say(&self, message: &Control) {
        self.sender.send(Frame::json(FrameKind::Control, 0, message));
    }

    pub async fn frame(&mut self) -> Option<Frame> {
        let frame = timeout(Duration::from_secs(10), self.reader.next()).await.expect("nothing was said").unwrap();
        if let Some(computers) = frame.as_ref().and_then(|frame| frame.read_json().ok()).filter(|message| matches!(message, Control::Computers { .. })) {
            self.computers = Some(computers);
        }
        frame
    }

    /// The next message, but for news of the group and of where backups can be kept.
    pub async fn hear(&mut self) -> Control {
        loop {
            let message = self.frame().await.expect("the connection closed").read_json().unwrap();
            if !matches!(message, Control::Computers { .. } | Control::Pairing { .. } | Control::BackupPlaces { .. }) {
                return message;
            }
        }
    }

    /// Waits for news of the group that answers `wanted`.
    pub async fn news<T>(&mut self, wanted: impl Fn(Control) -> Option<T>) -> T {
        loop {
            if let Some(found) = wanted(self.frame().await.expect("the connection closed").read_json().unwrap()) {
                return found;
            }
        }
    }
}

pub fn run(home: &Path, args: &[&str]) -> Child {
    command(home, args).spawn().unwrap()
}

fn command(home: &Path, args: &[&str]) -> Command {
    command_of(env!("CARGO_BIN_EXE_papercrane").as_ref(), home, args)
}

fn command_of(papercrane: &Path, home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(papercrane);
    command
        .args(args)
        .env("PAPERBOARD_DISKS", home.join("disks"))
        .env("PAPERBOARD_DIR", home)
        .env("PAPERBOARD_PANELS", home.join("panels"))
        .env("PAPERBOARD_WEB", home.join("web"));
    command
}

pub fn hello(again: &str) -> Control {
    Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: again.into() }
}

pub fn open(view: u64, panel: &str) -> Control {
    Control::OpenView(Opening { view, panel: panel.into(), lang: "es-419".into(), ..Default::default() })
}

/// What a panel hears of a view that's in the app's window, or says it is (`here`).
pub fn opened(view: u64, panel: &str) -> Control {
    let Control::OpenView(ask) = open(view, panel) else { unreachable!() };
    Control::OpenView(Opening { here: true, ..ask })
}

pub async fn until(mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(20), "waited too long");
        sleep(Duration::from_millis(10)).await;
    }
}

/// Where a daemon on this computer answers others.
pub fn address(daemon: &Daemon) -> String {
    let network: Value = serde_json::from_slice(&fs::read(daemon.dir.path().join("local/network.json")).unwrap()).unwrap();
    format!("127.0.0.1:{}", network["port"])
}

pub async fn show_code(app: &mut Peer) -> String {
    app.say(&Control::ShowCode);
    app.news(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code.digits) } else { None }).await
}

/// How adding a computer goes on from what it was doing.
pub async fn adding(app: &mut Peer) -> Adding {
    app.news(|news| match news {
        Control::Pairing { adding: Some(adding), .. } if !matches!(adding, Adding::Asking { .. }) => Some(adding),
        _ => None,
    })
    .await
}

pub async fn pair(from: &mut Peer, to: &Daemon, shows: &mut Peer) {
    let code = show_code(shows).await;
    from.say(&Control::AddComputer { address: address(to), code });
    let added = adding(from).await;
    assert!(matches!(added, Adding::Added { one_way: false, .. }), "{added:?}");
}
