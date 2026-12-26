//! Two computers that are paired in Settings, with this test as the window on each.
use std::time::Duration;

use paper::Control;
use serde_json::{Value, json};
use testkit::{Computer, Window, pair};

/// Presses the button with these words, or this title.
fn press(window: &Window, words: &str) {
    let is = |button: &Value| button["title"] == words || button["children"].as_array().unwrap().contains(&json!({ "Text": words }));
    window.act("PaperButton", is, "onClick", Value::Null);
}

fn fill(window: &Window, label: &str, text: &str) {
    window.act("PaperInput", |input| input["label"] == label, "onInput", text.into());
}

/// The next step to another computer.
fn next(window: &Window) {
    window.act("PaperButton", |button| button["key"] == "next", "onClick", Value::Null);
}

fn can_go_on(window: &Window) -> bool {
    window.all("PaperButton").iter().any(|button| button["key"] == "next" && button["disabled"] != true)
}

fn shows(window: &Window, text: &str) -> bool {
    window.shown.to_string().contains(text)
}

/// Whether a dialog over Settings shows this.
fn asks(window: &Window, text: &str) -> bool {
    window.all("PaperModal").len() == 2 && shows(window, text)
}

/// What each computer's row says: its name, and how it is.
fn rows(window: &Window) -> Vec<(String, String)> {
    let text = |row: &Value, prop: &str| row[prop].as_str().unwrap().to_string();
    window.all("PaperListItem").iter().filter(|row| !row["status"].is_null()).map(|row| (text(row, "children"), text(row, "description"))).collect()
}

/// Whether there's a dialog over Settings, which is one itself.
fn has_dialog(window: &Window) -> bool {
    window.all("PaperModal").len() > 1
}

/// Which of the fields says that something's wrong.
fn errors(window: &Window) -> Vec<bool> {
    window.all("PaperInput").iter().map(|input| input["error"] != "").collect()
}

/// Opens Settings, on the page with the computers.
async fn open(window: &mut Window) {
    window.open();
    window.until(|own| !own.all("PaperList").is_empty()).await;
    window.act("PaperList", |list| list["key"] == "pages", "onValueChange", "computers".into());
}

/// Presses what opens this computer to its network, and allows that.
async fn open_with(window: &mut Window, words: &str) {
    press(window, words);
    window.until(|own| asks(own, "Paperboard will listen on your network")).await;
    press(window, "Allow");
}

/// Names the computer it's at, from the list and back to it.
async fn rename(window: &mut Window, name: &str) {
    press(window, "Info");
    window.until(|own| shows(own, "Change Name")).await;
    press(window, "Change Name");
    window.until(has_dialog).await;
    fill(window, "Name", name);
    press(window, "Save");
    window.until(|own| !has_dialog(own)).await;
    window.act("PaperModal", |_| true, "onNavigate", 1.into());
}

#[tokio::test]
async fn computers_are_added_named_and_removed() {
    let (a, mut b) = (Computer::own("a", paper::SETTINGS), Computer::own("b", paper::SETTINGS));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    for window in [&mut at_a, &mut at_b] {
        open(window).await;
        window.until(|own| rows(own).len() == 1).await;
    }
    press(&at_b, "Info");
    at_b.until(|own| shows(own, "Change Name")).await;
    press(&at_b, "Change Name");
    at_b.until(has_dialog).await;
    fill(&at_b, "Name", &"x".repeat(65));
    at_b.until(|own| shows(own, "at most 64")).await;
    fill(&at_b, "Name", " Basement ");
    press(&at_b, "Save");
    at_b.until(|own| !has_dialog(own) && own.all("PaperPageHeader")[0]["title"] == "Basement").await;
    at_b.act("PaperModal", |_| true, "onNavigate", 1.into());
    at_b.until(|own| !rows(own).is_empty() && rows(own)[0].0 == "Basement").await;

    open_with(&mut at_b, "Show Code").await;
    at_b.until(|own| asks(own, "10 minutes")).await;
    let code = at_b.all("PaperText")[0]["children"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 7, "{code}");

    // An address with nobody there leads nowhere, and a wrong code is said where it's typed
    open_with(&mut at_a, "Add Computer").await;
    // The network isn't looked at in a test, so there's only an address to type
    at_a.until(|own| asks(own, "Connect a Computer") && !shows(own, "Looking for")).await;
    at_a.act("PaperSelector", |_| true, "onValueChange", "typed".into());
    next(&at_a);
    at_a.until(|own| asks(own, "Computer Details")).await;
    fill(&at_a, "Computer address", "127.0.0.1:1");
    at_a.until(|own| asks(own, "Checking 127.0.0.1...") && !can_go_on(own)).await;
    at_a.until(|own| asks(own, "Can't reach 127.0.0.1:1. Connection refused") && errors(own) == [true, false] && !can_go_on(own)).await;
    fill(&at_a, "Computer address", &b.address());
    at_a.until(can_go_on).await;
    next(&at_a);
    at_a.until(|own| asks(own, "Pairing Verification") && errors(own) == [false]).await;
    fill(&at_a, "Pairing code", if code == "111 111" { "222222" } else { "111111" });
    next(&at_a);
    at_a.until(|own| errors(own) == [true]).await;

    // The next try has to wait for a few seconds
    tokio::time::sleep(Duration::from_secs(5)).await;
    fill(&at_a, "Pairing code", &code);
    next(&at_a);
    for window in [&mut at_a, &mut at_b] {
        window.until(|own| !has_dialog(own) && rows(own).len() == 2 && rows(own)[1].1.starts_with("Connected - ")).await;
    }
    // Where it was asked for, the new one in the list says enough
    at_b.until(|own| !own.toasts.is_empty()).await;
    assert!(at_b.toasts[0].starts_with("Computer added: "), "{:?}", at_b.toasts);
    assert_eq!((rows(&at_a)[1].0.as_str(), at_a.toasts.len()), ("Basement", 0));

    // One that's away can still be removed, and hears of it once it's back
    b.stop();
    // It's noticed at the next call, which a new name makes at once
    rename(&mut at_a, "Attic").await;
    at_a.until(|own| rows(own).len() == 2 && rows(own)[1].1.starts_with("Unavailable - ")).await;
    press(&at_a, "Remove");
    at_a.until(|own| asks(own, "Remove Basement?")).await;
    press(&at_a, "Remove Computer");
    at_a.until(|own| !has_dialog(own) && rows(own).len() == 1).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);
    b.again();
    let mut at_b = b.window().await;
    open(&mut at_b).await;
    rename(&mut at_a, "Loft").await;
    at_b.until(|own| rows(own).len() == 1).await;
}

