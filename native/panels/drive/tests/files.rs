//! Files on two computers, with this test as the windows.
#![cfg(unix)]
use std::{
    fs,
    path::{Path, PathBuf},
};

use paper::{FileKind, FileNamed, FileRef, FilesPut};
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

const PROGRAM: &str = env!("CARGO_BIN_EXE_drive");

fn root(computer: &Computer) -> PathBuf {
    computer.dir.path().join("files/dev.paperboard.drive/files")
}

fn view(window: &Window) -> Value {
    window.all("PaperFileView").first().cloned().unwrap_or_default()
}

fn act(window: &Window, handler: &str, value: impl serde::Serialize) {
    window.act("PaperFileView", |_| true, handler, json!(value));
}

fn list(window: &Window) -> String {
    view(window)["lists"][0].as_str().unwrap_or_default().into()
}

fn file(window: &Window, path: &str) -> FileRef {
    FileRef { list: list(window), path: path.into(), kind: FileKind::File }
}

/// Lists the folder that's shown, for as long as the test runs.
fn follow(window: &mut Window) -> u32 {
    let (list, folder) = (list(window), view(window)["folder"].as_str().unwrap_or_default().to_string());
    window.fetch(&format!("{list}/{folder}"))
}

async fn lists(window: &mut Window, stream: u32, paths: &[&str]) {
    window.until(|own| own.files[&stream].rows().is_some_and(|rows| rows.iter().map(|row| &row.path).eq(paths))).await;
}

async fn shows(window: &mut Window, words: &str) {
    window.until(|own| own.shown.to_string().contains(words)).await;
}

/// Goes to Drive's own files on a computer: the one it's on is the first.
async fn go_to(window: &mut Window, computer: usize) {
    let own =
        |window: &Window| window.all("PaperListItem").into_iter().map(|item| item["value"].clone()).filter(|value| value.as_str().unwrap().ends_with("/drive"));
    window.until(|window| own(window).count() > computer).await;
    let place = own(window).nth(computer).unwrap();
    window.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", place.clone());
    let id = place.as_str().unwrap().split('/').next().unwrap().to_string();
    window.until(|own| list(own).starts_with(&id)).await;
}

fn content(path: impl AsRef<Path>) -> Vec<u8> {
    fs::read(path).unwrap_or_default()
}

#[tokio::test]
async fn a_folder_is_followed_and_what_is_done_in_it_can_be_taken_back() {
    let a = Computer::start("a", PROGRAM);
    let root = root(&a);
    fs::create_dir_all(root.join("Trip")).unwrap();
    fs::write(root.join("one.txt"), "1").unwrap();
    let mut window = a.window().await;
    window.open();
    window.until(|own| !view(own).is_null()).await;
    let top = follow(&mut window);
    lists(&mut window, top, &["Trip", "one.txt"]).await;

    // Someone else does something there
    fs::write(root.join("two.txt"), "2").unwrap();
    fs::remove_file(root.join("one.txt")).unwrap();
    lists(&mut window, top, &["Trip", "two.txt"]).await;

    act(&window, "onRename", FileNamed { file: file(&window, "two.txt"), name: "a/b".into() });
    window.until(|own| own.toasts.iter().any(|toast| toast.contains("“/”"))).await;
    act(&window, "onRename", FileNamed { file: file(&window, "two.txt"), name: "2.txt".into() });
    lists(&mut window, top, &["2.txt", "Trip"]).await;
    // It moves within a place
    act(&window, "onPut", FilesPut { folder: "Trip".into(), files: vec![file(&window, "2.txt")], ..Default::default() });
    lists(&mut window, top, &["Trip"]).await;
    assert_eq!(content(root.join("Trip/2.txt")), b"2");
    let files = vec![FileRef { kind: FileKind::Folder, ..file(&window, "Trip") }];
    act(&window, "onDelete", &files);
    lists(&mut window, top, &[]).await;

    for paths in [&["Trip"][..], &["2.txt", "Trip"], &["Trip", "two.txt"]] {
        act(&window, "onUndo", Value::Null);
        lists(&mut window, top, paths).await;
    }
    assert_eq!(content(root.join("two.txt")), b"2");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
}

