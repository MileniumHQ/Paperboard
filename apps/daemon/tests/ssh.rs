//! Setting up another computer over SSH, which a program stands in for: it runs what it's given
//! here, with a home of its own.
#![cfg(unix)]
mod common;

use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

use aws_lc_rs::{
    digest::{SHA256, digest},
    signature::{Ed25519KeyPair, KeyPair},
};
use axum::{Router, routing::get};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use common::{Daemon, Peer};
use flate2::{Compression, write::GzEncoder};
use paper::{Adding, AtAddress, Control, Password, SetupAsks, StepState, Words};
use serde_json::{Value, json};
use tempfile::TempDir;

const PRINT: &str = "SHA256:n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg";
const PASSWORD: &str = "pass word'$1";

/// A system that this isn't, so what's for it has to come from the registry: as `uname` says it, and as releases do.
const OTHER: (&str, &str) =
    if cfg!(all(target_os = "linux", target_arch = "x86_64")) { ("Linux aarch64", "linux-arm64") } else { ("Linux x86_64", "linux-x64") };

/// Asks and says what OpenSSH does.
const SSH: &str = r#"#!/bin/sh
far="$(dirname "$0")"; echo "$*" >> "$far/args"; all="$*"; user=me
while [ $# -gt 0 ]; do case "$1" in
    -o) case "$2" in User=*) user="${2#User=\"}"; user="${user%\"}";; esac; shift 2;;
    -G) looks=1; shift;;
    --) line="$3"; break;;
    *) exit 77;;
esac; done
[ -z "$looks" ] || { printf 'user %s\nhostname 127.0.0.1\nport 22\n' "$user"; exit; }
[ ! -e "$far/changed" ] || { cat "$far/changed" >&2; exit 255; }
if [ -e "$far/new" ]; then
    said="$("$SSH_ASKPASS" "The authenticity of host 'far (127.0.0.1)' can't be established.
ED25519 key fingerprint is $(cat "$far/new").
This key is not known by any other names.
Are you sure you want to continue connecting (yes/no/[fingerprint])? ")"
    [ "$said" = yes ] || { echo 'Host key verification failed.' >&2; exit 255; }
    rm "$far/new"
