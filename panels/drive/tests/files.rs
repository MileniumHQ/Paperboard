//! Files on two computers, with this test as the windows.
mod common;

use std::{
    fs,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    thread,
    time::Duration,
};

use common::*;
use paper::{FileKind, FileNamed, FileRef, FilesPut};
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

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
    at_a.act("PaperButton", |button| button["key"] == json!("keepBoth"), "onClick", Value::Null);
    lists(&mut at_a, on_a, &["Folder", "Folder 2", "large", "large 2"]).await;
    assert_eq!(content(root(&a).join("large 2")), b"small");
}

#[tokio::test]
async fn a_folder_is_linked_where_it_is_and_unlinked_with_its_files_left_alone() {
    let a = Computer::start("a", PROGRAM);
    // Outside of Paperboard's data, unlike the person's home in here
    let elsewhere = tempfile::tempdir().unwrap();
    let work = folders::real(elsewhere.path()).unwrap().join("Work");
    for folder in [&work, &a.home().join("Work")] {
        fs::create_dir_all(folder).unwrap();
    }
    fs::write(work.join("plan.txt"), "plan").unwrap();
    let mut window = a.window().await;
    window.open();
    let is_picker = |own: &Value| own["lists"][0].as_str().is_some_and(|list| list.ends_with("/host"));
    let picker = |window: &Window| window.all("PaperFileView").into_iter().find(is_picker);
    let ask = async |window: &mut Window| {
        window.until(|own| !own.all("PaperListAction").is_empty()).await;
        window.act("PaperListAction", |_| true, "onClick", Value::Null);
        window.until(|own| picker(own).is_some()).await;
        picker(window).unwrap()
    };
    let link = |window: &Window| window.act("PaperButton", |button| button["key"] == json!("link"), "onClick", Value::Null);

    let plain = |path: &Path| path.to_str().unwrap().replace('\\', "/").trim_start_matches('/').to_string();
    // It starts in the person's home, where a folder can be chosen
    let shown = ask(&mut window).await;
    let (host, home) = (shown["lists"][0].as_str().unwrap(), shown["folder"].as_str().unwrap());
    let chosen = |path: String| json!([FileRef { list: host.into(), path, kind: FileKind::Folder }]);
    window.act("PaperFileView", is_picker, "onChoose", chosen(plain(&work)));
    let can = |own: &Value| own.to_string().contains("Link “Work”") && own["disabled"] == json!(false);
    window.until(|own| own.all("PaperButton").iter().any(can)).await;
    link(&window);
    window.until(|own| picker(own).is_none() && list(own).contains("/folder-")).await;
    let top = follow(&mut window);
    lists(&mut window, top, &["plan.txt"]).await;

    // Neither twice, nor one that Paperboard has already
    let cannot = |own: &Value| own["key"] == json!("link") && own["disabled"] == json!(true);
    for (path, why) in [(plain(&work), "already linked"), (plain(&root(&a)), "Drive already"), (format!("{home}/Work"), "data folder")] {
        ask(&mut window).await;
        window.act("PaperFileView", is_picker, "onChoose", chosen(path));
        window.until(|own| own.shown.to_string().contains(why) && own.all("PaperButton").iter().any(cannot)).await;
        window.act("PaperModal", |_| true, "onClose", Value::Null);
        window.until(|own| picker(own).is_none()).await;
    }

    let place = list(&window).replace("/list/", "/");
    let own = |item: &Value| item["value"] == json!(place);
    let menu = async |window: &mut Window, words: &str| {
        window.act("PaperListItem", own, "onContextMenu", Value::Null);
        shows(window, &format!(r#""children":"{words}""#)).await;
        window.act("PaperContextMenuItem", |item| item["children"] == json!(words), "onClick", Value::Null);
    };
    menu(&mut window, "Change Icon").await;
    window.until(|own| !own.all("PaperInput").is_empty()).await;
    window.act("PaperInput", |_| true, "onChange", json!("emoji:🎸"));
    window.until(|window| window.all("PaperListItem").iter().any(|item| own(item) && item["icon"] == json!("emoji:🎸"))).await;
    window.act("PaperModal", |_| true, "onClose", Value::Null);

    // A second one goes last, until it's dragged over the first
    let other = work.with_file_name("Other");
    fs::create_dir(&other).unwrap();
    ask(&mut window).await;
    window.act("PaperFileView", is_picker, "onChoose", chosen(plain(&other)));
    window.until(|own| own.all("PaperButton").iter().any(|own| own.to_string().contains("Link “Other”") && own["disabled"] == json!(false))).await;
    link(&window);
    let order =
        |own: &Window| own.all("PaperListItem").iter().filter(|item| item["fixed"] != json!(true)).map(|item| item["value"].clone()).collect::<Vec<_>>();
    window.until(|own| order(own).len() == 2).await;
    let (first, second) = (order(&window)[0].clone(), order(&window)[1].clone());
    assert_eq!(first, json!(place));
    window.act("PaperList", |list| list["key"] == json!("places"), "onReorder", json!([second, first]));
    window.until(|own| order(own) == [second.clone(), first.clone()]).await;
    menu(&mut window, "Unlink").await;
    window.until(|own| !own.shown.to_string().contains(&place)).await;
    assert_eq!(content(work.join("plan.txt")), b"plan");
}

#[tokio::test]
async fn files_are_found_starred_and_opened_on_every_computer() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    fs::create_dir_all(root(&a).join("Trip")).unwrap();
    fs::write(root(&a).join("Trip/Beach one.txt"), "1").unwrap();
    fs::create_dir_all(root(&b).join("Far")).unwrap();
    fs::write(root(&b).join("Far/beach two.txt"), "2").unwrap();
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    go_to(&mut at_a, 1).await;
    go_to(&mut at_a, 0).await;

    at_a.act("PaperButton", |own| own["key"] == json!("find"), "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperInput").is_empty()).await;
    at_a.act("PaperInput", |_| true, "onInput", json!("beach"));
    finds(&mut at_a, "search", [&["drive/Trip/Beach one.txt"], &["drive/Far/beach two.txt"]]).await;
    let found = FileRef { list: view(&at_a)["lists"][1].as_str().unwrap().into(), path: "drive/Far/beach two.txt".into(), kind: FileKind::File };
    act(&at_a, "onOpen", &found);
    let star = |own: &Value| own["tag"] == json!("starred") && own["untagged"] == json!(true);
    at_a.act("PaperContextMenuItem", star, "onClick", json!([&found]));
    at_a.act("PaperContextMenuItem", |own| own["icon"] == json!("folder"), "onClick", json!([found]));
    at_a.until(|own| view(own)["folder"] == json!("Far") && view(own)["chosen"] == json!(["Far/beach two.txt"])).await;

    let show = |window: &Window, place: &str| window.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!(place));
    show(&at_a, "recent");
    finds(&mut at_a, "recent", [&[], &["drive/Far/beach two.txt"]]).await;
    show(&at_a, "starred");
    finds(&mut at_a, "starred", [&[], &["drive/Far/beach two.txt"]]).await;
    // A search there is in these, unless someone wants all files
    at_a.act("PaperButton", |own| own["key"] == json!("find"), "onClick", Value::Null);
    at_a.until(|own| !own.all("PaperInput").is_empty()).await;
    at_a.act("PaperInput", |_| true, "onInput", json!("one"));
    at_a.until(|own| list(own).ends_with("/starred/one")).await;
    finds(&mut at_a, "starred", [&[], &[]]).await;
    at_a.act("PaperInput", |_| true, "onInput", json!("TWO beach"));
    at_a.until(|own| list(own).ends_with("/starred/TWO beach")).await;
    finds(&mut at_a, "starred", [&[], &["drive/Far/beach two.txt"]]).await;
    at_a.act("PaperInput", |_| true, "onInput", json!("beach"));
    at_a.act("PaperButton", |own| own["key"] == json!("everywhere"), "onClick", Value::Null);
    finds(&mut at_a, "search", [&["drive/Trip/Beach one.txt"], &["drive/Far/beach two.txt"]]).await;
    show(&at_a, "starred");
    // It follows its file, also when that's changed on its own computer
    at_b.open();
    go_to(&mut at_b, 0).await;
    let far = FileRef { list: list(&at_b), path: "Far".into(), kind: FileKind::Folder };
    act(&at_b, "onRename", FileNamed { file: far, name: "Away".into() });
    finds(&mut at_a, "starred", [&[], &["drive/Away/beach two.txt"]]).await;

    // A new window begins where the last one was left
    let mut again = a.window().await;
    again.open();
    finds(&mut again, "starred", [&[], &["drive/Away/beach two.txt"]]).await;
}

