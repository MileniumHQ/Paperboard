//! Two computers that are paired in Settings, with this test as the window on each.
use std::time::Duration;

use paper::Control;
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

const PROGRAM: &str = env!("CARGO_BIN_EXE_settings");

/// Presses the button with these words, or this title.
fn press(window: &Window, words: &str) {
    let is = |button: &Value| button["title"] == words || button["children"].as_array().unwrap().contains(&json!({ "Text": words }));
    window.act("PaperButton", is, "onClick", Value::Null);
}

fn fill(window: &Window, label: &str, text: &str) {
    window.act("PaperInput", |input| input["label"] == label, "onInput", text.into());
}

/// The next step to another computer.
fn next(window: &Window) {
    window.act("PaperButton", |button| button["key"] == "next", "onClick", Value::Null);
}

fn shows(window: &Window, text: &str) -> bool {
    window.shown.to_string().contains(text)
}

/// Whether a dialog over Settings shows this.
fn asks(window: &Window, text: &str) -> bool {
    window.all("PaperModal").len() == 2 && shows(window, text)
}

/// What each computer's row says: its name, and how it is.
fn rows(window: &Window) -> Vec<(String, String)> {
    let text = |row: &Value, prop: &str| row[prop].as_str().unwrap().to_string();
    window.all("PaperListItem").iter().filter(|row| !row["status"].is_null()).map(|row| (text(row, "children"), text(row, "description"))).collect()
}

/// Whether there's a dialog over Settings, which is one itself.
fn has_dialog(window: &Window) -> bool {
    window.all("PaperModal").len() > 1
}

/// Which of the fields says that something's wrong.
fn errors(window: &Window) -> Vec<bool> {
    window.all("PaperInput").iter().map(|input| input["error"] != "").collect()
}

/// Opens Settings, on the page with the computers.
async fn open(window: &mut Window) {
    window.open();
    window.until(|own| !own.all("PaperList").is_empty()).await;
    window.act("PaperList", |list| list["key"] == "pages", "onValueChange", "computers".into());
}

/// Presses what opens this computer to its network, and allows that.
async fn open_with(window: &mut Window, words: &str) {
    press(window, words);
    window.until(|own| asks(own, "Paperboard will listen on your network")).await;
    press(window, "Allow");
}

#[tokio::test]
async fn computers_are_added_named_and_removed() {
    let (a, mut b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    for window in [&mut at_a, &mut at_b] {
        open(window).await;
        window.until(|own| rows(own).len() == 1).await;
    }
    press(&at_b, "Info");
    at_b.until(|own| shows(own, "Change Name")).await;
    press(&at_b, "Change Name");
    at_b.until(has_dialog).await;
    fill(&at_b, "Name", &"x".repeat(65));
    at_b.until(|own| shows(own, "at most 64")).await;
    fill(&at_b, "Name", " Basement ");
    press(&at_b, "Save");
    at_b.until(|own| !has_dialog(own) && own.all("PaperPageHeader")[0]["title"] == "Basement").await;
    at_b.act("PaperModal", |_| true, "onNavigate", 1.into());
    at_b.until(|own| !rows(own).is_empty() && rows(own)[0].0 == "Basement").await;

    open_with(&mut at_b, "Show Code").await;
    at_b.until(|own| asks(own, "10 minutes")).await;
    let code = at_b.all("PaperText")[0]["children"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 7, "{code}");

    // An address with nobody there, and then a wrong code: each is said where it's typed
    open_with(&mut at_a, "Add Computer").await;
    // The network isn't looked at in a test, so there's only an address to type
    at_a.until(|own| asks(own, "Connect a Computer") && !shows(own, "Looking for")).await;
    at_a.act("PaperSelector", |_| true, "onValueChange", "typed".into());
    next(&at_a);
    at_a.until(|own| asks(own, "Computer Details")).await;
    fill(&at_a, "Computer address", "127.0.0.1:1");
    next(&at_a);
    at_a.until(|own| asks(own, "Pairing Verification")).await;
    fill(&at_a, "Pairing code", &code);
    next(&at_a);
    at_a.until(|own| asks(own, "Computer Details") && errors(own) == [true, false]).await;
    fill(&at_a, "Computer address", &b.address());
    next(&at_a);
    at_a.until(|own| asks(own, "Pairing Verification") && errors(own) == [false]).await;
    fill(&at_a, "Pairing code", if code == "111 111" { "222222" } else { "111111" });
    next(&at_a);
    at_a.until(|own| errors(own) == [true]).await;

    // The next try has to wait for a few seconds
    tokio::time::sleep(Duration::from_secs(5)).await;
    fill(&at_a, "Pairing code", &code);
    next(&at_a);
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| !has_dialog(own) && rows(own).len() == 2 && rows(own)[1].1.starts_with("Connected - ")).await;
    }
    // Where it was asked for, the new one in the list says enough
    at_b.until(|own| !own.toasts.is_empty()).await;
    assert!(at_b.toasts[0].starts_with("Computer added: "), "{:?}", at_b.toasts);
    assert_eq!((rows(&at_a)[1].0.as_str(), at_a.toasts.len()), ("Basement", 0));

    // One that's away can still be removed, and hears of it once it's back
    b.stop();
    // It's noticed at the next call, which a new name makes at once
    press(&at_a, "Info");
    at_a.until(|own| shows(own, "Change Name")).await;
    press(&at_a, "Change Name");
    at_a.until(has_dialog).await;
    fill(&at_a, "Name", "Attic");
    press(&at_a, "Save");
    at_a.until(|own| !has_dialog(own)).await;
    at_a.act("PaperModal", |_| true, "onNavigate", 1.into());
    at_a.until(|own| rows(own).len() == 2 && rows(own)[1].1.starts_with("Unavailable - ")).await;
    press(&at_a, "Remove");
    at_a.until(|own| asks(own, "Remove Basement?")).await;
    press(&at_a, "Remove Computer");
    at_a.until(|own| !has_dialog(own) && rows(own).len() == 1).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
    b.again();
    let mut at_b = b.window().await;
    open(&mut at_b).await;
    at_b.until(|own| rows(own).len() == 1).await;
}

