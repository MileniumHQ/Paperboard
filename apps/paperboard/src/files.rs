//! Files between this computer and a panel: what someone drops or chooses, and what they save.
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
    time::{Duration, UNIX_EPOCH},
};

use futures_channel::oneshot;
use gpui::{Context, PathPromptOptions};
use paper::{
    Action, FileInfo, FileKind, FileOffered, FileRef, FileSaved, FilesPut, ToastVariant, ViewMessage,
    files::{Incoming, Offered},
    lang::size,
    place,
};
use paperui::Handed;
use serde_json::json;
use tokio::sync::watch;

use crate::shell::Shell;

/// How often it's shown how much was saved.
const SHOWN: Duration = Duration::from_millis(100);

/// What's done with a file once it's here.
#[derive(Clone, Copy, PartialEq)]
enum After {
    Say,
    Open,
}

/// Where files are that were opened with something else.
fn opened() -> io::Result<PathBuf> {
    Ok(place::home()?.join("local").join("opened"))
}

/// Takes away what was opened before the app started this time.
pub fn forget_opened() -> io::Result<()> {
    match fs::remove_dir_all(opened()?) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// So that nobody changes this one, thinking that it's the file on the other computer.
fn only_read(path: &Path) -> io::Result<()> {
    let mut may = path.metadata()?.permissions();
    may.set_readonly(true);
    fs::set_permissions(path, may)
}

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
            files.push((path, FileOffered { path: name, size: about.len(), modified, ..Default::default() }));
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
                let own = FileOffered { path: name, size: bytes.len() as u64, ..Default::default() };
                return self.say_offered(view, &on, put, vec![(Offered::Bytes(info, Arc::from(bytes)), own)], Vec::new());
            }
        };
        let Some(chosen) = chosen else { return };
        cx.spawn(async move |shell, cx| {
            let chosen = chosen.await;
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| match chosen {
                Ok(Ok(Some(paths))) => shell.offer_paths(view, on, put, paths, cx),
                Ok(Err(error)) => drop(shell.toast(shell.say("files.noChooser"), error.to_string(), ToastVariant::Danger, cx)),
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
                // Such as a pipe
                Ok((files, folders)) if files.is_empty() && folders.is_empty() => {}
                Ok((files, folders)) => {
                    let files = files.into_iter().map(|(path, own)| (Offered::Path(path), own)).collect();
                    shell.say_offered(view, &on, put, files, folders);
                }
                Err(why) => drop(shell.toast(shell.say("files.notRead"), why, ToastVariant::Danger, cx)),
            });
        })
        .detach();
    }

    pub fn say_offered(&mut self, view: u64, on: &Action, put: Option<String>, files: Vec<(Offered, FileOffered)>, folders: Vec<String>) {
        let Some(open) = self.view_mut(view) else { return };
        let offered = open.files.offer(files, folders);
        let value = match put {
            Some(folder) => json!(FilesPut { folder, offered: Some(offered), copy: true, ..Default::default() }),
            None => json!(offered),
        };
        self.say_to(view, &ViewMessage::Act { on: on.clone(), value });
    }

    /// Has the panel of this view change what's in a file.
    pub fn put_in(&mut self, view: u64, on: &Action, file: FileRef, texts: [Vec<u8>; 2], done: oneshot::Sender<Result<(), String>>) {
        let Some(open) = self.view_mut(view) else { return };
        let bytes = |bytes: Vec<u8>| {
            let size = bytes.len() as u64;
            (Offered::Bytes(FileInfo { size: Some(size), ..Default::default() }, Arc::from(bytes)), FileOffered { size, ..Default::default() })
        };
        let offered = open.files.offer(texts.map(bytes).into(), Vec::new());
        open.changing.insert(offered.offer.clone(), done);
        self.say_to(view, &ViewMessage::Act { on: on.clone(), value: json!(FileSaved { file, offered }) });
    }

    /// Asks where a panel's file should go, and saves it there.
    pub fn save(&mut self, view: u64, file: String, cx: &mut Context<Self>) {
        self.fetch(view, file, Self::ask_where, cx);
    }

    /// Opens a panel's file with whatever this computer has for it.
    pub fn open_file(&mut self, view: u64, file: String, cx: &mut Context<Self>) {
        let there = |own: &mut Self, view, coming: Incoming, cx: &mut Context<Self>| {
            static LAST: AtomicU32 = AtomicU32::new(0);
            let place = opened().map(|folder| folder.join(LAST.fetch_add(1, Ordering::Relaxed).to_string()));
            // Its name comes from another computer
            let name = Path::new(&coming.info.name).file_name().map(|name| name.to_os_string()).unwrap_or_else(|| "file".into());
            match place.and_then(|place| fs::create_dir_all(&place).map(|()| place.join(name))) {
                Ok(path) => own.write(view, coming, path, After::Open, cx),
                Err(why) => {
                    own.toast(own.say("files.notOpened"), why.to_string(), ToastVariant::Danger, cx);
                    own.saved(view);
                }
            }
        };
        self.fetch(view, file, there, cx);
    }

    fn fetch(&mut self, view: u64, file: String, then: impl FnOnce(&mut Self, u64, Incoming, &mut Context<Self>) + 'static, cx: &mut Context<Self>) {
        let lang = self.lang.clone();
        let Some(runtime) = self.runtime.clone() else { return };
        let Some(open) = self.view_mut(view) else { return };
        open.saving += 1;
        let coming = runtime.spawn(open.files.get(file, &lang));
        cx.spawn(async move |shell, cx| {
            let coming = coming.await.unwrap_or_else(|error| Err(error.to_string()));
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| match coming {
                Ok(coming) => then(shell, view, coming, cx),
                Err(why) => {
                    shell.toast(shell.say("files.notSaved"), why, ToastVariant::Danger, cx);
                    shell.saved(view);
                }
            });
        })
        .detach();
    }

    fn ask_where(&mut self, view: u64, coming: Incoming, cx: &mut Context<Self>) {
        let folder = dirs::download_dir().or_else(dirs::home_dir).unwrap_or_default();
        let path = cx.prompt_for_new_path(&folder, Some(&coming.info.name));
        cx.spawn(async move |shell, cx| {
            let path = path.await;
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| match path {
                Ok(Ok(Some(path))) => shell.write(view, coming, path, After::Say, cx),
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
    fn write(&mut self, view: u64, coming: Incoming, path: PathBuf, after: After, cx: &mut Context<Self>) {
        let Some(runtime) = self.runtime.clone() else { return };
        let (name, total) = (named(&path).unwrap_or_default(), coming.info.size);
        let (tell, mut got) = watch::channel(0);
        let writing = runtime.spawn(coming.save(path.clone(), tell));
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
                let how = if after == After::Open { how.and_then(|()| only_read(&path).map_err(|why| why.to_string())) } else { how };
                let (title, why, variant) = match how {
                    Ok(()) if after == After::Open => {
                        cx.open_with_system(&path);
                        return shell.dismiss_later(id, cx);
                    }
                    Err(why) if after == After::Open => ("files.notOpened", why, ToastVariant::Danger),
                    Ok(()) => ("files.saved", String::new(), ToastVariant::Success),
                    Err(why) => ("files.savingFailed", why, ToastVariant::Danger),
                };
                let title = shell.say_of(title, &[("name", &name)]);
                shell.toast(title, why, variant, cx);
                shell.dismiss_later(id, cx);
            });
        });
        self.change_toast(id, |toast| toast.work = Some((view, work)), cx);
    }

    /// A notice's own work ends with it, so what's still at it has it go after this.
    fn dismiss_later(&self, id: usize, cx: &mut Context<Self>) {
        cx.spawn(async move |shell, cx| shell.update(cx, |shell, cx| shell.dismiss(id, cx))).detach();
    }
}

#[cfg(test)]
mod tests {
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
