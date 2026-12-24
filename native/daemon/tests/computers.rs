//! Two daemons that become one group.
#![cfg(unix)]
mod common;

use std::fs;

use common::{Daemon, ID, Peer, run, until};
use paper::{Adding, ComputerInfo, Control, Frame, FrameKind, Loss, Trouble};
use serde_json::Value;

/// Where a daemon on this computer answers others.
fn address(daemon: &Daemon) -> String {
    let network: Value = serde_json::from_slice(&fs::read(daemon.dir.path().join("local/network.json")).unwrap()).unwrap();
    format!("127.0.0.1:{}", network["port"])
}

async fn show_code(app: &mut Peer) -> String {
    app.say(&Control::ShowCode);
    app.news(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code.digits) } else { None }).await
}

/// How adding a computer goes on from what it was doing.
async fn adding(app: &mut Peer) -> Adding {
    app.news(|news| match news {
        Control::Pairing { adding: Some(adding), .. } if !matches!(adding, Adding::Asking { .. }) => Some(adding),
        _ => None,
    })
    .await
}

/// The others, once `wanted` is true of them.
async fn others(app: &mut Peer, wanted: impl Fn(&[ComputerInfo]) -> bool) -> Vec<ComputerInfo> {
    let fits = |news: Control| if let Control::Computers { others, .. } = news { Some(others).filter(|others| wanted(others)) } else { None };
    match app.computers.clone().and_then(&fits) {
        Some(others) => others,
        None => app.news(fits).await,
    }
}

async fn pair(from: &mut Peer, to: &Daemon, shows: &mut Peer) {
    let code = show_code(shows).await;
    from.say(&Control::AddComputer { address: address(to), code });
    let added = adding(from).await;
    assert!(matches!(added, Adding::Added { one_way: false, .. }), "{added:?}");
}

#[tokio::test]
async fn a_code_joins_two_computers_and_removing_parts_them() {
    let (a, b) = (Daemon::start(&[]), Daemon::start(&[]));
    let ((mut at_a, _), (mut at_b, _)) = (a.app().await, b.app().await);
    let code = show_code(&mut at_a).await;
    at_b.say(&Control::AddComputer { address: address(&a), code: "000000".into() });
    assert!(matches!(adding(&mut at_b).await, Adding::Failed { why: Trouble::WrongCode { wait: 5 } }));
    // The right one has to wait too
    at_b.say(&Control::AddComputer { address: address(&a), code });
    assert!(matches!(adding(&mut at_b).await, Adding::Failed { why: Trouble::Said { .. } }));
    at_b.say(&Control::AddComputer { address: "no place at all".into(), code: "123456".into() });
    assert_eq!(adding(&mut at_b).await, Adding::Failed { why: Trouble::NoAddress });

    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    pair(&mut at_b, &a, &mut at_a).await;
    at_a.say(&Control::RenameComputer { id: String::new(), name: "Attic".into() });
    let seen = others(&mut at_b, |others| others.iter().any(|other| other.name == "Attic" && other.online)).await;
    others(&mut at_a, |others| others.iter().all(|other| other.online) && others.len() == 1).await;

    at_b.say(&Control::RemoveComputer { id: seen[0].id.clone() });
    others(&mut at_b, <[_]>::is_empty).await;
    others(&mut at_a, <[_]>::is_empty).await;
    // Neither can be reached anymore, since nobody's left
    until(|| std::net::TcpStream::connect(address(&a)).is_err() && std::net::TcpStream::connect(address(&b)).is_err()).await;
}

/// As after a power cut. Each waits to hear from others before it lets anyone in, but not from the
/// very one that calls.
#[tokio::test]
async fn two_that_start_together_find_each_other_at_once() {
    let (mut a, mut b) = (Daemon::start(&[]), Daemon::start(&[]));
    pair(&mut b.app().await.0, &a, &mut a.app().await.0).await;
    for daemon in [&mut a, &mut b] {
        daemon.process.kill().unwrap();
        daemon.process.wait().unwrap();
    }
    for daemon in [&mut a, &mut b] {
        daemon.process = run(daemon.dir.path(), &[]);
    }
    let start = std::time::Instant::now();
    for daemon in [&a, &b] {
        others(&mut daemon.app().await.0, |others| others.len() == 1 && others[0].online).await;
    }
    assert!(start.elapsed().as_secs() < 8, "{:?}", start.elapsed());
}

