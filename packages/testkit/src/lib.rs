//! Computers with Papercrane and one panel on them, and a test as their windows.
pub mod older;
pub mod online;

use std::{
    collections::{HashMap, HashSet},
    env::{self, consts::EXE_EXTENSION},
    fs,
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::{LazyLock, OnceLock},
    time::Duration,
};

use paper::{
    Action, Adding, Control, FileInfo, FileOffered, FileRow, FileRows, FilesOffered, Frame, FrameKind, Loss, Opening, PROTOCOL, ViewMessage, WidgetAsk,
    WidgetSize,
    blocks::PAPERBOARD,
    files::{self, Given, OPENED, OPENER, Offered},
    keep::Ask,
    link::{self, Reader, Sender},
    place,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    runtime::Handle,
    time::{sleep, timeout},
};

/// Its folder is also the home of whoever uses it, under its own name.
pub struct Computer {
    pub dir: TempDir,
    name: String,
    /// The panel's ID.
    panel: String,
    pub papercrane: PathBuf,
    /// Runs from the first window on: a panel that starts before a test has put its files there would read half of them.
    daemon: OnceLock<Child>,
}

impl Drop for Computer {
    fn drop(&mut self) {
        self.stop();
        if std::thread::panicking() {
            let log = self.dir.path().join("logs").join(format!("{}.log", self.panel));
            eprintln!("The panel of {} said:\n{}", self.name, fs::read_to_string(log).unwrap_or_default());
        }
        end_kept(&self.dir.path().join("keep").join(&self.panel));
    }
}

impl Computer {
    /// With one of Paperboard's own panels, which is part of papercrane.
    pub fn own(name: &str, panel: &str) -> Self {
        build();
        let test = env::current_exe().unwrap();
        let papercrane = test.ancestors().map(|folder| folder.join("papercrane").with_extension(EXE_EXTENSION)).find(|own| own.is_file());
        Self::with(tempfile::tempdir().unwrap(), name, panel, papercrane.unwrap())
    }

    /// `program` is that of the panel that's tested: `env!("CARGO_BIN_EXE_<name>")`.
    pub fn start(name: &str, program: &str) -> Self {
        build();
        let dir = tempfile::tempdir().unwrap();
        // Tests run in the panel's own folder
        let manifest: Value = serde_json::from_slice(&fs::read("manifest.json").unwrap()).unwrap();
        let panel = manifest["id"].as_str().unwrap();
        let folder = dir.path().join("panels").join(panel);
        fs::create_dir_all(&folder).unwrap();
        for file in ["manifest.json", manifest["icon"].as_str().unwrap_or_default()].into_iter().filter(|file| !file.is_empty()) {
            fs::copy(file, folder.join(file)).unwrap();
        }
        fs::copy(program, folder.join(manifest["program"].as_str().unwrap()).with_extension(EXE_EXTENSION)).unwrap();
        // Everything that's built is in one folder
        Self::with(dir, name, panel, Path::new(program).with_file_name("papercrane").with_extension(EXE_EXTENSION))
    }

