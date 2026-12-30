//! Tabs as flows and agents use them, without a window.
#![cfg(unix)]
use serde_json::{Value, json};
use testkit::Computer;

#[tokio::test]
async fn tabs_are_opened_used_and_closed_by_blocks() {
    let computer = Computer::start("one", env!("CARGO_BIN_EXE_terminal"));
    let mut app = computer.window().await;
    let opened = app.listen("event.tab-opened", json!({}));
    let changed = app.listen("value.tabs", json!({}));
    let tab = app.run("command.new-tab", json!({ "name": "Work", "folder": "/tmp" })).await.unwrap();
    assert_eq!(app.told(opened).await.unwrap()["tab"], tab);
    assert_eq!(app.told(changed).await, Ok(Value::Null));
    assert_eq!(app.read("value.tabs", json!({})).await, Ok(json!([tab])));
    assert_eq!(app.field("type.tab", "name", &tab).await, Ok(json!("Work")));

    let finished = app.listen("event.command-finished", json!({ "tab": tab }));
    app.run("command.run-in-tab", json!({ "tab": tab, "command": "cd /usr; echo so_$((40 + 2)); false" })).await.unwrap();
    let how = app.told(finished).await.unwrap();
    assert_eq!((&how["exit-code"], &how["succeeded"], &how["result"]), (&json!(1), &json!(false), &json!("Exit 1")));
    assert!(how["command"].as_str().unwrap().starts_with("cd /usr"), "{how}");
    assert!(app.read("value.output", json!({ "tab": tab, "lines": 20 })).await.unwrap().as_str().unwrap().lines().any(|line| line == "so_42"));
    assert_eq!(app.field("type.tab", "folder", &tab).await, Ok(json!("/usr")));

    let second = app.run("command.new-tab", json!({})).await.unwrap();
    app.run("command.move-tab", json!({ "tab": second, "position": 1 })).await.unwrap();
    assert_eq!(app.read("value.tabs", json!({})).await, Ok(json!([second, tab])));
    assert_eq!(app.run("command.move-tab", json!({ "tab": second, "position": 3 })).await, Err("The tab bar has 2 tabs.".into()));
    app.run("command.split-tab", json!({ "tab": tab, "direction": "down" })).await.unwrap();
    assert_eq!(app.field("type.tab", "split", &tab).await, Ok(json!(true)));

    let closed = app.listen("event.tab-closed", json!({ "tab": tab }));
    for tab in [&second, &tab] {
        app.run("command.close-tab", json!({ "tab": tab })).await.unwrap();
    }
    assert_eq!(app.told(closed).await, Ok(json!({ "tab": tab, "name": "Work" })));
    assert_eq!(app.run("command.close-tab", json!({ "tab": tab })).await, Err("That tab isn't open. Read tabs for those that are.".into()));

    assert_eq!(app.run("command.run-shell-command", json!({ "command": "echo out; echo err >&2" })).await, Ok(json!("out\n")));
    assert_eq!(app.run("command.run-shell-command", json!({ "command": "echo why >&2; exit 3" })).await, Err("It ended with code 3. why".into()));
}
