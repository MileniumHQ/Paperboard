//! Two computers that are paired in Settings, with this test as the window on each.
#![cfg(unix)]
use std::time::Duration;

use paper::Control;
use serde_json::{Value, json};
use testkit::{Computer, Window};

const PROGRAM: &str = env!("CARGO_BIN_EXE_settings");

/// Presses the button with these words, or this title.
fn press(window: &Window, words: &str) {
    let is = |button: &Value| button["title"] == words || button["children"].as_array().unwrap().contains(&json!({ "Text": words }));
    window.act("PaperButton", is, "onClick", Value::Null);
}

fn fill(window: &Window, label: &str, text: &str) {
    window.act("PaperInput", |input| input["label"] == label, "onInput", text.into());
}

/// What each computer's row says: its name, and how it is.
fn rows(window: &Window) -> Vec<(String, String)> {
    let text = |row: &Value, prop: &str| row[prop].as_str().unwrap().to_string();
    window.all("PaperListItem").iter().filter(|row| !row["status"].is_null()).map(|row| (text(row, "children"), text(row, "description"))).collect()
}

fn has_dialog(window: &Window) -> bool {
    !window.all("PaperModal").is_empty()
}

/// Which of the fields says that something's wrong.
fn errors(window: &Window) -> Vec<bool> {
    window.all("PaperInput").iter().map(|input| input["error"] != "").collect()
}

#[tokio::test]
async fn computers_are_added_named_and_removed() {
    let (a, mut b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    for window in [&mut at_a, &mut at_b] {
        window.open();
        window.until(|own| rows(own).len() == 1).await;
    }
    press(&at_b, "Change Name");
    at_b.until(has_dialog).await;
    fill(&at_b, "Name", &"x".repeat(65));
    at_b.until(|own| own.shown.to_string().contains("at most 64")).await;
    fill(&at_b, "Name", " Basement ");
    press(&at_b, "Save");
    at_b.until(|own| !has_dialog(own) && rows(own)[0].0 == "Basement").await;

    press(&at_b, "Show Code");
    at_b.until(|own| own.shown.to_string().contains("10 minutes")).await;
    let code = at_b.all("PaperText")[0]["children"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 7, "{code}");

    // An address with nobody there, and then a wrong code: each is said at its own field
    press(&at_a, "Add Computer");
    // The network isn't looked at in a test, so there's only an address to type
    at_a.until(|own| has_dialog(own) && !own.shown.to_string().contains("Looking for")).await;
    at_a.act("PaperList", |list| list["key"] == "nearby", "onValueChange", "address".into());
    at_a.until(|own| errors(own).len() == 2).await;
    fill(&at_a, "Computer address", "127.0.0.1:1");
    fill(&at_a, "Pairing code", &code);
    press(&at_a, "Add");
    at_a.until(|own| errors(own) == [true, false]).await;
    fill(&at_a, "Computer address", &b.address());
    fill(&at_a, "Pairing code", if code == "111 111" { "222222" } else { "111111" });
    press(&at_a, "Add");
    at_a.until(|own| errors(own) == [false, true]).await;

    // The next try has to wait for a few seconds
    tokio::time::sleep(Duration::from_secs(5)).await;
    fill(&at_a, "Pairing code", &code);
    press(&at_a, "Add");
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| !has_dialog(own) && rows(own).len() == 2 && rows(own)[1].1.starts_with("Connected · ")).await;
        window.until(|own| !own.toasts.is_empty()).await;
        assert!(window.toasts[0].starts_with("Computer added: "), "{:?}", window.toasts);
    }
    assert_eq!(rows(&at_a)[1].0, "Basement");

    // One that's away can still be removed, and hears of it once it's back
    b.stop();
    // It's noticed at the next call, which a new name makes at once
    press(&at_a, "Change Name");
    at_a.until(has_dialog).await;
    fill(&at_a, "Name", "Attic");
    press(&at_a, "Save");
    at_a.until(|own| rows(own)[1].1.starts_with("Unavailable · ")).await;
    press(&at_a, "Remove");
    at_a.until(|own| own.shown.to_string().contains("Remove Basement?")).await;
    press(&at_a, "Remove Computer");
    at_a.until(|own| !has_dialog(own) && rows(own).len() == 1).await;
    assert_eq!(at_a.toasts.len(), 1, "{:?}", at_a.toasts);
    b.again();
    let mut at_b = b.window().await;
    at_b.open();
    at_b.until(|own| rows(own).len() == 1).await;
}

/// It's for whoever sees it, so it ends when nobody does.
#[tokio::test]
async fn a_code_ends_with_its_window() {
    let a = Computer::start("a", PROGRAM);
    let mut window = a.window().await;
    let shows = |window: &Window| window.news.iter().rev().find_map(|news| if let Control::Pairing { code, .. } = news { Some(code.is_some()) } else { None });
    window.open();
    window.until(|own| rows(own).len() == 1).await;
    press(&window, "Show Code");
    window.until(|own| shows(own) == Some(true)).await;
    window.control(&Control::CloseView { view: window.view });
    window.until(|own| shows(own) == Some(false)).await;
}
