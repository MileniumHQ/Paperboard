//! `papercrane update-app`: gets a newer version of the app that this program is a part of. The app puts it in its own
//! place, as only that knows when it can.
//!
//! The feed is the one that v0.5's app reads, so one release is for both. Each file in it is signed with Paperboard's
//! key, which v0.5 doesn't look at.
use std::{fs, path::Path, process::ExitCode, sync::LazyLock};

use anyhow::{Context, Result, ensure};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use clap::ValueEnum;
use fetch::Check;
use paper::{AppUpdate, lang::Strings, place, problem::Problem, strings};
use serde::Deserialize;

use crate::{
    endpoints,
    group::Version,
    packages::{self, is_signed},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// What an app was installed from, and is replaced by.
#[derive(Clone, Copy, PartialEq, ValueEnum)]
pub enum Kind {
    #[value(name = "AppImage")]
    AppImage,
    Deb,
    Rpm,
    Zip,
    Exe,
}

impl Kind {
    /// The one for a kind of computer, on every release.
    fn file(self, system: &str) -> String {
        let end = match self {
            Self::AppImage => ".AppImage",
            Self::Deb => ".deb",
            Self::Rpm => ".rpm",
            Self::Zip => ".zip",
            Self::Exe => "-setup.exe",
        };
        format!("paperboard-{system}{end}")
    }
}

#[derive(Deserialize)]
struct Feed {
    version: String,
    files: Vec<Published>,
}

#[derive(Deserialize)]
struct Published {
    /// v0.5 gets it from there. The name at its end says which one it is.
    url: String,
    /// In base64, as v0.5 has it.
    sha512: String,
    #[serde(default)]
    signature: String,
}

/// Which feed is for a kind of computer. v0.5's app asks for them by these names.
fn feed(system: &str) -> &'static str {
    match system {
        "linux-arm64" => "latest-linux-arm64.yml",
        own if own.starts_with("linux") => "latest-linux.yml",
        own if own.starts_with("macos") => "latest-mac.yml",
        _ => "latest.yml",
    }
}

/// Without a kind, someone else sees to getting it, and this only says that there is one.
pub async fn run(home: &Path, kind: Option<Kind>) -> ExitCode {
    let went = async { look(home, &endpoints::downloads(home)?, &packages::key(), kind).await };
    let (said, code) = match went.await {
        Ok(said) => (said, ExitCode::SUCCESS),
        Err(error) => {
            eprintln!("papercrane: the app can't be updated: {error:#}");
            let why = error.downcast_ref().map_or_else(|| (&Problem::system(format!("{error:#}"))).into(), |own: &Problem| own.into());
            (AppUpdate::Failed { why }, ExitCode::FAILURE)
        }
    };
    say(&said);
    code
}

fn say(update: &AppUpdate) {
    println!("{}", serde_json::to_string(update).expect("it's plain data"));
}

async fn look(home: &Path, downloads: &str, key: &str, kind: Option<Kind>) -> Result<AppUpdate> {
    let kept = home.join("local/app-update");
    let system = place::system();
    let address = format!("{downloads}/{}", feed(system));
    let Feed { version, files } = fetch::json(&address).await.map_err(|error| Problem::from(&error))?;
    // It names a folder too
    let new = Version::read(&version).filter(|_| !version.contains(|c: char| !c.is_ascii_digit() && c != '.'));
    let new = new.with_context(|| format!("{version} isn't a version"))?;
    if new <= Version::own() {
        remove(&kept)?;
        return Ok(AppUpdate::Newest);
    }
    let Some(kind) = kind else { return Ok(AppUpdate::Found { version }) };
    say(&AppUpdate::Found { version: version.clone() });

    let name = kind.file(system);
    let own = files.iter().find(|file| file.url.rsplit('/').next() == Some(&name));
    let own = own.ok_or_else(|| Problem::new(&WORDS, "noBuild").with("name", "Paperboard").with("system", system))?;
    let parts = ["paperboard-release-v1", "app", &version, &name, &own.sha512];
    ensure!(is_signed(&parts, &own.signature, key), Problem::new(&WORDS, "unsigned").with("name", "Paperboard"));
    let sha512: String = BASE64.decode(&own.sha512)?.iter().map(|byte| format!("{byte:02x}")).collect();

    let folder = kept.join(&version);
    let file = folder.join(&name);
    if fetch::sha512(&file).ok().as_ref() != Some(&sha512) {
        remove(&kept)?;
        fs::create_dir_all(&folder).with_context(|| format!("can't make {}", folder.display()))?;
        // By its version, as a newer release takes the place of the latest
        fetch::file(&format!("{downloads}/{version}/{name}"), &file, &Check::Sha512(sha512.clone()), |_| {}).await.map_err(|error| Problem::from(&error))?;
    }
    Ok(AppUpdate::Ready { version, file, sha512 })
}

