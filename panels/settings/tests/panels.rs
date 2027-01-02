//! The library, and what's done to a panel from its tile.
use std::fs;

use paper::{Control, Opening, place};
use serde_json::{Value, json};
use testkit::{Computer, Window};

const DRIVE: &str = "dev.paperboard.drive";
const NOTES: &str = "dev.paperboard.notes";

fn shows(window: &Window, text: &str) -> bool {
    window.shown.to_string().contains(text)
}

fn press(window: &Window, words: &str) {
    let is = |button: &Value| button["children"].as_array().unwrap().contains(&json!({ "Text": words }));
    window.act("PaperButton", is, "onClick", Value::Null);
}

fn pick(window: &Window, words: &str) {
    window.act("PaperContextMenuItem", |item| item["children"] == words, "onClick", Value::Null);
}

fn open_at(window: &Window, at: &str) {
    let (view, panel, at) = (window.view, paper::SETTINGS.into(), at.into());
    window.control(&Control::CloseView { view });
    window.control(&Control::OpenView(Opening { view, panel, at, lang: "en".into(), ..Default::default() }));
}

/// With Drive, whose program can't be started, and with this registry.
fn computer(registry: &str) -> Computer {
    let a = Computer::own("a", paper::SETTINGS);
    let folder = a.dir.path().join("panels").join(DRIVE);
    fs::create_dir_all(&folder).unwrap();
    let manifest = json!({ "id": DRIVE, "name": "Drive", "version": "1.0.0", "program": "drive", "languages": { "es-419": { "name": "Unidad" } } });
    fs::write(folder.join("manifest.json"), manifest.to_string()).unwrap();
    fs::write(a.dir.path().join("local/endpoints.json"), json!({ "paperboard": { "registry": registry } }).to_string()).unwrap();
    a
}

/// What this window was last told of Drive: whether it's disabled, unless it's gone.
fn drive(window: &Window) -> Option<bool> {
    let panels = window.news.iter().rev().find_map(|news| if let Control::Panels { panels, .. } = news { Some(panels) } else { None })?;
    panels.iter().find(|own| own.id == DRIVE).map(|own| own.disabled)
}

#[tokio::test]
async fn a_panel_is_disabled_enabled_and_removed_from_its_tile() {
    let a = computer("http://127.0.0.1:1");
    let mut window = a.window().await;
    open_at(&window, &format!("menu/{DRIVE}"));
    window.until(|own| shows(own, "Disable Panel")).await;
    pick(&window, "Disable Panel");
    // As when the menu goes away, which it does once something in it is picked
    window.act("PaperContextMenu", |_| true, "onClose", Value::Null);
    window.until(|own| drive(own) == Some(true)).await;

    open_at(&window, &format!("enable/{DRIVE}"));
    window.until(|own| shows(own, "Drive is disabled")).await;
    press(&window, "Enable");
    window.until(|own| drive(own) == Some(false) && own.opened.last().is_some_and(|(panel, _)| panel == DRIVE)).await;

    open_at(&window, &format!("menu/{DRIVE}"));
    window.until(|own| shows(own, "Remove Panel")).await;
    pick(&window, "Remove Panel");
    window.until(|own| !own.all("PaperCheckbox").is_empty()).await;
    press(&window, "Remove");
    // In tests they all count as linked
    window.until(|own| own.toasts.iter().any(|toast| toast.starts_with("Couldn't remove Drive: It runs from the folder"))).await;
    assert!(!window.all("PaperCheckbox").is_empty(), "it can be tried again");
}

