//! Using blocks, in plain JSON as any language would.
mod common;

use std::fs;

use common::{Daemon, ID, Peer, until};
use paper::{Control, Frame, FrameKind, Loss, Opening, Report, WidgetAsk, WidgetSize, Words, blocks::PAPERBOARD};
use serde_json::{Value, json};

fn line(view: u64, panel: &str, computer: &str) -> Control {
    Control::OpenView(Opening { view, panel: panel.into(), computer: computer.into(), by: "tests".into(), ..Default::default() })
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
        Control::OpenView(Opening { view, computer, .. }) if view == line => Some(computer),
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
    let panels: Vec<_> = offer["value"]["panels"].as_array().unwrap().iter().map(|own| own["id"].as_str().unwrap()).collect();
    // Settings isn't one that someone has, but it has blocks
    assert_eq!((&offer["is"], &panels[..]), (&json!("happened"), &[paper::SETTINGS, ID][..]));
    let own = ask(&mut at_a, views, json!({ "is": "read", "block": "value.computers" })).await["value"][0].take();
    assert_eq!((&own["this"], &own["online"], &own["paperboard"]), (&json!(true), &json!(true), &json!(env!("CARGO_PKG_VERSION"))));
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
    let there = ask(&mut at_a, views + 1, json!({ "is": "read", "block": "value.computers" })).await;
    let this: Vec<_> = there["value"].as_array().unwrap().iter().filter(|own| own["this"] == true).map(|own| &own["id"]).collect();
    assert_eq!(this, [&json!(other)]);
    // Its panel starts for it
    at_a.say(&line(views + 2, ID, &other));
    begins(&mut at_a, views + 2).await;
    let Control::OpenView(Opening { by, computer, .. }) = b.panel().await.hear().await else { panic!("it wasn't opened") };
    assert_eq!((by.as_str(), json!(computer)), ("tests", own["id"].clone()));

    // One of its widgets, for Home here
    let used = ask(&mut at_a, views, json!({ "is": "read", "block": "value.usage-by-panel" })).await;
    assert!(used["value"].as_array().unwrap().iter().any(|own| own["panel"] == "" && own["memory"].as_u64() > Some(0)), "{used}");
    let widget = WidgetAsk { id: "status".into(), size: WidgetSize { w: 2, h: 1 }, options: [("server".into(), "one".into())].into() };
    let opening = Opening {
        view: views + 3,
        panel: ID.into(),
        computer: other,
        by: "tests".into(),
        lang: "fr-CA".into(),
        widget: Some(widget.clone()),
        ..Default::default()
    };
    at_a.say(&Control::OpenView(opening));
    begins(&mut at_a, views + 3).await;
    let mut panel = b.panel().await;
    let asked = panel.news(|news| if let Control::OpenView(own) = news { Some(own).filter(|own| own.widget.is_some()) } else { None }).await;
    assert_eq!((asked.lang.as_str(), asked.widget), ("fr-CA", Some(widget)));
    panel.sender.send(Frame::json(FrameKind::View, asked.view, &json!({ "is": "open", "panel": "" })));
    assert_eq!(heard(&mut at_a, views + 3).await, json!({ "is": "open", "panel": "" }));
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
    assert!(matches!(panel.hear().await, Control::OpenView(Opening { view, by, .. }) if view == views && by == "tests"));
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
    assert!(matches!(panel.hear().await, Control::OpenView(Opening { view, .. }) if view == views));
    app.say(&Control::CloseView { view: views });
    assert_eq!(panel.hear().await, Control::CloseView { view: views });
}

#[tokio::test]
async fn what_went_wrong_in_a_panel_stays_until_its_fixed_or_dismissed() {
    let daemon = Daemon::start(&[]);
    let (mut app, views) = daemon.app().await;
    app.say(&line(views, PAPERBOARD, ""));
    app.say(&line(views + 1, ID, ""));
    begins(&mut app, views).await;
    app.sender.send(Frame::json(FrameKind::View, views, &json!({ "ask": 2, "want": { "is": "listen", "block": "value.problems" } })));
    let panel = daemon.panel().await;
    let words = |text: &str| Words::from([("en".into(), text.into()), ("fr-CA".into(), format!("{text} (fr)"))]);
    let report = |key: &str, why: Option<&str>| {
        let problem = why.map(|why| Report { title: words("Not backed up"), why: words(why) });
        panel.say(&Control::Report { key: key.into(), problem });
    };
    report("backup/a", Some("The disk is full"));
    assert_eq!(heard(&mut app, views).await["news"]["is"], "happened");
    let now = |lang: &str| json!({ "ask": 1, "lang": lang, "want": { "is": "read", "block": "value.problems" } });
    app.sender.send(Frame::json(FrameKind::View, views, &now("fr-CA")));
    let mut all = heard(&mut app, views).await["news"]["value"].take();
    assert!(all[0].as_object_mut().unwrap().remove("at").unwrap().as_u64().unwrap() > 1_700_000_000_000);
    assert_eq!(all, json!([{ "panel": ID, "key": "backup/a", "title": "Not backed up (fr)", "message": "The disk is full (fr)" }]));

    // Said again it's the same one, and the latest
    for (key, why) in [("backup/b", Some("It's gone")), ("backup/a", Some("It's full")), ("backups", Some("Not under it"))] {
        report(key, why);
        heard(&mut app, views).await;
    }
    let all = ask(&mut app, views, json!({ "is": "read", "block": "value.problems" })).await["value"].take();
    assert_eq!(all.as_array().unwrap().iter().map(|own| own["message"].as_str().unwrap()).collect::<Vec<_>>(), ["Not under it", "It's full", "It's gone"]);
    let dismiss = json!({ "is": "run", "block": "command.dismiss-problem", "inputs": { "problem": all[0] } });
    app.sender.send(Frame::json(FrameKind::View, views, &json!({ "ask": 1, "want": dismiss })));
    for news in ["happened", "done"] {
        assert_eq!(heard(&mut app, views).await["news"]["is"], news);
    }
    report("backup", None);
    heard(&mut app, views).await;
    assert_eq!(ask(&mut app, views, json!({ "is": "read", "block": "value.problems" })).await["value"], json!([]));
}

#[tokio::test]
async fn a_panel_restarts_once_it_has_ended() {
    let daemon = Daemon::start(&[]);
    let (mut app, views) = daemon.app().await;
    let restart = |panel: &str| json!({ "is": "run", "block": "command.restart-panel", "inputs": { "panel": panel } });
    app.say(&line(views, PAPERBOARD, ""));
    begins(&mut app, views).await;
    assert_eq!(ask(&mut app, views, restart("none")).await["why"], "panel: there's no none. There are: Test (dev.paperboard.test).");
    assert_eq!(ask(&mut app, views, restart(ID)).await["is"], "done");
    let mut panel = daemon.panel().await;
    app.sender.send(Frame::json(FrameKind::View, views, &json!({ "ask": 1, "want": restart(ID) })));
    while panel.reader.next().await.is_ok_and(|frame| frame.is_some()) {}
    // It's still saving, and has the folder to itself
    let token = daemon.data().join("token");
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!token.exists());
    fs::write(daemon.data().join("end"), "").unwrap();
    assert_eq!(heard(&mut app, views).await["news"]["is"], "done");
}
