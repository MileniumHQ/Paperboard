//! Scripts from when someone adds them until they're deleted, with this test as whoever does that.
#![cfg(unix)]
use std::{fs, path::PathBuf, time::Duration};

use serde_json::{Value, json};
use testkit::{Computer, Window, pair};
use tokio::time::sleep;

/// Where a computer keeps this one. Its home folder is beside that.
fn folder_of(computer: &Computer, script: &str) -> PathBuf {
    computer.home().with_file_name("files").join(paper::SETTINGS).join("scripts").join(script)
}

/// What it adds, from a window: goes on, and says when it began.
const GOES_ON: &str = "echo began $MARK\nwhile true; do sleep 0.1; done\n";

async fn add(app: &mut Window, title: &str, code: &str) -> String {
    let inputs = json!({ "title": title, "icon": "👋", "description": "Tries it", "made-by": "A test", "file": "main.sh", "code": code });
    app.run("command.add-script", inputs).await.unwrap().as_str().unwrap().into()
}

async fn status(app: &mut Window, script: &str) -> Value {
    app.field("type.script", "status", &json!(script)).await.unwrap()
}

async fn log(app: &mut Window, script: &str) -> String {
    app.read("value.log", json!({ "script": script })).await.unwrap().as_str().unwrap().into()
}

async fn until(app: &mut Window, script: &str, wanted: &str) {
    for _ in 0..200 {
        if status(app, script).await == wanted {
            return;
        }
        // quiet: another program ends or starts, and only that says so
        sleep(Duration::from_millis(50)).await;
    }
    panic!("it never was {wanted}, but {}: {}", status(app, script).await, log(app, script).await);
}

/// Until it printed more than this.
async fn until_log(app: &mut Window, script: &str, before: &str) {
    for _ in 0..200 {
        if log(app, script).await != before {
            return;
        }
        // quiet: the script hears of it in its own time
        sleep(Duration::from_millis(50)).await;
    }
    panic!("it printed nothing more than: {before}");
}

#[tokio::test]
async fn one_goes_on_until_its_turned_off() {
    let mut computer = Computer::own("one", paper::SETTINGS);
    let mut app = computer.window().await;
    let script = add(&mut app, "Greet Players!", GOES_ON).await;
    assert_eq!(script, "greet-players");
    assert_eq!(app.read("value.scripts", json!({})).await, Ok(json!([script])));
    assert_eq!(status(&mut app, &script).await, "off");
    for (field, value) in [("title", "Greet Players!"), ("description", "Tries it"), ("made-by", "A test"), ("icon", "emoji:👋")] {
        assert_eq!(app.field("type.script", field, &json!(script)).await, Ok(json!(value)));
    }
    let folder = folder_of(&computer, &script);
    assert_eq!(app.field("type.script", "folder", &json!(script)).await, Ok(json!(folder)));
    assert_eq!(fs::read_to_string(folder.join("main.sh")).unwrap(), GOES_ON);

    app.run("command.start-script", json!({ "script": script })).await.unwrap();
    assert_eq!(status(&mut app, &script).await, "running");
    assert!(log(&mut app, &script).await.contains("began"));

    // It's the same one when Paperboard comes back: it didn't begin again
    computer.stop();
    computer.again();
    let mut app = computer.window().await;
    until(&mut app, &script, "running").await;
    assert_eq!(log(&mut app, &script).await.matches("began").count(), 1);

    // An agent changes its code, and what it gives as well
    fs::write(folder.join("main.sh"), GOES_ON.replace("began", "changed")).unwrap();
    app.run("command.restart-script", json!({ "script": script })).await.unwrap();
    assert!(log(&mut app, &script).await.contains("changed"));
    app.run("command.describe-script", json!({ "script": script, "title": "Greeter" })).await.unwrap();
    assert_eq!(app.field("type.script", "made-by", &json!(script)).await, Ok(json!("A test")));

    app.run("command.stop-script", json!({ "script": script })).await.unwrap();
    until(&mut app, &script, "off").await;
    computer.stop();
    computer.again();
    let mut app = computer.window().await;
    assert_eq!(status(&mut app, &script).await, "off");
    assert_eq!(app.field("type.script", "title", &json!(script)).await, Ok(json!("Greeter")));

    app.run("command.start-script", json!({ "script": script })).await.unwrap();
    app.run("command.delete-script", json!({ "script": script })).await.unwrap();
    for _ in 0..200 {
        if app.read("value.scripts", json!({})).await == Ok(json!([])) {
            break;
        }
        // quiet: it ends first, and only that says so
        sleep(Duration::from_millis(50)).await;
    }
    assert!(!folder.exists());
}

