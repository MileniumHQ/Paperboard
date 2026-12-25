//! How Paperboard looks and starts on this computer, and where the online services are that it uses.
use std::collections::HashMap;

use base64::{Engine, engine::general_purpose::STANDARD};
use paper::{lang::in_words, panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{WORDS, Window, icon};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    Language,
    Theme,
    Animations,
    Blur,
    Startup,
    /// Reads all of those again.
    Again,
    Leave,
    Search,
    /// Of `Endpoint::id`, by the ID of what uses it.
    Change(String, String),
    Typed,
    Save,
    /// The address it has by itself.
    Default,
    /// Paperboard's folder: to have it be another one, what's written, whether its files go along, and to do it.
    Folder,
    FolderTyped,
    Along,
    Move,
    Close,
}

/// The languages that Paperboard is in, each by its own name, and the flags beside it.
const LANGUAGES: [(&str, &str, &[u8]); 3] = [
    ("en", "English", include_bytes!("../art/en.png")),
    ("es-419", "Español", include_bytes!("../art/es-419.png")),
    ("fr-CA", "Français", include_bytes!("../art/fr-CA.png")),
];

/// Another address for a service.
struct Change {
    part: String,
    endpoint: String,
    typed: String,
    wrong: Option<Words>,
    busy: bool,
}

/// Another folder for Paperboard.
struct Folder {
    typed: String,
    along: bool,
    wrong: Option<String>,
    /// It was asked for, and until it can't be nothing more is.
    moves: bool,
}

/// What one window shows of this.
#[derive(Default)]
pub struct Dialog {
    search: String,
    folder: Option<Folder>,
    change: Option<Change>,
}

pub struct Own {
    preferences: Preferences,
    /// Why they can't be read.
    lost: Option<String>,
    parts: Vec<Installed>,
    /// Why the addresses that someone chose can't be read.
    unread: Option<String>,
    /// By part, the picture of each.
    icons: HashMap<String, String>,
    flags: [String; 3],
    /// Paperboard's folder can be another one.
    movable: bool,
    /// Who hears whether what they changed is kept.
    asked: Option<u64>,
}

/// Where Paperboard is.
fn folder() -> String {
    place::home().map_or_else(|error| error.to_string(), |home| home.display().to_string())
}

fn act(act: Act) -> Action {
    Action::new(crate::Act::Own(act))
}

impl Own {
    pub fn new(panel: &mut Panel) -> Self {
        let paperboard = panel.picture(include_bytes!("../../../apps/paperboard/assets/icon.png").as_slice());
        Self {
            preferences: Preferences::default(),
            lost: None,
            parts: Vec::new(),
            unread: None,
            icons: [(PAPERBOARD_ITSELF.into(), paperboard)].into(),
            flags: LANGUAGES.map(|(.., flags)| panel.picture(flags)),
            movable: false,
            asked: None,
        }
    }

    /// The picture of a panel that's here.
    pub fn icon(&self, id: &str) -> Option<&str> {
        self.icons.get(id).map(String::as_str)
    }

    pub fn parts(&self) -> &[Installed] {
        &self.parts
    }

    /// Where one of Paperboard's own services is.
    pub fn address(&self, service: &str) -> Option<&str> {
        self.part(PAPERBOARD_ITSELF, service).map(|(_, own)| own.url.as_str())
    }

    fn part(&self, id: &str, endpoint: &str) -> Option<(&PanelInfo, &Endpoint)> {
        let part = self.parts.iter().find(|part| part.info.id == id)?;
        Some((&part.info, part.endpoints.iter().find(|own| own.id == endpoint)?))
    }

