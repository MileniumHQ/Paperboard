//! Folders that are backed up, looked at as they were, and put back. The windows are on another computer
//! than the files.
#![cfg(unix)]
mod common;

use std::{fs, path::Path, thread::sleep, time::Duration};

use common::*;
use paper::{FileKind, FileRef, FileRow};
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

fn press(window: &Window, key: &str) {
    window.act("PaperButton", |button| button["key"] == json!(key), "onClick", Value::Null);
}

/// The first item with these words in any menu that's in the window.
fn choose(window: &Window, words: &str, value: Value) {
    window.act("PaperContextMenuItem", |item| item["children"] == json!(words), "onClick", value);
}

fn folder(window: &Window, path: &str) -> FileRef {
    FileRef { kind: FileKind::Folder, ..file(window, path) }
}

/// The versions that are shown, by what the timeline says of them. The first item leads back.
fn versions(window: &Window) -> Vec<Value> {
    let list = window.all("PaperList").into_iter().find(|list| list["key"] == json!("timeline")).unwrap_or_default();
    list["children"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["PaperListItem"]["icon"] == json!("history"))
        .map(|item| item["PaperListItem"].clone())
        .collect()
}

async fn has_versions(window: &mut Window, count: usize) {
    window.until(|own| versions(own).len() == count).await;
}

/// The name of each, with what's said of how it's different now.
async fn past(window: &mut Window) -> Vec<(String, Option<String>)> {
    window.until(|own| list(own).contains("/old/")).await;
    let stream = follow(window);
    window.until(|own| own.files[&stream].rows().is_some()).await;
    let row = |row: FileRow| (row.path, row.badge.map(|badge| badge.label));
    window.files[&stream].rows().unwrap().into_iter().map(row).collect()
}

fn is(rows: &[(&str, &str)]) -> Vec<(String, Option<String>)> {
    rows.iter().map(|(path, badge)| (path.to_string(), (!badge.is_empty()).then(|| format!("{badge} since")))).collect()
}

fn guarded(computer: &Computer) -> Value {
    let kept = fs::read(root(computer).with_file_name("protected.json")).unwrap_or_default();
    serde_json::from_slice(&kept).unwrap_or_default()
}

