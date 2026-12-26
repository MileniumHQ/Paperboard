//! Two computers with this panel, and this test as the window on each.
#![cfg(unix)]
use std::fs;

use paper::{Adding, Control, Frame, ViewMessage};
use serde_json::{Value, json};
use testkit::{Computer, Window, older};

const PROGRAM: &str = env!("CARGO_BIN_EXE_terminal");

fn tabs(window: &Window) -> Vec<String> {
    window.all("PaperListItem").iter().map(|tab| tab["value"].as_str().unwrap().into()).collect()
}

fn stream(window: &Window) -> u32 {
    window.all("PaperTerminal")[0]["stream"].as_u64().unwrap() as u32
}

/// Looks at the terminal in front, and types into it.
async fn run(window: &mut Window, line: &str, printed: &str) {
    let stream = stream(window);
    window.say(&ViewMessage::Resize { stream, cols: 90, rows: 30 });
    window.sender.send(Frame::stream(window.view, stream, line.as_bytes()));
    window.until(|own| own.printed.get(&stream).is_some_and(|text| text.contains(printed))).await;
}

#[tokio::test]
async fn one_bar_holds_the_tabs_of_every_computer() {
    let (a, mut b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    at_b.control(&Control::ShowCode);
    let code = at_b.hear(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code.digits.clone()) } else { None }).await;
    at_a.control(&Control::AddComputer { address: b.address(), code });
    at_a.hear(|news| matches!(news, Control::Pairing { adding: Some(Adding::Added { .. }), .. }).then_some(())).await;

    // This one opens the first tab. The other's window finds it, and opens none of its own
    at_a.open();
    at_a.until(|own| tabs(own).len() == 1).await;
    run(&mut at_a, "echo in-$((40+2)) $HOME\n", "in-42").await;
    at_b.open();
    at_b.until(|own| tabs(own) == tabs(&at_a) && !own.all("PaperTerminal").is_empty()).await;
    run(&mut at_b, "echo x-$((6*7))\n", "x-42").await;
    let shown = stream(&at_b);
    assert!(at_b.printed[&shown].contains(&format!("in-42 {}", a.home().display())), "what was printed before isn't there");
    at_a.until(|own| own.printed.values().any(|text| text.contains("x-42"))).await;

    // A flood arrives whole, however far
    run(&mut at_b, "seq 1 200000; echo all-$((1+1))\n", "all-2").await;
    assert!(at_b.printed[&shown].contains("\n199999\r\n200000\r\n"));

    // A tab on the other computer, opened and named from here
    at_a.act("PaperButton", |button| button["key"] == "shells", "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperContextMenu").is_empty()).await;
    let there = at_a.all("PaperContextMenu")[0]["children"][2]["PaperContextMenuItem"].clone();
    assert_eq!((&there["disabled"], &there["keybind"]), (&json!(false), &json!("bash")));
    at_a.act("PaperContextMenuItem", |item| *item == there, "onClick", Value::Null);
    at_a.until(|own| tabs(own).len() == 2 && own.all("PaperList")[0]["value"] == json!(tabs(own)[1])).await;
    run(&mut at_a, "echo $HOME\n", &format!("\u{7}{}\r\n", b.home().display())).await;
    let all = tabs(&at_a);
    at_b.until(|own| tabs(own) == all).await;
    at_a.act("PaperListItem", |tab| tab["value"] == json!(all[1]), "onContextMenu", Value::Null);
    at_a.until(|own| own.shown.to_string().contains("Rename Tab")).await;
    at_a.act("PaperContextMenuItem", |item| item["children"] == "Rename Tab", "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperInput").is_empty()).await;
    at_a.act("PaperInput", |_| true, "onInput", "Far".into());
    at_a.act("PaperInput", |_| true, "onSubmit", "Far".into());
    at_a.until(|own| own.all("PaperModal").is_empty()).await;
    at_b.until(|own| own.shown.to_string().contains("Far — bash")).await;

    // The order is everyone's
    at_b.act("PaperList", |_| true, "onReorder", json!([all[1], all[0]]));
    let turned = [all[1].clone(), all[0].clone()];
    at_b.until(|own| tabs(own) == turned).await;
    at_a.until(|own| tabs(own) == turned).await;

    // Its daemon goes. The tab stays, and says so, and goes on once the daemon's back
    b.stop();
    at_a.until(|own| !own.all("PaperQuote").is_empty()).await;
    assert_eq!((tabs(&at_a), &at_a.all("PaperListItem")[0]["front"][0]["PaperIcon"]["symbol"]), (turned.to_vec(), &json!("cloud_off")));
    b.again();
    at_a.until(|own| own.all("PaperQuote").is_empty()).await;
    run(&mut at_a, "echo back-$((1+2))\n", "back-3").await;

    // Closed from here, it's gone from the order as well
    at_a.act("PaperListItem", |tab| tab["value"] == json!(turned[0]), "onClosed", Value::Null);
    at_a.until(|own| tabs(own) == turned[1..]).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);

    // Removed from the group, its tabs go
    let id = turned[0].split('/').next().unwrap();
    at_a.control(&Control::RemoveComputer { id: id.into() });
    at_a.until(|own| own.news.iter().any(|news| matches!(news, Control::Computers { others, .. } if others.is_empty()))).await;
}

#[tokio::test]
async fn a_shell_that_v0_5_left_running_is_still_in_its_tab() {
    let computer = Computer::start("a", PROGRAM);
    let home = computer.dir.path().to_path_buf();
    let data = home.join("files/dev.paperboard.terminal");
    fs::create_dir_all(&data).unwrap();
    let tab = json!({"id": "tab_1764512345678_x1y2", "label": "Server", "named": true, "shell": "/bin/bash", "cwd": home});
    fs::write(data.join("tabs.json"), json!({"tabs": [tab], "activeTabId": tab["id"], "layout": "horizontal"}).to_string()).unwrap();
    let shell = json!({"type": "pty", "isPty": true, "command": "/bin/sh", "args": ["-c", "echo hello from before; exec cat"], "cwd": home});
    let mut supervisor = older::program(&home, "dev.paperboard.terminal", tab["id"].as_str().unwrap(), shell);
    let mut window = computer.window().await;
    window.open();
    window.until(|own| !own.all("PaperTerminal").is_empty()).await;
    run(&mut window, "still here\n", "still here").await;
    assert!(window.printed[&stream(&window)].contains("hello from before"));
    // Ctrl+D
    window.sender.send(Frame::stream(window.view, stream(&window), b"\x04"));
    supervisor.ends().await;
}
