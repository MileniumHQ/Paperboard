//! Servers of Source games, run by a stand-in for their program, and got from a stand-in for Steam.
#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod common;

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use common::*;
use paper::store;
use serde_json::{Value, json};
use testkit::Window;

/// Answers as Garry's Mod does, and prints whatever is put in `say` beside it.
const SRCDS: &str = r##"#!/bin/bash
cd "$(dirname "$0")/../.."
game=garrysmod
printf '%s\n' "$@" > args
echo "$LD_LIBRARY_PATH $HOME" > env
while [ $# -gt 0 ]; do case "$1" in +map) map=$2 ;; esac; shift; done
log() { echo "L 12/24/2026 - 20:12:14: $*"; echo "L 12/24/2026 - 20:12:14: $*" >> $game/$file; }
count=0
begin() {
    file=logs/L-2026-12-24-$count.log; count=$((count + 1))
    echo "Server logging data to file $file"
    log "Log file started (file \"$file\") (game \"garrysmod\")"
    log "Loading map \"$map\""
    log "\"sv_password\" = \"$password\""
    log "server cvars end"
    log "Started map \"$map\" (CRC \"5\")"
}
run() {
    case "$1" in
        sv_password) password=$(sed 's/^[^"]*"\(.*\)"$/\1/' <<< "$2") ;;
        exec) echo "execing $2"; while read -r word rest; do run "$word" "$rest"; done < $game/cfg/$2 ;;
        say) echo "Console: $2"; log "\"Console<0><Console><Console>\" say \"$2\"" ;;
        removeid) echo "removeid:  filter removed for $2" ;;
        changelevel) map=$2; log "Log file closed."; begin ;;
        kickid) log "\"Bot01<${2%% *}><BOT><>\" disconnected (reason \"${2#* }\")" ;;
        quit) log "server_message: \"quit\""; exit 0 ;;
        status)
            echo "hostname: Test"; echo "version : 2026.04.29/24 10261 secure"; echo "udp/ip  : 0.0.0.0:1"; echo "map     : $map at: 0 x, 0 y, 0 z"
            echo "uptime  : 1s map, 4s server"; echo "players : 0 humans, 0 bots (16 max)"; echo ""
            echo "# userid name                uniqueid            connected ping loss state  adr" ;;
        "") ;;
        *) echo "$1 $2" >> ran ;;
    esac
}
cp $game/cfg/paperboard_secrets.cfg secrets
run exec paperboard_secrets.cfg
begin
echo "VAC secure mode is activated."
while :; do
    if [ -f say ]; then mv say said; while read -r line; do log "$line"; done < said; fi
    if IFS= read -r -t 0.05 line; then run "${line%% *}" "${line#* }"; fi
done
"##;

const GMOD: &str = "bin/linux64/srcds";

fn install_into(folder: &Path) {
    put_program(&folder.join(GMOD), SRCDS);
    for own in ["maps", "gamemodes/sandbox", "cfg", "addons", "data"] {
        fs::create_dir_all(folder.join("garrysmod").join(own)).unwrap();
    }
    for own in ["maps/gm_construct.bsp", "maps/gm_flatgrass.bsp", "addons/came_with_it"] {
        fs::write(folder.join("garrysmod").join(own), "").unwrap();
    }
}

/// A Garry's Mod server as v0.5 left it, with these settings.
fn garrys_mod(settings: Value) -> Host {
    let host = host("a");
    let home = host.computer.dir.path();
    fs::remove_dir_all(&host.server).unwrap();
    let install = host.server.join("install");
    install_into(&install);
    fs::create_dir_all(install.join("steamapps")).unwrap();
    fs::write(install.join("steamapps/appmanifest_4020.acf"), "\"AppState\"\n{\n\"StateFlags\" \"4\"\n\"buildid\" \"26\"\n}\n").unwrap();
    put_steam(home, "27");
    install_into(&home.join("packages/steamcmd/bin/4020"));
    let players = json!([{"steamId": "STEAM_0:1:7", "name": "Ash", "lastSeen": 5, "kills": 2, "deaths": 1, "assists": 0, "dominations": 0, "playtime": 60_000, "later": true}]);
    fs::write(host.server.join("players.json"), players.to_string()).unwrap();
    fs::write(host.server.join("bans.json"), json!([{"steamId": "STEAM_0:0:9", "name": "Rude", "at": 1}]).to_string()).unwrap();
    let file = home.join("configs").join(format!("{ID}.json"));
    let mut all: Value = store::load(&file).unwrap().unwrap();
    let mut own = json!({"configured": true, "build": "26", "port": host.port, "automation": {"autoUpdate": false}});
    own.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    (all["servers"][0]["game"], all["servers"][0]["settings"]) = ("garrys-mod".into(), own);
    store::save(&file, &all).unwrap();
    host
}