    fn with(dir: TempDir, name: &str, panel: &str, papercrane: PathBuf) -> Self {
        fs::create_dir_all(dir.path().join("panels")).unwrap();
        fs::create_dir_all(dir.path().join("local")).unwrap();
        fs::write(dir.path().join("local/network.json"), r#"{"port":0,"nearby":false}"#).unwrap();
        fs::create_dir(dir.path().join(name)).unwrap();
        Self { daemon: OnceLock::new(), dir, name: name.into(), panel: panel.into(), papercrane }
    }

    pub fn home(&self) -> PathBuf {
        self.dir.path().join(&self.name)
    }

    /// Papercrane starts again, after `stop`.
    pub fn again(&mut self) {
        self.daemon = run(&self.papercrane, self.dir.path(), &self.name).into();
    }

    pub fn stop(&mut self) {
        let Some(daemon) = self.daemon.get_mut() else { return };
        // quiet: a test may have ended it already
        let _ = daemon.kill();
        let _ = daemon.wait();
    }

    /// Where the others reach it, once it shows a code.
    pub fn address(&self) -> String {
        let network: Value = serde_json::from_slice(&fs::read(self.dir.path().join("local/network.json")).unwrap()).unwrap();
        format!("127.0.0.1:{}", network["port"])
    }

    pub async fn window(&self) -> Window {
        self.daemon.get_or_init(|| run(&self.papercrane, self.dir.path(), &self.name));
        let socket = place::socket(self.dir.path());
        let (sender, reader) = loop {
            match link::connect(&socket).await {
                Ok(link) => break link,
                Err(_) => sleep(Duration::from_millis(10)).await,
            }
        };
        sender.send(Frame::json(FrameKind::Control, 0, &Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() }));
        let mut window = Window {
            own: files::Window::new(0, sender.clone(), Handle::current()),
            sender,
            reader,
            view: 0,
            panel: self.panel.clone(),
            news: Vec::new(),
            shown: Value::Null,
            printed: HashMap::new(),
            past: HashSet::new(),
            toasts: Vec::new(),
            opened: Vec::new(),
            handed: None,
            files: HashMap::new(),
            saves: Vec::new(),
            answers: Vec::new(),
            asks: 0,
            has_line: false,
        };
        window.view = window.hear(|news| if let Control::Welcome { views, .. } = news { Some(*views) } else { None }).await;
        window.own = files::Window::new(window.view, window.sender.clone(), Handle::current());
        window
    }
}

/// An online service, which answers a path with this, or that there's nothing. The answer can
/// have the service's own address in it, which comes first.
pub async fn service<Body: Into<Vec<u8>>>(answer: impl Fn(&str, &str) -> Option<Body> + Send + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let own = address.clone();
    tokio::spawn(async move {
        loop {
            let (mut caller, _) = listener.accept().await.unwrap();
            let mut asked = Vec::new();
            while !asked.ends_with(b"\r\n\r\n") {
                asked.push(caller.read_u8().await.unwrap());
            }
            let asked = String::from_utf8(asked).unwrap();
            // What it's told isn't looked at, but has to be taken
            let told = asked
                .lines()
                .find_map(|line| line.to_lowercase().strip_prefix("content-length: ").map(String::from))
                .map_or(0, |length| length.parse().unwrap());
            caller.read_exact(&mut vec![0; told]).await.unwrap();
            let (status, body) = answer(&own, asked.split(' ').nth(1).unwrap()).map_or(("404 Not Found", Vec::new()), |body| ("200 OK", body.into()));
            let head = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", body.len());
            // quiet: whoever asked may have gone
            let _ = caller.write_all(&[head.as_bytes(), &body].concat()).await;
        }
    });
    address
}

/// An app with one window.
pub struct Window {
    pub sender: Sender,
    reader: Reader,
    pub view: u64,
    panel: String,
    /// What it heard since `hear` last found something.
    pub news: Vec<Control>,
    /// The components, as they are on the wire.
    pub shown: Value,
    /// By stream, since its screen last began anew.
    pub printed: HashMap<u32, String>,
    /// The terminals that are being told what was printed before.
    past: HashSet<u32>,
    pub toasts: Vec<String>,
    /// The panels it was told to open, and where in them.
    pub opened: Vec<(String, String)>,
    /// What it was to do in the last of those, with what had been offered here.
    handed: Option<(Action, Given)>,
    /// What it fetches, by stream.
    pub files: HashMap<u32, Fetched>,
    /// The files it was told to save.
    pub saves: Vec<String>,
    /// What came on the line to the panel's blocks: each a `BlockAnswer`.
    pub answers: Vec<Value>,
    asks: u32,
    /// Whether there's a line to the panel's blocks.
    has_line: bool,
    own: files::Window,
}