#[tokio::test]
async fn files_go_between_windows_and_computers() {
    let (a, mut b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    go_to(&mut at_a, 1).await;
    let on_b = follow(&mut at_a);
    lists(&mut at_a, on_b, &[]).await;

    // Larger than what's under way at once, from a window on one computer to the other
    let large: Vec<u8> = (0..20_000_000_u32).map(|at| (at / 7) as u8).collect();
    let (from, other) = (a.home().join("large"), a.home().join("other"));
    fs::write(&from, &large).unwrap();
    fs::write(&other, "o").unwrap();
    let offered = at_a.offer(&[("large", &from), ("Folder/In it/other", &other)], &["Folder", "Folder/Nothing"]);
    act(&at_a, "onPut", FilesPut { offered: Some(offered), ..Default::default() });
    lists(&mut at_a, on_b, &["Folder", "large"]).await;
    assert!(content(root(&b).join("large")) == large);
    assert_eq!(content(root(&b).join("Folder/In it/other")), b"o");
    assert!(root(&b).join("Folder/Nothing").is_dir());
    at_a.until(|own| !own.has_offers()).await;
    // Nor does the window keep what couldn't be brought
    let offered = at_a.offer(&[("large", &from)], &[]);
    fs::remove_file(&from).unwrap();
    act(&at_a, "onPut", FilesPut { offered: Some(offered), ..Default::default() });
    shows(&mut at_a, "Couldn't upload").await;
    at_a.until(|own| !own.has_offers()).await;

    // And back to the window, which has its computer start again meanwhile
    let id = list(&at_a).split('/').next().unwrap().to_string();
    act(&at_a, "onOpen", FileRef { kind: FileKind::Folder, ..file(&at_a, "Folder") });
    shows(&mut at_a, r#""folder":"Folder""#).await;
    let down = at_a.fetch(&format!("{id}/file/drive/large"));
    at_a.until(|own| own.files[&down].bytes.len() > 1_000_000).await;
    b.stop();
    b.again();
    at_a.until(|own| own.files[&down].ended.is_some()).await;
    assert_eq!(at_a.files[&down].ended, Some(Ok(())));
    assert!(at_a.files[&down].bytes == large);

    // All of a folder as one file
    act(&at_a, "onUp", Value::Null);
    shows(&mut at_a, r#""folder":"""#).await;
    let folder = FileRef { kind: FileKind::Folder, ..file(&at_a, "Folder") };
    let menu = at_a.all("PaperFileView")[0]["severalMenu"].to_string();
    assert!(menu.contains("Download as Zip"));
    at_a.act("PaperContextMenuItem", |item| item["children"] == json!("Download as Zip"), "onClick", json!([&folder]));
    at_a.until(|own| !own.saves.is_empty()).await;
    let packed = at_a.fetch(&at_a.saves[0].clone());
    at_a.until(|own| own.files[&packed].ended.is_some()).await;
    let packed = &at_a.files[&packed];
    assert_eq!(packed.info.as_ref().unwrap().name, "Folder.zip");
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&packed.bytes)).unwrap();
    let mut names: Vec<_> = zip.file_names().map(|name| name.unwrap().to_string()).collect();
    names.sort();
    assert_eq!(names, ["Folder/", "Folder/In it/", "Folder/In it/other", "Folder/Nothing/"]);
    assert_eq!(std::io::read_to_string(zip.by_name("Folder/In it/other").unwrap()).unwrap(), "o");

    // From the other computer's place to this one's
    act(&at_a, "onCopy", [&folder, &file(&at_a, "large")]);
    go_to(&mut at_a, 0).await;
    let on_a = follow(&mut at_a);
    lists(&mut at_a, on_a, &[]).await;
    act(&at_a, "onPaste", Value::Null);
    lists(&mut at_a, on_a, &["Folder", "large"]).await;
    assert!(content(root(&a).join("large")) == large);
    assert!(root(&a).join("Folder/Nothing").is_dir());
    assert_eq!(content(root(&a).join("Folder/In it/other")), b"o");

    // Again, where the names are taken now
    fs::write(root(&b).join("large"), "small").unwrap();
    act(&at_a, "onPaste", Value::Null);
    shows(&mut at_a, "2 items are already there").await;
    at_a.act("PaperButton", |button| button["key"] == json!("both"), "onClick", Value::Null);
    lists(&mut at_a, on_a, &["Folder", "Folder 2", "large", "large 2"]).await;
    assert_eq!(content(root(&a).join("large 2")), b"small");
}
