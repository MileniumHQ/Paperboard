//! How Paperboard looks here, where its services are, and telling of a problem.
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
};

use paper::{Action, Control, Preferences, ThemeChoice, ViewMessage};
use serde_json::{Value, json};
use testkit::{Computer, Window};

const PROGRAM: &str = env!("CARGO_BIN_EXE_settings");

fn shows(window: &Window, text: &str) -> bool {
    window.shown.to_string().contains(text)
}

fn press(window: &Window, words: &str) {
    let is = |button: &Value| button["children"].as_array().unwrap().contains(&json!({ "Text": words }));
    window.act("PaperButton", is, "onClick", Value::Null);
}

fn go(window: &Window, page: &str) {
    window.act("PaperList", |list| list["key"] == "pages", "onValueChange", page.into());
}

fn choose(window: &Window, menu: &str, value: &str) {
    window.act("PaperSelectMenu", |own| own["key"] == menu, "onValueChange", value.into());
}

/// What this window was last told.
fn told(window: &Window) -> Option<&Preferences> {
    window.news.iter().rev().find_map(|news| if let Control::Preferences { preferences, .. } = news { Some(preferences) } else { None })
}

#[tokio::test]
async fn what_is_chosen_is_kept_and_reaches_every_window() {
    let mut a = Computer::start("a", PROGRAM);
    let file = a.dir.path().join("local/app-settings.json");
    let (mut window, mut other) = (a.window().await, a.window().await);
    window.open();
    window.until(|own| shows(own, "Run on startup")).await;
    choose(&window, "language", "es-419");
    window.until(|own| shows(own, "Apariencia")).await;
    go(&window, "appearance");
    window.until(|own| !own.all("PaperSelectMenu").is_empty() && shows(own, "contrast")).await;
    choose(&window, "theme", "dark");
    window.act("PaperToggle", |own| own["key"] == "disableBlur", "onChange", true.into());
    let chosen = Preferences { theme: ThemeChoice::Dark, disable_blur: Some(true), language: Some("es-419".into()), ..Default::default() };
    for window in [&mut window, &mut other] {
        window.until(|own| told(own) == Some(&chosen)).await;
    }
    let kept: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(kept, json!({ "darkMode": "dark", "disableBlur": true, "runOnStartup": false, "language": "es-419" }));

    // What can't be read isn't replaced by what's there without it
    a.stop();
    fs::write(&file, "{ broken").unwrap();
    a.again();
    let mut window = a.window().await;
    window.open();
    window.until(|own| shows(own, "Couldn't load your settings")).await;
    assert!(!shows(&window, "Run on startup"));
    window.say(&ViewMessage::Act { on: Action::new(json!({ "Own": "Startup" })), value: true.into() });
    fs::write(&file, r#"{ "darkMode": "light", "reducedMotion": true }"#).unwrap();
    window.act("PaperError", |_| true, "onAction", Value::Null);
    let there = Preferences { theme: ThemeChoice::Light, disable_animations: Some(true), disable_blur: Some(true), ..Default::default() };
    window.until(|own| told(own) == Some(&there) && shows(own, "Run on startup")).await;
}

/// Takes what's sent to it once, and answers as the service does.
fn issues() -> (String, thread::JoinHandle<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let takes = move || {
        let (caller, _) = listener.accept().unwrap();
        let mut said = BufReader::new(caller);
        let (mut head, mut length) = (String::new(), 0);
        while !head.ends_with("\r\n\r\n") {
            let start = head.len();
            said.read_line(&mut head).unwrap();
            length = head[start..].to_lowercase().strip_prefix("content-length: ").map_or(length, |own| own.trim().parse().unwrap());
        }
        let mut body = vec![0; length];
        said.read_exact(&mut body).unwrap();
        said.get_mut().write_all(b"HTTP/1.1 201 Created\r\nConnection: close\r\nContent-Length: 11\r\n\r\n{\"ok\":true}").unwrap();
        (head.lines().next().unwrap().to_string(), serde_json::from_slice(&body).unwrap())
    };
    (address, thread::spawn(takes))
}

#[tokio::test]
async fn an_issue_goes_where_the_endpoint_says_with_what_was_shown() {
    let (address, takes) = issues();
    let a = Computer::start("a", PROGRAM);
    fs::create_dir_all(a.dir.path().join("logs")).unwrap();
    fs::write(a.dir.path().join("logs/papercrane.log"), "signed in as alex@example.com\n").unwrap();
    let mut window = a.window().await;
    window.open();
    window.until(|own| !own.all("PaperList").is_empty()).await;
    go(&window, "endpoints");
    window.until(|own| shows(own, "Issue reports")).await;
    window.act("PaperButton", |own| own["key"] == "paperboard issues", "onClick", Value::Null);
    window.until(|own| own.all("PaperModal").len() == 2).await;
    let typed = |window: &Window, text: &str| window.act("PaperInput", |input| input["key"] == "url", "onInput", text.into());
    typed(&window, "not an address");
    press(&window, "Save");
    window.until(|own| own.all("PaperInput").iter().any(|input| input["error"] != "")).await;
    typed(&window, &address);
    press(&window, "Save");
    window.until(|own| own.all("PaperModal").len() == 1 && shows(own, &address)).await;

    go(&window, "help");
    window.until(|own| shows(own, "bug_report")).await;
    window.act("PaperButton", |own| own["key"] == "report true", "onClick", Value::Null);
    window.until(|own| shows(own, "signed in as <email>")).await;
    let shown = window.all("PaperCode")[0]["children"].clone();
    window.act("PaperInput", |input| input["key"] == "report", "onInput", " It broke ".into());
    window.until(|own| own.all("PaperButton").iter().any(|button| button["key"] == "send" && button["disabled"] == false)).await;
    press(&window, "Send");
    window.until(|own| !own.toasts.is_empty()).await;
    assert!(window.toasts[0].starts_with("Issue sent"), "{:?}", window.toasts);
    let (asked, sent) = takes.join().unwrap();
    assert_eq!(asked, "POST /v1/issues HTTP/1.1");
    assert_eq!((&sent["text"], &sent["details"], &sent["context"]["shell"]), (&json!("It broke"), &shown, &json!("browser")));
}
