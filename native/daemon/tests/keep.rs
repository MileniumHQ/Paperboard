//! A program without a terminal, with its keeper, and this test as the panel. There's one test
//! because the keeper's place is this process's environment.
#![cfg(unix)]
use std::{env, process::Command, time::Duration};

use paper::{
    keep::{Ask, Found, Heard, Hearing, Kept, Tell},
    place,
};
use tokio::time::{sleep, timeout};

/// Listens until this was printed, and says everything that was.
async fn until(hearing: &mut Hearing, wanted: &str) -> String {
    let mut printed = String::new();
    while !printed.contains(wanted) {
        match timeout(Duration::from_secs(10), hearing.next()).await {
            Ok(Some(Heard::Printed(bytes))) => printed.push_str(&String::from_utf8_lossy(&bytes)),
            Ok(Some(Heard::Told(Tell::Ended { code }))) => panic!("it ended with {code} after {printed:?}"),
            Ok(Some(Heard::Told(_))) => {}
            other => panic!("{other:?} after {printed:?}"),
        }
    }
    printed
}

async fn found(name: &str) -> (Kept, Hearing) {
    if let Found::Runs(kept, hearing) = Kept::find(name).await.unwrap() { (kept, hearing) } else { panic!("{name} doesn't run") }
}

async fn end(mut hearing: Hearing) -> u32 {
    loop {
        match timeout(Duration::from_secs(10), hearing.next()).await.unwrap() {
            Some(Heard::Told(Tell::Ended { code })) => return code,
            Some(Heard::Failed(why)) => panic!("{why}"),
            _ => {}
        }
    }
}

fn sh(script: &str) -> Command {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", script]);
    command
}

#[tokio::test]
async fn a_program_without_a_terminal_goes_on_without_its_panel() {
    let dir = tempfile::tempdir().unwrap();
    // SAFETY: nothing else in this process reads or changes the environment yet
    unsafe {
        env::set_var(place::KEEPER_VAR, env!("CARGO_BIN_EXE_papercrane"));
        env::set_var(place::KEEP_VAR, dir.path());
    }
    // Like a game server: it takes lines, saves when it's asked to end, and mixes in its errors
    let server = "trap 'echo saved; exit 7' TERM; test -t 0 || echo plain; while :; do read -r line && echo \"got $line\" && echo oops >&2 && echo after; done";
    let (kept, mut hearing) = Kept::start("server", &sh(server), None).unwrap();
    until(&mut hearing, "plain\n").await;
    kept.write(b"one\n");
    assert_eq!(until(&mut hearing, "after\n").await, "got one\noops\nafter\n");

    drop((kept, hearing));
    let (kept, mut hearing) = found("server").await;
    assert_eq!(until(&mut hearing, "after\n").await, "plain\ngot one\noops\nafter\n");
    kept.write(b"two\n");
    until(&mut hearing, "got two\noops\nafter\n").await;
    kept.ask(&Ask::End { within: 10 });
    until(&mut hearing, "saved\n").await;
    assert_eq!(end(hearing).await, 7);
    assert_eq!(Kept::names().unwrap(), Vec::<String>::new());

    // One that won't, and one that isn't there
    let (kept, mut hearing) = Kept::start("deaf", &sh("trap '' TERM; echo here; while :; do sleep 1; done"), None).unwrap();
    until(&mut hearing, "here\n").await;
    kept.ask(&Ask::End { within: 1 });
    assert_eq!(end(hearing).await, 128 + 9);
    let (_kept, mut hearing) = Kept::start("none", &Command::new("/no/such/program"), None).unwrap();
    assert!(matches!(hearing.next().await, Some(Heard::Failed(why)) if why.contains("/no/such/program")));

    // One that ends while nobody listens is there to be heard of
    let (kept, hearing) = Kept::start("short", &sh("sleep 0.3; echo bye; exit 3"), None).unwrap();
    sleep(Duration::from_millis(100)).await;
    drop((kept, hearing));
    sleep(Duration::from_secs(1)).await;
    let (_kept, mut hearing) = found("short").await;
    until(&mut hearing, "bye\n").await;
    assert_eq!(end(hearing).await, 3);

    // One that's still wanted when the computer shuts down is told of once, with what was noted
    let (kept, mut hearing) = Kept::start("lost", &sh("trap 'exit 0' TERM; echo $PPID; while :; do sleep 0.1; done"), None).unwrap();
    let keeper = until(&mut hearing, "\n").await;
    kept.ask(&Ask::Note { text: "online".into() });
    while !dir.path().join("lost/note").exists() {
        sleep(Duration::from_millis(20)).await;
    }
    drop((kept, hearing));
    assert!(Command::new("kill").arg(keeper.trim()).status().unwrap().success());
    while dir.path().join("lost/s").exists() {
        sleep(Duration::from_millis(20)).await;
    }
    assert!(matches!(Kept::find("lost").await.unwrap(), Found::Lost(note) if note == "online"));
    assert!(matches!(Kept::find("lost").await.unwrap(), Found::Nothing));
}
