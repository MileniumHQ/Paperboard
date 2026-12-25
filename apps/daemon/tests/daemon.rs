//! The daemon between apps, panels and browsers.
mod common;

use std::{
    fs,
    io::{BufRead, BufReader},
    process::{Command, Stdio},
    time::Duration,
};

use common::{Daemon, ID, open, opened, run, until};
use futures_util::{SinkExt, StreamExt};
use paper::{Control, Frame, FrameKind, Loss, PROTOCOL, Refusal, place};
use tokio::{
    net::TcpStream,
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

#[tokio::test]
async fn a_view_joins_an_app_to_a_panel_until_either_ends() {
    let daemon = Daemon::start(&[]);
    let (mut app, views) = daemon.app().await;
    app.say(&open(views, ID));
    let mut panel = daemon.panel().await;
    assert_eq!(panel.hear().await, opened(views, ""));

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
    other.say(&open(views, ID));
    assert!(matches!(other.hear().await, Control::Refused { .. }));
    assert_eq!(other.frame().await, None);

    drop(app);
    assert_eq!(panel.hear().await, Control::CloseView { view: views });

    let (mut app, views) = daemon.app().await;
    app.say(&open(views + 1, ID));
    assert_eq!(panel.hear().await, opened(views + 1, ""));
    fs::write(daemon.data().join("end"), "").unwrap();
    assert_eq!(app.hear().await, Control::ViewLost { view: views + 1, why: Loss::Stopped });

    // It starts again when it's next opened
    fs::remove_file(daemon.data().join("end")).unwrap();
    app.say(&open(views + 2, ID));
    assert_eq!(daemon.panel().await.hear().await, opened(views + 2, ""));
}

#[tokio::test]
async fn only_a_panel_being_started_may_connect_as_one() {
    let daemon = Daemon::start(&[]);
    for hello in [
        Control::HelloPanel { protocol: PROTOCOL, token: String::new() },
        Control::HelloApp { protocol: PROTOCOL + 1, pass: String::new(), again: String::new() },
        Control::CloseView { view: 1 },
    ] {
        let mut stranger = daemon.connect().await;
        stranger.say(&hello);
        assert!(matches!(stranger.hear().await, Control::Refused { .. }));
        assert_eq!(stranger.frame().await, None);
    }
    #[cfg(unix)]
    {
        let mode = std::os::unix::fs::PermissionsExt::mode(&fs::metadata(place::socket(daemon.dir.path())).unwrap().permissions());
        assert_eq!(mode & 0o777, 0o600);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn stopping_lets_panels_finish() {
    let mut daemon = Daemon::start(&[]);
    let (app, views) = daemon.app().await;
    app.say(&open(views, ID));
    let mut panel = daemon.panel().await;
    panel.hear().await;

    Command::new("kill").arg(daemon.process.id().to_string()).status().unwrap();
    assert_eq!(panel.frame().await, None);
    sleep(Duration::from_millis(300)).await;
    assert!(daemon.process.try_wait().unwrap().is_none(), "it didn't wait for its panel");
    fs::write(daemon.data().join("end"), "").unwrap();
    assert!(daemon.ended().await.success());
}

#[tokio::test]
async fn one_runs_in_a_folder_and_a_crash_leaves_nothing_in_the_way() {
    let mut daemon = Daemon::start(&[]);
    daemon.app().await;
    let mut second = run(daemon.dir.path(), &[]);
    assert!(!second.wait().unwrap().success(), "two daemons ran in one folder");
    daemon.process.kill().unwrap();
    daemon.process.wait().unwrap();
    let socket = place::socket(daemon.dir.path());
    assert!(socket.exists());
    daemon.process = run(daemon.dir.path(), &[]);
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

/// Says hello from a browser, and returns what it's told until the daemon falls silent.
async fn browse(address: &str, pass: &str, again: &str) -> (WebSocketStream<MaybeTlsStream<TcpStream>>, Vec<Control>) {
    let (mut socket, _) = connect_async(address.replace("http", "ws") + "/connect").await.unwrap();
    let mut out = Vec::new();
    Frame::json(FrameKind::Control, 0, &Control::HelloApp { protocol: PROTOCOL, pass: pass.into(), again: again.into() }).append_to(&mut out);
    // Where a message ends means nothing
    for part in out.chunks(5) {
        socket.send(Message::binary(part.to_vec())).await.unwrap();
    }
    let (mut bytes, mut heard) = (Vec::new(), Vec::new());
    while let Ok(Some(Ok(message))) = timeout(Duration::from_millis(400), socket.next()).await {
        bytes.extend(message.into_data());
    }
    let mut from = bytes.as_slice();
    while let Some(frame) = Frame::read(&mut from).await.unwrap() {
        heard.push(frame.read_json().unwrap());
    }
    (socket, heard)
}

#[tokio::test]
async fn a_browser_needs_the_pass_and_comes_back_to_its_views() {
    let daemon = Daemon::start(&[]);
    let (mut app, _) = daemon.app().await;
    app.say(&Control::AskPage);
    let Control::Page { address } = app.hear().await else { panic!("no address") };
    let (address, pass) = address.split_once("/#").unwrap();

    let mut request = (address.replace("http", "ws") + "/connect").into_client_request().unwrap();
    request.headers_mut().insert("origin", HeaderValue::from_static("https://elsewhere.dev"));
    assert!(connect_async(request).await.is_err(), "another site's page got in");
    for guess in ["", "a guess"] {
        assert!(matches!(browse(address, guess, "").await.1[..], [Control::Refused { reason: Refusal::Pass, .. }]));
    }

    let (mut socket, heard) = browse(address, pass, "").await;
    let [Control::Welcome { views, key, .. }, Control::Preferences { .. }, Control::Panels { .. }, Control::Computers { .. }] = &heard[..] else {
        panic!("{heard:?}")
    };
    // It can be anywhere, whatever it says
    let mut out = Vec::new();
    Frame::json(FrameKind::Control, 0, &opened(*views, ID)).append_to(&mut out);
    socket.send(Message::binary(out)).await.unwrap();
    let mut panel = daemon.panel().await;
    assert_eq!(panel.hear().await, open(*views, ""));
    drop(socket);

    // What the panel shows now is asked for again, and nobody without the key gets it
    let (_other, heard) = browse(address, pass, "a guess").await;
    assert!(matches!(&heard[0], Control::Welcome { views: other, .. } if other != views));
    let (_socket, heard) = browse(address, pass, key).await;
    assert!(matches!(&heard[0], Control::Welcome { views: same, .. } if same == views));
    assert_eq!(panel.hear().await, open(*views, ""));
}

/// Two daemons of different versions would overwrite each other's files.
#[tokio::test]
async fn it_stays_out_of_a_folder_that_v05_has_open() {
    testkit::older::code();
    let mut older = Command::new("bun").arg(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/older.ts")).stdout(Stdio::piped()).spawn().unwrap();
    let mut port = String::new();
    BufReader::new(older.stdout.take().unwrap()).read_line(&mut port).unwrap();
    let mut daemon = Daemon::start(&[]);
    let crane =
        |token: &str| fs::write(daemon.dir.path().join("local/crane.json"), format!(r#"{{"port":{},"token":"{token}","pid":1}}"#, port.trim())).unwrap();
    daemon.connect().await;
    daemon.process.kill().unwrap();
    daemon.process.wait().unwrap();

    crane("its token");
    assert_eq!(run(daemon.dir.path(), &[]).wait().unwrap().code(), Some(place::OLDER_RUNS.into()));
    // Another program has that port now, so the file is an old one
    crane("another token");
    daemon.process = run(daemon.dir.path(), &[]);
    daemon.connect().await;
    older.kill().unwrap();
    older.wait().unwrap();
}

#[tokio::test]
async fn a_panel_with_something_to_do_runs_without_a_window() {
    let mut daemon = Daemon::start(&[]);
    let (app, views) = daemon.app().await;
    app.say(&open(views, ID));
    let panel = daemon.panel().await;
    panel.say(&Control::KeepRunning { on: true });
    let kept = daemon.dir.path().join("local/running.json");
    until(|| fs::read_to_string(&kept).is_ok_and(|text| text.contains(ID))).await;
    drop((app, panel));

    // Nobody opens it, and it's there
    let mut again = async || {
        daemon.process.kill().unwrap();
        daemon.process.wait().unwrap();
        // It ends with its daemon, which this one didn't do for it
        fs::write(daemon.data().join("end"), "").unwrap();
        sleep(Duration::from_millis(100)).await;
        fs::remove_file(daemon.data().join("end")).unwrap();
        daemon.process = run(daemon.dir.path(), &[]);
        daemon.panel().await
    };
    let panel = again().await;
    panel.say(&Control::KeepSecret { name: "token".into(), value: Some("abc".into()) });
    panel.say(&Control::KeepRunning { on: false });
    until(|| fs::read_to_string(&kept).is_ok_and(|text| !text.contains(ID))).await;

    // From before that was kept, it may have something to do
    fs::remove_file(&kept).unwrap();
    let mut panel = again().await;
    let secret = std::mem::take(&mut panel.told).into_iter().find_map(|told| if let Control::Secrets { values, .. } = told { Some(values) } else { None });
    assert_eq!(secret.unwrap().get("token").map(String::as_str), Some("abc"));
    // Nothing is written over secrets that can't be read
    fs::write(daemon.dir.path().join("local/secrets.json"), "{").unwrap();
    panel.say(&Control::KeepSecret { name: "token".into(), value: None });
    while !matches!(panel.hear().await, Control::SecretNotKept { name, .. } if name == "token") {}
}

#[tokio::test]
async fn there_is_one_window() {
    let daemon = Daemon::start(&["--headless"]);
    let (mut first, _) = daemon.app().await;
    first.say(&Control::ShowWindow);
    assert!(matches!(first.hear().await, Control::WindowShown { already: false }));
    assert!(matches!(first.hear().await, Control::Running { panels: 0 }));
    let (mut second, _) = daemon.app().await;
    second.say(&Control::ShowWindow);
    assert!(matches!(second.hear().await, Control::WindowShown { already: true }));
    assert!(matches!(first.hear().await, Control::ShowWindow));
    // Once it's gone, the next one is it
    drop(first);
    loop {
        second.say(&Control::ShowWindow);
        if matches!(second.hear().await, Control::WindowShown { already: false }) {
            break;
        }
    }
}
