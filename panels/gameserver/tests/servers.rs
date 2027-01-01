//! Servers as v0.5 left them, run by a stand-in for Java, with this test as the windows.
#![cfg(unix)]
mod common;

use std::{
    fs,
    io::Write,
    net::{TcpListener, UdpSocket},
    os::unix::fs::symlink,
    path::Path,
    process::Command,
};

use common::*;
use paper::{Action, ViewMessage, store};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use testkit::{Computer, Window, older, pair, service};

/// Back to all of them, from the bar.
fn leave(window: &Window) {
    window.say(&ViewMessage::Act { on: Action::new(&window.all("PaperPlaces")[0]["places"][0]["onBack"]), value: Value::Null });
}

/// Names a server that's to run on the other computer, up to where its software is chosen.
async fn begin(window: &mut Window, name: &str) {
    press_soon(window, "New server").await;
    show_soon(window, "Minecraft").await;
    let others =
        |own: &Window| own.all("PaperSelectMenu").into_iter().find(|own| own["key"] == "computer").map(|own| own["children"][1]["PaperSelectMenuItem"].clone());
    // The other can be chosen once it answers
    window.until(|own| others(own).is_some_and(|own| own["disabled"] == false)).await;
    let there = others(window).unwrap()["value"].clone();
    window.act("PaperSelectMenu", |own| own["key"] == "computer", "onValueChange", there);
    window.act("PaperInput", |own| own["key"] == "name", "onInput", name.into());
    press_ready(window, "sure").await;
    window.until(|own| own.all("PaperSelector").iter().any(|own| own["key"] == "software")).await;
}

/// The version that's chosen in the list of them.
fn version(window: &Window) -> Option<Value> {
    window.all("PaperList").into_iter().find(|own| own["key"] == "version").map(|own| own["value"].clone())
}

/// Chooses this software and version, and gets them.
async fn software(window: &mut Window, own: &str, number: &str) {
    window.act("PaperSelector", |own| own["key"] == "software", "onValueChange", own.into());
    press_ready(window, "next").await;
    window.until(|own| version(own).is_some()).await;
    choose(window, "version", number);
    window.until(|own| version(own) == Some(number.into())).await;
    press_ready(window, "next").await;
    window.until(|own| version(own).is_none()).await;
}

#[tokio::test]
async fn a_server_starts_once_nothing_else_runs_its_world() {
    let a = host("a");
    let home = a.computer.dir.path().to_path_buf();
    fs::write(a.server.join("eula.txt"), "eula=true").unwrap();
    // It says what Minecraft does while another one is there
    let refuses = "if kill -0 $(cat old); then echo 'net.minecraft.util.DirectoryLock$LockException: ./world/session.lock: already locked'; exit 1; fi";
    fs::write(home.join("packages/java-21/bin/java"), JAVA.replacen('\n', &format!("\n{refuses}\n"), 1)).unwrap();
    fs::create_dir(home.join("old")).unwrap();
    // macOS calls a script what runs it is called, and ends a copy of what's its own
    std::os::unix::fs::symlink("/bin/bash", home.join("old/java")).unwrap();
    let saves = "trap 'echo saved > world.dat; exit' TERM; while :; do sleep 0.05; done";
    let run = |at: &Path| {
        let mut own = Command::new(home.join("old/java")).args(["-c", saves]).current_dir(at).spawn().unwrap();
        let id = own.id();
        (id, std::thread::spawn(move || own.wait().unwrap()))
    };
    let ((old, ends), (other, _)) = (run(&a.server), run(&home));
    fs::write(a.server.join("old"), old.to_string()).unwrap();

    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| has(own, "\"Start\"")).await;
    for answer in ["Dismiss", "Kill Old Instance & Start"] {
        press(&window, "Start");
        window.until(|own| has(own, "World Already Locked")).await;
        press(&window, answer);
        window.until(|own| own.all("PaperModal").is_empty()).await;
    }
    window.until(|own| has(own, "\"Stop\"")).await;
    ends.join().unwrap();
    assert_eq!(fs::read_to_string(a.server.join("world.dat")).unwrap(), "saved\n");
    let runs = |id: u32| Command::new("kill").args(["-0", &id.to_string()]).status().unwrap().success();
    assert!(runs(other), "one that runs elsewhere isn't ended");
    Command::new("kill").arg(other.to_string()).status().unwrap();
    assert!(window.toasts.is_empty(), "{:?}", window.toasts);
    press(&window, "Stop");
    window.until(|own| has(own, "\"Start\"")).await;
}

/// Someone chose in Settings that a port isn't swapped for another.
#[tokio::test]
async fn a_port_that_another_panel_has_can_be_refused() {
    let mut a = host("a");
    a.computer.stop();
    let held = json!({ "panelId": "dev.paperboard.other", "name": "web", "label": "Site", "protocol": "tcp", "port": a.port, "count": 1 });
    fs::write(a.computer.home().with_file_name("ports.json"), json!({ "version": 1, "policy": "refuse", "claims": [held] }).to_string()).unwrap();
    a.computer.again();
    let mut window = a.computer.window().await;
    window.open();
    window.until(|own| has(own, "Server a")).await;
    show(&window, "Server a");
    window.until(|own| has(own, "\"Start\"")).await;
    press(&window, "Start");
    window.until(|own| has(own, "Mojang requires")).await;
    press(&window, "Accept & Start");
    let refused = format!("Minecraft can't use port {}: Site has it.", a.port);
    window.until(|own| own.toasts.iter().any(|toast| toast.contains(&refused))).await;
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
    // Paperboard and other panels know of it
    let held = || fs::read_to_string(a.computer.home().with_file_name("ports.json")).unwrap_or_default();
    while !held().contains(&moved.to_string()) {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(held().contains("Server a · Minecraft"), "{}", held());

    type_in(&window, "/Ash joined the game");
    window.until(|own| has(own, "1 / 20")).await;
    prints(&mut window, stream, "Ash joined the game").await;
    // What the panel asks by itself isn't in anyone's way
    assert!(!printed(&window, stream).contains("There are"));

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
async fn a_server_that_runs_is_backed_up_switches_and_is_on_again() {
    let a = host("a");
    let urls = json!({ID: {"papermc": paper().await}});
    fs::write(a.computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let file = a.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let set = |version: &str| {
        let mut all: Value = store::load(&file).unwrap().unwrap();
        all["servers"][0]["settings"]["version"] = version.into();
        store::save(&file, &all).unwrap();
    };
    set("1.21.3");
    fs::write(a.server.join("eula.txt"), "eula=true\n").unwrap();
    let starts = || fs::read_to_string(a.server.join("args")).unwrap_or_default().lines().count();
    let jar = || fs::read_to_string(a.server.join("server.jar")).unwrap();

    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "0 / 20")).await;
    choose(&window, "pages", "versions");
    window.until(|own| version(own) == Some("1.21.3".into())).await;
    // Those that no build is ready for come when asked for
    assert!(!has(&window, "1.21.5"));
    window.act("PaperCheckbox", |own| own["key"] == "early", "onChange", true.into());
    window.until(|own| has(own, "1.21.5") && has(own, "\"beta\"") && has(own, "\"snapshot\"")).await;

    // It's left alone when someone thinks better of it
    choose(&window, "version", "1.21.4");
    press_soon(&mut window, "Switch to Paper 1.21.4").await;
    window.until(|own| has(own, "There is no undo") && has(own, "stops for this and starts again")).await;
    press(&window, "Switch anyway");
    window.until(|own| has(own, "Version switched")).await;
    assert_eq!((jar().as_str(), fs::read_to_string(a.server.join("world.dat")).unwrap().as_str()), ("a server", "saved\n"));
    // Its plugins are for this software too
    assert!(!has(&window, "won't load here"));
    press_ready(&mut window, "done").await;
    soon(|| starts() == 2).await;
    window.until(|own| has(own, "Installed: Paper 1.21.4")).await;
    choose(&window, "pages", "overview");
    window.until(|own| has(own, "0 / 20")).await;
    choose(&window, "pages", "backups");
    window.until(|own| own.all("PaperSettingItem").iter().any(|own| own["description"].as_str().is_some_and(|own| own.starts_with("Made by hand")))).await;

    // One that can't be had leaves it off until someone has seen why, and on after that
    choose(&window, "pages", "versions");
    window.until(|own| version(own) == Some("1.21.4".into())).await;
    choose(&window, "version", "1.21.3");
    press_soon(&mut window, "Switch to Paper 1.21.3").await;
    window.until(|own| has(own, "1.21.3 is older than 1.21.4")).await;
    window.act("PaperCheckbox", |own| own["key"] == "back up", "onChange", false.into());
    window.until(|own| own.all("PaperCheckbox").iter().any(|own| own["key"] == "back up" && own["checked"] == false)).await;
    press(&window, "Switch anyway");
    window.until(|own| has(own, "Couldn't switch versions")).await;
    assert_eq!((starts(), jar().as_str()), (2, "a server"));
    press(&window, "Dismiss");
    soon(|| starts() == 3).await;
    window.until(|own| own.all("PaperModal").is_empty()).await;
    assert!(window.toasts.is_empty(), "{:?}", window.toasts);
}

#[tokio::test]
async fn a_switch_that_something_gets_in_the_way_of_leaves_the_server_as_it_was() {
    let mut a = host("a");
    let home = a.computer.dir.path().to_path_buf();
    let urls = json!({ID: {"papermc": paper().await}});
    fs::write(home.join("local/endpoints.json"), urls.to_string()).unwrap();
    fs::write(a.server.join("eula.txt"), "eula=true\n").unwrap();
    // It takes its time to stop
    let java = home.join("packages/java-21/bin/java");
    fs::write(&java, JAVA.replace("stop) say", "stop) while [ -e slow ]; do sleep 0.05; done; say")).unwrap();
    let server = a.server.clone();
    let starts = || fs::read_to_string(server.join("args")).unwrap_or_default().lines().count();
    let switch = async |window: &mut Window, to: &str| {
        choose(window, "pages", "versions");
        window.until(|own| version(own) == Some("1.21.4".into())).await;
        choose(window, "version", to);
        press_soon(window, &format!("Switch to Paper {to}")).await;
        press_ready(window, "sure").await;
    };

    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "0 / 20")).await;

    // Paperboard starts anew while it stops
    fs::write(server.join("slow"), "").unwrap();
    switch(&mut window, "1.21.3").await;
    window.until(|own| has(own, "Stopping")).await;
    a.computer.stop();
    a.computer.again();
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    fs::remove_file(server.join("slow")).unwrap();
    soon(|| starts() == 2).await;
    window.until(|own| has(own, "0 / 20")).await;

    // Not all of it can be backed up
    symlink("world.dat", server.join("link")).unwrap();
    switch(&mut window, "1.21.3").await;
    window.until(|own| has(own, "there's no backup") && has(own, "one/link")).await;
    fs::remove_file(server.join("link")).unwrap();
    let dismiss = window.all("PaperButton").into_iter().find(|own| own["key"] == "dismiss").unwrap()["onClick"].clone();
    press(&window, "Dismiss");
    soon(|| starts() == 3).await;
    window.until(|own| own.all("PaperModal").is_empty()).await;
    choose(&window, "pages", "overview");
    window.until(|own| has(own, "0 / 20")).await;
    // Someone else says so later
    window.say(&ViewMessage::Act { on: Action::new(&dismiss), value: Value::Null });
    let own = console(&mut window).await;
    type_in(&window, "still here");
    prints(&mut window, own, "INFO]: still here").await;

    // What's due by itself waits, so the one from before this is there to stay
    fs::write(server.join("slow"), "").unwrap();
    switch(&mut window, "1.21.3").await;
    window.until(|own| has(own, "Stopping")).await;
    window.run("set-routine-backups", json!({"server": "one", "hours": 6, "keep": 1})).await.unwrap();
    fs::remove_file(server.join("slow")).unwrap();
    window.until(|own| has(own, "Couldn't switch versions")).await;
    // There's none of the time when it couldn't all be backed up
    let all = window.read("backups", json!({"server": "one"})).await.unwrap();
    assert_eq!(all.as_array().unwrap().iter().filter(|own| own["name"].is_null()).count(), 1, "{all}");
    // Another version that's chosen for it now that it's off is nothing to start it for
    let install = json!({"server": "one", "software": "paper", "version": "1.21.4"});
    // The one that was due is made first
    for tries in 0.. {
        let Err(why) = window.run("install-software", install.clone()).await else { break };
        assert!(tries < 500 && why.contains("Something else is being done"), "{why}");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(starts(), 3);

    // One that someone had stopped already stays off
    window.run("stop-routine-backups", json!({"server": "one"})).await.unwrap();
    choose(&window, "pages", "overview");
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "0 / 20")).await;
    fs::write(server.join("slow"), "").unwrap();
    press(&window, "Stop");
    window.until(|own| own.all("PaperButton").iter().any(|own| own["busy"] == true)).await;
    switch(&mut window, "1.21.3").await;
    fs::remove_file(server.join("slow")).unwrap();
    window.until(|own| has(own, "Couldn't switch versions")).await;
    press(&window, "Dismiss");
    window.until(|own| own.all("PaperModal").is_empty()).await;
    choose(&window, "pages", "overview");
    window.until(|own| has(own, "\"Start\"")).await;
    assert_eq!(starts(), 4);
}

