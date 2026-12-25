//! Panels that come from a registry, change and go.
mod common;

use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::Path,
    sync::{Arc, Mutex},
    thread,
};

use aws_lc_rs::{
    digest::{SHA256, digest},
    signature::{Ed25519KeyPair, KeyPair},
};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use common::{Daemon, ID, PANEL, Peer, until};
use flate2::{Compression, write::GzEncoder};
use paper::{Control, Frame, FrameKind, Opening, blocks::PAPERBOARD};
use serde_json::{Value, json};

const OTHER: &str = "dev.paperboard.other";
const PROGRAM: &str = if cfg!(windows) { "run.cmd" } else { "run" };

/// Answers with what's put in it.
struct Registry {
    address: String,
    keys: Ed25519KeyPair,
    files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
}

impl Registry {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let files: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::default();
        let has = files.clone();
        thread::spawn(move || {
            for mut caller in listener.incoming().flatten() {
                let mut asked = [0; 4096];
                let length = caller.read(&mut asked).unwrap();
                let asked = String::from_utf8_lossy(&asked[..length]).into_owned();
                let file = has.lock().unwrap().get(asked.split(' ').nth(1).unwrap()).cloned();
                let status = if file.is_some() { "200 OK" } else { "404 Not Found" };
                let body = file.unwrap_or_default();
                let head = format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                // A caller that has what it needs may be gone
                let _ = caller.write_all(&[head.as_bytes(), &body].concat());
            }
        });
        Self { address, keys: Ed25519KeyPair::generate().unwrap(), files }
    }

    fn put(&self, id: &str, version: &str, program: &str, more: Value) {
        let mut manifest = json!({ "id": id, "name": id, "version": version, "program": PROGRAM });
        manifest.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let mut archive = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (name, body) in [("manifest.json", manifest.to_string()), (PROGRAM, program.into())] {
            let mut header = tar::Header::new_gnu();
            header.set_mode(0o755);
            header.set_size(body.len() as u64);
            archive.append_data(&mut header, name, body.as_bytes()).unwrap();
        }
        let archive = archive.into_inner().unwrap().finish().unwrap();
        let sum: String = digest(&SHA256, &archive).as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
        let system = match (std::env::consts::OS, std::env::consts::ARCH) {
            (os, "x86_64") => format!("{os}-x64"),
            (os, _) => format!("{os}-arm64"),
        };
        let signature = BASE64.encode(self.keys.sign(format!("paperboard-release-v1\npackage\n{id}\n{version}\n{system}\n{sum}").as_bytes()));
        let build = json!({ "url": format!("{}/{id}-{version}", self.address), "sha256": sum, "signature": signature, "layout": "root" });
        let record = json!({ "name": id, "version": version, "platforms": { system: build } });
        let mut files = self.files.lock().unwrap();
        files.insert(format!("/{id}-{version}"), archive);
        files.insert(format!("/package/{id}.json"), record.to_string().into());
        files.insert("/package/index.json".into(), json!({ id: record }).to_string().into());
        files.insert("/panels/index.json".into(), json!({ id: { "name": "Other", "description": "One more" } }).to_string().into());
    }

    /// A computer that gets its panels here, with version 1.0.0 of one.
    fn daemon(&self, prepare: impl FnOnce(&Path)) -> Daemon {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("local")).unwrap();
        fs::write(dir.path().join("local/endpoints.json"), json!({ "paperboard": { "registry": self.address } }).to_string()).unwrap();
        prepare(dir.path());
        let linked = dir.path().join("linked");
        fs::create_dir_all(&linked).unwrap();
        let key = BASE64.encode(self.keys.public_key().as_ref());
        Daemon::start_with(dir, &[], &[("PAPERBOARD_PANELS", linked.as_ref()), ("PAPERBOARD_RELEASE_PUBLIC_KEY", key.as_ref())])
    }
}

async fn heard(peer: &mut Peer, view: u64) -> Value {
    loop {
        let frame = peer.frame().await.expect("the connection closed");
        if (frame.kind, frame.view) == (FrameKind::View, view) {
            return frame.read_json().unwrap();
        }
    }
}

