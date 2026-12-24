//! Files between this computer and a panel: what someone drops or chooses, and what they save.
use std::{
    io,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, UNIX_EPOCH},
};

use gpui::{Context, PathPromptOptions};
use paper::{
    Action, FileInfo, FileKind, FileOffered, FilesOffered, FilesPut, ToastVariant, ViewMessage,
    files::{Incoming, Offered},
    lang::size,
};
use paperui::Handed;
use serde_json::json;
use tokio::sync::watch;

use crate::shell::Shell;

/// How often it's shown how much was saved.
const SHOWN: Duration = Duration::from_millis(100);

/// Files, each with where it is, and the folders they're in.
type Found = (Vec<(PathBuf, FileOffered)>, Vec<String>);

/// All that's in these, however deep. Only what was chosen itself can be a link: those in a folder aren't followed, as one could lead back.
fn find(paths: Vec<PathBuf>) -> Result<Found, String> {
    let (mut files, mut folders) = (Vec::new(), Vec::new());
    let mut waiting: Vec<(PathBuf, String)> = paths.into_iter().rev().filter_map(|path| named(&path).map(|name| (path, name))).collect();
    while let Some((path, name)) = waiting.pop() {
        let not_read = |error: io::Error| format!("{name}: {error}");
        let about = if name.contains('/') { path.symlink_metadata() } else { path.metadata() }.map_err(not_read)?;
        if about.is_dir() {
            for entry in path.read_dir().map_err(not_read)? {
                let entry = entry.map_err(not_read)?;
                waiting.push((entry.path(), format!("{name}/{}", entry.file_name().to_string_lossy())));
            }
            folders.push(name);
        } else if about.is_file() {
            let modified = about.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |time| time.as_millis() as u64);
            files.push((path, FileOffered { file: String::new(), path: name, size: about.len(), modified }));
        }
    }
    Ok((files, folders))
}

fn named(path: &Path) -> Option<String> {
    Some(path.file_name()?.to_string_lossy().into_owned())
}

