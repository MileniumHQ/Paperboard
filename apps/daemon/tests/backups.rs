//! What a panel asks for with its backups.
mod common;

use std::{fs, path::Path};

use common::{Daemon, ID, Peer, open};
use paper::{BackupAt, BackupInfo, BackupNews, BackupPlaceKind, BackupWant, Control};
use serde_json::{Value, json};
use tempfile::TempDir;

struct Panel {
    peer: Peer,
    asked: u32,
}

impl Panel {
    fn ask(&mut self, want: BackupWant) -> u32 {
        self.asked += 1;
        self.peer.say(&Control::AskBackup { ask: self.asked, want: Box::new(want), lang: "es-419".into() });
        self.asked
    }

    /// All that's heard of an ask, but for how far it is.
    async fn hear(&mut self, ask: u32) -> Vec<BackupNews> {
        let mut heard = Vec::new();
        while !matches!(heard.last(), Some(BackupNews::Done { .. } | BackupNews::Failed { .. })) {
            let news = self.peer.news(|message| if let Control::Backup { ask: own, news } = message { Some((own, news)) } else { None }).await;
            assert_eq!(news.0, ask);
            if !matches!(news.1, BackupNews::Going { .. }) {
                heard.push(news.1);
            }
        }
        heard
    }

    async fn does(&mut self, want: BackupWant) -> Vec<BackupNews> {
        let ask = self.ask(want);
        self.hear(ask).await
    }

    async fn fails(&mut self, want: BackupWant) -> String {
        match self.does(want).await.pop() {
            Some(BackupNews::Failed { why, away: false }) => why,
            other => panic!("{other:?}"),
        }
    }

    async fn make(&mut self, target: Option<&str>, root: Option<&Path>, exclude: &[&str]) -> BackupInfo {
        let heard = self.does(make(target, root, exclude)).await;
        let [BackupNews::Copied, BackupNews::Done { backup: Some(backup), left_out, .. }] = &heard[..] else { panic!("{heard:?}") };
        assert!(left_out.is_empty());
        *backup.clone()
    }

    async fn list(&mut self, target: Option<&str>) -> Vec<BackupInfo> {
        let heard = self.does(BackupWant::List { target: target.map(Into::into) }).await;
        let [BackupNews::Listed { place, backups, why: None }, BackupNews::Done { .. }] = &heard[..] else { panic!("{heard:?}") };
        assert_eq!(place, "local");
        backups.clone()
    }
}

fn make(target: Option<&str>, root: Option<&Path>, exclude: &[&str]) -> BackupWant {
    BackupWant::Make {
        target: target.map(Into::into),
        name: Some("My things".into()),
        label: None,
        root: root.map(|root| root.display().to_string()),
        paths: vec![String::new()],
        exclude: exclude.iter().map(|path| path.to_string()).collect(),
        skip: Vec::new(),
        whole: false,
        data: json!({ "mine": 1 }),
    }
}

fn keep(target: Option<&str>, place: &str) -> BackupWant {
    BackupWant::Keep { target: target.map(Into::into), place: place.into() }
}

fn at(target: Option<&str>, id: &str) -> BackupAt {
    BackupAt { place: "local".into(), target: target.map(Into::into), id: id.into() }
}

async fn started() -> (Daemon, Peer, Panel) {
    started_in(tempfile::tempdir().unwrap()).await
}

async fn started_in(home: TempDir) -> (Daemon, Peer, Panel) {
    let daemon = Daemon::start_in(home, &[]);
    let (app, views) = daemon.app().await;
    app.say(&open(views, ID));
    let mut peer = daemon.panel().await;
    let places = |message| if let Control::BackupPlaces { places, chosen, .. } = message { Some((places, chosen)) } else { None };
    let (places, chosen) = peer.news(places).await;
    assert_eq!(places.iter().map(|place| (place.id.as_str(), place.kind, place.here)).collect::<Vec<_>>(), [("local", BackupPlaceKind::Own, true)]);
    assert!(chosen.is_empty());
    (daemon, app, Panel { peer, asked: 0 })
}

