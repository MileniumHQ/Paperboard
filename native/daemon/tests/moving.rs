//! Paperboard's folder goes where someone chose, as a window has `papercrane move` do it.
mod common;

use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
};

use common::Daemon;
use paper::{Moving, place::Location, store};
use tempfile::TempDir;

/// An account of its own, whose Paperboard is in `from` and is to be in `to`.
struct Account {
    dir: TempDir,
    from: PathBuf,
    to: PathBuf,
}

impl Account {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let [from, to] = ["from", "to"].map(|name| dir.path().join(name));
        fs::create_dir_all(from.join("local")).unwrap();
        fs::write(from.join("local/note"), "mine").unwrap();
        let own = Self { dir, from, to };
        own.choose(true);
        own
    }

    fn choose(&self, along: bool) {
        let to = Some(self.to.clone());
        let (move_to, switch_to) = if along { (to, None) } else { (None, to) };
        fs::create_dir_all(self.location().parent().unwrap()).unwrap();
        store::save(&self.location(), &Location { dir: self.from.clone(), move_to, switch_to }).unwrap();
    }

    fn location(&self) -> PathBuf {
        let settings = if cfg!(target_os = "macos") { "Library/Application Support" } else { "settings" };
        self.dir.path().join(settings).join("Paperboard/location.json")
    }

    /// Where it is, and whether nothing waits anymore.
    fn is_in(&self) -> (PathBuf, bool) {
        let Location { dir, move_to, switch_to } = store::load(&self.location()).unwrap().unwrap();
        (dir, move_to.is_none() && switch_to.is_none())
    }

    fn start(&self) -> Child {
        let mut command = Command::new(env!("CARGO_BIN_EXE_papercrane"));
        for name in ["HOME", "USERPROFILE"] {
            command.env(name, self.dir.path());
        }
        for name in ["XDG_CONFIG_HOME", "APPDATA"] {
            command.env(name, self.dir.path().join("settings"));
        }
        command.arg("move").env_remove("PAPERBOARD_DIR").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap()
    }

    /// What it says until it ends, and whether it went well.
    fn moves(&self) -> (Vec<Moving>, bool) {
        let done = self.start().wait_with_output().unwrap();
        (done.stdout.lines().map(|line| serde_json::from_str(&line.unwrap()).unwrap()).collect(), done.status.success())
    }
}

#[test]
fn everything_goes_along() {
    let own = Account::new();
    assert_eq!(own.moves(), (vec![], true));
    assert_eq!(own.is_in(), (own.to.clone(), true));
    assert_eq!(fs::read(own.to.join("local/note")).unwrap(), b"mine");
    assert!(!own.from.exists());
    // Nothing waits anymore
    assert_eq!(own.moves(), (vec![], true));
}

#[test]
fn what_is_there_is_used() {
    let own = Account::new();
    fs::create_dir_all(own.to.join("local")).unwrap();
    own.choose(false);
    assert_eq!(own.moves(), (vec![], true));
    assert_eq!(own.is_in(), (own.to.clone(), true));
    assert!(own.from.join("local/note").exists());
}

#[test]
fn nothing_goes_where_files_are_by_now() {
    for along in [true, false] {
        let own = Account::new();
        fs::create_dir_all(own.to.join("photos")).unwrap();
        own.choose(along);
        let (said, is_ok) = own.moves();
        assert!(matches!(&said[..], [Moving::Failed { why }] if why["en"].ends_with("Your data is still where it was.")), "{said:?}");
        assert!(!is_ok);
        assert_eq!(own.is_in(), (own.from.clone(), true));
        assert!(own.from.join("local/note").exists() && own.to.join("photos").exists());
    }
}

#[test]
fn one_that_was_cut_off_is_made_anew() {
    let own = Account::new();
    for part in [".paperboard-moving/files", "local"] {
        fs::create_dir_all(own.to.join(part)).unwrap();
        fs::write(own.to.join(part).join("half"), "").unwrap();
    }
    assert_eq!(own.moves(), (vec![], true));
    assert_eq!(fs::read_dir(&own.to).unwrap().count(), 1);
    assert_eq!(fs::read_dir(own.to.join("local")).unwrap().count(), 1);
}

#[test]
fn a_disk_that_is_not_plugged_in_loses_nothing() {
    let own = Account::new();
    fs::rename(&own.from, own.dir.path().join("elsewhere")).unwrap();
    let (said, _) = own.moves();
    assert!(matches!(&said[..], [Moving::Failed { .. }]), "{said:?}");
    assert_eq!(own.is_in(), (own.from.clone(), true));
}

#[tokio::test]
async fn it_waits_for_what_runs_and_can_be_taken_back() {
    let own = Account::new();
    let link = |own: &Account| store::save(&own.location(), &Location { dir: own.from.clone(), move_to: Some(own.to.clone()), switch_to: None }).unwrap();
    let mut daemon = Daemon::start_in(tempfile::tempdir_in(own.dir.path()).unwrap(), &["--headless"]);
    drop(daemon.connect().await);
    let own = Account { from: daemon.dir.path().into(), ..own };
    link(&own);
    for cancels in [true, false] {
        link(&own);
        let mut moving = own.start();
        let mut said = BufReader::new(moving.stdout.take().unwrap());
        let mut line = String::new();
        said.read_line(&mut line).unwrap();
        assert_eq!(serde_json::from_str::<Moving>(&line).unwrap(), Moving::Waits);
        if cancels {
            moving.stdin.take().unwrap().write_all(b"c").unwrap();
        } else {
            daemon.process.kill().unwrap();
            daemon.process.wait().unwrap();
        }
        let mut rest = String::new();
        said.read_to_string(&mut rest).unwrap();
        assert_eq!(rest, "");
        assert!(moving.wait().unwrap().success());
        assert_eq!(own.is_in(), (if cancels { own.from.clone() } else { own.to.clone() }, true));
    }
    assert!(own.to.join("local/network.json").exists());
}