/// One that runs on Java 8.
fn host_of(software: &str, version: &str) -> Host {
    let a = host("a");
    let home = a.computer.dir.path();
    let java = home.join("packages/java-8/bin/java");
    fs::create_dir_all(java.parent().unwrap()).unwrap();
    fs::copy(home.join("packages/java-21/bin/java"), &java).unwrap();
    let file = home.join("configs").join(format!("{ID}.json"));
    let mut all: Value = store::load(&file).unwrap().unwrap();
    let settings = &mut all["servers"][0]["settings"];
    (settings["software"], settings["version"]) = (software.into(), version.into());
    store::save(&file, &all).unwrap();
    fs::write(a.server.join("eula.txt"), "eula=true\n").unwrap();
    a
}

#[tokio::test]
async fn an_old_server_starts_with_a_log_that_looks_nothing_up() {
    let a = host_of("paper", "1.16.4");

    let mut window = a.computer.window().await;
    window.open();
    window.until(|own| has(own, "Server a")).await;
    show(&window, "Server a");
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "\"online\"")).await;
    let args = fs::read_to_string(a.server.join("args")).unwrap();
    assert!(args.contains("-Dlog4j.configurationFile=paperboard-logging.xml -jar server.jar"), "{args}");
    assert!(fs::read_to_string(a.server.join("paperboard-logging.xml")).unwrap().contains("%msg{nolookups}"));

    // Paper leaves the game's colors in there then
    window.until(|own| has(own, "0 / 20")).await;
    let stream = console(&mut window).await;
    type_in(&window, "§eAsh§e joined the game");
    window.until(|own| has(own, "1 / 20")).await;
    prints(&mut window, stream, "Ash joined the game").await;
}

#[tokio::test]
async fn the_oldest_server_has_its_own_lists_and_log_and_says_who_is_on_in_its_own_way() {
    let a = host_of("vanilla", "1.2.5");
    fs::write(a.server.join("ops.json"), json!([{"uuid": "a", "name": "Ash", "level": 4}]).to_string()).unwrap();
    fs::write(a.server.join("server.log"), "2012-04-04 12:00:00 [INFO] One\n").unwrap();
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "0 / 20")).await;
    assert!(fs::read_to_string(a.server.join("ops.txt")).unwrap() == "Ash\n" && !a.server.join("ops.json").exists());
    assert!(has(&window, "\"worlds\""));
    assert!(!["gamerules", "datapack", "resourcepack", "crossplay", "map"].iter().any(|page| has(&window, &format!("\"{page}\""))));

    console(&mut window).await;
    type_in(&window, "Ash [/10.0.0.1:50000] logged in with entity id 1 at (0.5, 64.0, 0.5)");
    window.until(|own| has(own, "1 / 20")).await;
    type_in(&window, "Ash lost connection: disconnect.quitting");
    window.until(|own| has(own, "0 / 20")).await;
    choose(&window, "pages", "logs");
    window.until(|own| has(own, "server.log")).await;
    let log = console(&mut window).await;
    prints(&mut window, log, "One").await;
    assert!(window.toasts.is_empty(), "{:?}", window.toasts);
}

#[tokio::test]
async fn a_server_that_v0_5_left_running_goes_on_and_one_that_ended_meanwhile_starts_again() {
    let mut a = host("a");
    let home = a.computer.dir.path().to_path_buf();
    fs::write(a.server.join("eula.txt"), "eula=true").unwrap();
    let ran = |moves: Value| {
        let last = json!({"version": 1, "serverEntries": [], "chatMessages": [], "running": true, "onlineSince": 1_700_000_000_000_u64, "portMoves": moves});
        store::save(&home.join("files").join(ID).join(FOLDER).join("history/one.json"), &last).unwrap();
    };
    ran(json!([{"label": "Minecraft", "from": a.port, "to": 25_999, "primary": true}]));
    let run = json!({"type": "child_process", "command": home.join("packages/java-21/bin/java"), "cwd": a.server});
    let mut supervisor = older::program(&home, ID, "one-mc-server", run);
    let starts = |a: &Host| fs::read_to_string(a.server.join("args")).unwrap().lines().count();

    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| has(own, "\"Stop\"") && has(own, "25999")).await;
    // Its new name is only for the runs after this one
    a.computer.stop();
    drop(window);
    a.computer.again();
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| has(own, "\"Stop\"") && has(own, "25999")).await;
    press(&window, "Stop");
    window.until(|own| has(own, "\"Start\"")).await;
    supervisor.ends().await;
    assert_eq!((fs::read_to_string(a.server.join("world.dat")).unwrap(), starts(&a)), ("saved\n".into(), 1));

    a.computer.stop();
    ran(json!([]));
    a.computer.again();
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| has(own, "\"Stop\"")).await;
    soon(|| starts(&a) == 2).await;
    assert!(!home.join("files").join(ID).join(FOLDER).join("history/one.json").exists());
}

/// The computer shuts down, which ends whatever still runs.
async fn shut_down(host: &mut Host) {
    host.computer.stop();
    let keeper = fs::read_to_string(host.server.join("keeper")).unwrap();
    assert!(Command::new("kill").arg(keeper.trim()).status().unwrap().success());
    let socket = host.computer.dir.path().join("keep").join(ID).join("one/s");
    soon(|| !socket.exists()).await;
}

#[tokio::test]
async fn a_server_that_ran_when_its_computer_shut_down_starts_with_it() {
    let mut a = host("a");
    let starts = |a: &Host| fs::read_to_string(a.server.join("args")).unwrap_or_default().lines().count();
    let mut window = a.computer.window().await;
    window.open();
    window.until(|own| has(own, "Server a")).await;
    show(&window, "Server a");
    press_soon(&mut window, "Start").await;
    press_soon(&mut window, "Accept & Start").await;
    window.until(|own| has(own, "0 / 20")).await;
    drop(window);
    shut_down(&mut a).await;
    a.computer.again();
    soon(|| starts(&a) == 2).await;

    let mut window = a.computer.window().await;
    window.open();
    window.until(|own| has(own, "Server a")).await;
    show(&window, "Server a");
    let stream = console(&mut window).await;
    prints(&mut window, stream, "Starting it again").await;
    window.until(|own| has(own, "0 / 20")).await;

    // Unless it's told not to
    choose(&window, "pages", "automation");
    window.until(|own| has(own, "Daily restart")).await;
    window.act("PaperSelectMenu", |own| own["key"] == "daily", "onValueChange", "4".into());
    window.act("PaperToggle", |own| own["key"] == "crash", "onChange", false.into());
    let settings = a.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let automation = || store::load::<Value>(&settings).unwrap().unwrap()["servers"][0]["settings"]["automation"].clone();
    soon(|| automation() == json!({"dailyRestart": "04:00", "restartAfterCrash": false})).await;
    drop(window);
    shut_down(&mut a).await;
    a.computer.again();
    let mut window = a.computer.window().await;
    window.open();
    window.until(|own| has(own, "Server a") && has(own, "\"offline\"")).await;
    assert_eq!(starts(&a), 2);
}

#[tokio::test]
async fn the_chat_has_what_everyone_says_and_is_written_to() {
    let mut a = host("a");
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| !own.all("PaperList").is_empty()).await;
    choose(&window, "pages", "chat");
    window.until(|own| has(own, "No in-game messages yet.")).await;
    let can_send = |own: &Window| own.all("PaperButton").iter().any(|button| button["key"] == "send" && button["disabled"] == false);
    let field = |own: &Window| own.all("PaperInput").into_iter().find(|field| field["key"] == "say").unwrap();
    assert_eq!(field(&window)["disabled"], true);

    choose(&window, "pages", "overview");
    window.until(|own| !own.all("PaperConsole").is_empty()).await;
    let stream = console(&mut window).await;
    press(&window, "Start");
    window.until(|own| has(own, "Mojang requires")).await;
    press(&window, "Accept & Start");
    window.until(|own| has(own, "0 / 20")).await;
    type_in(&window, "/Ash joined the game");
    type_in(&window, "/<Ash> who's there?");
    prints(&mut window, stream, "who's there?").await;
    choose(&window, "pages", "chat");
    window.until(|own| has(own, "\\u001b[1mAsh\\u001b[0m who's there?")).await;
    assert!(has(&window, "\\u001b[1mAsh\\u001b[0m joined the game") && !can_send(&window));
    window.act("PaperInput", |field| field["key"] == "say", "onInput", "Just me".into());
    window.until(can_send).await;
    window.act("PaperInput", |field| field["key"] == "say", "onSubmit", "Just me".into());
    window.until(|own| has(own, "\\u001b[1m[Server]\\u001b[0m Just me")).await;
    assert_eq!(field(&window)["value"], "");
    window.act("PaperInput", |field| field["key"] == "say", "onInput", "And you?".into());
    window.until(can_send).await;
    window.act("PaperButton", |button| button["key"] == "send", "onClick", Value::Null);
    window.until(|own| has(own, "\\u001b[1m[Server]\\u001b[0m And you?")).await;

    // The last run is still there when all of it was off for a while
    choose(&window, "pages", "overview");
    window.until(|own| !own.all("PaperConsole").is_empty()).await;
    type_in(&window, "/stop");
    window.until(|own| has(own, "\"offline\"")).await;
    let logs = a.server.join("logs");
    fs::create_dir_all(&logs).unwrap();
    fs::write(logs.join("latest.log"), "[12:00:00] [Server thread/INFO]: <Ash> bye\n").unwrap();
    drop(window);
    a.computer.stop();
    a.computer.again();
    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| !own.all("PaperList").is_empty()).await;
    choose(&window, "pages", "chat");
    window.until(|own| has(own, "\\u001b[1mAsh\\u001b[0m bye")).await;
}

