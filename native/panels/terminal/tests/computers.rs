//! Two computers, each with Papercrane and this panel, and this test as the window on one.
#![cfg(unix)]
use std::{
    collections::HashMap,
    fs,
    io::Write,
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    process::{Child, Command},
    time::Duration,
};

use paper::{
    Action, Adding, Control, Frame, FrameKind, Loss, Node, PROTOCOL, ViewMessage,
    keep::Ask,
    link::{self, Reader, Sender},
    place,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::time::{sleep, timeout};

const ID: &str = "dev.paperboard.terminal";

struct Computer {
    dir: TempDir,
    daemon: Child,
    program: PathBuf,
}

impl Drop for Computer {
    fn drop(&mut self) {
        self.stop();
        for shell in fs::read_dir(self.dir.path().join("files").join(ID).join("keep")).into_iter().flatten().flatten() {
            let mut end = Vec::new();
            Frame::json(FrameKind::Control, 0, &Ask::End { within: 0 }).append_to(&mut end);
            // quiet: it may have ended a moment ago
            let _ = UnixStream::connect(shell.path().join("s")).and_then(|mut to| to.write_all(&end));
        }
    }
}

impl Computer {
    fn start(name: &str) -> Self {
        assert!(Command::new(env!("CARGO")).args(["build", "-q", "-p", "daemon"]).status().unwrap().success());
        let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/debug/papercrane");
        let dir = tempfile::tempdir().unwrap();
        let panel = dir.path().join("panels").join(ID);
        fs::create_dir_all(&panel).unwrap();
        fs::write(panel.join("manifest.json"), format!(r#"{{"id":"{ID}","name":"Terminal","version":"1.0.0","program":"terminal"}}"#)).unwrap();
        fs::copy(env!("CARGO_BIN_EXE_terminal"), panel.join("terminal")).unwrap();
        fs::create_dir_all(dir.path().join("local")).unwrap();
        fs::write(dir.path().join("local/network.json"), r#"{"port":0}"#).unwrap();
        fs::create_dir(dir.path().join(name)).unwrap();
        Self { daemon: Self::run(&program, dir.path(), name), dir, program }
    }

    fn run(program: &Path, dir: &Path, name: &str) -> Child {
        Command::new(program)
            .env("PAPERBOARD_DIR", dir)
            .env("PAPERBOARD_PANELS", dir.join("panels"))
            .env("HOME", dir.join(name))
            .env("SHELL", "/bin/bash")
            .spawn()
            .unwrap()
    }

    fn stop(&mut self) {
        // quiet: a test may have ended it already
        let _ = self.daemon.kill();
        let _ = self.daemon.wait();
    }

    fn address(&self) -> String {
        let network: Value = serde_json::from_slice(&fs::read(self.dir.path().join("local/network.json")).unwrap()).unwrap();
        format!("127.0.0.1:{}", network["port"])
    }

    async fn window(&self) -> Window {
        let socket = place::socket(self.dir.path());
        let (sender, reader) = loop {
            match link::connect(&socket).await {
                Ok(link) => break link,
                Err(_) => sleep(Duration::from_millis(10)).await,
            }
        };
        sender.send(Frame::json(FrameKind::Control, 0, &Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() }));
        let mut window = Window { sender, reader, view: 0, news: Vec::new(), shown: Value::Null, printed: HashMap::new(), toasts: Vec::new() };
        window.view = window.hear(|news| if let Control::Welcome { views, .. } = news { Some(*views) } else { None }).await;
        window
    }
}

/// An app with one window.
struct Window {
    sender: Sender,
    reader: Reader,
    view: u64,
    news: Vec<Control>,
    shown: Value,
    /// By stream, since its screen last began anew.
    printed: HashMap<u32, String>,
    toasts: Vec<String>,
}

impl Window {
    fn control(&self, message: &Control) {
        self.sender.send(Frame::json(FrameKind::Control, 0, message));
    }

    async fn hear<T>(&mut self, wanted: impl Fn(&Control) -> Option<T>) -> T {
        self.until(|own| own.news.iter().any(|news| wanted(news).is_some())).await;
        let place = self.news.iter().position(|news| wanted(news).is_some()).unwrap();
        wanted(&self.news.drain(..=place).next_back().unwrap()).unwrap()
    }

    async fn until(&mut self, done: impl Fn(&Self) -> bool) {
        let all = async {
            while !done(self) {
                let frame = self.reader.next().await.unwrap().expect("the daemon ended");
                match frame.kind {
                    FrameKind::Control => {
                        let news = frame.read_json().unwrap();
                        assert!(!matches!(news, Control::ViewLost { why: Loss::Stopped, .. }), "the panel stopped");
                        self.news.push(news);
                    }
                    FrameKind::Stream => {
                        let (stream, bytes) = frame.read_stream().unwrap();
                        self.printed.entry(stream).or_default().push_str(&String::from_utf8_lossy(bytes));
                        self.say(&ViewMessage::Drawn { stream, bytes: bytes.len() as u64 });
                    }
                    FrameKind::View => match frame.read_json().unwrap() {
                        ViewMessage::Show { root } => self.shown = json_of(&root),
                        ViewMessage::Screen { stream, past: true, .. } => drop(self.printed.remove(&stream)),
                        ViewMessage::Toast { title, message, .. } => self.toasts.push(format!("{title}: {message}")),
                        _ => {}
                    },
                }
            }
        };
        if timeout(Duration::from_secs(20), all).await.is_err() {
            let last: Vec<String> = self.printed.values().map(|text| text.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect()).collect();
            panic!("waited too long. Shown: {:#}\nPrinted last: {last:?}\nToasts: {:?}", self.shown, self.toasts);
        }
    }

    fn say(&self, message: &ViewMessage) {
        self.sender.send(Frame::json(FrameKind::View, self.view, message));
    }

    fn open(&self) {
        self.control(&Control::OpenView { view: self.view, panel: ID.into(), computer: String::new(), lang: "en".into() });
    }

    /// The components with this name, wherever they are.
    fn all(&self, name: &str) -> Vec<Value> {
        fn look(node: &Value, name: &str, found: &mut Vec<Value>) {
            match node {
                Value::Array(nodes) => nodes.iter().for_each(|node| look(node, name, found)),
                Value::Object(fields) => fields.iter().for_each(|(key, value)| {
                    found.extend((key == name).then(|| value.clone()));
                    look(value, name, found);
                }),
                _ => {}
            }
        }
        let mut found = Vec::new();
        look(&self.shown, name, &mut found);
        found
    }

    fn tabs(&self) -> Vec<String> {
        self.all("PaperListItem").iter().map(|tab| tab["value"].as_str().unwrap().into()).collect()
    }

    fn act(&self, component: &str, found: impl Fn(&Value) -> bool, handler: &str, value: Value) {
        let all = self.all(component);
        let on = &all.iter().find(|props| found(props)).unwrap_or_else(|| panic!("no such {component} in {:#}", self.shown))[handler];
        self.say(&ViewMessage::Act { on: Action::new(on), value });
    }

    fn stream(&self) -> u32 {
        self.all("PaperTerminal")[0]["stream"].as_u64().unwrap() as u32
    }

    /// Looks at the terminal in front, and types into it.
    async fn run(&mut self, line: &str, printed: &str) {
        let stream = self.stream();
        self.say(&ViewMessage::Resize { stream, cols: 90, rows: 30 });
        self.sender.send(Frame::stream(self.view, stream, line.as_bytes()));
        self.until(|own| own.printed.get(&stream).is_some_and(|text| text.contains(printed))).await;
    }
}

fn json_of(node: &Node) -> Value {
    serde_json::to_value(node).unwrap()
}

#[tokio::test]
async fn one_bar_holds_the_tabs_of_every_computer() {
    let (a, mut b) = (Computer::start("a"), Computer::start("b"));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    at_b.control(&Control::ShowCode);
    let code = at_b.hear(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code.digits.clone()) } else { None }).await;
    at_a.control(&Control::AddComputer { address: b.address(), code });
    at_a.hear(|news| matches!(news, Control::Pairing { adding: Some(Adding::Added { .. }), .. }).then_some(())).await;

    // This one opens the first tab. The other's window finds it, and opens none of its own
    at_a.open();
    at_a.until(|own| own.tabs().len() == 1).await;
    at_a.run("echo in-$((40+2)) $HOME\n", "in-42").await;
    at_b.open();
    at_b.until(|own| own.tabs() == at_a.tabs() && !own.all("PaperTerminal").is_empty()).await;
    at_b.run("echo x-$((6*7))\n", "x-42").await;
    let stream = at_b.stream();
    assert!(at_b.printed[&stream].contains(&format!("in-42 {}", a.dir.path().join("a").display())), "what was printed before isn't there");
    at_a.until(|own| own.printed.values().any(|text| text.contains("x-42"))).await;

    // A flood arrives whole, however far
    at_b.run("seq 1 200000; echo all-$((1+1))\n", "all-2").await;
    assert!(at_b.printed[&stream].contains("\n199999\r\n200000\r\n"));

    // A tab on the other computer, opened and named from here
    at_a.act("PaperButton", |button| button["key"] == "shells", "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperContextMenu").is_empty()).await;
    let there = at_a.all("PaperContextMenu")[0]["children"][2]["PaperContextMenuItem"].clone();
    assert_eq!((&there["disabled"], &there["keybind"]), (&json!(false), &json!("bash")));
    at_a.act("PaperContextMenuItem", |item| *item == there, "onClick", Value::Null);
    at_a.until(|own| own.tabs().len() == 2 && own.all("PaperList")[0]["value"] == json!(own.tabs()[1])).await;
    at_a.run("echo $HOME\n", &format!("\u{7}{}\r\n", b.dir.path().join("b").display())).await;
    let tabs = at_a.tabs();
    at_b.until(|own| own.tabs() == tabs).await;
    at_a.act("PaperListItem", |tab| tab["value"] == json!(tabs[1]), "onContextMenu", Value::Null);
    at_a.until(|own| own.shown.to_string().contains("Rename Tab")).await;
    at_a.act("PaperContextMenuItem", |item| item["children"] == "Rename Tab", "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperInput").is_empty()).await;
    at_a.act("PaperInput", |_| true, "onInput", "Far".into());
    at_a.act("PaperInput", |_| true, "onSubmit", "Far".into());
    at_a.until(|own| own.all("PaperModal").is_empty()).await;
    at_b.until(|own| own.shown.to_string().contains("Far — bash")).await;

    // The order is everyone's
    at_b.act("PaperList", |_| true, "onReorder", json!([tabs[1], tabs[0]]));
    let turned = [tabs[1].clone(), tabs[0].clone()];
    at_b.until(|own| own.tabs() == turned).await;
    at_a.until(|own| own.tabs() == turned).await;

    // Its daemon goes. The tab stays, and says so, and goes on once the daemon's back
    b.stop();
    at_a.until(|own| !own.all("PaperQuote").is_empty()).await;
    assert_eq!((at_a.tabs(), &at_a.all("PaperListItem")[0]["icon"]), (turned.to_vec(), &json!("cloud_off")));
    b.daemon = Computer::run(&b.program, b.dir.path(), "b");
    at_a.until(|own| own.all("PaperQuote").is_empty()).await;
    at_a.run("echo back-$((1+2))\n", "back-3").await;

    // Closed from here, it's gone from the order as well
    at_a.act("PaperListItem", |tab| tab["value"] == json!(turned[0]), "onClosed", Value::Null);
    at_a.until(|own| own.tabs() == turned[1..]).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);

    // Removed from the group, its tabs go
    let id = turned[0].split('/').next().unwrap();
    at_a.control(&Control::RemoveComputer { id: id.into() });
    at_a.until(|own| own.news.iter().any(|news| matches!(news, Control::Computers { others, .. } if others.is_empty()))).await;
}