/// The page of another, which says what it is and changes what's its own.
#[tokio::test]
async fn another_computer_has_a_page() {
    let (a, mut b) = (Computer::own("a", paper::SETTINGS), Computer::own("b", paper::SETTINGS));
    let (mut at_a, mut at_b) = (a.window().await, b.window().await);
    pair(&mut at_a, &mut at_b, &b).await;
    open(&mut at_a).await;
    at_a.until(|own| rows(own).len() == 2 && rows(own)[1].1.starts_with("Connected")).await;
    let id = at_a.all("PaperListItem").iter().filter(|row| !row["status"].is_null()).nth(1).unwrap()["value"].as_str().unwrap().to_string();
    at_a.act("PaperButton", |button| button["key"] == format!("list.info {id}"), "onClick", Value::Null);
    at_a.until(|own| shows(own, "Architecture") && shows(own, "Refuse taken ports") && shows(own, "Remove Computer")).await;

    let icon = |window: &Window| window.all("PaperPageHeader")[0]["icon"].clone();
    let detected = icon(&at_a);
    at_a.act("PaperInput", |input| input["type"] == "symbol", "onChange", "emoji:🦊".into());
    at_a.until(|own| icon(own) == "emoji:🦊").await;
    at_b.until(|own| own.news.iter().any(|news| matches!(news, Control::Computers { own, .. } if own.icon == "emoji:🦊"))).await;
    press(&at_a, "Reset to the detected icon");
    at_a.until(|own| icon(own) == detected).await;

    at_a.act("PaperToggle", |_| true, "onChange", true.into());
    let refuses = |window: &Window| window.all("PaperToggle").iter().any(|toggle| toggle["checked"] == true);
    let kept = b.home().with_file_name("ports.json");
    at_a.until(refuses).await;
    while !std::fs::read_to_string(&kept).is_ok_and(|text| text.contains("refuse")) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    b.stop();
    at_a.act("PaperToggle", |_| true, "onChange", false.into());
    at_a.until(|own| shows(own, "can't be reached") && shows(own, "Try again") && own.toasts.iter().any(|toast| toast.contains("not saved"))).await;
    b.again();
    b.window().await;
    at_a.act("PaperError", |_| true, "onAction", Value::Null);
    // It was kept there
    at_a.until(|own| !shows(own, "can't be reached") && refuses(own)).await;
}

/// It's for whoever sees it, so it ends when nobody does.
#[tokio::test]
async fn a_code_ends_with_its_window() {
    let a = Computer::own("a", paper::SETTINGS);
    let mut window = a.window().await;
    let shows = |window: &Window| window.news.iter().rev().find_map(|news| if let Control::Pairing { code, .. } = news { Some(code.is_some()) } else { None });
    open(&mut window).await;
    window.until(|own| rows(own).len() == 1).await;
    // Nobody reaches this one until that's allowed
    press(&window, "Show Code");
    window.until(|own| asks(own, "Paperboard will listen on your network")).await;
    press(&window, "Cancel");
    window.until(|own| !has_dialog(own)).await;
    assert_eq!(shows(&window), Some(false));
    open_with(&mut window, "Show Code").await;
    window.until(|own| shows(own) == Some(true)).await;
    window.control(&Control::CloseView { view: window.view });
    window.until(|own| shows(own) == Some(false)).await;
}

