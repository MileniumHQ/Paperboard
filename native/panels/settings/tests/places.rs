//! A place online is added on one computer, and another one can use it too.
use paper::Control;
use serde_json::{Value, json};
use testkit::{
    Computer, Window,
    online::{BUCKET, KEY, Online},
    pair,
};

const PROGRAM: &str = env!("CARGO_BIN_EXE_settings");

fn press(window: &Window, words: &str) {
    let is = |button: &Value| button["title"] == words || button["children"].as_array().unwrap().contains(&json!({ "Text": words }));
    window.act("PaperButton", is, "onClick", Value::Null);
}

fn fill(window: &Window, label: &str, text: &str) {
    window.act("PaperInput", |input| input["label"] == label, "onInput", text.into());
}

fn shows(window: &Window, text: &str) -> bool {
    window.shown.to_string().contains(text)
}

/// Where the place with this name is, and what's there.
fn row(window: &Window, name: &str) -> Option<[String; 2]> {
    let text = |row: &Value, prop: &str| row[prop].as_str().unwrap().to_string();
    window.all("PaperListItem").iter().find(|row| row["children"] == name).map(|row| [text(row, "description"), text(row, "more")])
}

async fn add_bucket(window: &mut Window, fields: &[(&str, &str)]) {
    press(window, "Add Location");
    window.until(|own| shows(own, "Add Backup Location")).await;
    window.act("PaperSelectMenu", |menu| menu["key"] == "kinds", "onValueChange", "s3".into());
    window.until(|own| shows(own, "Add Bucket")).await;
    for (label, text) in fields {
        fill(window, label, text);
    }
    press(window, "Add Bucket");
}

#[tokio::test]
async fn a_bucket_is_added_for_all_computers() {
    let online = Online::start().await;
    online.kept().bucket.insert("home/a.panel/things/20261224-010203-abcdef.json".into(), vec![b' '; 2048]);
    let (a, b) = (Computer::start("a", PROGRAM), Computer::start("b", PROGRAM));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    for window in [&mut at_a, &mut at_b] {
        window.open();
        window.until(|own| shows(own, "Computers")).await;
        window.act("PaperList", |list| list["key"] == "pages", "onValueChange", "backups".into());
        // Its own disks may be there too
        window.until(|own| shows(own, "0 bytes of backups, ")).await;
    }

    let mut fields = [
        ("Server address", online.address.as_str()),
        ("Bucket name", BUCKET),
        ("Folder (optional)", "home"),
        ("Access key ID", "wrong"),
        ("Secret access key", "secret"),
    ];
    add_bucket(&mut at_a, &fields).await;
    at_a.until(|own| !own.toasts.is_empty() && shows(own, "Add Bucket")).await;
    assert!(at_a.toasts[0].contains("InvalidAccessKeyId"), "{:?}", at_a.toasts);
    // What was typed is still there
    fill(&at_a, "Access key ID", KEY);
    press(&at_a, "Add Bucket");
    let host = online.address.split('/').nth(2).unwrap().split(':').next().unwrap();
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| row(own, BUCKET) == Some([format!("{host}/{BUCKET}/home"), "2 KB of backups, no space limit reported".into()])).await;
    }
    // The same one again isn't another place
    fields[2].1 = "home/";
    fields[3].1 = KEY;
    add_bucket(&mut at_b, &[&fields[..], &[("Name", "Other")]].concat()).await;
    at_b.until(|own| !shows(own, "Add Backup Location")).await;
    assert_eq!((at_b.toasts.len(), row(&at_b, "Other")), (0, None));

    let kept = |computer: &Computer| std::fs::read_to_string(computer.dir.path().join("local/secrets.json")).unwrap();
    assert!(kept(&a).contains(r#""value": "secret""#) && kept(&b).contains(r#""value": "secret""#));

    press(&at_b, "Remove");
    at_b.until(|own| shows(own, "Remove Backup Location")).await;
    at_b.act("PaperButton", |button| button["variant"] == "danger", "onClick", Value::Null);
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| row(own, BUCKET).is_none()).await;
    }
    // What's there stays, and nobody knows how to get at it anymore
    assert_eq!(online.kept().bucket.len(), 1);
    at_a.hear(|message| matches!(message, Control::BackupPlaces { .. } | Control::Computers { .. }).then_some(())).await;
    assert!(!kept(&a).contains("secret-key") && !kept(&b).contains("secret-key"));
}