async fn run(app: &mut Window, command: &str, inputs: Value) -> Result<Value, String> {
    app.run(&format!("one/command.{command}"), inputs).await
}

async fn read(app: &mut Window, value: &str) -> Value {
    app.read(&format!("one/value.{value}"), json!({})).await.unwrap()
}

async fn reads(app: &mut Window, value: &str, wanted: Value) {
    let mut own = Value::Null;
    for _ in 0..500 {
        own = read(app, value).await;
        if own == wanted {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{value} is {own}, not {wanted}");
}

/// Has the server write these into its log.
fn say(install: &Path, lines: &[&str]) {
    fs::write(install.join("next"), lines.join("\n") + "\n").unwrap();
    fs::rename(install.join("next"), install.join("say")).unwrap();
}

fn text(path: PathBuf) -> String {
    fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

#[tokio::test]
async fn a_server_starts_as_it_is_set_and_its_password_stays_nowhere() {
    let a = garrys_mod(json!({"hostname": "Home of \u{e6}sir", "maxplayers": 24, "sbox_godmode": true}));
    fs::write(a.server.join("server.cfg"), "sv_gravity 300\n").unwrap();
    let (install, game) = (a.server.join("install"), a.server.join("install/garrysmod"));
    let mut app = a.computer.window().await;
    let app = &mut app;
    for (option, value) in [("password", "let me in"), ("rconPassword", "from afar")] {
        run(app, "set-option", json!({"option": option, "value": value})).await.unwrap();
    }
    assert!(run(app, "set-option", json!({"option": "password", "value": "a\"; quit"})).await.is_err());
    run(app, "start-server", json!({})).await.unwrap();

    let wanted = format!(
        "-game garrysmod -console -ip 0.0.0.0 -port {} -nohltv +maxplayers 24 +sv_lan 0 +exec paperboard_secrets.cfg +gamemode sandbox +map gm_construct",
        a.port
    );
    assert_eq!(text(install.join("args")).lines().collect::<Vec<_>>().join(" "), wanted);
    let libraries = ["bin/linux64", "linux64", ""].map(|own| install.join(own).display().to_string()).join(":");
    assert_eq!(text(install.join("env")).trim(), format!("{libraries} {}", a.server.join("profile").display()));
    assert_eq!(text(install.join("secrets")), "sv_password \"let me in\"\nrcon_password \"from afar\"\n");
    let settings = text(game.join("cfg/server.cfg"));
    assert!(settings.contains("hostname \"Home of \u{e6}sir\"\n") && settings.contains("sbox_godmode 1\n"), "{settings}");
    assert!(!settings.contains("let me in") && !settings.contains("from afar"), "{settings}");
    assert_eq!(text(game.join("cfg/paperboard_user.cfg")), "sv_gravity 300\n");

    // It writes down what it's set to at each map
    run(app, "change-map", json!({"map": "gm_flatgrass"})).await.unwrap();
    reads(app, "current-map", json!("gm_flatgrass")).await;
    run(app, "say", json!({"message": "Hall\u{f6}chen"})).await.unwrap();
    while !read(app, "console-output").await.as_str().unwrap().contains("Console: Hall\u{f6}chen") {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(run(app, "change-map", json!({"map": "gm_flatgrass; quit"})).await.is_err());
    // What a line has after it ends would be another command
    run(app, "run-command", json!({"command": "one\ntwo"})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    assert_eq!(text(install.join("ran")).lines().filter(|own| own.starts_with("one") || own.starts_with("two")).collect::<Vec<_>>(), ["one two"]);
    let printed = read(app, "console-output").await.to_string();
    assert!(!printed.contains("let me in") && !printed.contains("from afar"), "{printed}");
    let mut left: Vec<String> = fs::read_dir(game.join("cfg")).unwrap().map(|own| own.unwrap().file_name().into_string().unwrap()).collect();
    left.sort();
    assert_eq!(left, ["banned_user.cfg", "paperboard_user.cfg", "server.cfg"]);
    // Its log is kept, without that
    let logs = ["0", "1"].map(|own| text(a.server.join(format!("logs/L-2026-12-24-{own}.log"))));
    assert!(logs.iter().all(|own| own.contains("\"sv_password\" = \"*********\"")), "{logs:?}");
    // The next one starts there
    assert_eq!(app.read("one/value.option", json!({"option": "map"})).await.unwrap(), json!("gm_flatgrass"));
}

#[tokio::test]
async fn players_and_bans_are_kept_as_v0_5_did() {
    let a = garrys_mod(json!({}));
    let install = a.server.join("install");
    let mut app = a.computer.window().await;
    let app = &mut app;
    let who = |name: &str| json!({ "player": name });
    assert_eq!(read(app, "banned-players").await, json!(["Rude"]));
    run(app, "start-server", json!({})).await.unwrap();
    assert_eq!(text(install.join("garrysmod/cfg/banned_user.cfg")), "banid 0 STEAM_0:0:9\n");

    say(
        &install,
        &[
            "\"Ash<2><STEAM_0:1:7><>\" connected, address \"192.0.2.1:27005\"",
            "\"Bot01<3><BOT><>\" connected, address \"none\"",
            // Someone may call themselves anything
            "\"x<9> \"y\" <b><4><STEAM_0:1:8><>\" connected, address \"192.0.2.2:27005\"",
            "\"Ash<2><STEAM_0:1:7><>\" killed \"Bot01<3><BOT><>\" with \"crowbar\"",
        ],
    );
    reads(app, "online-players", json!(["Ash", "x<9> \"y\" <b>"])).await;
    reads(app, "bots", json!(1)).await;
    run(app, "kick-player", who("Bot01")).await.unwrap();
    reads(app, "bots", json!(0)).await;

    run(app, "ban-player", who("Ash")).await.unwrap();
    run(app, "unban-player", who("Rude")).await.unwrap();
    assert_eq!(read(app, "banned-players").await, json!(["Ash"]));
    assert_eq!(text(install.join("garrysmod/cfg/banned_user.cfg")), "banid 0 STEAM_0:1:7\n");
    let bans: Value = serde_json::from_str(&text(a.server.join("bans.json"))).unwrap();
    assert_eq!((&bans[0]["steamId"], &bans[0]["name"], bans.as_array().unwrap().len()), (&json!("STEAM_0:1:7"), &json!("Ash"), 1));
    run(app, "stop-server", json!({})).await.unwrap();
    // It has been told at once, too
    assert_eq!(text(install.join("ran")), "banid 0 STEAM_0:1:7 kick\n");
    let players: Value = serde_json::from_str(&text(a.server.join("players.json"))).unwrap();
    let ash = players.as_array().unwrap().iter().find(|own| own["steamId"] == "STEAM_0:1:7").unwrap();
    assert_eq!((&ash["kills"], &ash["deaths"], &ash["later"]), (&json!(3), &json!(1), &json!(true)));
    assert_eq!(players.as_array().unwrap().len(), 2, "{players}");
}

#[tokio::test]
async fn an_update_keeps_what_is_the_owners() {
    let a = garrys_mod(json!({}));
    let game = a.server.join("install/garrysmod");
    fs::write(game.join("data/theirs"), "theirs").unwrap();
    fs::write(game.join("sv.db"), "all they have").unwrap();
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "start-server", json!({})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    run(app, "update-server", json!({})).await.unwrap();
    assert_eq!(read(app, "update").await, json!({"installed": "27", "latest": "27", "available": false}));
    run(app, "start-server", json!({})).await.unwrap();
    // A copy of what's written meanwhile would be half of it, so the backup says what it has
    let backup = run(app, "back-up", json!({})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    for own in [a.server.clone(), game.clone()] {
        assert_eq!((text(own.join("data/theirs")), text(own.join("sv.db"))), ("theirs".into(), "all they have".into()));
        assert!(own.join("addons/came_with_it").exists());
    }
    fs::write(a.server.join("sv.db"), "broken").unwrap();
    run(app, "restore-backup", json!({ "backup": backup })).await.unwrap();
    assert_eq!(text(game.join("sv.db")), "all they have");

    // A new one comes from Steam alone
    let new = app.run("command.create-server", json!({"game": "garrys-mod", "name": "New"})).await.unwrap();
    let new = new.as_str().unwrap().to_string();
    app.run(&format!("{new}/command.update-server"), json!({})).await.unwrap();
    app.run(&format!("{new}/command.start-server"), json!({})).await.unwrap();
    app.run(&format!("{new}/command.stop-server"), json!({})).await.unwrap();
}