impl Shell {
    /// Has the panel of this view get files, and tells it with this action.
    pub fn offer(&mut self, view: u64, on: Action, put: Option<String>, files: Handed, cx: &mut Context<Self>) {
        let chosen = match files {
            Handed::Pick(kind) => {
                let folder = kind == FileKind::Folder;
                Some(cx.prompt_for_paths(PathPromptOptions { files: !folder, directories: folder, multiple: true, prompt: None }))
            }
            Handed::Paths(paths) => return self.offer_paths(view, on, put, paths, cx),
            Handed::Bytes(name, bytes) => {
                let info = FileInfo { size: Some(bytes.len() as u64), name: name.clone(), ..Default::default() };
                let own = FileOffered { file: String::new(), path: name, size: bytes.len() as u64, modified: 0 };
                return self.say_offered(view, &on, put, vec![(Offered::Bytes(info, Arc::from(bytes)), own)], Vec::new());
            }
        };
        let Some(chosen) = chosen else { return };
        cx.spawn(async move |shell, cx| {
            let chosen = chosen.await;
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| match chosen {
                Ok(Ok(Some(paths))) => shell.offer_paths(view, on, put, paths, cx),
                Ok(Err(error)) => shell.toast(shell.say("files.noChooser"), error.to_string(), ToastVariant::Danger, cx),
                // They chose nothing
                Ok(Ok(None)) | Err(_) => {}
            });
        })
        .detach();
    }

    fn offer_paths(&self, view: u64, on: Action, put: Option<String>, paths: Vec<PathBuf>, cx: &mut Context<Self>) {
        let found = cx.background_executor().spawn(async move { find(paths) });
        cx.spawn(async move |shell, cx| {
            let found = found.await;
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| match found {
                Ok((files, folders)) => {
                    let files = files.into_iter().map(|(path, own)| (Offered::Path(path), own)).collect();
                    shell.say_offered(view, &on, put, files, folders);
                }
                Err(why) => shell.toast(shell.say("files.notRead"), why, ToastVariant::Danger, cx),
            });
        })
        .detach();
    }

    fn say_offered(&mut self, view: u64, on: &Action, put: Option<String>, files: Vec<(Offered, FileOffered)>, folders: Vec<String>) {
        let Some(open) = self.view_mut(view) else { return };
        let files = files.into_iter().map(|(file, own)| FileOffered { file: open.files.offer(file), ..own }).collect();
        let offered = FilesOffered { files, folders };
        let value = match put {
            Some(folder) => json!(FilesPut { folder, offered: Some(offered), copy: true, ..Default::default() }),
            None => json!(offered),
        };
        self.say_to(view, &ViewMessage::Act { on: on.clone(), value });
    }

    /// Asks where a panel's file should go, and saves it there.
    pub fn save(&mut self, view: u64, file: String, cx: &mut Context<Self>) {
        let lang = self.lang.clone();
        let Some(runtime) = self.runtime.clone() else { return };
        let Some(open) = self.view_mut(view) else { return };
        open.saving += 1;
        let coming = runtime.spawn(open.files.get(file, &lang));
        cx.spawn(async move |shell, cx| {
            let coming = coming.await.unwrap_or_else(|error| Err(error.to_string()));
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| match coming {
                Ok(coming) => shell.ask_where(view, coming, cx),
                Err(why) => {
                    shell.toast(shell.say("files.notSaved"), why, ToastVariant::Danger, cx);
                    shell.saved(view);
                }
            });
        })
        .detach();
    }

    fn ask_where(&self, view: u64, coming: Incoming, cx: &mut Context<Self>) {
        let folder = dirs::download_dir().or_else(dirs::home_dir).unwrap_or_default();
        let path = cx.prompt_for_new_path(&folder, Some(&coming.info.name));
        cx.spawn(async move |shell, cx| {
            let path = path.await;
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| match path {
                Ok(Ok(Some(path))) => shell.write(view, coming, path, cx),
                Ok(Err(error)) => {
                    shell.toast(shell.say("files.noChooser"), error.to_string(), ToastVariant::Danger, cx);
                    shell.saved(view);
                }
                // They don't want it after all
                Ok(Ok(None)) | Err(_) => shell.saved(view),
            });
        })
        .detach();
    }

    /// Its notice shows how far it is, and closing that stops it.
    fn write(&mut self, view: u64, coming: Incoming, path: PathBuf, cx: &mut Context<Self>) {
        let Some(runtime) = self.runtime.clone() else { return };
        let (name, total) = (named(&path).unwrap_or_default(), coming.info.size);
        let (tell, mut got) = watch::channel(0);
        let writing = runtime.spawn(coming.save(path, tell));
        let id = self.toast_that(self.say_of("files.saving", &[("name", &name)]), String::new(), ToastVariant::Info, cx);
        let work = cx.spawn(async move |shell, cx| {
            while got.changed().await.is_ok() {
                let done = *got.borrow_and_update();
                let shown = shell.update(cx, |shell, cx| {
                    let done = size(&shell.lang, done);
                    let words = total.map_or(done.clone(), |total| shell.say_of("files.ofTotal", &[("done", &done), ("total", &size(&shell.lang, total))]));
                    shell.change_toast(id, |toast| toast.message = words.into(), cx);
                });
                if shown.is_err() {
                    return;
                }
                cx.background_executor().timer(SHOWN).await;
            }
            let how = writing.await.unwrap_or_else(|error| Err(error.to_string()));
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| {
                let (title, why, variant) = match how {
                    Ok(()) => ("files.saved", String::new(), ToastVariant::Success),
                    Err(why) => ("files.savingFailed", why, ToastVariant::Danger),
                };
                let title = shell.say_of(title, &[("name", &name)]);
                // The one that shows how far it is goes from within itself, so only after this
                shell.toast(title, why, variant, cx);
                cx.spawn(async move |shell, cx| shell.update(cx, |shell, cx| shell.dismiss(id, cx))).detach();
            });
        });
        self.change_toast(id, |toast| toast.work = Some((view, work)), cx);
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn a_folder_comes_with_all_thats_in_it() {
        let home = tempfile::tempdir().unwrap();
        let at = |path: &str| home.path().join(path);
        fs::create_dir_all(at("trip/day 1/empty")).unwrap();
        fs::write(at("trip/day 1/a.png"), "abc").unwrap();
        fs::write(at("notes.md"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(at("trip"), at("trip/again")).unwrap();
        let (files, folders) = find(vec![at("trip"), at("notes.md")]).unwrap();
        let files: Vec<_> = files.iter().map(|(_, own)| (own.path.as_str(), own.size)).collect();
        assert_eq!((files, folders), (vec![("trip/day 1/a.png", 3), ("notes.md", 0)], vec!["trip".into(), "trip/day 1".into(), "trip/day 1/empty".into()]));
    }
}
