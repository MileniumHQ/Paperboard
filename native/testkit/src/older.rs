//! What v0.5 leaves running, with its own supervisor. TODO(remove after v0.7)
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::LazyLock,
    thread,
    time::Duration,
};

use serde_json::{Value, json};
use tokio::time::{sleep, timeout};

/// Where v0.5's own code is, for a test that runs some of it.
pub fn code() -> &'static Path {
    static CODE: LazyLock<PathBuf> = LazyLock::new(|| {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).unwrap();
        assert!(Command::new("bun").arg(root.join("scripts/dev/v05.ts")).status().expect("these tests need bun").success());
        root.join("target/v0.5")
    });
    &CODE
}

/// Ends with the test, if it hasn't by then.
pub struct Supervisor(Child);

impl Supervisor {
    /// Its program ends, and it with that.
    pub async fn ends(&mut self) {
        let ends = async {
            while self.0.try_wait().unwrap().is_none() {
                sleep(Duration::from_millis(20)).await;
            }
        };
        timeout(Duration::from_secs(20), ends).await.expect("it goes on");
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        if self.0.try_wait().unwrap().is_none() {
            Command::new("kill").arg(self.0.id().to_string()).status().unwrap();
        }
    }
}

/// Starts a program as v0.5 did for a panel, and waits until it runs.
pub fn program(home: &Path, owner: &str, id: &str, config: Value) -> Supervisor {
    let supervisor = home.join("supervisor");
    if !supervisor.exists() {
        let source = code().join("apps/daemon/supervisor");
        assert!(Command::new("go").args(["build", "-buildvcs=false", "-o"]).arg(&supervisor).arg(".").current_dir(source).status().unwrap().success());
    }
    let owners = home.join("local/process-owners.json");
    let mut all: Value = fs::read(&owners).map_or(json!({}), |own| serde_json::from_slice(&own).unwrap());
    all[id] = owner.into();
    fs::create_dir_all(home.join("local")).unwrap();
    fs::write(&owners, all.to_string()).unwrap();
    let mut started = Command::new(supervisor)
        .arg("--data-dir")
        .arg(home)
        .args(["--supervise", id])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    started.stdin.take().unwrap().write_all(config.to_string().as_bytes()).unwrap();
    let sockets = home.join("sockets");
    let is_there = || {
        fs::read_dir(&sockets)
            .is_ok_and(|all| all.flatten().any(|own| fs::read_to_string(own.path()).is_ok_and(|own| own.contains(&format!("\"id\": \"{id}\"")))))
    };
    while !is_there() {
        assert!(started.try_wait().unwrap().is_none(), "{id} didn't start");
        thread::sleep(Duration::from_millis(20));
    }
    Supervisor(started)
}