#[tokio::test]
async fn one_that_ends_says_why() {
    let computer = Computer::own("one", paper::SETTINGS);
    let mut app = computer.window().await;
    let failing = add(&mut app, "Fails", "echo so far; exit 3").await;
    let why = app.run("command.start-script", json!({ "script": failing })).await.unwrap_err();
    assert!(why.starts_with("It ended with code 3.") && why.contains("so far"), "{why}");
    assert_eq!(status(&mut app, &failing).await, "failed, starts again soon");
    assert_eq!(app.field("type.script", "on", &json!(failing)).await, Ok(json!(true)));

    // There's nothing to keep running
    let short = add(&mut app, "Short", "echo hi").await;
    let why = app.run("command.start-script", json!({ "script": short })).await.unwrap_err();
    assert!(why.contains("run anything short yourself"), "{why}");
    assert_eq!(app.field("type.script", "on", &json!(short)).await, Ok(json!(false)));

    let wrong = |file: &str| json!({ "title": "No", "icon": "code", "description": "Is wrong", "made-by": "A test", "file": file, "code": "true" });
    for file in ["../main.sh", "/main.sh", "main.exe", "script.json"] {
        assert!(app.run("command.add-script", wrong(file)).await.is_err(), "{file}");
    }
    assert_eq!(app.read("value.scripts", json!({})).await.unwrap().as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn it_uses_paperboard_without_installing_anything() {
    let computer = Computer::own("one", paper::SETTINGS);
    let mut app = computer.window().await;
    let code = "papercrane read settings:value.scripts\npapercrane listen settings:value.scripts\n";
    let script = add(&mut app, "Uses it", code).await;
    app.run("command.start-script", json!({ "script": script })).await.unwrap();
    assert!(log(&mut app, &script).await.contains("\"uses-it\""), "{}", log(&mut app, &script).await);
    let before = log(&mut app, &script).await;
    // How one is doing isn't what was asked for
    let failing = add(&mut app, "Fails", "exit 3").await;
    until_log(&mut app, &script, &before).await;
    let before = log(&mut app, &script).await;
    app.run("command.start-script", json!({ "script": failing })).await.unwrap_err();
    app.run("command.stop-script", json!({ "script": failing })).await.unwrap();
    sleep(Duration::from_millis(300)).await; // quiet: that nothing is said can only be waited for
    assert_eq!(log(&mut app, &script).await, before);
    add(&mut app, "Another", "true").await;
    until_log(&mut app, &script, &before).await;
}

/// Opens the page with them.
async fn show(window: &mut Window) {
    window.open();
    window.until(|own| !own.all("PaperList").is_empty()).await;
    window.act("PaperList", |own| own["key"] == "pages", "onValueChange", json!("scripts"));
    window.until(|own| own.all("PaperButton").iter().any(|own| own["picks"] == "file")).await;
}

/// All that's shown of one.
fn row(window: &Window, script: &str) -> Option<Value> {
    window.all("PaperFlex").into_iter().find(|own| own["key"].as_str().is_some_and(|key| key.ends_with(&format!("/{script}"))))
}

#[tokio::test]
async fn someone_adds_a_file_on_another_computer() {
    let (a, b) = (Computer::own("a", paper::SETTINGS), Computer::own("b", paper::SETTINGS));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    show(&mut at_a).await;
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("say-hello.sh");
    fs::write(&file, GOES_ON).unwrap();
    let offered = at_a.offer(&[("say-hello.sh", &file)], &[]);
    at_a.act("PaperButton", |own| own["picks"] == "file", "onClick", json!(offered));
    at_a.until(|own| !own.all("PaperSelectMenu").is_empty()).await;
    assert_eq!(at_a.all("PaperInput")[0]["value"], "Say hello");
    let here = at_a.all("PaperSelectMenu")[0]["value"].clone();
    let other = |own: &Window| own.all("PaperSelectMenuItem").into_iter().find(|item| item["value"] != here && item["disabled"] != true);
    at_a.until(|own| other(own).is_some()).await;
    let there = other(&at_a).unwrap();
    at_a.act("PaperSelectMenu", |_| true, "onValueChange", there["value"].clone());
    at_a.until(|own| own.all("PaperSelectMenu").iter().any(|own| own["value"] == there["value"])).await;
    at_a.act("PaperButton", |own| own["key"] == "do", "onClick", Value::Null);
    at_a.until(|own| own.all("PaperModal").len() == 1 && row(own, "say-hello").is_some()).await;
    assert!(folder_of(&b, "say-hello/say-hello.sh").exists());
    assert_eq!(at_b.read("value.scripts", json!({})).await, Ok(json!(["say-hello"])));
    assert_eq!(at_a.read("value.scripts", json!({})).await, Ok(json!([])));

    at_a.act("PaperToggle", |_| true, "onChange", json!(true));
    until(&mut at_b, "say-hello", "running").await;
    show(&mut at_b).await;
    at_b.until(|own| row(own, "say-hello").is_some_and(|own| own.to_string().contains("Running"))).await;
}