#[derive(Default)]
pub struct Fetched {
    pub info: Option<FileInfo>,
    pub bytes: Vec<u8>,
    /// All of it came, or why it didn't.
    pub ended: Option<Result<(), String>>,
}

impl Fetched {
    /// What a list of files says there is, once it said all.
    pub fn rows(&self) -> Option<Vec<FileRow>> {
        let (mut rows, mut whole) = (Vec::<FileRow>::new(), false);
        for line in self.bytes.split_inclusive(|byte| *byte == b'\n').filter(|line| line.ends_with(b"\n")) {
            let news: FileRows = serde_json::from_slice(line).unwrap();
            rows.retain(|row| !news.gone.contains(&row.path) && news.put.iter().all(|put| put.path != row.path));
            rows.extend(news.put);
            whole |= news.whole;
        }
        rows.sort_by(|a, b| a.path.cmp(&b.path));
        whole.then_some(rows)
    }
}

impl Window {
    /// Asks for a file, and returns the stream it comes on.
    pub fn fetch(&mut self, file: &str) -> u32 {
        let stream = OPENER | self.files.len() as u32;
        self.files.insert(stream, Fetched::default());
        self.say(&ViewMessage::Fetch { stream, file: file.into(), from: 0, upto: None, lang: "en".into() });
        stream
    }

    /// Has these files as if they were dropped on it, by these paths.
    pub fn offer(&mut self, files: &[(&str, &Path)], folders: &[&str]) -> FilesOffered {
        let files = files.iter().map(|(path, from)| {
            let own = FileOffered { path: path.to_string(), size: fs::metadata(from).unwrap().len(), modified: 1_700_000_000_000, ..Default::default() };
            (Offered::Path(from.to_path_buf()), own)
        });
        self.own.offer(files.collect(), folders.iter().map(|folder| folder.to_string()).collect())
    }

    /// The panel may still want some of what was offered.
    pub fn has_offers(&self) -> bool {
        self.own.has_offers()
    }

    pub fn control(&self, message: &Control) {
        self.sender.send(Frame::json(FrameKind::Control, 0, message));
    }

    pub async fn hear<T>(&mut self, wanted: impl Fn(&Control) -> Option<T>) -> T {
        self.until(|own| own.news.iter().any(|news| wanted(news).is_some())).await;
        let place = self.news.iter().position(|news| wanted(news).is_some()).unwrap();
        wanted(&self.news.drain(..=place).next_back().unwrap()).unwrap()
    }

