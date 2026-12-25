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

/// Answers as a Source server does, and prints whatever is put in `say` beside it. It's in the folder `install`.
const SRCDS: &str = r##"#!/bin/bash
cd "${0%/install/*}/install"
game=$2
printf '%s\n' "$@" > args
echo "$LD_LIBRARY_PATH $HOME" > env
while [ $# -gt 0 ]; do case "$1" in +map) map=$2 ;; esac; shift; done
log() { echo "L 12/24/2026 - 20:12:14: $*"; echo "L 12/24/2026 - 20:12:14: $*" >> $game/$file; }
count=0
begin() {
    file=logs/L-2026-12-24-$count.log; count=$((count + 1))
    echo "Server logging data to file $file"
    log "Log file started (file \"$file\") (game \"$game\")"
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
        sm)
            case "$2" in
                "plugins load broken.smx") echo "[SM] Plugin broken.smx failed to load: Native \"Nope\" was not found." ;;
                "plugins load "*) echo "[SM] Loaded plugin ${2##* } successfully." ;;
                *) echo "$1 $2" >> ran ;;
            esac ;;
        kickid) log "\"Bot01<${2%% *}><BOT><>\" disconnected (reason \"${2#* }\")" ;;
        quit) log "server_message: \"quit\""; exit 0 ;;
        status)
            echo "hostname: Test"; echo "version : 2026.04.29/24 10261 secure"; echo "udp/ip  : 0.0.0.0:1"; echo "map     : $map at: 0 x, 0 y, 0 z"
            echo "uptime  : 1s map, 4s server"; echo "players : 0 humans, 0 bots (16 max)"; echo ""
            echo "# userid name                uniqueid            connected ping loss state  adr"; touch asked ;;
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
    # What's there of a line when the time is over is the beginning of it
    if IFS= read -r -t 0.05 more; then line=$begun$more; begun=; run "${line%% *}" "${line#* }"; else begun+=$more; fi
done
"##;

/// Answers as Counter-Strike 2 does, whose engine is another one.
const CS2: &str = r##"#!/bin/bash
cd "${0%/install/*}/install"
printf '%s\n' "$@" > args
cfg=game/csgo/cfg
cp $cfg/paperboard_secrets.cfg secrets
while [ $# -gt 0 ]; do case "$1" in +map) map=$2 ;; esac; shift; done
log() { echo "L 12/24/2026 - 20:12:14: $*"; }
echo "Host activate: Idle (console)"
echo "Host activate: Loading ($map)"
while :; do
    if [ -f say ]; then mv say said; while read -r line; do log "$line"; done < said; fi
    # What's there of a line when the time is over is the beginning of it
    if ! IFS= read -r -t 0.05 more; then begun+=$more; else
        line=$begun$more; begun=
        echo "$line" >> ran
        case "$line" in
            "changelevel "*) map=${line#* }; log "\"sv_password\" = \"let me in\""; echo "Host activate: Changelevel ($map)" ;;
            "kickid 3 "*) log "\"Rude<3><[U:1:9]><>\" disconnected (reason \"NETWORK_DISCONNECT_KICKED\")" ;;
            quit) echo "HostStateRequest::Start(HSR_QUIT)"; exit 0 ;;
            status)
                echo "Server:  Running [0.0.0.0:1]"; echo "----- Status -----"; echo "version  : 1.42.0.2/14202 10955 secure  public"
                echo "---------players--------"; echo "  id     time ping loss      state   rate adr name"; echo "#end"; touch asked ;;
        esac
    fi
done
"##;

fn put_cs2(folder: &Path) {
    put_program(&folder.join("game/bin/linuxsteamrt64/cs2"), CS2);
    for own in ["cfg/server_default.cfg", "maps/de_dust2.vpk", "maps/de_dust2_vanity.vpk", "maps/de_inferno.vpk"] {
        put_program(&folder.join("game/csgo").join(own), "");
    }
}

fn put_gmod(folder: &Path) {
    put_program(&folder.join("bin/linux64/srcds"), SRCDS);
    for own in ["maps", "gamemodes/sandbox", "cfg", "addons", "data"] {
        fs::create_dir_all(folder.join("garrysmod").join(own)).unwrap();
    }
    for own in ["maps/gm_construct.bsp", "maps/gm_flatgrass.bsp", "addons/came_with_it"] {
        fs::write(folder.join("garrysmod").join(own), "").unwrap();
    }
}

