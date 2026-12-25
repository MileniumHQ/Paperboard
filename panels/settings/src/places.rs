//! Where backups can be kept: what's there, how much more fits, and adding services online.
use std::collections::HashMap;

use paper::{backups::NoBackup, lang::size, panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{sync::mpsc, task::JoinHandle};

use crate::{Page, Window, bold, icon};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    Add,
    /// A service of `Panel::backup_services`, or `BUCKET`.
    Choose,
    Typed(Field),
    /// What was chosen, with what was typed.
    AddNow,
    Reconnect(String),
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
    Add {
        /// A service, or `BUCKET`.
        kind: String,
        form: Form,
        work: Option<Work>,
        /// Where someone signs in, once that's known.
        address: String,
    },
    /// Someone signs in again, which its row says.
    Reconnect {
        id: String,
        _work: Work,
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
    /// The one of a bucket, which every provider of those has.
    bucket: String,
    news: mpsc::UnboundedSender<News>,
}

fn name_of(service: &str) -> &'static str {
    match service {
        "gdrive" => "Google Drive",
        "dropbox" => "Dropbox",
        _ => "",
    }
}

/// Whom someone signs in to for it.
fn account_of(service: &str) -> &'static str {
    match service {
        "gdrive" => "Google",
        own => name_of(own),
    }
}