    pub fn act(&mut self, panel: &Panel, view: u64, window: &mut Window, act: Act, value: &Value) {
        let (text, on) = (value.as_str().unwrap_or_default(), value.as_bool().unwrap_or_default());
        let own = &mut window.own;
        match act {
            Act::Language if LANGUAGES.iter().any(|(tag, ..)| *tag == text) => self.preferences.language = Some(text.into()),
            Act::Theme => self.preferences.theme = serde_json::from_value(value.clone()).unwrap_or(self.preferences.theme),
            Act::Animations => self.preferences.disable_animations = Some(on),
            Act::Blur => self.preferences.disable_blur = Some(on),
            Act::Startup => self.preferences.run_on_startup = on,
            Act::Language => return,
            Act::Again => return panel.control(&Control::AskPreferences),
            Act::Leave => return panel.say(view, &ViewMessage::Leave),
            Act::Search => return own.search = text.into(),
            Act::Change(part, endpoint) => {
                if let Some((_, now)) = self.part(&part, &endpoint) {
                    own.change = Some(Change { typed: now.url.clone(), part, endpoint, wrong: None, busy: false });
                }
                return;
            }
            Act::Typed => {
                if let Some(change) = &mut own.change {
                    (change.typed, change.wrong) = (text.into(), None);
                }
                return;
            }
            Act::Save | Act::Default => {
                if let Some(change) = own.change.as_mut().filter(|change| !change.busy) {
                    change.busy = true;
                    self.asked = Some(view);
                    let url = (act == Act::Save).then(|| change.typed.clone());
                    panel.control(&Control::ChooseEndpoint { part: change.part.clone(), endpoint: change.endpoint.clone(), url });
                }
                return;
            }
            Act::Folder => return own.folder = Some(Folder { typed: folder(), along: true, wrong: None, moves: false }),
            Act::FolderTyped | Act::Along | Act::Move => {
                let Some(to) = own.folder.as_mut().filter(|to| !to.moves) else { return };
                match act {
                    Act::FolderTyped => to.typed = text.into(),
                    Act::Along => to.along = on,
                    _ => to.moves = to.typed != folder(),
                }
                let in_use = to.typed == folder();
                if in_use {
                    to.wrong = (act == Act::Move).then(|| WORDS.get(&window.lang, "home.inUse", &[]));
                } else {
                    panel.control(&Control::MoveHome { to: to.typed.clone(), along: to.along, now: to.moves });
                }
                return;
            }
            Act::Close => return (own.change, own.folder) = (None, None),
        }
        self.asked = Some(view);
        panel.control(&Control::Prefer { preferences: self.preferences.clone() });
    }

    pub fn on_news(&mut self, panel: &mut Panel, windows: &mut HashMap<u64, Window>, news: &Control) {
        match news {
            Control::Preferences { preferences, why } => (self.preferences, self.lost) = (preferences.clone(), why.clone()),
            Control::NotPreferred { why } => {
                if let Some(view) = self.asked.take()
                    && let Some(window) = windows.get(&view)
                {
                    window.toast(panel, view, ToastVariant::Danger, window.say("preferences.saveFailed"), why.clone());
                }
                // What it shows is what's there
                panel.control(&Control::AskPreferences);
            }
            Control::HomeStays { to, along, why } => {
                for window in windows.values_mut() {
                    // Another answer is on its way when something else is written by now
                    if let Some(own) = window.own.folder.as_mut().filter(|own| own.typed == *to && own.along == *along) {
                        own.wrong = why.as_ref().map(|why| in_words(why, &window.lang));
                        own.moves &= why.is_none();
                    }
                }
            }
            Control::Installed { parts, why, movable } => {
                self.movable = *movable;
                for own in parts.iter().filter(|own| !own.info.icon.is_empty() && !self.icons.contains_key(&own.info.id)) {
                    panel.control(&Control::AskIcon { panel: own.info.id.clone() });
                }
                (self.parts, self.unread) = (parts.clone(), why.clone());
                // One that was changed says so
                for window in windows.values_mut() {
                    window.own.change.take_if(|change| change.busy);
                }
            }
            Control::EndpointNotChosen { why } => {
                let change = self.asked.take().and_then(|view| windows.get_mut(&view)).and_then(|window| window.own.change.as_mut());
                if let Some(change) = change {
                    (change.wrong, change.busy) = (Some(why.clone()), false);
                }
            }
            Control::Icon { panel: of, data } => {
                if let Ok(icon) = STANDARD.decode(data) {
                    self.icons.insert(of.clone(), panel.picture(icon));
                }
            }
            _ => {}
        }
    }

    /// Instead of what can't be read: none of it is what someone chose.
    fn failed(&self, window: &Window) -> Option<Node> {
        let reason = self.lost.as_ref()?;
        let error = PaperError {
            title: window.say("preferences.loadFailed"),
            error: window.say_with("preferences.showingDefaults", &[("reason", reason)]),
            action: window.say("preferences.tryAgain"),
            on_action: act(Act::Again),
            ..Default::default()
        };
        Some(error.into())
    }