/// What this comes to, and otherwise why not.
async fn ask(peer: &mut Peer, view: u64, want: Value) -> Value {
    peer.sender.send(Frame::json(FrameKind::View, view, &json!({ "ask": 1, "lang": "en", "want": want })));
    let mut said = heard(peer, view).await["news"].take();
    while said["is"] == "progress" {
        said = heard(peer, view).await["news"].take();
    }
    if said["is"] == "failed" { said["why"].take() } else { said["value"].take() }
}

fn run(command: &str, panel: &str) -> Value {
    json!({ "is": "run", "block": format!("command.{command}"), "inputs": { "panel": panel } })
}

async fn blocks(daemon: &Daemon) -> (Peer, u64) {
    let (mut app, views) = daemon.app().await;
    app.say(&Control::OpenView(Opening { view: views, panel: PAPERBOARD.into(), by: "tests".into(), ..Default::default() }));
    app.news(|news| matches!(news, Control::OpenView(_)).then_some(())).await;
    (app, views)
}

fn version(daemon: &Daemon, id: &str) -> Option<String> {
    let manifest = fs::read(daemon.dir.path().join("panels").join(id).join("manifest.json")).ok()?;
    Some(serde_json::from_slice::<Value>(&manifest).unwrap()["version"].as_str().unwrap().into())
}

/// The lines about panels in the list that all computers have.
fn lines(daemon: &Daemon) -> Vec<(String, Value, bool)> {
    let list: Value = serde_json::from_slice(&fs::read(daemon.dir.path().join("local/shared.json")).unwrap()).unwrap();
    let lines = list["lines"].as_array().unwrap().iter().filter(|line| !line["key"].as_str().unwrap().starts_with("computer/"));
    lines.map(|line| (line["key"].as_str().unwrap().into(), line["value"].clone(), line["gone"] == true)).collect()
}

#[tokio::test]
async fn a_panel_is_added_and_removed_for_all_computers() {
    let registry = Registry::start();
    registry.put(OTHER, "1.2.0", PANEL, json!({}));
    let daemon = registry.daemon(|_| {});
    let (mut app, line) = blocks(&daemon).await;
    assert_eq!(ask(&mut app, line, json!({ "is": "read", "block": "value.store-panels" })).await, json!([OTHER]));
    let added = async { tokio::join!(ask(&mut app, line, run("add-panel", OTHER)), daemon.panel_named(OTHER)) };
    assert_eq!(added.await.0, OTHER);
    let (yes, runs) =
        (|id: &str| (format!("panel/{id}"), json!(true), false), |id: &str, version: &str| (format!("runs/{id}"), json!({ "version": version }), false));
    assert_eq!(lines(&daemon), [yes(OTHER), yes(ID), runs(OTHER, "1.2.0"), runs(ID, "1.0.0")]);
    assert_eq!(ask(&mut app, line, run("add-panel", OTHER)).await, format!("{OTHER} is already installed."));

    assert_eq!(ask(&mut app, line, run("remove-panel", OTHER)).await, Value::Null);
    assert_eq!(version(&daemon, OTHER), None);
    assert!(daemon.dir.path().join("files").join(OTHER).is_dir());
    assert!(lines(&daemon).iter().any(|own| own.0 == format!("panel/{OTHER}") && own.2));
    assert_eq!(ask(&mut app, line, json!({ "is": "read", "block": "value.installed-panels" })).await, json!([ID]));
    // Another computer may have removed it by now, and with it goes what this one kept
    let data = json!({ "is": "run", "block": "command.remove-panel", "inputs": { "panel": OTHER, "data": true } });
    assert_eq!(ask(&mut app, line, data).await, Value::Null);
    assert!(!daemon.dir.path().join("files").join(OTHER).exists());
    let missing = ask(&mut app, line, run("add-panel", "dev.paperboard.nothing")).await;
    assert_eq!(missing, "There's no version of it for this Paperboard yet.");
    assert!(lines(&daemon).iter().all(|own| !own.0.contains("nothing")));
}

