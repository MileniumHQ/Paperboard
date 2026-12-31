//! What the tests of servers share.
#![allow(dead_code, reason = "each of them uses some of it")]
pub mod made;

use std::{
    fs,
    io::{Cursor, Write},
    iter,
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
};

use paper::store;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use testkit::{Computer, Window, service};

pub const ID: &str = "dev.paperboard.gameserver";
pub const PROGRAM: &str = env!("CARGO_BIN_EXE_gameserver");
pub const FOLDER: &str = "servers-0123456789ab";

/// Says what a Paper server would, and does what it's told.
pub const JAVA: &str = r#"#!/bin/bash
say() { echo "[12:00:00 INFO]: $*"; }
echo "$@" >> args
echo $PPID > keeper
file=$(cat server.properties)
listed() { echo "[{\"uuid\": \"00000000-0000-4000-8000-00000000000${#1}\", \"name\": \"$1\", \"reason\": \"Rude\"}]"; }
say 'Done (0.1s)! For help, type "help"'
while read -r line; do
    case "$line" in
        list) say "There are 0 of a max of 20 players online:" ;;
        stop) say "Stopping server"; echo saved > world.dat; exit 0 ;;
        save-off) say "Automatic saving is now disabled" ;;
        "save-all flush") echo flushed >> world.dat; say "Saved the game" ;;
        save-on) echo later >> world.dat; say "Automatic saving is now enabled" ;;
        crash) exit 3 ;;
        *" joined the game") listed "${line%% *}" > usercache.json; say "$line" ;;
        # It writes all of the file, as it read it when it started
        "whitelist off") echo "$file" | sed s/white-list=true/white-list=false/ > server.properties; say "Whitelist is now turned off" ;;
        "whitelist add "*) name=${line##* }; listed "$name" > whitelist.json; say "Added $name to the whitelist" ;;
        # Floodgate has a command of its own, and writes the list a moment later
        "fwhitelist add \"Oak Leaf\"") sleep 0.5; echo '[{"uuid": "00000000-0000-0000-0009-01f74363c7c3", "name": ".Oak_Leaf"}]' > whitelist.json ;;
        "fwhitelist remove 00000000-0000-0000-0009-01f74363c7c3") echo '[]' > whitelist.json ;;
        "op "*) say "No player was found" ;;
        "ban "*) set -- $line; listed "$2" > banned-players.json; say "A plugin says that $2 is gone" ;;
        "kick "*) set -- $line; say "$2 left the game"; say "Kicked $2: Kicked by an operator" ;;
        "data get entity ash Health"*) say "Health on Ash after scale factor of 100.00 is 1350" ;;
        "data get entity Ash Pos") say "Ash has the following entity data: [12.5d, 64.0d, -3.25d]" ;;
        "data get entity Ash Dimension") say 'Ash has the following entity data: "minecraft:overworld"' ;;
        "gamerule "*) set -- $line; echo "$line" >> rules; say "Gamerule $2 is now set to: $3" ;;
        "execute in "*) echo "$line" >> rules ;;
        "say "*) say "[Not Secure] [Server] ${line#say }" ;;
        *) say "$line" ;;
    esac
done
"#;

/// Says what Pumpkin would.
pub const PUMPKIN: &str = r#"#!/bin/bash
say() { echo "12:00:00  INFO $*"; }
cp pumpkin.toml was.toml
say "Server is now running. Connect using port: Java Edition: 0.0.0.0:25565"
while read -r line; do
    case "$line" in
        list) echo "There are 1 of a max of 7 players online: Ash" ;;
        "say "*) say "<chat> Ash: ${line#say }" ;;
        stop) say "Stopping the server"; exit ;;
    esac
done
"#;

