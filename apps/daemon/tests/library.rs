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

fn system() -> String {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        (os, "x86_64") => format!("{os}-x64"),
        (os, _) => format!("{os}-arm64"),
    }
}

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

    /// An archive with these files, its sum, and what else has to be signed with that.
    fn pack(&self, files: &[(&str, &str)], signed: &str) -> (Vec<u8>, String, String) {
        let mut archive = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (name, body) in files {
            let mut header = tar::Header::new_gnu();
            header.set_mode(0o755);
            header.set_size(body.len() as u64);
            archive.append_data(&mut header, name, body.as_bytes()).unwrap();
        }
        let archive = archive.into_inner().unwrap().finish().unwrap();
        let sum: String = digest(&SHA256, &archive).as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
        let signature = BASE64.encode(self.keys.sign(format!("paperboard-release-v1\n{signed}\n{sum}").as_bytes()));
        (archive, sum, signature)
    }

    fn put(&self, id: &str, version: &str, program: &str, more: Value) {
        let mut manifest = json!({ "id": id, "name": id, "version": version, "program": PROGRAM });
        manifest.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let system = system();
        let files = [("manifest.json", &*manifest.to_string()), (PROGRAM, program)];
        let (archive, sum, signature) = self.pack(&files, &format!("package\n{id}\n{version}\n{system}"));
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
    json!({ "is": "run", "block": command, "inputs": { "panel": panel } })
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
    assert_eq!(ask(&mut app, line, json!({ "is": "read", "block": "store-panels" })).await[0]["id"], OTHER);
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
    assert_eq!(ask(&mut app, line, json!({ "is": "read", "block": "panels" })).await.as_array().unwrap().iter().filter(|own| own["id"] == OTHER).count(), 0);
    // Another computer may have removed it by now, and with it goes what this one kept
    let data = json!({ "is": "run", "block": "remove-panel", "inputs": { "panel": OTHER, "data": true } });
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
    let all = ask(&mut app, line, json!({ "is": "run", "block": "update-all", "inputs": {} })).await;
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

/// v0.5 had panels that this version doesn't.
#[tokio::test]
async fn a_retired_panel_is_said_to_be_gone_and_leaves_what_people_had() {
    const BOTS: &str = "dev.paperboard.botcreator";
    const FLOWS: &str = "dev.paperboard.blocks";
    let registry = Registry::start();
    let daemon = registry.daemon(|home| {
        for (id, name) in [(BOTS, "Bot Creator"), (FLOWS, "Blocks")] {
            let folder = home.join("panels").join(id);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("manifest.json"), json!({ "id": id, "name": name, "version": "0.5.0", "service": "./dist/service.js" }).to_string()).unwrap();
            fs::create_dir_all(home.join("files").join(id)).unwrap();
            fs::write(home.join("files").join(id).join("own.json"), "{}").unwrap();
        }
        let secret = |value: &str| json!({ "value": value, "setAt": "2026-01-01T00:00:00.000Z" });
        let secrets = json!({ format!("{BOTS}/token"): secret("a"), format!("{FLOWS}/key"): secret("b") });
        fs::write(home.join("local/secrets.json"), secrets.to_string()).unwrap();
    });
    let home = daemon.dir.path();
    let left = |id: &str| {
        assert!(!home.join("panels").join(id).exists());
        let secrets = fs::read_to_string(home.join("local/secrets.json")).unwrap();
        (home.join("files").join(id).join("own.json").is_file(), secrets.contains(id))
    };
    let (mut app, line) = blocks(&daemon).await;
    let read = || json!({ "is": "read", "block": "problems" });
    let told = ask(&mut app, line, read()).await;
    let problem = told.as_array().unwrap().iter().find(|own| own["left-by"] == json!({ "id": BOTS, "name": "Bot Creator" })).unwrap().clone();
    assert_eq!((&problem["panel"], &problem["title"]), (&json!(paper::SETTINGS), &json!("Bot Creator is gone")), "{told}");
    assert!(lines(&daemon).iter().all(|own| !own.0.contains(BOTS)), "other computers aren't to get it");

    assert_eq!(ask(&mut app, line, json!({ "is": "run", "block": "dismiss-problem", "inputs": { "problem": problem } })).await, Value::Null);
    let told = ask(&mut app, line, read()).await;
    assert_eq!((told.as_array().unwrap().len(), &told[0]["left-by"]["id"]), (1, &json!(FLOWS)), "{told}");
    assert_eq!(left(BOTS), (true, true));

    // Its files go only when someone says so, and no other's with them
    let delete = json!({ "is": "run", "block": "remove-panel", "inputs": { "panel": FLOWS, "data": true } });
    assert_eq!(ask(&mut app, line, delete).await, Value::Null);
    assert_eq!(ask(&mut app, line, read()).await, json!([]));
    assert_eq!((left(FLOWS), left(BOTS)), ((false, false), (true, true)));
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

const MINE: &str = "com.example.mine";

/// The folder of a panel that someone made.
fn made(home: &Path, id: &str, version: &str, program: &str) -> String {
    let folder = home.join("made").join(version);
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("manifest.json"), json!({ "id": id, "name": "Mine", "version": version, "program": PROGRAM }).to_string()).unwrap();
    // That it can be run isn't said, as in many archives
    fs::write(folder.join(PROGRAM), program).unwrap();
    folder.to_str().unwrap().into()
}

