//! The page with a server's files: a tree of them, and the one that's open, which is written in there.
use folders::{Brought, Taken, split};
use paper::{
    everywhere::{key, place_of},
    *,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    GameServer,
    window::{Act, Computer, Dialog, Page, Then, Window, icon},
    words::{Filing, Server, Status, Stuff, To},
};

/// What a server's folders, files, and zips of them are fetched by: `<what>/<server>/<path>`.
pub const LIST: &str = "files";
pub const FILE: &str = "file";
pub const ZIP: &str = "zip";

/// What's done there. It's about the files that the value names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum FilesAct {
    // These ask for a name first
    Rename,
    Make,
    /// Has the name that was asked for.
    Name,
    /// What was picked for a folder, or let go on it, is the value.
    Put,
    Download,
    /// Asks first.
    Delete,
    Save,
    /// What to do about names that are taken.
    Answer(Taken),
}

/// What gets a name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Named {
    /// This one, which has another name.
    File(String),
    /// A new folder in this one.
    New(String),
}

/// What comes after something was done.
pub enum After {
    /// `offer` isn't needed anymore, unless it's asked what to do about names that are taken.
    Brought {
        offer: Option<String>,
        server: String,
        filing: Filing,
    },
    Saved {
        offer: String,
    },
}

impl After {
    /// What was offered for it.
    pub fn offer(self) -> Option<String> {
        match self {
            Self::Brought { offer, .. } => offer,
            Self::Saved { offer } => Some(offer),
        }
    }
}

/// The key of the words for when this can't be done.
pub fn failed(filing: &Filing) -> &'static str {
    match filing {
        Filing::Make { .. } => "errors.files.make",
        Filing::Rename { .. } => "errors.files.rename",
        Filing::Delete(_) => "errors.files.delete",
        // Why is said beside the text, or to whoever asked by a block
        Filing::Save { .. } | Filing::Write { .. } => "",
        Filing::Bring { what: Stuff::Offered { .. }, .. } => "errors.files.upload",
        Filing::Bring { what: Stuff::Own { keep: true, .. }, .. } => "errors.files.copy",
        Filing::Bring { .. } => "errors.files.move",
    }
}

fn read<T: DeserializeOwned + Default>(value: Value) -> T {
    serde_json::from_value(value).unwrap_or_else(|error| {
        eprintln!("not what's sent with that: {error}");
        T::default()
    })
}

/// A view says one file, or all that are chosen.
fn files(value: Value) -> Vec<FileRef> {
    if value.is_array() { read(value) } else { vec![read(value)] }
}

impl Window {
    pub fn files_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let note = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: self.say("files.note"), ..Default::default() };
        let mut children = nodes![PaperPageHeader { icon: "folder".into(), title: self.say("files.title"), children: nodes![note], ..Default::default() }];
        if let Some(away) = self.away(computer) {
            children.push(away);
            return PaperPage { key: "files".into(), children, ..Default::default() }.into();
        }
        children.extend(self.backing(id, server, false));
        let act = |act| Action::new(Act::Files(act));
        let item = |symbol: &str, words: &str, does| PaperContextMenuItem {
            icon: symbol.into(),
            on_click: act(does),
            children: self.say(words),
            ..Default::default()
        };
        let own = |download| {
            nodes![
                item("edit", "common.rename", FilesAct::Rename),
                item("download", download, FilesAct::Download),
                PaperSeparator::default(),
                PaperContextMenuItem { danger: true, ..item("delete", "files.delete", FilesAct::Delete) },
            ]
        };
        let inside = || {
            nodes![
                item("create_new_folder", "files.newFolder", FilesAct::Make),
                PaperContextMenuItem { picks: Some(FileKind::File), ..item("upload", "files.uploadFiles", FilesAct::Put) },
                PaperContextMenuItem { picks: Some(FileKind::Folder), ..item("drive_folder_upload", "files.uploadFolder", FilesAct::Put) },
            ]
        };
        let tool = |key: &str, symbol: &str, picks, does| PaperButton {
            key: key.into(),
            size: ControlSize::Tiny,
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.say(&format!("files.{key}")),
            picks,
            on_click: act(does),
            children: nodes![icon(symbol)],
            ..Default::default()
        };
        let saved = if server.live.status == Status::Offline { "files.saved" } else { "files.savedRunning" };
        children.extend(nodes![PaperFileBrowser {
            key: format!("files {id}"),
            root_label: self.say("files.root"),
            list: key(&computer.info.id, &format!("{LIST}/{}", server.id)),
            source: key(&computer.info.id, &format!("{FILE}/{}", server.id)),
            on_save: act(FilesAct::Save),
            on_put: act(FilesAct::Put),
            tools: nodes![tool("newFolder", "create_new_folder", None, FilesAct::Make), tool("upload", "upload", Some(FileKind::File), FilesAct::Put),],
            saved: self.say(saved),
            file_menu: own("common.download"),
            folder_menu: inside().into_iter().chain(nodes![PaperSeparator::default()]).chain(own("files.downloadZip")).collect(),
            space_menu: inside(),
        }]);
        PaperPage { key: "files".into(), fill: PageFill::Always, children, ..Default::default() }.into()
    }

    /// Asks for the name of a file, or of a new folder.
    pub fn name_file_dialog(&self, named: &Named, name: &str) -> (String, Node, &'static str) {
        let act = Action::new(Act::Files(FilesAct::Name));
        let input = PaperInput {
            key: "name".into(),
            label: self.say("files.name"),
            value: name.into(),
            full_width: true,
            auto_focus: true,
            on_input: Action::new(Act::Typed),
            on_submit: act,
            ..Default::default()
        };
        let (title, does) = match named {
            Named::File(path) => (crate::WORDS.get(&self.lang, "files.renameTitle", &[("name", &split(path).1)]), "common.rename"),
            Named::New(folder) if folder.is_empty() => (self.say("files.newFolder"), "worlds.create"),
            Named::New(folder) => (crate::WORDS.get(&self.lang, "files.newFolderIn", &[("name", &split(folder).1)]), "worlds.create"),
        };
        (title, input.into(), does)
    }

    /// What the dialog says before these are deleted.
    pub fn delete_files_dialog(&self, server: &Server, paths: &[String]) -> (String, Vec<String>) {
        let title = crate::WORDS.get(&self.lang, "files.deleteTitle", &[("what", &folders::what(&self.lang, paths))]);
        let body = [Some("files.deleteBody"), (server.live.status != Status::Offline).then_some("files.deleteRunning")];
        (title, body.into_iter().flatten().map(|words| self.say(words)).collect())
    }
}

