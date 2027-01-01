//! A folder that's the same on two computers, through the windows that set it up and with none open.
mod common;

use std::{fs, path::Path, time::Duration};

use common::*;
use paper::{FileKind, FileRef};
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

fn plain(path: &Path) -> String {
    path.to_str().unwrap().replace('\\', "/").trim_start_matches('/').to_string()
}

async fn until(what: &str, is: impl Fn() -> bool) {
    for _ in 0..600 {
        if is() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{what} never happened");
}

fn picker(window: &Window) -> Option<Value> {
    window.all("PaperFileView").into_iter().find(is_picker)
}

fn is_picker(own: &Value) -> bool {
    own["lists"][0].as_str().is_some_and(|list| list.ends_with("/host"))
}

fn press(window: &Window, key: &str) {
    window.act("PaperButton", |own| own["key"] == json!(key), "onClick", Value::Null);
}

/// Opens this computer in the dialog, when it isn't yet, and chooses a folder of it.
async fn choose(window: &mut Window, computer: &str, folder: &Path) {
    window.until(|own| !own.all("PaperModal").is_empty()).await;
    let is_list = |own: &Value| own["lists"][0].as_str().is_some_and(|list| list.contains("/computers/"));
    if !picker(window).is_some_and(|own| own["lists"][0].as_str().unwrap().starts_with(computer)) {
        if picker(window).is_some() {
            window.act("PaperPageBar", |own| own["onNavigate"]["act"].to_string().contains("LinkStep"), "onNavigate", json!(0));
        }
        window.until(|own| own.all("PaperFileView").iter().any(is_list)).await;
        window.act("PaperFileView", is_list, "onOpen", json!([FileRef { list: String::new(), path: computer.into(), kind: FileKind::Folder }]));
        window.until(|own| picker(own).is_some()).await;
    }
    window.act("PaperFileView", is_picker, "onChoose", json!([FileRef { list: String::new(), path: plain(folder), kind: FileKind::Folder }]));
    window.until(|own| own.all("PaperButton").iter().any(|own| own["key"] == json!("link") && own["disabled"] == json!(false))).await;
}

#[tokio::test]
async fn a_folder_is_the_same_on_two_computers() {
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let elsewhere = tempfile::tempdir().unwrap();
    let all = folders::real(elsewhere.path()).unwrap();
    let (work, other) = (all.join("a/Work"), all.join("b/Other"));
    for folder in [&work, &other] {
        fs::create_dir_all(folder).unwrap();
    }
    fs::create_dir(work.join("Deep")).unwrap();
    fs::write(work.join("Deep/plan.txt"), "plan").unwrap();
    fs::write(work.join("film.mkv.part"), "half").unwrap();
    fs::write(other.join("list.txt"), "list").unwrap();

    let (mut window, mut at_b) = (a.window().await, b.window().await);
    pair(&mut window, &mut at_b, &b).await;
    window.open();
    let drives = |own: &Window| {
        let all = own.all("PaperListItem").into_iter().filter_map(|item| item["value"].as_str()?.strip_suffix("/drive").map(String::from));
        all.collect::<Vec<_>>()
    };
    window.until(|own| drives(own).len() == 2 && !own.shown.to_string().contains("Not connected")).await;
    let ids = drives(&window);
    window.act("PaperListAction", |_| true, "onClick", Value::Null);
    choose(&mut window, &ids[0], &work).await;
    window.act("PaperCheckbox", |own| own["key"] == json!("sync"), "onChange", json!(true));
    window.until(|own| own.all("PaperCheckbox").iter().any(|own| own["checked"] == json!(true))).await;
    press(&window, "link");
    // The only other computer is open already
    shows(&mut window, "Sync “Work” with…").await;
    choose(&mut window, &ids[1], &other).await;
    press(&window, "link");

    until("putting both together", || content(other.join("Deep/plan.txt")) == b"plan" && content(work.join("list.txt")) == b"list").await;
    window.until(|own| own.all("PaperListItem").iter().filter(|own| own["description"].as_str().is_some_and(|own| own.ends_with("Synced"))).count() == 2).await;
    assert!(!other.join("film.mkv.part").exists());

    // It goes on with every window closed
    drop((window, at_b));
    fs::write(other.join("Deep/plan.txt"), "another plan").unwrap();
    fs::remove_file(work.join("list.txt")).unwrap();
    until("the change", || content(work.join("Deep/plan.txt")) == b"another plan").await;
    until("the removal", || !other.join("list.txt").exists()).await;
    assert!(fs::read_dir(other.join(folders::TRASH)).unwrap().next().is_some(), "what's deleted elsewhere is in the trash");
    fs::rename(work.join("Deep"), work.join("Deeper")).unwrap();
    until("the folder's new name", || content(other.join("Deeper/plan.txt")) == b"another plan" && !other.join("Deep").exists()).await;

    // Once it's stopped, both are on their own
    let mut window = a.window().await;
    window.open();
    let is_work = |own: &Value| own["value"].as_str().is_some_and(|value| value.starts_with(&ids[0]) && value.contains("/folder-"));
    window.until(|own| own.all("PaperListItem").iter().filter(|own| own["description"].as_str().is_some_and(|own| own.ends_with("Synced"))).count() == 2).await;
    window.act("PaperListItem", is_work, "onContextMenu", Value::Null);
    shows(&mut window, r#""children":"Stop Syncing""#).await;
    window.act("PaperContextMenuItem", |item| item["children"] == json!("Stop Syncing"), "onClick", Value::Null);
    window.until(|own| !own.shown.to_string().contains("Synced")).await;
    until("the end of it", || !work.join(".paperboard-sync").exists() && !other.join(".paperboard-sync").exists()).await;
    fs::write(work.join("own.txt"), "own").unwrap();
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert!(!other.join("own.txt").exists());
    assert_eq!(content(other.join("Deeper/plan.txt")), b"another plan");
}