#[tokio::test]
async fn a_map_of_another_computer_s_world_shows_who_is_where() {
    let (a, b) = (host("a"), host("b"));
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| !own.all("PaperList").is_empty()).await;
    choose(&at_a, "pages", "map");
    at_a.until(|own| has(own, "No generated terrain to map yet")).await;
    let map = |own: &Window| own.all("PaperMap").remove(0);
    assert_eq!((map(&at_a)["file"].as_str(), map(&at_a)["tiles"].as_array().unwrap().len()), (Some(""), 0));

    // Whoever comes back to it sees what there is by then
    let regions = b.server.join("world/region");
    fs::create_dir_all(&regions).unwrap();
    fs::write(regions.join("r.-1.0.mca"), "").unwrap();
    choose(&at_a, "pages", "overview");
    at_a.until(|own| !own.all("PaperConsole").is_empty()).await;
    let stream = console(&mut at_a).await;
    press(&at_a, "Start");
    at_a.until(|own| has(own, "Mojang requires")).await;
    press(&at_a, "Accept & Start");
    at_a.until(|own| has(own, "0 / 20")).await;
    type_in(&at_a, "Ash joined the game");
    prints(&mut at_a, stream, "Ash joined the game").await;
    choose(&at_a, "pages", "map");
    at_a.until(|own| own.all("PaperMap").iter().any(|own| own["tiles"].as_array().unwrap().len() == 1 && own["markers"].as_array().unwrap().len() == 1)).await;
    let own = map(&at_a);
    let marker = &own["markers"][0];
    assert_eq!((&own["whole"], &marker["name"], &marker["x"], &marker["y"]), (&json!([-512, 0, 0, 512]), &json!("Ash"), &json!(12), &json!(-4)));
    at_a.act("PaperSelectMenu", |own| own["key"] == "player", "onValueChange", "Ash".into());
    at_a.until(|own| map(own)["goes"]["number"] == 1).await;
    assert_eq!((&map(&at_a)["goes"]["x"], &map(&at_a)["goes"]["y"]), (&json!(12), &json!(-4)));

    // Its pictures come from there
    let (file, version) = (own["file"].as_str().unwrap(), &own["tiles"][0][2]);
    let [there, not] = [format!("{file}/-1.0/{version}"), format!("{file}/7.7/1")].map(|own| at_a.fetch(&own));
    at_a.until(|own| own.files[&there].ended.is_some() && own.files[&not].ended.is_some()).await;
    assert!(at_a.files[&there].bytes.starts_with(b"\x89PNG") && at_a.files[&not].ended.as_ref().unwrap().is_err());

    // What it's asked for isn't said by anyone in the console
    choose(&at_a, "pages", "overview");
    at_a.until(|own| !own.all("PaperConsole").is_empty()).await;
    let stream = console(&mut at_a).await;
    prints(&mut at_a, stream, "Ash joined the game").await;
    assert!(!printed(&at_a, stream).contains("entity data"));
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
    leave(&at_a);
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
    begin(&mut at_a, " Island ").await;
    press_ready(&mut at_a, "next").await;
    // The newest that's ready is chosen, and those that aren't come when asked for
    at_a.until(|own| version(own) == Some("1.21.4".into())).await;
    assert!(!has(&at_a, "1.21.9-rc1"));
    at_a.act("PaperCheckbox", |own| own["key"] == "early", "onChange", true.into());
    at_a.until(|own| has(own, "1.21.9-rc1")).await;
    choose(&at_a, "version", "1.21.4");
    at_a.until(|own| version(own) == Some("1.21.4".into())).await;
    press_ready(&mut at_a, "next").await;

    // There's no Java for it, and the registry has none
    at_a.until(|own| has(own, "Couldn't get Java 21")).await;
    let files = b.dir.path().join("files").join(ID);
    let settings = || store::load::<Value>(&b.dir.path().join("configs").join(format!("{ID}.json"))).unwrap().unwrap();
    let saved = settings();
    let folder = files.join(saved["servers"][0]["directory"].as_str().unwrap());
    assert!(saved["servers"].as_array().unwrap().len() == 1 && saved["servers"][0]["name"] == "Island" && !folder.exists(), "{saved:#}");
    put_java(b.dir.path());
    at_a.act("PaperError", |own| own["action"] != "", "onAction", Value::Null);
    press_ready(&mut at_a, "next").await;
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

    // It gets other software all at once, or not at all
    let names = || {
        let mut all: Vec<_> = fs::read_dir(&folder).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        all.sort();
        all
    };
    let before = names();
    choose(&at_a, "pages", "versions");
    at_a.until(|own| has(own, "Installed: Paper 1.21.4") && version(own) == Some("1.21.4".into())).await;
    // The same again keeps what's there
    fs::write(folder.join("server.jar"), "broken").unwrap();
    press_soon(&mut at_a, "Reinstall Paper 1.21.4").await;
    at_a.until(|own| has(own, "Worlds, plugins, mods and settings are kept.")).await;
    press(&at_a, "Reinstall");
    soon(|| fs::read_to_string(folder.join("server.jar")).is_ok_and(|own| own == "a server")).await;
    at_a.until(|own| own.all("PaperModal").is_empty()).await;
    assert_eq!(names(), before);
    choose(&at_a, "version", "1.21.3");
    press_soon(&mut at_a, "Switch to Paper 1.21.3").await;
    at_a.until(|own| has(own, "Switch version?") && has(own, "1.21.3 is older than 1.21.4")).await;
    press(&at_a, "Switch anyway");
    at_a.until(|own| has(own, "Couldn't switch versions")).await;
    assert_eq!((names(), &settings()["servers"][0]["settings"]["version"]), (before.clone(), &"1.21.4".into()));
    press(&at_a, "Dismiss");
    at_a.until(|own| own.all("PaperModal").is_empty()).await;

    // The next has a port of its own
    leave(&at_a);
    begin(&mut at_a, "Cabin").await;
    software(&mut at_a, "paper", "1.21.4").await;
    press_ready(&mut at_a, "next").await;
    at_a.until(|own| has(own, "\"Start\"")).await;
    let folder = files.join(settings()["servers"][1]["directory"].as_str().unwrap());
    assert_eq!(fs::read_to_string(folder.join("server.properties")).unwrap(), "server-port=25566\n");
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn players_of_another_computer_are_let_in_and_sent_away() {
    let (a, b) = (host("a"), host("b"));
    let services = accounts().await;
    let urls = json!({ID: {"mojang-accounts": services, "mojang-sessions": services, "minecraft-textures": services}});
    fs::write(b.computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let settings = b.server.join("server.properties");
    fs::write(&settings, fs::read_to_string(&settings).unwrap() + "white-list=true\n").unwrap();
    let list = |file: &str| serde_json::from_slice::<Value>(&fs::read(b.server.join(file)).unwrap()).unwrap();
    // One that was there before
    let old = "00000000-0000-4000-8000-000000000009";
    let stats = json!({"stats": {"minecraft:custom": {"minecraft:play_time": 20 * 3720, "minecraft:walk_one_cm": 250_000}}});
    for (file, text) in [("stats", stats.to_string()), ("playerdata", "their things".into())] {
        let folder = b.server.join("world").join(file);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(format!("{old}.{}", if file == "stats" { "json" } else { "dat" })), text).unwrap();
    }
    fs::write(b.server.join("usercache.json"), json!([{"uuid": old, "name": "Cedar"}]).to_string()).unwrap();

    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    at_a.until(|own| own.all("PaperMediaCard").len() == 2 && has(own, "Server b")).await;
    show(&at_a, "Server b");
    at_a.until(|own| has(own, "no one can join")).await;

    // Stopped, its files are changed
    let allow = async |window: &mut Window, button: &str, name: &str| {
        press(window, button);
        window.until(|own| !own.all("PaperModal").is_empty()).await;
        window.act("PaperInput", |own| own["key"] == "username", "onInput", name.into());
        window.act("PaperInput", |own| own["key"] == "username", "onSubmit", Value::Null);
    };
    press(&at_a, "Add players");
    at_a.until(|own| has(own, "\"Whitelist\"") && has(own, "No players yet") && own.all("PaperConsole").is_empty()).await;
    allow(&mut at_a, "Whitelist", "no one").await;
    at_a.until(|own| own.all("PaperInput").iter().any(|own| own["error"].as_str().unwrap().contains("Usernames are"))).await;
    at_a.act("PaperInput", |own| own["key"] == "username", "onInput", "nobody".into());
    at_a.act("PaperInput", |own| own["key"] == "username", "onSubmit", Value::Null);
    at_a.until(|own| own.toasts.iter().any(|toast| format!("{toast:?}").contains("No Minecraft account is named “nobody”"))).await;
    at_a.toasts.clear();
    at_a.act("PaperInput", |own| own["key"] == "username", "onInput", "ash".into());
    at_a.act("PaperInput", |own| own["key"] == "username", "onSubmit", Value::Null);
    // It shows whoever was added
    let ash = "00000000-0000-4000-8000-000000000003";
    at_a.until(|own| own.all("PaperModal").is_empty() && has(own, "Kick") && has(own, "Cedar")).await;
    assert_eq!(list("whitelist.json"), json!([{"uuid": ash, "name": "Ash"}]));
    assert!(has(&at_a, "Offline (2)") && has(&at_a, "Played 1h 2m"));
    at_a.until(|own| has(own, "Couldn't look up the head") && has(own, "Ash's head could not be loaded: 127.0.0.1")).await;
    choose(&at_a, "pages", "overview");
    at_a.until(|own| !own.all("PaperConsole").is_empty()).await;
    assert!(!has(&at_a, "no one can join"));

    // Someone can be kept out before it starts again
    choose(&at_a, "pages", "players");
    at_a.until(|own| has(own, "Cedar")).await;
    choose(&at_a, "all", old);
    at_a.until(|own| has(own, "2.5 km")).await;
    press(&at_a, "Ban");
    at_a.until(|own| has(own, "Ban Cedar?")).await;
    at_a.act("PaperInput", |own| own["key"] == "why", "onInput", "Rude".into());
    at_a.act("PaperInput", |own| own["key"] == "why", "onSubmit", Value::Null);
    at_a.until(|own| has(own, "Ban reason: Rude")).await;
    let banned = list("banned-players.json");
    assert_eq!((&banned[0]["uuid"], &banned[0]["name"], &banned[0]["reason"]), (&json!(old), &json!("Cedar"), &json!("Rude")));
    at_a.act("PaperChip", |own| own["children"] == "Banned", "onClick", Value::Null);
    at_a.until(|own| own.all("PaperListItem").iter().all(|own| own["value"] != ash)).await;
    at_a.act("PaperChip", |own| own["children"] == "All", "onClick", Value::Null);
    at_a.until(|own| own.all("PaperListItem").iter().any(|own| own["value"] == ash)).await;
    press(&at_a, "Pardon");
    soon(|| list("banned-players.json") == json!([])).await;

    // Someone's data goes in the trash
    press(&at_a, "Delete");
    at_a.until(|own| has(own, "Delete Cedar's data")).await;
    press(&at_a, "Delete Data");
    at_a.until(|own| has(own, "Offline (1)")).await;
    let trash = fs::read_dir(&b.server).unwrap().map(|own| own.unwrap()).find(|own| own.file_name().to_string_lossy().starts_with(".trash-")).unwrap();
    assert_eq!(fs::read_to_string(trash.path().join(format!("world/playerdata/{old}.dat"))).unwrap(), "their things");

    // Running, the server changes them
    choose(&at_a, "pages", "overview");
    at_a.until(|own| has(own, "\"Start\"")).await;
    press(&at_a, "Start");
    at_a.until(|own| has(own, "Mojang requires")).await;
    press(&at_a, "Accept & Start");
    at_a.until(|own| has(own, "0 / 20")).await;
    at_a.act("PaperConsole", |_| true, "onCommand", "Ash joined the game".into());
    choose(&at_a, "pages", "players");
    at_a.until(|own| has(own, "Online (1)")).await;
    choose(&at_a, "all", ash);
    at_a.until(|own| own.all("PaperStatTile").iter().any(|tile| tile["value"] == "14")).await;
    allow(&mut at_a, "Whitelist", "Birch").await;
    at_a.until(|own| own.all("PaperModal").is_empty() && has(own, "Birch")).await;
    assert_eq!(list("whitelist.json")[0]["name"], "Birch");

    // What it answers otherwise is an error, and what it only writes counts
    choose(&at_a, "all", ash);
    at_a.until(|own| own.all("PaperToggle").iter().any(|toggle| toggle["key"] == "players.operator")).await;
    at_a.act("PaperToggle", |own| own["key"] == "players.operator", "onChange", true.into());
    at_a.until(|own| own.toasts.iter().any(|toast| format!("{toast:?}").contains("The server refused: No player was found"))).await;
    at_a.toasts.clear();
    at_a.until(|own| own.all("PaperButton").iter().any(|button| button["children"].to_string().contains("\"Ban\""))).await;
    press(&at_a, "Ban");
    at_a.until(|own| has(own, "Ban Ash?")).await;
    // It can't be made to do something else
    at_a.act("PaperInput", |own| own["key"] == "why", "onInput", "Rude\nstop".into());
    at_a.act("PaperInput", |own| own["key"] == "why", "onSubmit", Value::Null);
    at_a.until(|own| has(own, "Ban reason: Rude") && has(own, "Pardon")).await;
    press(&at_a, "Kick");
    at_a.until(|own| has(own, "Kick Ash?")).await;
    at_a.act("PaperInput", |own| own["key"] == "why", "onSubmit", Value::Null);
    at_a.until(|own| !has(own, "Online (1)") && has(own, "Offline (")).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn options_are_set_from_another_computer_and_kept_from_a_server_that_runs() {
    let (a, b) = (host("a"), host("b"));
    let file = b.server.join("server.properties");
    let properties = || fs::read_to_string(&file).unwrap();
    fs::write(&file, properties() + "white-list=true\nmax-players=many\n").unwrap();
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    at_a.until(|own| own.all("PaperMediaCard").len() == 2 && has(own, "Server b")).await;
    show(&at_a, "Server b");
    at_a.until(|own| has(own, "\"options\"")).await;
    choose(&at_a, "pages", "options");
    at_a.until(|own| own.all("PaperInput").iter().any(|own| own["key"] == "max-players" && own["value"] == "many")).await;
    let set = |window: &Window, kind: &str, option: &str, value: Value| {
        window.act(kind, |own| own["key"] == option, if kind == "PaperSelectMenu" { "onValueChange" } else { "onChange" }, value);
    };

    // What it can't be stays where it was typed
    set(&at_a, "PaperInput", "max-players", "0".into());
    at_a.until(|own| own.all("PaperInput").iter().any(|own| own["value"] == "0" && own["error"].as_str().unwrap().contains("at least 1"))).await;
    assert!(properties().contains("max-players=many"));
    set(&at_a, "PaperInput", "max-players", "30".into());
    at_a.until(|own| !has(own, "many") && !has(own, "at least 1")).await;
    soon(|| properties().starts_with("#Mine\n") && properties().contains("max-players=30\n")).await;
    // A world keeps this to itself, so the server is told too once it runs
    set(&at_a, "PaperSelectMenu", "difficulty", "hard".into());
    soon(|| properties().contains("difficulty=hard\n")).await;

    choose(&at_a, "pages", "overview");
    let stream = console(&mut at_a).await;
    press(&at_a, "Start");
    at_a.until(|own| has(own, "Mojang requires")).await;
    press(&at_a, "Accept & Start");
    prints(&mut at_a, stream, "INFO]: difficulty hard").await;
    at_a.until(|own| has(own, "0 / 20")).await;

    // What's set now is held from it, whatever it writes itself
    choose(&at_a, "pages", "options");
    at_a.until(|own| has(own, "Difficulty, Game Mode and Whitelist apply now")).await;
    set(&at_a, "PaperInput", "max-players", "40".into());
    set(&at_a, "PaperToggle", "white-list", false.into());
    soon(|| properties().contains("white-list=false")).await;
    at_a.until(|own| own.all("PaperInput").iter().any(|own| own["value"] == "40") && !has(own, "\"checked\":true,\"disabled\":false,\"key\":\"white-list\""))
        .await;
    assert!(properties().contains("max-players=30\n"));
    choose(&at_a, "pages", "advanced");
    at_a.until(|own| own.all("PaperRange").iter().any(|own| own["value"] == 0.5)).await;
    set(&at_a, "PaperRange", "ramGB", 1.5.into());
    at_a.until(|own| own.all("PaperRange").iter().any(|own| own["value"] == 1.5)).await;
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Stop").await;
    soon(|| properties().contains("max-players=40\n") && properties().contains("white-list=false")).await;
    press_soon(&mut at_a, "Start").await;
    soon(|| fs::read_to_string(b.server.join("args")).unwrap().contains("-Xmx1536M")).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn what_the_software_keeps_in_its_own_files_is_set_from_another_computer() {
    let (a, b) = (host("a"), host("b"));
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| has(own, "\"loader\"")).await;
    choose(&at_a, "pages", "loader");
    at_a.until(|own| has(own, "Settings not created yet")).await;

    // They're there once the server ran
    let file = b.server.join("spigot.yml");
    let text = "# Mine\nworld-settings:\n  default:\n    merge-radius:\n      item: 0.5\n    max-tnt-per-tick: 100.0\n";
    fs::write(&file, text).unwrap();
    let input = |own: &Window, key: &str| own.all("PaperInput").into_iter().find(|own| own["key"] == key);
    at_a.until(|own| input(own, "spigot.max-tnt-per-tick").is_some_and(|own| own["value"] == "100" && own["error"] == "")).await;
    let set = |own: &Window, value: &str| own.act("PaperInput", |own| own["key"] == "spigot.max-tnt-per-tick", "onChange", value.into());
    set(&at_a, "many");
    at_a.until(|own| input(own, "spigot.max-tnt-per-tick").unwrap()["error"].as_str().unwrap().contains("whole number")).await;
    assert_eq!(fs::read_to_string(&file).unwrap(), text);
    set(&at_a, "20");
    soon(|| fs::read_to_string(&file).unwrap() == text.replace("100.0", "20")).await;
    at_a.until(|own| input(own, "spigot.max-tnt-per-tick").is_some_and(|own| own["value"] == "20" && own["error"] == "")).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn players_of_bedrock_are_let_in_from_another_computer_and_shut_out_again() {
    let (a, b) = (host("a"), host("b"));
    // Geyser is where Modrinth has it, and Floodgate for Paper only where its makers do
    let (geyser, floodgate) = (plugin("Geyser-Spigot", "2.12.1"), plugin("floodgate", "2.2.5"));
    let sha256: String = Sha256::digest(&floodgate).iter().map(|own| format!("{own:02x}")).collect();
    let made = a.computer.dir.path().join("geyser");
    fs::write(&made, &geyser).unwrap();
    let sum = fetch::sha512(&made).unwrap();
    let library = service(move |own, path| {
        let version = json!({
            "id": "g1", "project_id": "wKkoqHrH", "version_number": "2.12.1", "version_type": "release", "loaders": ["paper", "spigot"],
            "game_versions": ["1.21.4"], "date_published": "2026-01-01T00:00:00Z", "dependencies": [],
            "files": [{"url": format!("{own}/files/g1"), "filename": "Geyser-Spigot.jar", "primary": true, "hashes": {"sha512": sum}}],
        });
        let text = |value: Value| value.to_string().into_bytes();
        Some(match path.split('?').next()? {
            "/api/project/wKkoqHrH/version" => text(json!([version])),
            "/api/version_files" | "/api/version_files/update" => text(json!({})),
            "/api/projects" => text(json!([])),
            "/files/g1" => geyser.clone(),
            "/geyser/projects/floodgate/versions/latest/builds/latest" => {
                text(json!({"version": "2.2.5", "build": 143, "downloads": {"spigot": {"name": "floodgate-spigot.jar", "sha256": sha256}}}))
            }
            "/geyser/projects/floodgate/versions/2.2.5/builds/143/downloads/spigot" => floodgate.clone(),
            _ => return None,
        })
    })
    .await;
    let urls =
        json!({ID: {"modrinth": format!("{library}/api"), "modrinth-files": format!("{library}/files"), "geysermc-downloads": format!("{library}/geyser")}});
    fs::write(b.computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let (jars, config) = (["Geyser-Spigot.jar", "floodgate-spigot.jar"], b.server.join("plugins/Geyser-Spigot/config.yml"));
    let here = || jars.map(|own| b.server.join("plugins").join(own).exists());

    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| has(own, "\"crossplay\"")).await;
    choose(&at_a, "pages", "crossplay");
    at_a.until(|own| has(own, "Bedrock players can join.")).await;
    let switch = |own: &Window, on: bool| own.act("PaperToggle", |own| own["key"] == "", "onChange", on.into());
    switch(&at_a, true);
    at_a.until(|own| has(own, ":19132") && !has(own, "Turning on")).await;
    assert_eq!(here(), [true; 2]);
    let text = fs::read_to_string(&config).unwrap();
    assert!(text.contains("auth-type: floodgate") && text.contains("webrtc-port: 19133"), "{text}");
    assert!(fs::read_to_string(b.server.join("server.properties")).unwrap().contains("enforce-secure-profile=false"));

    // Its ports are its own, or it doesn't start
    let set = |own: &Window, value: u16| own.act("PaperInput", |own| own["key"] == "geyser.port", "onChange", value.to_string().into());
    set(&at_a, b.port);
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("is the Java server's port"))).await;
    at_a.toasts.clear();
    let taken = UdpSocket::bind("0.0.0.0:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    set(&at_a, port);
    at_a.until(|own| has(own, &format!(":{port}"))).await;
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Start").await;
    press_soon(&mut at_a, "Accept & Start").await;
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains(&format!("Minecraft Bedrock can't use port {port}")))).await;
    drop(taken);
    // A program that another test starts just then has it open too, until it runs
    for _ in 0..50 {
        at_a.toasts.clear();
        press_soon(&mut at_a, "Start").await;
        at_a.until(|own| has(own, "0 / 20") || !own.toasts.is_empty()).await;
        if at_a.toasts.is_empty() {
            break;
        }
    }
    assert!(has(&at_a, "0 / 20"), "{:?}", at_a.toasts);

    // How it was set stays for the next time
    choose(&at_a, "pages", "crossplay");
    at_a.until(|own| has(own, "Applies after a restart")).await;
    switch(&at_a, false);
    at_a.until(|own| !has(own, "Bedrock address") && !has(own, "Turning off")).await;
    assert!(here() == [false; 2] && fs::read_to_string(&config).unwrap().contains(&format!("port: {port}")));
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn players_of_bedrock_are_known_by_what_they_are_called_there() {
    let (a, b) = (host("a"), host("b"));
    let services = service(|_, path| {
        let text = |value: Value| value.to_string().into_bytes();
        Some(match path {
            "/xbox/xuid/Oak%20Leaf" => text(json!({"xuid": 2535436289558467_u64})),
            "/xbox/gamertag/2535436289558467" => text(json!({"gamertag": "Oak Leaf"})),
            "/xbox/gamertag/5" => text(json!({"gamertag": "New Elm"})),
            "/skin/2535436289558467" => text(json!({"texture_id": "abc1"})),
            "/skin/5" => text(json!({})),
            "/texture/abc1" => fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/icon.png")).unwrap(),
            "/session/minecraft/profile/00000000000040008000000000000009" => text(json!({"name": "Cypress"})),
            _ => return None,
        })
    })
    .await;
    let urls = json!({ID: {"geysermc-api": services, "mojang-accounts": services, "mojang-sessions": services, "minecraft-textures": services}});
    fs::write(b.computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    // One of each edition was there before, and has another name by now
    let (oak, elm, cedar) = ("00000000-0000-0000-0009-01f74363c7c3", "00000000-0000-0000-0000-000000000005", "00000000-0000-4000-8000-000000000009");
    fs::create_dir_all(b.server.join("world/stats")).unwrap();
    for id in [elm, cedar] {
        fs::write(b.server.join(format!("world/stats/{id}.json")), json!({"stats": {"minecraft:custom": {}}}).to_string()).unwrap();
    }
    fs::write(b.server.join("usercache.json"), json!([{"uuid": cedar, "name": "Cedar"}]).to_string()).unwrap();
    let list = |file: &str| fs::read(b.server.join(file)).map_or(Value::Null, |own| serde_json::from_slice::<Value>(&own).unwrap_or_default());

    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| has(own, "\"players\"")).await;
    choose(&at_a, "pages", "players");
    at_a.until(|own| has(own, "Cypress")).await;
    let typed = |own: &Window, name: &str| {
        own.act("PaperInput", |own| own["key"] == "username", "onInput", name.into());
        own.act("PaperInput", |own| own["key"] == "username", "onSubmit", Value::Null);
    };
    let wrong = |own: &Window, words: &str| own.all("PaperInput").iter().any(|own| own["error"].as_str().unwrap().contains(words));
    press(&at_a, "Whitelist");
    at_a.until(|own| has(own, "Add to whitelist")).await;
    assert!(!has(&at_a, "Bedrock"), "nothing lets them in");
    typed(&at_a, ".Oak_Leaf");
    at_a.until(|own| wrong(own, "Usernames are")).await;
    press(&at_a, "Cancel");

    let plugins = b.server.join("plugins");
    fs::create_dir_all(&plugins).unwrap();
    fs::write(plugins.join("floodgate-spigot.jar"), plugin("floodgate", "2.2.5")).unwrap();
    // It's read again when someone looks for the first time in a while
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Start").await;
    press_soon(&mut at_a, "Accept & Start").await;
    at_a.until(|own| has(own, "0 / 20")).await;
    at_a.act("PaperConsole", |_| true, "onCommand", "Ash joined the game".into());
    choose(&at_a, "pages", "players");
    at_a.until(|own| has(own, "Online (1)") && has(own, ".New_Elm")).await;
    press(&at_a, "Whitelist");
    at_a.until(|own| own.all("PaperSelectorItem").len() == 2).await;
    at_a.act("PaperSelector", |_| true, "onValueChange", "bedrock".into());
    at_a.until(|own| has(own, "Gamertag")).await;
    typed(&at_a, "Oak!");
    at_a.until(|own| wrong(own, "Gamertags are")).await;
    // The server is only told of those who exist
    typed(&at_a, "Nobody");
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("no Xbox account named"))).await;
    at_a.toasts.clear();
    typed(&at_a, "Oak Leaf");
    at_a.until(|own| own.all("PaperModal").is_empty() && has(own, "\"Bedrock\"") && has(own, "only a Bedrock player who has joined once")).await;
    assert_eq!(list("whitelist.json"), json!([{"uuid": oak, "name": ".Oak_Leaf"}]));
    at_a.until(|own| own.all("PaperAvatar").iter().any(|own| own["alt"] == ".Oak_Leaf" && own["src"] != "")).await;

    // A running server can't make them an operator before it has seen them
    let set = |own: &Window, key: &str, on: bool| own.act("PaperToggle", |own| own["key"] == key, "onChange", on.into());
    set(&at_a, "players.operator", true);
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains(".Oak_Leaf has not joined this server yet"))).await;
    at_a.toasts.clear();
    set(&at_a, "players.whitelisted", false);
    soon(|| list("whitelist.json") == json!([])).await;

    // Stopped, both are written by hand
    choose(&at_a, "pages", "overview");
    at_a.until(|own| !own.all("PaperConsole").is_empty()).await;
    at_a.act("PaperConsole", |_| true, "onCommand", "Ash left the game".into());
    at_a.until(|own| has(own, "0 / 20")).await;
    press_soon(&mut at_a, "Stop").await;
    at_a.until(|own| has(own, "\"Start\"")).await;
    choose(&at_a, "pages", "players");
    press_soon(&mut at_a, "Whitelist").await;
    at_a.until(|own| own.all("PaperSelectorItem").len() == 2).await;
    at_a.act("PaperSelector", |_| true, "onValueChange", "bedrock".into());
    typed(&at_a, ".Oak Leaf");
    at_a.until(|own| own.all("PaperModal").is_empty() && has(own, "\"Bedrock\"")).await;
    set(&at_a, "players.operator", true);
    soon(|| list("ops.json") == json!([{"uuid": oak, "name": ".Oak_Leaf", "level": 4, "bypassesPlayerLimit": false}])).await;
    assert_eq!(list("whitelist.json"), json!([{"uuid": oak, "name": ".Oak_Leaf"}]));
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn the_rules_of_a_world_are_set_from_another_computer_in_all_of_its_dimensions() {
    let (a, b) = (host("a"), host("b"));
    let told = || fs::read_to_string(b.server.join("rules")).unwrap_or_default();
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| has(own, "\"gamerules\"")).await;
    choose(&at_a, "pages", "gamerules");
    // Until there's a world, they're as in a new one
    let is = |window: &Window, kind: &str, rule: &str, value: Value| {
        window.all(kind).iter().any(|own| own["key"] == rule && own[if kind == "PaperToggle" { "checked" } else { "value" }] == value)
    };
    at_a.until(|own| is(own, "PaperToggle", "advance_time", true.into()) && is(own, "PaperToggle", "keep_inventory", false.into())).await;

    // Paper has rules for each dimension
    for world in ["world", "world_nether"] {
        fs::create_dir_all(b.server.join(world)).unwrap();
        fs::write(b.server.join(world).join("level.dat"), level(&[("keepInventory", "false"), ("maxEntityCramming", "20")])).unwrap();
    }
    choose(&at_a, "pages", "overview");
    at_a.until(|own| own.all("PaperButton").iter().any(|own| own["children"].to_string().contains("\"Start\""))).await;
    choose(&at_a, "pages", "gamerules");
    at_a.until(|own| has(own, "Keep Inventory") && is(own, "PaperInput", "max_entity_cramming", "20".into())).await;
    let set = |window: &Window, kind: &str, rule: &str, value: Value| window.act(kind, |own| own["key"] == rule, "onChange", value);

    // Stopped, it's told once it runs
    set(&at_a, "PaperToggle", "keep_inventory", true.into());
    at_a.until(|own| is(own, "PaperToggle", "keep_inventory", true.into())).await;
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Start").await;
    press_soon(&mut at_a, "Accept & Start").await;
    soon(|| told() == "gamerule keepInventory true\nexecute in minecraft:the_nether run gamerule keepInventory true\n").await;
    at_a.until(|own| has(own, "0 / 20")).await;

    // While it runs, what it says counts, whoever changed it
    choose(&at_a, "pages", "gamerules");
    at_a.until(|own| is(own, "PaperToggle", "keep_inventory", true.into())).await;
    set(&at_a, "PaperInput", "max_entity_cramming", "many".into());
    at_a.until(|own| has(own, "must be a whole number")).await;
    set(&at_a, "PaperInput", "max_entity_cramming", "8".into());
    at_a.until(|own| is(own, "PaperInput", "max_entity_cramming", "8".into())).await;
    soon(|| told().ends_with("gamerule maxEntityCramming 8\nexecute in minecraft:the_nether run gamerule maxEntityCramming 8\n")).await;
    choose(&at_a, "pages", "overview");
    console(&mut at_a).await;
    type_in(&at_a, "gamerule keepInventory false");
    choose(&at_a, "pages", "gamerules");
    at_a.until(|own| is(own, "PaperToggle", "keep_inventory", false.into())).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