fn write(root: &Path, files: &[(&str, &str)]) {
    for (path, text) in files {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

#[tokio::test]
async fn a_folder_is_backed_up_and_comes_back_as_it_was() {
    let (a, mut b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    let files = root(&b);
    write(&files, &[("Trip/one.txt", "1"), ("Trip/Day/two.txt", "2"), ("Trip/three.txt", "3")]);
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    go_to(&mut at_a, 1).await;
    let top = follow(&mut at_a);
    lists(&mut at_a, top, &["Trip"]).await;

    choose(&at_a, "Back Up…", json!([folder(&at_a, "Trip")]));
    shows(&mut at_a, "Back up “Trip”").await;
    let select = |window: &Window, key: &str, value: &str| window.act("PaperSelectMenu", |own| own["key"] == json!(key), "onValueChange", json!(value));
    // On the other computer, once b knows that it's there
    let is_other = |own: &Value| own["value"].as_str().is_some_and(|id| id.starts_with("c-")) && !own["children"].to_string().contains("not here");
    let other = |window: &Window| window.all("PaperSelectMenuItem").into_iter().find(is_other).map(|own| own["value"].clone());
    at_a.until(|own| other(own).is_some()).await;
    let place = other(&at_a).unwrap();
    select(&at_a, "backups.keptIn", place.as_str().unwrap());
    select(&at_a, "backups.keep", "3");
    press(&at_a, "guard");
    until(|| guarded(&b)[0]["last"]["at"].is_u64()).await;
    let own = guarded(&b)[0].clone();
    assert!(a.dir.path().join("backups/panels/dev.paperboard.drive").join(own["id"].as_str().unwrap()).is_dir());
    assert_eq!((&own["path"], &own["keep"], &own["everyHours"], &own["last"]["error"]), (&json!("Trip"), &json!(3), &json!(24), &Value::Null));

    // Looked at from a file in it, and what's different since is said
    act(&at_a, "onOpen", folder(&at_a, "Trip"));
    at_a.until(|own| view(own)["folder"] == json!("Trip")).await;
    choose(&at_a, "Earlier Versions", json!([file(&at_a, "Trip/one.txt")]));
    has_versions(&mut at_a, 1).await;
    assert_eq!(view(&at_a)["chosen"], json!(["one.txt"]));
    assert_eq!(past(&mut at_a).await, is(&[("Day", ""), ("one.txt", ""), ("three.txt", "")]));
    write(&files, &[("Trip/one.txt", "one now"), ("Trip/four.txt", "4")]);
    fs::remove_file(files.join("Trip/three.txt")).unwrap();
    fs::remove_dir_all(files.join("Trip/Day")).unwrap();
    assert_eq!(past(&mut at_a).await, is(&[("Day", "Deleted"), ("one.txt", "Changed"), ("three.txt", "Deleted")]));
    let was = view(&at_a)["sources"][0].as_str().unwrap().to_string();
    let read = at_a.fetch(&format!("{was}/Day/two.txt"));
    at_a.until(|own| own.files[&read].ended.is_some()).await;
    assert_eq!((at_a.files[&read].bytes.as_slice(), &at_a.files[&read].ended), (&b"2"[..], &Some(Ok(()))));

    // One goes back where it was, with its folder. Another is there already
    act(&at_a, "onChoose", json!([file(&at_a, "Day/two.txt"), file(&at_a, "one.txt")]));
    shows(&mut at_a, r#""Put Back""#).await;
    press(&at_a, "restore");
    shows(&mut at_a, "“one.txt” is already there").await;
    press(&at_a, "replace");
    at_a.until(|own| view(own)["folder"].as_str().is_some_and(|folder| folder.starts_with("Trip"))).await;
    until(|| content(files.join("Trip/one.txt")) == b"1" && content(files.join("Trip/Day/two.txt")) == b"2").await;
    assert_eq!(content(files.join("Trip/four.txt")), b"4");
    assert!(!files.join("Trip/three.txt").exists());

    // A folder that was moved goes on with its backups, and so it does after its computer stopped
    go_to(&mut at_a, 1).await;
    at_a.act("PaperBreadcrumbs", |_| true, "onNavigate", json!(""));
    at_a.until(|own| view(own)["folder"] == json!("")).await;
    act(&at_a, "onRename", paper::FileNamed { file: folder(&at_a, "Trip"), name: "Old trip".into() });
    until(|| guarded(&b)[0]["path"] == json!("Old trip")).await;
    b.stop();
    b.again();
    at_a.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!("backups"));
    at_a.until(|own| own.shown.to_string().contains("Next")).await;
    let id =
        at_a.all("PaperListItem").into_iter().find(|item| item["icon"] == json!("shield") && item["children"] == json!("Old trip")).unwrap()["value"].clone();
    let menu = |window: &Window| window.act("PaperListItem", |item| item["value"] == id, "onContextMenu", Value::Null);
    menu(&at_a);
    shows(&mut at_a, "Back Up Now").await;
    choose(&at_a, "Back Up Now", Value::Null);
    at_a.act("PaperListItem", |item| item["value"] == id, "onClick", Value::Null);
    has_versions(&mut at_a, 2).await;

    // All of the first one, when none is chosen. Nothing that's there is lost
    let first = versions(&at_a)[1]["value"].clone();
    at_a.act("PaperList", |list| list["key"] == json!("timeline"), "onValueChange", first.clone());
    at_a.until(|own| list(own).contains(first.as_str().unwrap())).await;
    press(&at_a, "restore");
    shows(&mut at_a, "2 items are already there").await;
    press(&at_a, "keepBoth");
    until(|| content(files.join("Old trip/three.txt")) == b"3" && files.join("Old trip/Day 2").is_dir()).await;
    at_a.until(|own| view(own)["folder"] == json!("Old trip")).await;

    // It's stopped, and its backups stay until they're removed
    at_a.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!("backups"));
    at_a.until(|own| !own.all("PaperBreadcrumbs").is_empty() && own.all("PaperFileView").is_empty()).await;
    menu(&at_a);
    shows(&mut at_a, "Stop Backing Up").await;
    choose(&at_a, "Stop Backing Up", Value::Null);
    shows(&mut at_a, "Not backed up anymore").await;
    assert_eq!(guarded(&b)[0]["stopped"], json!(true));
    menu(&at_a);
    shows(&mut at_a, "Remove All Backups…").await;
    choose(&at_a, "Remove All Backups…", Value::Null);
    shows(&mut at_a, "Remove all backups of “Old trip”?").await;
    press(&at_a, "delete");
    shows(&mut at_a, "Nothing is backed up yet").await;
    assert_eq!(guarded(&b), json!([]));
    let kept = fs::read_dir(a.dir.path().join("backups/panels/dev.paperboard.drive")).unwrap();
    let left: Vec<_> = kept.flatten().flat_map(|own| fs::read_dir(own.path()).unwrap().flatten()).map(|own| own.path()).collect();
    assert_eq!(left, [] as [std::path::PathBuf; 0]);
}

async fn until(is: impl Fn() -> bool) {
    for _ in 0..600 {
        if is() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("it never was");
}

#[tokio::test]
async fn one_that_is_due_is_backed_up_without_a_window() {
    let mut a = Computer::start("a", PROGRAM);
    let files = root(&a);
    a.stop();
    write(&files, &[("Trip/one.txt", "1")]);
    fs::create_dir_all(files.join("Empty")).unwrap();
    let own = |id: &str, path: &str, next: u64| json!({"id": id, "place": "drive", "path": path, "disk": null, "everyHours": 1, "keep": 1, "next": next, "last": null});
    // As v0.5 left them. The last one's disk isn't here
    let away = json!({"id": "03", "place": "disk:storage-0", "path": "", "disk": {"id": "disk:storage-0", "name": "Stick"}, "everyHours": 1, "keep": 1, "next": 0, "last": null});
    let all = json!([own("01", "Trip", 0), own("02", "Empty", 0), away]);
    let saved = files.with_file_name("protected.json");
    fs::write(&saved, all.to_string()).unwrap();
    fs::create_dir_all(a.dir.path().join("backups")).unwrap();
    let chosen = json!({"version": 1, "destinations": [], "panels": {"dev.paperboard.drive": "local"}});
    fs::write(a.dir.path().join("backups/destinations.json"), chosen.to_string()).unwrap();
    a.again();
    until(|| guarded(&a)[0]["last"]["at"].is_u64() && guarded(&a)[1]["last"]["at"].is_u64()).await;
    let first = guarded(&a);
    assert_eq!((&first[0]["last"]["error"], &first[2]["last"]), (&Value::Null, &Value::Null));
    assert!(first[1]["last"]["error"].as_str().unwrap().contains("“Empty” is empty"));
    // Nobody was there to see that, so it's told wherever Paperboard shows what went wrong
    let mut window = a.window().await;
    let problems = window.problems().await;
    let of = |field: &str| problems.as_array().unwrap().iter().map(|own| own[field].clone()).collect::<Vec<_>>();
    assert_eq!((of("key"), of("title")), (vec![json!("backup/02")], vec![json!("“Empty” couldn't be backed up")]));
    drop(window);

    // It's due again, and only the newest is kept
    a.stop();
    let mut again = first.clone();
    again[0]["next"] = json!(0);
    fs::write(&saved, again.to_string()).unwrap();
    sleep(Duration::from_millis(5));
    write(&files, &[("Trip/two.txt", "2")]);
    a.again();
    until(|| guarded(&a)[0]["last"]["at"] != first[0]["last"]["at"]).await;
    let mut window = a.window().await;
    window.open();
    window.until(|own| !view(own).is_null()).await;
    window.act("PaperListItem", |item| item["value"].as_str().is_some_and(|value| value.ends_with("/drive")), "onContextMenu", Value::Null);
    choose(&window, "Earlier Versions", json!([folder(&window, "Trip")]));
    has_versions(&mut window, 1).await;
    // The folder's own versions, as it's backed up itself
    assert_eq!(past(&mut window).await, is(&[("one.txt", ""), ("two.txt", "")]));
}
