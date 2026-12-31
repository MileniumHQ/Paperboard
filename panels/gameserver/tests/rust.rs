//! A server of Rust: its program is a stand-in, and so is the line that it takes commands on, which is here.
#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod common;

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use common::*;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use testkit::Window;
use tokio::{net::TcpListener, time::sleep};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
    },
};

const EVE: &str = "76561198000000001";
const MAP: &str = "proceduralmap.1500.77";

/// It's ready once its line listens, and writes its world when it ends.
const RUST: &str = r##"#!/bin/bash
mkdir -p server/paperboard/cfg
touch server/paperboard/proceduralmap.1500.77.266.map server/paperboard/player.blueprints.5.db
printf '%s\n' "$@" > args
mv args up
while [ ! -f listens ]; do sleep 0.05; done
echo "Server startup complete"
while [ ! -f end ]; do sleep 0.05; done
echo world >> server/paperboard/proceduralmap.1500.77.266.sav
rm end listens up
"##;

const FILES: &[(&str, &str)] = &[("RustDedicated", RUST)];

/// Everything that it was told, but for what it's asked again and again.
type Told = Arc<Mutex<Vec<String>>>;

/// What follows this one of the arguments.
fn after(args: &str, name: &str) -> String {
    let mut all = args.lines().skip_while(|own| *own != name);
    all.nth(1).unwrap_or_else(|| panic!("no {name} in {args}")).to_string()
}

/// What it says to this one, where these are banned.
fn answer(own: &Path, command: &str, banned: &mut Vec<String>) -> String {
    let (what, rest) = command.split_once(' ').unwrap_or((command, ""));
    let id = rest.split(' ').next().unwrap();
    match what {
        "serverinfo" => json!({"MaxPlayers": 50, "Players": 1, "EntityCount": 4321, "Framerate": 59.6, "Protocol": "2638.291.1"}).to_string(),
        "playerlist" => json!([{"SteamID": EVE, "DisplayName": "Eve", "Ping": 21, "ConnectedSeconds": 90}]).to_string(),
        "banlistex" => banned.iter().enumerate().map(|(at, own)| format!("{} {own}\n", at + 1)).collect(),
        "banid" => {
            banned.push(format!("{rest} -1"));
            format!("Banned User: {id}")
        }
        "unban" => {
            banned.retain(|own| !own.starts_with(id));
            format!("Unbanned User: {id}")
        }
        "server.writecfg" => {
            fs::write(own.join("cfg/bans.cfg"), banned.iter().map(|own| format!("banid {own}\r\n")).collect::<String>()).unwrap();
            "Config Saved".into()
        }
        "server.save" => {
            fs::write(own.join(format!("{MAP}.266.sav")), "saved\n").unwrap();
            "Saving complete".into()
        }
        _ => String::new(),
    }
}

/// Has the server that's started here answer, for as long as this test goes on.
fn answers(server: &Path) -> Told {
    let (install, own, told) = (server.join("install"), server.join("server/paperboard"), Told::default());
    let all = told.clone();
    tokio::spawn(async move {
        loop {
            while !install.join("up").exists() {
                sleep(Duration::from_millis(10)).await;
            }
            let args = fs::read_to_string(install.join("up")).unwrap();
            let listener = TcpListener::bind(format!("127.0.0.1:{}", after(&args, "+rcon.port"))).await.unwrap();
            fs::write(install.join("listens"), "").unwrap();
            let mut banned = Vec::new();
            'line: loop {
                let (caller, _) = listener.accept().await.unwrap();
                let path = format!("/{}", after(&args, "+rcon.password"));
                let is_mine = move |own: &Request, answer: Response| if own.uri().path() == path { Ok(answer) } else { Err(ErrorResponse::new(None)) };
                let Ok(mut line) = accept_hdr_async(caller, is_mine).await else { continue };
                while let Some(Ok(Message::Text(text))) = line.next().await {
                    let frame: Value = serde_json::from_str(&text).unwrap();
                    let command = frame["Message"].as_str().unwrap();
                    if !["serverinfo", "playerlist", "banlistex"].contains(&command) {
                        all.lock().unwrap().push(command.into());
                    }
                    if command == "quit" {
                        break 'line;
                    }
                    if let Some(words) = command.strip_prefix("say ") {
                        for (id, name, words) in [("0", "SERVER", words), (EVE, "Eve", "Hello")] {
                            let said = json!({"Channel": 0, "Message": words, "UserId": id, "Username": name}).to_string();
                            line.send(Message::text(json!({"Identifier": -1, "Message": said, "Type": "Chat"}).to_string())).await.unwrap();
                        }
                    }
                    let answer = json!({"Identifier": frame["Identifier"], "Message": answer(&own, command, &mut banned), "Type": "Generic"});
                    line.send(Message::text(answer.to_string())).await.unwrap();
                }
            }
            drop(listener);
            fs::write(install.join("end"), "").unwrap();
            while install.join("up").exists() {
                sleep(Duration::from_millis(10)).await;
            }
        }
    });
    told
}

fn rust(settings: Value) -> (Host, [u16; 4]) {
    let ports @ [port, rcon, query, app] = free_ports();
    let mut all = json!({"port": port, "rconPort": rcon, "queryPort": query, "appPort": app, "worldsize": 1500, "seed": 77});
    all.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    (steam_host("rust", 258_550, FILES, all), ports)
}

async fn until(app: &mut Window, value: &str, is: Value) {
    while read(app, value).await != is {
        sleep(Duration::from_millis(20)).await;
    }
}

fn names(folder: PathBuf) -> Vec<String> {
    let mut all: Vec<String> = fs::read_dir(folder).unwrap().map(|own| own.unwrap().file_name().into_string().unwrap()).collect();
    all.sort();
    all
}

