//! What Home shows of Drive, with this test as Home.
mod common;

use std::fs;

use common::*;
use paper::{FileKind, FileRef, FilesOffered, ViewMessage};
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

/// What a widget's rows say.
fn rows(window: &Window) -> Vec<String> {
    let all = window.all("PaperWidgetRows");
    all.iter().flat_map(|own| own["rows"].as_array().unwrap()).map(|row| row["label"].as_str().unwrap().into()).collect()
}

#[tokio::test]
async fn its_widgets_show_the_files_of_every_computer() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b, mut recent, mut starred, mut storage) = (a.window().await, b.window().await, a.window().await, a.window().await, a.window().await);
    for (computer, name) in [(&a, "one.txt"), (&b, "two.txt")] {
        fs::create_dir_all(root(computer)).unwrap();
        fs::write(root(computer).join(name), name).unwrap();
    }
    recent.open_widget("recents", (2, 2), &[]);
    starred.open_widget("starred", (2, 1), &[]);
    storage.open_widget("storage", (2, 1), &[]);
    shows(&mut recent, "No recent files").await;
    shows(&mut starred, "Nothing starred").await;
    storage.until(|own| own.all("PaperWidgetStat").iter().any(|stat| stat["value"].as_str().unwrap().ends_with(" free"))).await;

    pair(&mut at_a, &mut at_b, &b).await;
    shows(&mut storage, "2 disks").await;
    at_a.open();
    for (computer, name) in [(0, "one.txt"), (1, "two.txt")] {
        go_to(&mut at_a, computer).await;
        act(&at_a, "onOpen", file(&at_a, name));
        recent.until(|own| rows(own).first().is_some_and(|first| first == name)).await;
    }
    assert_eq!(rows(&recent), ["two.txt", "one.txt"]);
    let star = |own: &Value| own["tag"] == json!("starred") && own["untagged"] == json!(true);
    at_a.act("PaperContextMenuItem", star, "onClick", json!([file(&at_a, "two.txt")]));
    starred.until(|own| rows(own) == ["two.txt"]).await;

    starred.act("PaperWidget", |_| true, "onPress", Value::Null);
    starred.until(|own| !own.opened.is_empty()).await;
}

#[tokio::test]
async fn files_let_go_on_its_widget_go_where_someone_says() {
    let a = Computer::start("a", PROGRAM);
    let (mut home, mut first, mut left, mut window) = (a.window().await, a.window().await, a.window().await, a.window().await);
    fs::create_dir_all(root(&a).join("Trips")).unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let from = elsewhere.path().join("beach.txt");
    fs::write(&from, "sand").unwrap();
    home.open_widget("drop", (1, 1), &[]);
    shows(&mut home, "Drop files").await;
    let hand = async |home: &mut Window, window: &mut Window| {
        let offered: FilesOffered = home.offer(&[("beach.txt", &from)], &[]);
        let known = home.opened.len();
        home.act("PaperWidgetDrop", |_| true, "onOffer", json!(offered));
        home.until(|own| own.opened.len() > known).await;
        window.open_from(home);
        assert!(!home.has_offers() && window.has_offers());
        shows(window, "Add “beach.txt” to Drive").await;
    };
    let is_picker = |own: &Value| own["onOpen"].to_string().contains("AddOpen");
    let picks = |own: &Window| own.all("PaperFileView").into_iter().find(is_picker);

    // They're let go when someone changes their mind, or goes elsewhere
    hand(&mut home, &mut first).await;
    first.act("PaperModal", |_| true, "onClose", Value::Null);
    first.until(|own| !own.has_offers() && picks(own).is_none()).await;
    hand(&mut home, &mut left).await;
    left.say(&ViewMessage::Left);
    left.until(|own| !own.has_offers()).await;

    hand(&mut home, &mut window).await;
    let list = picks(&window).unwrap()["lists"][0].as_str().unwrap().to_string();
    let folders = window.fetch(&format!("{list}/"));
    lists(&mut window, folders, &["Trips"]).await;
    let folder = FileRef { list, path: "Trips".into(), kind: FileKind::Folder };
    window.act("PaperFileView", is_picker, "onChoose", json!([folder]));
    shows(&mut window, "Add to “Trips”").await;
    window.act("PaperButton", |button| button["key"] == json!("add"), "onClick", Value::Null);
    window.until(|own| !own.has_offers() && view(own)["folder"] == json!("Trips")).await;
    assert_eq!(content(root(&a).join("Trips/beach.txt")), b"sand");
}