/// The page of another, which says what it is and changes what's its own.
#[tokio::test]
async fn another_computer_has_a_page() {
    let (a, mut b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    open(&mut at_a).await;
    at_a.until(|own| rows(own).len() == 2 && rows(own)[1].1.starts_with("Connected")).await;
    let id = at_a.all("PaperListItem").iter().filter(|row| !row["status"].is_null()).nth(1).unwrap()["value"].as_str().unwrap().to_string();
    at_a.act("PaperButton", |button| button["key"] == format!("list.info {id}"), "onClick", Value::Null);
    at_a.until(|own| shows(own, "Architecture") && shows(own, "Refuse taken ports") && shows(own, "Remove Computer")).await;

    let icon = |window: &Window| window.all("PaperPageHeader")[0]["icon"].clone();
    let detected = icon(&at_a);
    at_a.act("PaperInput", |input| input["type"] == "symbol", "onChange", "emoji:🦊".into());
    at_a.until(|own| icon(own) == "emoji:🦊").await;
    at_b.until(|own| own.news.iter().any(|news| matches!(news, Control::Computers { own, .. } if own.icon == "emoji:🦊"))).await;
    press(&at_a, "Reset to the detected icon");
    at_a.until(|own| icon(own) == detected).await;

    at_a.act("PaperToggle", |_| true, "onChange", true.into());
    let refuses = |window: &Window| window.all("PaperToggle").iter().any(|toggle| toggle["checked"] == true);
    let kept = b.home().with_file_name("ports.json");
    at_a.until(refuses).await;
    while !std::fs::read_to_string(&kept).is_ok_and(|text| text.contains("refuse")) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    b.stop();
    at_a.act("PaperToggle", |_| true, "onChange", false.into());
    at_a.until(|own| shows(own, "can't be reached") && shows(own, "Try again") && own.toasts.iter().any(|toast| toast.contains("not saved"))).await;
    b.again();
    b.window().await;
    at_a.act("PaperError", |_| true, "onAction", Value::Null);
    // It was kept there
    at_a.until(|own| !shows(own, "can't be reached") && refuses(own)).await;
}

/// It's for whoever sees it, so it ends when nobody does.
#[tokio::test]
async fn a_code_ends_with_its_window() {
    let a = Computer::start("a", PROGRAM);
    let mut window = a.window().await;
    let shows = |window: &Window| window.news.iter().rev().find_map(|news| if let Control::Pairing { code, .. } = news { Some(code.is_some()) } else { None });
    open(&mut window).await;
    window.until(|own| rows(own).len() == 1).await;
    // Nobody reaches this one until that's allowed
    press(&window, "Show Code");
    window.until(|own| asks(own, "Paperboard will listen on your network")).await;
    press(&window, "Cancel");
    window.until(|own| !has_dialog(own)).await;
    assert_eq!(shows(&window), Some(false));
    open_with(&mut window, "Show Code").await;
    window.until(|own| shows(own) == Some(true)).await;
    window.control(&Control::CloseView { view: window.view });
    window.until(|own| shows(own) == Some(false)).await;
}
