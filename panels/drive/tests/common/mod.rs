//! What the tests of Drive share.
#![allow(dead_code, reason = "each of them uses some of it")]
use std::{
    fs,
    path::{Path, PathBuf},
};

use paper::{FileKind, FileRef};
use serde_json::{Value, json};
use testkit::{Computer, Window};

pub const PROGRAM: &str = env!("CARGO_BIN_EXE_drive");

pub fn root(computer: &Computer) -> PathBuf {
    ["files", "dev.paperboard.drive", "files"].iter().fold(computer.dir.path().into(), |full: PathBuf, part| full.join(part))
}

pub fn view(window: &Window) -> Value {
    window.all("PaperFileView").first().cloned().unwrap_or_default()
}

pub fn act(window: &Window, handler: &str, value: impl serde::Serialize) {
    window.act("PaperFileView", |_| true, handler, json!(value));
}

pub fn list(window: &Window) -> String {
    view(window)["lists"][0].as_str().unwrap_or_default().into()
}

pub fn file(window: &Window, path: &str) -> FileRef {
    FileRef { list: list(window), path: path.into(), kind: FileKind::File }
}

/// Lists the folder that's shown, for as long as the test runs.
pub fn follow(window: &mut Window) -> u32 {
    let (list, folder) = (list(window), view(window)["folder"].as_str().unwrap_or_default().to_string());
    window.fetch(&format!("{list}/{folder}"))
}

pub async fn lists(window: &mut Window, stream: u32, paths: &[&str]) {
    window.until(|own| own.files[&stream].rows().is_some_and(|rows| rows.iter().map(|row| &row.path).eq(paths))).await;
}

pub async fn shows(window: &mut Window, words: &str) {
    window.until(|own| own.shown.to_string().contains(words)).await;
}

/// Goes to Drive's own files on a computer: the one it's on is the first.
pub async fn go_to(window: &mut Window, computer: usize) {
    let own =
        |window: &Window| window.all("PaperListItem").into_iter().map(|item| item["value"].clone()).filter(|value| value.as_str().unwrap().ends_with("/drive"));
    window.until(|window| own(window).count() > computer).await;
    let place = own(window).nth(computer).unwrap();
    window.act("PaperList", |list| list["key"] == json!("places"), "onValueChange", place.clone());
    let id = place.as_str().unwrap().split('/').next().unwrap().to_string();
    window.until(|own| list(own).starts_with(&id)).await;
}

pub fn content(path: impl AsRef<Path>) -> Vec<u8> {
    fs::read(path).unwrap_or_default()
}

/// Lists what's in view on every computer, which is there under these paths.
pub async fn finds(window: &mut Window, key: &str, found: [&[&str]; 2]) {
    window.until(|own| view(own)["key"] == json!(key) && view(own)["lists"].as_array().is_some_and(|lists| lists.len() == found.len())).await;
    for (list, paths) in view(window)["lists"].as_array().unwrap().iter().zip(found) {
        let stream = window.fetch(&format!("{}/", list.as_str().unwrap()));
        lists(window, stream, paths).await;
    }
}
