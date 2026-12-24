//! Using blocks, in plain JSON as any language would.
#![cfg(unix)]
mod common;

use std::fs;

use common::{Daemon, ID, Peer, until};
use paper::{Control, Frame, FrameKind, Loss, blocks::PAPERBOARD};
use serde_json::{Value, json};

fn line(view: u64, panel: &str, computer: &str) -> Control {
    Control::OpenView { view, panel: panel.into(), computer: computer.into(), by: "tests".into(), lang: String::new() }
}

/// The next thing that's said on this line.
async fn heard(peer: &mut Peer, view: u64) -> Value {
    loop {
        let frame = peer.frame().await.expect("the connection closed");
        if (frame.kind, frame.view) == (FrameKind::View, view) {
            return frame.read_json().unwrap();
        }
    }
}

async fn ask(peer: &mut Peer, view: u64, want: Value) -> Value {
    peer.sender.send(Frame::json(FrameKind::View, view, &json!({ "ask": 1, "lang": "en", "want": want })));
    heard(peer, view).await["news"].take()
}

async fn begins(peer: &mut Peer, line: u64) -> String {
    peer.news(|news| match news {
        Control::OpenView { view, computer, .. } if view == line => Some(computer),
        _ => None,
    })
    .await
}

#[tokio::test]
async fn paperboard_says_what_it_is_on_every_computer() {
    let (a, b) = (Daemon::start(&[]), Daemon::start(&[]));
    let ((mut at_a, views), (mut at_b, _)) = (a.app().await, b.app().await);
    at_a.say(&line(views, PAPERBOARD, ""));
    begins(&mut at_a, views).await;
    let offer = ask(&mut at_a, views, json!({ "is": "list" })).await;
    assert_eq!((&offer["is"], &offer["value"]["panels"][0]["id"]), (&json!("happened"), &json!(ID)));
    let own = ask(&mut at_a, views, json!({ "is": "read", "block": "value.this-computer" })).await["value"].take();
    let field = |field: &str, value: &Value| json!({ "is": "field", "block": "type.computer", "field": field, "value": value });
    assert_eq!(ask(&mut at_a, views, field("this", &own)).await, json!({ "is": "done", "value": true }));
    let usage = ask(&mut at_a, views, json!({ "is": "read", "block": "value.system-usage" })).await;
    assert!(usage["value"]["memory-used"].as_u64() < usage["value"]["memory-total"].as_u64(), "{usage}");
    let wrong = ask(&mut at_a, views, json!({ "is": "run", "block": "value.computers" })).await;
    assert_eq!(wrong, json!({ "is": "failed", "why": "There's no block value.computers here." }));

    at_b.say(&Control::ShowCode);
    let code = at_b.news(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code) } else { None }).await;
    at_a.say(&Control::AddComputer { address: code.address, code: code.digits });
    let other = at_a.news(|news| if let Control::Computers { others, .. } = news { others.into_iter().next() } else { None }).await.id;
    at_a.say(&line(views + 1, PAPERBOARD, &other));
    assert_eq!(begins(&mut at_a, views + 1).await, other);
    let there = ask(&mut at_a, views + 1, json!({ "is": "read", "block": "value.this-computer" })).await;
    assert_eq!(there, json!({ "is": "done", "value": other }));
    // Its panel starts for it
    at_a.say(&line(views + 2, ID, &other));
    begins(&mut at_a, views + 2).await;
    let Control::OpenView { by, computer, .. } = b.panel().await.hear().await else { panic!("it wasn't opened") };
    assert_eq!((by.as_str(), json!(computer)), ("tests", own));
}

#[tokio::test]
async fn a_panel_starts_for_whoever_uses_its_blocks() {
    let daemon = Daemon::start(&[]);
    let (mut app, views) = daemon.app().await;
    app.say(&line(views, "dev.paperboard.none", ""));
    let lost = |news| if let Control::ViewLost { why, .. } = news { Some(why) } else { None };
    assert_eq!(app.news(lost).await, Loss::NoPanel);

    app.say(&line(views, ID, ""));
    begins(&mut app, views).await;
    app.sender.send(Frame::json(FrameKind::View, views, &json!({ "any": "thing" })));
    let mut panel = daemon.panel().await;
    assert!(matches!(panel.hear().await, Control::OpenView { view, by, .. } if view == views && by == "tests"));
    assert_eq!(heard(&mut panel, views).await, json!({ "any": "thing" }));
    panel.sender.send(Frame::json(FrameKind::View, views, &json!({ "an": "answer" })));
    assert_eq!(heard(&mut app, views).await, json!({ "an": "answer" }));

    // It ends, and comes back for as long as someone uses it
    fs::write(daemon.data().join("end"), "").unwrap();
    assert_eq!(app.news(lost).await, Loss::Stopped);
    fs::remove_file(daemon.data().join("end")).unwrap();
    let token = daemon.data().join("token");
    until(|| token.exists()).await;
    begins(&mut app, views).await;
    let mut panel = daemon.panel().await;
    assert!(matches!(panel.hear().await, Control::OpenView { view, .. } if view == views));
    app.say(&Control::CloseView { view: views });
    assert_eq!(panel.hear().await, Control::CloseView { view: views });
}
