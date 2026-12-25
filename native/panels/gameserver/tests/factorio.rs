//! A server of Factorio, run by a stand-in for its program, which only runs on this kind of computer.
#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod common;

use std::{
    fs,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use common::*;
use paper::store;
use serde_json::{Value, json};
use testkit::Window;

/// One whose maps are these. There's nothing newer for it.
async fn factorio(saves: &[&str], settings: Value) -> Host {
    let host = host("a");
    fs::remove_file(host.server.join("server.properties")).unwrap();
    put_factorio(&host.server, saves);
    let file = host.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let mut all: Value = store::load(&file).unwrap().unwrap();
    let mut own = json!({"configured": true, "version": "2.1.25", "port": host.port});
    own.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    (all["servers"][0]["game"], all["servers"][0]["settings"]) = ("factorio".into(), own);
    store::save(&file, &all).unwrap();
    asks(&host, factorio_service("2.1.25", Arc::default()).await);
    host
}

fn asks(host: &Host, service: String) {
    store::save(&host.computer.dir.path().join("local/endpoints.json"), &json!({ ID: { "factorio": service } })).unwrap();
}

async fn run(app: &mut Window, command: &str, inputs: Value) -> Result<Value, String> {
    app.run(&format!("one/command.{command}"), inputs).await
}

async fn read(app: &mut Window, value: &str) -> Value {
    app.read(&format!("one/value.{value}"), json!({})).await.unwrap()
}

#[tokio::test]
async fn a_server_plays_its_only_map_and_leaves_no_secret_on_the_disk() {
    let a = factorio(&["Base"], json!({"maxPlayers": 8})).await;
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| own.all("PaperList").iter().any(|own| own["key"] == "pages")).await;
    choose(&window, "pages", "options");
    window.until(|own| own.all("PaperInput").iter().any(|own| own["key"] == "password")).await;
    window.act("PaperInput", |own| own["key"] == "password", "onChange", "let me in".into());
    window.until(|own| has(own, "Password set")).await;
    choose(&window, "pages", "overview");
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "3 / 8")).await;

    let data = a.server.join("data");
    let was: Value = store::load(&data.join("was.json")).unwrap().unwrap();
    assert_eq!((&was["game_password"], &was["max_players"]), (&json!("let me in"), &json!(8)));
    let args = fs::read_to_string(data.join("args")).unwrap();
    let port = a.port;
    assert_eq!(args.lines().next(), Some("--sync-mods saves/Base.zip"));
    assert!(
        args.lines().nth(1).unwrap().starts_with(&format!("--start-server saves/Base.zip --server-settings .server-settings.json --port {port}")),
        "{args}"
    );
    assert!(data.join(".server-settings.json").exists());

    press(&window, "Stop");
    // There are players on it
    window.until(|own| !own.all("PaperModal").is_empty()).await;
    press_ready(&mut window, "sure").await;
    window.until(|own| has(own, "\"Start\"")).await;
    assert!(!data.join(".server-settings.json").exists());
    let left = fs::read_to_string(data.join("player-data.json")).unwrap();
    assert!(!left.contains("secret"), "{left}");
}

#[tokio::test]
async fn players_and_maps_are_changed_by_blocks() {
    let a = factorio(&["Base", "Old"], json!({"save": "Old", "whitelist": true})).await;
    let mut app = a.computer.window().await;
    let app = &mut app;
    let who = |name: &str| json!({ "player": name });

    // It's not running, so its lists are changed by hand
    run(app, "make-admin", who("Alice")).await.unwrap();
    assert_eq!(read(app, "admins").await, json!(["alice"]));
    assert_eq!(read(app, "active-world").await, json!("Old"));
    run(app, "create-world", json!({"world": "New", "preset": "lakes", "seed": "7", "space-age": false})).await.unwrap();
    assert!(fs::read_to_string(a.server.join("data/args")).unwrap().contains("--create saves/New.zip --preset lakes --map-gen-seed 7"));
    let mods = fs::read_to_string(a.server.join("data/mods/mod-list.json")).unwrap();
    assert!(mods.contains("space-age") && !mods.replace(char::is_whitespace, "").contains("\"enabled\":true,\"name\":\"space-age\""), "{mods}");
    let worlds = read(app, "worlds").await;
    let mut active: Vec<_> = worlds.as_array().unwrap().iter().map(|own| (own["name"].as_str().unwrap(), own["active"] == true)).collect();
    // The rest are by when they were saved, which was just now for both
    active[1..].sort();
    assert_eq!(active, [("New", true), ("Base", false), ("Old", false)]);
    let file = app.read("one/value.world-file", json!({"world": "Base"})).await.unwrap();
    run(app, "import-world", json!({ "file": file.clone() })).await.unwrap();
    assert!(a.server.join("data/saves/Base 2.zip").exists());
    assert!(run(app, "import-world", json!({ "file": file, "world": "old" })).await.is_err());
    run(app, "delete-world", json!({"world": "Base 2"})).await.unwrap();

    run(app, "start-server", json!({})).await.unwrap();
    let on = json!(["CamMatcha", "NineToFiver", "pxlkt"]);
    while read(app, "online-players").await != on {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    run(app, "ban-player", who("NineToFiver")).await.unwrap();
    assert_eq!(read(app, "banned-players").await, json!(["NineToFiver"]));
    run(app, "unban-player", who("NineToFiver")).await.unwrap();
    assert_eq!(read(app, "banned-players").await, json!([]));
    let why = run(app, "kick-player", who("nobody")).await.unwrap_err();
    assert!(why.contains("Player nobody doesn't exist."), "{why}");
    // A copy is made while it runs
    run(app, "back-up", json!({})).await.unwrap();
    assert_eq!(read(app, "server-status").await, json!("online"));
    run(app, "stop-server", json!({})).await.unwrap();
}

#[tokio::test]
async fn a_server_gets_the_newest_release_before_it_starts_unless_nobody_wants_that() {
    let a = factorio(&["Base"], json!({"version": "2.0.1"})).await;
    let release = a.server.join("install/release.json");
    store::save(&release, &json!({"version": "2.0.1", "sha256": "", "source": ""})).unwrap();
    let right = Arc::new(AtomicBool::new(false));
    asks(&a, factorio_service("2.1.28", right.clone()).await);
    let mut app = a.computer.window().await;
    let app = &mut app;
    assert_eq!(read(app, "update").await, json!({"installed": "2.0.1", "latest": "2.1.28", "available": true}));
    let why = run(app, "start-server", json!({})).await.unwrap_err();
    assert!(read(app, "console-output").await.as_str().unwrap().contains("Updating to build 2.1.28"), "{why}");
    assert_eq!(read(app, "server-status").await, json!("offline"));

    run(app, "set-automatic-updates", json!({"update": false})).await.unwrap();
    assert_eq!(read(app, "automation").await["automatic-updates"], false);
    run(app, "start-server", json!({})).await.unwrap();
    assert_eq!(read(app, "server-status").await, json!("online"));
    run(app, "stop-server", json!({})).await.unwrap();

    right.store(true, Ordering::Relaxed);
    run(app, "set-automatic-updates", json!({"update": true})).await.unwrap();
    run(app, "start-server", json!({})).await.unwrap();
    assert_eq!(read(app, "update").await, json!({"installed": "2.1.28", "latest": "2.1.28", "available": false}));
    assert!(fs::read_to_string(release).unwrap().contains("\"version\": \"2.1.28\""));
}
