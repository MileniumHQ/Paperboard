//! The photos of two computers, with this test as the window.
mod common;

use std::{
    fs,
    path::Path,
    time::{Duration, SystemTime},
};

use common::*;
use paper::{Action, FileFact, FileKind, FileRef, FilesPut, ViewMessage};
use pictures::image::RgbImage;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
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
    press(&at_a, "PaperButton", "go", Value::Null);
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| !own.shown.to_string().contains("July") && cards(own).len() == 2).await;
    }
    assert!(root(&a).join("20240719_180455.png").exists());
}

fn digest(text: &str) -> Vec<u8> {
    Sha256::digest(text)[..16].into()
}

/// These photos, and what v0.5 kept once it had recognized them: a face in each, by whose it is.
fn recognized(computer: &Computer, photos: &[(&str, usize)], setting: Option<&str>) {
    let data = root(computer).parent().unwrap().to_path_buf();
    let (mut described, mut faces) = (Vec::new(), Vec::new());
    for (path, who) in photos {
        draw(&root(computer), path);
        let file = fs::File::options().write(true).open(root(computer).join(path)).unwrap();
        file.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000)).unwrap();
        let key = digest(&format!("{path}\0{}\0{}", file.metadata().unwrap().len(), 1_700_000_000_000_u64));
        described.extend(key.iter().chain(&[0; 768]));
        // The first one, a person, sure, and in the middle half of the photo
        let part = [16384_u16, 16384, 32768, 32768].map(u16::to_le_bytes).concat();
        let looks = (0..128).map(|at| if at == *who { 127 } else { 0 });
        faces.extend(key.into_iter().chain([0, 0, 230]).chain(part).chain(looks));
    }
    for (folder, records) in [("photo-descriptions", described), ("photo-faces/people", faces)] {
        fs::create_dir_all(data.join(folder)).unwrap();
        let name: String = digest("drive").iter().map(|own| format!("{own:02x}")).collect();
        fs::write(data.join(folder).join(name), records).unwrap();
    }
    if let Some(setting) = setting {
        fs::write(data.join("recognition.json"), setting).unwrap();
    }
    // Nothing is left to look at, so nobody opens them
    let models = [
        ("yunet-face-detector", "model.onnx"),
        ("sface-face-recognition", "model.onnx"),
        ("yolox-s-object-detector", "model.onnx"),
        ("dinov2-small-pet-recognition", "model.onnx"),
        ("siglip2-base-patch32-256-vision", "vision.onnx"),
        ("siglip2-base-patch32-256-text", "text.onnx"),
        ("siglip2-tokenizer", "tokenizer.model"),
    ];
    let packages = computer.dir.path().join("packages");
    for (name, file) in models {
        fs::create_dir_all(packages.join(name).join("bin")).unwrap();
        fs::write(packages.join(name).join("bin").join(file), "").unwrap();
    }
    let users: Value = models.iter().map(|own| (own.0.to_string(), json!(["dev.paperboard.drive"]))).collect();
    fs::write(packages.join("users.json"), users.to_string()).unwrap();
}

/// Waits for what no window says.
async fn soon(is: impl Fn() -> bool) {
    let until = async {
        while !is() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(20), until).await.expect("waited too long");
}

