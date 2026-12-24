//! Runs the daemon, with a program standing in for a panel and this test for the app.
#![cfg(unix)]
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Child, Command, ExitStatus},
    time::{Duration, Instant},
};

use paper::{
    Control, Frame, FrameKind, PROTOCOL,
    link::{self, Reader, Sender},
    place,
};
use tempfile::TempDir;
use tokio::time::{sleep, timeout};

/// Leaves its token where the test finds it, which then speaks as this panel. Ends when told to.
const PANEL: &str = "#!/bin/sh\necho $PAPERBOARD_TOKEN > $PAPERBOARD_PANEL_DATA/token\nwhile [ ! -e $PAPERBOARD_PANEL_DATA/end ]; do sleep 0.02; done\n";
const ID: &str = "dev.paperboard.test";

struct Daemon {
    dir: TempDir,
    process: Child,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        // quiet: a test may have ended it already
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Daemon {
    fn start(args: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let panel = dir.path().join("panels").join(ID);
        fs::create_dir_all(&panel).unwrap();
        fs::create_dir_all(dir.path().join("panels/not-a-panel")).unwrap();
        fs::write(panel.join("manifest.json"), format!(r#"{{"id":"{ID}","name":"Test","version":"1.0.0","program":"run"}}"#)).unwrap();
        fs::write(panel.join("run"), PANEL).unwrap();
        fs::set_permissions(panel.join("run"), fs::Permissions::from_mode(0o755)).unwrap();
        let process = run(dir.path(), args);
        Self { dir, process }
    }

    fn data(&self) -> std::path::PathBuf {
        self.dir.path().join("panel-data").join(ID)
    }

    async fn connect(&self) -> Peer {
        let socket = place::socket(self.dir.path());
        until(|| socket.exists()).await;
        let (sender, reader) = link::connect(&socket).await.unwrap();
        Peer { sender, reader }
    }

    /// An app that has said hello, and where its view IDs start.
    async fn app(&self) -> (Peer, u64) {
        let mut app = self.connect().await;
        app.say(&Control::HelloApp { protocol: PROTOCOL });
        let Control::Welcome { views, .. } = app.hear().await else { panic!("no welcome") };
        let Control::Panels { panels } = app.hear().await else { panic!("no panels") };
        assert_eq!(panels.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), [ID]);
        (app, views)
    }

    /// The panel, once the daemon has started it.
    async fn panel(&self) -> Peer {
        let token = self.data().join("token");
        until(|| fs::read_to_string(&token).is_ok_and(|text| text.ends_with('\n'))).await;
        let panel = self.connect().await;
        panel.say(&Control::HelloPanel { protocol: PROTOCOL, token: fs::read_to_string(&token).unwrap().trim().into() });
        fs::remove_file(token).unwrap();
        panel
    }

    async fn ended(&mut self) -> ExitStatus {
        let mut status = None;
        until(|| {
            status = self.process.try_wait().unwrap();
            status.is_some()
        })
        .await;
        status.unwrap()
    }
}

struct Peer {
    sender: Sender,
    reader: Reader,
}

impl Peer {
    fn say(&self, message: &Control) {
        self.sender.send(Frame::json(FrameKind::Control, 0, message));
    }

    async fn frame(&mut self) -> Option<Frame> {
        timeout(Duration::from_secs(10), self.reader.next()).await.expect("nothing was said").unwrap()
    }

    async fn hear(&mut self) -> Control {
        self.frame().await.expect("the connection closed").read_json().unwrap()
    }
}

fn run(home: &Path, args: &[&str]) -> Child {
    let mut command = Command::new(env!("CARGO_BIN_EXE_papercrane"));
    command.args(args).env("PAPERBOARD_DIR", home).env("PAPERBOARD_PANELS", home.join("panels")).spawn().unwrap()
}

async fn until(mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(20), "waited too long");
        sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn a_view_joins_an_app_to_a_panel_until_either_ends() {
    let daemon = Daemon::start(&[]);
    let (mut app, views) = daemon.app().await;
    app.say(&Control::OpenView { view: views, panel: ID.into() });
    let mut panel = daemon.panel().await;
    assert_eq!(panel.hear().await, Control::OpenView { view: views, panel: String::new() });

    // Both ways, in order, whatever is inside
    for (from, to) in [(&panel.sender, &mut app.reader), (&app.sender, &mut panel.reader)] {
        let sent = [Frame { kind: FrameKind::View, view: views, body: b"not even JSON".into() }, Frame::stream(views, 1, &[7; 300_000])];
        sent.iter().for_each(|frame| from.send(frame.clone()));
        for frame in sent {
            assert_eq!(to.next().await.unwrap(), Some(frame));
        }
    }

    // Another app can't reach into this one's view, or take its ID
    let (mut other, _) = daemon.app().await;
    other.sender.send(Frame { kind: FrameKind::View, view: views, body: b"mine now".into() });
    other.say(&Control::OpenView { view: views, panel: ID.into() });
    assert!(matches!(other.hear().await, Control::Refused { .. }));
    assert_eq!(other.frame().await, None);

    drop(app);
    assert_eq!(panel.hear().await, Control::CloseView { view: views });

    let (mut app, views) = daemon.app().await;
    app.say(&Control::OpenView { view: views + 1, panel: ID.into() });
    assert_eq!(panel.hear().await, Control::OpenView { view: views + 1, panel: String::new() });
    fs::write(daemon.data().join("end"), "").unwrap();
    assert_eq!(app.hear().await, Control::ViewLost { view: views + 1, why: "Test stopped.".into() });

    // It starts again when it's next opened
    fs::remove_file(daemon.data().join("end")).unwrap();
    app.say(&Control::OpenView { view: views + 2, panel: ID.into() });
    assert_eq!(daemon.panel().await.hear().await, Control::OpenView { view: views + 2, panel: String::new() });
}

#[tokio::test]
async fn only_a_panel_being_started_may_connect_as_one() {
    let daemon = Daemon::start(&[]);
    for hello in
        [Control::HelloPanel { protocol: PROTOCOL, token: String::new() }, Control::HelloApp { protocol: PROTOCOL + 1 }, Control::CloseView { view: 1 }]
    {
        let mut stranger = daemon.connect().await;
        stranger.say(&hello);
        assert!(matches!(stranger.hear().await, Control::Refused { .. }));
        assert_eq!(stranger.frame().await, None);
    }
    let mode = fs::metadata(place::socket(daemon.dir.path())).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[tokio::test]
async fn stopping_lets_panels_finish_and_a_crash_leaves_nothing_in_the_way() {
    let mut daemon = Daemon::start(&[]);
    let (app, views) = daemon.app().await;
    app.say(&Control::OpenView { view: views, panel: ID.into() });
    let mut panel = daemon.panel().await;
    panel.hear().await;

    let mut second = run(daemon.dir.path(), &[]);
    assert!(!second.wait().unwrap().success(), "two daemons ran in one folder");

    Command::new("kill").arg(daemon.process.id().to_string()).status().unwrap();
    assert_eq!(panel.frame().await, None);
    sleep(Duration::from_millis(300)).await;
    assert!(daemon.process.try_wait().unwrap().is_none(), "it didn't wait for its panel");
    fs::write(daemon.data().join("end"), "").unwrap();
    assert!(daemon.ended().await.success());

    daemon.process = run(daemon.dir.path(), &[]);
    daemon.app().await;
    daemon.process.kill().unwrap();
    daemon.process.wait().unwrap();
    let socket = place::socket(daemon.dir.path());
    assert!(socket.exists());
    daemon.process = run(daemon.dir.path(), &[]);
    until(|| std::os::unix::net::UnixStream::connect(&socket).is_ok()).await;
    daemon.app().await;
}

#[tokio::test]
async fn one_an_app_started_ends_after_the_last_app() {
    let mut daemon = Daemon::start(&["--with-app"]);
    let app = daemon.app().await;
    sleep(Duration::from_secs(6)).await;
    assert!(daemon.process.try_wait().unwrap().is_none(), "it left while an app was open");
    drop(app);
    assert!(daemon.ended().await.success());
}
