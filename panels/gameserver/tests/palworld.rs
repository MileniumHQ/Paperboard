//! A server of Palworld: its program is a stand-in, and so is the API that it listens on, which is here.
#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod common;

use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{Engine, prelude::BASE64_STANDARD};
use common::*;
use serde_json::{Value, json};
use testkit::Window;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::sleep,
};

const PROGRAM: &str = "Pal/Binaries/Linux/PalServer-Linux-Shipping";
const INI: &str = "saved/Config/LinuxServer/PalWorldSettings.ini";
const EVE: &str = "steam_76561198000000001";

/// It keeps the settings it read, as it writes them back when it ends.
const PALWORLD: &str = r##"#!/bin/bash
own=Pal/Saved/Config/LinuxServer
printf '%s\n' "$@" > args
cp $own/PalWorldSettings.ini read.ini
echo "DedicatedServerName=ABC123" > $own/GameUserSettings.ini
echo "Game version is v1.1.1.106792"
mv read.ini up
while [ ! -f end ]; do
    [ -f say ] && { mv say said; cat said; }
    sleep 0.05
done
cp up $own/PalWorldSettings.ini
rm end up
"##;

const DEFAULTS: &str = "[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(Difficulty=None,ExpRate=1.000000,ServerPlayerMaxNum=32,\
    ServerName=\"Default Palworld Server\",ServerDescription=\"\",AdminPassword=\"\",ServerPassword=\"\",RCONEnabled=False,RESTAPIEnabled=False,\
    RESTAPIPort=8212,LogFormatType=Text)\n";

const FILES: &[(&str, &str)] = &[(PROGRAM, PALWORLD), ("DefaultPalWorldSettings.ini", DEFAULTS)];

/// What one of its options is in this text.
fn option<'a>(ini: &'a str, key: &str) -> &'a str {
    let own = ini.split_once(&format!("{key}=")).unwrap().1;
    own.split([',', ')']).next().unwrap()
}

/// What it was told, each with what came with it.
type Told = Arc<Mutex<Vec<(String, Value)>>>;