/// Signs in with a password, and runs what it's given as someone on another computer.
#[cfg(unix)]
const SSH: &str = r#"#!/bin/sh
own="$(dirname "$0")"
case "$*" in *" -G "*|"-G "*) printf 'user me\nhostname 127.0.0.1\nport %s\n' "$(cat "$own/port")"; exit;; esac
case "$*" in *PasswordAuthentication=no*) echo 'me@127.0.0.1: Permission denied (password).' >&2; exit 255;; esac
[ "$("$SSH_ASKPASS" "me@127.0.0.1's password: ")" = right ] || { echo 'me@127.0.0.1: Permission denied (password).' >&2; exit 255; }
for line; do :; done
exec env -i PATH="$own/there:/usr/bin:/bin" HOME="$own/there" PAPERBOARD_DIR="$(cat "$own/home")" sh -c "$line"
"#;

/// Two that are paired join a third, with nothing but a password.
#[cfg(unix)]
#[tokio::test]
async fn a_computer_is_set_up_over_ssh() {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (a, b, c) = (Computer::own("a", paper::SETTINGS), Computer::own("b", paper::SETTINGS), Computer::own("c", paper::SETTINGS));
    let (mut at_a, mut at_b, mut at_c) = (a.window().await, b.window().await, c.window().await);
    pair(&mut at_b, &mut at_c, &c).await;
    let answers = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = answers.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = answers.accept().await {
            tokio::io::AsyncWriteExt::write_all(&mut stream, b"SSH-2.0-test\r\n").await.unwrap();
        }
    });
    let ssh = a.dir.path().join("ssh");
    let program = |name: &str, text: &str| {
        fs::write(ssh.join(name), text).unwrap();
        fs::set_permissions(ssh.join(name), PermissionsExt::from_mode(0o755)).unwrap();
    };
    fs::create_dir_all(ssh.join("there")).unwrap();
    fs::write(ssh.join("port"), port.to_string()).unwrap();
    fs::write(ssh.join("home"), b.dir.path().to_str().unwrap()).unwrap();
    program("ssh", SSH);
    let paired = format!("#!/bin/sh\n[ \"$1\" = --version ] && exec echo 9.0.0\nexec {} \"$@\"\n", a.papercrane.display());
    program("there/papercrane", &paired.replace("exec /", "[ \"$1\" != pair ] || { echo 'it broke' >&2; exit 1; }\nexec /"));

    open(&mut at_a).await;
    at_a.until(|own| rows(own).len() == 1).await;
    open_with(&mut at_a, "Add Computer").await;
    at_a.until(|own| asks(own, "Connect a Computer")).await;
    at_a.act("PaperSelector", |_| true, "onValueChange", "typed".into());
    next(&at_a);
    at_a.until(|own| asks(own, "Computer Details")).await;
    fill(&at_a, "Computer address", &b.address());
    at_a.until(can_go_on).await;
    next(&at_a);
    at_a.until(|own| asks(own, "Setting Up 127.0.0.1") && shows(own, "\"Sign in\"") && !can_go_on(own)).await;
    let is_me = |window: &Window| window.all("PaperInput").iter().any(|input| input["value"] == "me");
    assert!(is_me(&at_a));
    fill(&at_a, "Password", "wrong");
    at_a.until(can_go_on).await;
    next(&at_a);
    at_a.until(|own| shows(own, "127.0.0.1 refused the password for me.") && !can_go_on(own)).await;
    fill(&at_a, "Password", "right");
    next(&at_a);
    at_a.until(|own| shows(own, "Couldn't set up 127.0.0.1") && shows(own, "it broke") && own.all("PaperLoader").len() == 1).await;

    program("there/papercrane", &paired);
    at_a.act("PaperError", |_| true, "onAction", Value::Null);
    at_a.until(is_me).await;
    fill(&at_a, "Password", "right");
    next(&at_a);
    at_a.until(|own| asks(own, "Add 2 Computers?")).await;
    next(&at_a);
    at_a.until(|own| asks(own, "Pairing Your Computers") && own.all("PaperLoader").iter().filter(|own| own["loaderStatus"] == "success").count() == 2).await;
    press(&at_a, "Done");
    at_a.until(|own| !has_dialog(own) && rows(own).len() == 3).await;
    assert!(at_a.toasts.is_empty(), "{:?}", at_a.toasts);

    // The code is one press away, and stops it
    press(&at_a, "Add Computer");
    at_a.until(|own| asks(own, "Connect a Computer")).await;
    at_a.act("PaperSelector", |_| true, "onValueChange", "typed".into());
    next(&at_a);
    at_a.until(|own| asks(own, "Computer Details")).await;
    fill(&at_a, "Computer address", &b.address());
    at_a.until(can_go_on).await;
    next(&at_a);
    at_a.until(|own| asks(own, "Setting Up") && shows(own, "\"Sign in\"")).await;
    press(&at_a, "Connect with pairing code");
    at_a.until(|own| asks(own, "Pairing Verification")).await;
    at_a.until(|own| {
        own.news.iter().rev().find_map(|news| if let Control::Pairing { adding, .. } = news { Some(adding.is_none()) } else { None }) == Some(true)
    })
    .await;
}