fn import(path: &str) -> Value {
    json!({ "is": "run", "block": "import-panel", "inputs": { "path": path } })
}

/// Only the next upload changes it, and one that doesn't start takes nothing away.
#[tokio::test]
async fn a_panel_of_ones_own_is_added_replaced_and_removed() {
    let registry = Registry::start();
    // The registry having one with the same ID changes nothing
    registry.put(MINE, "9.0.0", PANEL, json!({}));
    let daemon = registry.daemon(|_| {});
    let home = daemon.dir.path();
    let at = |id: &str| home.join("own-panels").join(id);
    let version = || {
        let manifest = fs::read(at(MINE).join("manifest.json")).ok()?;
        Some(serde_json::from_slice::<Value>(&manifest).unwrap()["version"].as_str().unwrap().to_string())
    };
    let (mut app, line) = blocks(&daemon).await;
    let first = made(home, MINE, "1.0.0", PANEL);
    let looks = json!({ "is": "read", "block": "panel-at", "inputs": { "path": first } });
    let found = ask(&mut app, line, looks).await;
    assert_eq!((&found["id"], &found["name"], &found["replaces"]), (&json!(MINE), &json!("Mine"), &Value::Null), "{found}");
    assert_eq!(version(), None, "looking adds nothing");

    let added = async { tokio::join!(ask(&mut app, line, import(&first)), daemon.panel_named(MINE)) }.await;
    assert_eq!(added.0, MINE);
    assert_eq!(version().unwrap(), "1.0.0");
    let line_of = || lines(&daemon).into_iter().find(|own| own.0 == format!("upload/{MINE}")).unwrap();
    let first_line = line_of();
    assert_eq!((&first_line.1["version"], first_line.2), (&json!("1.0.0"), false));
    let all = ask(&mut app, line, json!({ "is": "read", "block": "panels" })).await;
    let uploaded = |id: &str| all.as_array().unwrap().iter().find(|own| own["id"] == id).unwrap()["uploaded"].clone();
    assert_eq!((uploaded(MINE), uploaded(ID)), (json!(true), json!(false)));
    let all = ask(&mut app, line, json!({ "is": "run", "block": "update-all", "inputs": {} })).await;
    assert_eq!((all["updated"].clone(), version().unwrap()), (json!(0), "1.0.0".into()));

    // One that ends says why, and the one before goes on
    let broken = made(home, MINE, "1.1.0", if cfg!(windows) { "@echo no such module\r\n" } else { "#!/bin/sh\necho no such module\n" });
    let went = tokio::join!(ask(&mut app, line, import(&broken)), daemon.panel_named(MINE));
    assert!(went.0.as_str().unwrap().contains("ended before it connected") && went.0.as_str().unwrap().contains("no such module"), "{}", went.0);
    assert_eq!(version().unwrap(), "1.0.0");
    assert_eq!(line_of(), first_line, "other computers aren't told of one that doesn't start");
    // The same version again counts as well
    let went = tokio::join!(ask(&mut app, line, import(&first)), daemon.panel_named(MINE));
    assert_eq!(went.0, MINE);
    assert_ne!(line_of().1["build"], first_line.1["build"]);

    // It doesn't pass for another one
    let taken = ask(&mut app, line, import(&made(home, ID, "2.0.0", PANEL))).await;
    assert!(taken.as_str().unwrap().contains("dev.paperboard."), "{taken}");
    let kept: Vec<_> = fs::read_dir(home.join("own-panels")).unwrap().map(|own| own.unwrap().file_name()).collect();
    assert_eq!(kept, [MINE]);

    assert_eq!(ask(&mut app, line, run("remove-panel", MINE)).await, Value::Null);
    assert!(!at(MINE).exists() && home.join("files").join(MINE).is_dir());
    assert!(line_of().2 && lines(&daemon).iter().all(|own| own.0 != format!("panel/{MINE}")));
}

