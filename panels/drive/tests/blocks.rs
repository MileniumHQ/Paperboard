//! Files as agents and scripts use them, without a window.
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

/// The paths of what this gives.
async fn paths(app: &mut Window, value: &str, inputs: Value) -> Vec<String> {
    let all = read(app, value, inputs).await.unwrap();
    all.as_array().unwrap().iter().map(|own| own["path"].as_str().unwrap().into()).collect()
}

const NONE: [&str; 0] = [];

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
    assert_eq!((content(files.join("Notes/Day/a.txt")).as_slice(), paths(app, "trash", json!({})).await), (b"two".as_slice(), vec![]));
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
    assert_eq!(paths(app, "starred-items", json!({})).await, ["Photos/note 10.txt"]);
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
    assert_eq!(paths(app, "files-in-folder", json!({ "folder": "Photos" })).await, all);
    assert_eq!(paths(app, "find-files", json!({ "words": "NOTE 9" })).await, ["Photos/note 9.txt"]);
    assert!(read(app, "find-files", json!({ "words": "note", "folder": "No" })).await.is_err());

    // One that a block gave is as good as its path
    let item = read(app, "starred-items", json!({})).await.unwrap()[0].take();
    assert_eq!((&item["path"], &item["size"], &item["folder"]), (&json!("Photos/note 10.txt"), &json!(3), &json!(false)));
    run(app, "delete", json!({ "item": item })).await.unwrap();
    assert_eq!((paths(app, "trash", json!({})).await, paths(app, "starred-items", json!({})).await), (vec!["Photos/note 10.txt".into()], vec![]));
    assert_eq!(run(app, "put-back", json!({ "item": item })).await, Ok(item["path"].clone()));
    assert_eq!(paths(app, "starred-items", json!({})).await, ["Photos/note 10.txt"]);
    run(app, "star", json!({ "item": item, "on": false })).await.unwrap();
    assert_eq!(paths(app, "starred-items", json!({})).await, NONE);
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

    for landed in ["Trip", "Trip 2"] {
        assert_eq!(run(&mut at_a, "copy", json!({ "item": "Trip", "computer": there })).await, Ok(json!(landed)));
    }
    assert!(content(root(&a).join("Trip 2/Day/large.bin")) == large);
    assert_eq!(run(&mut at_a, "copy", json!({ "item": "No", "computer": there })).await, Err("“No” isn't there anymore.".into()));
    assert!(run(&mut at_a, "copy", json!({ "item": "No", "computer": "x" })).await.unwrap_err().starts_with("computer: there's no x. There are: "));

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
    assert_eq!(
        run(app, "back-up-folder", json!({ "folder": "Trip", "hours": 5 })).await,
        Err("hours has to be one of these: 1, 3, 6, 12, 24, 48, 168.".into())
    );
    run(app, "back-up-folder", trip.clone()).await.unwrap();
    run(app, "back-up-folder", json!({ "folder": "Trip", "hours": 6 })).await.unwrap();
    let kept = read(app, "backed-up-folders", json!({})).await.unwrap()[0].take();
    assert_eq!((&kept["folder"], &kept["hours"], &kept["keep"]), (&json!("Trip"), &json!(6), &json!(14)));

    // It's there once that's done
    run(app, "back-up-now", json!({ "folder": kept })).await.unwrap();
    write(&files, "Trip/one.txt", "other");
    fs::remove_dir_all(files.join("Trip/Day")).unwrap();
    assert_eq!(run(app, "restore", json!({ "item": "Trip/one.txt", "time": 1000 })).await, Err("“Trip” has no backup from then.".into()));
    assert_eq!(run(app, "restore", one).await, Ok(json!("Trip/one.txt")));
    assert_eq!((content(files.join("Trip/one.txt")).as_slice(), files.join("Trip/Day").exists()), (b"1".as_slice(), false));
    // What was there is in the trash
    assert_eq!(paths(app, "trash", json!({})).await, ["Trip/one.txt"]);
    assert_eq!(run(app, "restore", json!({ "item": "Trip" })).await, Ok(json!("Trip")));
    assert_eq!(content(files.join("Trip/Day/two.txt")), b"2");
    run(app, "stop-backing-up", trip).await.unwrap();
    assert_eq!(read(app, "backed-up-folders", json!({})).await, Ok(json!([])));
}

#[tokio::test]
async fn files_that_come_and_go_are_told() {
    let (computer, linked) = (Computer::start("one", PROGRAM), tempfile::tempdir().unwrap());
    let (files, mut app) = (root(&computer), computer.window().await);
    let app = &mut app;
    let folder = folders::real(linked.path()).unwrap();
    assert_eq!(run(app, "unlink-folder", json!({ "place": files })).await, Err(format!("“{}” isn't linked.", files.display())));
    run(app, "link-folder", json!({ "folder": folder })).await.unwrap();
    let name = folder.file_name().unwrap().to_str().unwrap();
    let places = read(app, "places", json!({})).await.unwrap();
    assert!(places.as_array().unwrap().iter().any(|own| own["path"] == json!(folder) && own["name"] == name && own["kind"] == "folder"), "{places}");

    let added = app.listen("event.file-added", json!({ "place": name }));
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
        if told["place"] == json!(files) {
            break told;
        }
    };
    let name = mine["name"].as_str().unwrap();
    assert_eq!(mine, json!({ "file": files.join(name), "name": name, "place": files, "item": name }));
    run(app, "unlink-folder", json!({ "place": folder })).await.unwrap();
    assert!(folder.join("1.txt").exists());
}
