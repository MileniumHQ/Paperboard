//! Files as flows and agents use them, without a window.
#![cfg(unix)]
mod common;

use std::{fs, path::Path};

use common::{PROGRAM, content, root};
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

async fn run(app: &mut Window, command: &str, inputs: Value) -> Result<Value, String> {
    app.run(&format!("command.{command}"), inputs).await
}

async fn read(app: &mut Window, value: &str, inputs: Value) -> Result<Value, String> {
    app.read(&format!("value.{value}"), inputs).await
}

#[tokio::test]
async fn files_are_made_moved_and_deleted_by_blocks() {
    let computer = Computer::start("one", PROGRAM);
    let (files, mut app) = (root(&computer), computer.window().await);
    let app = &mut app;
    assert_eq!(run(app, "create-folder", json!({ "name": "Photos" })).await, Ok(json!("Photos")));
    assert_eq!(run(app, "create-folder", json!({ "name": "Photos" })).await, Err("There's already something called “Photos” there.".into()));
    // The folders on its path come with it, and what it held goes
    for text in ["one", "two"] {
        assert_eq!(run(app, "write-text-file", json!({ "file": "Notes/Day/a.txt", "text": text })).await, Ok(json!("Notes/Day/a.txt")));
    }
    assert_eq!((content(files.join("Notes/Day/a.txt")).as_slice(), read(app, "trash", json!({})).await), (b"two".as_slice(), Ok(json!([]))));
    assert_eq!(run(app, "write-text-file", json!({ "file": "Notes/Day", "text": "x" })).await, Err("“Day” isn't a file.".into()));
    assert_eq!(run(app, "write-text-file", json!({ "file": "../a.txt", "text": "x" })).await, Err("“..” isn't a path.".into()));
    assert_eq!(read(app, "text-of-file", json!({ "file": "Notes/Day/a.txt" })).await, Ok(json!("two")));

    let a = json!({ "item": "Notes/Day/a.txt" });
    run(app, "star", a.clone()).await.unwrap();
    assert_eq!(run(app, "star", json!({ "item": "b.txt" })).await, Err("“b.txt” isn't there anymore.".into()));
    assert_eq!(run(app, "rename", json!({ "item": "Notes/Day/a.txt", "name": "note 10.txt" })).await, Ok(json!("Notes/Day/note 10.txt")));
    let note = json!({ "item": "Notes/Day/note 10.txt" });
    assert_eq!(run(app, "move", json!({ "item": note["item"], "folder": "Photos" })).await, Ok(json!("Photos/note 10.txt")));
    // Its star went along
    assert_eq!(read(app, "starred-items", json!({})).await, Ok(json!(["Photos/note 10.txt"])));
    assert_eq!(run(app, "copy", json!({ "item": "Photos/note 10.txt", "folder": "Photos" })).await, Ok(json!("Photos/note 10 2.txt")));
    assert_eq!(
        run(app, "move", json!({ "item": "Photos/note 10.txt", "folder": "Photos" })).await,
        Err("There's already something called “note 10.txt” there.".into())
    );
    for name in ["note 9.txt", "B.png"] {
        fs::write(files.join("Photos").join(name), name).unwrap();
    }
    run(app, "create-folder", json!({ "name": "zoo", "folder": "Photos" })).await.unwrap();
    let all = ["Photos/zoo", "Photos/B.png", "Photos/note 9.txt", "Photos/note 10 2.txt", "Photos/note 10.txt"];
    assert_eq!(read(app, "files-in-folder", json!({ "folder": "Photos" })).await, Ok(json!(all)));
    assert_eq!(read(app, "find-files", json!({ "words": "NOTE 9" })).await, Ok(json!(["Photos/note 9.txt"])));
    assert!(read(app, "find-files", json!({ "words": "note", "folder": "No" })).await.is_err());

    let item = json!("Photos/note 10.txt");
    assert_eq!(app.field("type.item", "parent", &item).await, Ok(json!("Photos")));
    assert_eq!((app.field("type.item", "size", &item).await, app.field("type.item", "folder", &item).await), (Ok(json!(3)), Ok(json!(false))));

    run(app, "delete", json!({ "item": item })).await.unwrap();
    assert_eq!((read(app, "trash", json!({})).await, read(app, "starred-items", json!({})).await), (Ok(json!([item])), Ok(json!([]))));
    assert_eq!(run(app, "put-back", json!({ "item": item })).await, Ok(item.clone()));
    assert_eq!(read(app, "starred-items", json!({})).await, Ok(json!([item])));
    run(app, "delete", json!({ "item": item })).await.unwrap();
    run(app, "delete-immediately", json!({ "item": item })).await.unwrap();
    assert_eq!(run(app, "delete-immediately", json!({ "item": item })).await, Err("“Photos/note 10.txt” isn't in the trash.".into()));
    run(app, "delete", json!({ "item": "Photos" })).await.unwrap();
    run(app, "empty-trash", json!({})).await.unwrap();
    assert_eq!((read(app, "trash", json!({})).await, files.join("Photos").exists()), (Ok(json!([])), false));
}

