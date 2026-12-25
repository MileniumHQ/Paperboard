//! A server of Valheim, run by a stand-in for its program, and got from a stand-in for Steam.
#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod common;

use std::fs;

use common::*;
use paper::store;
use serde_json::{Value, json};
use testkit::Window;

const BJORN: &str = "76561198000000001";

/// One with these settings, and what's in its folder from a run before.
fn valheim(settings: Value) -> Host {
    let host = host("a");
    fs::remove_dir_all(&host.server).unwrap();
    put_valheim(&host.server, "26");
    put_steam(host.computer.dir.path(), "27");
    fs::create_dir_all(host.server.join("save/worlds_local/Old")).unwrap();
    let file = host.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let mut all: Value = store::load(&file).unwrap().unwrap();
    let mut own = json!({"configured": true, "build": "26", "world": "Old", "port": host.port, "automation": {"autoUpdate": false}});
    own.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    (all["servers"][0]["game"], all["servers"][0]["settings"]) = ("valheim".into(), own);
    store::save(&file, &all).unwrap();
    host
}

async fn run(app: &mut Window, command: &str, inputs: Value) -> Result<Value, String> {
    app.run(&format!("one/command.{command}"), inputs).await
}

async fn read(app: &mut Window, value: &str) -> Value {
    app.read(&format!("one/value.{value}"), json!({})).await.unwrap()
}

/// Has the server say these.
fn say(server: &std::path::Path, lines: &[String]) {
    let install = server.join("install");
    fs::write(install.join("next"), lines.join("\n") + "\n").unwrap();
    fs::rename(install.join("next"), install.join("say")).unwrap();
}

#[tokio::test]
async fn a_server_starts_as_it_is_set_and_saves_once_it_is_told_to_end() {
    let a = valheim(json!({"name": "Home of \u{e6}sir", "public": true, "crossplay": true, "preset": "hard", "raids": "less", "nomap": true}));
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    // One in the game's list needs a password
    press_soon(&mut window, "Start").await;
    let out = console(&mut window).await;
    prints(&mut window, out, "A public Valheim server needs a join password").await;
    choose(&window, "pages", "options");
    window.until(|own| own.all("PaperInput").iter().any(|own| own["key"] == "password")).await;
    window.act("PaperInput", |own| own["key"] == "password", "onChange", "let me in".into());
    window.until(|own| has(own, "Password set")).await;
    choose(&window, "pages", "overview");
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "Join code 335037") && has(own, "at 203.0.113.7:2456")).await;

    let install = a.server.join("install");
    let (args, port, save) = (fs::read_to_string(install.join("args")).unwrap(), a.port, a.server.join("save"));
    let wanted = format!(
        "-nographics -batchmode -name Home of \u{e6}sir -port {port} -world Old -savedir {} -public 1 -saveinterval 1800 -backups 4 -backupshort 7200 \
         -backuplong 43200 -preset hard -password let me in -crossplay -modifier raids less -setkey nomap",
        save.display()
    );
    assert_eq!(args.lines().collect::<Vec<_>>().join(" "), wanted);
    let env = fs::read_to_string(install.join("env")).unwrap();
    assert_eq!(env.trim(), format!("{} 892970 {}", install.join("linux64").display(), a.server.join("profile").display()));
    // It reads nothing that's typed, so nothing can be
    assert_eq!(window.all("PaperConsole")[0]["showInput"], false);

    press(&window, "Stop");
    window.until(|own| has(own, "\"Start\"")).await;
    assert!(save.join("worlds_local/Old/saved").exists());
    let out = console(&mut window).await;
    prints(&mut window, out, "Valheim saves its world as it quits").await;
    assert!(!printed(&window, out).contains("let me in"));
}

