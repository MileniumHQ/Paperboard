//! Runs the panel with real shells, with this test as the daemon and the windows.
#![cfg(unix)]
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::LazyLock,
    time::Duration,
};

use paper::{
    Action, ComputerInfo, Control, Frame, FrameKind, Node, Opening, ViewMessage,
    keep::Ask,
    link::{self, Reader, Sender},
    place,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::{
    net::UnixListener,
    time::{sleep, timeout},
};

struct Terminal {
    dir: TempDir,
    process: Child,
    sender: Sender,
    reader: Reader,
    /// What each window shows, and what each of its terminals printed.
    shown: HashMap<u64, Node>,
    printed: HashMap<(u64, u32), String>,
    sizes: HashMap<(u64, u32), (u16, u16)>,
    ended: HashSet<(u64, u32)>,
    /// Whether what's printed is said to be drawn.
    draws: bool,
}

impl Drop for Terminal {
    fn drop(&mut self) {
        // quiet: a test may have ended it already
        let _ = self.process.kill();
        let _ = self.process.wait();
        // Its shells would go on
        for shell in fs::read_dir(self.dir.path().join("keep")).into_iter().flatten().flatten() {
            let mut end = Vec::new();
            Frame::json(FrameKind::Control, 0, &Ask::End { within: 0 }).append_to(&mut end);
            // quiet: it may have ended a moment ago
            let _ = std::os::unix::net::UnixStream::connect(shell.path().join("s")).and_then(|mut to| to.write_all(&end));
        }
    }
}

/// Papercrane, which keeps the shells. It's another package's, so a test of this one builds it.
static KEEPER: LazyLock<PathBuf> = LazyLock::new(|| {
    assert!(Command::new(env!("CARGO")).args(["build", "-q", "-p", "daemon"]).status().unwrap().success());
    Path::new(env!("CARGO_BIN_EXE_terminal")).with_file_name("papercrane")
});

impl Terminal {
    async fn start(dir: TempDir) -> Self {
        let socket = dir.path().join("s");
        // quiet: there's one only after a restart
        let _ = fs::remove_file(&socket);
        let listener = UnixListener::bind(&socket).unwrap();
        let process = Command::new(env!("CARGO_BIN_EXE_terminal"))
            .env(place::SOCKET_VAR, &socket)
            .env(place::TOKEN_VAR, "token")
            .env(place::DATA_VAR, dir.path().join("data"))
            .env(place::KEEP_VAR, dir.path().join("keep"))
            .env(place::KEEPER_VAR, &*KEEPER)
            .env("HOME", dir.path())
            .env("SHELL", "/bin/bash")
            .spawn()
            .unwrap();
        let (sender, mut reader) = {
            let (read, write) = listener.accept().await.unwrap().0.into_split();
            link::open(read, write)
        };
        let hello: Control = reader.next().await.unwrap().unwrap().read_json().unwrap();
        assert!(matches!(hello, Control::HelloPanel { token, .. } if token == "token"));
        let own = ComputerInfo { id: "c-here".into(), name: "Here".into(), online: true, ..Default::default() };
        let news = [
            Control::Welcome { computer: "Here".into(), version: String::new(), views: 1 << 32, key: String::new(), cloud: false, with_app: false },
            Control::Computers { own, others: Vec::new() },
            Control::Shared { values: Default::default() },
        ];
        news.iter().for_each(|news| sender.send(Frame::json(FrameKind::Control, 0, news)));
        Self { dir, process, sender, reader, shown: HashMap::new(), printed: HashMap::new(), sizes: HashMap::new(), ended: HashSet::new(), draws: true }
    }

    /// Its panel crashes and starts again.
    async fn restart(mut self) -> Self {
        self.process.kill().unwrap();
        self.process.wait().unwrap();
        Self::start(std::mem::replace(&mut self.dir, temp())).await
    }

    async fn open(&mut self, view: u64) {
        self.sender.send(Frame::json(FrameKind::Control, 0, &Control::OpenView(Opening { view, lang: "en".into(), ..Default::default() })));
        self.until(|own| own.shown.contains_key(&view)).await;
    }

    fn say(&self, view: u64, message: &ViewMessage) {
        self.sender.send(Frame::json(FrameKind::View, view, message));
    }

    /// Uses a component, found by its key, or by its words.
    fn press(&self, view: u64, button: &str) {
        self.act(view, find(&json(&self.shown[&view]), "onClick", button).unwrap_or_else(|| panic!("no {button}")), Value::Null);
    }

    fn act(&self, view: u64, on: Value, value: Value) {
        self.say(view, &ViewMessage::Act { on: Action::new(on), value });
    }

    fn streams(&self, view: u64) -> Vec<u32> {
        let mut found = Vec::new();
        each(&json(&self.shown[&view]), &mut |name, props| {
            if name == "PaperTerminal" {
                found.push(props["stream"].as_u64().unwrap() as u32);
            }
        });
        found
    }

    fn see(&self, view: u64, stream: u32) {
        self.say(view, &ViewMessage::Resize { stream, cols: 90, rows: 30 });
    }

    fn type_in(&self, view: u64, stream: u32, text: &str) {
        self.sender.send(Frame::stream(view, stream, text.as_bytes()));
    }

    fn output(&self, view: u64, stream: u32) -> &str {
        self.printed.get(&(view, stream)).map_or("", String::as_str)
    }

    /// Hears the panel until something is so.
    async fn until(&mut self, done: impl Fn(&Self) -> bool) {
        let all = async {
            while !done(self) {
                let frame = self.reader.next().await.unwrap().expect("the panel ended");
                let view = frame.view;
                if frame.kind == FrameKind::Control {
                    let said = frame.read_json().unwrap();
                    let is_shared = matches!(&said, Control::Share { key, .. } if key == "lastTab/last");
                    assert!(is_shared || matches!(said, Control::Report { problem: None, .. }), "{said:?}");
                    continue;
                }
                if let Some((stream, bytes)) = frame.read_stream().filter(|_| frame.kind == FrameKind::Stream) {
                    // An empty one says it ended, and a window forgets it then
                    assert!(!self.ended.contains(&(view, stream)), "a terminal that ended printed on");
                    if bytes.is_empty() {
                        self.ended.insert((view, stream));
                    }
                    self.printed.entry((view, stream)).or_default().push_str(&String::from_utf8_lossy(bytes));
                    if self.draws {
                        self.say(view, &ViewMessage::Drawn { stream, bytes: bytes.len() as u64 });
                    }
                } else {
                    match frame.read_json().unwrap() {
                        ViewMessage::Show { root } => drop(self.shown.insert(view, root)),
                        ViewMessage::Change { at, to } => self.shown.get_mut(&view).unwrap().change(&at, to).unwrap(),
                        ViewMessage::Screen { stream, cols, rows, past } => {
                            if past && self.sizes.insert((view, stream), (cols, rows)).is_some() {
                                self.printed.remove(&(view, stream));
                            }
                        }
                        other => panic!("{other:?}"),
                    }
                }
            }
        };
        if timeout(Duration::from_secs(8), all).await.is_err() {
            panic!("waited too long. Shown: {:#?}\nPrinted: {:?}", self.shown, self.printed);
        }
    }
}

fn json(node: &Node) -> Value {
    serde_json::to_value(node).unwrap()
}

/// Calls `look` with every component's name and props.
fn each(node: &Value, look: &mut impl FnMut(&str, &Value)) {
    match node {
        Value::Array(nodes) => nodes.iter().for_each(|node| each(node, look)),
        Value::Object(fields) => {
            for (name, value) in fields {
                if name.starts_with("Paper") {
                    look(name, value);
                }
                each(value, look);
            }
        }
        _ => {}
    }
}

fn find(tree: &Value, handler: &str, words: &str) -> Option<Value> {
    let mut found = None;
    each(tree, &mut |_, props| {
        let named = props["key"] == words || props["value"] == words || props["children"] == words || props["children"] == json!([{ "Text": words }]);
        if named && !props[handler].is_null() {
            found = Some(props[handler].clone());
        }
    });
    found
}

fn text(node: &Node) -> String {
    json(node).to_string()
}

fn temp() -> TempDir {
    tempfile::tempdir().unwrap()
}

#[tokio::test]
async fn a_shell_runs_in_every_window_and_closing_asks_about_its_command() {
    let mut own = Terminal::start(temp()).await;
    own.open(1).await;
    let stream = own.streams(1)[0];
    own.see(1, stream);
    own.until(|own| text(&own.shown[&1]).contains(r#""children":"bash""#)).await;
    own.type_in(1, stream, "cd /usr; echo $COLUMNS-$((6*7)) $PAPERBOARD_TOKEN.\n");
    own.until(|own| own.output(1, stream).contains("90-42 .")).await;

    // A second window gets what was printed before, then the same as the first
    own.open(2).await;
    own.see(2, stream);
    own.until(|own| own.output(2, stream).contains("90-42 .")).await;
    own.type_in(2, stream, "sleep 77\n");
    own.until(|own| text(&own.shown[&1]).contains(r#""children":"sleep""#) && own.output(1, stream).contains("sleep 77")).await;

    // A new tab opens in the same folder
    own.press(1, "new");
    own.until(|own| own.streams(1) != [stream]).await;
    let second = own.streams(1)[0];
    own.see(1, second);
    own.type_in(1, second, "pwd\n");
    own.until(|own| own.output(1, second).contains("\u{7}/usr\r\n")).await;
    assert_eq!(own.streams(2), [stream], "the other window moved");

    let first =
        serde_json::from_slice::<Value>(&fs::read(own.dir.path().join("data/tabs.json")).unwrap()).unwrap()["tabs"][0]["id"].as_str().unwrap().to_string();
    let close = find(&json(&own.shown[&1]), "onClosed", &format!("c-here/{first}")).unwrap();
    own.act(1, close, Value::Null);
    own.until(|own| text(&own.shown[&1]).contains("Stop sleep 77?")).await;
    own.press(1, "Close Tab");
    own.until(|own| own.streams(2) == [second]).await;
}

#[tokio::test]
async fn a_split_and_a_name_are_there_after_a_restart() {
    let mut own = Terminal::start(temp()).await;
    own.open(1).await;
    own.press(1, "split");
    own.until(|own| text(&own.shown[&1]).contains("Split Down")).await;
    own.press(1, "Split Down");
    own.until(|own| own.streams(1).len() == 2).await;
    let menu = find(&json(&own.shown[&1]), "onContextMenu", "Tab 1").unwrap();
    own.act(1, menu, Value::Null);
    own.until(|own| text(&own.shown[&1]).contains("Rename Tab")).await;
    own.press(1, "Rename Tab");
    own.until(|own| text(&own.shown[&1]).contains("Tab name")).await;
    own.act(1, find(&json(&own.shown[&1]), "onInput", "name").unwrap(), "Server".into());
    own.act(1, find(&json(&own.shown[&1]), "onSubmit", "name").unwrap(), "Server".into());
    own.until(|own| !text(&own.shown[&1]).contains("PaperModal") && text(&own.shown[&1]).contains(r#""children":"Server""#)).await;

    let mut own = own.restart().await;
    own.open(7).await;
    assert_eq!(own.streams(7).len(), 2);
    assert!(text(&own.shown[&7]).contains(r#""children":"Server""#));
}

#[tokio::test]
async fn a_flood_waits_for_its_window_but_not_forever() {
    let mut own = Terminal::start(temp()).await;
    own.open(1).await;
    let stream = own.streams(1)[0];
    own.see(1, stream);
    own.draws = false;
    // A Mac's own terminals take ten times as long for each line
    own.type_in(1, stream, "seq 1 400000; echo the end\n");
    own.until(|own| own.output(1, stream).len() > 1024 * 1024).await;
    // Longer than its patience: it goes on without this window
    let held = own.output(1, stream).len();
    assert!(timeout(Duration::from_secs(3), own.until(|_| false)).await.is_err());
    let sent = own.output(1, stream).len();
    assert!(sent < held + 128 * 1024, "{held} then {sent}: it kept sending");
    // Once the window has drawn what it got, it's shown the end
    own.draws = true;
    own.say(1, &ViewMessage::Drawn { stream, bytes: sent as u64 });
    own.until(|own| own.output(1, stream).contains("\r\nthe end")).await;
}

#[tokio::test]
async fn an_ended_shell_starts_again_and_a_bad_file_is_left_alone() {
    let mut own = Terminal::start(temp()).await;
    own.open(1).await;
    let stream = own.streams(1)[0];
    own.see(1, stream);
    own.type_in(1, stream, "exit 3\n");
    own.until(|own| own.output(1, stream).contains("This shell exited with code 3.")).await;
    own.type_in(1, stream, " ");
    own.until(|own| !own.output(1, stream).contains("exited")).await;
    own.type_in(1, stream, "echo again-$((1+1))\n");
    own.until(|own| own.output(1, stream).contains("again-2")).await;

    let dir = temp();
    fs::create_dir(dir.path().join("data")).unwrap();
    fs::write(dir.path().join("data/tabs.json"), "{oops").unwrap();
    let mut own = Terminal::start(dir).await;
    own.open(1).await;
    assert!(text(&own.shown[&1]).contains("Your tabs couldn't be read"));
    assert_eq!(fs::read_to_string(own.dir.path().join("data/tabs.json")).unwrap(), "{oops");
}

#[tokio::test]
async fn a_shell_goes_on_when_the_panel_restarts() {
    let mut own = Terminal::start(temp()).await;
    own.open(1).await;
    let stream = own.streams(1)[0];
    own.see(1, stream);
    own.type_in(1, stream, "x=41; cd /usr; echo first-$x\n");
    own.until(|own| own.output(1, stream).contains("first-41")).await;
    // Long enough for its keeper to have forgotten when it started
    own.type_in(1, stream, "sleep 1; seq 1 100000; echo $((x+1))-end; sleep 77\n");
    own.until(|own| own.output(1, stream).contains("cmdline_url=sleep")).await;

    let mut own = own.restart().await;
    own.open(2).await;
    let stream = own.streams(2)[0];
    own.see(2, stream);
    own.until(|own| own.output(2, stream).contains("42-end")).await;
    let mut own = own.restart().await;
    own.open(3).await;
    let stream = own.streams(3)[0];
    own.see(3, stream);
    own.until(|own| own.output(3, stream).contains("42-end") && text(&own.shown[&3]).contains(r#""children":"sleep""#)).await;
    assert!(!own.output(3, stream).contains("first-41"));

    // It's still known to run a command, and closing it ends it for good
    let tab = find(&json(&own.shown[&3]), "onContextMenu", "sleep").unwrap();
    own.act(3, tab, Value::Null);
    own.until(|own| text(&own.shown[&3]).contains("Rename Tab")).await;
    own.press(3, "Close Tab");
    own.until(|own| text(&own.shown[&3]).contains("Stop sleep 1; seq")).await;
    own.press(3, "Close Tab");
    let keep = own.dir.path().join("keep");
    let gone = async {
        while fs::read_dir(&keep).unwrap().next().is_some() {
            sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(Duration::from_secs(8), gone).await.expect("its shell still runs");
}

#[tokio::test]
async fn a_shell_that_ends_while_the_panel_is_away_is_shown_to_have() {
    let mut own = Terminal::start(temp()).await;
    own.open(1).await;
    let stream = own.streams(1)[0];
    own.see(1, stream);
    own.type_in(1, stream, "echo ready-$((1+1)); sleep 0.5; echo its last words; exit 4\n");
    own.until(|own| own.output(1, stream).contains("ready-2")).await;
    own.process.kill().unwrap();
    sleep(Duration::from_secs(1)).await;
    let mut own = own.restart().await;
    own.open(1).await;
    let stream = own.streams(1)[0];
    own.see(1, stream);
    own.until(|own| own.output(1, stream).contains("its last words\r\n") && own.output(1, stream).contains("exited with code 4")).await;
}
