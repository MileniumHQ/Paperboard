//! A script that uses Paperboard through `@mileniumhq/paperapi/client`.
mod common;

use std::{fs, path::Path, process::Stdio, time::Duration};

use common::{Daemon, PANEL};
use serde_json::json;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdout, Command},
    time::timeout,
};

const PROGRAM: &str = if cfg!(windows) { "run.cmd" } else { "run" };

/// The folder of a panel to import.
fn made(home: &Path, id: &str) -> String {
    let folder = home.join("made").join(id);
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("manifest.json"), json!({ "id": id, "name": "Mine", "version": "1.0.0", "program": PROGRAM }).to_string()).unwrap();
    fs::write(folder.join(PROGRAM), PANEL).unwrap();
    folder.to_str().unwrap().into()
}

async fn hears(lines: &mut Lines<BufReader<ChildStdout>>) -> String {
    timeout(Duration::from_secs(30), lines.next_line()).await.expect("it said nothing").unwrap().expect("it ended")
}

#[tokio::test]
async fn a_script_uses_blocks_and_goes_on_listening_after_paperboard_was_away() {
    let mut daemon = Daemon::start(&[]);
    daemon.connect().await;
    let home = daemon.dir.path().to_path_buf();
    let mut script = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/client.ts"))
        .env("PAPERBOARD_DIR", &home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut tells = script.stdin.take().unwrap();
    let mut lines = BufReader::new(script.stdout.take().unwrap()).lines();
    let version = format!("version {}", env!("CARGO_PKG_VERSION"));
    for said in [
        "failed There's no block event.nothing",
        &version,
        "refused ",
        "missing There's no panel com.example.none",
        "elsewhere There's no computer Nowhere",
        "blocks true",
    ] {
        let line = hears(&mut lines).await;
        assert!(line.starts_with(said), "{line}, not {said}");
    }
    for id in ["com.example.one", "com.example.two"] {
        tells.write_all(format!("{}\n", made(&home, id)).as_bytes()).await.unwrap();
        let _panel = daemon.panel_named(id).await;
        let mut said = [hears(&mut lines).await, hears(&mut lines).await];
        said.sort();
        assert_eq!(said, [format!("added {id}"), format!("gave {id}")]);
        // As when it's updated
        daemon.process.kill().unwrap();
        daemon.process.wait().unwrap();
        daemon.process = common::run(&home, &[]);
        daemon.connect().await;
        // It tries once a second
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    drop(tells);
    assert_eq!(hears(&mut lines).await, version.replace("version", "again"));
    assert!(timeout(Duration::from_secs(10), script.wait()).await.expect("it goes on").unwrap().success());
}