#[tokio::test]
async fn it_is_started_with_its_settings_and_a_password_that_nobody_else_sees() {
    let (a, [port, rcon, query, phones]) = rust(json!({"hostname": "Ash's +server.seed 1", "gamemode": "hardcore", "pve": true}));
    let told = answers(&a.server);
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "start-server", json!({})).await.unwrap();
    until(app, "servers.players", json!(["Eve"])).await;
    let args = fs::read_to_string(a.server.join("install/up")).unwrap();
    let password = after(&args, "+rcon.password");
    assert!(password.len() >= 24, "{password}");
    let wanted = [
        ("+server.port", &*port.to_string()),
        ("+rcon.port", &*rcon.to_string()),
        ("+server.queryport", &*query.to_string()),
        ("+app.port", &*phones.to_string()),
        ("+rcon.ip", "127.0.0.1"),
        ("+rcon.web", "1"),
        ("+server.identity", "paperboard"),
        ("+server.hostname", "Ash's +server.seed 1"),
        ("+server.gamemode", "hardcore"),
        ("+server.pve", "true"),
        ("+server.worldsize", "1500"),
        ("+server.seed", "77"),
    ];
    for (name, value) in wanted {
        assert_eq!(after(&args, name), value, "{name}");
    }
    assert_eq!((read(app, "figures.server-fps").await, read(app, "figures.entities").await), (json!(59.6), json!(4321)));

    let said = app.listen("chat-message", json!({}));
    run(app, "say", json!({"message": "Hi, all"})).await.unwrap();
    assert_eq!(app.told(said).await, Ok(of("one", json!({"player": "Eve", "message": "Hello"}))));
    // It would end without Paperboard, or take no more commands from it
    for typed in ["quit", "/quit", "global.quit", "rcon.password abcdefgh"] {
        run(app, "run-command", json!({ "command": typed })).await.unwrap_err();
    }
    run(app, "back-up", json!({})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    assert_eq!(*told.lock().unwrap(), ["say Hi, all", "server.save", "quit"]);
    let backups = read(app, "backups").await;
    assert_eq!(backups.as_array().unwrap().len(), 1, "{backups}");
    assert!(!read(app, "console-output").await.as_str().unwrap().contains(&password));
    let secrets = fs::read_to_string(a.computer.dir.path().join("local/secrets.json")).unwrap();
    assert!(secrets.contains(&password) && !secrets.contains("-running"), "{secrets}");
}

#[tokio::test]
async fn whoever_is_banned_is_written_down_and_only_by_a_server_that_runs() {
    let (a, _) = rust(json!({}));
    let told = answers(&a.server);
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "start-server", json!({})).await.unwrap();
    until(app, "servers.players", json!(["Eve"])).await;
    let who = |name: &str| json!({ "player": name });
    let why = run(app, "ban-player", who("Mallory")).await.unwrap_err();
    assert!(why.contains("Mallory"), "{why}");
    run(app, "ban-player", who("Eve")).await.unwrap();
    let (list, why) = (a.server.join("server/paperboard/cfg/bans.cfg"), "Banned by the server admin");
    assert_eq!(fs::read_to_string(&list).unwrap(), format!("banid {EVE} \"Eve\" \"{why}\" -1\r\n"));
    // One who's banned may play on otherwise
    assert_eq!(told.lock().unwrap()[..], [format!("banid {EVE} \"Eve\" \"{why}\""), format!("kick {EVE} \"{why}\""), "server.writecfg".into()]);
    run(app, "unban-player", who("Eve")).await.unwrap();
    assert_eq!(fs::read_to_string(&list).unwrap(), "");
    run(app, "ban-player", who("Eve")).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();

    until(app, "players.banned", json!(["Eve"])).await;
    run(app, "unban-player", who("Eve")).await.unwrap_err();
    assert_eq!(read(app, "players.banned").await, json!(["Eve"]));
    assert!(app.read("figures", of("one", json!({}))).await.is_err());
}

#[tokio::test]
async fn an_update_keeps_the_world_and_a_wipe_only_moves_it_to_the_trash() {
    let (a, _) = rust(json!({}));
    let old = a.server.join("install/server/paperboard");
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join("player.identities.5.db"), "old").unwrap();
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "install-software", json!({})).await.unwrap();
    assert_eq!(read(app, "update").await, json!({"installed": "27", "latest": "27", "available": false}));
    let _told = answers(&a.server);
    run(app, "start-server", json!({})).await.unwrap();
    let wipe = |blueprints: bool| json!({ "blueprints": blueprints });
    run(app, "wipe-map", wipe(false)).await.unwrap_err();
    run(app, "stop-server", json!({})).await.unwrap();
    let own = a.server.join("server/paperboard");
    assert_eq!(fs::read_to_string(own.join("player.identities.5.db")).unwrap(), "old");
    assert_eq!(fs::read_to_string(own.join(format!("{MAP}.266.sav"))).unwrap(), "world\n");

    run(app, "wipe-map", wipe(false)).await.unwrap();
    assert_eq!(names(own.clone()), ["cfg", "player.blueprints.5.db", "player.identities.5.db"]);
    let seed = read(app, "options.seed").await;
    assert_ne!(seed, json!(77));
    let trash = names(a.server.clone()).into_iter().find(|own| own.starts_with(".trash-")).unwrap();
    let gone = a.server.join(trash).join("server/paperboard");
    assert_eq!(names(gone.clone()), [format!("{MAP}.266.map"), format!("{MAP}.266.sav")]);
    assert_eq!(fs::read_to_string(gone.join(format!("{MAP}.266.sav"))).unwrap(), "world\n");

    run(app, "wipe-map", wipe(true)).await.unwrap();
    assert_eq!(names(own), ["cfg", "player.identities.5.db"]);
}