#[tokio::test]
async fn people_are_the_same_on_every_computer_and_what_v05_knew_of_them_goes_on() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    recognized(&a, &[("one.png", 1), ("two.png", 1)], Some(r#"{"on":true,"changed":5,"leftover":true}"#));
    recognized(&b, &[("three.png", 1), ("four.png", 1), ("five.png", 2), ("six.png", 2), ("seven.png", 2)], None);
    let kept = |computer: &Computer, file: &str| fs::read_to_string(root(computer).parent().unwrap().join(file)).unwrap_or_default();
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    go_to(&mut at_a, 1).await;
    at_a.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!("photos"));
    shows(&mut at_a, "collections.title").await;
    press(&at_a, "PaperButton", "collections.title", Value::Null);
    // The other computer hears that it's on, and a face is the same one on both
    let faces = |own: &Window| cards(own).into_iter().filter(|own| own.0.is_empty() || own.0 == "Zoé").collect::<Vec<_>>();
    let is = |name: &str, count: usize| (name.to_string(), format!("{count} photos"));
    at_a.until(|own| faces(own) == [is("", 4), is("", 3)]).await;
    let card = |own: &Window, nth: usize| own.all("PaperMediaCard").into_iter().filter(|own| own["round"] == json!(true)).nth(nth).unwrap();
    let face = at_a.fetch(card(&at_a, 1)["tiles"][0].as_str().unwrap());
    at_a.until(|own| own.files[&face].ended == Some(Ok(()))).await;
    let small = pictures::image::load_from_memory(&at_a.files[&face].bytes).unwrap();
    assert_eq!((small.width(), small.height()), (200, 200));

    // Whoever has no name is asked about, and every computer hears it
    let press_card = |own: &Window, nth: usize| press(own, "PaperMediaCard", card(own, nth)["key"].as_str().unwrap(), Value::Null);
    let name_them = async |own: &mut Window, name: &str| {
        own.until(|own| own.all("PaperButton").iter().any(|own| own["key"] == json!("add name"))).await;
        press(own, "PaperButton", "add name", Value::Null);
        shows(own, "Who is this?").await;
        own.act("PaperInput", |own| own["key"] == json!("name"), "onInput", json!(name));
        own.until(|own| own.all("PaperButton").iter().any(|own| own["key"] == json!("save") && own["disabled"] != json!(true))).await;
        press(own, "PaperButton", "save", Value::Null);
    };
    press_card(&at_a, 0);
    name_them(&mut at_a, " Zoé ").await;
    at_a.until(|own| list(own).contains(r#"{"person":"#)).await;
    let key = view(&at_a)["key"].as_str().unwrap().to_string();
    soon(|| [&a, &b].iter().all(|own| kept(own, "people.json").contains("Zoé"))).await;
    finds(&mut at_a, &key, [&["drive/one.png", "drive/two.png"], &["drive/four.png", "drive/three.png"]]).await;

    // Someone else with the same name is the same one
    let up = |own: &Window| {
        let back = own.all("PaperPlaces").iter().find_map(|own| own["places"][0].get("onBack").cloned()).unwrap();
        own.say(&ViewMessage::Act { on: Action::new(&back), value: Value::Null });
    };
    up(&at_a);
    at_a.until(|own| faces(own) == [is("Zoé", 4), is("", 3)]).await;
    press_card(&at_a, 1);
    name_them(&mut at_a, "zoe").await;
    at_a.until(|own| view(own)["key"] == json!(key)).await;
    up(&at_a);
    at_a.until(|own| faces(own) == [is("Zoé", 7)]).await;

    // A photo that isn't of them, which is the computer's to know that has it
    press_card(&at_a, 0);
    at_a.until(|own| view(own)["key"] == json!(key)).await;
    let not = FileRef { list: view(&at_a)["lists"][1].as_str().unwrap().into(), path: "drive/three.png".into(), kind: FileKind::File };
    let item = |own: &Window, words: &str| own.all("PaperContextMenuItem").into_iter().find(|own| own["children"] == json!(words)).unwrap();
    at_a.say(&ViewMessage::Act { on: Action::new(&item(&at_a, "This Isn’t Zoé")["onClick"]), value: json!(not) });
    up(&at_a);
    at_a.until(|own| faces(own) == [is("Zoé", 6)]).await;

    // Off, nothing is left of it on any computer
    press(&at_a, "PaperButton", "recognition menu", Value::Null);
    shows(&mut at_a, "Turn Off Recognition…").await;
    at_a.say(&ViewMessage::Act { on: Action::new(&item(&at_a, "Turn Off Recognition…")["onClick"]), value: Value::Null });
    shows(&mut at_a, "Turn off recognition?").await;
    press(&at_a, "PaperButton", "go", Value::Null);
    shows(&mut at_a, "Find people, pets and anything else").await;
    let left = |own: &Computer| {
        let made = ["photo-descriptions", "photo-faces/people"]
            .iter()
            .any(|folder| fs::read_dir(root(own).parent().unwrap().join(folder)).is_ok_and(|mut own| own.next().is_some()));
        made || kept(own, "people.json").contains("Zoé") || own.dir.path().join("packages/siglip2-tokenizer").exists()
    };
    soon(|| !left(&a) && !left(&b)).await;
}
