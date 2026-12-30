//! Tabs as flows and agents use them, without a window.
#![cfg(unix)]
use serde_json::{Value, json};
use testkit::Computer;

#[tokio::test]
async fn tabs_are_opened_used_and_closed_by_blocks() {
    let computer = Computer::start("one", env!("CARGO_BIN_EXE_terminal"));
    let mut app = computer.window().await;
    let opened = app.listen("tab-opened", json!({}));
    let changed = app.listen("tabs", json!({}));
    let tab = app.run("new-tab", json!({ "name": "Work", "folder": "/tmp" })).await.unwrap();
    assert_eq!(app.told(opened).await.unwrap()["tab"], tab);
    assert_eq!(app.told(changed).await, Ok(Value::Null));
    let all = app.read("tabs", json!({})).await.unwrap();
    assert_eq!((all.as_array().unwrap().len(), &all[0]["id"], &all[0]["name"]), (1, &tab, &json!("Work")));

    let finished = app.listen("command-finished", json!({ "tab": tab }));
    app.run("run-in-tab", json!({ "tab": "work", "command": "cd /usr; echo so_$((40 + 2)); false" })).await.unwrap();
    let how = app.told(finished).await.unwrap();
    assert_eq!((&how["exit-code"], &how["succeeded"], &how["result"]), (&json!(1), &json!(false), &json!("Exit 1")));
    assert!(how["command"].as_str().unwrap().starts_with("cd /usr"), "{how}");
    assert!(app.read("output", json!({ "tab": tab, "lines": 20 })).await.unwrap().as_str().unwrap().lines().any(|line| line == "so_42"));
    assert_eq!(app.read("tabs", json!({})).await.unwrap()[0]["folder"], "/usr");

    let second = app.run("new-tab", json!({})).await.unwrap();
    let closed = app.listen("tab-closed", json!({ "tab": tab }));
    for tab in [&second, &tab] {
        app.run("close-tab", json!({ "tab": tab })).await.unwrap();
    }
    assert_eq!(app.told(closed).await, Ok(json!({ "tab": tab, "name": "Work" })));
    assert_eq!(app.run("close-tab", json!({ "tab": tab })).await, Err(format!("tab: there's no {}, or any other yet.", tab.as_str().unwrap())));

    assert_eq!(app.run("run-shell-command", json!({ "command": "echo out; echo err >&2" })).await, Ok(json!("out\n")));
    assert_eq!(app.run("run-shell-command", json!({ "command": "echo why >&2; exit 3" })).await, Err("It ended with code 3. why".into()));
}
