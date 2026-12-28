//! Adding a panel from a file in the window. What's in it is said first, and what it could do here.
use std::{collections::HashMap, sync::Arc};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::{blocks::BlockWant, everywhere, panel::Panel, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::watch;

use crate::{News, Window, bold, icon, paperboard::Paperboard};

const FILE: &str = "panel.zip";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// The first of the `FilesOffered` that are the value.
    Pick,
    Add,
    Close,
}

/// A panel as it describes itself.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Found {
    id: String,
    name: String,
    description: String,
    publisher: String,
    version: String,
    /// The version of it that's here.
    replaces: Option<String>,
    icon: Option<String>,
}

pub enum Heard {
    /// The file is here, in this folder.
    Got(Result<Arc<TempDir>, String>),
    Found(Arc<TempDir>, Result<Box<Found>, String>),
    Added(Result<(), String>),
}

#[derive(Default)]
enum State {
    #[default]
    Closed,
    Reading,
    Asks {
        /// It's deleted once nobody needs it.
        folder: Arc<TempDir>,
        found: Box<Found>,
        picture: String,
        busy: bool,
    },
}

/// What one window shows of it.
#[derive(Default)]
pub struct Dialog {
    state: State,
    /// Counts the files: what's heard of one before isn't about this one.
    number: u64,
}

fn act(act: Act) -> Action {
    Action::new(crate::Act::Upload(act))
}

fn input(folder: &TempDir) -> Value {
    json!({ "path": folder.path().join(FILE) })
}

impl Dialog {
    pub fn act(&mut self, panel: &mut Panel, paperboard: &mut Paperboard, view: u64, lang: &str, act: Act, value: Value) {
        let news = paperboard.news.clone();
        match (act, &mut self.state) {
            (Act::Pick, State::Closed) => {
                let Ok(offered) = serde_json::from_value::<FilesOffered>(value) else { return };
                let Some(file) = offered.files.first() else { return };
                self.state = State::Reading;
                self.number += 1;
                let (number, lang) = (self.number, lang.to_string());
                let (fetcher, from) = (panel.fetcher(), everywhere::offered(&panel.own().id, view, &file.file));
                tokio::spawn(async move {
                    let got = async {
                        let folder = tempfile::tempdir().map_err(|error| error.to_string())?;
                        let (got, _heard) = watch::channel(0);
                        fetcher.get(from, &lang).await?.save(folder.path().join(FILE), got).await?;
                        Ok(Arc::new(folder))
                    };
                    let heard = Heard::Got(got.await);
                    // quiet: fails only when the panel itself is ending
                    let _ = news.send(News::Upload(view, number, offered.offer, heard));
                });
            }
            (Act::Add, State::Asks { folder, busy, .. }) if !*busy => {
                *busy = true;
                let own = panel.own().clone();
                let went = paperboard.run(panel, &own, lang, "import-panel", input(folder), watch::Sender::new(0.));
                let number = self.number;
                tokio::spawn(async move {
                    let heard = Heard::Added(went.await.map(drop));
                    // quiet: the same
                    let _ = news.send(News::Upload(view, number, String::new(), heard));
                });
            }
            (Act::Close, State::Asks { busy: false, .. }) => self.close(panel),
            _ => {}
        }
    }

    fn close(&mut self, panel: &mut Panel) {
        if let State::Asks { picture, .. } = std::mem::take(&mut self.state) {
            panel.forget_picture(&picture);
        }
    }