fn put_tf2(folder: &Path) {
    put_program(&folder.join("srcds_linux64"), SRCDS);
    // What it needs is asked of each of these
    put_program(&folder.join("bin/linux64/engine_srv.so"), "");
    for own in ["maps", "cfg", "addons"] {
        fs::create_dir_all(folder.join("tf").join(own)).unwrap();
    }
    for own in ["ctf_2fort", "pl_badwater", "pl_upward"] {
        fs::write(folder.join(format!("tf/maps/{own}.bsp")), "").unwrap();
    }
    fs::write(folder.join("tf/cfg/mapcycle_default.txt"), "// Valve's\nctf_2fort\npl_upward\n").unwrap();
}

/// A server as v0.5 left it, with these settings.
fn source(game: &str, app: u32, put: fn(&Path), settings: Value) -> Host {
    let host = host("a");
    let home = host.computer.dir.path();
    fs::remove_dir_all(&host.server).unwrap();
    let install = host.server.join("install");
    put(&install);
    fs::create_dir_all(install.join("steamapps")).unwrap();
    fs::write(install.join(format!("steamapps/appmanifest_{app}.acf")), "\"AppState\"\n{\n\"StateFlags\" \"4\"\n\"buildid\" \"26\"\n}\n").unwrap();
    put_steam(home, "27");
    put(&home.join(format!("packages/steamcmd/bin/{app}")));
    let mut own = json!({"configured": true, "build": "26", "port": host.port, "automation": {"autoUpdate": false}});
    own.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    let file = home.join("configs").join(format!("{ID}.json"));
    let mut all: Value = store::load(&file).unwrap().unwrap();
    (all["servers"][0]["game"], all["servers"][0]["settings"]) = (game.into(), own);
    store::save(&file, &all).unwrap();
    host
}

fn garrys_mod(settings: Value) -> Host {
    let host = source("garrys-mod", 4020, put_gmod, settings);
    let players = json!([{"steamId": "STEAM_0:1:7", "name": "Ash", "lastSeen": 5, "kills": 2, "deaths": 1, "assists": 0, "dominations": 0, "playtime": 60_000, "later": true}]);
    fs::write(host.server.join("players.json"), players.to_string()).unwrap();
    fs::write(host.server.join("bans.json"), json!([{"steamId": "STEAM_0:0:9", "name": "Rude", "at": 1}]).to_string()).unwrap();
    host
}