/// Does what Factorio's program would with what it's called with, in the folder with its data.
pub const FACTORIO: &str = r#"#!/bin/bash
say() { echo "   0.100 $*"; }
told() { echo "2026-01-02 03:04:05 [$1] $2"; }
[ "$1 $2" = "-c config.ini" ] || exit 9
echo "${@:3}" >> args
case "$3" in
    --create) [ "$6" = broken ] && { say "Error Main.cpp:1: Unknown preset broken"; exit 1; }; cp "$(dirname "$0")/map.zip" "$4"; exit ;;
    --sync-mods) exit ;;
esac
save=$4; admins=server-adminlist.json; bans=server-banlist.json; allowed=server-whitelist.json; who=(CamMatcha NineToFiver pxlkt)
echo $PPID > keeper
cp .server-settings.json was.json
echo '{"service-token": "secret", "last-played": {"host-settings": {"password-hash": "secret"}}}' > player-data.json
say "Info ServerMultiplayerManager.cpp:809: updateTick(0) changing state from(CreatingGame) to(InGame)"
while read -r command name why; do
    small=${name,,}
    case "$command" in
        "/players") echo "Online players (${#who[@]}):"; for own in "${who[@]}"; do echo "  $own (online)"; done ;;
        "/promote") echo "[\"$small\"]" > $admins; told PROMOTE "$name was promoted to admin by <server>." ;;
        "/demote") echo '[]' > $admins; told DEMOTE "$name was demoted from admin by <server>." ;;
        "/ban") echo "[{\"username\": \"$small\", \"reason\": \"$why\"}]" > $bans; told BAN "$name was banned by <server>. Reason: $why." ;;
        "/unban") echo '[]' > $bans; told UNBANNED "$name was unbanned by <server>." ;;
        "/kick") echo "Player $name doesn't exist." ;;
        "/server-save") say "Info AppManagerStates.cpp:1: Saving game"; cp "$(dirname "$0")/map.zip" "$save.new"; mv "$save.new" "$save"; say "Saving the map"; say "Info AppManagerStates.cpp:2131: Saving finished" ;;
        "/quit") say "Quitting: remote-quit."; exit ;;
        *) told CHAT "<server>: $command $name $why" ;;
    esac
done
"#;

/// Sets this up as a Factorio server, with these saves.
pub fn put_factorio(server: &Path, saves: &[&str]) {
    let program = server.join("install/factorio/bin/x64/factorio");
    fs::create_dir_all(program.parent().unwrap()).unwrap();
    fs::write(&program, FACTORIO).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(program.with_file_name("map.zip"), zipped(&[("Map/level.dat0", "map"), ("Map/level-init.dat", "")])).unwrap();
    store::save(&server.join("install/release.json"), &json!({"version": "2.1.25", "sha256": "", "source": ""})).unwrap();
    fs::create_dir_all(server.join("data/saves")).unwrap();
    for save in saves {
        fs::copy(program.with_file_name("map.zip"), server.join(format!("data/saves/{save}.zip"))).unwrap();
    }
}

/// What factorio.com has: this as the newest, where the program is only right once `right` says so.
pub async fn factorio_service(newest: &'static str, right: Arc<AtomicBool>) -> String {
    let mut all = tar::Builder::new(lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::with_preset(0)).unwrap());
    for (name, own) in [("factorio", FACTORIO.into()), ("map.zip", zipped(&[("Map/level.dat0", "map"), ("Map/level-init.dat", "")]))] {
        let mut head = tar::Header::new_gnu();
        head.set_size(own.len() as u64);
        head.set_mode(0o755);
        all.append_data(&mut head, format!("factorio/bin/x64/{name}"), &own[..]).unwrap();
    }
    let archive = all.into_inner().unwrap().finish().unwrap();
    let sums = format!("0123  factorio-headless_linux_1.0.0.tar.xz\n{}  factorio-headless_linux_{newest}.tar.xz\n", hex(&Sha256::digest(&archive)));
    service(move |_, path| match path {
        "/api/latest-releases" => Some(json!({"stable": {"headless": newest}}).to_string().into()),
        "/download/sha256sums/" => Some(sums.clone().into_bytes()),
        own if own == format!("/get-download/{newest}/headless/linux64") => {
            Some(if right.load(Ordering::Relaxed) { archive.clone() } else { b"not that".into() })
        }
        _ => None,
    })
    .await
}

