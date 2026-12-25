//! Files go to each service and come back, and what goes wrong there is said.
use std::{fs, path::Path};

use backups::Slice;
use online::{Bucket, Client, Hosts, Place, Secrets, Service, SignedIn, sign_in};
use paper::problem::Problem;
use testkit::online::{BUCKET, CODE, KEY, OnGoogle, Online, REFRESH, REGION};

const NAME: &str = "a.panel/things/20261224-010203-abcdef";

fn hosts(online: &Online) -> Hosts {
    online::hosts().into_keys().map(|name| (name, online.address.clone())).collect()
}

fn bucket(online: &Online) -> Bucket {
    Bucket { endpoint: online.address.clone(), bucket: BUCKET.into(), prefix: "/my backups & more".into(), access_key_id: KEY.into(), ..Default::default() }
}

fn signed_in(service: Service) -> SignedIn {
    let secret = if service == Service::Google { "secret" } else { "" };
    SignedIn { service, client: Client { id: "client".into(), secret: secret.into() }, token: REFRESH.into() }
}

/// None of this may run on the threads of a runtime.
fn blocking<T: Send>(work: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|scope| scope.spawn(work).join().unwrap())
}

fn keeps_files(place: &Place, name: &str, secrets: &Secrets, hosts: &Hosts, folder: &Path) {
    let shelf = place.open(name, secrets, hosts).unwrap();
    let (from, into) = (folder.join("from"), folder.join("into"));
    fs::write(&from, "before text after").unwrap();
    let part = Slice { file: from.clone(), start: 7, size: 4 };
    assert_eq!(shelf.list("").unwrap(), []);
    assert_eq!(shelf.get(&format!("{NAME}.json"), &into, 9, &mut |_| Ok(())), Err(Problem::gone()));
    let _ = fs::remove_file(&into);

    let names = [".json", ".pbbackup", ".pblist"].map(|end| format!("{NAME}{end}"));
    for name in &names {
        let mut went = 0;
        shelf
            .put(name, &part, &mut |now| {
                went = now;
                Ok(())
            })
            .unwrap();
        assert!(went <= 4);
    }
    shelf.put("other/_panel/20261224-010203-abcdef.json", &Slice { size: 0, ..part.clone() }, &mut |_| Ok(())).unwrap();
    let mut listed = shelf.list("a.panel/things/").unwrap();
    listed.sort();
    assert_eq!(listed, names.clone().map(|name| (name, 4)));
    assert_eq!(shelf.list("").unwrap().len(), 4);
    assert_eq!(shelf.list("nothing/").unwrap(), []);

    shelf.get(&names[0], &into, 4, &mut |_| Ok(())).unwrap();
    assert_eq!(fs::read_to_string(&into).unwrap(), "text");
    fs::remove_file(&into).unwrap();
    // Larger than anyone said it is
    assert_eq!(shelf.get(&names[0], &into, 3, &mut |_| Ok(())).unwrap_err().key, "damaged");
    fs::remove_file(&into).unwrap();
    let stopped = shelf.put(&names[1], &part, &mut |_| Err(Problem::system("enough")));
    assert!(stopped.is_ok() || stopped == Err(Problem::system("enough")));
    for _ in 0..2 {
        shelf.remove(&names[0]).unwrap();
    }
    assert_eq!(shelf.list("a.panel/things/").unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bucket_keeps_files() {
    let online = Online::start().await;
    let folder = tempfile::tempdir().unwrap();
    blocking(|| {
        let refused = Place::bucket("Mine", Bucket { access_key_id: "other".into(), ..bucket(&online) }, "secret".into()).unwrap_err();
        assert_eq!(refused.say("en"), "“Mine” said: InvalidAccessKeyId & more");
        let far = Bucket { endpoint: "http://example.com".into(), ..bucket(&online) };
        assert_eq!(Place::bucket("Mine", far, "secret".into()).unwrap_err().key, "notSecure");

        let (place, secrets) = Place::bucket("Mine", bucket(&online), "secret".into()).unwrap();
        let Place::S3 { s3 } = &place else { panic!() };
        // Nobody had to say either
        assert_eq!((s3.region.as_str(), s3.path_style, s3.prefix.as_str()), (REGION, true, "my backups & more/"));
        keeps_files(&place, "Mine", &secrets, &Hosts::new(), folder.path());
        assert!(online.kept().bucket.keys().all(|name| name.starts_with("my backups & more/")));

        online.kept().busy = 2;
        assert_eq!(place.open("Mine", &secrets, &Hosts::new()).unwrap().list("").unwrap().len(), 3);
        let as_kept = serde_json::to_value(&place).unwrap();
        assert_eq!((&as_kept["kind"], &as_kept["s3"]["accessKeyId"], &as_kept["s3"]["pathStyle"]), (&"s3".into(), &KEY.into(), &true.into()));
    });
}

#[tokio::test(flavor = "multi_thread")]
async fn google_drive_keeps_files() {
    let online = Online::start().await;
    let folder = tempfile::tempdir().unwrap();
    let hosts = hosts(&online);
    blocking(|| {
        let (place, secrets) = Place::signed_in("Google Drive", signed_in(Service::Google), None, &hosts).unwrap();
        let as_kept = serde_json::to_value(&place).unwrap();
        assert_eq!(as_kept, serde_json::json!({ "kind": "gdrive", "drive": { "clientId": "client", "folderId": "g1" } }));
        keeps_files(&place, "Google Drive", &secrets, &hosts, folder.path());
        let shelf = place.open("Google Drive", &secrets, &hosts).unwrap();
        assert_eq!(shelf.free().unwrap(), Some(600));
        // Whoever took it away and adds it again finds what was there
        assert!(Place::signed_in("Google Drive", signed_in(Service::Google), None, &hosts).unwrap().0.is_same(&place));

        // One from before v0.5 is as if it were anywhere else
        let record = r#"{"id":"20250101-000000-aaaaaa","panelId":"a.panel","target":"things"}"#;
        let properties = serde_json::json!({ "pbFormat": "2" });
        let old =
            OnGoogle { name: "20250101-000000-aaaaaa.pbbackup".into(), parent: "g1".into(), properties, description: record.into(), bytes: b"zip".into() };
        online.kept().google.insert("old".into(), old);
        let own = "a.panel/things/20250101-000000-aaaaaa";
        let listed: Vec<_> = shelf.list(own).unwrap();
        assert_eq!(listed, [(format!("{own}.json"), record.len() as u64), (format!("{own}.pbbackup"), 3)]);
        for (end, is) in [("json", record), ("pbbackup", "zip")] {
            let into = folder.path().join(end);
            shelf.get(&format!("{own}.{end}"), &into, 99, &mut |_| Ok(())).unwrap();
            assert_eq!(fs::read_to_string(into).unwrap(), is);
        }
        shelf.remove(&format!("{own}.json")).unwrap();
        assert_eq!(shelf.list(own).unwrap(), []);

        // Signing in again goes on with the same folder, which someone else doesn't have
        let again = Place::signed_in("Google Drive", signed_in(Service::Google), Some(&place), &hosts).unwrap();
        assert_eq!(again, (place.clone(), secrets.clone()));
        online.kept().google.remove("g1");
        assert_eq!(Place::signed_in("Google Drive", signed_in(Service::Google), Some(&place), &hosts).unwrap_err().key, "otherAccount");
        online.kept().signed_out = true;
        let ended = place.open("Google Drive", &secrets, &hosts).unwrap().list("").unwrap_err();
        assert_eq!(ended.say("en"), "You're signed out of “Google Drive”. Sign in again in Settings, under Backups.");
    });
}

#[tokio::test(flavor = "multi_thread")]
async fn dropbox_keeps_files() {
    let online = Online::start().await;
    let folder = tempfile::tempdir().unwrap();
    let hosts = hosts(&online);
    blocking(|| {
        let (place, secrets) = Place::signed_in("Dropbox", signed_in(Service::Dropbox), None, &hosts).unwrap();
        keeps_files(&place, "Dropbox", &secrets, &hosts, folder.path());
        assert!(online.kept().dropbox.keys().all(|name| name.starts_with("/Paperboard Backups/")));
        assert_eq!(place.open("Dropbox", &secrets, &hosts).unwrap().free().unwrap(), Some(900));
        // More than it takes at once
        let (large, into) = (folder.path().join("large"), folder.path().join("back"));
        let bytes: Vec<u8> = (0..(130 << 20) + 5_u32).map(|at| (at / 7) as u8).collect();
        fs::write(&large, &bytes).unwrap();
        let shelf = place.open("Dropbox", &secrets, &hosts).unwrap();
        online.asked();
        shelf.put(&format!("{NAME}.2.pbbackup"), &Slice::all(&large).unwrap(), &mut |_| Ok(())).unwrap();
        assert_eq!(online.asked().iter().filter(|asked| asked.contains("upload_session")).count(), 3);
        shelf.get(&format!("{NAME}.2.pbbackup"), &into, bytes.len() as u64, &mut |_| Ok(())).unwrap();
        assert!(fs::read(into).unwrap() == bytes);

        online.kept().account = "someone else".into();
        assert_eq!(Place::signed_in("Dropbox", signed_in(Service::Dropbox), Some(&place), &hosts).unwrap_err().key, "otherAccount");
    });
}

#[tokio::test(flavor = "multi_thread")]
async fn someone_signs_in_with_a_browser() {
    let online = Online::start().await;
    let hosts = hosts(&online);
    let client = || Client { id: "client".into(), secret: "secret".into() };
    // What a browser does with the address, once someone said yes
    let browse = |bring: fn(&str) -> String| {
        move |address: String| {
            let address = reqwest::Url::parse(&address).unwrap();
            let field = |name: &str| address.query_pairs().find(|(own, _)| own == name).unwrap().1.into_owned();
            assert_eq!((address.path(), field("access_type")), ("/o/oauth2/v2/auth", "offline".into()));
            let back = format!("{}?{}", field("redirect_uri"), bring(&field("state")));
            tokio::spawn(async move { reqwest::get(back).await.unwrap().text().await.unwrap() })
        }
    };
    let runtime = tokio::runtime::Handle::current();
    let went = |bring: fn(&str) -> String| {
        let mut page = None;
        let _inside = runtime.enter();
        let went = sign_in(Service::Google, client(), &hosts, "en", |address| page = Some(browse(bring)(address)), || Ok(()));
        (went, page.unwrap())
    };
    let (went, page) = blocking(|| went(|state| format!("state={state}&code={CODE}")));
    let (to, tab) = went.unwrap();
    assert_eq!(to.token, REFRESH);
    // It says so only once all of it went well
    tokio::task::spawn_blocking(move || tab.say(Service::Google, Some(&Problem::system("<b>no</b>")), "en")).await.unwrap();
    let page = page.await.unwrap();
    assert!(page.contains("Google Drive wasn't connected") && page.contains("&lt;b>no") && !page.contains("<b>no"));

    let (went, page) = blocking(|| {
        let mut page = None;
        let _inside = runtime.enter();
        let went = sign_in(
            Service::Google,
            client(),
            &hosts,
            "en",
            |address| page = Some(browse(|state| format!("state={state}&error=access_denied"))(address)),
            || Ok(()),
        );
        (went.map(drop), page.unwrap())
    });
    assert_eq!(went.unwrap_err().key, "denied");
    assert!(page.await.unwrap().contains("Access wasn't allowed."));

    // Anyone else who asks for the page is told nothing, and it can be stopped
    let mut waited = 0;
    let went = blocking(|| {
        let _inside = runtime.enter();
        let stops = || {
            waited += 1;
            if waited > 5 { Err(Problem::system("enough")) } else { Ok(()) }
        };
        sign_in(Service::Google, client(), &hosts, "en", |address| drop(browse(|_| format!("state=other&code={CODE}"))(address)), stops).map(drop)
    });
    assert_eq!(went.unwrap_err(), Problem::system("enough"));
}
