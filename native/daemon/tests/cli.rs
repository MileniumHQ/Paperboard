//! The commands that a person types while Paperboard runs, or doesn't.
mod common;

use std::{
    io::{BufRead, BufReader},
    path::Path,
    process::{Child, Command, Output, Stdio},
};

use common::{Daemon, run, until};
use paper::{Adding, Control, keep};
use serde_json::Value;

fn papercrane(home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_papercrane"));
    command.args(args).arg("--data-dir").arg(home).stdin(Stdio::null());
    command
}

fn said(home: &Path, args: &[&str]) -> (Option<i32>, String) {
    let Output { status, stdout, stderr } = papercrane(home, args).output().unwrap();
    (status.code(), String::from_utf8_lossy(&[stdout, stderr].concat()).into())
}

/// A program that goes on without the daemon, as a game server does.
fn keep(home: &Path) -> Child {
    let papercrane = env!("CARGO_BIN_EXE_papercrane");
    let mut keeper = Command::new(papercrane);
    keeper.arg("keep").arg(home.join("keep/test/server")).args(["--", papercrane, "mcp"]);
    keep::on_its_own(&mut keeper);
    let mut keeper = keeper.stdin(Stdio::null()).stdout(Stdio::piped()).spawn().unwrap();
    let mut line = String::new();
    BufReader::new(keeper.stdout.as_mut().unwrap()).read_line(&mut line).unwrap();
    assert_eq!(line.trim_end(), keep::READY);
    keeper
}

#[tokio::test]
async fn everything_can_be_ended_with_the_daemon_and_without() {
    let mut daemon = Daemon::start(&[]);
    let home = daemon.dir.path().to_path_buf();
    drop(daemon.app().await);
    let (code, words) = said(&home, &["status"]);
    assert!(code == Some(0) && words.contains(env!("CARGO_PKG_VERSION")), "{words}");
    assert_eq!(said(&home, &[]).0, Some(1), "two run for one folder");

    let mut server = keep(&home);
    let (code, words) = said(&home, &["closeall"]);
    assert!(code == Some(0) && words.contains("1 program"), "{words}");
    assert!(daemon.ended().await.success());
    until(|| server.try_wait().unwrap().is_some()).await;
    assert_eq!(said(&home, &["status"]).0, Some(3));

    let mut server = keep(&home);
    assert!(said(&home, &["closeall"]).1.contains("1 program"));
    until(|| server.try_wait().unwrap().is_some()).await;
    assert_eq!(said(&home, &["pair"]).0, Some(1));
}

#[tokio::test]
async fn a_computer_without_a_window_shows_a_code() {
    let (own, other) = (Daemon::start(&["--host", "127.0.0.1"]), Daemon::start(&[]));
    drop(own.app().await);
    let mut pair = papercrane(own.dir.path(), &["pair"]).stdout(Stdio::piped()).spawn().unwrap();
    let mut words = BufReader::new(pair.stdout.take().unwrap()).lines().map(Result::unwrap);
    let code = words.next().unwrap().strip_prefix("Code: ").unwrap().replace(' ', "");
    let address = words.find_map(|line| Some(line.split_once('(')?.1.split_once(')')?.0.to_string())).unwrap();
    assert!(address.starts_with("127.0.0.1:"), "{address}");
    let (mut app, _) = other.app().await;
    app.say(&Control::AddComputer { address, code });
    let added = app
        .news(|news| if let Control::Pairing { adding: Some(added @ (Adding::Added { .. } | Adding::Failed { .. })), .. } = news { Some(added) } else { None });
    assert!(matches!(added.await, Adding::Added { .. }));
    until(|| pair.try_wait().unwrap().is_some_and(|status| status.success())).await;
    assert!(words.last().unwrap().starts_with("Paired with "));
}

#[tokio::test]
async fn a_program_can_ask_for_a_code_and_what_this_computer_is() {
    let (own, other) = (Daemon::start(&[]), Daemon::start(&[]));
    drop(own.app().await);
    let start = || papercrane(own.dir.path(), &["pair", "--json"]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let read = |pair: &mut Child| BufReader::new(pair.stdout.take().unwrap()).lines().map(|line| serde_json::from_str::<Value>(&line.unwrap()).unwrap());

    let mut pair = start();
    let mut lines = read(&mut pair);
    let shown = lines.next().unwrap();
    assert_eq!((shown["code"].as_str().unwrap().len(), shown["fingerprint"].as_str().unwrap().len()), (6, 95), "{shown}");
    let (mut app, _) = other.app().await;
    app.say(&Control::AddComputer { address: format!("127.0.0.1:{}", shown["listen"]["port"]), code: shown["code"].as_str().unwrap().into() });
    until(|| pair.try_wait().unwrap().is_some_and(|status| status.success())).await;
    assert!(lines.next().unwrap()["paired"].is_string());

    // Nobody can use a code that nobody waits for anymore
    let mut pair = start();
    read(&mut pair).next().unwrap();
    drop(pair.stdin.take());
    until(|| pair.try_wait().unwrap().is_some_and(|status| status.code() == Some(130))).await;

    let (code, about) = said(own.dir.path(), &["identify", "--json"]);
    let about: Value = serde_json::from_str(&about).unwrap();
    assert!(code == Some(0) && about["icon"].is_string(), "{about}");
}

#[tokio::test]
async fn it_ends_once_the_daemon_does() {
    let mut daemon = Daemon::start(&[]);
    drop(daemon.app().await);
    let mut pair = papercrane(daemon.dir.path(), &["pair"]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
    assert!(said(daemon.dir.path(), &["closeall"]).1.contains("Ended Paperboard."));
    daemon.ended().await;
    until(|| pair.try_wait().unwrap().is_some_and(|status| !status.success())).await;
    // Nothing of the last one is in the way
    let mut again = run(daemon.dir.path(), &[]);
    until(|| said(daemon.dir.path(), &["status"]).0 == Some(0)).await;
    assert!(said(daemon.dir.path(), &["closeall"]).1.contains("Ended Paperboard."));
    assert!(again.wait().unwrap().success());
}
