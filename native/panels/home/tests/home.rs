//! Home on two computers that are paired, with this test as a window on each.
use std::fs;

use paper::{Action, ViewMessage, WidgetAdded, WidgetMoved, WidgetRoom};
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

const PROGRAM: &str = env!("CARGO_BIN_EXE_home");

fn shows(window: &Window, text: &str) -> bool {
    window.shown.to_string().contains(text)
}

fn do_with_grid(window: &Window, handler: &str, value: Value) {
    window.act("PaperWidgetGrid", |_| true, handler, value);
}

fn press(window: &Window, words: &str) {
    let is = |button: &Value| button["children"].as_array().unwrap().contains(&json!({ "Text": words }));
    window.act("PaperButton", is, "onClick", Value::Null);
}

/// Shows Home with room for so many cells across.
async fn look(window: &mut Window, across: u32) {
    window.open();
    window.until(|own| !own.all("PaperWidgetGrid").is_empty()).await;
    do_with_grid(window, "onRoom", json!(WidgetRoom { across, rows: 6, seen: true, phone: false }));
    window.until(|own| !own.all("PaperWidgetTile").is_empty() || shows(own, "Home")).await;
}

/// Where each widget is, by what it's called.
fn tiles(window: &Window) -> Vec<(String, u64, u64)> {
    let place = |tile: &Value| (tile["label"].as_str().unwrap().into(), tile["x"].as_u64().unwrap(), tile["y"].as_u64().unwrap());
    window.all("PaperWidgetTile").iter().map(place).collect()
}

#[tokio::test]
async fn it_is_the_same_on_every_computer_once_someone_arranges_it() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    look(&mut at_a, 8).await;
    look(&mut at_b, 4).await;
    at_a.until(|own| tiles(own).len() == 7 && !own.all("PaperWidgetRing").is_empty()).await;
    let clock = at_a.all("PaperWidgetTile")[0]["key"].clone();
    // One that's on another widget goes nowhere
    do_with_grid(&at_a, "onMove", json!(WidgetMoved { key: clock.as_str().unwrap().into(), x: 1, y: 1 }));
    do_with_grid(&at_a, "onMove", json!(WidgetMoved { key: clock.as_str().unwrap().into(), x: 4, y: 3 }));
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| tiles(own).iter().any(|(name, x, y)| name == "Clock" && (*x, *y) == (4, 3))).await;
    }
    // The other one's window has it with the figures of the computer that it's about
    at_b.until(|own| own.all("PaperWidgetRing").len() == 2 && shows(own, "CPU · ")).await;

    // More of them, one about the other computer
    do_with_grid(&at_a, "onEdit", Value::Null);
    at_a.until(|own| shows(own, "Choose where a widget comes from")).await;
    at_a.act("PaperList", |list| list["key"] == "sources", "onValueChange", "paperboard".into());
    at_a.until(|own| own.all("PaperWidgetPreview").len() == 9).await;
    let other = at_a.all("PaperSelectMenu").iter().find(|own| own["key"] == "paperboard/uptime computer").unwrap()["children"][1].clone();
    let other = other["PaperSelectMenuItem"]["value"].clone();
    at_a.act("PaperSelectMenu", |own| own["key"] == "paperboard/uptime computer", "onValueChange", other);
    at_a.until(|own| {
        own.all("PaperSelectMenu")
            .iter()
            .any(|own| own["key"] == "paperboard/uptime computer" && own["value"] != own["children"][0]["PaperSelectMenuItem"]["value"])
    })
    .await;
    let add = |key: &str, at| json!(WidgetAdded { key: key.into(), at, across: 8, page: 0 });
    do_with_grid(&at_a, "onAdd", add("paperboard/uptime", None));
    do_with_grid(&at_a, "onAdd", add("paperboard/flag", Some((7, 7))));
    for window in [&mut at_a, &mut at_b] {
        window
            .until(|own| {
                tiles(own).len() == 9 && tiles(own).iter().any(|(name, x, y)| name.starts_with("Uptime (") && (*x, *y) == (0, 0)) && shows(own, "Pride flag")
            })
            .await;
    }
    do_with_grid(&at_a, "onAdd", add("paperboard/flag", Some((7, 7))));
    do_with_grid(&at_a, "onRemove", clock);
    do_with_grid(&at_a, "onDone", Value::Null);
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| tiles(own).len() == 8 && !shows(own, "PaperWidgetGallery")).await;
    }
    // Pressing a computer in its widget opens it in Settings
    let rows = at_a.all("PaperWidgetRows").into_iter().flat_map(|own| own["rows"].as_array().unwrap().clone()).collect::<Vec<_>>();
    at_a.say(&ViewMessage::Act { on: Action::new(&rows[1]["onClick"]), value: Value::Null });
    at_a.until(|own| own.opened.iter().any(|(panel, at)| panel == "settings" && *at == format!("computers/{}", rows[1]["key"].as_str().unwrap()))).await;
}

#[tokio::test]
async fn one_that_cannot_be_read_is_never_saved_over() {
    let mut a = Computer::start("a", PROGRAM);
    let mut window = a.window().await;
    look(&mut window, 4).await;
    let key = window.all("PaperWidgetTile")[1]["key"].clone();
    do_with_grid(&window, "onRemove", key);
    window.until(|own| tiles(own).len() == 6).await;
    let file = a.dir.path().join("local/shared.json");
    a.stop();
    let kept = fs::read_to_string(&file).unwrap();
    assert!(kept.contains("home/window"), "{kept}");
    fs::write(&file, kept.replace("\"version\": 2", "\"version\": 3").replace("\"version\":2", "\"version\":3")).unwrap();
    a.again();
    let mut window = a.window().await;
    look(&mut window, 4).await;
    window.until(|own| shows(own, "Home layout version 3 is not one this Paperboard reads")).await;
    assert_eq!(tiles(&window), []);
    press(&window, "Start over with an empty Home");
    window.until(|own| shows(own, "Welcome home")).await;
}