fi
if [ -e "$far/password" ]; then
    case "$all" in *PasswordAuthentication=no*) echo "$user@127.0.0.1: Permission denied (publickey,password)." >&2; exit 255;; esac
    "$SSH_ASKPASS" "Enter passphrase for key '/home/me/.ssh/id': " >> "$far/leaked"
    [ "$("$SSH_ASKPASS" "$user@127.0.0.1's password: ")" = "$(cat "$far/password")" ] || { echo "$user@127.0.0.1: Permission denied (publickey,password)." >&2; exit 255; }
fi
cd "$far/home" && exec env -i FAR="$far" HOME="$far/home" PATH="$far/bin:/usr/bin:/bin" PAPERBOARD_DIR="$(cat "$far/data")" sh -c "$line"
"#;

/// Says that it's a service, and is otherwise the real one.
fn papercrane(version: &str) -> String {
    let real = env!("CARGO_BIN_EXE_papercrane");
    format!("#!/bin/sh\ncase \"$1\" in\n--version) echo {version};;\ninstall-service) echo \"$*\" > \"$FAR/service\";;\n*) exec {real} \"$@\";;\nesac\n")
}

fn program(at: &Path, text: &str) {
    fs::create_dir_all(at.parent().unwrap()).unwrap();
    fs::write(at, text).unwrap();
    fs::set_permissions(at, PermissionsExt::from_mode(0o755)).unwrap();
}

/// This computer, and one that it can only sign in to.
struct Two {
    own: Daemon,
    other: Daemon,
    far: TempDir,
    app: Peer,
}

impl Two {
    /// `registry` is where releases are, and what they're signed with.
    async fn start(registry: Option<(String, String)>) -> Self {
        let (home, far, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), Daemon::start(&[]));
        let (address, key) = registry.unwrap_or_default();
        fs::create_dir_all(home.path().join("local")).unwrap();
        fs::write(home.path().join("local/endpoints.json"), json!({ "paperboard": { "registry": address } }).to_string()).unwrap();
        let own = Daemon::start_with(home, &[], &[("PAPERBOARD_SSH", far.path().as_os_str()), ("PAPERBOARD_RELEASE_PUBLIC_KEY", key.as_ref())]);
        drop(other.app().await);
        fs::create_dir_all(far.path().join("home")).unwrap();
        fs::write(far.path().join("data"), other.dir.path().to_str().unwrap()).unwrap();
        for (name, text) in [("uname", &*format!("echo {}", OTHER.0)), ("loginctl", "echo no; exit 1"), ("sudo", "exit 1")] {
            program(&far.path().join("bin").join(name), &format!("#!/bin/sh\n{text}\n"));
        }
        program(&far.path().join("ssh"), SSH);
        let app = own.app().await.0;
        Self { own, other, far, app }
    }

    fn at(&self, name: &str) -> PathBuf {
        self.far.path().join(name)
    }

    fn set_up(&self, port: u16) {
        self.app.say(&Control::SetUp { address: format!("127.0.0.1:{port}") });
    }

    /// What it asks, or how it ended.
    async fn next(&mut self) -> Adding {
        self.app
            .news(|news| match news {
                Control::Pairing { adding: Some(Adding::SettingUp(own)), .. } if own.asks.is_none() && own.failed.is_none() => None,
                Control::Pairing { adding: Some(Adding::Asking { .. }), .. } => None,
                Control::Pairing { adding, .. } => adding,
                _ => None,
            })
            .await
    }

    async fn failed(&mut self) -> Words {
        match self.next().await {
            Adding::SettingUp(own) if own.failed.is_some() => {
                assert_eq!(own.steps.last().unwrap().state, StepState::Failed);
                self.app.say(&Control::EndAdd);
                own.failed.unwrap()
            }
            other => panic!("{other:?}"),
        }
    }

    /// Its question, once it's one that `wanted` takes: the last one may be said again.
    async fn asked<T>(&mut self, wanted: impl Fn(SetupAsks) -> Option<T>) -> T {
        loop {
            match self.next().await {
                Adding::SettingUp(own) if own.asks.is_some() => {
                    if let Some(found) = own.asks.and_then(&wanted) {
                        return found;
                    }
                }
                other => panic!("{other:?}"),
            }
        }
    }

    async fn key(&mut self, print: &str) -> String {
        self.asked(
            |asks| if let SetupAsks::HostKey { host, kind, fingerprint } = asks { (fingerprint == print).then(|| format!("{host} {kind}")) } else { None },
        )
        .await
    }

    /// Why it wants others, and the user it was tried with.
    async fn refused(&mut self, part: &str) -> String {
        self.asked(|asks| if let SetupAsks::SignIn { user, why: Some(why) } = asks { why["en"].contains(part).then_some(user) } else { None }).await
    }
}

/// None answers there.
const NOBODY: u16 = 1;

fn all_files(folder: &Path, each: &mut impl FnMut(&Path, Vec<u8>)) {
    for entry in fs::read_dir(folder).unwrap().map(Result::unwrap) {
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            all_files(&entry.path(), each);
        } else if kind.is_file() {
            each(&entry.path(), fs::read(entry.path()).unwrap());
        }
    }
}