fn remove(folder: &Path) -> Result<()> {
    match fs::remove_dir_all(folder) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error).with_context(|| format!("can't take away {}", folder.display())),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use aws_lc_rs::{
        digest::{SHA512, digest},
        signature::{Ed25519KeyPair, KeyPair},
    };
    use serde_json::{Value, json};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    const PACKAGE: &[u8] = b"a package";

    /// Where releases are, with one of this version, signed with a key of its own. It counts what's asked for.
    async fn downloads(version: &str, change: impl FnOnce(&mut Value)) -> (String, String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let keys = Ed25519KeyPair::generate().unwrap();
        let name = Kind::Deb.file(place::system());
        let sum = BASE64.encode(digest(&SHA512, PACKAGE));
        let signature = BASE64.encode(keys.sign(format!("paperboard-release-v1\napp\n{version}\n{name}\n{sum}").as_bytes()));
        let mut feed =
            json!({"version": version, "files": [{"url": format!("https://elsewhere/latest/{name}"), "sha512": sum, "size": 9, "signature": signature}]});
        change(&mut feed);
        let all = Arc::new(Mutex::new(Vec::new()));
        let asked_for = all.clone();
        tokio::spawn(async move {
            loop {
                let (mut caller, _) = listener.accept().await.unwrap();
                let mut asked = [0; 4096];
                let length = caller.read(&mut asked).await.unwrap();
                let path = String::from_utf8_lossy(&asked[..length]).split(' ').nth(1).unwrap().to_string();
                let body = if path.ends_with(".yml") { feed.to_string().into_bytes() } else { PACKAGE.to_vec() };
                all.lock().unwrap().push(path);
                let head = format!("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", body.len());
                caller.write_all(&[head.as_bytes(), &body].concat()).await.unwrap();
            }
        });
        (address, BASE64.encode(keys.public_key()), asked_for)
    }

    #[tokio::test]
    async fn a_newer_app_is_got_once() {
        let home = tempfile::tempdir().unwrap();
        let (address, key, asked) = downloads("99.0.0", |_| {}).await;
        for _ in 0..2 {
            let AppUpdate::Ready { version, file, .. } = look(home.path(), &address, &key, Some(Kind::Deb)).await.unwrap() else { panic!("it isn't ready") };
            assert_eq!((version.as_str(), fs::read(file).unwrap().as_slice()), ("99.0.0", PACKAGE));
        }
        let feed = format!("/{}", feed(place::system()));
        assert_eq!(*asked.lock().unwrap(), [feed.clone(), format!("/99.0.0/{}", Kind::Deb.file(place::system())), feed]);
        // One that someone changed since comes again
        let file = home.path().join("local/app-update/99.0.0").join(Kind::Deb.file(place::system()));
        fs::write(&file, "something else").unwrap();
        look(home.path(), &address, &key, Some(Kind::Deb)).await.unwrap();
        assert_eq!(fs::read(&file).unwrap(), PACKAGE);

        // Where someone else sees to it, it's only said
        assert_eq!(look(home.path(), &address, &key, None).await.unwrap(), AppUpdate::Found { version: "99.0.0".into() });
        // And once that's what runs, nothing of it is left
        let (address, key, _) = downloads(env!("CARGO_PKG_VERSION").split('-').next().unwrap(), |_| {}).await;
        assert_eq!(look(home.path(), &address, &key, Some(Kind::Deb)).await.unwrap(), AppUpdate::Newest);
        assert!(!home.path().join("local/app-update").exists());
    }

    #[tokio::test]
    async fn an_app_that_is_not_ours_is_never_there() {
        let home = tempfile::tempdir().unwrap();
        let other = || BASE64.encode(digest(&SHA512, b"other"));
        let mut bad = vec![
            downloads("99.0.0", |feed| feed["files"][0]["sha512"] = json!(other())).await,
            downloads("99.0.0", |feed| drop(feed["files"][0].as_object_mut().unwrap().remove("signature"))).await,
            downloads("99.0.0", |feed| feed["version"] = json!("99.0.1")).await,
            downloads("99.0.0", |feed| feed["files"][0]["url"] = json!("https://elsewhere/latest/paperboard-other.deb")).await,
            // Out of its folder
            downloads("../../99.0.0", |_| {}).await,
        ];
        let (address, _, asked) = downloads("99.0.0", |_| {}).await;
        let (_, key, _) = downloads("99.0.0", |_| {}).await;
        bad.push((address, key, asked));
        for (at, (address, key, asked)) in bad.iter().enumerate() {
            assert!(look(home.path(), address, key, Some(Kind::Deb)).await.is_err(), "{at}");
            assert_eq!((asked.lock().unwrap().len(), home.path().join("local/app-update").exists()), (1, false), "{at}");
        }
        // Its bytes aren't those that were signed
        let (address, key, _) = {
            let keys = Ed25519KeyPair::generate().unwrap();
            let name = Kind::Deb.file(place::system());
            let signature = BASE64.encode(keys.sign(format!("paperboard-release-v1\napp\n99.0.0\n{name}\n{}", other()).as_bytes()));
            let (address, _, asked) =
                downloads("99.0.0", |feed| (feed["files"][0]["sha512"], feed["files"][0]["signature"]) = (json!(other()), json!(signature))).await;
            (address, BASE64.encode(keys.public_key()), asked)
        };
        assert!(look(home.path(), &address, &key, Some(Kind::Deb)).await.is_err());
        assert_eq!(fs::read_dir(home.path().join("local/app-update/99.0.0")).unwrap().count(), 0);
    }
}
