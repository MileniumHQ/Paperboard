//! The photos of two computers, with this test as the window.
#![cfg(unix)]
mod common;

use std::{fs, path::Path};

use common::*;
use paper::{FileFact, FileKind, FileRef};
use pictures::image::RgbImage;
use serde_json::{Value, json};
use testkit::{Computer, pair};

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