pub fn hex(sum: &[u8]) -> String {
    sum.iter().map(|own| format!("{own:02x}")).collect()
}

/// Says what Valheim's would, and whatever is put in `say` beside it. It saves once it's told to end.
pub const VALHEIM: &str = r##"#!/bin/bash
say() { echo "01/02/2026 03:04:05: $*"; }
printf '%s\n' "$@" > args
echo "$LD_LIBRARY_PATH $SteamAppId $HOME" > env
echo $PPID > keeper
while [ $# -gt 0 ]; do
    case "$1" in -world) world=$2 ;; -savedir) save=$2 ;; -crossplay) crossplay=1 ;; esac
    shift
done
end() { say "World save (5/5) done. Total time [1.23]"; echo saved > "$save/worlds_local/$world/saved"; exit 0; }
trap end TERM INT
say "Valheim version: l-1.0.32 (network version 36)"
[ -n "$crossplay" ] && say 'Session "Home" registered with join code 335037'
say "Game server connected"
if [ ! -d "$save/worlds_local/$world" ]; then
    say "Loading: Generating locations"
    mkdir -p "$save/worlds_local/$world"
    say "Loading: Done. Total seconds sinze ZNet start: 1.2"
fi
[ -n "$crossplay" ] && say 'Session "Home" with join code 335037 and IP 203.0.113.7:2456 is active with 0 player(s)'
while :; do
    if [ -f say ]; then mv say said; while read -r line; do say "$line"; done < said; fi
    sleep 0.05
done
"##;

/// Has `newest` beside it as the newest build of any server, and what's in one in the folder that has the app's number.
const STEAMCMD: &str = r##"#!/bin/bash
newest=$(cat "$(dirname "$0")/newest")
while [ $# -gt 0 ]; do
    case "$1" in
        +force_install_dir) into=$2 ;;
        +app_info_print)
            echo "\"$2\""; echo "{ \"depots\" {"
            echo "\"1\" { \"config\" { \"oslist\" \"linux\" } \"manifests\" { \"public\" { \"size\" \"2187879577\" } } }"
            echo "\"branches\" { \"public\" { \"buildid\" \"$newest\" } \"x86-64\" { \"buildid\" \"$newest\" } }"; echo "} }" ;;
        +app_update)
            [ "$newest" = none ] && { echo "Error! App '$2' state is 0x602 after update job."; exit 8; }
            echo "Update state (0x61) downloading, progress: 50.00 (1093939788 / 2187879577)"
            mkdir -p "$into/steamapps"
            cp -r "$(dirname "$0")/$2/." "$into"
            printf '"AppState"\n{\n"appid" "%s"\n"StateFlags" "4"\n"buildid" "%s"\n}\n' "$2" "$newest" > "$into/steamapps/appmanifest_$2.acf"
            echo "Success! App '$2' fully installed." ;;
        +workshop_download_item)
            items=$(cat "$(dirname "$0")/items")
            [ -d "$items/$3" ] || { echo "ERROR! Download item $3 failed (No match)."; shift; continue; }
            mkdir -p "$into/steamapps/workshop/content/$2"
            cp -r "$items/$3" "$into/steamapps/workshop/content/$2/"
            echo "Success. Downloaded item $3 to \"$into/steamapps/workshop/content/$2/$3\" (12 bytes) " ;;
    esac
    shift
done
"##;

/// Lets a computer get Valheim's servers from Steam, whose newest build is this, and what players made from `workshop` in its folder.
pub fn put_steam(home: &Path, newest: &str) {
    put_steam_with(home, newest, 896_660, &[("valheim_server.x86_64", VALHEIM)]);
}