impl GameServer {
    pub fn on_files(&mut self, view: u64, act: FilesAct, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        let Page::Server(server) = &window.page else { return };
        let server = server.clone();
        let here = |own: &Self| own.all.computers()[0].info.id.clone();
        match act {
            FilesAct::Rename | FilesAct::Make => {
                let path = files(value).into_iter().next().map(|file| file.path).unwrap_or_default();
                let (named, name) = match act {
                    FilesAct::Rename => (Named::File(path.clone()), split(&path).1.into()),
                    _ => (Named::New(path), window.say("files.newFolder")),
                };
                window.dialog = Some(Dialog::NameFile { server, named, name });
            }
            FilesAct::Name => {
                let Some(Dialog::NameFile { server, named, name }) = &window.dialog else { return };
                let (server, name) = (server.clone(), name.clone());
                let filing = match named.clone() {
                    Named::File(path) => Filing::Rename { path, name },
                    Named::New(folder) => Filing::Make { folder, name },
                };
                self.change(view, &server, failed(&filing), To::Files(filing), Then::CloseDialog);
            }
            FilesAct::Download => {
                let files = files(value);
                let (computer, id) = place_of(&server);
                let file = match files.as_slice() {
                    [] => return,
                    [file] if file.kind == FileKind::File => format!("{FILE}/{id}/{}", file.path),
                    files => format!("{ZIP}/{id}/{}", json!(files.iter().map(|file| &file.path).collect::<Vec<_>>())),
                };
                self.panel.say(view, &ViewMessage::Save { file: key(computer, &file) });
            }
            FilesAct::Delete => {
                let paths: Vec<_> = files(value).into_iter().map(|file| file.path).collect();
                if !paths.is_empty() {
                    window.dialog = Some(Dialog::DeleteFiles { server, paths });
                }
            }
            FilesAct::Put => {
                let FilesPut { folder, offered, files, copy } = read(value);
                let (what, offer) = match offered {
                    Some(what) => {
                        let offer = what.offer.clone();
                        (Stuff::Offered { computer: here(self), view, what }, Some(offer))
                    }
                    None => (Stuff::Own { paths: files.into_iter().map(|file| file.path).collect(), keep: copy }, None),
                };
                self.bring(view, &server, Filing::Bring { folder, what, taken: None }, offer);
            }
            FilesAct::Save => {
                let FileSaved { file, offered: what } = read(value);
                let (offer, computer) = (what.offer.clone(), here(self));
                let filing = Filing::Save { path: file.path, computer, view, what };
                self.change(view, &server, failed(&filing), To::Files(filing), Then::Files(After::Saved { offer }));
            }
            FilesAct::Answer(answer) => {
                let Some(Dialog::TakenFiles { server, mut filing, offer, .. }) = window.dialog.take() else { return };
                if let Filing::Bring { taken, .. } = &mut filing {
                    *taken = Some(answer);
                }
                self.bring(view, &server, filing, offer);
            }
        }
    }

    fn bring(&mut self, view: u64, server: &str, filing: Filing, offer: Option<String>) {
        let after = After::Brought { offer, server: server.into(), filing: filing.clone() };
        self.change(view, server, failed(&filing), To::Files(filing), Then::Files(after));
    }

    pub fn filed(&mut self, view: u64, after: After, said: &Value) {
        match (after, self.windows.get_mut(&view), serde_json::from_value(said.clone())) {
            (After::Brought { offer, server, filing }, Some(window), Ok(Brought::Taken(names))) => {
                window.dialog = Some(Dialog::TakenFiles { server, filing, names, offer });
            }
            (after, ..) => self.let_go(view, after.offer(), None),
        }
    }

    /// The window doesn't have to keep what it offered anymore. When nothing came of it, `undone` is why, or empty if
    /// that was said.
    pub fn let_go(&self, view: u64, offer: Option<String>, undone: Option<String>) {
        if let Some(offer) = offer {
            self.panel.say(view, &ViewMessage::Taken { offer, undone: undone.is_some(), why: undone.unwrap_or_default() });
        }
    }
}
