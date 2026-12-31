//! Programs that v0.5 left running, with its own supervisor, and this test as their panel. There's one test because the
//! keepers' place is this process's environment.
#![cfg(unix)]
use std::{env, fs, time::Duration};

use paper::{
    keep::{Ask, Found, Heard, Hearing, Kept, Tell},
    place,
};
use serde_json::json;
use testkit::{Computer, older};
use tokio::time::timeout;

const PANEL: &str = "dev.paperboard.other";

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
        if let Some(Heard::Told(Tell::Ended { code })) = timeout(Duration::from_secs(10), hearing.next()).await.unwrap() {
            return code;
        }
    }
}

#[tokio::test]
async fn what_an_older_version_left_running_goes_on() {
    let mut computer = Computer::own("a", paper::HOME);
    let home = computer.dir.path().to_path_buf();
    // SAFETY: nothing else in this process reads or changes the environment yet
    unsafe { env::set_var(place::KEEP_VAR, home.join("keep").join(PANEL)) };

    let server = "trap 'echo saved; exit 7' TERM; echo plain; while :; do read -r line && echo \"got $line\"; done";
    let mut one = older::program(&home, PANEL, "s-1-server", json!({"type": "child_process", "command": "/bin/sh", "args": ["-c", server]}));
    let shell = json!({"type": "pty", "isPty": true, "command": "/bin/sh", "cwd": home, "cols": 100, "rows": 30});
    let mut two = older::program(&home, PANEL, "tab_2", shell);
    // One that ended with the computer
    let gone = "01ba4719c80b6fe911b091a7c05124b6";
    fs::write(home.join(format!("sockets/{gone}.json")), json!({"id": "\n", "config": {}}).to_string()).unwrap();

    drop(computer.window().await);
    let mut names = Kept::names().unwrap();
    names.sort();
    assert_eq!(names, ["s-1-server", "tab_2"]);
    let (kept, mut hearing) = found("s-1-server").await;
    until(&mut hearing, "plain\n").await;
    // A letter can come in pieces
    kept.write(b"caf\xc3");
    kept.write(b"\xa9\n");
    until(&mut hearing, "got café\n").await;

    let (shell, mut screen) = found("tab_2").await;
    shell.write(b"stty size\n");
    let printed = until(&mut screen, "30 100").await;
    // A shell sets the size it just read again before its prompt, which would undo a new one
    if !printed.rsplit("30 100").next().unwrap().contains("$ ") {
        until(&mut screen, "$ ").await;
    }
    shell.ask(&Ask::Resize { cols: 90, rows: 20 });
    shell.write(b"stty size\n");
    until(&mut screen, "20 90").await;

    // It's taken over once, and goes on without its panel and the daemon
    drop((kept, hearing));
    computer.stop();
    computer.again();
    drop(computer.window().await);
    let (kept, mut hearing) = found("s-1-server").await;
    until(&mut hearing, "got café\n").await;
    kept.ask(&Ask::End { within: 10 });
    until(&mut hearing, "saved\n").await;
    assert_eq!(end(hearing).await, 7);
    shell.write(b"exit 3\n");
    assert_eq!(end(screen).await, 3);
    assert_eq!(Kept::names().unwrap(), Vec::<String>::new());
    one.ends().await;
    two.ends().await;
}
