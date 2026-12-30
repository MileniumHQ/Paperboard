//! Servers as flows and agents use them, without a window.
#![cfg(unix)]
mod common;

use std::fs;

use common::{ID, PROGRAM, accounts, host, island, level, paper, plugin, put_java, soon, zipped};
use paper::Control;
use serde_json::{Value, json};
use testkit::{Computer, Window, service};

async fn run(app: &mut Window, command: &str, inputs: Value) -> Result<Value, String> {
    app.run(&format!("one/command.{command}"), inputs).await
}

async fn read(app: &mut Window, value: &str, inputs: Value) -> Result<Value, String> {
    app.read(&format!("one/value.{value}"), inputs).await
}

/// Reads this until it is so, as the server prints things in its own time.
async fn becomes(app: &mut Window, value: &str, inputs: Value, is: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..500 {
        let own = read(app, value, inputs.clone()).await.unwrap();
        if is(&own) {
            return own;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("{value} never became so");
}

const NONE: Value = Value::Null;

fn none() -> Value {
    json!({})
}

#[tokio::test]
async fn a_server_starts_talks_and_ends_by_blocks() {
    let a = host("a");
    let mut app = a.computer.window().await;
    let app = &mut app;
    assert_eq!(app.read("value.servers", none()).await, Ok(json!(["one"])));
    assert_eq!(app.field("type.server", "name", &json!("one")).await, Ok(json!("Server a")));
    assert!(app.read("value.server", json!({ "server": "two" })).await.is_err());

    // Nobody accepts Mojang's terms but the person the flow is of
    let why = run(app, "start-server", none()).await.unwrap_err();
    assert!(why.contains("Ask the user") && why.contains("accept-eula") && read(app, "eula", none()).await.unwrap()["accepted"] == false, "{why}");
    run(app, "accept-eula", none()).await.unwrap();
    assert_eq!(read(app, "eula", none()).await.unwrap()["accepted"], true);

    let [started, stopped, crashed] = ["started", "stopped", "crashed"].map(|own| app.listen(&format!("one/event.server-{own}"), none()));
    let (any, other) = (app.listen("event.server-started", json!({ "server": "one" })), app.listen("event.server-started", json!({ "server": "two" })));
    let (joined, left) = (app.listen("one/event.player-joined", none()), app.listen("one/event.player-left", none()));
    let (hello, all) = (app.listen("one/event.chat-message", json!({ "message": "hello" })), app.listen("one/event.chat-message", none()));

    // It's online when that's done
    assert_eq!(app.run("command.start-server", json!({ "server": "one" })).await, Ok(NONE));
    assert_eq!(read(app, "server-status", none()).await, Ok(json!("online")));
    assert_eq!((app.told(started).await, app.told(any).await), (Ok(none()), Ok(json!({ "server": "one" }))));
    run(app, "start-server", none()).await.unwrap();

    run(app, "run-command", json!({ "command": "Ash joined the game" })).await.unwrap();
    assert_eq!(app.told(joined).await, Ok(json!({ "player": "Ash" })));
    assert_eq!((read(app, "online-players", none()).await, read(app, "player-count", none()).await), (Ok(json!(["Ash"])), Ok(json!(1))));
    for words in ["bye", "hello there"] {
        run(app, "run-command", json!({ "command": format!("<Ash> {words}") })).await.unwrap();
    }
    assert_eq!(app.told(all).await, Ok(json!({ "player": "Ash", "message": "bye" })));
    assert_eq!(app.told(all).await, Ok(json!({ "player": "Ash", "message": "hello there" })));
    run(app, "run-command", json!({ "command": "<Ash> hello" })).await.unwrap();
    assert_eq!(app.told(hello).await, Ok(json!({ "player": "Ash", "message": "hello" })));
    run(app, "kick-player", json!({ "player": "Ash", "reason": "Rude" })).await.unwrap();
    assert_eq!(app.told(left).await, Ok(json!({ "player": "Ash" })));

    run(app, "say", json!({ "message": "Good night" })).await.unwrap();
    becomes(app, "console-output", json!({ "lines": 3 }), |own| own.as_str().unwrap().ends_with("[Server] Good night")).await;
    assert_eq!(read(app, "console-output", json!({ "lines": 1 })).await.unwrap().as_str().unwrap().lines().count(), 1);
    assert!(read(app, "console-output", json!({ "lines": 0 })).await.is_err());
    // Its world is on the disk when that's done
    assert_eq!(run(app, "save-world", none()).await, Ok(NONE));
    assert_eq!(fs::read_to_string(a.server.join("world.dat")).unwrap(), "flushed\n");

    // A restart is no stop to who hears of those
    run(app, "restart-server", none()).await.unwrap();
    assert_eq!(app.told(started).await, Ok(none()));
    run(app, "stop-server", none()).await.unwrap();
    assert_eq!((read(app, "server-status", none()).await, app.told(stopped).await), (Ok(json!("offline")), Ok(none())));
    assert!(run(app, "restart-server", none()).await.unwrap_err().contains("not online"));
    assert!(run(app, "say", json!({ "message": "Hi" })).await.is_err());

    run(app, "set-restart-after-crash", json!({ "restart": false })).await.unwrap();
    run(app, "start-server", none()).await.unwrap();
    run(app, "run-command", json!({ "command": "crash" })).await.unwrap();
    assert_eq!((app.told(stopped).await, app.told(crashed).await), (Ok(none()), Ok(none())));
    let of = |own: &Window, ask: u32| own.answers.iter().filter(|answer| answer["ask"] == ask).count();
    assert_eq!((of(app, stopped), of(app, crashed), of(app, other)), (0, 0, 0), "{:?}", app.answers);

    run(app, "set-daily-restart", json!({ "hour": "04:00" })).await.unwrap();
    let automation = read(app, "automation", none()).await.unwrap();
    assert_eq!((&automation["restart-after-crash"], &automation["daily-restart"]), (&json!(false), &json!("04:00")));
}

#[tokio::test]
async fn a_server_is_backed_up_and_comes_back_by_blocks() {
    let a = host("a");
    let mut app = a.computer.window().await;
    let app = &mut app;
    let world = a.server.join("world.dat");
    fs::write(&world, "first").unwrap();
    let finished = app.listen("one/event.backup-finished", none());
    assert_eq!(read(app, "backups", none()).await, Ok(json!([])));

    let made = run(app, "back-up", none()).await.unwrap();
    assert_eq!((&made["name"], app.told(finished).await), (&json!("Blocks backup"), Ok(json!({ "backup": made }))));
    fs::write(&world, "second").unwrap();
    let second = run(app, "back-up", json!({ "name": "Before the party" })).await.unwrap();
    assert_eq!(read(app, "backups", none()).await, Ok(json!([second, made])));

    assert_eq!(run(app, "restore-backup", json!({ "backup": made })).await, Ok(made.clone()));
    assert_eq!(fs::read_to_string(&world).unwrap(), "first");
    let wrong = json!({ "backup": { "id": "no", "name": null, "created": 0, "size": 0 } });
    assert_eq!(run(app, "delete-backup", wrong).await, Err("This server has no such backup. Read backups for those it has".into()));
    run(app, "delete-backup", json!({ "backup": made })).await.unwrap();
    assert_eq!(read(app, "backups", none()).await, Ok(json!([second])));

    // Another of the last one
    let copy = app.run("command.create-server-from-backup", json!({ "name": "Copy", "server": "one" })).await.unwrap();
    assert_eq!(app.read("value.servers", none()).await, Ok(json!(["one", copy])));
    let folder = a.server.with_file_name(copy.as_str().unwrap());
    assert_eq!(fs::read_to_string(folder.join("world.dat")).unwrap(), "second");
    app.run("command.remove-server", json!({ "server": copy })).await.unwrap();
    assert_eq!(app.read("value.servers", none()).await, Ok(json!(["one"])));

    assert_eq!(read(app, "routine-backups", none()).await, Ok(NONE));
    assert!(run(app, "set-routine-backups", json!({ "hours": 5, "keep": 2 })).await.is_err());
    let routine = run(app, "set-routine-backups", json!({ "hours": 6, "keep": 2 })).await.unwrap();
    assert_eq!((&routine["every-hours"], &routine["keep"]), (&json!(6), &json!(2)));
    run(app, "stop-routine-backups", none()).await.unwrap();
    assert_eq!(read(app, "routine-backups", none()).await, Ok(NONE));
    assert_eq!(app.problems().await, json!([]));
}

#[tokio::test]
async fn players_rules_worlds_and_files_are_changed_by_blocks() {
    let a = host("a");
    let home = a.computer.dir.path();
    let services = accounts().await;
    let urls = json!({ID: {"mojang-accounts": services, "mojang-sessions": services, "minecraft-textures": services}});
    fs::write(home.join("local/endpoints.json"), urls.to_string()).unwrap();
    let old = "00000000-0000-4000-8000-000000000009";
    let stats = json!({"stats": {
        "minecraft:custom": {"minecraft:play_time": 20 * 60, "minecraft:walk_one_cm": 250_000, "minecraft:jump": 7, "minecraft:deaths": 2},
        "minecraft:mined": {"minecraft:stone": 5, "minecraft:dirt": 6},
    }});
    fs::create_dir_all(a.server.join("world/stats")).unwrap();
    fs::write(a.server.join(format!("world/stats/{old}.json")), stats.to_string()).unwrap();
    fs::write(a.server.join("world/level.dat"), level(&[("keepInventory", "false"), ("randomTickSpeed", "3")])).unwrap();
    fs::write(a.server.join("usercache.json"), json!([{"uuid": old, "name": "Cedar"}]).to_string()).unwrap();
    let mut app = a.computer.window().await;
    let app = &mut app;

    // Players
    run(app, "whitelist-player", json!({ "player": "ash" })).await.unwrap();
    assert_eq!(read(app, "whitelisted-players", none()).await, Ok(json!(["Ash"])));
    run(app, "unwhitelist-player", json!({ "player": "Ash" })).await.unwrap();
    assert_eq!(read(app, "whitelisted-players", none()).await, Ok(json!([])));
    run(app, "ban-player", json!({ "player": "Birch" })).await.unwrap();
    assert_eq!(read(app, "banned-players", none()).await, Ok(json!(["Birch"])));
    assert!(run(app, "op-player", json!({ "player": "nobody" })).await.unwrap_err().contains("No Minecraft account"));
    assert_eq!(read(app, "player-by-uuid", json!({ "uuid": old.replace('-', "") })).await, Ok(json!("Cedar")));
    let cedar = json!({
        "player": "Cedar", "play-time": 60_000, "deaths": 2, "mob-kills": 0, "player-kills": 0, "jumps": 7, "blocks-mined": 11, "distance": 2500,
    });
    assert_eq!(read(app, "player-statistics", none()).await, Ok(json!([cedar])));
    assert_eq!(read(app, "statistics-of", json!({ "player": "cedar" })).await, Ok(cedar));

    // Rules
    assert_eq!(read(app, "game-rule", json!({ "rule": "keep_inventory" })).await, Ok(json!("false")));
    assert!(run(app, "set-game-rule", json!({ "rule": "keep_inventory", "value": "maybe" })).await.unwrap_err().contains("can't be maybe"));
    run(app, "set-game-rule", json!({ "rule": "keep_inventory", "value": "True" })).await.unwrap();
    assert_eq!(read(app, "game-rule", json!({ "rule": "keep_inventory" })).await, Ok(json!("true")));

    // Worlds
    let packed = run(app, "export-world", json!({ "world": "world" })).await.unwrap();
    assert_eq!(packed["type"], "application/zip");
    run(app, "import-world", json!({ "file": packed, "world": "Old one" })).await.unwrap();
    run(app, "switch-world", json!({ "world": "old one" })).await.unwrap();
    assert_eq!(read(app, "active-world", none()).await, Ok(json!("Old one")));
    assert!(run(app, "switch-world", json!({ "world": "No" })).await.unwrap_err().contains("create-world"));
    run(app, "create-world", json!({ "world": "New", "seed": "12" })).await.unwrap();
    assert!(run(app, "export-world", json!({ "world": "New" })).await.unwrap_err().contains("next start"));
    run(app, "delete-world", json!({ "world": "world" })).await.unwrap();
    let worlds = read(app, "worlds", none()).await.unwrap();
    let names: Vec<_> = worlds.as_array().unwrap().iter().map(|own| (own["name"].as_str().unwrap(), &own["active"], &own["generated"])).collect();
    assert_eq!(names, [("New", &json!(true), &json!(false)), ("Old one", &json!(false), &json!(true))]);

    // Options, and what's in its folder
    let seed = read(app, "option", json!({ "option": "motd" })).await;
    assert_eq!(seed, Ok(json!("Hi from a")));
    run(app, "set-option", json!({ "option": "max-players", "value": "7" })).await.unwrap();
    assert_eq!(read(app, "option", json!({ "option": "max-players" })).await, Ok(json!(7)));
    assert!(run(app, "set-option", json!({ "option": "max-players", "value": "many" })).await.unwrap_err().contains("can't be many"));
    assert!(run(app, "set-option", json!({ "option": "no", "value": 1 })).await.unwrap_err().contains("no option"));
    fs::create_dir_all(a.server.join("plugins/Travel")).unwrap();
    fs::write(a.server.join("plugins/Travel/config.yml"), "far: false\n").unwrap();
    run(app, "write-file", json!({ "file": "plugins/Travel/config.yml", "text": "far: true\n" })).await.unwrap();
    assert_eq!(read(app, "files", json!({ "folder": "plugins/" })).await, Ok(json!(["plugins/Travel/"])));
    assert_eq!(read(app, "file-text", json!({ "file": "plugins/Travel/config.yml" })).await, Ok(json!("far: true\n")));
    assert!(run(app, "write-file", json!({ "file": "../two/a.txt", "text": "" })).await.is_err());
    assert!(!a.server.with_file_name("two").exists());
    fs::create_dir_all(a.server.join("logs")).unwrap();
    fs::write(a.server.join("logs/latest.log"), "one line\n").unwrap();
    assert_eq!(read(app, "log-files", none()).await.unwrap()[0]["name"], "latest.log");
    assert_eq!(read(app, "log", json!({ "file": "latest.log" })).await, Ok(json!("one line")));
    assert!(read(app, "log", json!({ "file": "../server.properties" })).await.is_err());

    // Its picture
    assert_eq!(read(app, "server-icon", none()).await, Ok(NONE));
    let picture = |name: &str, kind: &str| json!({ "name": name, "type": kind, "size": 0, "path": home.join(name), "computer": packed["computer"] });
    fs::copy(concat!(env!("CARGO_MANIFEST_DIR"), "/icon.png"), home.join("a.png")).unwrap();
    assert!(run(app, "set-server-icon", json!({ "icon": picture("a.jpg", "image/jpeg") })).await.unwrap_err().contains("made from a PNG"));
    run(app, "set-server-icon", json!({ "icon": picture("a.png", "image/png") })).await.unwrap();

    // The map is of the active world, whatever there is of that
    let regions = a.server.join("New/region");
    fs::create_dir_all(&regions).unwrap();
    fs::write(regions.join("r.-1.0.mca"), "").unwrap();
    let map = read(app, "map-picture", json!({ "x": -3, "z": 511 })).await.unwrap();
    assert_eq!((&map["name"], &map["type"]), (&json!("overworld -1 0.png"), &json!("image/png")));
    assert_eq!(read(app, "map-picture", json!({ "x": 0, "z": 0 })).await, Ok(NONE));
    assert_eq!(read(app, "map-picture", json!({ "x": -3, "z": 0, "dimension": "the_nether" })).await, Ok(NONE));
    assert_eq!(read(app, "server-icon", none()).await.unwrap()["path"], json!(a.server.join("server-icon.png")));
    run(app, "remove-server-icon", none()).await.unwrap();
    assert_eq!(read(app, "server-icon", none()).await, Ok(NONE));
}

#[tokio::test]
async fn servers_and_what_they_run_are_made_by_blocks() {
    let computer = Computer::start("a", PROGRAM);
    put_java(computer.dir.path());
    let island = island().await;
    let urls = json!({ID: {
        "papermc": paper().await, "modrinth": format!("{island}/api"), "modrinth-files": format!("{island}/files"), "fabric": format!("{island}/fabric"),
    }});
    fs::write(computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let mut app = computer.window().await;
    let app = &mut app;
    let id = app.run("command.create-server", json!({ "game": "minecraft", "name": "Mine" })).await.unwrap();
    let id = id.as_str().unwrap();
    let to = |own: &str| format!("{id}/{own}");
    assert!(app.run(&to("command.accept-eula"), none()).await.is_err(), "it has no files yet");
    let software = |own: &str, version: &str| json!({ "software": own, "version": version });
    assert!(app.run(&to("command.install-software"), software("paper", "1.21.3")).await.is_err(), "that isn't what its maker published");
    app.run(&to("command.install-software"), software("paper", "1.21.4")).await.unwrap();
    app.run(&to("command.accept-eula"), none()).await.unwrap();
    assert!(app.read(&to("value.modpack"), none()).await.is_err(), "Paper takes none");

    app.run(&to("command.install-software"), software("fabric", "1.21.4")).await.unwrap();
    assert!(app.run(&to("command.install-modpack"), json!({ "modpack": "island", "version": "9" })).await.unwrap_err().contains("no version 9"));
    app.run(&to("command.install-modpack"), json!({ "modpack": "island", "version": "1" })).await.unwrap();
    let pack = json!({ "title": "Island Pack", "version": "1", "minecraft": "1.21.4" });
    assert_eq!(app.read(&to("value.modpack"), none()).await, Ok(pack));
    app.run(&to("command.remove-modpack"), none()).await.unwrap();
    assert_eq!(app.read(&to("value.modpack"), none()).await, Ok(NONE));
    let second = fetch::bytes(&format!("{island}/files/2.mrpack")).await.unwrap();
    let here = app.hear(|news| if let Control::Computers { own, .. } = news { Some(own.id.clone()) } else { None }).await;
    let file = |own: &[u8]| {
        let path = computer.dir.path().join("a.mrpack");
        fs::write(&path, own).unwrap();
        json!({ "file": { "name": "a.mrpack", "type": "application/zip", "size": own.len(), "path": path, "computer": here } })
    };
    assert!(app.run(&to("command.upload-modpack"), file(b"no zip")).await.unwrap_err().contains("damaged"));
    app.run(&to("command.upload-modpack"), file(&second)).await.unwrap();
    assert_eq!(app.read(&to("value.modpack"), none()).await.unwrap()["version"], "2");

    app.run("command.rename-server", json!({ "server": id, "name": "Ours" })).await.unwrap();
    assert_eq!(app.field("type.server", "name", &json!(id)).await, Ok(json!("Ours")));
    app.run("command.remove-server", json!({ "server": id })).await.unwrap();
    assert_eq!(app.read("value.servers", none()).await, Ok(json!([])));
    assert!(app.run(&to("command.start-server"), none()).await.is_err());
}

#[tokio::test]
async fn plugins_and_packs_are_installed_by_blocks() {
    let a = host("a");
    let home = a.computer.dir.path();
    fs::write(home.join("sum"), plugin("Travel", "2.0")).unwrap();
    let sum = fetch::sha512(&home.join("sum")).unwrap();
    let library = service(move |own, path| {
        let version = |number: u8| {
            json!({
                "id": format!("travel{number}"), "project_id": "travel", "version_number": format!("{number}.0"), "version_type": "release",
                "loaders": ["paper"], "game_versions": ["1.21.4"], "date_published": format!("2026-01-{number:02}T00:00:00Z"), "dependencies": [],
                "files": [{"url": format!("{own}/files/travel{number}"), "filename": format!("travel-{number}.jar"), "primary": true, "hashes": {"sha512": sum}}],
            })
        };
        let project = json!({
            "id": "travel", "slug": "fast-travel", "title": "Travel", "description": "", "icon_url": null, "downloads": 5, "project_type": "plugin", "license": null,
        });
        let text = |value: Value| value.to_string().into_bytes();
        Some(match path.split('?').next()? {
            "/api/project/fast-travel" | "/api/project/travel" => text(project),
            "/api/projects" => text(json!([project])),
            "/api/project/travel/version" | "/api/project/fast-travel/version" => text(json!([version(2), version(1)])),
            "/api/version/travel1" => text(version(1)),
            "/api/version/travel2" => text(version(2)),
            "/api/version_files" | "/api/version_files/update" => text(json!({&*sum: version(2)})),
            "/files/travel2" | "/files/travel1" => plugin("Travel", "2.0"),
            _ => return None,
        })
    })
    .await;
    let urls = json!({ID: {"modrinth": format!("{library}/api"), "modrinth-files": format!("{library}/files")}});
    fs::write(home.join("local/endpoints.json"), urls.to_string()).unwrap();
    let mut app = a.computer.window().await;
    let app = &mut app;

    let travel = json!({ "file": "travel-2.jar", "name": "Travel", "version": "2.0" });
    assert_eq!(run(app, "install-plugin", json!({ "plugin": "fast-travel" })).await, Ok(travel.clone()));
    assert_eq!(read(app, "plugins", none()).await, Ok(json!([travel])));
    assert!(run(app, "install-plugin", json!({ "plugin": "fast-travel", "version": "7" })).await.unwrap_err().contains("no version 7"));
    assert!(run(app, "delete-plugin", json!({ "file": "../server.jar" })).await.is_err());
    run(app, "delete-plugin", json!({ "file": "travel-2.jar" })).await.unwrap();

    // Files that a flow has, from where they are
    let here = app.hear(|news| if let Control::Computers { own, .. } = news { Some(own.id.clone()) } else { None }).await;
    let file = |name: &str, content: Vec<u8>| {
        fs::write(home.join(name), &content).unwrap();
        json!({ "name": name, "type": "application/zip", "size": content.len(), "path": home.join(name), "computer": here })
    };
    run(app, "upload-plugin", json!({ "file": file("own.jar", plugin("Own", "1")) })).await.unwrap();
    assert_eq!(run(app, "uninstall-plugins", none()).await, Ok(json!(1)));
    soon(|| fs::read_dir(a.server.join("plugins")).unwrap().next().is_none()).await;
    let pack = zipped(&[("pack.mcmeta", r#"{"pack": {"pack_format": 61, "description": "Hills"}}"#), ("data/a/b.json", "{}")]);
    fs::create_dir_all(a.server.join("world/datapacks")).unwrap();
    run(app, "upload-datapack", json!({ "file": file("hills.zip", pack) })).await.unwrap();
    assert_eq!(read(app, "datapacks", none()).await.unwrap()[0]["name"], "hills.zip");
    assert!(run(app, "remove-datapack", json!({ "datapack": "no.zip" })).await.is_err());
    run(app, "remove-datapack", json!({ "datapack": "hills.zip" })).await.unwrap();
    assert_eq!(read(app, "datapacks", none()).await, Ok(json!([])));
}

#[tokio::test]
async fn what_software_keeps_in_its_own_files_is_set_by_blocks() {
    let a = host("a");
    let spigot = a.server.join("spigot.yml");
    fs::write(&spigot, "world-settings:\n  default:\n    max-tnt-per-tick: 100\n").unwrap();
    // Geyser's port is the only one that can't be any
    let geyser = a.server.join("plugins");
    fs::create_dir_all(&geyser).unwrap();
    fs::write(geyser.join("geyser.jar"), plugin("Geyser-Spigot", "2")).unwrap();
    let mut app = a.computer.window().await;
    let app = &mut app;

    let tnt = |value: Value| json!({ "setting": "spigot.max-tnt-per-tick", "value": value });
    let choices = async |app: &mut Window, input: &str, setting: &str| {
        let want = json!({ "is": "choices", "block": "one/command.set-crossplay-setting", "input": input, "inputs": { "setting": setting } });
        let ask = app.want(want);
        app.told(ask).await.unwrap()
    };
    assert_eq!(choices(app, "setting", "").await[0], json!({ "label": "Bedrock port (Geyser)", "value": "geyser.port" }));
    assert_eq!(choices(app, "value", "geyser.cooldown-type").await[1], json!({ "label": "Above the hotbar", "value": "hotbar" }));
    assert_eq!(choices(app, "value", "geyser.emotes").await[0], json!({ "label": "true", "value": "true" }));
    assert_eq!(choices(app, "value", "geyser.port").await, json!([]));

    run(app, "set-loader-setting", tnt("20".into())).await.unwrap();
    assert!(fs::read_to_string(&spigot).unwrap().contains("max-tnt-per-tick: 20\n"));
    assert_eq!(read(app, "loader-setting", json!({ "setting": "spigot.max-tnt-per-tick" })).await, Ok("20".into()));
    assert!(run(app, "set-loader-setting", tnt("many".into())).await.unwrap_err().contains("can't be many"));
    // One whose file isn't there yet
    assert!(read(app, "loader-setting", json!({ "setting": "paper.anti-xray" })).await.unwrap_err().contains("paper.anti-xray"));

    let port = |value: u16| json!({ "setting": "geyser.port", "value": value.to_string() });
    assert_eq!(read(app, "crossplay", none()).await, Ok(false.into()));
    assert_eq!(read(app, "crossplay-setting", json!({ "setting": "geyser.port" })).await, Ok("19132".into()));
    assert!(run(app, "set-crossplay-setting", port(a.port)).await.unwrap_err().contains("the Java server's port"));
    run(app, "set-crossplay-setting", port(19000)).await.unwrap();
    assert_eq!(read(app, "crossplay-setting", json!({ "setting": "geyser.port" })).await, Ok("19000".into()));
    fs::write(geyser.join("floodgate.jar"), plugin("floodgate", "2")).unwrap();
    assert_eq!(read(app, "crossplay", none()).await, Ok(true.into()));
    run(app, "set-crossplay", json!({ "on": false })).await.unwrap();
    assert_eq!((read(app, "crossplay", none()).await, geyser.join("geyser.jar").exists()), (Ok(false.into()), false));
}

#[tokio::test]
async fn what_goes_wrong_with_nobody_there_is_told_until_it_s_right_again() {
    let mut a = host("a");
    let settings = a.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let mut app = a.computer.window().await;
    let finished = app.listen("one/event.backup-finished", none());
    run(&mut app, "set-routine-backups", json!({ "hours": 6, "keep": 2 })).await.unwrap();
    // The first one is made at once
    app.told(finished).await.unwrap();
    drop(app);
    a.computer.stop();
    let mut whole: Value = serde_json::from_slice(&fs::read(&settings).unwrap()).unwrap();
    fs::write(&settings, "{").unwrap();
    a.computer.again();
    let mut app = a.computer.window().await;
    assert_eq!(app.read("value.servers", none()).await, Ok(json!([])));
    assert_eq!(app.problems().await.as_array().unwrap().len(), 1);
    assert_eq!(fs::read(&settings).unwrap(), b"{", "it isn't written over");
    drop(app);
    a.computer.stop();

    // Its routine backup is due, and its files are away
    whole["servers"][0]["backupSchedule"]["nextRunAt"] = "2026-01-01T00:00:00Z".into();
    fs::write(&settings, whole.to_string()).unwrap();
    let away = a.server.with_file_name("away");
    fs::rename(&a.server, &away).unwrap();
    a.computer.again();
    let mut app = a.computer.window().await;
    let mut problems = json!([]);
    for _ in 0..500 {
        problems = app.problems().await;
        if problems != json!([]) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(problems.as_array().unwrap().len() == 1 && problems.to_string().contains("Server a"), "{problems}");
    fs::rename(&away, &a.server).unwrap();
    run(&mut app, "back-up", none()).await.unwrap();
    assert_eq!(app.problems().await, json!([]));
}