impl Places {
    pub fn new(panel: &mut Panel, news: mpsc::UnboundedSender<News>) -> Self {
        let logos =
            [("gdrive", panel.picture(&include_bytes!("../art/google-drive.png")[..])), ("dropbox", panel.picture(&include_bytes!("../art/dropbox.png")[..]))];
        let bucket = panel.picture(&include_bytes!("../art/bucket.png")[..]);
        Self { rooms: HashMap::new(), asking: Vec::new(), seen: None, logos: logos.into(), bucket, news }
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

    pub fn act(&mut self, panel: &Panel, view: u64, window: &mut Window, act: Act, value: &Value) {
        let lang = window.lang.clone();
        let typed = value.as_str().unwrap_or_default();
        let known = |id: &str| panel.backup_places().iter().find(|place| place.id == id);
        match (act, &mut window.places) {
            (Act::Add, dialog) => {
                let kind = panel.backup_services().first().cloned().unwrap_or(BUCKET.into());
                *dialog = Dialog::Add { kind, form: Form::default(), work: None, address: String::new() };
            }
            (Act::Choose, Dialog::Add { kind, form, work: None, .. }) if typed == BUCKET || panel.backup_services().iter().any(|own| own == typed) => {
                (*kind, *form) = (typed.into(), Form::default());
            }
            (Act::Typed(field), Dialog::Add { form, .. }) => *form.field(field) = typed.into(),
            (Act::AddNow, Dialog::Add { kind, form, work: work @ None, .. }) if !form.is_long() => {
                let place = if kind == BUCKET { form.place() } else { NewPlace::Service { service: kind.clone() } };
                *work = Some(self.add(panel, view, &lang, place));
            }
            (Act::Reconnect(id), dialog) => {
                if known(&id).is_some() {
                    *dialog = Dialog::Reconnect { _work: self.add(panel, view, &lang, NewPlace::Again { place: id.clone() }), id };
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
        let (view, went) = match news {
            News::Room(id, room) => {
                self.rooms.insert(id, room);
                return;
            }
            News::Browse(view, new) => {
                match windows.get_mut(&view).map(|window| &mut window.places) {
                    Some(Dialog::Add { address, .. }) => address.clone_from(&new),
                    Some(Dialog::Reconnect { .. }) => {}
                    _ => return,
                }
                panel.say(view, &ViewMessage::Browse { address: new });
                return;
            }
            News::Added(view, went) | News::Removed(view, went) => (view, went),
        };
        let Some(window) = windows.get_mut(&view) else { return };
        // The list says what's there now
        let Err(NoBackup { why, .. }) = went else {
            window.places = Dialog::None;
            return;
        };
        let name = |id: &str| panel.backup_places().iter().find(|place| place.id == id).map_or(String::new(), |place| place.name.clone());
        let title = match &window.places {
            Dialog::None => return,
            Dialog::Add { .. } => window.say("newPlace.failed"),
            Dialog::Reconnect { id, .. } => window.say_with("places.reconnectFailed", &[("name", &name(id))]),
            Dialog::Remove { name, .. } => window.say_with("places.removeFailed", &[("name", name)]),
        };
        window.toast(panel, view, ToastVariant::Danger, title, why);
        // What was typed is worth another try
        match &mut window.places {
            Dialog::Add { work, address, .. } => {
                *work = None;
                address.clear();
            }
            Dialog::Remove { work, .. } => *work = None,
            dialog => *dialog = Dialog::None,
        }
    }

    pub fn list(&self, panel: &Panel, window: &Window) -> Vec<Node> {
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
        let hint = PaperText { preset: PaperTextPreset::Hint, inset: true, children: window.say("places.hint"), ..Default::default() };
        nodes![header, list, hint]
    }

    /// The mark of a service, or a symbol.
    fn mark(&self, service: &str, symbol: &str) -> PaperIcon {
        let color = Some(PaperColor::Primary);
        match service {
            BUCKET => PaperIcon { src: self.bucket.clone(), color, ..Default::default() },
            _ => match self.logos.get(service) {
                Some(src) => PaperIcon { src: src.clone(), ..Default::default() },
                None => PaperIcon { symbol: symbol.into(), color, ..Default::default() },
            },
        }
    }

    fn row(&self, window: &Window, place: &BackupPlace) -> Node {
        let unavailable = |why: &str| window.say_with("places.unavailable", &[("reason", &why)]);
        let is_computer = matches!(place.kind, BackupPlaceKind::Own | BackupPlaceKind::Computer);
        let state = match self.rooms.get(&place.id) {
            _ if !place.here && place.kind == BackupPlaceKind::Disk => window.say("places.unplugged"),
            _ if !place.here && place.kind == BackupPlaceKind::Service => unavailable(&window.say("places.notGiven")),
            _ if !place.here => window.say("places.unreachable"),
            None => window.say("places.checking"),
            Some(Err(_)) if is_computer => window.say("places.unreachable"),
            Some(Err(no)) => unavailable(&no.why),
            Some(Ok((used, free))) => {
                let used = size(&window.lang, *used);
                match free.map(|free| size(&window.lang, free)) {
                    Some(free) => window.say_with("places.usedOfFree", &[("used", &used), ("free", &free)]),
                    None => window.say_with("places.used", &[("used", &used)]),
                }
            }
        };
        let act = |act| Action::new(crate::Act::Places(act));
        let words = |key: &str, words, disabled, on_click| {
            Node::from(PaperButton {
                key: format!("{key} {}", place.id),
                size: ControlSize::Tiny,
                variant: PaperButtonVariant::Text,
                disabled,
                on_click,
                children: nodes![words],
                ..Default::default()
            })
        };
        let signing_in = if let Dialog::Reconnect { id, .. } = &window.places { Some(id) } else { None };
        let is_this = signing_in == Some(&place.id);
        let mut actions = Vec::new();
        if self.logos.contains_key(&place.service[..]) {
            let says = if is_this { window.say_with("places.waiting", &[("account", &name_of(&place.service))]) } else { window.say("places.reconnect") };
            actions.push(words("reconnect", says, signing_in.is_some(), act(Act::Reconnect(place.id.clone()))));
        }
        if is_this {
            actions.push(words("cancel", window.say("cancel"), false, act(Act::Close)));
        } else if place.kind == BackupPlaceKind::Service || place.kind == BackupPlaceKind::Disk && place.id.starts_with("d-") {
            // Computers are in Settings' other list. A disk nothing was kept on isn't a place of anyone's yet
            actions.extend(nodes![PaperButton {
                key: format!("remove {}", place.id),
                size: ControlSize::Tiny,
                icon: true,
                title: window.say("list.remove"),
                on_click: act(Act::Remove(place.id.clone())),
                children: nodes![icon("delete")],
                ..Default::default()
            }]);
        }
        let (description, more) = if place.at.is_empty() { (state, String::new()) } else { (place.at.clone(), state) };
        PaperListItem {
            value: place.id.clone(),
            front: nodes![PaperIcon { size: Some(ControlSize::Medium), ..self.mark(&place.service, &place.icon) }],
            children: place.name.clone(),
            description,
            more,
            actions,
            ..Default::default()
        }
        .into()
    }

    pub fn dialog(&self, panel: &Panel, window: &Window) -> Option<Node> {
        let act = |act| Action::new(crate::Act::Places(act));
        let cancel = |disabled| PaperButton {
            variant: PaperButtonVariant::Text,
            disabled,
            on_click: act(Act::Close),
            children: nodes![window.say("cancel")],
            ..Default::default()
        };
        let text = |children| PaperText { preset: PaperTextPreset::Text, children, ..Default::default() };
        let (title, children, footer) = match &window.places {
            Dialog::None | Dialog::Reconnect { .. } => return None,
            Dialog::Add { kind, form, work, address } => {
                let busy = work.is_some();
                let mut children = nodes![self.kinds(panel, window, kind, busy)];
                if kind == BUCKET {
                    children.extend(self.fields(window, form, busy));
                } else {
                    children.extend(nodes![text(window.say(&format!("newPlace.{kind}")))]);
                }
                if !address.is_empty() {
                    children.extend(nodes![PaperLink { href: address.clone(), children: window.say("newPlace.again"), ..Default::default() }]);
                }
                let account = account_of(kind);
                let says = match (kind == BUCKET, busy) {
                    (true, false) => window.say("newPlace.addBucket"),
                    (true, true) => window.say("newPlace.checking"),
                    (false, false) => window.say_with("newPlace.signIn", &[("account", &account)]),
                    (false, true) => window.say_with("places.waiting", &[("account", &account)]),
                };
                let add = PaperButton { disabled: busy || form.is_long(), on_click: act(Act::AddNow), children: nodes![says], ..Default::default() };
                let all = PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() };
                (window.say("newPlace.title"), nodes![all], nodes![cancel(busy && kind == BUCKET), add])
            }
            Dialog::Remove { name, work, .. } => {
                let busy = work.is_some();
                let sure = PaperButton {
                    variant: PaperButtonVariant::Danger,
                    disabled: busy,
                    on_click: act(Act::RemoveNow),
                    children: nodes![window.say(if busy { "places.removing" } else { "places.remove" })],
                    ..Default::default()
                };
                let body = text(window.say_with("places.removeBody", &[("name", &bold(name))]));
                (window.say("places.removeTitle"), nodes![body], nodes![cancel(busy), sure])
            }
        };
        let modal = PaperModal { key: "place dialog".into(), title, size: ModalSize::Small, on_close: act(Act::Close), children, footer, ..Default::default() };
        Some(modal.into())
    }

    /// What there is to add.
    fn kinds(&self, panel: &Panel, window: &Window, kind: &str, disabled: bool) -> PaperSelectMenu {
        let item = |value: &str, description, children| {
            let front = nodes![self.mark(value, "")];
            Node::from(PaperSelectMenuItem { value: value.into(), front, description, children, ..Default::default() })
        };
        let service = |own: &String| item(own, window.say_with("newPlace.about", &[("account", &account_of(own))]), name_of(own).into());
        let bucket = item(BUCKET, window.say("newPlace.bucketAbout"), window.say("newPlace.bucket"));
        PaperSelectMenu {
            key: "kinds".into(),
            value: kind.into(),
            disabled,
            full_width: true,
            on_value_change: Action::new(crate::Act::Places(Act::Choose)),
            children: panel.backup_services().iter().map(service).chain([bucket]).collect(),
            ..Default::default()
        }
    }

    /// Of a bucket.
    fn fields(&self, window: &Window, form: &Form, disabled: bool) -> Vec<Node> {
        let act = |act| Action::new(crate::Act::Places(act));
        let field = |field: Field, key: &str, value: &str| PaperInput {
            key: key.into(),
            value: value.into(),
            label: window.say(key),
            full_width: true,
            disabled,
            on_input: act(Act::Typed(field)),
            on_submit: act(Act::AddNow),
            ..Default::default()
        };
        let long = if form.is_long() { window.say_with("newPlace.tooLong", &[("max", &NAME)]) } else { String::new() };
        nodes![
            PaperInput { error: long, ..field(Field::Name, "newPlace.name", &form.name) },
            field(Field::Address, "newPlace.address", &form.address),
            field(Field::Region, "newPlace.region", &form.region),
            field(Field::Bucket, "newPlace.bucketName", &form.bucket),
            field(Field::Folder, "newPlace.folder", &form.folder),
            field(Field::KeyId, "newPlace.keyId", &form.key_id),
            PaperInput { r#type: InputType::Password, ..field(Field::Secret, "newPlace.secret", &form.secret) },
        ]
    }
}