#[tokio::test]
async fn files_go_between_computers_and_other_blocks() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    let large = vec![b'x'; 3_000_000];
    fs::create_dir_all(root(&b).join("Trip/Day")).unwrap();
    fs::write(root(&b).join("Trip/Day/large.bin"), &large).unwrap();
    pair(&mut at_a, &mut at_b, &b).await;
    let computers = at_a.want(json!({ "is": "values", "block": "type.computer" }));
    let computers = at_a.told(computers).await.unwrap();
    assert_eq!(computers.as_array().unwrap().len(), 2);
    let there = &computers[1]["value"];
    assert_eq!(at_a.field("type.computer", "name", there).await, Ok(computers[1]["label"].clone()));

    for landed in ["Trip", "Trip 2"] {
        assert_eq!(run(&mut at_a, "copy", json!({ "item": "Trip", "computer": there })).await, Ok(json!(landed)));
    }
    assert!(content(root(&a).join("Trip 2/Day/large.bin")) == large);
    assert_eq!(run(&mut at_a, "copy", json!({ "item": "No", "computer": there })).await, Err("“No” isn't there anymore.".into()));
    assert_eq!(run(&mut at_a, "copy", json!({ "item": "No", "computer": "x" })).await, Err("That computer isn't paired with this one.".into()));

    // What a block gives there is saved here
    let file = read(&mut at_b, "file", json!({ "file": "Trip/Day/large.bin" })).await.unwrap();
    assert_eq!((&file["name"], &file["size"]), (&json!("large.bin"), &json!(large.len())));
    assert_eq!(run(&mut at_a, "save-file", json!({ "file": file, "path": "In/Here/own.bin" })).await, Ok(json!("In/Here/own.bin")));
    assert!(content(root(&a).join("In/Here/own.bin")) == large);
    let zip = read(&mut at_b, "zip", json!({ "item": "Trip" })).await.unwrap();
    assert_eq!((&zip["name"], &zip["type"]), (&json!("Trip.zip"), &json!("application/zip")));
    assert_eq!(run(&mut at_a, "save-file", json!({ "file": zip })).await, Ok(json!("Trip.zip")));
    let mut zip = zip::ZipArchive::new(fs::File::open(root(&a).join("Trip.zip")).unwrap()).unwrap();
    assert_eq!(zip.by_name("Trip/Day/large.bin").unwrap().size(), large.len() as u64);
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[tokio::test]
async fn folders_are_backed_up_and_put_back_by_blocks() {
    let computer = Computer::start("one", PROGRAM);
    let (files, mut app) = (root(&computer), computer.window().await);
    let app = &mut app;
    write(&files, "Trip/one.txt", "1");
    write(&files, "Trip/Day/two.txt", "2");
    let trip = json!({ "folder": "Trip" });
    let one = json!({ "item": "Trip/one.txt" });
    assert_eq!(run(app, "restore", one.clone()).await, Err("“Trip/one.txt” isn't in a backed-up folder.".into()));
    assert_eq!(run(app, "back-up-now", trip.clone()).await, Err("“Trip” isn't backed up.".into()));
    assert_eq!(run(app, "protect-folder", json!({ "folder": "Trip", "hours": 5 })).await, Err("Backups run every 1, 3, 6, 12, 24, 48, 168 hours.".into()));
    run(app, "protect-folder", trip.clone()).await.unwrap();
    assert_eq!(read(app, "backed-up-folders", json!({})).await, Ok(json!(["Trip"])));
    run(app, "change-backup-schedule", json!({ "folder": "Trip", "hours": 6, "keep": 3 })).await.unwrap();
    let kept: Value = serde_json::from_slice(&content(files.with_file_name("protected.json"))).unwrap();
    assert_eq!((&kept[0]["everyHours"], &kept[0]["keep"]), (&json!(6), &json!(3)));

    // It's there once that's done
    run(app, "back-up-now", trip.clone()).await.unwrap();
    write(&files, "Trip/one.txt", "other");
    fs::remove_dir_all(files.join("Trip/Day")).unwrap();
    assert_eq!(run(app, "restore", json!({ "item": "Trip/one.txt", "time": 1000 })).await, Err("“Trip” has no backup from then.".into()));
    assert_eq!(run(app, "restore", one).await, Ok(json!("Trip/one.txt")));
    assert_eq!((content(files.join("Trip/one.txt")).as_slice(), files.join("Trip/Day").exists()), (b"1".as_slice(), false));
    // What was there is in the trash
    assert_eq!(read(app, "trash", json!({})).await, Ok(json!(["Trip/one.txt"])));
    assert_eq!(run(app, "restore", json!({ "item": "Trip" })).await, Ok(json!("Trip")));
    assert_eq!(content(files.join("Trip/Day/two.txt")), b"2");
    run(app, "unprotect-folder", trip).await.unwrap();
    assert_eq!(read(app, "backed-up-folders", json!({})).await, Ok(json!([])));
}