#[tokio::test]
async fn a_panel_backs_up_and_gets_back_what_it_wants() {
    let (daemon, _app, mut panel) = started().await;
    let things = tempfile::tempdir().unwrap();
    fs::create_dir_all(things.path().join("in/deep")).unwrap();
    fs::write(things.path().join("in/deep/file"), "text").unwrap();
    fs::write(things.path().join("other"), "more").unwrap();

    assert_eq!(panel.fails(make(Some("one"), Some(things.path()), &[])).await, "Primero elige dónde se guardan las copias de seguridad.");
    assert!(matches!(panel.does(keep(Some("one"), "nowhere")).await[..], [BackupNews::Failed { .. }]));
    assert!(matches!(panel.does(keep(Some("one"), "local")).await[..], [BackupNews::Done { .. }]));
    let chosen = panel.peer.news(|message| if let Control::BackupPlaces { chosen, .. } = message { Some(chosen) } else { None }).await;
    // The first is where all begin
    assert_eq!(chosen, [("".to_string(), "local".to_string()), ("one".into(), "local".into())].into());

    let first = panel.make(Some("one"), Some(things.path()), &["other"]).await;
    let whole = panel.make(None, None, &[]).await;
    assert_eq!((first.size, first.computer.is_some(), first.version.as_deref()), (4, true, Some("1.0.0")));
    assert_eq!(panel.list(Some("one")).await, std::slice::from_ref(&first));
    assert_eq!(panel.list(None).await.len(), 2);

    let folder = |folder: &str| BackupWant::Look { at: at(Some("one"), &first.id), folder: folder.into() };
    let heard = panel.does(folder("in")).await;
    let [BackupNews::Done { files, .. }] = &heard[..] else { panic!("{heard:?}") };
    assert_eq!(files.iter().map(|file| (file.name.as_str(), file.folder)).collect::<Vec<_>>(), [("deep", true)]);
    panel.fails(folder("other")).await;

    let into = things.path().join("back");
    let bring = |paths: &[&str]| BackupWant::Bring {
        at: at(Some("one"), &first.id),
        paths: paths.iter().map(|path| path.to_string()).collect(),
        into: into.display().to_string(),
    };
    panel.fails(bring(&["in", "missing"])).await;
    assert!(!into.exists());
    let heard = panel.does(bring(&["in/deep"])).await;
    let [BackupNews::Done { data, .. }] = &heard[..] else { panic!("{heard:?}") };
    assert_eq!((data, fs::read_to_string(into.join("in/deep/file")).unwrap().as_str()), (&json!({ "mine": 1 }), "text"));
    // It would mix with what's there
    panel.fails(bring(&[])).await;
    assert!(into.join("in/deep/file").exists());

    for (target, id) in [(Some("one"), &first.id), (None, &whole.id)] {
        panel.does(BackupWant::Remove { at: at(target, id) }).await;
    }
    assert!(panel.list(None).await.is_empty());
    assert_eq!(files_in(&daemon.dir.path().join("backups/panels")), 0);
}

fn files_in(folder: &Path) -> usize {
    let entries = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().path());
    entries.map(|path| if path.is_dir() { files_in(&path) } else { 1 }).sum()
}

#[tokio::test]
async fn paperboards_own_folder_is_never_in_a_backup() {
    let around = tempfile::tempdir().unwrap();
    fs::write(around.path().join("mine"), "").unwrap();
    let (_daemon, _app, mut panel) = started_in(tempfile::tempdir_in(around.path()).unwrap()).await;
    panel.does(keep(None, "local")).await;
    let backup = panel.make(None, Some(around.path()), &[]).await;
    let heard = panel.does(BackupWant::Look { at: at(None, &backup.id), folder: String::new() }).await;
    let [BackupNews::Done { files, .. }] = &heard[..] else { panic!("{heard:?}") };
    assert_eq!(files.iter().map(|file| file.name.as_str()).collect::<Vec<_>>(), ["mine"]);
}

#[tokio::test]
async fn one_thats_stopped_leaves_nothing() {
    let (daemon, app, mut panel) = started().await;
    panel.does(keep(None, "local")).await;
    let things = tempfile::tempdir().unwrap();
    let file = fs::File::create(things.path().join("large")).unwrap();
    // Nothing on the disk, and long to read
    file.set_len(20 << 30).unwrap();
    let ask = panel.ask(make(None, Some(things.path()), &[]));
    panel.peer.news(|message| matches!(message, Control::Backup { news: BackupNews::Going { of: 1.., .. }, .. }).then_some(())).await;
    panel.peer.say(&Control::StopBackup { ask });
    let heard = panel.hear(ask).await;
    assert!(matches!(&heard[..], [BackupNews::Failed { .. }]), "{heard:?}");
    let backups = daemon.dir.path().join("backups");
    assert_eq!(files_in(&backups), 1, "only where they're kept");

    // Neither does one whose panel is gone
    panel.ask(make(None, Some(things.path()), &[]));
    panel.peer.news(|message| matches!(message, Control::Backup { news: BackupNews::Going { of: 1.., .. }, .. }).then_some(())).await;
    drop((panel, app));
    common::until(|| files_in(&backups) == 1).await;
}

#[tokio::test]
async fn where_all_panels_keep_theirs_is_never_lost() {
    let (daemon, _app, mut panel) = started().await;
    let file = daemon.dir.path().join("backups/destinations.json");
    // As v0.5 leaves it
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let mut others = json!({ "version": 1, "panels": { "a": "d-0123456789ab" }, "targets": { "b": { "x": "local" } }, "held": { "d-0123456789ab": "1" }, "destinations": [] });
    fs::write(&file, others.to_string()).unwrap();
    panel.does(keep(None, "local")).await;
    // What it took to use a place that's gone is forgotten right after, and nothing else
    let mut now = Value::Null;
    common::until(|| {
        // On Windows it isn't there for a moment while it's replaced
        fs::read(&file).is_ok_and(|read| {
            now = serde_json::from_slice(&read).unwrap();
            now["held"] == json!({})
        })
    })
    .await;
    others["held"] = json!({});
    assert_eq!(now["panels"].as_object_mut().unwrap().remove(ID), Some("local".into()));
    assert_eq!(now, others);

    fs::write(&file, "{ \"version\": 1, \"pan").unwrap();
    panel.fails(keep(None, "local")).await;
    panel.fails(make(None, None, &[])).await;
    assert_eq!(fs::read_to_string(&file).unwrap(), "{ \"version\": 1, \"pan");
}