    pub fn general(&self, window: &Window) -> Vec<Node> {
        let item = |key: &str, hint: &str, only, child: Node| PaperSettingItem {
            key: key.into(),
            title: window.say(&format!("general.{key}")),
            description: if hint.is_empty() { String::new() } else { window.say(&format!("general.{hint}")) },
            only,
            children: vec![child],
            ..Default::default()
        };
        let in_window = Some(ShownIn::Window);
        let base = |tag: &str| tag.split(['-', '_']).next().unwrap_or_default().to_lowercase();
        let spoken = LANGUAGES.iter().find(|(tag, ..)| base(tag) == base(&window.lang)).map_or("en", |(tag, ..)| tag);
        let flags = |src: &String| nodes![PaperIcon { src: src.clone(), ..Default::default() }];
        let language = |((tag, name, _), src): (&(&str, &str, _), &String)| {
            Node::from(PaperSelectMenuItem { value: (*tag).into(), front: flags(src), children: (*name).into(), ..Default::default() })
        };
        let languages = PaperSelectMenu {
            key: "language".into(),
            value: spoken.into(),
            on_value_change: act(Act::Language),
            children: LANGUAGES.iter().zip(&self.flags).map(language).collect(),
            ..Default::default()
        };
        let startup = PaperToggle { key: "startup".into(), checked: self.preferences.run_on_startup, on_change: act(Act::Startup), ..Default::default() };
        let leave = |symbol: &str, key: &str, variant| PaperButton {
            key: key.into(),
            variant,
            on_click: act(Act::Leave),
            children: nodes![icon(symbol), window.say(&format!("general.{key}"))],
            ..Default::default()
        };
        let mut items = Vec::new();
        if self.lost.is_none() {
            items.push(item("language", "languageHint", None, languages.into()));
            items.push(item("runOnStartup", "runOnStartupHint", in_window, startup.into()));
        }
        let change = PaperButton {
            key: "folder".into(),
            variant: PaperButtonVariant::Outline,
            on_click: act(Act::Folder),
            children: nodes![window.say("home.change")],
            ..Default::default()
        };
        items.push(PaperSettingItem {
            key: "folder".into(),
            title: window.say("home.title"),
            description: folder(),
            only: in_window,
            children: if self.movable { nodes![change] } else { Vec::new() },
            ..Default::default()
        });
        items.push(item("quit", "quitHint", in_window, leave("close", "quit", PaperButtonVariant::Danger).into()));
        let out = leave("logout", "signOut", PaperButtonVariant::default());
        items.push(PaperSettingItem { title: window.say("general.signOutTitle"), ..item("signOut", "", Some(ShownIn::Browser), out.into()) });
        let list = PaperSettingList { key: "general".into(), children: items.into_iter().map(Node::from).collect() };
        self.failed(window).into_iter().chain(nodes![list]).collect()
    }

    pub fn folder_dialog(window: &Window) -> Option<Node> {
        let own = window.own.folder.as_ref()?;
        let button = |key: &str, variant, disabled, on| {
            let children = nodes![window.say(key)];
            Node::from(PaperButton { key: key.into(), variant, disabled, on_click: act(on), children, ..Default::default() })
        };
        let children = nodes![
            PaperInput {
                key: "folder".into(),
                label: window.say("home.folder"),
                full_width: true,
                value: own.typed.clone(),
                error: own.wrong.clone().unwrap_or_default(),
                on_input: act(Act::FolderTyped),
                on_submit: act(Act::Move),
                choose: window.say("home.choose"),
                ..Default::default()
            },
            PaperCheckbox {
                key: "along".into(),
                label: window.say("home.migrate"),
                description: window.say("home.migrateHint"),
                checked: own.along,
                on_change: act(Act::Along),
                ..Default::default()
            },
        ];
        let modal = PaperModal {
            key: "folder dialog".into(),
            title: window.say("home.title"),
            size: ModalSize::Small,
            on_close: act(Act::Close),
            children,
            footer: vec![
                button("cancel", PaperButtonVariant::Text, false, Act::Close),
                button("home.restart", PaperButtonVariant::Primary, own.moves, Act::Move),
            ],
            ..Default::default()
        };
        Some(modal.into())
    }

    pub fn appearance(&self, window: &Window) -> Vec<Node> {
        if let Some(failed) = self.failed(window) {
            return vec![failed];
        }
        let own = &self.preferences;
        let item = |key: &str, child: Node| {
            Node::from(PaperSettingItem {
                key: key.into(),
                title: window.say(&format!("appearance.{key}")),
                description: window.say(&format!("appearance.{key}Hint")),
                children: vec![child],
                ..Default::default()
            })
        };
        let toggle = |key: &str, on: Option<bool>, change| {
            item(key, PaperToggle { key: key.into(), checked: on.unwrap_or_default(), on_change: act(change), ..Default::default() }.into())
        };
        let theme = |value: &str, symbol: &str| {
            let children = window.say(&format!("appearance.{value}"));
            Node::from(PaperSelectMenuItem { value: value.into(), icon: symbol.into(), children, ..Default::default() })
        };
        let chosen = match own.theme {
            ThemeChoice::System => "system",
            ThemeChoice::Light => "light",
            ThemeChoice::Dark => "dark",
        };
        let themes = PaperSelectMenu {
            key: "theme".into(),
            value: chosen.into(),
            on_value_change: act(Act::Theme),
            children: vec![theme("system", "contrast"), theme("light", "light_mode"), theme("dark", "dark_mode")],
            ..Default::default()
        };
        let children = vec![
            item("theme", themes.into()),
            toggle("disableAnimations", own.disable_animations, Act::Animations),
            toggle("disableBlur", own.disable_blur, Act::Blur),
        ];
        nodes![PaperSettingList { key: "appearance".into(), children }]
    }