/// Has the server that's started here answer, for as long as this test goes on.
fn answers(server: &Path) -> Told {
    let (install, told) = (server.join("install"), Told::default());
    let all = told.clone();
    tokio::spawn(async move {
        loop {
            while !install.join("up").exists() {
                sleep(Duration::from_millis(10)).await;
            }
            let ini = fs::read_to_string(install.join("up")).unwrap();
            assert_eq!(option(&ini, "RESTAPIEnabled"), "True");
            let who = BASE64_STANDARD.encode(format!("admin:{}", option(&ini, "AdminPassword").trim_matches('"')));
            let listener = TcpListener::bind(format!("127.0.0.1:{}", option(&ini, "RESTAPIPort"))).await.unwrap();
            loop {
                let (mut caller, _) = listener.accept().await.unwrap();
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    head.push(caller.read_u8().await.unwrap());
                }
                let head = String::from_utf8(head).unwrap();
                let of = |name: &str| head.lines().find_map(|own| own.split_once(": ").filter(|own| own.0.eq_ignore_ascii_case(name)).map(|own| own.1));
                let mut sent = vec![0; of("content-length").map_or(0, |own| own.parse().unwrap())];
                caller.read_exact(&mut sent).await.unwrap();
                let what = head.split(' ').nth(1).unwrap().strip_prefix("/v1/api/").unwrap().to_string();
                let mine = of("authorization") == Some(&format!("Basic {who}"));
                let answer = match what.as_str() {
                    "metrics" => json!({"maxplayernum": 32, "serverfps": 61, "serverfpsaverage": 58.6, "days": 3}).to_string(),
                    "players" => json!({"players": [{"name": "Eve", "userId": EVE, "accountName": "eve", "level": 7, "ping": 21.4}]}).to_string(),
                    _ => String::new(),
                };
                if head.starts_with("POST") {
                    all.lock().unwrap().push((what.clone(), serde_json::from_slice(&sent).unwrap()));
                }
                if what == "save" {
                    let world = install.join("Pal/Saved/SaveGames/0/ABC123");
                    fs::create_dir_all(&world).unwrap();
                    fs::write(world.join("Level.sav"), "x".repeat(all.lock().unwrap().len())).unwrap();
                }
                let status = if mine { "200 OK" } else { "401 Unauthorized" };
                let answer = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{answer}", answer.len());
                caller.write_all(answer.as_bytes()).await.unwrap();
                if what == "shutdown" {
                    break;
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

async fn until(app: &mut Window, value: &str, is: Value) {
    while read(app, value).await != is {
        sleep(Duration::from_millis(20)).await;
    }
}

fn secrets(host: &Host) -> String {
    fs::read_to_string(host.computer.dir.path().join("local/secrets.json")).unwrap()
}

#[tokio::test]
async fn its_password_is_only_in_its_settings_while_it_starts() {
    let [port, rest] = free_ports();
    let a = steam_host("palworld", 2_394_010, FILES, json!({"port": port, "restPort": rest}));
    let told = answers(&a.server);
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "start-server", json!({})).await.unwrap();
    // It listens for whoever has this, which nobody had set
    let install = a.server.join("install");
    let password = option(&fs::read_to_string(install.join("up")).unwrap(), "AdminPassword").trim_matches('"').to_string();
    assert!(password.len() >= 24 && secrets(&a).contains(&password));
    assert_eq!(fs::read_to_string(install.join("args")).unwrap(), format!("Pal\n-port={port}\n"));
    let ini = || fs::read_to_string(a.server.join(INI)).unwrap();
    assert_eq!((option(&ini(), "AdminPassword"), option(&ini(), "RESTAPIPort")), ("\"\"", &*rest.to_string()));

    // What's set now is there once it wrote its own
    run(app, "say", json!({"message": "Hi, all"})).await.unwrap();
    run(app, "back-up", json!({})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    assert_eq!(option(&ini(), "AdminPassword"), "\"\"");
    let asked: Vec<String> = told.lock().unwrap().iter().map(|own| own.0.clone()).collect();
    assert_eq!(asked, ["announce", "save", "shutdown"]);
    assert_eq!(told.lock().unwrap()[0].1, json!({"message": "Hi, all"}));
    assert!(!read(app, "console-output").await.as_str().unwrap().contains(&password));
    assert!(!secrets(&a).contains("-running"));
    let backups = read(app, "backups").await;
    assert_eq!(backups.as_array().unwrap().len(), 1, "{backups}");
}

#[tokio::test]
async fn players_are_banned_by_their_account_and_only_by_a_server_that_runs() {
    let [port, rest] = free_ports();
    let a = steam_host("palworld", 2_394_010, FILES, json!({"port": port, "restPort": rest}));
    let told = answers(&a.server);
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "start-server", json!({})).await.unwrap();
    until(app, "servers.players", json!(["Eve"])).await;
    assert_eq!((read(app, "figures.server-fps").await, read(app, "figures.in-game-days").await), (json!(58.6), json!(3)));
    let who = |name: &str| json!({ "player": name });
    let why = run(app, "ban-player", who("Mallory")).await.unwrap_err();
    assert!(why.contains("Mallory"), "{why}");
    run(app, "ban-player", who("Eve")).await.unwrap();
    assert_eq!(told.lock().unwrap().last().unwrap(), &("ban".to_string(), json!({ "userid": EVE })));
    run(app, "stop-server", json!({})).await.unwrap();

    // Each line has something that only the server can make
    fs::create_dir_all(a.server.join("saved/SaveGames")).unwrap();
    fs::write(a.server.join("saved/SaveGames/banlist.txt"), format!("{EVE},0123\n")).unwrap();
    until(app, "players.banned", json!(["Eve"])).await;
    run(app, "unban-player", who("Eve")).await.unwrap_err();
    assert_eq!(read(app, "players.banned").await, json!(["Eve"]));
    assert!(app.read("figures", of("one", json!({}))).await.is_err());
}

#[tokio::test]
async fn an_update_keeps_the_worlds_and_the_settings() {
    let a = steam_host("palworld", 2_394_010, FILES, json!({}));
    fs::create_dir_all(a.server.join("install/Pal/Saved/SaveGames/0/OLD")).unwrap();
    fs::write(a.server.join("install/Pal/Saved/SaveGames/0/OLD/Level.sav"), "old").unwrap();
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "install-software", json!({})).await.unwrap();
    assert_eq!(read(app, "update").await, json!({"installed": "27", "latest": "27", "available": false}));
    let _told = answers(&a.server);
    run(app, "start-server", json!({})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    assert_eq!(fs::read_to_string(a.server.join("saved/SaveGames/0/OLD/Level.sav")).unwrap(), "old");
}