#[tokio::test]
async fn the_library_has_what_runs_here_and_says_why_one_could_not_be_added() {
    let listed = json!({
        DRIVE: { "id": DRIVE, "name": "Drive", "description": "Files" },
        NOTES: { "id": NOTES, "name": "Notes", "description": "Words", "store": { "about": "All about notes" } },
        "dev.paperboard.elsewhere": { "id": "dev.paperboard.elsewhere", "name": "Elsewhere", "description": "" },
    });
    let build = json!({ place::system(): { "url": "http://127.0.0.1:1/notes", "sha256": "00", "signature": "", "size": 1 } });
    let packages = json!({
        NOTES: { "name": NOTES, "version": "1.0.0", "platforms": build },
        "dev.paperboard.elsewhere": { "name": "dev.paperboard.elsewhere", "version": "1.0.0", "platforms": { "other-x64": {} } },
    });
    let registry = testkit::service(move |_, path| match path {
        "/panels/index.json" => Some(listed.to_string()),
        "/package/index.json" => Some(packages.to_string()),
        path => packages.get(path.strip_prefix("/package/")?.strip_suffix(".json")?).map(Value::to_string),
    });
    let a = computer(&registry.await);
    let mut window = a.window().await;
    open_at(&window, "library");
    window.until(|own| shows(own, "Notes") && shows(own, "Drive")).await;
    assert!(!shows(&window, "Elsewhere"), "it doesn't run on this kind of computer");
    open_at(&window, &format!("library/{NOTES}"));
    window.until(|own| shows(own, "All about notes")).await;
    press(&window, "Add");
    window.until(|own| own.toasts.iter().any(|toast| toast.contains("Notes"))).await;
    assert!(!a.dir.path().join("panels").join(NOTES).exists());
}

/// Nothing of it runs before someone said so, having read what it could do.
#[tokio::test]
async fn a_panel_from_a_file_is_only_added_once_someone_agrees() {
    let a = computer("http://127.0.0.1:1");
    let mut window = a.window().await;
    open_at(&window, "library");
    window.until(|own| shows(own, "Upload Panel")).await;
    let pack = |name: &str, files: &[(&str, &str)]| {
        let path = a.dir.path().join(name);
        let mut archive = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (file, text) in files {
            archive.start_file(*file, zip::write::SimpleFileOptions::default()).unwrap();
            std::io::Write::write_all(&mut archive, text.as_bytes()).unwrap();
        }
        archive.finish().unwrap();
        path
    };
    let program = if cfg!(windows) { "run.cmd" } else { "run" };
    let manifest = json!({ "id": "com.example.mine", "name": "Mine", "version": "1.0.0", "publisher": "Ada", "program": program }).to_string();
    let runs = if cfg!(windows) { "@echo it ran\r\n" } else { "#!/bin/sh\necho it ran\n" };
    let good = pack("mine.zip", &[("mine/manifest.json", &manifest), (&format!("mine/{program}"), runs)]);

    let other = pack("photos.zip", &[("beach.txt", "sand")]);
    let picked = window.offer(&[("photos.zip", &other)], &[]);
    window.act("PaperButton", |own| own["key"] == "upload", "onClick", json!(picked));
    window.until(|own| own.toasts.iter().any(|toast| toast.contains("no manifest.json"))).await;

    let mut picked = window.offer(&[("mine.zip", &good)], &[]);
    window.act("PaperButton", |own| own["key"] == "upload", "onClick", json!(picked));
    window.until(|own| shows(own, "Add Mine?")).await;
    assert!(shows(&window, "says it's by Ada") && shows(&window, "It can do anything your account can on your computers"));
    let log = a.dir.path().join("logs/com.example.mine.log");
    press(&window, "Cancel");
    window.until(|own| !shows(own, "Add Mine?")).await;
    assert!(!log.exists() && !window.has_offers());

    picked = window.offer(&[("mine.zip", &good)], &[]);
    window.act("PaperButton", |own| own["key"] == "upload", "onClick", json!(picked));
    window.until(|own| shows(own, "Add Mine?")).await;
    press(&window, "Add Panel");
    // It has nothing to say to Paperboard, so it isn't kept
    window.until(|own| own.toasts.iter().any(|toast| toast.contains("ended before it connected") && toast.contains("it ran"))).await;
    assert!(!a.dir.path().join("own-panels/com.example.mine").exists());
}
