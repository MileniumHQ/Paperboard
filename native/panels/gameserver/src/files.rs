//! The page with a server's files: it goes through its folders, and changes what's there.
use folders::{Brought, Taken, crumbs, split};
use paper::{
    everywhere::{key, place_of},
    *,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    GameServer,
    window::{Act, Computer, Dialog, Page, Then, Window, find, icon, row},
    words::{Filing, Server, Status, Stuff, To},
};

/// What a server's folders, files, and zips of them are fetched by: `<what>/<server>/<path>`.
pub const LIST: &str = "files";
pub const FILE: &str = "file";
pub const ZIP: &str = "zip";

/// Where someone is in a server's files.
#[derive(Default)]
pub struct Browsing {
    folder: String,
    /// The paths of what's chosen for them.
    chosen: Vec<String>,
    renaming: bool,
    sort: FileSort,
}

impl Browsing {
    fn go(&mut self, folder: String, chosen: Vec<String>) {
        (self.folder, self.chosen, self.renaming) = (folder, chosen, false);
    }
}

/// What's done there. It's about the files that the value names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum FilesAct {
    /// To the folder that's the value.
    Go,
    Up,
    Open,
    Sort,
    /// Gives one a field for its name, which is the value then.
    Rename,
    Name,
    Make,
    /// What was let go on a folder is the value.
    Put,
    /// What was picked is.
    Upload,
    Download,
    /// Asks first.
    Delete,
    Save,
    /// What to do about names that are taken.
    Answer(Taken),
}

/// What comes after something was done.
pub enum After {
    /// This folder is new, and gets a name.
    Made,
    Renamed,
    /// `offer` isn't needed anymore, unless it's asked what to do about names that are taken.
    Brought {
        offer: Option<String>,
        server: String,
        filing: Filing,
    },
    Saved {
        offer: String,
        server: String,
    },
}

impl After {
    /// What was offered for it.
    pub fn offer(self) -> Option<String> {
        match self {
            Self::Made | Self::Renamed => None,
            Self::Brought { offer, .. } => offer,
            Self::Saved { offer, .. } => Some(offer),
        }
    }
}