/// The same with servers of this app, which have these files.
pub fn put_steam_with(home: &Path, newest: &str, app: u32, files: &[(&str, &str)]) {
    let bin = home.join("packages/steamcmd/bin");
    let items = home.join("workshop");
    let own = [("steamcmd.sh", STEAMCMD), ("newest", newest), ("items", items.to_str().unwrap()), ("linux32/steamcmd", ""), ("linux64/steamclient.so", "")];
    put_programs(&bin, &own);
    put_programs(&bin.join(app.to_string()), files);
}

fn put_programs(folder: &Path, files: &[(&str, &str)]) {
    for (file, text) in files {
        put_program(&folder.join(file), text);
    }
}

pub fn put_program(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
    fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A computer with one server of this game that Steam got as build 26 with these files, where build 27 is out.
pub fn steam_host(game: &str, app: u32, files: &[(&str, &str)], settings: Value) -> Host {
    let host = host("a");
    fs::remove_dir_all(&host.server).unwrap();
    let install = host.server.join("install");
    put_programs(&install, files);
    let manifest = "\"AppState\"\n{\n\"StateFlags\" \"4\"\n\"buildid\" \"26\"\n}\n";
    put_programs(&install, &[(&format!("steamapps/appmanifest_{app}.acf"), manifest)]);
    put_steam_with(host.computer.dir.path(), "27", app, files);
    let file = host.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let mut all: Value = store::load(&file).unwrap().unwrap();
    let mut own = json!({"configured": true, "build": "26", "port": host.port, "automation": {"autoUpdate": false}});
    own.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    (all["servers"][0]["game"], all["servers"][0]["settings"]) = (game.into(), own);
    store::save(&file, &all).unwrap();
    host
}

/// As many ports that are free now. They're below those that a system gives to whoever asks for any, so they stay free.
pub fn free_ports<const MANY: usize>() -> [u16; MANY] {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    // Another process of tests begins elsewhere, and a game can take the few after its own too
    let mut ports = iter::repeat_with(|| 20_000 + ((process::id() % 12 * 1000 + NEXT.fetch_add(8, Ordering::Relaxed)) % 12_000) as u16);
    [(); MANY].map(|()| ports.find(|port| TcpListener::bind(("0.0.0.0", *port)).is_ok()).unwrap())
}

/// These inputs, and which server it's about.
pub fn of(server: &str, mut inputs: Value) -> Value {
    inputs["server"] = server.into();
    inputs
}

pub async fn run(app: &mut Window, command: &str, inputs: Value) -> Result<Value, String> {
    app.run(command, of("one", inputs)).await
}

/// After a dot is what's wanted of it: of a list each one's, or the names of those of whom it's so. There's only one
/// server.
pub async fn read(app: &mut Window, what: &str) -> Value {
    let (value, part) = what.split_once('.').unwrap_or((what, ""));
    let inputs = if value == "servers" { json!({}) } else { of("one", json!({})) };
    let own = app.read(value, inputs).await.unwrap();
    match own {
        own if part.is_empty() => own,
        Value::Array(all) if value == "servers" => all[0][part].clone(),
        Value::Array(all) => {
            all.iter().filter(|own| own[part] != false).map(|own| if own[part] == true { &own["name"] } else { &own[part] }).cloned().collect()
        }
        own => own[part].clone(),
    }
}

/// Sets this up as a Valheim server with this build.
pub fn put_valheim(server: &Path, build: &str) {
    let install = server.join("install");
    fs::create_dir_all(install.join("steamapps")).unwrap();
    fs::write(install.join("valheim_server.x86_64"), VALHEIM).unwrap();
    fs::set_permissions(install.join("valheim_server.x86_64"), fs::Permissions::from_mode(0o755)).unwrap();
    let manifest = format!("\"AppState\"\n{{\n\"StateFlags\" \"4\"\n\"buildid\" \"{build}\"\n}}\n");
    fs::write(install.join("steamapps/appmanifest_896660.acf"), manifest).unwrap();
}

pub struct Host {
    pub computer: Computer,
    pub server: PathBuf,
    pub port: u16,
}

pub fn put_java(home: &Path) {
    let java = home.join("packages/java-21/bin/java");
    fs::create_dir_all(java.parent().unwrap()).unwrap();
    fs::write(&java, JAVA).unwrap();
    fs::set_permissions(&java, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A computer with one server that's set up.
pub fn host(name: &str) -> Host {
    let computer = Computer::start(name, PROGRAM);
    let home = computer.dir.path();
    put_java(home);
    let server = home.join("files").join(ID).join(FOLDER).join("one");
    fs::create_dir_all(&server).unwrap();
    fs::write(server.join("server.jar"), "").unwrap();
    // One that's free now
    let [port] = free_ports();
    fs::write(server.join("server.properties"), format!("#Mine\nserver-port={port}\nmotd=Hi from {name}\n")).unwrap();
    let settings = json!({"configured": true, "software": "paper", "version": "1.21.4", "ramGB": 0.5});
    let one =
        json!({"id": "one", "name": format!("Server {name}"), "game": "minecraft", "directory": format!("{FOLDER}/one"), "createdAt": 1, "settings": settings});
    store::save(&home.join("configs").join(format!("{ID}.json")), &json!({"version": 2, "serversDirectory": FOLDER, "servers": [one]})).unwrap();
    Host { computer, server, port }
}

/// Waits for what a window doesn't show.
pub async fn soon(done: impl Fn() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("it never happened");
}

/// Where Paper comes from, as far as a new server needs it.
pub async fn paper() -> String {
    fn build(own: &str, id: u32, channel: &str, sum: &str) -> Value {
        let sum = if sum == "0" { "0".repeat(64) } else { "4e7835a26e2b213d509314c72c423f425083f51ded2b7f0f3fb79a0bd1af4bce".into() };
        let file = json!({"url": format!("{own}/paper.jar"), "checksums": {"sha256": sum}});
        json!({"id": id, "channel": channel, "downloads": {"server:default": file}})
    }
    service(|own, path| {
        Some(match path.split_once('/')?.1 {
            "projects/paper" => json!({"versions": {"1.21": ["1.21.9-rc1", "1.21.5", "1.21.4", "1.21.3"]}}).to_string(),
            "projects/paper/versions/1.21.5/builds" => json!([build(own, 12, "BETA", "0"), build(own, 11, "ALPHA", "0")]).to_string(),
            // The newest that's ready is the one
            "projects/paper/versions/1.21.4/builds" => {
                json!([build(own, 233, "ALPHA", "0"), build(own, 232, "STABLE", "right"), build(own, 231, "STABLE", "0")]).to_string()
            }
            // Of another file than the one that's there
            "projects/paper/versions/1.21.3/builds" => json!([build(own, 83, "STABLE", "0")]).to_string(),
            "paper.jar" => "a server".into(),
            _ => return None,
        })
    })
    .await
}

/// GitHub, with two releases of Pumpkin. The first isn't what it says it is.
pub async fn pumpkins() -> String {
    service(|_, path| {
        let release = |tag: &str, own: &[u8]| {
            let sum = format!("sha256:{}", hex(&Sha256::digest(own)));
            let all = ["X64-Linux", "ARM64-Linux", "ARM64-macOS"].map(|own| json!({"name": format!("pumpkin-{own}"), "digest": sum}));
            json!({"tag_name": tag, "draft": false, "prerelease": false, "assets": all})
        };
        Some(match path.split('?').next()? {
            "/repos/Pumpkin-MC/Pumpkin/releases" => json!([release("0.3.1+26.5-26.80", b"other"), release("0.3.0+26.4-26.70", PUMPKIN.as_bytes())]).to_string(),
            own if own.starts_with("/Pumpkin-MC/Pumpkin/releases/download/0.3.") => PUMPKIN.to_string(),
            _ => return None,
        })
    })
    .await
}

/// Two accounts, and nothing on what they look like.
pub async fn accounts() -> String {
    service(|_, path| {
        let account =
            |last: u8, name: &str| Some(json!({"id": format!("{:032x}", 0x4000_8000_0000_0000_0000_u128 + u128::from(last)), "name": name}).to_string());
        match path {
            "/users/profiles/minecraft/ash" => account(3, "Ash"),
            "/users/profiles/minecraft/Birch" => account(5, "Birch"),
            _ => None,
        }
    })
    .await
}

pub fn zipped(files: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, text) in files {
        zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

/// An add-on's file, with one file in it.
pub fn packed(name: &str, text: &str) -> Vec<u8> {
    zipped(&[(name, text)])
}

pub fn plugin(name: &str, version: &str) -> Vec<u8> {
    packed("plugin.yml", &format!("name: {name}\nversion: {version}\n"))
}

/// A `level.dat` with these game rules, as before 26.1.
pub fn level(rules: &[(&str, &str)]) -> Vec<u8> {
    let text = |own: &str| [&(own.len() as u16).to_be_bytes()[..], own.as_bytes()].concat();
    let mut all = [vec![10], text(""), vec![10], text("Data"), vec![10], text("GameRules")].concat();
    rules.iter().for_each(|(name, value)| all.extend([vec![8], text(name), text(value)].concat()));
    all.extend([0; 3]);
    all
}

/// A library with a modpack, whose third version isn't what's there for it, and where Fabric comes from.
pub async fn island() -> String {
    service(|own, path| {
        let sum = |content: &[u8]| {
            let mut file = tempfile::NamedTempFile::new().unwrap();
            file.write_all(content).unwrap();
            fetch::sha512(file.path()).unwrap()
        };
        // `first` needs `lib_x`, which the pack has as something for players
        let jar = |name: &str| packed("fabric.mod.json", &json!({"id": name, "depends": if name == "first" { json!({"lib_x": "*"}) } else { json!({}) }}).to_string());
        let named = |name: &str, server: &str, content: Vec<u8>| {
            json!({"path": format!("mods/{name}.jar"), "hashes": {"sha512": sum(&content)}, "env": {"server": server, "client": "required"},
                "downloads": [format!("{own}/files/{name}.jar")], "fileSize": content.len()})
        };
        let pack = |release: &str| {
            let files = match release {
                "1" => json!([named("first", "required", jar("first")), named("lib-x-2", "unsupported", jar("lib_x")), named("shaders", "unsupported", jar("shaders"))]),
                "2" => json!([named("second", "optional", jar("second"))]),
                // It isn't what's there for it
                _ => json!([named("second", "required", jar("first"))]),
            };
            let index = json!({"formatVersion": 1, "game": "minecraft", "versionId": release, "name": "Island Pack", "files": files,
                "dependencies": {"minecraft": "1.21.4", "fabric-loader": "0.16.9"}});
            zipped(&[
                ("modrinth.index.json", &index.to_string()),
                ("overrides/config/a.txt", "for players"),
                ("server-overrides/config/a.txt", release),
                (&format!("overrides/config/only {release}.txt"), ""),
                ("overrides/options.txt", "a player's"),
                ("overrides/ops.json", "[]"),
                ("overrides/server.properties", "difficulty=hard\nwhite-list=false\n"),
            ])
        };
        let version = |release: &str, kind: &str| {
            json!({
                "id": format!("release{release}"), "project_id": "island", "version_number": release, "version_type": kind, "loaders": ["fabric"],
                "game_versions": ["1.21.4"], "date_published": format!("2026-01-0{release}T00:00:00Z"), "dependencies": [],
                "files": [{"url": format!("{own}/files/{release}.mrpack"), "filename": "a.mrpack", "primary": true, "hashes": {"sha512": sum(&pack(release))}}],
            })
        };
        let text = |value: Value| value.to_string().into_bytes();
        Some(match path.split('?').next()? {
            "/api/search" => text(json!({"hits": [{"project_id": "island", "title": "Island Pack", "description": "", "author": "Ash", "icon_url": "", "downloads": 5}], "total_hits": 1})),
            "/api/projects" => {
                text(json!([{"id": "island", "slug": "island", "title": "Island Pack", "description": "", "icon_url": null, "downloads": 5, "project_type": "modpack", "license": null}]))
            }
            "/api/project/island/version" => text(json!([version("3", "beta"), version("2", "release"), version("1", "release")])),
            "/files/first.jar" => jar("first"),
            "/files/lib-x-2.jar" => jar("lib_x"),
            "/files/second.jar" => jar("second"),
            "/fabric/versions/game" => text(json!([{"version": "1.21.4", "stable": true}])),
            "/fabric/versions/loader/1.21.4" => text(json!([{"loader": {"version": "0.17.0"}}, {"loader": {"version": "0.16.9"}}])),
            own if own.starts_with("/fabric/versions/loader/1.21.4/") => own.split('/').nth(5)?.into(),
            own if own.starts_with("/api/version/release") => text(version(&own[20..], "release")),
            own if own.ends_with(".mrpack") => pack(own.strip_prefix("/files/")?.strip_suffix(".mrpack")?),
            _ => return None,
        })
    })
    .await
}

pub fn has(window: &Window, words: &str) -> bool {
    window.shown.to_string().contains(words)
}

/// Presses the button with these words, or this title.
pub fn press(window: &Window, words: &str) {
    window.act("PaperButton", |button| button["title"] == words || button["children"].to_string().contains(&format!("\"{words}\"")), "onClick", Value::Null);
}

pub fn show(window: &Window, server: &str) {
    window.act("PaperMediaCard", |card| card["title"] == server, "onClick", Value::Null);
}

pub async fn show_soon(window: &mut Window, server: &str) {
    window.until(|own| own.all("PaperMediaCard").iter().any(|card| card["title"] == server)).await;
    show(window, server);
}

/// Chooses something of the list with this key.
pub fn choose(window: &Window, list: &str, value: &str) {
    window.act("PaperList", |own| own["key"] == list, "onValueChange", value.into());
}

/// Presses it once it's there.
pub async fn press_soon(window: &mut Window, words: &str) {
    window.until(|own| own.all("PaperButton").iter().any(|button| button["children"].to_string().contains(&format!("\"{words}\"")))).await;
    press(window, words);
}

/// Whether there's a button with this key that can be pressed.
pub fn is_ready(window: &Window, key: &str) -> bool {
    window.all("PaperButton").iter().any(|own| own["key"] == key && own["disabled"] == false)
}

/// Presses the button with this key once it can be.
pub async fn press_ready(window: &mut Window, key: &str) {
    window.until(|own| is_ready(own, key)).await;
    window.act("PaperButton", |own| own["key"] == key, "onClick", Value::Null);
}

pub async fn console(window: &mut Window) -> u32 {
    window.until(|own| !own.all("PaperConsole").is_empty()).await;
    window.fetch(window.all("PaperConsole")[0]["file"].clone().as_str().unwrap())
}

pub fn type_in(window: &Window, line: &str) {
    window.act("PaperConsole", |_| true, "onCommand", line.into());
}

pub fn printed(window: &Window, stream: u32) -> String {
    String::from_utf8_lossy(&window.files[&stream].bytes).into_owned()
}

pub async fn prints(window: &mut Window, stream: u32, words: &str) {
    window.until(|own| printed(own, stream).contains(words)).await;
}
