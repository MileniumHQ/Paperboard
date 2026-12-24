//! The photos of two computers, with this test as the window.
#![cfg(unix)]
mod common;

use std::{fs, path::Path};

use common::*;
use paper::{FileFact, FileKind, FileRef, FilesPut};
use pictures::image::RgbImage;
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

fn draw(root: &Path, path: &str) {
    fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
    RgbImage::new(640, 480).save(root.join(path)).unwrap();
}

#[tokio::test]
async fn photos_of_every_computer_are_together() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    draw(&root(&a), "Trip/20240719_180455.png");
    draw(&root(&b), "Phone/20240720_080000.png");
    draw(&root(&b), "Phone/20230101_120000.png");
    fs::write(root(&b).join("Phone/Notes.txt"), "not one").unwrap();
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    go_to(&mut at_a, 1).await;

    at_a.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!("photos"));
    let on_b = ["drive/Phone/20230101_120000.png", "drive/Phone/20240720_080000.png"];
    finds(&mut at_a, "photos", [&["drive/Trip/20240719_180455.png"], &on_b]).await;
    let of_b = |own: &Value, what: &str, path: &str| format!("{}/{path}", own[what][1].as_str().unwrap());
    let shown = view(&at_a);
    let facts = at_a.fetch(&of_b(&shown, "facts", on_b[1]));
    let square = at_a.fetch(&of_b(&shown, "squares", on_b[1]));
    at_a.until(|own| [facts, square].iter().all(|stream| own.files[stream].ended.is_some())).await;
    let facts: Vec<FileFact> = serde_json::from_slice(&at_a.files[&facts].bytes).unwrap();
    let is = |label: &str, value: String| FileFact { label: label.into(), value };
    assert_eq!(facts, [is("Taken", paper::lang::clock(1_721_462_400_000)), is("Dimensions", "640 × 480".into())]);
    assert_eq!(pictures::image::load_from_memory(&at_a.files[&square].bytes).unwrap().width(), 400);

    // Times and words find them on every computer
    press(&at_a, "PaperButton", "find", Value::Null);
    shows(&mut at_a, "Dates, places, albums…").await;
    let type_it = |window: &Window, words: &str| window.act("PaperInput", |own| own["key"] == json!("search"), "onInput", json!(words));
    type_it(&at_a, "photos from july 20 2024");
    at_a.until(|own| list(own).contains("dates")).await;
    finds(&mut at_a, "photos search", [&[], &on_b[1..]]).await;
    type_it(&at_a, "trip 2024");
    at_a.until(|own| list(own).contains(r#""words":"trip""#)).await;
    finds(&mut at_a, "photos search", [&["drive/Trip/20240719_180455.png"], &[]]).await;
    type_it(&at_a, "last sum");
    shows(&mut at_a, "last summer").await;
    press(&at_a, "PaperButton", "stop finding", Value::Null);
    at_a.until(|own| view(own)["key"] == json!("photos")).await;

    // The window says how many are chosen, and which they are once something's done with them
    act(&at_a, "onCount", 1);
    shows(&mut at_a, "1 selected").await;
    assert_eq!(view(&at_a)["choosing"], json!(true));
    let chosen = FileRef { list: view(&at_a)["lists"][1].as_str().unwrap().into(), path: on_b[0].into(), kind: FileKind::File };
    at_a.act("PaperButton", |own| own["key"] == json!("trash") && own["of"] == json!("photos"), "onClick", json!([chosen]));
    finds(&mut at_a, "photos", [&["drive/Trip/20240719_180455.png"], &on_b[1..]]).await;
    act(&at_a, "onCount", 0);
    at_a.until(|own| view(own)["choosing"] == json!(false)).await;
}

/// The cards of collections, by what they're called and what's said below.
fn cards(window: &Window) -> Vec<(String, String)> {
    let text = |own: &Value, of: &str| own[of].as_str().unwrap_or_default().to_string();
    window.all("PaperMediaCard").iter().map(|own| (text(own, "title"), text(own, "subtitle"))).collect()
}

fn press(window: &Window, component: &str, key: &str, value: Value) {
    window.act(component, |own| own["key"] == json!(key), "onClick", value);
}

#[tokio::test]
async fn an_album_is_of_every_computer_and_follows_its_photos() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    draw(&root(&a), "20240719_180455.png");
    draw(&root(&b), "Phone/20240720_080000.png");
    draw(&root(&b), "Phone/20240720_090000.png");
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    go_to(&mut at_a, 1).await;
    at_a.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!("photos"));
    finds(&mut at_a, "photos", [&["drive/20240719_180455.png"], &["drive/Phone/20240720_080000.png", "drive/Phone/20240720_090000.png"]]).await;
    let lists: Vec<String> = serde_json::from_value(view(&at_a)["lists"].clone()).unwrap();
    let photo = |computer: usize, path: &str| FileRef { list: lists[computer].clone(), path: path.into(), kind: FileKind::File };

    // The photos of a day are together too, and the last ones come first
    press(&at_a, "PaperButton", "collections.title", Value::Null);
    let day = |day: i64| paper::lang::day(day * 24 * 60 * 60 * 1000);
    at_a.until(|own| cards(own) == [(day(19_924), "2 photos".into()), (day(19_923), "1 photo".into())]).await;
    press(&at_a, "PaperButton", "photos.all", Value::Null);
    at_a.until(|own| view(own).is_object()).await;
    let some = [photo(0, "drive/20240719_180455.png"), photo(1, "drive/Phone/20240720_080000.png")];
    act(&at_a, "onCount", 2);
    shows(&mut at_a, "2 selected").await;
    press(&at_a, "PaperButton", "to album", json!(some));
    shows(&mut at_a, "Add 2 photos to an album").await;
    at_a.act("PaperInput", |own| own["key"] == json!("name"), "onInput", json!(" Summer "));
    at_a.until(|own| own.all("PaperButton").iter().any(|own| own["key"] == json!("do it") && own["disabled"] != json!(true))).await;
    press(&at_a, "PaperButton", "do it", Value::Null);
    at_a.until(|own| own.toasts.iter().any(|own| own.contains("Added 2 photos to “Summer”"))).await;
    press(&at_a, "PaperButton", "collections.title", Value::Null);
    at_a.until(|own| cards(own).contains(&("Summer".into(), "2 photos".into()))).await;
    let album = at_a.all("PaperMediaCard").into_iter().find(|own| own["title"] == json!("Summer")).unwrap();
    // Two aren't enough for a square of them
    let cover = at_a.fetch(album["tiles"].as_array().unwrap()[0].as_str().unwrap());
    at_a.until(|own| own.files[&cover].ended == Some(Ok(()))).await;
    assert_eq!(pictures::image::load_from_memory(&at_a.files[&cover].bytes).unwrap().height(), 400);
    press(&at_a, "PaperMediaCard", album["key"].as_str().unwrap(), Value::Null);
    let key = format!("photos {}", album["key"].as_str().unwrap());
    finds(&mut at_a, &key, [&["drive/20240719_180455.png"], &["drive/Phone/20240720_080000.png"]]).await;

    // It's in the album where it is now, whichever computer that is
    let own_place = lists[0].split('/').next().unwrap().to_string() + "/drive";
    let put = FilesPut { files: vec![some[1].clone()], ..Default::default() };
    at_a.act("PaperListItem", |own| own["value"] == json!(own_place), "onPut", json!(put));
    finds(&mut at_a, &key, [&["drive/20240719_180455.png", "drive/20240720_080000.png"], &[]]).await;

    // What's taken out is put back, and a name is of the album on every computer
    at_a.act("PaperContextMenuItem", |own| own["icon"] == json!("remove_circle"), "onClick", json!(some[0]));
    finds(&mut at_a, &key, [&["drive/20240720_080000.png"], &[]]).await;
    act(&at_a, "onUndo", Value::Null);
    finds(&mut at_a, &key, [&["drive/20240719_180455.png", "drive/20240720_080000.png"], &[]]).await;
    press(&at_a, "PaperButton", "album menu", Value::Null);
    shows(&mut at_a, "Delete Album").await;
    at_a.act("PaperContextMenuItem", |own| own["icon"] == json!("edit"), "onClick", Value::Null);
    shows(&mut at_a, "Rename album").await;
    at_a.act("PaperInput", |own| own["key"] == json!("name"), "onInput", json!("July"));
    at_a.act("PaperInput", |own| own["key"] == json!("name"), "onSubmit", json!("July"));
    at_a.until(|own| view(own)["label"] == json!("July")).await;
    at_b.open();
    go_to(&mut at_b, 1).await;
    at_b.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!("photos"));
    shows(&mut at_b, "Library").await;
    press(&at_b, "PaperButton", "collections.title", Value::Null);
    at_b.until(|own| cards(own).contains(&("July".into(), "2 photos".into()))).await;

    // Its photos stay
    press(&at_a, "PaperButton", "album menu", Value::Null);
    shows(&mut at_a, "Delete Album").await;
    at_a.act(
        "PaperContextMenuItem",
        |own| own["icon"] == json!("delete") && own["danger"] == json!(true) && own["keybind"] != json!("Delete"),
        "onClick",
        Value::Null,
    );
    shows(&mut at_a, "Its photos stay in Drive.").await;
    press(&at_a, "PaperButton", "delete", Value::Null);
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| !own.shown.to_string().contains("July") && cards(own).len() == 2).await;
    }
    assert!(root(&a).join("20240719_180455.png").exists());
}