    pub async fn until(&mut self, done: impl Fn(&Self) -> bool) {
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
                        if let Some(file) = self.files.get_mut(&stream) {
                            file.bytes.extend(bytes);
                            file.ended = bytes.is_empty().then_some(Ok(()));
                            self.say(&ViewMessage::Drawn { stream, bytes: bytes.len() as u64 });
                            continue;
                        }
                        self.printed.entry(stream).or_default().push_str(&String::from_utf8_lossy(bytes));
                        self.say(&ViewMessage::Drawn { stream, bytes: bytes.len() as u64 });
                    }
                    FrameKind::View if frame.view != self.view => self.answers.push(frame.read_json().unwrap()),
                    FrameKind::View => match frame.read_json().unwrap() {
                        ViewMessage::Show { root } => self.shown = serde_json::to_value(root).unwrap(),
                        ViewMessage::Change { at, to } => *self.shown.pointer_mut(&at).expect("what's different was shown before") = to,
                        // It's told all again, in a piece for each size the screen had
                        ViewMessage::Screen { stream, past: true, .. } => {
                            if self.past.insert(stream) {
                                self.printed.remove(&stream);
                            }
                        }
                        ViewMessage::Screen { stream, past: false, .. } => drop(self.past.remove(&stream)),
                        ViewMessage::File { stream, info } => self.files.insert(stream, Fetched { info: Some(info), ..Default::default() }).map_or((), drop),
                        ViewMessage::NoFile { stream, why } => self.files.entry(stream).or_default().ended = Some(Err(why)),
                        ViewMessage::Open { panel, at, with } => {
                            self.opened.push((panel, at));
                            self.handed = with.and_then(|(on, offered)| Some((on, self.own.take_back(offered)?)));
                        }
                        ViewMessage::Save { file } => self.saves.push(file),
                        ViewMessage::Toast(own) => self.toasts.push(format!("{}: {}", own.title, own.message)),
                        message => {
                            if let ViewMessage::Fetch { stream, .. } = message {
                                assert!(stream & OPENED != 0, "the panel numbers what it wants as whoever was opened to");
                            }
                            self.own.hear(&message);
                        }
                    },
                }
            }
        };
        if timeout(Duration::from_secs(20), all).await.is_err() {
            let last: Vec<String> = self.printed.values().map(|text| text.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect()).collect();
            let files: Vec<_> = self.files.iter().map(|(stream, own)| (stream, &own.info, own.bytes.len(), &own.ended)).collect();
            panic!("waited too long. Shown: {:#}\nPrinted last: {last:?}\nToasts: {:?}\nFiles: {files:?}", self.shown, self.toasts);
        }
    }

    pub fn say(&self, message: &ViewMessage) {
        self.sender.send(Frame::json(FrameKind::View, self.view, message));
    }

    /// Asks something of the panel's blocks, and returns its number. The first time opens a line to them.
    pub fn want(&mut self, want: Value) -> u32 {
        if !std::mem::replace(&mut self.has_line, true) {
            self.control(&Control::OpenView(Opening { view: self.view + 1, panel: self.panel.clone(), by: "tests".into(), ..Default::default() }));
        }
        self.asks += 1;
        self.sender.send(Frame::json(FrameKind::View, self.view + 1, &json!({ "ask": self.asks, "lang": "en", "want": want })));
        self.asks
    }

    /// The next thing that's said to this number: what happened, what it gives, or why it failed.
    pub async fn told(&mut self, ask: u32) -> Result<Value, String> {
        let is = |answer: &Value| answer["ask"] == ask && answer["news"]["is"] != "progress";
        self.until(|own| own.answers.iter().any(is)).await;
        let place = self.answers.iter().position(is).unwrap();
        let mut news = self.answers.remove(place)["news"].take();
        if news["is"] == "failed" { Err(news["why"].as_str().unwrap().into()) } else { Ok(news["value"].take()) }
    }

    pub async fn run(&mut self, command: &str, inputs: Value) -> Result<Value, String> {
        let ask = self.want(json!({ "is": "run", "block": command, "inputs": inputs }));
        self.told(ask).await
    }

    pub async fn read(&mut self, value: &str, inputs: Value) -> Result<Value, String> {
        let ask = self.want(json!({ "is": "read", "block": value, "inputs": inputs }));
        self.told(ask).await
    }

    pub async fn field(&mut self, kind: &str, field: &str, value: &Value) -> Result<Value, String> {
        let ask = self.want(json!({ "is": "field", "block": kind, "field": field, "value": value }));
        self.told(ask).await
    }

    /// What went wrong in this computer's panels, as Paperboard's own blocks say it.
    pub async fn problems(&mut self) -> Value {
        let view = self.view + 2;
        let line = Control::OpenView(Opening { view, panel: PAPERBOARD.into(), by: "tests".into(), ..Default::default() });
        self.control(&line);
        self.asks += 1;
        self.sender.send(Frame::json(FrameKind::View, view, &json!({ "ask": self.asks, "want": { "is": "read", "block": "value.problems" } })));
        let problems = self.told(self.asks).await.unwrap();
        self.control(&Control::CloseView { view });
        problems
    }

    pub fn listen(&mut self, event: &str, inputs: Value) -> u32 {
        self.want(json!({ "is": "listen", "block": event, "inputs": inputs }))
    }

    pub fn open(&self) {
        self.control(&Control::OpenView(Opening { view: self.view, panel: self.panel.clone(), lang: "en".into(), ..Default::default() }));
    }

    /// The same as the panel that another window was told to open, with what had been offered there.
    pub fn open_from(&mut self, other: &mut Self) {
        self.open();
        let (on, (files, folders)) = other.handed.take().expect("nothing came along");
        let offered = self.own.offer(files, folders);
        self.say(&ViewMessage::Act { on, value: json!(offered) });
    }

    /// Shows one of the panel's widgets, as Home does.
    pub fn open_widget(&self, id: &str, size: (u32, u32), options: &[(&str, &str)]) {
        let options = options.iter().map(|(option, value)| (option.to_string(), value.to_string())).collect();
        let widget = Some(WidgetAsk { id: id.into(), size: WidgetSize { w: size.0, h: size.1 }, options });
        self.control(&Control::OpenView(Opening {
            view: self.view,
            panel: self.panel.clone(),
            by: "tests".into(),
            lang: "en".into(),
            widget,
            ..Default::default()
        }));
    }

    /// The components with this name, wherever they are.
    pub fn all(&self, name: &str) -> Vec<Value> {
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

    /// Uses the first of the components with this name that's the one meant.
    pub fn act(&self, component: &str, found: impl Fn(&Value) -> bool, handler: &str, value: Value) {
        let all = self.all(component);
        let on = &all.iter().find(|props| found(props)).unwrap_or_else(|| panic!("no such {component} in {:#}", self.shown))[handler];
        self.say(&ViewMessage::Act { on: Action::new(on), value });
    }
}