#[tokio::test]
async fn files_move_to_another_computer_once_all_of_them_are_there() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    fs::create_dir_all(root(&b).join("Trip/Empty")).unwrap();
    fs::write(root(&b).join("Trip/one"), "1").unwrap();
    fs::write(root(&b).join("two"), "2").unwrap();
    pair(&mut at_a, &mut at_b, &b).await;
    at_a.open();
    go_to(&mut at_a, 1).await;
    let on_b = follow(&mut at_a);
    lists(&mut at_a, on_b, &["Trip", "two"]).await;
    let star = |own: &Value| own["tag"] == json!("starred") && own["untagged"] == json!(true);
    let inside = FileRef { path: "Trip/one".into(), ..file(&at_a, "Trip/one") };
    at_a.act("PaperContextMenuItem", star, "onClick", json!([inside]));
    act(&at_a, "onCut", [&FileRef { kind: FileKind::Folder, ..file(&at_a, "Trip") }, &file(&at_a, "two")]);
    go_to(&mut at_a, 0).await;
    let on_a = follow(&mut at_a);
    act(&at_a, "onPaste", Value::Null);
    lists(&mut at_a, on_a, &["Trip", "two"]).await;
    lists(&mut at_a, on_b, &[]).await;
    assert_eq!((content(root(&a).join("Trip/one")), content(root(&a).join("two"))), (b"1".to_vec(), b"2".to_vec()));
    assert!(root(&a).join("Trip/Empty").is_dir());
    let show = |window: &Window| window.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", json!("starred"));
    show(&at_a);
    finds(&mut at_a, "starred", [&["drive/Trip/one"], &[]]).await;

    // Taking it back is a move too
    go_to(&mut at_a, 0).await;
    act(&at_a, "onUndo", Value::Null);
    lists(&mut at_a, on_b, &["Trip", "two"]).await;
    lists(&mut at_a, on_a, &[]).await;
    show(&at_a);
    finds(&mut at_a, "starred", [&[], &["drive/Trip/one"]]).await;

    // What changes while it's on its way isn't lost.
    go_to(&mut at_a, 1).await;
    let large = vec![7; 60_000_000];
    fs::write(root(&b).join("two"), &large).unwrap();
    act(&at_a, "onCut", [&FileRef { kind: FileKind::Folder, ..file(&at_a, "Trip") }, &file(&at_a, "two")]);
    go_to(&mut at_a, 0).await;
    // Something new is there whenever it looks
    let (stop, trip) = (Arc::new(AtomicBool::new(false)), root(&b).join("Trip"));
    let adds = thread::spawn({
        let stop = stop.clone();
        move || {
            let mut last = 0;
            while !stop.load(Relaxed) {
                last += 1;
                fs::write(trip.join(format!("new {last}")), "").unwrap();
                thread::sleep(Duration::from_millis(5));
            }
            last
        }
    });
    act(&at_a, "onPaste", Value::Null);
    at_a.until(|own| own.toasts.iter().any(|toast| toast.contains("changed"))).await;
    stop.store(true, Relaxed);
    let last = adds.join().unwrap();
    lists(&mut at_a, on_a, &["Trip", "two"]).await;
    lists(&mut at_a, on_b, &["Trip", "two"]).await;
    assert_eq!(fs::read_dir(root(&b).join("Trip")).unwrap().count(), last + 2);
    assert!(content(root(&b).join("two")) == large);
    // Here it was a copy then
    act(&at_a, "onUndo", Value::Null);
    lists(&mut at_a, on_a, &[]).await;

    // It's done without the window as well
    go_to(&mut at_a, 1).await;
    act(&at_a, "onCut", [&file(&at_a, "two")]);
    go_to(&mut at_a, 0).await;
    act(&at_a, "onPaste", Value::Null);
    shows(&mut at_a, "PaperProgress").await;
    drop(at_a);
    at_b.open();
    go_to(&mut at_b, 0).await;
    let on_b = follow(&mut at_b);
    lists(&mut at_b, on_b, &["Trip"]).await;
    assert!(content(root(&a).join("two")) == large);
}
