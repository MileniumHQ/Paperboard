//! Servers as v0.5 left them, run by a stand-in for Java, with this test as the windows.
#![cfg(unix)]
use std::{
    fs,
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

use paper::{Adding, Control, ViewMessage, store};
use serde_json::{Value, json};
use testkit::{Computer, Window, service};

const ID: &str = "dev.paperboard.gameserver";
const PROGRAM: &str = env!("CARGO_BIN_EXE_gameserver");
const FOLDER: &str = "servers-0123456789ab";

/// Says what a Paper server would, and does what it's told.
const JAVA: &str = r#"#!/bin/bash
say() { echo "[12:00:00 INFO]: $*"; }
echo "$@" >> args
say 'Done (0.1s)! For help, type "help"'
while read -r line; do
    case "$line" in
        list) say "There are 0 of a max of 20 players online:" ;;
        stop) say "Stopping server"; echo saved > world.dat; exit 0 ;;
        "save-all flush") say "Saved the game" ;;
        crash) exit 3 ;;
        *) say "$line" ;;
    esac
done
"#;

struct Host {
    computer: Computer,
    server: PathBuf,
    port: u16,
}

fn put_java(home: &Path) {
    let java = home.join("packages/java-21/bin/java");
    fs::create_dir_all(java.parent().unwrap()).unwrap();
    fs::write(&java, JAVA).unwrap();
    fs::set_permissions(&java, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A computer with one server that's set up.
fn host(name: &str) -> Host {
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

fn has(window: &Window, words: &str) -> bool {
    window.shown.to_string().contains(words)
}

/// Presses the button with these words, or this title.
fn press(window: &Window, words: &str) {
    window.act("PaperButton", |button| button["title"] == words || button["children"].to_string().contains(&format!("\"{words}\"")), "onClick", Value::Null);
}

fn show(window: &Window, server: &str) {
    window.act("PaperMediaCard", |card| card["title"] == server, "onClick", Value::Null);
}

/// Adds `b` to the computers of the first window.
async fn pair(at_a: &mut Window, at_b: &mut Window, b: &Computer) {
    at_b.control(&Control::ShowCode);
    let code = at_b.hear(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code.digits.clone()) } else { None }).await;
    at_a.control(&Control::AddComputer { address: b.address(), code });
    at_a.hear(|news| matches!(news, Control::Pairing { adding: Some(Adding::Added { .. }), .. }).then_some(())).await;
}

async fn console(window: &mut Window) -> u32 {
    window.until(|own| !own.all("PaperConsole").is_empty()).await;
    let stream = window.all("PaperConsole")[0]["stream"].as_u64().unwrap() as u32;
    window.say(&ViewMessage::Watch { stream });
    stream
}

async fn prints(window: &mut Window, stream: u32, words: &str) {
    window.until(|own| own.printed.get(&stream).is_some_and(|text| text.contains(words))).await;
}

#[tokio::test]
async fn a_server_runs_goes_on_without_its_panel_and_keeps_its_port() {
    let mut a = host("a");
    let mut window = a.computer.window().await;
    window.open();
    window.until(|own| has(own, "Server a")).await;
    show(&window, "Server a");
    let stream = console(&mut window).await;

    // Nothing runs before the agreement is accepted
    press(&window, "Start");
    window.until(|own| has(own, "Mojang requires")).await;
    assert!(!a.server.join("eula.txt").exists());
    let taken = TcpListener::bind(("0.0.0.0", a.port)).unwrap();
    press(&window, "Accept & Start");
    window.until(|own| has(own, "\"online\"") && has(own, "0 / 20")).await;
    assert!(fs::read_to_string(a.server.join("eula.txt")).unwrap().contains("eula=true"));
    // Its own port is taken, so it gets the next, and the window says so
    let args = fs::read_to_string(a.server.join("args")).unwrap();
    let moved: u16 = args.trim().rsplit(' ').next().unwrap().parse().unwrap();
    assert!(moved > a.port && args.contains("-Xmx512M") && args.contains("-jar server.jar nogui --port"), "{args}");
    assert!(has(&window, &format!("Port {} was taken, so this run uses {moved}", a.port)));

    let type_in = |window: &Window, line: &str| window.act("PaperConsole", |_| true, "onCommand", line.into());
    type_in(&window, "/Ash joined the game");
    window.until(|own| has(own, "1 / 20")).await;
    prints(&mut window, stream, "Ash joined the game").await;
    // What the panel asks by itself isn't in anyone's way
    assert!(!window.printed[&stream].contains("There are"));

    // The panel and the daemon end. The server doesn't
    a.computer.stop();
    drop(window);
    a.computer.again();
    let mut window = a.computer.window().await;
    window.open();
    window.until(|own| has(own, "\"online\"")).await;
    show(&window, "Server a");
    let stream = console(&mut window).await;
    prints(&mut window, stream, "Ash joined the game").await;
    assert_eq!(fs::read_to_string(a.server.join("args")).unwrap().lines().count(), 1);

    // Paper writes the port it was given into its settings
    let settings = a.server.join("server.properties");
    fs::write(&settings, fs::read_to_string(&settings).unwrap().replace(&a.port.to_string(), &moved.to_string())).unwrap();
    // Nobody's on by now, as the server was asked again, so nothing has to be confirmed
    window.until(|own| has(own, "0 / 20")).await;
    press(&window, "Stop");
    window.until(|own| has(own, "\"offline\"")).await;
    assert_eq!(fs::read_to_string(a.server.join("world.dat")).unwrap(), "saved\n");
    assert_eq!(fs::read_to_string(&settings).unwrap(), format!("#Mine\nserver-port={}\nmotd=Hi from a\n", a.port));
    drop(taken);

    // One that crashes says so
    press(&window, "Start");
    window.until(|own| has(own, "0 / 20")).await;
    type_in(&window, "crash");
    prints(&mut window, stream, "The server crashed (exit code 3)").await;
    prints(&mut window, stream, "Restarting in 5 seconds").await;
    assert!(window.toasts.is_empty(), "{:?}", window.toasts);
}

#[tokio::test]
async fn the_servers_of_every_computer_are_in_one_list() {
    let (mut a, mut b) = (host("a"), host("b"));
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    at_a.until(|own| own.all("PaperMediaCard").len() == 2 && has(own, "Server b")).await;
    at_b.open();
    at_b.until(|own| own.all("PaperMediaCard").len() == 2).await;

    // Run from here, on the other one
    show(&at_a, "Server b");
    let stream = console(&mut at_a).await;
    press(&at_a, "Start");
    at_a.until(|own| has(own, "Mojang requires")).await;
    press(&at_a, "Accept & Start");
    at_a.until(|own| has(own, "0 / 20")).await;
    assert!(b.server.join("args").exists() && !a.server.join("args").exists());
    at_a.act("PaperConsole", |_| true, "onCommand", "Ash joined the game".into());
    prints(&mut at_a, stream, "Ash joined the game").await;
    at_a.until(|own| has(own, "1 / 20")).await;
    // The other window has it without asking
    at_b.until(|own| has(own, "1/20 players")).await;

    // With someone on it, it asks before it stops
    press(&at_a, "Stop");
    at_a.until(|own| has(own, "Stop Server b?")).await;
    at_a.act("PaperButton", |button| button["variant"] == "danger" && button["key"] == "sure", "onClick", Value::Null);
    at_a.until(|own| has(own, "\"offline\"")).await;
    assert!(b.server.join("world.dat").exists());

    // Named from there, it's named here
    press(&at_a, "All servers");
    at_a.until(|own| own.all("PaperMediaCard").len() == 2).await;
    let more = at_a.all("PaperMediaCard").into_iter().find(|card| card["title"] == "Server b").unwrap()["footerRight"][0]["PaperButton"].clone();
    at_a.act("PaperButton", |button| *button == more, "onClick", Value::Null);
    at_a.until(|own| has(own, "\"Rename\"")).await;
    at_a.act("PaperContextMenuItem", |item| item["children"] == "Rename", "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperInput").is_empty()).await;
    at_a.act("PaperInput", |_| true, "onInput", "Island".into());
    at_a.act("PaperInput", |_| true, "onSubmit", Value::Null);
    at_b.until(|own| has(own, "Island")).await;
    at_a.until(|own| own.all("PaperModal").is_empty()).await;

    // Away, its server stays in the list and says so
    b.computer.stop();
    at_a.until(|own| has(own, "Unreachable") && has(own, "Island")).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);

    // And when nobody here has seen its servers, that's said too
    a.computer.stop();
    drop(at_a);
    a.computer.again();
    let mut at_a = a.computer.window().await;
    at_a.open();
    at_a.until(|own| own.all("PaperMediaCard").len() == 1 && has(own, "can't be reached")).await;
}