/// Adds `b` to the computers of the first window.
pub async fn pair(at_a: &mut Window, at_b: &mut Window, b: &Computer) {
    at_b.control(&Control::ShowCode);
    let code = at_b.hear(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code.digits.clone()) } else { None }).await;
    at_a.control(&Control::AddComputer { address: b.address(), code });
    at_a.hear(|news| matches!(news, Control::Pairing { adding: Some(Adding::Added { .. }), .. }).then_some(())).await;
}

/// Builds papercrane. It's another package's, so testing a panel alone wouldn't.
/// Only once, as Cargo puts it in its place again each time on macOS, and one that starts just then misses its own file.
fn build() {
    static BUILT: LazyLock<bool> = LazyLock::new(|| Command::new(env!("CARGO")).args(["build", "-q", "-p", "daemon"]).status().unwrap().success());
    assert!(*BUILT);
}

/// Ends the programs with keepers in this folder, which would go on after the test.
fn end_kept(all: &Path) {
    let kept: Vec<_> = fs::read_dir(all).into_iter().flatten().flatten().map(|shell| place::reachable(&shell.path().join("s"))).collect();
    if kept.is_empty() {
        return;
    }
    let end = async move {
        for socket in kept {
            // It may have ended a moment ago
            let Ok((sender, mut reader)) = link::connect(&socket).await else { continue };
            sender.send(Frame::json(FrameKind::Control, 0, &Ask::End { within: 0 }));
            while let Ok(Ok(Some(_))) = timeout(Duration::from_secs(5), reader.next()).await {}
        }
    };
    // What runs the test can't wait for this itself
    let run = || tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(end);
    std::thread::spawn(run).join().unwrap();
}

fn run(papercrane: &Path, dir: &Path, name: &str) -> Child {
    Command::new(papercrane)
        .env("PAPERBOARD_DIR", dir)
        .env("PAPERBOARD_PANELS", dir.join("panels"))
        .env(if cfg!(windows) { "USERPROFILE" } else { "HOME" }, dir.join(name))
        // None of those of whoever runs the tests
        .env("PAPERBOARD_DISKS", dir.join("disks"))
        // It has no `ssh` until a test puts one there
        .env("PAPERBOARD_SSH", dir.join("ssh"))
        .env("SHELL", "/bin/bash")
        .spawn()
        .unwrap()
}