#[tokio::test]
async fn a_new_key_is_agreed_to_and_the_password_is_kept_nowhere() {
    let mut two = Two::start(None).await;
    program(&two.at("bin/papercrane"), &papercrane("papercrane 9.0.0"));
    fs::write(two.at("new"), PRINT).unwrap();
    fs::write(two.at("password"), PASSWORD).unwrap();
    two.set_up(NOBODY);
    assert_eq!(two.key(PRINT).await, "far (127.0.0.1) ED25519");
    // Only that key was agreed to
    let other = PRINT.replace("n4b", "n5b");
    fs::write(two.at("new"), &other).unwrap();
    two.app.say(&Control::TrustHost { fingerprint: PRINT.into() });
    two.key(&other).await;
    two.app.say(&Control::TrustHost { fingerprint: other });

    let user = two.asked(|asks| if let SetupAsks::SignIn { user, why: None } = asks { Some(user) } else { None }).await;
    assert_eq!(user, "me");
    for wrong in ["-oProxyCommand=x", "a;b", "$(id)"] {
        two.app.say(&Control::SignIn { user: wrong.into(), password: Password(PASSWORD.into()) });
        two.refused("isn't a username").await;
    }
    two.app.say(&Control::SignIn { user: "LAB\\some one".into(), password: Password("wrong".into()) });
    assert_eq!(two.refused("refused the password").await, "LAB\\some one");
    two.app.say(&Control::SignIn { user: "someone".into(), password: Password(PASSWORD.into()) });
    let added = two.next().await;
    assert!(matches!(added, Adding::Added { one_way: false, notice: None, .. }), "{added:?}");

    let mut look = |at: &Path, bytes: Vec<u8>| assert!(at.ends_with("password") || !bytes.windows(9).any(|own| own == b"pass word"), "{}", at.display());
    [two.own.dir.path(), two.other.dir.path(), two.far.path()].into_iter().for_each(|folder| all_files(folder, &mut look));
    assert_eq!(fs::read_to_string(two.at("leaked")).unwrap(), "");
}

#[tokio::test]
async fn whoever_shows_another_key_or_certificate_is_refused() {
    let mut two = Two::start(None).await;
    let real = env!("CARGO_BIN_EXE_papercrane");
    let other = format!(
        "#!/bin/sh\n[ \"$1\" != --version ] || {{ echo 9.0.0; exit; }}\n[ \"$1\" = pair ] || exec {real} \"$@\"\n{real} \"$@\" | sed -u 's/\"fingerprint\":\"../\"fingerprint\":\"zz/'\n"
    );
    program(&two.at("bin/papercrane"), &other);
    two.set_up(NOBODY);
    let why = two.failed().await;
    assert!(why["en"].contains("a certificate other than the one") && why["fr-CA"].contains("certificat"), "{why:?}");

    let changed = format!(
        "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nThe fingerprint for the ED25519 key sent by the remote host is\n{PRINT}.\nOffending ED25519 key in /home/me/.ssh/known_hosts:7\nHost key for far has changed and you have requested strict checking.\nHost key verification failed.\n"
    );
    fs::write(two.at("changed"), changed).unwrap();
    two.set_up(NOBODY);
    let why = two.failed().await;
    for part in ["of far changed", PRINT, "/home/me/.ssh/known_hosts:7", "ssh-keygen -R far"] {
        assert!(why["en"].contains(part), "{why:?}");
    }
    two.app.say(&Control::SetUp { address: "-oProxyCommand=id".into() });
    two.failed().await;
}

/// The one that was chosen isn't the one that this account runs.
#[tokio::test]
async fn another_paperboard_at_that_port_is_added_with_its_code() {
    let mut two = Two::start(None).await;
    let third = Daemon::start(&[]);
    third.app().await.0.say(&Control::ShowCode);
    let port = |daemon: &Daemon| {
        let network = fs::read(daemon.dir.path().join("local/network.json")).unwrap();
        serde_json::from_slice::<Value>(&network).unwrap()["port"].as_u64().unwrap() as u16
    };
    common::until(|| port(&third) != 0).await;
    let address = format!("127.0.0.1:{}", port(&third));
    two.app.say(&Control::LookAt { address: address.clone() });
    let found = two.app.news(|news| if let Control::Address { found, .. } = news { Some(*found) } else { None }).await;
    assert!(matches!(&found, AtAddress { version: Some(own), older: false, why: None, .. } if own == env!("CARGO_PKG_VERSION")), "{found:?}");
    two.app.say(&Control::LookAt { address: format!("127.0.0.1:{NOBODY}") });
    let found = two.app.news(|news| if let Control::Address { found, .. } = news { Some(*found) } else { None }).await;
    assert!(found.version.is_none() && found.why.unwrap()["en"].starts_with("Connection refused"));

    // None is there to run, so it's the app that has it open
    two.set_up(port(&third));
    assert!(matches!(two.next().await, Adding::UseCode { why } if why["en"].starts_with("Paperboard is open on 127.0.0.1")));
    program(&two.at("bin/papercrane"), &papercrane("9.0.0"));
    two.set_up(port(&third));
    assert!(matches!(two.next().await, Adding::UseCode { why } if why["en"].contains("isn't the one")));
}