    /// What asks before it's added.
    pub fn draw(&self, panel: &Panel, window: &Window) -> Option<PaperModal> {
        let State::Asks { found, picture, busy, .. } = &self.state else { return None };
        let text = |size, color, children| PaperText { size: Some(size), color: Some(color), break_word: true, children, ..Default::default() };
        let by = if found.publisher.is_empty() { window.say("library.noPublisher") } else { window.say_with("upload.by", &[("name", &found.publisher)]) };
        let version = match &found.replaces {
            Some(old) if *old != found.version => window.say_with("upload.versions", &[("old", old), ("new", &found.version)]),
            _ => window.say_with("library.version", &[("version", &found.version)]),
        };
        let mut words = nodes![text(6, PaperColor::Text, bold(&found.name)), text(3, PaperColor::TextSubtle, format!("{version} · {by}"))];
        if !found.description.is_empty() {
            words.push(text(4, PaperColor::Text, found.description.clone()).into());
        }
        let about = PaperFlex {
            direction: FlexDirection::Row,
            align: Align::Center,
            gap: PaperSpacing::Full,
            children: nodes![
                PaperAvatar {
                    src: picture.clone(),
                    alt: found.name.clone(),
                    size: AvatarSize::Large,
                    shape: AvatarShape::Sharp,
                    fallback_icon: "dashboard".into(),
                    ..Default::default()
                },
                PaperFlex { grow: true, gap: PaperSpacing::Onefourth, children: words, ..Default::default() }
            ],
            ..Default::default()
        };
        let mut children = nodes![about, notice(window)];
        if !panel.others().is_empty() {
            children.push(PaperText { preset: PaperTextPreset::Hint, children: window.say("upload.onlyHere"), ..Default::default() }.into());
        }
        let (title, done, doing) = match found.replaces {
            Some(_) => ("upload.replaceTitle", "upload.replace", "upload.replacing"),
            None => ("upload.addTitle", "upload.add", "upload.adding"),
        };
        let close = if *busy { Action::default() } else { act(Act::Close) };
        let button = |key: &str, variant, on_click, words: &str| PaperButton {
            key: key.into(),
            variant,
            disabled: *busy,
            on_click,
            children: nodes![window.say(words)],
            ..Default::default()
        };
        Some(PaperModal {
            key: "upload".into(),
            title: window.say_with(title, &[("name", &found.name)]),
            on_close: close.clone(),
            children: nodes![PaperFlex { gap: PaperSpacing::Sixfourths, children, ..Default::default() }],
            footer: nodes![
                button("cancel", PaperButtonVariant::Text, close, "cancel"),
                button("add", PaperButtonVariant::Primary, act(Act::Add), if *busy { doing } else { done })
            ],
            ..Default::default()
        })
    }

    /// Under all of the library's panels.
    pub fn footer(&self, window: &Window) -> Vec<Node> {
        nodes![PaperButton {
            key: "upload".into(),
            variant: PaperButtonVariant::Outline,
            busy: matches!(self.state, State::Reading),
            picks: Some(FileKind::File),
            on_click: act(Act::Pick),
            children: nodes![icon("upload_file"), window.say("upload.pick")],
            ..Default::default()
        }]
    }
}

/// What such a panel can do, for as long as it's here.
pub fn notice(window: &Window) -> PaperQuote {
    PaperQuote {
        variant: Some(PaperRole::Warning),
        icon: "gpp_maybe".into(),
        title: window.say("upload.noticeTitle"),
        children: nodes![window.say("upload.notice")],
        ..Default::default()
    }
}

pub fn on_news(panel: &mut Panel, paperboard: &mut Paperboard, windows: &mut HashMap<u64, Window>, view: u64, number: u64, heard: Heard) {
    let Some(window) = windows.get_mut(&view).filter(|window| window.upload.number == number) else { return };
    let dialog = &mut window.upload;
    let (key, why) = match heard {
        Heard::Got(Ok(folder)) => {
            let own = panel.own().clone();
            let Value::Object(inputs) = input(&folder) else { return };
            let want = BlockWant::Read { block: "value.panel-at".into(), inputs };
            let (found, news) = (paperboard.ask(panel, &own, &window.lang, want, watch::Sender::new(0.)), paperboard.news.clone());
            tokio::spawn(async move {
                let found = found.await.and_then(|found| serde_json::from_value(found).map_err(|error| error.to_string()));
                // quiet: fails only when the panel itself is ending
                let _ = news.send(News::Upload(view, number, String::new(), Heard::Found(folder, found)));
            });
            return;
        }
        Heard::Found(folder, Ok(found)) => {
            let picture = found.icon.as_ref().and_then(|icon| BASE64.decode(icon).ok()).map(|icon| panel.picture(icon)).unwrap_or_default();
            dialog.state = State::Asks { folder, found, picture, busy: false };
            return;
        }
        Heard::Added(Ok(())) => {
            if let State::Asks { found, .. } = &dialog.state {
                window.library.panel = Some(found.id.clone());
            }
            return dialog.close(panel);
        }
        Heard::Got(Err(why)) | Heard::Found(_, Err(why)) => {
            dialog.state = State::Closed;
            ("upload.readFailed", why)
        }
        Heard::Added(Err(why)) => {
            if let State::Asks { busy, .. } = &mut dialog.state {
                *busy = false;
            }
            ("upload.addFailed", why)
        }
    };
    window.toast(panel, view, ToastVariant::Danger, window.say(key), why);
}
