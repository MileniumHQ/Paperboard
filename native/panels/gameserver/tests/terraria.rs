//! A server of Terraria, run by a stand-in for its program, which only runs on this kind of computer.
#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod common;

use std::{
    collections::BTreeMap,
    fs,
    os::unix::fs::PermissionsExt,
    sync::{Arc, Mutex},
    time::Duration,
};

use common::{made::made, *};
use paper::store;
use serde_json::{Value, json};
use testkit::{Window, service};

/// Does what Terraria's own would, as 1.4.4.9 does it: a difficulty that's named before the world isn't heeded.
const TERRARIA: &str = r#"#!/bin/bash
[ "$1 $3" = "-config -noupnp" ] || exit 9
cp "$2" was.txt
echo $PPID > keeper
while IFS== read -r id value; do
    case "$id" in
        world) world=$value; mode=0 ;;
        difficulty) mode=$value ;;
        banlist) bans=$value ;;
        motd) motd=$value ;;
    esac
done < "$2"
if [ -e "$world" ]; then
    grep -q newer "$world" && { printf 'Load failed!\nn\t\tNew World\nChoose World: '; read -r; exit; }
else
    for share in 12 40 80; do echo "2.5% - Generating world terrain - $share.0%"; done
    { head -c 111 world.start; printf "\x$mode\0\0\0"; } > "$world"
fi
printf 'Listening on port\n'
sleep 0.2
printf ': Server started\n'
who=(Alice "Bob B")
while printf ': ' && read -r command name; do
    case "$command" in
        playing) for own in "${who[@]}"; do echo "$own (10.0.0.${#own}:53208)"; done; echo "${#who[@]} players connected." ;;
        port) echo "Port: 7777" ;;
        save) echo saved >> saves ;;
        say) echo "<Server> $name" ;;
        motd) [ -n "$name" ] && motd=$name; echo "MOTD: $motd" ;;
        kick|ban) [ $command = ban ] && printf '//%s\n10.0.0.%s\n' "$name" "${#name}" >> "$bans"
            for at in "${!who[@]}"; do [ "${who[at]}" = "$name" ] && { unset "who[at]"; echo "$name was booted: Kicked from server."; echo "$name has left."; }; done ;;
        exit) echo "Saving before exit..."; exit ;;
        *) echo "Invalid command." ;;
    esac
done
"#;

/// The start of a small world's file. How hard it is comes after it.
fn world() -> Vec<u8> {
    let mut out = [&319_i32.to_le_bytes()[..], b"relogic\x02", &[0; 12], &1_i16.to_le_bytes(), &40_i32.to_le_bytes()].concat();
    out.resize(40, 0);
    out.extend([&b"\x09Test Land\x0812345678"[..], &[0; 44], &1200_i32.to_le_bytes(), &4200_i32.to_le_bytes()].concat());
    out
}