/// A registry with this program, and the key that it's signed with.
async fn registry(program: &str) -> (String, String) {
    let pair = Ed25519KeyPair::generate().unwrap();
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    let mut header = tar::Header::new_gnu();
    header.set_size(program.len() as u64);
    header.set_mode(0o644);
    tar.append_data(&mut header, format!("papercrane-{}", OTHER.1), program.as_bytes()).unwrap();
    let mut gz = tar.into_inner().unwrap();
    gz.flush().unwrap();
    let archive = gz.finish().unwrap();
    let sum: String = digest(&SHA256, &archive).as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    let signature = BASE64.encode(pair.sign(format!("paperboard-release-v1\ncrane\n0.9.0\n{sum}").as_bytes()));
    let index = json!({ (OTHER.1): { "version": "0.9.0", "sha256": sum, "signature": signature } }).to_string();
    let router = Router::new()
        .route("/paperdl/crane/index.json", get(|| async move { index }))
        .route(&format!("/paperdl/crane/{}/download", OTHER.1), get(|| async move { archive }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (address, BASE64.encode(pair.public_key()))
}

#[tokio::test]
async fn a_signed_release_arrives_as_it_is_and_starts_with_the_computer() {
    let new = papercrane("papercrane 0.9.0");
    let mut two = Two::start(Some(registry(&new).await)).await;
    let at = two.at("home/.local/bin/papercrane");
    two.set_up(NOBODY);
    let added = two.next().await;
    let Adding::Added { notice: Some(notice), .. } = &added else { panic!("{added:?}") };
    assert!(notice["en"].contains("enable-linger"));
    assert_eq!(fs::read_to_string(&at).unwrap(), new);
    assert_eq!(fs::metadata(&at).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(fs::read_dir(at.parent().unwrap()).unwrap().count(), 1);
    assert_eq!(fs::read_to_string(two.at("service")).unwrap(), "install-service\n");

    // An older one is replaced, for root as a service of the whole computer
    program(&at, &papercrane("0.4.1"));
    program(&two.at("bin/id"), "#!/bin/sh\n[ \"$1\" = -u ] && echo 0 || echo root\n");
    two.set_up(NOBODY);
    let added = two.next().await;
    assert!(matches!(added, Adding::Added { notice: None, .. }), "{added:?}");
    assert_eq!(fs::read_to_string(&at).unwrap(), new);
    assert_eq!(fs::read_to_string(two.at("service")).unwrap(), "install-service --system --run-as root\n");
}

#[tokio::test]
async fn an_unsigned_release_is_never_copied() {
    let (address, _) = registry("#!/bin/sh\n").await;
    let (_, key) = registry("").await;
    let mut two = Two::start(Some((address, key))).await;
    two.set_up(NOBODY);
    assert!(two.failed().await["en"].contains("isn't signed by Paperboard"));
    assert!(!two.at("home/.local").exists());
}

/// There's no registry here, so nothing is downloaded.
#[tokio::test]
async fn a_computer_of_the_same_kind_gets_this_very_program() {
    let mut two = Two::start(None).await;
    fs::remove_file(two.at("bin/uname")).unwrap();
    two.set_up(NOBODY);
    // The real one arrived, and makes no service while another runs for the same folder
    let why = two.failed().await;
    assert!(why["en"].contains("already running"), "{why:?}");
    let at = two.at("home/.local/bin/papercrane");
    assert!(fs::read(&at).unwrap() == fs::read(env!("CARGO_BIN_EXE_papercrane")).unwrap(), "it isn't the same program");
    assert_eq!(fs::metadata(&at).unwrap().permissions().mode() & 0o777, 0o755);

    // It works there
    two.set_up(NOBODY);
    let added = two.next().await;
    assert!(matches!(added, Adding::Added { notice: None, .. }), "{added:?}");
}
