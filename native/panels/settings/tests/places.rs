//! A place online is added on one computer, and another one can use it too.
#![cfg(unix)]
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

/// What's said of the place with this name.
fn row(window: &Window, name: &str) -> Option<String> {
    window.all("PaperListItem").iter().find(|row| row["children"] == name).map(|row| row["description"].as_str().unwrap().into())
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
        window.until(|own| own.all("PaperListItem").iter().any(|row| row["description"].as_str().unwrap().starts_with("This computer · No backups"))).await;
    }

    press(&at_a, "Add Place");
    at_a.until(|own| shows(own, "S3 bucket")).await;
    at_a.act("PaperList", |list| list["key"] == "services", "onValueChange", "s3".into());
    at_a.until(|own| shows(own, "Add S3 Bucket")).await;
    for (label, text) in [("Server address", online.address.as_str()), ("Bucket name", BUCKET), ("Access key ID", "wrong"), ("Secret access key", "secret")] {
        fill(&at_a, label, text);
    }
    fill(&at_a, "Folder (optional)", "home");
    press(&at_a, "Add");
    at_a.until(|own| !own.toasts.is_empty()).await;
    assert!(at_a.toasts[0].contains("InvalidAccessKeyId"), "{:?}", at_a.toasts);
    // What was typed is still there
    fill(&at_a, "Access key ID", KEY);
    press(&at_a, "Add");
    let host = online.address.split('/').nth(2).unwrap().split(':').next().unwrap();
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| row(own, BUCKET) == Some(format!("{host}/{BUCKET}/home · 2 KB of backups"))).await;
    }
    // The same one again isn't another place
    press(&at_b, "Add Place");
    at_b.until(|own| shows(own, "S3 bucket")).await;
    at_b.act("PaperList", |list| list["key"] == "services", "onValueChange", "s3".into());
    at_b.until(|own| shows(own, "Add S3 Bucket")).await;
    for (label, text) in [
        ("Server address", online.address.as_str()),
        ("Bucket name", BUCKET),
        ("Access key ID", KEY),
        ("Secret access key", "secret"),
        ("Folder (optional)", "home/"),
        ("Name (optional)", "Other"),
    ] {
        fill(&at_b, label, text);
    }
    press(&at_b, "Add");
    at_b.until(|own| !own.toasts.is_empty()).await;
    assert_eq!((at_b.toasts[0].as_str(), row(&at_b, "Other")), ("Place added: ", None));

    let kept = |computer: &Computer| std::fs::read_to_string(computer.dir.path().join("local/secrets.json")).unwrap();
    assert!(kept(&a).contains(r#""value": "secret""#) && kept(&b).contains(r#""value": "secret""#));

    press(&at_b, "Remove");
    at_b.until(|own| shows(own, "Remove photos?")).await;
    at_b.act("PaperButton", |button| button["variant"] == "danger", "onClick", Value::Null);
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| row(own, BUCKET).is_none()).await;
    }
    // What's there stays, and nobody knows how to get at it anymore
    assert_eq!(online.kept().bucket.len(), 1);
    at_a.hear(|message| matches!(message, Control::BackupPlaces { .. } | Control::Computers { .. }).then_some(())).await;
    assert!(!kept(&a).contains("secret-key") && !kept(&b).contains("secret-key"));
}