/// The backups that are listed.
fn saved(window: &Window) -> Vec<Value> {
    let list = window.all("PaperSettingList").into_iter().find(|list| list["key"] == "saved").unwrap_or_default();
    list["children"].as_array().into_iter().flatten().map(|item| item["PaperSettingItem"].clone()).collect()
}

#[tokio::test]
async fn a_server_is_backed_up_while_it_runs_and_comes_back_here_or_elsewhere() {
    let (a, mut b) = (Computer::start("a", PROGRAM), host("b"));
    let (mut at_a, mut at_b) = (a.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    let world = b.server.join("world.dat");
    let content = || fs::read_to_string(&world).unwrap_or_default();
    fs::write(&world, "first\n").unwrap();
    at_a.open();
    at_a.until(|own| has(own, "Server b")).await;
    show(&at_a, "Server b");
    press_soon(&mut at_a, "Start").await;
    press_soon(&mut at_a, "Accept & Start").await;
    at_a.until(|own| has(own, "0 / 20")).await;

    // What it writes after it was copied isn't in it
    choose(&at_a, "pages", "backups");
    at_a.until(|own| has(own, "Choose where backups go, then back up the server.")).await;
    press(&at_a, "Back Up Now");
    at_a.until(|own| has(own, "Where should Game Server backups go?")).await;
    press(&at_a, "Use this location");
    at_a.until(|own| saved(own).len() == 1 && has(own, "Backed up the server (")).await;
    assert!(saved(&at_a)[0]["description"].as_str().unwrap().starts_with("Made by hand · "));
    soon(|| content() == "first\nflushed\nlater\n").await;
    press(&at_a, "Restore");
    at_a.until(|own| has(own, "The server stops, and its whole folder")).await;
    at_a.act("PaperButton", |button| button["key"] == "sure", "onClick", Value::Null);
    at_a.until(|own| has(own, "Restored the backup from ")).await;
    assert_eq!(content(), "first\nflushed\n");
    // It started again. The file with that is as it was, too
    soon(|| fs::read_to_string(b.server.join("args")).unwrap_or_default().lines().count() == 2).await;

    // One that's due is made without anyone looking
    at_a.act("PaperToggle", |own| own["key"] == "routine", "onChange", true.into());
    at_a.until(|own| saved(own).len() == 2 && has(own, "Next routine backup: ")).await;
    assert!(!saved(&at_a)[0]["description"].as_str().unwrap().contains("Made by hand"));
    at_a.act("PaperSelectMenu", |own| own["key"] == "backups.keep", "onValueChange", "1".into());
    let settings = b.computer.dir.path().join("configs").join(format!("{ID}.json"));
    let schedule = || store::load::<Value>(&settings).unwrap().unwrap()["servers"][0]["backupSchedule"].clone();
    soon(|| schedule()["keep"] == 1).await;
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Stop").await;
    at_a.until(|own| has(own, "\"offline\"")).await;
    drop(at_b);
    b.computer.stop();
    let mut all = store::load::<Value>(&settings).unwrap().unwrap();
    let before = schedule()["last"]["at"].clone();
    all["servers"][0]["backupSchedule"]["nextRunAt"] = json!("2026-01-01T00:00:00Z");
    store::save(&settings, &all).unwrap();
    b.computer.again();
    soon(|| schedule()["last"]["at"] != before).await;
    assert_eq!(schedule()["last"]["ok"], true, "{}", schedule());
    choose(&at_a, "pages", "backups");
    at_a.until(|own| saved(own).len() == 2 && !own.shown.to_string().contains("\"disabled\":true")).await;
    assert!(saved(&at_a)[1]["description"].as_str().unwrap().contains("Made by hand"), "the routine one before is gone");

    // Another computer makes a server of it
    leave(&at_a);
    press_soon(&mut at_a, "New server").await;
    press_soon(&mut at_a, "From a Backup").await;
    at_a.until(|own| own.all("PaperList").iter().any(|own| own["key"] == "server")).await;
    choose(&at_a, "server", "one");
    at_a.until(|own| own.all("PaperInput").iter().any(|own| own["value"] == "Server b")).await;
    let first = at_a.all("PaperSelectMenu").into_iter().find(|own| own["key"] == "backup").unwrap()["children"][1]["PaperSelectMenuItem"]["value"].clone();
    at_a.act("PaperSelectMenu", |own| own["key"] == "backup", "onValueChange", first);
    at_a.act("PaperInput", |own| own["value"] == "Server b", "onInput", "Copy".into());
    press_soon(&mut at_a, "Restore").await;
    at_a.until(|own| has(own, "Start") && has(own, "\"Copy\"")).await;
    let list = store::load::<Value>(&a.dir.path().join("configs").join(format!("{ID}.json"))).unwrap().unwrap();
    let own = &list["servers"][0];
    assert_eq!((&own["name"], &own["game"], &own["settings"]["version"]), (&json!("Copy"), &json!("minecraft"), &json!("1.21.4")));
    let folder = a.dir.path().join("files").join(ID).join(own["directory"].as_str().unwrap());
    assert_eq!(fs::read_to_string(folder.join("world.dat")).unwrap(), "first\nflushed\n");
    assert!(!a.dir.path().join("files").join(ID).join(".restoring/one").exists());
}

#[tokio::test]
async fn backups_on_a_computer_that_starts_again_are_read_once_it_s_back() {
    let (a, mut b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    press_soon(&mut at_a, "New server").await;
    at_a.until(|own| has(own, "From a Backup")).await;
    // quiet: right after pairing the two still call each other, and that alone would have it looked at again
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    drop(at_b);
    b.stop();
    press(&at_a, "From a Backup");
    at_a.until(|own| has(own, "can't be read")).await;
    b.again();
    at_a.until(|own| has(own, "No backups yet")).await;
}

#[tokio::test]
async fn how_a_server_looks_in_the_games_list_is_changed_from_another_computer() {
    let (a, b) = (host("a"), host("b"));
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    at_a.until(|own| own.all("PaperMediaCard").len() == 2 && has(own, "Server b")).await;
    show(&at_a, "Server b");
    let write = async |window: &mut Window, message: &str| {
        window.until(|own| own.all("PaperButton").iter().any(|button| button["key"] == "message") && own.all("PaperModal").is_empty()).await;
        press(window, "Edit server list message");
        window.until(|own| !own.all("PaperStyledInput").is_empty()).await;
        window.act("PaperStyledInput", |_| true, "onInput", message.into());
    };
    let save = |window: &Window| window.act("PaperButton", |button| button["key"] == "sure", "onClick", Value::Null);
    let motd = || fs::read_to_string(b.server.join("server.properties")).unwrap().lines().find(|line| line.starts_with("motd=")).unwrap().to_owned();
    let icon = b.server.join("server-icon.png");

    // Codes of the game that are typed in are what they stand for, also on the next line
    write(&mut at_a, "§6Isl\u{e9}\n\u{1b}[1mfor all").await;
    at_a.until(|own| own.all("PaperStyledInput")[0]["value"] == "\u{1b}[0;38;2;255;170;0mIsl\u{e9}\n\u{1b}[0;1;38;2;255;170;0mfor all").await;
    assert_eq!(motd(), "motd=Hi from b");
    save(&at_a);
    soon(|| motd() == "motd=\\u00A76Isl\\u00E9\\n\\u00A7lfor all").await;
    let picture = a.computer.dir.path().join("picture.png");
    image::RgbaImage::from_pixel(300, 200, image::Rgba([0, 200, 0, 255])).save(&picture).unwrap();
    let offered = at_a.offer(&[("picture.png", &picture)], &[]);
    at_a.act("PaperAvatar", |own| own["key"] == "icon", "onEdit", serde_json::to_value(&offered).unwrap());
    at_a.until(|own| !own.has_offers()).await;
    soon(|| image::image_dimensions(&icon).is_ok_and(|size| size == (64, 64))).await;

    // While it runs its settings aren't touched, as it writes them itself
    press_soon(&mut at_a, "Start").await;
    press_soon(&mut at_a, "Accept & Start").await;
    at_a.until(|own| has(own, "0 / 20")).await;
    write(&mut at_a, "Later").await;
    save(&at_a);
    at_a.act("PaperAvatar", |own| own["key"] == "icon", "onContextMenu", Value::Null);
    let remove = |own: &Value| own["children"] == "Remove" && own["disabled"] != true;
    at_a.until(|own| own.all("PaperContextMenuItem").iter().any(remove)).await;
    at_a.act("PaperContextMenuItem", remove, "onClick", Value::Null);
    at_b.open();
    show_soon(&mut at_b, "Server b").await;
    at_b.until(|own| has(own, "Later")).await;
    soon(|| !icon.exists()).await;
    assert!(motd().contains("for all"));
    press(&at_a, "Stop");
    soon(|| motd() == "motd=Later").await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn worlds_are_switched_made_and_carried_over_from_another_computer() {
    let (a, b) = (host("a"), host("b"));
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    // As Paper did before 26, the Nether of one is beside it
    let put = |file: &str, content: &[u8]| {
        fs::create_dir_all(b.server.join(file).parent().unwrap()).unwrap();
        fs::write(b.server.join(file), content).unwrap();
    };
    for world in ["world", "Old one", "Old one_nether"] {
        put(&format!("{world}/level.dat"), &level(&[("keepInventory", world)]));
    }
    put("Old one/region/r.0.0.mca", b"built");
    let is = |own: &str| fs::read_to_string(b.server.join("server.properties")).unwrap().lines().any(|line| line == own);
    let card = |window: &Window, name: &str| window.all("PaperMediaCard").into_iter().find(|card| card["title"] == name);
    let active = |window: &Window, name: &str| card(window, name).is_some_and(|card| card.to_string().contains("\"Active\""));
    let sure = |window: &Window| window.act("PaperButton", |button| button["key"] == "sure", "onClick", Value::Null);
    let open = async |window: &mut Window, name: &str| {
        window.until(|own| own.all("PaperModal").is_empty() && card(own, name).is_some()).await;
        show(window, name);
        window.until(|own| !own.all("PaperModal").is_empty()).await;
    };
    let off = |window: &Window, words: &str| {
        let is = |button: &&Value| button["children"].to_string().contains(&format!("\"{words}\""));
        window.all("PaperButton").iter().find(is).is_some_and(|button| button["disabled"] == true)
    };

    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| own.all("PaperList").iter().any(|own| own["key"] == "pages")).await;
    choose(&at_a, "pages", "worlds");
    at_a.until(|own| active(own, "world") && card(own, "Old one").is_some() && card(own, "Old one_nether").is_none()).await;
    assert_eq!(card(&at_a, "Old one").unwrap()["subtitle"], "Overworld · Nether");
    open(&mut at_a, "Old one").await;
    press(&at_a, "Switch to this world");
    at_a.until(|own| active(own, "Old one") && !active(own, "world")).await;
    soon(|| is("level-name=Old one")).await;

    // While it runs, none comes or goes
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Start").await;
    press_soon(&mut at_a, "Accept & Start").await;
    at_a.until(|own| has(own, "0 / 20")).await;
    choose(&at_a, "pages", "worlds");
    at_a.until(|own| has(own, "Stop the server to create or delete worlds.") && off(own, "New World")).await;
    open(&mut at_a, "world").await;
    assert!(off(&at_a, "Delete"));
    // It starts again with another one, and says so when someone's on
    press(&at_a, "Switch and restart");
    at_a.until(|own| active(own, "world") && own.all("PaperModal").is_empty()).await;
    soon(|| is("level-name=world") && fs::read_to_string(b.server.join("args")).unwrap().lines().count() == 2).await;
    choose(&at_a, "pages", "overview");
    at_a.until(|own| has(own, "0 / 20")).await;
    at_a.act("PaperConsole", |_| true, "onCommand", "Ash joined the game".into());
    at_a.until(|own| has(own, "1 / 20")).await;
    choose(&at_a, "pages", "worlds");
    open(&mut at_a, "Old one").await;
    press(&at_a, "Switch and restart");
    at_a.until(|own| has(own, "1 player is online")).await;
    assert!(is("level-name=world"));
    sure(&at_a);
    at_a.until(|own| active(own, "Old one") && own.all("PaperModal").is_empty()).await;
    soon(|| is("level-name=Old one") && fs::read_to_string(b.server.join("args")).unwrap().lines().count() == 3).await;

    // But all of one can be packed
    open(&mut at_a, "Old one").await;
    press(&at_a, "Download");
    at_a.until(|own| !own.saves.is_empty()).await;
    let packed = at_a.fetch(&at_a.saves[0].clone());
    at_a.until(|own| own.files[&packed].ended.is_some()).await;
    assert_eq!(at_a.files[&packed].ended, Some(Ok(())));
    assert_eq!(at_a.files[&packed].info.as_ref().unwrap().name, "Old one.zip");
    let zip = a.computer.dir.path().join("Mine.zip");
    fs::write(&zip, &at_a.files[&packed].bytes).unwrap();
    at_a.act("PaperModal", |_| true, "onClose", Value::Null);

    // One is made as it's wanted, and not under a name that's taken
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Stop").await;
    at_a.until(|own| own.all("PaperButton").iter().any(|own| own["children"].to_string().contains("\"Start\""))).await;
    choose(&at_a, "pages", "worlds");
    press_soon(&mut at_a, "New World").await;
    at_a.until(|own| has(own, "There's already a world that's named this.")).await;
    at_a.act("PaperInput", |own| own["key"] == "name", "onInput", "WORLD".into());
    at_a.until(|own| own.all("PaperInput").iter().any(|own| own["key"] == "name" && own["value"] == "WORLD")).await;
    assert!(has(&at_a, "There's already a world that's named this."));
    at_a.act("PaperInput", |own| own["key"] == "name", "onInput", "Flat land".into());
    at_a.act("PaperInput", |own| own["key"] == "level-seed", "onChange", "-12".into());
    at_a.act("PaperSelectMenu", |own| own["key"] == "level-type", "onValueChange", "flat".into());
    at_a.until(|own| own.all("PaperSelectMenu").iter().any(|own| own["value"] == "flat")).await;
    press(&at_a, "Create");
    at_a.until(|own| active(own, "Flat land") && own.all("PaperModal").is_empty()).await;
    soon(|| is("level-name=Flat land") && is("level-seed=-12") && is("level-type=flat") && is("hardcore=false")).await;

    // A zip from here lands there, whole
    let upload = async |window: &mut Window, files: &[(&str, &Path)], name: &str| {
        press_ready(window, "upload world").await;
        let kind = if files[0].0.contains('/') { "Folder" } else { "Zip file" };
        window.until(|own| own.all("PaperContextMenuItem").iter().any(|own| own["children"] == kind)).await;
        let offered = window.offer(files, &[]);
        window.act("PaperContextMenuItem", |own| own["children"] == kind, "onClick", serde_json::to_value(&offered).unwrap());
        window.until(|own| own.all("PaperInput").iter().any(|own| own["key"] == "name" && own["value"] == name)).await;
        sure(window);
    };
    upload(&mut at_a, &[("Mine.zip", &zip)], "Mine").await;
    at_a.until(|own| card(own, "Mine").is_some()).await;
    assert_eq!(fs::read(b.server.join("Mine/region/r.0.0.mca")).unwrap(), b"built");
    assert_eq!(fs::read(b.server.join("Mine_nether/level.dat")).unwrap(), level(&[("keepInventory", "Old one_nether")]));
    at_a.until(|own| !own.has_offers()).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
    // So does a folder
    let from = a.computer.dir.path().join("level.dat");
    fs::write(&from, level(&[("keepInventory", "Island")])).unwrap();
    upload(&mut at_a, &[("Island/level.dat", &from), ("Island/region/r.0.0.mca", &from)], "Island").await;
    at_a.until(|own| card(own, "Island").is_some() && !own.has_offers()).await;
    assert_eq!(fs::read(b.server.join("Island/region/r.0.0.mca")).unwrap(), fs::read(&from).unwrap());

    let not_one = a.computer.dir.path().join("notes.zip");
    let mut notes = zip::ZipWriter::new(fs::File::create(&not_one).unwrap());
    notes.start_file("notes.txt", zip::write::SimpleFileOptions::default()).unwrap();
    notes.finish().unwrap();
    upload(&mut at_a, &[("Notes.zip", &not_one)], "Notes").await;
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("There's no Minecraft world in it"))).await;
    assert!(!b.server.join("Notes").exists());
    at_a.toasts.clear();

    // What's deleted can come back
    open(&mut at_a, "Mine").await;
    press(&at_a, "Delete");
    at_a.until(|own| has(own, r#"Delete world \"Mine\""#) && has(own, r#"nether directories of \"Mine\" to trash"#)).await;
    sure(&at_a);
    at_a.until(|own| card(own, "Mine").is_none() && has(own, "Recently Deleted")).await;
    assert!(!b.server.join("Mine").exists() && !b.server.join("Mine_nether").exists());
    press(&at_a, "Put Back");
    at_a.until(|own| card(own, "Mine").is_some() && !has(own, "Recently Deleted")).await;
    assert!(b.server.join("Mine/region/r.0.0.mca").exists() && b.server.join("Mine_nether/level.dat").exists());
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn the_logs_of_another_computer_s_server_are_read_and_searched() {
    let (a, b) = (host("a"), host("b"));
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    let logs = b.server.join("logs");
    fs::create_dir(&logs).unwrap();
    let mut old = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    old.write_all(b"[12:00:00 INFO]: Old start\n[12:00:01 ERROR]: Something broke\n\tat its.place\n").unwrap();
    fs::write(logs.join("2026-01-02-1.log.gz"), old.finish().unwrap()).unwrap();
    fs::File::open(logs.join("2026-01-02-1.log.gz")).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
    let latest = logs.join("latest.log");
    fs::write(&latest, "[12:00:00 INFO]: One\nhal").unwrap();
    fs::write(logs.join("notes.txt"), "").unwrap();

    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| own.all("PaperList").iter().any(|own| own["key"] == "pages")).await;
    choose(&at_a, "pages", "logs");
    at_a.until(|own| own.all("PaperSelectMenuItem").len() == 2).await;
    let now = console(&mut at_a).await;
    prints(&mut at_a, now, "One").await;
    assert!(!printed(&at_a, now).contains("hal"));
    // What it goes on to write is there too, and then what it writes when it starts again
    fs::write(&latest, "[12:00:00 INFO]: One\nhalf\n").unwrap();
    prints(&mut at_a, now, "half").await;
    fs::write(&latest, "New\n").unwrap();
    prints(&mut at_a, now, "New").await;
    assert_eq!(printed(&at_a, now).matches("clear").count(), 2);

    let names: Vec<_> = at_a.all("PaperSelectMenuItem").iter().map(|own| own["value"].clone()).collect();
    assert_eq!(names, ["latest.log", "2026-01-02-1.log.gz"]);
    at_a.act("PaperSelectMenu", |own| own["key"] == "which", "onValueChange", names[1].clone());
    at_a.until(|own| own.all("PaperConsole")[0]["file"].to_string().contains("2026")).await;
    let old = console(&mut at_a).await;
    at_a.until(|own| own.files[&old].ended.is_some()).await;
    assert!(printed(&at_a, old).contains("Old start") && printed(&at_a, old).contains(r#"{"type":"error","content":"[12:00:01 ERROR]: Something broke"}"#));
    at_a.act("PaperInput", |own| own["key"] == "find", "onInput", "BROKE".into());
    at_a.until(|own| own.all("PaperConsole")[0]["file"].to_string().contains("BROKE")).await;
    let found = console(&mut at_a).await;
    at_a.until(|own| own.files[&found].ended.is_some()).await;
    assert_eq!(printed(&at_a, found).lines().count(), 2, "{}", printed(&at_a, found));
}

#[tokio::test]
async fn the_files_of_another_computer_s_server_are_changed_by_hand() {
    let (a, b) = (host("a"), host("b"));
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    let is = |file: &str, text: &str| fs::read_to_string(b.server.join(file)).is_ok_and(|own| own == text);
    fs::create_dir(b.server.join("plugins")).unwrap();
    fs::write(b.server.join("plugins/own.yml"), "own").unwrap();
    // A deleted world is on its own page, and someone's deleted things are only here
    for file in [".trash-1-ab/world/level.dat", ".trash-2-cd/world/playerdata/ash.dat"] {
        fs::create_dir_all(b.server.join(file).parent().unwrap()).unwrap();
        fs::write(b.server.join(file), "").unwrap();
    }

    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| own.all("PaperList").iter().any(|own| own["key"] == "pages")).await;
    choose(&at_a, "pages", "files");
    at_a.until(|own| !own.all("PaperFileBrowser").is_empty()).await;
    let list = at_a.fetch(at_a.all("PaperFileBrowser")[0]["list"].as_str().unwrap());
    let file = |path: &str, kind: &str| json!({"path": path, "kind": kind});
    // Something in the menu of a file or a folder
    let does = |window: &Window, menu: &str, icon: &str, value: Value| {
        let own = &window.all("PaperFileBrowser")[0];
        let items = own[menu].as_array().unwrap();
        let item = items.iter().map(|own| &own["PaperContextMenuItem"]).find(|own| own["icon"] == icon).unwrap_or_else(|| panic!("no {icon} in {menu}"));
        window.say(&ViewMessage::Act { on: Action::new(&item["onClick"]), value });
    };
    let there = |window: &Window, path: &str| window.files[&list].rows().is_some_and(|rows| rows.iter().any(|row| row.path == path));
    at_a.until(|own| there(own, "server.jar") && there(own, "plugins") && there(own, ".trash-2-cd")).await;
    assert!(!there(&at_a, ".trash-1-ab"));

    does(&at_a, "spaceMenu", "create_new_folder", json!([]));
    at_a.until(|own| !own.all("PaperModal").is_empty()).await;
    at_a.act("PaperInput", |own| own["key"] == "name", "onSubmit", Value::Null);
    at_a.until(|own| own.all("PaperModal").is_empty() && there(own, "New folder")).await;
    does(&at_a, "folderMenu", "edit", json!([file("New folder", "folder")]));
    at_a.until(|own| own.all("PaperInput").iter().any(|own| own["value"] == "New folder")).await;
    at_a.act("PaperInput", |own| own["key"] == "name", "onInput", "notes".into());
    at_a.act("PaperInput", |own| own["key"] == "name", "onSubmit", Value::Null);
    at_a.until(|own| own.all("PaperModal").is_empty() && there(own, "notes")).await;
    assert!(b.server.join("notes").is_dir() && !b.server.join("New folder").exists());

    // Something from here goes where one of that name is, once it's said what to do about it
    let from = a.computer.dir.path().join("mine.yml");
    fs::write(&from, "mine").unwrap();
    for (answer, now) in [("cancel", "own"), ("keepBoth", "own"), ("replace", "mine")] {
        let offered = at_a.offer(&[("own.yml", &from)], &[]);
        does(&at_a, "folderMenu", "upload", json!({"folder": "plugins", "offered": offered}));
        at_a.until(|own| !own.all("PaperModal").is_empty()).await;
        at_a.act("PaperButton", |own| own["key"] == answer, "onClick", Value::Null);
        at_a.until(|own| own.all("PaperModal").is_empty() && !own.has_offers()).await;
        assert!(is("plugins/own.yml", now), "{answer}");
        assert_eq!(b.server.join("plugins/own 2.yml").exists(), answer != "cancel");
    }

    // One of its own that's let go on another folder goes there, or a copy of it does
    let put = |window: &Window, path: &str, folder: &str, copy: bool| {
        window.act("PaperFileBrowser", |_| true, "onPut", json!({"folder": folder, "files": [file(path, "file")], "copy": copy}));
    };
    put(&at_a, "plugins/own 2.yml", "notes", true);
    soon(|| is("notes/own 2.yml", "mine")).await;
    assert!(is("plugins/own 2.yml", "mine"));
    // The copy is there a moment before it's done, and only one thing is done at a time
    for _ in 0..50 {
        at_a.toasts.clear();
        put(&at_a, "notes/own 2.yml", "", false);
        at_a.until(|own| there(own, "own 2.yml") || !own.toasts.is_empty()).await;
        if at_a.toasts.is_empty() {
            break;
        }
    }
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
    soon(|| is("own 2.yml", "mine") && !b.server.join("notes/own 2.yml").exists()).await;

    // What someone writes doesn't undo what the server wrote since they read it
    let write = |window: &mut Window, now: &str, was: &str| {
        let own = [("now", now), ("was", was)].map(|(name, text)| {
            let path = a.computer.dir.path().join(name);
            fs::write(&path, text).unwrap();
            path
        });
        let offered = window.offer(&[("own.yml", &own[0]), ("own.yml", &own[1])], &[]);
        window.act("PaperFileBrowser", |_| true, "onSave", json!({"file": file("plugins/own.yml", "file"), "offered": offered}));
    };
    write(&mut at_a, "written", "mine");
    at_a.until(|own| !own.has_offers()).await;
    assert!(is("plugins/own.yml", "written") && at_a.toasts.is_empty(), "{:?}", at_a.toasts);
    write(&mut at_a, "written again", "mine");
    // The window says why beside the text
    at_a.until(|own| !own.has_offers()).await;
    assert!(is("plugins/own.yml", "written") && at_a.toasts.is_empty(), "{:?}", at_a.toasts);

    // Nothing of it goes to the trash, so it's asked first
    does(&at_a, "fileMenu", "delete", json!([file("plugins/own 2.yml", "file")]));
    at_a.until(|own| !own.all("PaperModal").is_empty()).await;
    at_a.act("PaperButton", |own| own["key"] == "sure", "onClick", Value::Null);
    at_a.until(|own| own.all("PaperModal").is_empty()).await;
    soon(|| !b.server.join("plugins/own 2.yml").exists()).await;
    assert!(b.server.join("plugins/own.yml").exists() && at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn add_ons_of_another_computer_come_with_what_they_need_and_only_as_they_were_made() {
    let (a, b) = (host("a"), host("b"));
    let mine = a.computer.dir.path();
    let sum = |file: &str, content: &[u8]| {
        fs::write(mine.join(file), content).unwrap();
        fetch::sha512(&mine.join(file)).unwrap()
    };
    let old = plugin("Travel", "1.0");
    let (old_sum, new_sum) = (sum("old", &old), sum("new", &plugin("Travel", "2.0")));
    let (base_sum, other_sum) = (sum("base", &plugin("Base", "5")), sum("other", b"something else"));
    // `travel2` needs `base`, and what's there for `broken` isn't what its maker published
    let library = service(move |own, path| {
        let version = |project: &str, number: &str, day: u8, sum: &str, needs: Value| {
            json!({
                "id": format!("{project}{number}"), "project_id": project, "version_number": format!("{number}.0"), "version_type": "release",
                "loaders": ["paper"], "game_versions": ["1.21.4"], "date_published": format!("2026-01-{day:02}T00:00:00Z"), "dependencies": needs,
                "files": [{"url": format!("{own}/files/{project}{number}"), "filename": format!("{project}-{number}.jar"), "primary": true, "hashes": {"sha512": sum}}],
            })
        };
        let needs = json!([{"project_id": "base", "file_name": null, "dependency_type": "required"}]);
        let (first, travel) = (version("travel", "1", 1, &old_sum, json!([])), version("travel", "2", 2, &new_sum, needs));
        let (base, broken) = (version("base", "5", 3, &base_sum, json!([])), version("broken", "1", 3, &other_sum, json!([])));
        let project = |id: &str, title: &str| json!({"id": id, "slug": id, "title": title, "description": "", "icon_url": null, "downloads": 5, "project_type": "plugin", "license": null});
        let text = |value: Value| value.to_string().into_bytes();
        Some(match path.split('?').next()? {
            "/api/version_files" => text(json!({&*old_sum: first, &*new_sum: travel, &*base_sum: base})),
            "/api/version_files/update" => text(json!({&*old_sum: travel, &*new_sum: travel, &*base_sum: base})),
            "/api/projects" => text(json!([project("travel", "Travel"), project("base", "Base"), project("broken", "Broken")])),
            "/api/version/travel2" => text(travel),
            "/api/version/broken1" => text(broken),
            "/api/project/base/version" => text(json!([base])),
            "/api/project/broken/version" => text(json!([broken])),
            "/api/search" => text(json!({"hits": [{"project_id": "broken", "title": "Broken", "description": "", "author": "Ash", "icon_url": "", "downloads": 5}], "total_hits": 1})),
            "/files/travel2" => plugin("Travel", "2.0"),
            "/files/base5" => plugin("Base", "5"),
            "/files/broken1" => plugin("Broken", "1"),
            _ => return None,
        })
    })
    .await;
    let urls = json!({ID: {"modrinth": format!("{library}/api"), "modrinth-files": format!("{library}/files")}});
    fs::write(b.computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let plugins = b.server.join("plugins");
    fs::create_dir_all(plugins.join("Travel")).unwrap();
    fs::write(plugins.join("my travel.jar"), &old).unwrap();
    let files = || {
        let all = fs::read_dir(&plugins).unwrap().map(|own| own.unwrap().file_name().into_string().unwrap());
        let mut all: Vec<String> = all.collect();
        all.sort();
        all
    };
    // Those it has say which file they are
    let card = |window: &Window, name: &str| {
        window.all("PaperMediaCard").into_iter().find(|own| own["title"] == *name && own["subtitle"].to_string().contains(".jar"))
    };

    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    at_a.until(|own| own.all("PaperList").iter().any(|own| own["key"] == "pages")).await;
    choose(&at_a, "pages", "plugin");

    // The newer one is there instead of the old one, with what it needs by now
    at_a.until(|own| card(own, "Travel").is_some_and(|own| own["subtitle"].as_str().unwrap().contains("my travel.jar · v1"))).await;
    press_ready(&mut at_a, "update my travel.jar").await;
    at_a.until(|own| card(own, "Base").is_some() && card(own, "Travel").is_some_and(|own| own["subtitle"].as_str().unwrap().contains("travel-2.jar · v2")))
        .await;
    assert_eq!(files(), ["Travel", "base-5.jar", "travel-2.jar"]);
    assert_eq!(fs::read(plugins.join("travel-2.jar")).unwrap(), plugin("Travel", "2.0"));
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);

    // So it is when all of them are to be updated
    at_a.until(|own| is_ready(own, "upload")).await;
    fs::write(mine.join("old.jar"), plugin("Travel", "1.0")).unwrap();
    let offered = serde_json::to_value(at_a.offer(&[("travel-1.jar", &mine.join("old.jar"))], &[])).unwrap();
    at_a.act("PaperButton", |own| own["key"] == "upload", "onClick", offered);
    at_a.until(|own| card(own, "Travel").is_some_and(|own| own["subtitle"].as_str().unwrap().contains("travel-1.jar · v1"))).await;
    press_soon(&mut at_a, "Update plugins").await;
    at_a.until(|own| card(own, "Travel").is_some_and(|own| own["subtitle"].as_str().unwrap().contains("travel-2.jar · v2"))).await;
    assert_eq!(files(), ["Travel", "base-5.jar", "travel-2.jar"]);

    // One that isn't what it should be is nowhere
    show_soon(&mut at_a, "Broken").await;
    press_ready(&mut at_a, "install").await;
    press_ready(&mut at_a, "sure").await;
    at_a.until(|own| !own.toasts.is_empty()).await;
    assert_eq!(files().len(), 3);
    at_a.toasts.clear();
    while !at_a.all("PaperModal").is_empty() {
        let open = at_a.all("PaperModal").len();
        at_a.say(&ViewMessage::Act { on: Action::new(&at_a.all("PaperModal")[open - 1]["onClose"]), value: Value::Null });
        at_a.until(|own| own.all("PaperModal").len() < open).await;
    }

    // Files from here, but none if one of them isn't for this
    let upload = async |window: &mut Window, all: &[(&str, &Path)]| {
        window.until(|own| is_ready(own, "upload")).await;
        let offered = serde_json::to_value(window.offer(all, &[])).unwrap();
        window.act("PaperButton", |own| own["key"] == "upload", "onClick", offered);
    };
    fs::write(mine.join("mod.jar"), packed("fabric.mod.json", "{}")).unwrap();
    fs::write(mine.join("own.jar"), plugin("Own", "1")).unwrap();
    upload(&mut at_a, &[("own.jar", &mine.join("own.jar")), ("mod.jar", &mine.join("mod.jar"))]).await;
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("mod.jar is for other server software"))).await;
    assert_eq!(files().len(), 3);
    at_a.toasts.clear();
    upload(&mut at_a, &[("own.jar", &mine.join("own.jar"))]).await;
    at_a.until(|own| card(own, "Own").is_some() && !own.has_offers()).await;

    show(&at_a, "Travel");
    press_ready(&mut at_a, "uninstall").await;
    at_a.until(|own| has(own, "Uninstall travel-2.jar")).await;
    press_ready(&mut at_a, "sure").await;
    at_a.until(|own| card(own, "Travel").is_none()).await;
    // What it keeps for itself stays
    assert_eq!(files(), ["Travel", "base-5.jar", "own.jar"]);
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn a_modpack_is_a_server_s_software_and_goes_without_what_someone_added() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    put_java(b.dir.path());
    let library = island().await;
    let urls = json!({ID: {"modrinth": format!("{library}/api"), "modrinth-files": format!("{library}/files"), "fabric": format!("{library}/fabric")}});
    for own in [&a, &b] {
        fs::write(own.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    }
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    at_a.until(|own| has(own, "No servers yet")).await;
    begin(&mut at_a, "Island").await;
    software(&mut at_a, "fabric", "1.21.4").await;
    press_ready(&mut at_a, "next").await;
    at_a.until(|own| has(own, "\"Start\"")).await;
    choose(&at_a, "pages", "modpacks");
    let release = async |window: &mut Window, own: &str| {
        let is = |menu: &Value| menu["key"] == "release";
        window.until(|now| now.all("PaperSelectMenu").iter().any(is)).await;
        window.act("PaperSelectMenu", is, "onValueChange", own.into());
        window.until(|now| now.all("PaperSelectMenu").iter().any(|menu| is(menu) && menu["value"] == own)).await;
    };

    let settings = || store::load::<Value>(&b.dir.path().join("configs").join(format!("{ID}.json"))).unwrap().unwrap()["servers"][0].clone();
    let folder = b.dir.path().join("files").join(ID).join(settings()["directory"].as_str().unwrap());
    let read = |file: &str| fs::read_to_string(folder.join(file)).unwrap_or_default();
    let is_there = |file: &str| folder.join(file).exists();
    fs::create_dir_all(folder.join("mods")).unwrap();
    fs::write(folder.join("mods/older.jar"), packed("fabric.mod.json", "{}")).unwrap();
    fs::write(folder.join("server.properties"), "difficulty=easy\n").unwrap();
    show_soon(&mut at_a, "Island Pack").await;
    release(&mut at_a, "release1").await;
    at_a.until(|own| has(own, "This replaces the server's mods")).await;
    press_ready(&mut at_a, "sure").await;
    at_a.until(|own| has(own, "Island Pack v1 installed")).await;
    let mods = || {
        let mut all: Vec<_> = fs::read_dir(folder.join("mods")).unwrap().map(|own| own.unwrap().file_name().into_string().unwrap()).collect();
        all.sort();
        all
    };
    assert_eq!((settings()["name"].clone(), settings()["settings"]["modpack"]["versionId"].clone()), (json!("Island"), json!("release1")));
    assert_eq!((mods(), read("config/a.txt"), read("server.jar")), (vec!["first.jar".into(), "lib-x-2.jar".into()], "1".into(), "0.16.9".into()));
    let trashed = |file: &str| fs::read_dir(&folder).unwrap().map(|own| own.unwrap().path()).any(|own| own.join(file).exists() && own != folder.join("mods"));
    assert!(trashed("mods/older.jar"));
    assert!(!is_there("options.txt") && !is_there("ops.json") && !read("server.properties").contains("white-list"));
    assert!(read("server.properties").contains("difficulty=easy"), "a server keeps its own settings");

    // What someone did since stays when the pack is updated, and what it doesn't have anymore goes
    fs::write(folder.join("mods/mine.jar"), packed("fabric.mod.json", "{}")).unwrap();
    let second = || assert_eq!((mods(), read("config/a.txt")), (vec!["mine.jar".into(), "second.jar".into()], "2".into()));
    press_ready(&mut at_a, "packs.changeVersion").await;
    release(&mut at_a, "release2").await;
    at_a.until(|own| has(own, "Mods you added yourself stay.")).await;
    press_ready(&mut at_a, "sure").await;
    at_a.until(|own| has(own, "Island Pack v2 installed")).await;
    second();
    assert!(!is_there("config/only 1.txt") && is_there("config/only 2.txt") && read("server.properties").contains("difficulty=easy"));

    // One that isn't what it should be changes nothing
    press_ready(&mut at_a, "packs.changeVersion").await;
    release(&mut at_a, "release3").await;
    press_ready(&mut at_a, "sure").await;
    at_a.until(|own| has(own, "isn't the file it should be")).await;
    second();
    assert_eq!(settings()["settings"]["modpack"]["versionId"], "release2");
    press_ready(&mut at_a, "cancel").await;
    at_a.until(|own| own.all("PaperModal").is_empty()).await;

    // One from a file replaces all of it, unless it's for other software. The server keeps what's its own
    let index = json!({"formatVersion": 1, "game": "minecraft", "files": [], "dependencies": {"minecraft": "1.21.4", "neoforge": "21.4.1"}});
    let here = a.dir.path().join("a.mrpack");
    let upload = async |window: &mut Window, pack: Vec<u8>, answer: &str| {
        fs::write(&here, pack).unwrap();
        window.until(|own| is_ready(own, "upload")).await;
        let offered = serde_json::to_value(window.offer(&[("Mine.mrpack", &here)], &[])).unwrap();
        window.act("PaperButton", |own| own["key"] == "upload", "onClick", offered);
        window.until(|own| has(own, "Mine.mrpack: Every jar in mods/")).await;
        press_ready(window, answer).await;
        window.until(|own| own.all("PaperModal").is_empty() && !own.has_offers()).await;
    };
    let first = fetch::bytes(&format!("{library}/files/1.mrpack")).await.unwrap();
    upload(&mut at_a, first.clone(), "cancel").await;
    upload(&mut at_a, zipped(&[("modrinth.index.json", &index.to_string())]), "sure").await;
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("built for NeoForge"))).await;
    at_a.toasts.clear();
    second();
    upload(&mut at_a, first, "sure").await;
    at_a.until(|own| has(own, "Island Pack v1 installed") && has(own, "\"Uploaded\"")).await;
    assert!(has(&at_a, "Kept your own ops.json, server.properties instead of the pack's copy."));
    assert_eq!((mods(), settings()["settings"]["modpack"]["uploaded"].clone()), (vec!["first.jar".into(), "lib-x-2.jar".into()], json!(true)));
    assert!(trashed("mods/mine.jar") && !is_there("config/only 2.txt") && read("server.properties").contains("difficulty=easy"));

    // It goes without what someone added, and what it ran on stays
    fs::write(folder.join("mods/mine.jar"), packed("fabric.mod.json", "{}")).unwrap();
    press_ready(&mut at_a, "common.remove").await;
    at_a.until(|own| has(own, "Remove modpack")).await;
    press_ready(&mut at_a, "sure").await;
    at_a.until(|own| !has(own, "Installed Modpack")).await;
    assert_eq!((mods(), read("server.jar")), (vec!["mine.jar".into()], "0.16.9".into()));
    assert!(settings()["settings"]["modpack"].is_null() && !is_there("config/only 1.txt") && !is_there(".modpack"));

    // A new server can begin with one
    leave(&at_a);
    begin(&mut at_a, "Cabin").await;
    at_a.act("PaperSelector", |own| own["key"] == "software", "onValueChange", "fabric".into());
    press_ready(&mut at_a, "next").await;
    press_ready(&mut at_a, "packs").await;
    show_soon(&mut at_a, "Island Pack").await;
    release(&mut at_a, "release1").await;
    assert!(!has(&at_a, "This replaces"));
    press_ready(&mut at_a, "sure").await;
    press_ready(&mut at_a, "next").await;
    at_a.until(|own| has(own, "\"Start\"")).await;
    let all = store::load::<Value>(&b.dir.path().join("configs").join(format!("{ID}.json"))).unwrap().unwrap();
    let own = &all["servers"][1];
    assert_eq!((&own["name"], &own["settings"]["modpack"]["versionId"]), (&json!("Cabin"), &json!("release1")));
    assert!(b.dir.path().join("files").join(ID).join(own["directory"].as_str().unwrap()).join("mods/first.jar").exists());
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
}

#[tokio::test]
async fn players_get_a_resource_pack_from_a_link_or_the_library_once_the_server_starts() {
    let (a, b) = (host("a"), host("b"));
    let mine = a.computer.dir.path();
    let pack = |name: &str| zipped(&[("pack.mcmeta", name), ("assets/a.png", "")]);
    let sum = |name: &str| {
        fs::write(mine.join(name), pack(name)).unwrap();
        fetch::sha1(&mine.join(name)).unwrap()
    };
    let (own_sum, sky_sum) = (sum("My Own.zip"), sum("sky.zip"));
    let sky = sky_sum.clone();
    let library = service(move |own, path| {
        let version = json!({
            "id": "sky1", "project_id": "sky", "version_number": "1.0", "version_type": "release", "loaders": ["minecraft"], "game_versions": ["1.21.4"],
            "date_published": "2026-01-01T00:00:00Z", "dependencies": [{"project_id": "gone", "file_name": null, "dependency_type": "required"}],
            "files": [{"url": format!("{own}/files/sky.zip"), "filename": "sky.zip", "primary": true, "hashes": {"sha512": "0".repeat(128), "sha1": sky}}],
        });
        let project =
            json!({"id": "sky", "slug": "sky", "title": "Clear Sky", "description": "", "icon_url": null, "downloads": 5, "project_type": "resourcepack", "license": null});
        let text = |value: Value| value.to_string().into_bytes();
        Some(match path.split('?').next()? {
            "/My%20Own.zip" => pack("My Own.zip"),
            "/other.zip" => zipped(&[("readme.txt", "")]),
            "/api/version_files" => text(json!({&*sky: version})),
            "/api/version_files/update" => text(json!({})),
            "/api/projects" => text(json!([project])),
            "/api/project/sky/version" => text(json!([version])),
            "/api/version/sky1" => text(version),
            "/api/search" => {
                let own = json!({"project_id": "sky", "title": "Clear Sky", "project_type": "resourcepack", "server_side": "unsupported", "downloads": 5});
                text(json!({"hits": [own], "total_hits": 1}))
            }
            _ => return None,
        })
    })
    .await;
    let urls = json!({ID: {"modrinth": format!("{library}/api"), "modrinth-files": format!("{library}/files")}});
    fs::write(b.computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let set = |id: &str| {
        let all = fs::read_to_string(b.server.join("server.properties")).unwrap();
        all.lines().find_map(|line| line.strip_prefix(&format!("{id}=")).map(String::from))
    };
    // The card of the one it has is the only one with a button on it
    let current = |window: &Window| window.all("PaperMediaCard").into_iter().find(|own| !own["footerRight"].as_array().unwrap().is_empty());
    let is_named = |window: &Window, name: &str| current(window).is_some_and(|own| own["title"] == name);
    let (mut at_a, mut at_b) = (a.computer.window().await, b.computer.window().await);
    pair(&mut at_a, &mut at_b, &b.computer).await;
    at_a.open();
    show_soon(&mut at_a, "Server b").await;
    press_soon(&mut at_a, "Start").await;
    press_soon(&mut at_a, "Accept & Start").await;
    at_a.until(|own| has(own, "0 / 20")).await;
    choose(&at_a, "pages", "resourcepack");
    let link = async |window: &mut Window, url: &str| {
        window.until(|own| own.all("PaperInput").iter().any(|own| own["key"] == "url")).await;
        window.act("PaperInput", |own| own["key"] == "url", "onInput", url.into());
        press_ready(window, "link").await;
    };
    link(&mut at_a, &format!("{library}/other.zip")).await;
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("There's no resource pack"))).await;
    at_a.toasts.clear();
    link(&mut at_a, &format!("{library}/My%20Own.zip")).await;

    // It writes this file while it runs, so that's done once it has stopped
    at_a.until(|own| is_named(own, "Custom resource pack")).await;
    assert_eq!(set("resource-pack"), None);
    choose(&at_a, "pages", "overview");
    press_soon(&mut at_a, "Stop").await;
    soon(|| set("resource-pack") == Some(format!("{library}/My%20Own.zip"))).await;
    assert_eq!(set("resource-pack-sha1"), Some(own_sum));

    // There's only one, and nothing else comes with it
    choose(&at_a, "pages", "resourcepack");
    show_soon(&mut at_a, "Clear Sky").await;
    press_ready(&mut at_a, "sure").await;
    soon(|| set("resource-pack") == Some(format!("{library}/files/sky.zip"))).await;
    assert_eq!(set("resource-pack-sha1"), Some(sky_sum));
    at_a.until(|own| is_named(own, "Clear Sky") && current(own).unwrap()["subtitle"].as_str().unwrap().contains("v1.0")).await;

    // One in a file can't be had by players
    choose(&at_a, "pages", "datapack");
    at_a.until(|own| is_ready(own, "upload")).await;
    let offered = serde_json::to_value(at_a.offer(&[("sky.zip", &mine.join("sky.zip"))], &[])).unwrap();
    at_a.act("PaperButton", |own| own["key"] == "upload", "onClick", offered);
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("sky.zip is a resource pack"))).await;

    choose(&at_a, "pages", "resourcepack");
    at_a.until(|own| is_named(own, "Clear Sky")).await;
    let remove = current(&at_a).unwrap()["footerRight"][0]["PaperButton"]["key"].as_str().unwrap().to_string();
    press_ready(&mut at_a, &remove).await;
    at_a.until(|own| has(own, "Stop offering Clear Sky to players?")).await;
    press_ready(&mut at_a, "sure").await;
    at_a.until(|own| current(own).is_none()).await;
    assert_eq!((set("resource-pack"), set("resource-pack-sha1")), (Some(String::new()), Some(String::new())));
}

