//! Where backups can be kept: what's there, how much more fits, and adding services online.
use std::collections::HashMap;

use paper::{backups::NoBackup, lang::size, panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{sync::mpsc, task::JoinHandle};

use crate::{Page, Window, icon};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    Add,
    /// A service of `Panel::backup_services`, or `BUCKET`.
    Choose,
    Typed(Field),
    AddBucket,
    SignIn(String),
    Remove(String),
    RemoveNow,
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Field {
    Address,
    Bucket,
    Folder,
    KeyId,
    Secret,
    Region,
    Name,
}

/// One that everybody has a different provider of.
const BUCKET: &str = "s3";
/// The longest name for a place, as v0.5 has it.
const NAME: usize = 60;

#[derive(Default)]
pub enum Dialog {
    #[default]
    None,
    Choose,
    /// Someone signs in, in their browser. With the address once it's known.
    Waiting {
        name: String,
        address: String,
        _work: Work,
    },
    Bucket {
        form: Form,
        work: Option<Work>,
    },
    Remove {
        id: String,
        name: String,
        work: Option<Work>,
    },
}

#[derive(Default)]
pub struct Form {
    address: String,
    bucket: String,
    folder: String,
    key_id: String,
    secret: String,
    region: String,
    name: String,
}

impl Form {
    fn field(&mut self, field: Field) -> &mut String {
        match field {
            Field::Address => &mut self.address,
            Field::Bucket => &mut self.bucket,
            Field::Folder => &mut self.folder,
            Field::KeyId => &mut self.key_id,
            Field::Secret => &mut self.secret,
            Field::Region => &mut self.region,
            Field::Name => &mut self.name,
        }
    }

    fn is_whole(&self) -> bool {
        [&self.address, &self.bucket, &self.key_id, &self.secret].iter().all(|text| !text.trim().is_empty()) && !self.is_long()
    }

    fn is_long(&self) -> bool {
        self.name.trim().encode_utf16().count() > NAME
    }

    fn place(&self) -> NewPlace {
        let text = |text: &str| text.trim().to_string();
        NewPlace::Bucket {
            address: text(&self.address),
            bucket: text(&self.bucket),
            folder: text(&self.folder),
            region: text(&self.region),
            key_id: text(&self.key_id),
            secret: text(&self.secret),
            name: text(&self.name),
        }
    }
}

/// Something that goes on until it's done, or nobody waits for it anymore.
pub struct Work(JoinHandle<()>);

impl Drop for Work {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// What came of something that was asked.
pub enum News {
    Room(String, Result<(u64, Option<u64>), NoBackup>),
    /// For the window that signs in.
    Browse(u64, String),
    Added(u64, Result<(), NoBackup>),
    Removed(u64, Result<(), NoBackup>),
}

/// What's known of the places, which is the same in every window.
pub struct Places {
    rooms: HashMap<String, Result<(u64, Option<u64>), NoBackup>>,
    asking: Vec<Work>,
    /// Those that were there when that was asked. `None` while no window shows any.
    seen: Option<Vec<BackupPlace>>,
    /// The pictures of services, by what those are called.
    logos: HashMap<&'static str, String>,
    news: mpsc::UnboundedSender<News>,
}

fn name_of(service: &str) -> &'static str {
    match service {
        "gdrive" => "Google Drive",
        "dropbox" => "Dropbox",
        _ => "",
    }
}

impl Places {
    pub fn new(panel: &mut Panel, news: mpsc::UnboundedSender<News>) -> Self {
        let logos =
            [("gdrive", panel.picture(&include_bytes!("../art/google-drive.png")[..])), ("dropbox", panel.picture(&include_bytes!("../art/dropbox.png")[..]))];
        Self { rooms: HashMap::new(), asking: Vec::new(), seen: None, logos: logos.into(), news }
    }

    /// Looks how much there is at each, once a window shows them and whenever they change. What was known
    /// stays until there's something newer.
    pub fn settle(&mut self, panel: &Panel, windows: &HashMap<u64, Window>) {
        let shown = windows.values().find(|window| window.page == Page::Backups);
        if shown.is_none() || self.seen.as_deref() != Some(panel.backup_places()) {
            self.asking.clear();
            self.seen = shown.map(|window| {
                self.look(panel, &window.lang);
                panel.backup_places().to_vec()
            });
        }
    }

    fn look(&mut self, panel: &Panel, lang: &str) {
        self.rooms.retain(|id, _| panel.backup_places().iter().any(|place| place.id == *id && place.here));
        for place in panel.backup_places().iter().filter(|place| place.here) {
            let (backups, id, lang, news) = (panel.backups(), place.id.clone(), lang.to_string(), self.news.clone());
            self.asking.push(Work(tokio::spawn(async move {
                let room = backups.room(id.clone(), &lang).await;
                // quiet: fails only when the panel itself is ending
                let _ = news.send(News::Room(id, room));
            })));
        }
    }

    fn add(&self, panel: &Panel, view: u64, lang: &str, place: NewPlace) -> Work {
        let (backups, lang, news) = (panel.backups(), lang.to_string(), self.news.clone());
        Work(tokio::spawn(async move {
            // quiet: these fail only when the panel itself is ending
            let went = backups.add(place, &lang, |address| drop(news.send(News::Browse(view, address)))).await;
            let _ = news.send(News::Added(view, went));
        }))
    }

    fn sign_in(&self, panel: &Panel, view: u64, lang: &str, name: String, place: NewPlace) -> Dialog {
        Dialog::Waiting { _work: self.add(panel, view, lang, place), name, address: String::new() }
    }

    pub fn act(&mut self, panel: &Panel, view: u64, window: &mut Window, act: Act, value: &Value) {
        let lang = window.lang.clone();
        let typed = value.as_str().unwrap_or_default();
        let known = |id: &str| panel.backup_places().iter().find(|place| place.id == id);
        match (act, &mut window.places) {
            (Act::Add, dialog) => *dialog = Dialog::Choose,
            (Act::Choose, dialog @ Dialog::Choose) if typed == BUCKET => *dialog = Dialog::Bucket { form: Form::default(), work: None },
            (Act::Choose, dialog @ Dialog::Choose) if panel.backup_services().iter().any(|own| own == typed) => {
                *dialog = self.sign_in(panel, view, &lang, name_of(typed).into(), NewPlace::Service { service: typed.into() });
            }
            (Act::Typed(field), Dialog::Bucket { form, .. }) => *form.field(field) = typed.into(),
            (Act::AddBucket, Dialog::Bucket { form, work: work @ None }) if form.is_whole() => {
                *work = Some(self.add(panel, view, &lang, form.place()));
            }
            (Act::SignIn(id), dialog) => {
                if let Some(place) = known(&id) {
                    *dialog = self.sign_in(panel, view, &lang, place.name.clone(), NewPlace::Again { place: id });
                }
            }
            (Act::Remove(id), dialog) => {
                if let Some(place) = known(&id) {
                    *dialog = Dialog::Remove { name: place.name.clone(), id, work: None };
                }
            }
            (Act::RemoveNow, Dialog::Remove { id, work: work @ None, .. }) => {
                let (backups, id, news) = (panel.backups(), id.clone(), self.news.clone());
                *work = Some(Work(tokio::spawn(async move {
                    let went = backups.forget(id, &lang).await;
                    // quiet: fails only when the panel itself is ending
                    let _ = news.send(News::Removed(view, went));
                })));
            }
            (Act::Close, dialog) => *dialog = Dialog::None,
            // From a dialog that has closed since
            _ => {}
        }
    }

    pub fn on_news(&mut self, panel: &Panel, windows: &mut HashMap<u64, Window>, news: News) {
        let (view, done, failed, went) = match news {
            News::Room(id, room) => {
                self.rooms.insert(id, room);
                return;
            }
            News::Browse(view, new) => {
                if let Some(Window { places: Dialog::Waiting { address, .. }, .. }) = windows.get_mut(&view) {
                    address.clone_from(&new);
                    panel.say(view, &ViewMessage::Browse { address: new });
                }
                return;
            }
            News::Added(view, went) => (view, Some("places.added"), "places.notAdded", went),
            News::Removed(view, went) => (view, None, "places.notRemoved", went),
        };
        let Some(window) = windows.get_mut(&view) else { return };
        match went {
            Ok(()) => {
                if let Some(done) = done {
                    window.toast(panel, view, ToastVariant::Success, done, String::new());
                }
                window.places = Dialog::None;
            }
            Err(NoBackup { why, .. }) => {
                window.toast(panel, view, ToastVariant::Danger, failed, why);
                // What was typed is worth another try
                match &mut window.places {
                    Dialog::Bucket { work, .. } | Dialog::Remove { work, .. } => *work = None,
                    dialog => *dialog = Dialog::None,
                }
            }
        }
    }

    pub fn draw(&self, panel: &Panel, window: &Window) -> Vec<Node> {
        let add = PaperButton {
            key: "add".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Primary,
            on_click: Action::new(crate::Act::Places(Act::Add)),
            children: nodes![icon("add"), window.say("places.add")],
            ..Default::default()
        };
        let header = PaperSectionHeader { title: window.say("places.title"), children: nodes![add], ..Default::default() };
        let rows = panel.backup_places().iter().map(|place| self.row(window, place));
        let list = PaperList { key: "places".into(), standalone: true, full_width: true, children: rows.collect(), ..Default::default() };
        let page = PaperPage { key: "places page".into(), children: nodes![header, list], ..Default::default() };
        [page.into()].into_iter().chain(self.dialog(panel, window)).collect()
    }

    fn front(&self, service: &str) -> Vec<Node> {
        self.logos.get(service).map(|src| PaperIcon { src: src.clone(), ..Default::default() }.into()).into_iter().collect()
    }

    fn row(&self, window: &Window, place: &BackupPlace) -> Node {
        let (status, state) = match (self.rooms.get(&place.id), place.kind) {
            (_, BackupPlaceKind::Disk) if !place.here => (None, window.say("places.unplugged")),
            (_, BackupPlaceKind::Service) if !place.here => (Some(PaperRole::Warning), window.say("places.notGiven")),
            _ if !place.here => (Some(PaperRole::Danger), window.say("state.unavailable")),
            (None, _) => (None, window.say("places.checking")),
            (Some(Err(no)), _) => (Some(PaperRole::Danger), no.why.clone()),
            (Some(Ok((used, free))), _) => {
                let sized = |key: &str, bytes: u64| window.say_with(key, &[("size", &size(&window.lang, bytes))]);
                let used = if *used == 0 { window.say("places.empty") } else { sized("places.used", *used) };
                (None, [Some(used), free.map(|free| sized("places.free", free))].into_iter().flatten().collect::<Vec<_>>().join(" · "))
            }
        };
        let is_own = place.kind == BackupPlaceKind::Own;
        let first = if is_own { window.say("state.this") } else { place.at.clone() };
        let tool = |key: &str, symbol: &str, act| {
            Node::from(PaperButton {
                key: format!("{key} {}", place.id),
                size: ControlSize::Tiny,
                icon: true,
                title: window.say(key),
                on_click: Action::new(crate::Act::Places(act)),
                children: nodes![icon(symbol)],
                ..Default::default()
            })
        };
        let mut actions = Vec::new();
        let works = place.here && !matches!(self.rooms.get(&place.id), Some(Err(_)));
        if !works && self.logos.contains_key(&place.service[..]) {
            actions.push(tool("places.signIn", "login", Act::SignIn(place.id.clone())));
        }
        // Computers are in Settings' other list. A disk nothing was kept on isn't a place of anyone's yet
        if place.kind == BackupPlaceKind::Service || place.kind == BackupPlaceKind::Disk && place.id.starts_with("d-") {
            actions.push(tool("remove", "delete", Act::Remove(place.id.clone())));
        }
        PaperListItem {
            value: place.id.clone(),
            icon: place.icon.clone(),
            front: self.front(&place.service),
            children: place.name.clone(),
            description: [first, state].into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" · "),
            status,
            actions,
            ..Default::default()
        }
        .into()
    }

    fn dialog(&self, panel: &Panel, window: &Window) -> Option<Node> {
        let act = |act| Action::new(crate::Act::Places(act));
        let button = |variant, key: &str, act| PaperButton { variant, on_click: act, children: nodes![window.say(key)], ..Default::default() };
        let cancel = || Node::from(button(PaperButtonVariant::Text, "cancel", act(Act::Close)));
        let words = |children: String| PaperText { children, ..Default::default() };
        let (title, children, footer) = match &window.places {
            Dialog::None => return None,
            Dialog::Choose => {
                let services = panel.backup_services().iter().map(|service| PaperListItem {
                    value: service.clone(),
                    front: self.front(service),
                    children: name_of(service).into(),
                    ..Default::default()
                });
                let bucket = PaperListItem {
                    value: BUCKET.into(),
                    icon: "cloud".into(),
                    children: window.say("places.bucket"),
                    description: window.say("places.bucketNote"),
                    ..Default::default()
                };
                let list = PaperList {
                    key: "services".into(),
                    standalone: true,
                    full_width: true,
                    on_value_change: act(Act::Choose),
                    children: services.chain([bucket]).map(Node::from).collect(),
                    ..Default::default()
                };
                (window.say("places.add"), nodes![list, words(window.say("places.disks"))], vec![cancel()])
            }
            Dialog::Waiting { name, address, .. } => {
                let mut children = nodes![
                    words(window.say_with("places.signInHint", &[("name", name)])),
                    PaperLoader { loader_status: LoaderStatus::Indeterminate, label: window.say("places.waiting"), ..Default::default() },
                ];
                if !address.is_empty() {
                    children.extend(nodes![PaperLink { href: address.clone(), children: window.say("places.openAgain"), ..Default::default() }]);
                }
                (window.say_with("places.signInTo", &[("name", name)]), children, vec![cancel()])
            }
            Dialog::Bucket { form, work } => {
                let field = |field: Field, key: &str, value: &str| PaperInput {
                    key: key.into(),
                    value: value.into(),
                    label: window.say(key),
                    full_width: true,
                    disabled: work.is_some(),
                    on_input: act(Act::Typed(field)),
                    on_submit: act(Act::AddBucket),
                    ..Default::default()
                };
                let long = if form.is_long() { window.say_with("places.tooLong", &[("max", &NAME)]) } else { String::new() };
                let fields = nodes![
                    PaperInput { auto_focus: true, placeholder: "https://".into(), ..field(Field::Address, "places.address", &form.address) },
                    field(Field::Bucket, "places.bucketName", &form.bucket),
                    field(Field::KeyId, "places.keyId", &form.key_id),
                    PaperInput { r#type: InputType::Password, ..field(Field::Secret, "places.secret", &form.secret) },
                    field(Field::Folder, "places.folder", &form.folder),
                    field(Field::Region, "places.region", &form.region),
                    PaperInput { error: long, ..field(Field::Name, "places.name", &form.name) },
                ];
                let add =
                    PaperButton { busy: work.is_some(), disabled: !form.is_whole(), ..button(PaperButtonVariant::Primary, "adding.add", act(Act::AddBucket)) };
                (window.say("places.addBucket"), fields, nodes![cancel(), add])
            }
            Dialog::Remove { name, work, .. } => {
                let sure = PaperButton { busy: work.is_some(), ..button(PaperButtonVariant::Danger, "remove", act(Act::RemoveNow)) };
                (
                    window.say_with("removing.title", &[("name", name)]),
                    nodes![words(window.say_with("places.removeBody", &[("name", name)]))],
                    nodes![cancel(), sure],
                )
            }
        };
        let modal = PaperModal { key: "place dialog".into(), title, size: ModalSize::Small, on_close: act(Act::Close), children, footer, ..Default::default() };
        Some(modal.into())
    }
}
