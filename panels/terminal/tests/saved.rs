//! Commands that someone keeps: in a window, in the widget on Home and as blocks.
#![cfg(unix)]
use std::fs;

use paper::ViewMessage;
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

const PROGRAM: &str = env!("CARGO_BIN_EXE_terminal");

fn shows(window: &Window, text: &str) -> bool {
    window.shown.to_string().contains(text)
}

fn stat(window: &Window) -> Option<(String, String)> {
    let stat = window.all("PaperWidgetStat").pop()?;
    Some((stat["value"].as_str()?.into(), stat["tone"].as_str().unwrap_or_default().into()))
}

fn press(window: &Window, title: &str) {
    window.act("PaperButton", |own| own["title"] == title, "onClick", Value::Null);
}

#[tokio::test]
async fn one_runs_on_the_computer_in_front_and_shows_how_it_went() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    at_a.until(|own| !own.all("PaperTerminal").is_empty()).await;
    press(&at_a, "Saved commands");
    at_a.until(|own| shows(own, "No saved commands") && shows(own, "Run on")).await;
    at_a.act("PaperContextMenuItem", |own| own["icon"] == "edit", "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperModal").is_empty()).await;
    at_a.act("PaperInput", |own| own["key"] == "saved command", "onInput", "echo so_$((40 + 2)); exit 3".into());
    at_a.act("PaperInput", |own| own["key"] == "saved command", "onSubmit", Value::Null);
    at_a.until(|own| shows(own, "Not run yet") && own.all("PaperInput").iter().all(|own| own["value"] == "")).await;
    press(&at_a, "Run echo so_$((40 + 2)); exit 3");
    at_a.until(|own| shows(own, "Exit 3 · just now") && shows(own, "so_42")).await;

    // The other computer has it too, and none of its runs
    let all = loop {
        let all = at_b.read("value.saved-commands", json!({})).await.unwrap();
        if all != json!([]) {
            break all;
        }
    };
    assert_eq!(at_b.field("type.saved-command", "last-result", &all[0]).await, Ok(json!("Not run yet")));
    press(&at_a, "Remove echo so_$((40 + 2)); exit 3");
    at_a.until(|own| shows(own, "Save one below.")).await;
}

#[tokio::test]
async fn its_widget_runs_it_and_a_run_outlives_the_panel() {
    let mut a = Computer::start("a", PROGRAM);
    // As v0.4 kept them, and v0.5 what they did
    let file = a.dir.path().join("files/dev.paperboard.terminal/saved-commands.json");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let ran = json!({ "state": "exited", "startedAt": 1, "endedAt": 2, "exitCode": 0 });
    let old = json!({ "id": "cmd_old", "label": "Old", "command": "until [ -e go ]; do sleep 0.05; done; echo went" });
    fs::write(&file, json!({ "version": 1, "commands": [old], "lastRuns": { "cmd_old": ran }, "running": [] }).to_string()).unwrap();

    let (mut home, mut flow) = (a.window().await, a.window().await);
    home.open_widget("pinned-command", (2, 1), &[("command", "cmd_old")]);
    home.until(|own| shows(own, "\"title\":\"Old\"") && stat(own) == Some(("Exit 0".into(), "success".into()))).await;
    let finished = flow.listen("event.saved-command-finished", json!({ "command": "cmd_old" }));
    let start = home.all("PaperButton")[0]["title"].as_str().unwrap().to_string();
    press(&home, &start);
    home.until(|own| stat(own).unwrap().0 == "Running…" && own.all("PaperButton")[0]["disabled"] == true).await;
    // Someone presses it elsewhere, in a tile that hasn't heard
    home.say(&ViewMessage::Act { on: paper::Action::new("Run"), value: Value::Null });
    home.until(|own| stat(own).unwrap().0 == "Not started" && shows(own, "already running")).await;
    assert!(fs::read_to_string(&file).unwrap().contains("\"shared\": true"));

    a.stop();
    a.again();
    let (mut home, mut other) = (a.window().await, a.window().await);
    drop((finished, flow));
    home.open_widget("pinned-command", (2, 1), &[("command", "cmd_old")]);
    home.until(|own| stat(own).is_some_and(|own| own.0 == "Running…")).await;
    let finished = other.listen("event.saved-command-finished", json!({}));
    assert_eq!(other.field("type.saved-command", "running", &json!("cmd_old")).await, Ok(json!(true)));
    fs::write(a.home().join("go"), "").unwrap();
    let how = other.told(finished).await.unwrap();
    assert_eq!(how, json!({ "command": "cmd_old", "succeeded": true, "exit-code": 0, "result": "Exit 0" }));
    home.until(|own| stat(own).unwrap().0 == "Exit 0").await;
    assert!(fs::read_to_string(&file).unwrap().contains("went"));

    // One that's stopped is over when that's answered
    fs::remove_file(a.home().join("go")).unwrap();
    other.run("command.run-saved-command", json!({ "command": "cmd_old" })).await.unwrap();
    other.run("command.stop-saved-command", json!({ "command": "cmd_old" })).await.unwrap();
    assert_eq!(other.field("type.saved-command", "last-result", &json!("cmd_old")).await, Ok(json!("Stopped")));
    other.run("command.remove-saved-command", json!({ "command": "cmd_old" })).await.unwrap();
    home.until(|own| shows(own, "Command removed")).await;
    home.act("PaperButton", |_| true, "onClick", Value::Null);
    home.until(|own| own.opened.len() == 1).await;
}

#[tokio::test]
async fn a_file_that_cannot_be_read_is_never_saved_over() {
    let a = Computer::start("a", PROGRAM);
    let file = a.dir.path().join("files/dev.paperboard.terminal/saved-commands.json");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, r#"{"version":2}"#).unwrap();
    let (mut home, mut flow) = (a.window().await, a.window().await);
    let id = flow.run("command.save-command", json!({ "command": "true", "name": "Yes" })).await.unwrap();
    home.open_widget("pinned-command", (2, 1), &[("command", id.as_str().unwrap())]);
    home.until(|own| shows(own, "Saved commands unreadable") && shows(own, "has version 2, expected 1")).await;
    assert!(flow.run("command.run-saved-command", json!({ "command": id })).await.is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"version":2}"#);
}