/// There's none for Macs with Intel's processors.
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
#[tokio::test]
async fn a_server_goes_to_pumpkin_and_back_with_a_world_for_each() {
    let a = host("a");
    let (papers, github) = (paper().await, pumpkins().await);
    let urls = json!({ID: {"papermc": papers, "github": github, "github-api": github}});
    fs::write(a.computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let read = |file: &str| fs::read_to_string(a.server.join(file)).unwrap_or_default();
    let world = |name: &str, own: &[u8]| {
        fs::create_dir_all(a.server.join(name)).unwrap();
        fs::write(a.server.join(name).join("level.dat"), own).unwrap();
    };
    world("world", &level(&[]));
    fs::write(a.server.join("whitelist.json"), json!([{"uuid": "a", "name": "Ash"}]).to_string()).unwrap();

    let mut window = a.computer.window().await;
    window.open();
    show_soon(&mut window, "Server a").await;
    window.until(|own| has(own, "\"Start\"")).await;
    choose(&window, "pages", "versions");
    let software = |own: &Window| own.all("PaperSelector").into_iter().find(|own| own["key"] == "software");
    window.until(|own| software(own).is_some()).await;
    let names: Vec<_> = software(&window).unwrap()["children"].as_array().unwrap().iter().map(|own| own["PaperSelectorItem"]["children"].clone()).collect();
    assert_eq!(names[..3], ["Vanilla", "Paper", "Pumpkin"]);
    let switch = async |window: &mut Window, own: &str, number: &str| {
        window.act("PaperSelector", |own| own["key"] == "software", "onValueChange", own.into());
        window.until(|own| own.all("PaperList").iter().any(|list| list["key"] == "version" && list.to_string().contains(&format!("\"{number}\"")))).await;
        choose(window, "version", number);
        window.until(|own| version(own) == Some(number.into())).await;
        press_ready(window, "change").await;
        window.until(|own| has(own, "\\\"world\\\" stays in Worlds.") || has(own, "\\\"pumpkin\\\" stays in Worlds.")).await;
        press_ready(window, "sure").await;
    };
    switch(&mut window, "pumpkin", "26.5").await;
    window.until(|own| has(own, "Couldn't switch versions")).await;
    assert!(!a.server.join("pumpkin.toml").exists() && a.server.join("server.jar").exists());
    press(&window, "Dismiss");
    window.until(|own| own.all("PaperModal").is_empty()).await;
    switch(&mut window, "pumpkin", "26.4").await;
    press_ready(&mut window, "done").await;
    assert!(!a.server.join("server.jar").exists() && read("data/whitelist.json").contains("Ash"));
    assert!(["motd = \"Hi from a\"", &format!("0.0.0.0:{}", a.port), "default_level_name = \"pumpkin\""].iter().all(|own| read("pumpkin.toml").contains(own)));

    // Neither Java nor Mojang's terms are asked for
    choose(&window, "pages", "overview");
    press_soon(&mut window, "Start").await;
    window.until(|own| has(own, "1 / 7")).await;
    world("pumpkin", &[&[10, 0, 0, 10, 0, 4][..], b"Data", &[10, 0, 5], b"spawn", &[0, 0, 0]].concat());
    press(&window, "Stop");
    press_ready(&mut window, "sure").await;
    window.until(|own| has(own, "\"Start\"")).await;

    // It isn't started with a world that it would damage
    let settings = read("pumpkin.toml");
    fs::write(a.server.join("pumpkin.toml"), settings.replace("\"pumpkin\"", "\"world\"")).unwrap();
    press(&window, "Start");
    window.until(|own| own.toasts.iter().any(|toast| toast.contains("would damage it"))).await;
    fs::write(a.server.join("pumpkin.toml"), settings.replace("Hi from a", "Hi again")).unwrap();
    press(&window, "Start");
    window.until(|own| has(own, "1 / 7")).await;

    choose(&window, "pages", "versions");
    window.until(|own| software(own).is_some()).await;
    switch(&mut window, "paper", "1.21.4").await;
    press_ready(&mut window, "done").await;
    assert_eq!(read("server.jar"), "a server");
    let own = read("server.properties");
    assert!(own.contains("motd=Hi again") && own.contains("level-name=world") && own.contains(&format!("server-port={}", a.port)), "{own}");
    assert!(a.server.join("pumpkin/level.dat").exists() && read("world/level.dat").contains("GameRules"));
    // This one has terms that nobody accepted yet
    let problems = window.problems().await.to_string();
    assert!(problems.contains("Server a") && problems.contains("Mojang"), "{problems}");
    choose(&window, "pages", "overview");
    press_soon(&mut window, "Start").await;
    press_soon(&mut window, "Accept & Start").await;
    window.until(|own| has(own, "0 / 20")).await;
    assert_eq!(window.problems().await, json!([]));
}