/// Where Paper comes from, as far as a new server needs it.
async fn paper() -> String {
    service(|own, path| {
        Some(match path.split_once('/')?.1 {
            "projects/paper" => json!({"versions": {"1.21": ["1.21.9-rc1", "1.21.4", "1.21.3"]}}).to_string(),
            "projects/paper/versions/1.21.4" => json!({"builds": [231, 232]}).to_string(),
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

#[tokio::test]
async fn a_new_server_is_made_on_another_computer_once_all_it_needs_is_there() {
    let services = paper().await;
    let [a, b] = ["a", "b"].map(|name| {
        let own = Computer::start(name, PROGRAM);
        let urls = json!({ID: {"papermc": services}, "paperboard": {"registry": services}});
        fs::write(own.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
        own
    });
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    at_a.until(|own| has(own, "No servers yet")).await;
    press(&at_a, "New server");
    // The newest that's ready is chosen, and those that aren't come when asked for
    let version = |own: &Window| own.all("PaperSelectMenu").first().map(|menu| menu["value"].clone());
    at_a.until(|own| version(own) == Some("1.21.4".into())).await;
    assert!(!has(&at_a, "1.21.9-rc1"));
    at_a.act("PaperToggle", |_| true, "onChange", true.into());
    at_a.until(|own| has(own, "1.21.9-rc1")).await;
    assert_eq!(version(&at_a), Some("1.21.4".into()));
    at_a.act("PaperInput", |input| input["value"] == "Minecraft server", "onInput", " Island ".into());
    // Its own comes first. The other can be chosen once it answers
    at_a.until(|own| own.all("PaperSelector")[0]["children"][1]["PaperSelectorItem"]["disabled"] == false).await;
    let there = at_a.all("PaperSelector")[0]["children"][1]["PaperSelectorItem"]["value"].clone();
    at_a.act("PaperSelector", |own| own["key"] == "computer", "onValueChange", there.clone());
    // Pressed twice, it's still one
    press(&at_a, "Create server");
    press(&at_a, "Create server");

    // There's no Java for it, and the registry has none
    at_a.until(|own| has(own, "Couldn't get Java 21")).await;
    let files = b.dir.path().join("files").join(ID);
    let settings = || store::load::<Value>(&b.dir.path().join("configs").join(format!("{ID}.json"))).unwrap().unwrap();
    let saved = settings();
    let folder = files.join(saved["servers"][0]["directory"].as_str().unwrap());
    assert!(saved["servers"].as_array().unwrap().len() == 1 && saved["servers"][0]["name"] == "Island" && !folder.exists(), "{saved:#}");
    put_java(b.dir.path());
    press(&at_a, "Set up server");
    at_a.until(|own| has(own, "\"Start\"")).await;
    let left: Vec<_> = fs::read_dir(&folder).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    assert_eq!((left, fs::read_to_string(folder.join("server.jar")).unwrap()), (vec!["server.jar".into()], "a server".into()));
    let own = &settings()["servers"][0]["settings"];
    assert!(own["configured"] == true && own["install"]["build"] == "232" && own["ramGB"].as_f64() >= Some(1.), "{own:#}");
    assert!(!a.dir.path().join("configs").join(format!("{ID}.json")).exists());

    // Java can also be gone by the time it starts
    fs::rename(b.dir.path().join("packages/java-21"), b.dir.path().join("java")).unwrap();
    press(&at_a, "Start");
    at_a.until(|own| has(own, "Mojang requires")).await;
    press(&at_a, "Accept & Start");
    at_a.until(|own| has(own, "Couldn't get Java 21")).await;
    fs::rename(b.dir.path().join("java"), b.dir.path().join("packages/java-21")).unwrap();
    press(&at_a, "Start");
    at_a.until(|own| has(own, "0 / 20")).await;
    press(&at_a, "Stop");
    at_a.until(|own| has(own, "\"offline\"")).await;

    // The next has a port of its own
    press(&at_a, "All servers");
    at_a.until(|own| has(own, "New server")).await;
    press(&at_a, "New server");
    at_a.until(|own| version(own) == Some("1.21.4".into())).await;
    at_a.act("PaperSelector", |own| own["key"] == "computer", "onValueChange", there);
    press(&at_a, "Create server");
    at_a.until(|own| has(own, "\"Start\"")).await;
    let folder = files.join(settings()["servers"][1]["directory"].as_str().unwrap());
    assert_eq!(fs::read_to_string(folder.join("server.properties")).unwrap(), "server-port=25566\n");
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}