#[tokio::test]
async fn a_panel_talks_with_itself_on_another_computer() {
    let (mut a, b) = (Daemon::start(&[]), Daemon::start(&[]));
    let ((mut at_a, _), (mut at_b, views)) = (a.app().await, b.app().await);
    pair(&mut at_b, &a, &mut at_a).await;
    let a_id = others(&mut at_b, |others| others.iter().any(|other| other.online)).await.remove(0).id;
    let b_id = others(&mut at_a, |others| !others.is_empty()).await.remove(0).id;

    at_b.say(&common::open(views, ID));
    let mut near = b.panel().await;
    let link = near.views;
    near.say(&Control::OpenView { view: link, panel: String::new(), computer: a_id.clone(), by: String::new(), lang: String::new() });
    assert_eq!(lines(&mut near).await, (link, Ok(a_id.clone())));
    // What's said while the panel there still starts gets to it
    let news = Frame { kind: FrameKind::View, view: link, body: b"{\"any\":\"thing\"}".into() };
    near.sender.send(news.clone());
    near.sender.send(Frame::stream(link, 1, &[7; 300_000]));
    let mut far = a.panel().await;
    let Control::OpenView { view: there, computer, .. } = far.hear().await else { panic!("it wasn't opened") };
    assert_eq!(computer, b_id);
    assert_eq!(far.frame().await.unwrap(), Frame { view: there, ..news.clone() });
    assert_eq!(far.frame().await.unwrap(), Frame::stream(there, 1, &[7; 300_000]));
    far.sender.send(Frame { view: there, ..news.clone() });
    // Its own window hears nothing of it
    until_frame(&mut near, &news).await;

    // The other computer's daemon starts again, and the line comes back by itself
    a.process.kill().unwrap();
    a.process.wait().unwrap();
    assert!(matches!(lines(&mut near).await, (line, Err(Loss::Away { why: Trouble::Unreachable { .. } })) if line == link));
    fs::remove_file(a.data().join("token")).ok();
    a.process = run(a.dir.path(), &[]);
    let mut far = a.panel().await;
    while lines(&mut near).await != (link, Ok(a_id.clone())) {}
    let Control::OpenView { view: there, .. } = far.hear().await else { panic!("it wasn't opened again") };
    far.sender.send(Frame { view: there, ..news.clone() });
    until_frame(&mut near, &news).await;

    near.say(&Control::CloseView { view: link });
    assert_eq!(far.hear().await, Control::CloseView { view: there });

    // Its panel ends there, and the one here hears so
    near.say(&Control::OpenView { view: link + 1, panel: String::new(), computer: a_id, by: String::new(), lang: String::new() });
    assert!(matches!(far.hear().await, Control::OpenView { .. }) && lines(&mut near).await.1.is_ok());
    fs::write(a.data().join("end"), "").unwrap();
    assert_eq!(lines(&mut near).await, (link + 1, Err(Loss::Stopped)));

    near.say(&Control::OpenView { view: link + 2, panel: String::new(), computer: "c-0123456789abcdef".into(), by: String::new(), lang: String::new() });
    assert_eq!(lines(&mut near).await, (link + 2, Err(Loss::Away { why: Trouble::Interrupted })));
}

async fn until_frame(peer: &mut Peer, wanted: &Frame) {
    while peer.frame().await.expect("the connection closed") != *wanted {}
}

/// The next news of a line: it's there with this computer, or it isn't.
async fn lines(peer: &mut Peer) -> (u64, Result<String, Loss>) {
    peer.news(|news| match news {
        Control::OpenView { view, computer, .. } if !computer.is_empty() => Some((view, Ok(computer))),
        Control::ViewLost { view, why } => Some((view, Err(why))),
        _ => None,
    })
    .await
}