/// Wherever it was uploaded, replaced or removed.
#[tokio::test]
async fn a_panel_of_ones_own_is_the_same_on_all_computers() {
    let registry = Registry::start();
    let (a, b) = (registry.daemon(|_| {}), registry.daemon(|_| {}));
    let ((mut at_a, line_a), (mut at_b, line_b)) = (blocks(&a).await, blocks(&b).await);
    common::pair(&mut at_b, &a, &mut at_a).await;
    let at = |daemon: &Daemon| daemon.dir.path().join("own-panels").join(MINE);
    let note = |daemon: &Daemon| fs::read_to_string(at(daemon).join("note")).unwrap_or_default();

    let from = made(a.dir.path(), MINE, "1.0.0", PANEL);
    fs::write(Path::new(&from).join("note"), "one").unwrap();
    let first = tokio::join!(ask(&mut at_a, line_a, import(&from)), a.panel_named(MINE), b.panel_named(MINE));
    assert_eq!((first.0, note(&b)), (json!(MINE), "one".into()));
    until(|| lines(&a) == lines(&b)).await;
    let all = ask(&mut at_b, line_b, json!({ "is": "read", "block": "panels" })).await;
    assert_eq!(all.as_array().unwrap().iter().find(|own| own["id"] == MINE).unwrap()["uploaded"], true);

    // From the other one, and with the same version
    fs::write(Path::new(&from).join("note"), "two").unwrap();
    let second = tokio::join!(ask(&mut at_b, line_b, import(&from)), b.panel_named(MINE), a.panel_named(MINE));
    assert_eq!((second.0, note(&a)), (json!(MINE), "two".into()));

    assert_eq!(ask(&mut at_b, line_b, run("remove-panel", MINE)).await, Value::Null);
    until(|| !at(&a).exists() && !at(&b).exists()).await;
}

