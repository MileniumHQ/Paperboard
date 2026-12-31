//! A program without a terminal, with its keeper, and this test as the panel. There's one test
//! because the keeper's place is this process's environment.
use std::{env, fs, process::Command, time::Duration};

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

/// Where keepers are for this test, which nothing else runs beside.
fn place() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    // SAFETY: nothing else in this process reads or changes the environment yet
    unsafe {
        env::set_var(place::KEEPER_VAR, env!("CARGO_BIN_EXE_papercrane"));
        env::set_var(place::KEEP_VAR, dir.path());
    }
    dir
}

#[cfg(unix)]
fn sh(script: &str) -> Command {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", script]);
    command
}

#[cfg(unix)]
#[tokio::test]
async fn a_program_without_a_terminal_goes_on_without_its_panel() {
    let dir = place();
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

    // One whose folder is too deep for a socket, which then goes elsewhere, and stays there when its keeper is killed
    let deep = dir.path().join("deep".repeat(30));
    let short = tempfile::Builder::new().tempdir_in("/tmp").unwrap();
    // SAFETY: every keeper above has ended, so nothing else in this process reads the environment now
    unsafe {
        env::set_var(place::KEEP_VAR, &deep);
        env::set_var(if cfg!(target_os = "macos") { "TMPDIR" } else { "XDG_RUNTIME_DIR" }, short.path());
    }
    let script = sh("echo $PPID $$; while :; do sleep 0.1; done");
    let (kept, mut hearing) = Kept::start("far", &script, None).unwrap();
    let both = until(&mut hearing, "\n").await;
    assert!(!deep.join("far/s").exists() && fs::read_dir(short.path()).unwrap().count() == 1);
    drop((kept, hearing));
    // The keeper and its program, so that nothing of either is left but its files
    assert!(Command::new("kill").arg("-9").args(both.split_whitespace()).status().unwrap().success());
    while !matches!(Kept::find("far").await.unwrap(), Found::Lost(_)) {
        sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(fs::read_dir(short.path()).unwrap().count(), 1, "the socket is still there");
    let (kept, mut hearing) = Kept::start("far", &script, None).unwrap();
    until(&mut hearing, "\n").await;
    kept.ask(&Ask::End { within: 1 });
    end(hearing).await;
}

#[cfg(windows)]
fn cmd(script: &str) -> Command {
    let mut command = Command::new("cmd.exe");
    command.args(["/d", "/v:on", "/q", "/c", script]);
    command
}

#[cfg(windows)]
#[tokio::test]
async fn a_program_goes_on_without_its_panel() {
    let dir = place();
    let server = "echo plain&for /l %i in (0,0,1) do (set /p line=&echo got !line!&echo oops>&2&echo after)";
    let (kept, mut hearing) = Kept::start("server", &cmd(server), None).unwrap();
    until(&mut hearing, "plain\r\n").await;
    kept.write(b"one\r\n");
    assert_eq!(until(&mut hearing, "after\r\n").await, "got one\r\noops\r\nafter\r\n");
    drop((kept, hearing));
    let (kept, mut hearing) = found("server").await;
    assert_eq!(until(&mut hearing, "after\r\n").await, "plain\r\ngot one\r\noops\r\nafter\r\n");
    kept.ask(&Ask::End { within: 1 });
    end(hearing).await;
    assert_eq!(Kept::names().unwrap(), Vec::<String>::new());

    // One that takes no notice of Ctrl+C itself ends as Windows ends it
    let mut waits = Command::new(env!("CARGO_BIN_EXE_papercrane"));
    waits.arg("mcp");
    let (kept, hearing) = Kept::start("waits", &waits, None).unwrap();
    sleep(Duration::from_millis(500)).await;
    kept.ask(&Ask::End { within: 30 });
    assert_eq!(end(hearing).await, 0xC000_013A);

    // One that isn't there, and one that ends while nobody listens
    let (_kept, mut hearing) = Kept::start("none", &Command::new(r"C:\no\such\program.exe"), None).unwrap();
    assert!(matches!(hearing.next().await, Some(Heard::Failed(why)) if why.contains("program.exe")));
    let mut short = cmd("echo here&for /l %i in (0,0,1) do if exist go (echo bye&exit -1073741819)");
    let (kept, mut hearing) = Kept::start("short", short.current_dir(dir.path()), None).unwrap();
    until(&mut hearing, "here\r\n").await;
    drop((kept, hearing));
    sleep(Duration::from_millis(200)).await;
    fs::write(dir.path().join("go"), "").unwrap();
    sleep(Duration::from_secs(1)).await;
    let (_kept, mut hearing) = found("short").await;
    until(&mut hearing, "bye\r\n").await;
    assert_eq!(end(hearing).await, 0xC000_0005);

    // What it started ends with it, by force too
    let (kept, mut hearing) = Kept::start("deep", &cmd("cmd /d /c cmd /d /q /k echo here"), None).unwrap();
    // The innermost may print the quote that its words end with
    until(&mut hearing, "here").await;
    kept.ask(&Ask::End { within: 0 });
    end(hearing).await;

    // One whose keeper went with the computer is told of once, with what was noted
    let lost = dir.path().join("lost");
    fs::create_dir(&lost).unwrap();
    fs::write(lost.join("s"), r"\\.\pipe\paperboard-gone").unwrap();
    fs::write(lost.join("note"), "online").unwrap();
    assert!(matches!(Kept::find("lost").await.unwrap(), Found::Lost(note) if note == "online"));
    assert!(matches!(Kept::find("lost").await.unwrap(), Found::Nothing));

    in_a_terminal().await;
}

#[cfg(windows)]
async fn in_a_terminal() {
    let mut shell = Command::new("cmd.exe");
    shell.args(["/d", "/k", "echo a \"b\" c"]);
    let (kept, mut hearing) = Kept::start("shell", &shell, Some((80, 24))).unwrap();
    until(&mut hearing, ">").await;
    kept.write(b"echo one-%COMSPEC:~-7%\r");
    until(&mut hearing, "one-cmd.exe").await;
    drop((kept, hearing));
    let (kept, mut hearing) = found("shell").await;
    until(&mut hearing, "one-cmd.exe").await;
    kept.ask(&Ask::Resize { cols: 100, rows: 30 });
    kept.write(b"exit 7\r");
    assert_eq!(end(hearing).await, 7);
}