    pub fn endpoints(&self, window: &Window) -> Vec<Node> {
        let search = PaperInput {
            key: "search".into(),
            icon: "search".into(),
            placeholder: window.say("endpoints.search"),
            r#type: InputType::Search,
            full_width: true,
            value: window.own.search.clone(),
            on_input: act(Act::Search),
            ..Default::default()
        };
        let mut children = nodes![search];
        if let Some(why) = &self.unread {
            children.extend(nodes![PaperError { title: window.say("endpoints.loadFailed"), error: why.clone(), ..Default::default() }]);
        }
        let above = children.len();
        let words = window.own.search.trim().to_lowercase();
        let has = |text: &str| text.to_lowercase().contains(&words);
        for Installed { info, endpoints } in &self.parts {
            // One whose name matches shows all that it has
            let rows: Vec<Node> = endpoints
                .iter()
                .filter(|own| has(info.name_in(&window.lang)) || has(&own.name) || has(&own.url))
                .map(|own| {
                    let change = PaperButton {
                        key: format!("{} {}", info.id, own.id),
                        variant: PaperButtonVariant::Outline,
                        on_click: act(Act::Change(info.id.clone(), own.id.clone())),
                        children: nodes![window.say("endpoints.change")],
                        ..Default::default()
                    };
                    let description = match own.url == own.default {
                        true => own.url.clone(),
                        false => window.say_with("endpoints.withDefault", &[("url", &own.url), ("default", &own.default)]),
                    };
                    PaperSettingItem { key: own.id.clone(), title: own.name.clone(), description, children: nodes![change], ..Default::default() }.into()
                })
                .collect();
            if rows.is_empty() {
                continue;
            }
            let picture = self.icons.get(&info.id).cloned().unwrap_or_default();
            let front = nodes![PaperIcon { symbol: "dashboard".into(), src: picture, ..Default::default() }];
            children.extend(nodes![
                PaperSectionHeader { front, title: info.name_in(&window.lang).into(), ..Default::default() },
                PaperSettingList { key: info.id.clone(), children: rows }
            ]);
        }
        if children.len() == above {
            let query = window.own.search.trim();
            let description = window.say_with("endpoints.noMatchHint", &[("query", &query)]);
            children.extend(nodes![PaperEmptyState { icon: "search_off".into(), title: window.say("endpoints.noMatch"), description, ..Default::default() }]);
        }
        children
    }

    pub fn dialog(&self, window: &Window) -> Option<Node> {
        let change = window.own.change.as_ref()?;
        let (info, own) = self.part(&change.part, &change.endpoint)?;
        let button = |key: &str, variant, disabled, on| {
            let children = nodes![window.say(key)];
            Node::from(PaperButton { key: key.into(), variant, disabled, on_click: act(on), children, ..Default::default() })
        };
        let default = (own.url != own.default).then(|| button("endpoints.useDefault", PaperButtonVariant::Text, change.busy, Act::Default));
        let url = PaperInput {
            key: "url".into(),
            label: window.say("endpoints.url"),
            r#type: InputType::Url,
            full_width: true,
            value: change.typed.clone(),
            error: change.wrong.as_ref().map(|why| in_words(why, &window.lang)).unwrap_or_default(),
            on_input: act(Act::Typed),
            on_submit: act(Act::Save),
            ..Default::default()
        };
        let close =
            [button("cancel", PaperButtonVariant::Text, false, Act::Close), button("endpoints.save", PaperButtonVariant::Primary, change.busy, Act::Save)];
        let modal = PaperModal {
            key: "endpoint dialog".into(),
            title: window.say_with("endpoints.modalTitle", &[("owner", &info.name_in(&window.lang)), ("endpoint", &own.name)]),
            size: ModalSize::Small,
            on_close: act(Act::Close),
            children: nodes![url],
            footer: default.into_iter().chain(close).collect(),
            ..Default::default()
        };
        Some(modal.into())
    }
}