/// The registry never heard of it.
#[tokio::test]
async fn a_panel_that_someone_works_on_gets_to_the_others() {
    let registry = Registry::start();
    let a = registry.daemon(|home| {
        let folder = home.join("linked").join(OTHER);
        fs::create_dir_all(folder.parent().unwrap()).unwrap();
        fs::rename(made(home, OTHER, "1.0.0", PANEL), &folder).unwrap();
        #[cfg(unix)]
        fs::set_permissions(folder.join(PROGRAM), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    });
    let b = registry.daemon(|_| {});
    let (mut at_a, mut at_b) = (a.connect().await, b.app().await.0);
    at_a.say(&common::hello(""));
    common::pair(&mut at_b, &a, &mut at_a).await;
    let _panel = b.panel_named(OTHER).await;
    until(|| version(&b, OTHER).as_deref() == Some("1.0.0") && lines(&a) == lines(&b)).await;
    assert_eq!(version(&a, OTHER), None, "it stays where it's worked on");
}

/// Papercrane where it can be replaced, and what's beside it.
#[cfg(unix)]
fn replaceable(home: &Path, beside: &[(&str, String)]) {
    let bin = home.join("bin");
    fs::create_dir_all(bin.join("papercrane.update")).unwrap();
    // Written by another program: what another test starts meanwhile would have it open, and then it can't be run
    let copied = std::process::Command::new("cp").arg(env!("CARGO_BIN_EXE_papercrane")).arg(bin.join("papercrane")).status().unwrap();
    assert!(copied.success());
    for (name, body) in beside {
        fs::write(bin.join(name), body).unwrap();
        fs::set_permissions(bin.join(name), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    }
}

/// Another version of papercrane, which says so in a file when it runs.
#[cfg(unix)]
fn other(version: &str) -> String {
    let papercrane = env!("CARGO_BIN_EXE_papercrane");
    format!("#!/bin/sh\nif [ \"$1\" = --version ]; then echo {version}; exit; fi\necho {version} >> \"$0.ran\"\nexec '{papercrane}' \"$@\"\n")
}

#[cfg(unix)]
#[tokio::test]
async fn papercrane_goes_on_as_a_newer_one_of_itself() {
    let registry = Registry::start();
    let publish = |version: &str, says: &str| {
        let system = system();
        let program = format!("papercrane-{system}");
        let (archive, sum, signature) = registry.pack(&[(&program, &other(says))], &format!("crane\n{version}"));
        let index = json!({ system.clone(): { "version": version, "sha256": sum, "signature": signature } });
        let mut files = registry.files.lock().unwrap();
        files.insert("/paperdl/crane/index.json".into(), index.to_string().into());
        files.insert(format!("/paperdl/crane/{system}/download"), archive);
    };
    let mut daemon = registry.daemon(|home| replaceable(home, &[]));
    let (bin, first) = (daemon.dir.path().join("bin"), daemon.process.id());
    let update = json!({ "is": "run", "block": "update-all", "inputs": {} });
    // One that isn't what it was signed as
    publish("98.0.0", "97.0.0");
    let (mut app, line) = blocks(&daemon).await;
    let went = ask(&mut app, line, update.clone()).await;
    assert!(went["failed"] != 0 && went["why"].as_str().unwrap().contains("97.0.0"), "{went}");
    publish("99.0.0", "99.0.0");
    let went = ask(&mut app, line, update).await;
    assert_eq!((&went["updated"], &went["failed"]), (&json!(1), &json!(0)), "{went}");
    until(|| bin.join("papercrane.ran").exists()).await;
    drop(blocks(&daemon).await);
    assert!(daemon.process.id() == first && daemon.process.try_wait().unwrap().is_none(), "it's still the same process");
    assert!(bin.join("papercrane.update/previous").is_file(), "the one from before stays for now");
}

#[cfg(unix)]
#[tokio::test]
async fn a_papercrane_that_keeps_ending_is_taken_back() {
    let registry = Registry::start();
    let state = json!({ "version": env!("CARGO_PKG_VERSION"), "binarySha256": "", "starts": 3 }).to_string();
    let beside = [("papercrane.update/previous", other("0.5.9")), ("papercrane.update/state.json", state)];
    let daemon = registry.daemon(|home| replaceable(home, &beside));
    drop(blocks(&daemon).await);
    let bin = daemon.dir.path().join("bin");
    assert_eq!(fs::read_to_string(bin.join("papercrane.ran")).unwrap(), "0.5.9\n");
    assert_eq!(fs::read_to_string(bin.join("papercrane.refused")).unwrap().trim(), format!("{:?}", env!("CARGO_PKG_VERSION")));
    assert!(!bin.join("papercrane.update").exists());
}