/// The key of the words for when this can't be done.
pub fn failed(filing: &Filing) -> &'static str {
    match filing {
        Filing::Make { .. } => "errors.files.make",
        Filing::Rename { .. } => "errors.files.rename",
        Filing::Delete(_) => "errors.files.delete",
        Filing::Save { .. } => "errors.files.save",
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
        let away = self.away(computer);
        if away.is_some() {
            let head = PaperPageHeader { icon: "folder".into(), title: self.say("files.title"), ..Default::default() };
            return PaperPage { key: "files".into(), children: [Node::from(head)].into_iter().chain(away).collect(), ..Default::default() }.into();
        }
        let act = |act| Action::new(Act::Files(act));
        let Browsing { folder, chosen, renaming, sort } = &self.files;
        let list = key(&computer.info.id, &format!("{LIST}/{}", server.id));
        let way = PaperBreadcrumbs {
            key: "way".into(),
            label: self.say("files.path"),
            items: crumbs(server.name.clone(), folder),
            on_navigate: act(FilesAct::Go),
            on_put: act(FilesAct::Put),
            list: list.clone(),
        };
        let new = PaperButton {
            key: "new folder".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.say("files.newFolder"),
            on_click: act(FilesAct::Make),
            children: nodes![icon("create_new_folder")],
            ..Default::default()
        };
        let upload = |key: &str, size| PaperButton {
            key: key.into(),
            size,
            variant: PaperButtonVariant::Primary,
            picks: Some(FileKind::File),
            on_click: act(FilesAct::Upload),
            children: nodes![icon("upload"), self.say("files.upload")],
            ..Default::default()
        };
        let way = PaperFlex { grow: true, ..row(PaperSpacing::Half, nodes![way]) };
        let bar = row(PaperSpacing::Half, nodes![way, new, upload("upload", ControlSize::Small)]);
        let item = |symbol: &str, words: &str, keys: &str, does| PaperContextMenuItem {
            icon: symbol.into(),
            keybind: keys.into(),
            on_click: act(does),
            children: self.say(words),
            ..Default::default()
        };
        let delete = || PaperContextMenuItem { danger: true, ..item("delete", "files.delete", "Delete", FilesAct::Delete) };
        let one = |symbol, download| {
            nodes![
                item(symbol, "common.open", "Enter", FilesAct::Open),
                item("edit", "common.rename", "F2", FilesAct::Rename),
                item("download", download, "", FilesAct::Download),
                PaperSeparator::default(),
                delete()
            ]
        };
        let view = PaperFileView {
            key: format!("files {id}"),
            label: folder.rsplit('/').next().filter(|name| !name.is_empty()).unwrap_or(&server.name).into(),
            sources: vec![key(&computer.info.id, &format!("{FILE}/{}", server.id))],
            lists: vec![list],
            folder: folder.clone(),
            mode: FileViewMode::List,
            sort: *sort,
            chosen: chosen.clone(),
            renaming: *renaming,
            on_sort: act(FilesAct::Sort),
            on_open: act(FilesAct::Open),
            on_rename: act(FilesAct::Name),
            on_save: act(FilesAct::Save),
            on_delete: act(FilesAct::Delete),
            on_up: if folder.is_empty() { Action::default() } else { act(FilesAct::Up) },
            on_put: act(FilesAct::Put),
            file_menu: one("visibility", "common.download"),
            folder_menu: one("folder_open", "files.downloadZip"),
            several_menu: nodes![item("download", "files.downloadZip", "", FilesAct::Download), PaperSeparator::default(), delete()],
            space_menu: nodes![
                item("create_new_folder", "files.newFolder", "Mod+Shift+N", FilesAct::Make),
                PaperContextMenuItem { picks: Some(FileKind::File), ..item("upload", "files.uploadFiles", "", FilesAct::Upload) },
                PaperContextMenuItem { picks: Some(FileKind::Folder), ..item("drive_folder_upload", "files.uploadFolder", "", FilesAct::Upload) }
            ],
            file_tools: nodes![PaperButton {
                key: "download".into(),
                size: ControlSize::Small,
                on_click: act(FilesAct::Download),
                children: nodes![icon("download"), self.say("common.download")],
                ..Default::default()
            }],
            empty: nodes![PaperEmptyState {
                icon: "folder_open".into(),
                title: self.say("files.empty"),
                description: self.say("files.emptyNote"),
                children: nodes![upload("upload here", ControlSize::Medium)],
            }],
            ..Default::default()
        };
        let mut children = nodes![PaperFlex { key: "bar".into(), padding: PaperSpacing::Half, children: nodes![bar], ..Default::default() }, view];
        children.extend(
            self.backing(id, server, false)
                .map(|card| PaperFlex { key: "going".into(), padding: PaperSpacing::Half, children: vec![card], ..Default::default() }.into()),
        );
        PaperFlex { key: "files".into(), grow: true, children, ..Default::default() }.into()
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
        let (server, own) = (server.clone(), &mut window.files);
        let folder = own.folder.clone();
        let paths = |value| files(value).into_iter().map(|file| file.path).collect::<Vec<_>>();
        let (filing, after) = match act {
            FilesAct::Go | FilesAct::Up => {
                let to: String = if act == FilesAct::Up { split(&folder).0.into() } else { read(value) };
                // Where someone comes from is chosen there
                let rest = folder.strip_prefix(&to).map(|rest| rest.trim_start_matches('/')).and_then(|rest| rest.split('/').next());
                let from = rest.filter(|name| !name.is_empty()).map(|name| folders::join(&to, name));
                return own.go(to, from.into_iter().collect());
            }
            FilesAct::Open => {
                if let Some(file) = files(value).into_iter().next().filter(|file| file.kind == FileKind::Folder) {
                    own.go(file.path, Vec::new());
                }
                return;
            }
            FilesAct::Sort => return own.sort = read(value),
            FilesAct::Rename => return (own.chosen, own.renaming) = (paths(value), true),
            FilesAct::Download => {
                let files = files(value);
                let (computer, id) = place_of(&server);
                let file = match files.as_slice() {
                    [] => return,
                    [file] if file.kind == FileKind::File => format!("{FILE}/{id}/{}", file.path),
                    files => format!("{ZIP}/{id}/{}", json!(files.iter().map(|file| &file.path).collect::<Vec<_>>())),
                };
                return self.panel.say(view, &ViewMessage::Save { file: key(computer, &file) });
            }
            FilesAct::Delete => {
                let paths = paths(value);
                if !paths.is_empty() {
                    window.dialog = Some(Dialog::DeleteFiles { server, paths });
                }
                return;
            }
            FilesAct::Name => {
                let FileNamed { file, name } = read(value);
                (Filing::Rename { path: file.path, name }, After::Renamed)
            }
            FilesAct::Make => (Filing::Make { folder, name: window.say("files.newFolder") }, After::Made),
            FilesAct::Put | FilesAct::Upload => {
                let put: FilesPut = if act == FilesAct::Put { read(value) } else { FilesPut { folder, offered: Some(read(value)), ..Default::default() } };
                let mut all = Vec::new();
                if let Some(what) = put.offered {
                    let computer = self.all.computers()[0].info.id.clone();
                    all.push((Some(what.offer.clone()), Stuff::Offered { computer, view, what }));
                }
                if !put.files.is_empty() {
                    all.push((None, Stuff::Own { paths: put.files.into_iter().map(|file| file.path).collect(), keep: put.copy }));
                }
                for (offer, what) in all {
                    self.bring(view, &server, Filing::Bring { folder: put.folder.clone(), what, taken: None }, offer);
                }
                return;
            }
            FilesAct::Save => {
                let FileSaved { file, offered: what } = read(value);
                let (offer, computer) = (what.offer.clone(), self.all.computers()[0].info.id.clone());
                (Filing::Save { path: file.path, computer, view, what }, After::Saved { offer, server: server.clone() })
            }
            FilesAct::Answer(answer) => {
                let Some(Dialog::TakenFiles { server, filing, offer, .. }) = window.dialog.take() else { return };
                let Filing::Bring { folder, what, .. } = filing else { return };
                return self.bring(view, &server, Filing::Bring { folder, what, taken: Some(answer) }, offer);
            }
        };
        self.change(view, &server, failed(&filing), To::Files(filing), Then::Files(after));
    }

    fn bring(&mut self, view: u64, server: &str, filing: Filing, offer: Option<String>) {
        let after = After::Brought { offer, server: server.into(), filing: filing.clone() };
        self.change(view, server, failed(&filing), To::Files(filing), Then::Files(after));
    }

    pub fn filed(&mut self, view: u64, after: After, said: &Value) {
        let window = self.windows.get_mut(&view);
        match (after, window) {
            (After::Made, Some(window)) => (window.files.chosen, window.files.renaming) = (vec![read(said.clone())], true),
            (After::Renamed, Some(window)) => (window.files.chosen, window.files.renaming) = (vec![read(said.clone())], false),
            (After::Brought { offer, server, filing }, window) => match (serde_json::from_value(said.clone()), window) {
                (Ok(Brought::Taken(names)), Some(window)) => window.dialog = Some(Dialog::TakenFiles { server, filing, names, offer }),
                (went, window) => {
                    if let (Ok(Brought::Here { paths, .. }), Some(window), Filing::Bring { folder, .. }) = (went, window, filing)
                        && window.files.folder == folder
                    {
                        (window.files.chosen, window.files.renaming) = (paths, false);
                    }
                    self.let_go(view, offer, false);
                }
            },
            (After::Saved { offer, server }, window) => {
                let runs = find(self.all.computers(), &server).is_some_and(|(_, own)| own.live.status != Status::Offline);
                let toast = window.filter(|_| runs).map(|window| ViewMessage::Toast {
                    title: window.say("files.saved"),
                    message: window.say("files.savedRunning"),
                    variant: ToastVariant::Success,
                });
                self.let_go(view, Some(offer), false);
                toast.into_iter().for_each(|toast| self.panel.say(view, &toast));
            }
            (After::Made | After::Renamed, None) => {}
        }
    }

    /// The window doesn't have to keep what it offered anymore. When it was `undone`, nothing came of it.
    pub fn let_go(&self, view: u64, offer: Option<String>, undone: bool) {
        if let Some(offer) = offer {
            self.panel.say(view, &ViewMessage::Taken { offer, undone });
        }
    }
}