fn tf2(settings: Value) -> Host {
    source("team-fortress-2", 232_250, put_tf2, settings)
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

/// Has the server write these into its log, once it was asked who's on as it was ready. It says that nobody is,
/// which mustn't come after someone joined.
async fn say(install: &Path, lines: &[&str]) {
    while !install.join("asked").exists() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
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
    )
    .await;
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

#[tokio::test]
async fn a_server_plays_the_maps_that_are_chosen_for_it() {
    let shared = json!([{"id": "454118349", "title": "Glassworks", "tags": ["Control Point"], "subscribers": 5, "updated": 1}]);
    let a = tf2(json!({"mapCycle": ["pl_upward", "workshop/454118349"], "workshopMaps": shared, "tf_bot_quota": 4}));
    let (install, cfg) = (a.server.join("install"), a.server.join("install/tf/cfg"));
    let mut app = a.computer.window().await;
    let app = &mut app;
    let set = |maps: &[&str]| json!({ "maps": maps });
    assert_eq!(read(app, "map-rotation").await, json!(["pl_upward", "workshop/454118349"]));
    run(app, "start-server", json!({})).await.unwrap();

    let wanted = format!("-game tf -console -ip 0.0.0.0 -port {} -nohltv +maxplayers 24 +sv_lan 0 +exec paperboard_secrets.cfg +map ctf_2fort", a.port);
    assert_eq!(text(install.join("args")).lines().collect::<Vec<_>>().join(" "), wanted);
    // Without this it isn't safe from cheaters
    assert!(a.server.join("profile/.steam/sdk64/steamclient.so").is_file());
    let settings = text(cfg.join("server.cfg"));
    assert!(settings.contains("mapcyclefile paperboard_mapcycle.txt\n") && settings.contains("tf_bot_quota 4\n"), "{settings}");
    let cycle = |text: String| text.lines().skip(1).map(String::from).collect::<Vec<_>>();
    assert_eq!(cycle(text(cfg.join("paperboard_mapcycle.txt"))), ["pl_upward", "workshop/454118349"]);

    let why = run(app, "remove-workshop-map", json!({"map": "workshop/454118349"})).await.unwrap_err();
    assert!(why.contains("rotation"), "{why}");
    assert!(run(app, "set-map-rotation", set(&["pl_upward", "pl_nowhere"])).await.is_err());
    assert!(run(app, "set-map-rotation", set(&[])).await.is_err());
    run(app, "set-map-rotation", set(&["pl_badwater", "ctf_2fort"])).await.unwrap();
    assert_eq!(cycle(text(cfg.join("paperboard_mapcycle.txt"))), ["pl_badwater", "ctf_2fort"]);
    run(app, "remove-workshop-map", json!({"map": "workshop/454118349"})).await.unwrap();
    assert_eq!(read(app, "workshop-maps").await, json!([]));

    run(app, "reset-map-rotation", json!({})).await.unwrap();
    assert_eq!(read(app, "map-rotation").await, json!(["ctf_2fort", "pl_upward"]));
    assert!(!cfg.join("paperboard_mapcycle.txt").exists() && !text(cfg.join("server.cfg")).contains("mapcyclefile"));
    run(app, "stop-server", json!({})).await.unwrap();
    let ran = text(install.join("ran"));
    let ran: Vec<_> = ran.lines().filter(|own| own.starts_with("mapcyclefile")).collect();
    // It reads the same file again by itself
    assert_eq!(ran, ["mapcyclefile mapcycle.txt"]);

    // What its owner wrote has the last word, so nothing here would change it
    fs::write(a.server.join("server.cfg"), "mapcyclefile mine.txt\n").unwrap();
    let why = run(app, "set-map-rotation", set(&["pl_badwater"])).await.unwrap_err();
    assert!(why.contains("mine.txt"), "{why}");
}

#[tokio::test]
async fn sourcemod_keeps_what_someone_did_with_it() {
    let a = tf2(json!({}));
    let packages = a.computer.dir.path().join("packages");
    let (first, second) = (packages.join("metamod-source/bin/addons"), packages.join("sourcemod/bin"));
    for own in [
        first.join("metamod_x64.vdf"),
        first.join("metamod.vdf"),
        second.join("addons/sourcemod/bin/sourcemod.so"),
        second.join("addons/sourcemod/plugins/funvotes.smx"),
        second.join("addons/sourcemod/plugins/disabled/mapchooser.smx"),
        second.join("addons/sourcemod/configs/admins_simple.ini"),
        second.join("cfg/sourcemod/sourcemod.cfg"),
    ] {
        put_program(&own, "theirs");
    }
    let (install, admins) = (a.server.join("install"), a.server.join("addons/sourcemod/configs/admins_simple.ini"));
    put_program(&admins, "// Mine\n\"[U:1:9]\" \"bce\"\n");
    put_program(&a.server.join("cfg/sourcemod/sourcemod.cfg"), "mine");
    let mut app = a.computer.window().await;
    let app = &mut app;
    let turn = |plugin: &str, on: bool| json!({ "plugin": plugin, "on": on });

    // Off, it has the game load nothing
    run(app, "start-server", json!({})).await.unwrap();
    assert!(!install.join("tf/addons").is_symlink());
    run(app, "stop-server", json!({})).await.unwrap();
    run(app, "set-sourcemod", json!({"on": true})).await.unwrap();
    assert_eq!((text(admins.clone()), text(a.server.join("cfg/sourcemod/sourcemod.cfg"))), ("// Mine\n\"[U:1:9]\" \"bce\"\n".into(), "mine".into()));
    // It would try this one too, and fail
    assert!(!a.server.join("addons/metamod.vdf").exists());
    assert_eq!(read(app, "plugins").await, json!(["funvotes.smx", "mapchooser.smx"]));
    fs::write(a.server.join("addons/sourcemod/plugins/broken.smx"), "FFPS").unwrap();
    run(app, "set-plugin", turn("broken.smx", false)).await.unwrap();

    run(app, "start-server", json!({})).await.unwrap();
    assert!(install.join("tf/addons/metamod_x64.vdf").is_file() && install.join("tf/cfg/sourcemod/sourcemod.cfg").is_file());
    run(app, "set-plugin", turn("funvotes.smx", false)).await.unwrap();
    run(app, "set-plugin", turn("mapchooser.smx", true)).await.unwrap();
    let plugins = a.server.join("addons/sourcemod/plugins");
    assert!(plugins.join("disabled/funvotes.smx").is_file() && plugins.join("mapchooser.smx").is_file());
    let why = run(app, "set-plugin", turn("broken.smx", true)).await.unwrap_err();
    assert!(why.contains("Native \"Nope\" was not found."), "{why}");
    for own in ["funvotes.smx", "../../../../players.json"] {
        assert!(run(app, "remove-plugin", json!({ "plugin": own })).await.is_err(), "{own}");
    }
    run(app, "remove-plugin", json!({"plugin": "broken.smx"})).await.unwrap();
    assert_eq!(read(app, "plugins").await, json!(["funvotes.smx", "mapchooser.smx"]));

    run(app, "make-admin", json!({"player": "[U:1:15]"})).await.unwrap();
    assert_eq!(read(app, "admins").await, json!(["[U:1:15]"]));
    assert_eq!(text(admins.clone()), "// Mine\n\"[U:1:9]\" \"bce\"\n\"[U:1:15]\" \"99:z\"\n");
    assert!(run(app, "make-admin", json!({"player": "[U:1:1]\" \"z"})).await.is_err());

    run(app, "set-sourcemod", json!({"on": false})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    let ran = text(install.join("ran"));
    assert!(ran.contains("sm plugins unload funvotes.smx\n") && ran.contains("sm_reloadadmins"), "{ran}");
    run(app, "update-server", json!({})).await.unwrap();
    run(app, "start-server", json!({})).await.unwrap();
    run(app, "stop-server", json!({})).await.unwrap();
    assert!(!install.join("tf/addons").is_symlink() && !install.join("tf/cfg/sourcemod").is_symlink());
    assert!(plugins.join("mapchooser.smx").is_file() && text(admins).contains("[U:1:15]"));
}

#[tokio::test]
async fn counter_strike_2_is_set_and_told_its_own_way() {
    let a = source("counter-strike-2", 730, put_cs2, json!({"maxplayers": 12, "gamemode": "wingman", "bot_quota": 2}));
    fs::write(a.server.join("server.cfg"), "sv_gravity 300\n").unwrap();
    fs::write(a.server.join("bans.json"), json!([{"steamId": "[U:1:9]", "name": "Rude", "at": 1}]).to_string()).unwrap();
    let (install, cfg) = (a.server.join("install"), a.server.join("install/game/csgo/cfg"));
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "set-option", json!({"option": "password", "value": "let me in"})).await.unwrap();
    run(app, "set-option", json!({"option": "token", "value": "ABCDEF0123"})).await.unwrap();
    run(app, "start-server", json!({})).await.unwrap();

    let wanted = format!(
        "-dedicated -console -ip 0.0.0.0 -port {} -maxplayers 12 +sv_lan 0 +exec paperboard_secrets.cfg +game_type 0 +game_mode 2 +map de_dust2",
        a.port
    );
    assert_eq!(text(install.join("args")).lines().collect::<Vec<_>>().join(" "), wanted);
    assert_eq!(text(install.join("secrets")), "sv_password \"let me in\"\nsv_setsteamaccount \"ABCDEF0123\"\n");
    assert!(!cfg.join("paperboard_secrets.cfg").exists());
    assert!(a.server.join("profile/.steam/sdk64/steamclient.so").is_file());
    // What's in the first is undone by the settings of how it's played, which run after it
    assert!(!text(cfg.join("server.cfg")).contains("bot_quota"));
    let settings = text(cfg.join("gamemode_competitive2v2_server.cfg"));
    assert!(settings.contains("bot_quota 2\n") && settings.ends_with("exec paperboard_user.cfg\n") && !settings.contains("let me in"), "{settings}");
    assert_eq!(text(cfg.join("paperboard_user.cfg")), "sv_gravity 300\n");

    // It keeps no bans of its own, so they're sent away as they join
    say(&install, &["\"Ash<2><[U:1:7]><>\" connected, address \"192.0.2.1:27005\"", "\"Rude<3><[U:1:9]><>\" connected, address \"192.0.2.2:27005\""]).await;
    while !read(app, "console-output").await.as_str().unwrap().contains("Rude is banned and was put out as they joined.") {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    reads(app, "online-players", json!(["Ash"])).await;
    run(app, "ban-player", json!({"player": "Ash"})).await.unwrap();
    assert!(run(app, "change-map", json!({"map": "de_dust2_vanity"})).await.is_err());
    run(app, "change-map", json!({"map": "de_inferno"})).await.unwrap();
    reads(app, "current-map", json!("de_inferno")).await;
    run(app, "stop-server", json!({})).await.unwrap();
    let ran = text(install.join("ran"));
    let kicks: Vec<_> = ran.lines().filter(|own| own.starts_with("kickid") || own.contains("banid")).collect();
    assert_eq!(kicks, ["kickid 3 Banned from this server", "kickid 2 Banned from this server"]);
    assert!(!read(app, "console-output").await.to_string().contains("let me in"));
}