#[tokio::test]
async fn an_update_waits_for_windows_and_is_undone_when_it_does_not_start() {
    let registry = Registry::start();
    registry.put(ID, "1.1.0", PANEL, json!({}));
    let daemon = registry.daemon(|_| {});
    let (mut app, line) = blocks(&daemon).await;
    app.say(&common::open(line + 1, ID));
    let panel = daemon.panel().await;
    let held = ask(&mut app, line, run("update-panel", ID)).await;
    assert_eq!(held, "A window shows it. It updates once that's closed.");
    assert_eq!(version(&daemon, ID).unwrap(), "1.0.0");
    app.say(&Control::CloseView { view: line + 1 });
    drop(panel);
    let _new = daemon.panel().await;
    until(|| lines(&daemon).iter().any(|own| own.1["version"] == "1.1.0")).await;

    // The next one ends at once
    registry.put(ID, "1.2.0", if cfg!(windows) { "@exit\r\n" } else { "#!/bin/sh\n" }, json!({}));
    let went = tokio::join!(ask(&mut app, line, run("update-panel", ID)), daemon.panel());
    assert_eq!(went.0, "Version 1.2.0 didn't start, so it isn't used.");
    assert_eq!(version(&daemon, ID).unwrap(), "1.1.0");
    let kept: Vec<_> = fs::read_dir(daemon.dir.path().join("panels")).unwrap().map(|own| own.unwrap().file_name()).collect();
    assert_eq!(kept, [ID]);

    // And one for a Paperboard that isn't out yet is left where it is
    registry.put(ID, "1.3.0", PANEL, json!({ "minPaperboard": "99.0.0" }));
    let newer = ask(&mut app, line, run("update-panel", ID)).await;
    assert!(newer.as_str().unwrap().starts_with("It needs Paperboard 99.0.0 or newer"), "{newer}");
    assert_eq!(version(&daemon, ID).unwrap(), "1.1.0");
    let all = ask(&mut app, line, json!({ "is": "run", "block": "command.update-all", "inputs": {} })).await;
    assert_eq!(all, json!({ "updated": 0, "held": 0, "linked": 0, "failed": 1, "why": newer }));
}

/// After an update from v0.5, whose panels need another program.
#[tokio::test]
async fn an_older_panel_is_replaced_and_one_that_was_removed_goes() {
    let registry = Registry::start();
    registry.put(OTHER, "2.0.0", PANEL, json!({}));
    let daemon = registry.daemon(|home| {
        for id in [OTHER, "dev.paperboard.gone"] {
            let folder = home.join("panels").join(id);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("manifest.json"), json!({ "id": id, "name": id, "version": "0.5.0", "service": "./dist/service.js" }).to_string()).unwrap();
        }
        let gone = json!({ "key": "panel/dev.paperboard.gone", "value": { "version": "0.5.0" }, "by": "a", "count": 3, "life": 1, "gone": true });
        fs::write(home.join("local/shared.json"), json!({ "lines": [gone] }).to_string()).unwrap();
    });
    let _panel = daemon.panel_named(OTHER).await;
    until(|| version(&daemon, OTHER).unwrap() == "2.0.0" && version(&daemon, "dev.paperboard.gone").is_none()).await;
    until(|| !daemon.dir.path().join("panels").join(format!(".old-{OTHER}")).exists()).await;
}

/// Nothing of one that's disabled runs, until it's enabled.
#[tokio::test]
async fn a_disabled_panel_does_not_run() {
    let daemon = Daemon::start(&[]);
    let (mut app, line) = blocks(&daemon).await;
    assert_eq!(ask(&mut app, line, run("disable-panel", ID)).await, Value::Null);
    app.say(&common::open(line + 1, ID));
    app.news(|news| matches!(news, Control::ViewLost { why: paper::Loss::Disabled, .. }).then_some(())).await;
    let kept = fs::read_to_string(daemon.dir.path().join("local/disabled-panels.json")).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&kept).unwrap(), json!({ "panels": [ID] }));
    assert_eq!(ask(&mut app, line, run("enable-panel", ID)).await, Value::Null);
    app.say(&common::open(line + 2, ID));
    daemon.panel().await;
}