async fn terraria(settings: Value) -> Host {
    let host = host("a");
    fs::remove_file(host.server.join("server.properties")).unwrap();
    let program = host.server.join("install/1458/Linux/TerrariaServer.bin.x86_64");
    fs::create_dir_all(program.parent().unwrap()).unwrap();
    fs::write(&program, TERRARIA).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(program.with_file_name("world.start"), world()).unwrap();
    store::save(&host.server.join("install/1458/manifest.json"), &json!({"version": "1.4.5.8", "source": ""})).unwrap();
    let file = host.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let mut all: Value = store::load(&file).unwrap().unwrap();
    let mut own = json!({"configured": true, "software": "vanilla", "version": "1.4.5.8", "port": host.port});
    own.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    (all["servers"][0]["game"], all["servers"][0]["settings"]) = ("terraria".into(), own);
    store::save(&file, &all).unwrap();
    let own = service(|_, path| (path == "/api/get/dedicated-servers-names").then(|| r#"["terraria-server-1462.zip"]"#.to_string())).await;
    store::save(&host.computer.dir.path().join("local/endpoints.json"), &json!({ ID: { "terraria": own } })).unwrap();
    host
}

async fn run(app: &mut Window, command: &str, inputs: Value) -> Result<Value, String> {
    app.run(&format!("one/command.{command}"), inputs).await
}

async fn read(app: &mut Window, value: &str) -> Value {
    app.read(&format!("one/value.{value}"), json!({})).await.unwrap()
}

async fn until(app: &mut Window, value: &str, is: Value) {
    while read(app, value).await != is {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn a_new_world_is_as_hard_as_it_was_asked_to_be_and_a_copy_needs_no_stop() {
    let a = terraria(json!({"maxplayers": 8})).await;
    let mut app = a.computer.window().await;
    let app = &mut app;
    run(app, "create-world", json!({"world": "Hard One", "difficulty": "2", "autocreate": "1"})).await.unwrap();
    run(app, "start-server", json!({})).await.unwrap();
    assert_eq!(read(app, "server-status").await, json!("online"));
    let made = fs::read(a.server.join("worlds/Hard One.wld")).unwrap();
    assert_eq!(made.last_chunk(), Some(&2_i32.to_le_bytes()));
    // How far it is with it is said once
    let printed = read(app, "console-output").await;
    assert_eq!(printed.as_str().unwrap().matches("Generating world terrain").count(), 1, "{printed}");

    run(app, "back-up", json!({})).await.unwrap();
    assert!(a.server.join("install/1458/Linux/saves").exists());
    assert_eq!(read(app, "server-status").await, json!("online"));
    let hard = json!({"world": "Hard One"});
    assert!(run(app, "delete-world", hard.clone()).await.is_err(), "it's played");
    run(app, "stop-server", json!({})).await.unwrap();
    run(app, "delete-world", hard).await.unwrap();
}

#[tokio::test]
async fn whoever_left_can_be_banned_and_let_in_again() {
    let a = terraria(json!({})).await;
    let mut app = a.computer.window().await;
    let app = &mut app;
    let who = |name: &str| json!({ "player": name });
    run(app, "start-server", json!({})).await.unwrap();
    until(app, "online-players", json!(["Alice", "Bob B"])).await;
    run(app, "kick-player", who("Bob B")).await.unwrap();
    until(app, "online-players", json!(["Alice"])).await;
    // The game only bans who's on
    run(app, "ban-player", who("Bob B")).await.unwrap();
    assert_eq!(read(app, "banned-players").await, json!(["Bob B"]));
    let bans = || fs::read_to_string(a.server.join("banlist.txt")).unwrap();
    assert_eq!(bans(), "//Bob B\n10.0.0.5\n");
    run(app, "unban-player", who("Bob B")).await.unwrap();
    assert_eq!(bans(), "");
    run(app, "ban-player", who("Alice")).await.unwrap();
    until(app, "online-players", json!([])).await;
    assert_eq!(bans(), "//Alice\n10.0.0.5\n");
    run(app, "stop-server", json!({})).await.unwrap();
}

#[tokio::test]
async fn a_password_is_only_on_the_disk_while_it_is_played_with() {
    let a = terraria(json!({"motd": "Hi"})).await;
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
    window.until(|own| has(own, "2 / 8")).await;
    let config = a.server.join("serverconfig.txt");
    assert!(fs::read_to_string(&config).unwrap().contains("\npassword=let me in\n"));
    assert_eq!(fs::metadata(&config).unwrap().permissions().mode() & 0o777, 0o600);
    press(&window, "Stop");
    window.until(|own| !own.all("PaperModal").is_empty()).await;
    press_ready(&mut window, "sure").await;
    window.until(|own| has(own, "\"Start\"")).await;
    assert!(fs::read_to_string(&config).unwrap().contains("\npassword=\n"));
}

#[tokio::test]
async fn a_world_that_the_game_cannot_open_ends_the_start_and_says_why() {
    let a = terraria(json!({"world": "Later"})).await;
    fs::create_dir_all(a.server.join("worlds")).unwrap();
    fs::write(a.server.join("worlds/Later.wld"), "of a newer Terraria").unwrap();
    let mut app = a.computer.window().await;
    let why = run(&mut app, "start-server", json!({})).await.unwrap_err();
    assert!(why.contains("Logs has what it printed"), "{why}");
    let printed = read(&mut app, "console-output").await;
    assert!(printed.as_str().unwrap().contains("Terraria can't open the active world"), "{printed}");
    until(&mut app, "server-status", json!("offline")).await;
    assert_eq!(fs::read_to_string(a.server.join("worlds/Later.wld")).unwrap(), "of a newer Terraria");
}

/// What Steam has of each mod by its number: when it was changed last, what it's called, and what it needs.
type Items = Arc<Mutex<BTreeMap<u64, (u64, &'static str, Vec<&'static str>)>>>;

/// Looks things up the way Paperboard's service does. It says nothing about any of them when one is gone.
async fn workshop(items: Items) -> String {
    service(move |_, path| {
        let items = items.lock().unwrap();
        let (kind, asked) = path.strip_prefix("/tmodloader/")?.split_once('?')?;
        let ids: Vec<u64> = match kind {
            "search" => items.keys().copied().collect(),
            _ => asked.strip_prefix("ids=")?.split("%2C").map(|own| own.parse().unwrap()).collect(),
        };
        let item = |id: u64| {
            let (updated, title, needs) = items.get(&id)?;
            let own = json!({"id": id.to_string(), "title": title, "description": "", "previewImageUrl": null, "tags": [], "subscriptions": 5});
            let more = json!({"favorites": 1, "timeUpdated": updated, "fileSize": 12, "children": needs});
            Some(own.as_object().unwrap().clone().into_iter().chain(more.as_object().unwrap().clone()).collect::<serde_json::Map<_, _>>())
        };
        let found = ids.into_iter().map(item).collect::<Option<Vec<_>>>()?;
        let meta = json!({"attribution": "Powered by Steam", "source": "https://steam", "legal": "", "disclaimer": ""});
        Some(json!({ "items": found, "meta": meta }).to_string())
    })
    .await
}

#[tokio::test]
async fn mods_come_with_what_they_need_and_one_that_is_gone_keeps_none_from_being_updated() {
    let a = terraria(json!({"software": "tmodloader", "version": "2026.10.3.1"})).await;
    let home = a.computer.dir.path();
    put_steam(home, "1");
    let put = |id: u64, folder: &str, file: &str, own: &[u8]| {
        let folder = home.join(format!("workshop/{id}/{folder}"));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(file), own).unwrap();
    };
    put(19, "2026.8", "Storage.tmod", &made("Storage", "2026.8.1", "Storage", &["Common"]));
    put(19, "2026.11", "Storage.tmod", b"for a newer tModLoader");
    put(20, "2026.8", "Common.tmod", &made("Common", "2026.8.1", "Common Things", &[]));
    let items: Items = Arc::new(Mutex::new([(19, (1, "Storage", vec!["20"])), (20, (1, "Common Things", Vec::new()))].into()));
    let service = workshop(items.clone()).await;
    store::save(&home.join("local/endpoints.json"), &json!({ ID: { "modscan": service } })).unwrap();

    let mut app = a.computer.window().await;
    let app = &mut app;
    let folder = a.server.join("tModLoader/Mods");
    let on = || store::load::<Value>(&folder.join("enabled.json")).unwrap().unwrap();
    run(app, "install-mod", json!({ "mod": "19" })).await.unwrap();
    assert_eq!(read(app, "mods").await, json!(["Common.tmod", "Storage.tmod"]));
    assert_eq!(on(), json!(["Storage", "Common"]));
    let kept = run(app, "remove-mod", json!({ "mod": "Common.tmod" })).await.unwrap_err();
    assert!(kept.contains("Storage needs Common Things"), "{kept}");

    // One's gone, and the other is newer
    let newer = made("Common", "2026.8.1", "Common Things", &["Storage"]);
    put(20, "2026.8", "Common.tmod", &newer);
    *items.lock().unwrap() = [(20, (2, "Common Things", Vec::new()))].into();
    let gone = run(app, "update-mods", json!({})).await.unwrap_err();
    assert!(gone.contains("no longer lists Storage"), "{gone}");
    assert_eq!(fs::read(folder.join("Common.tmod")).unwrap(), newer);

    // Someone's own file needs what isn't there
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| own.all("PaperList").iter().any(|list| list["key"] == "pages")).await;
    choose(&window, "pages", "tmod");
    let mut upload = async |file: &str, own: Vec<u8>, said: &str| {
        let path = home.join(file);
        fs::write(&path, own).unwrap();
        window.until(|own| own.all("PaperButton").iter().any(|own| own["key"] == "upload" && own["disabled"] != true)).await;
        let offered = window.offer(&[(file, &path)], &[]);
        window.act("PaperButton", |own| own["key"] == "upload", "onClick", serde_json::to_value(&offered).unwrap());
        window.until(|own| own.toasts.iter().any(|toast| toast.contains(said)) || has(own, said)).await;
    };
    upload("mine.tmod", made("Mine", "2026.8.1", "My Mod", &["Absent"]), "My Mod needs Absent").await;
    assert!(!folder.join("Mine.tmod").exists());
    upload("mine.tmod", made("Mine", "2026.12.1", "My Mod", &[]), "2026.12.1").await;
    assert!(!folder.join("Mine.tmod").exists());
    upload("mine.tmod", made("Mine", "2026.8.1", "My Mod", &["Common"]), "Uploaded").await;
    // The game finds a mod by its file's name
    assert!(folder.join("Mine.tmod").exists());
    assert_eq!(on(), json!(["Storage", "Common", "Mine"]));
}