#[tokio::test]
async fn files_that_come_and_go_are_told() {
    let (computer, linked) = (Computer::start("one", PROGRAM), tempfile::tempdir().unwrap());
    let (files, mut app) = (root(&computer), computer.window().await);
    let app = &mut app;
    let folder = linked.path().canonicalize().unwrap();
    assert_eq!(run(app, "unlink-folder", json!({ "folder": folder })).await, Err(format!("“{}” isn't linked.", folder.display())));
    run(app, "link-folder", json!({ "folder": folder })).await.unwrap();
    let own = files.canonicalize().unwrap();
    assert_eq!(app.field("type.place", "name", &json!(folder)).await, Ok(json!(folder.file_name().unwrap().to_str())));

    let added = app.listen("event.file-added", json!({ "place": folder }));
    let anywhere = app.listen("event.file-added", json!({}));
    // It takes a moment until it's watched, so there's a new one until one is told
    let mut number = 0;
    let told = loop {
        number += 1;
        write(&folder, &format!("{number}.txt"), "");
        write(&files, &format!("own {number}.txt"), "");
        let wait = tokio::time::timeout(std::time::Duration::from_secs(2), app.told(added)).await;
        if let Ok(told) = wait {
            break told.unwrap();
        }
        assert!(number < 20, "nothing was told");
    };
    let name = told["name"].as_str().unwrap();
    assert_eq!(told, json!({ "file": folder.join(name), "name": name, "place": folder }));
    let mine = loop {
        let told = app.told(anywhere).await.unwrap();
        if told["place"] == json!(own) {
            break told;
        }
    };
    let name = mine["name"].as_str().unwrap();
    assert_eq!(mine, json!({ "file": own.join(name), "name": name, "place": own, "item": name }));
    run(app, "unlink-folder", json!({ "folder": folder })).await.unwrap();
    assert!(folder.join("1.txt").exists());
}
