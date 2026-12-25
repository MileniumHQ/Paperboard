//! What the tests of servers share.
#![allow(dead_code, reason = "each of them uses some of it")]
use std::{
    fs,
    io::{Cursor, Write},
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

use paper::store;
use serde_json::{Value, json};
use testkit::{Computer, service};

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
    let port = TcpListener::bind("0.0.0.0:0").unwrap().local_addr().unwrap().port();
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
    service(|own, path| {
        Some(match path.split_once('/')?.1 {
            "projects/paper" => json!({"versions": {"1.21": ["1.21.9-rc1", "1.21.4", "1.21.3"]}}).to_string(),
            "projects/paper/versions/1.21.4" => json!({"builds": [231, 232]}).to_string(),
            "projects/paper/versions/1.21.3" => json!({"builds": [83]}).to_string(),
            "projects/paper/versions/1.21.3/builds/83" => {
                // Of another file than the one that's there
                let checksums = json!({"sha256": "0".repeat(64)});
                json!({"downloads": {"server:default": {"url": format!("{own}/paper.jar"), "checksums": checksums}}}).to_string()
            }
            "projects/paper/versions/1.21.4/builds/232" => {
                let checksums = json!({"sha256": "4e7835a26e2b213d509314c72c423f425083f51ded2b7f0f3fb79a0bd1af4bce"});
                json!({"downloads": {"server:default": {"url": format!("{own}/paper.jar"), "checksums": checksums}}}).to_string()
            }
            "paper.jar" => "a server".into(),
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