#[tokio::test]
async fn players_are_known_by_their_accounts_and_lists_keep_what_someone_wrote() {
    let a = valheim(json!({}));
    let mut app = a.computer.window().await;
    let app = &mut app;
    let list = |name: &str| a.server.join("save").join(name);
    fs::write(list("bannedlist.txt"), "// Mine\nRude One\n\n76561198000000009\n").unwrap();
    let who = |name: &str| json!({ "player": name });
    run(app, "start-server", json!({})).await.unwrap();
    assert_eq!(read(app, "join-code").await, Value::Null);
    say(&a.server, &[format!("Got connection SteamID {BJORN}"), "Got character ZDOID from Bjorn : 5:1".into()]);
    while read(app, "online-players").await != json!(["Bjorn"]) {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    run(app, "ban-player", who("Bjorn")).await.unwrap();
    assert_eq!(fs::read_to_string(list("bannedlist.txt")).unwrap(), format!("// Mine\nRude One\n76561198000000009\nSteam_{BJORN}\n"));
    run(app, "unban-player", who("Rude One")).await.unwrap();
    assert_eq!(read(app, "banned-players").await, json!(["Bjorn", "76561198000000009"]));
    run(app, "unban-player", who("Bjorn")).await.unwrap();
    assert_eq!(fs::read_to_string(list("bannedlist.txt")).unwrap(), "// Mine\n76561198000000009\n");

    // Only an account can be an admin, and nobody knows whose this name is
    let why = run(app, "make-admin", who("Rude One")).await.unwrap_err();
    assert!(why.contains("platform id"), "{why}");
    assert!(run(app, "make-admin", who("// Mine")).await.is_err());
    run(app, "make-admin", who("Bjorn")).await.unwrap();
    run(app, "permit-player", who("Xbox_2535")).await.unwrap();
    assert_eq!(fs::read_to_string(list("adminlist.txt")).unwrap(), format!("// List admin players ID  ONE per line\nSteam_{BJORN}\n"));
    assert_eq!((read(app, "admins").await, read(app, "permitted-players").await), (json!(["Bjorn"]), json!(["Xbox_2535"])));

    // Two with one name are told apart
    say(&a.server, &["Got connection SteamID 76561198000000002".into(), "Got character ZDOID from bjorn : 9:1".into()]);
    let both = json!([format!("Bjorn (Steam_{BJORN})"), "bjorn (Steam_76561198000000002)"]);
    while read(app, "online-players").await != both {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    run(app, "remove-admin", who(both[0].as_str().unwrap())).await.unwrap();
    assert_eq!(read(app, "admins").await, json!([]));

    // A backup has the world that it saves as it stops, and it's on again after that
    run(app, "back-up", json!({})).await.unwrap();
    assert!(list("worlds_local/Old/saved").exists());
    assert_eq!(read(app, "server-status").await, json!("online"));
    assert_eq!(read(app, "online-players").await, json!([]));
    run(app, "stop-server", json!({})).await.unwrap();
}

#[tokio::test]
async fn steam_gets_a_new_server_and_the_newest_build() {
    let a = valheim(json!({}));
    let home = a.computer.dir.path();
    let mut app = a.computer.window().await;
    let app = &mut app;
    assert_eq!(read(app, "update").await, json!({"installed": "26", "latest": "27", "available": true}));
    run(app, "set-automatic-updates", json!({"update": true})).await.unwrap();
    run(app, "start-server", json!({})).await.unwrap();
    assert_eq!(read(app, "update").await, json!({"installed": "27", "latest": "27", "available": false}));
    assert!(read(app, "console-output").await.as_str().unwrap().contains("Updated to build 27"));
    run(app, "stop-server", json!({})).await.unwrap();

    // What Steam couldn't get isn't started, and a new one is there once it could
    let newest = home.join("files").join(ID).join(".steam/steamcmd/newest");
    fs::write(&newest, "none").unwrap();
    let new = app.run("command.create-server", json!({"game": "valheim", "name": "New"})).await.unwrap();
    let new = new.as_str().unwrap().to_string();
    let why = app.run(&format!("{new}/command.update-server"), json!({})).await.unwrap_err();
    assert!(!why.is_empty());
    fs::write(&newest, "28").unwrap();
    run(app, "update-server", json!({})).await.unwrap();
    app.run(&format!("{new}/command.update-server"), json!({})).await.unwrap();
    app.run(&format!("{new}/command.start-server"), json!({})).await.unwrap();
    assert_eq!(app.read(&format!("{new}/value.update"), json!({})).await.unwrap()["installed"], "28");
    app.run(&format!("{new}/command.stop-server"), json!({})).await.unwrap();
}
