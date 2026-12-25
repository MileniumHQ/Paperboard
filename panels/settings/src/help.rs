//! Telling of a problem, and the licenses.
use std::{collections::HashMap, io};

use paper::{panel::Panel, *};
use serde::{Deserialize, Serialize, de::IgnoredAny};
use serde_json::Value;
use tokio::{sync::mpsc, task::spawn_blocking};

use crate::{Window, computers, icon, own::Own, report};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    /// Whether it's in a browser.
    Report(bool),
    Typed,
    Include,
    /// Looks at the logs again.
    Again,
    Send,
    Read(License),
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum License {
    Paperboard,
    Mit,
    Twemoji,
}

impl License {
    fn title(self, window: &Window) -> String {
        match self {
            Self::Paperboard => "PolyForm Noncommercial 1.0.0".into(),
            Self::Mit => window.say("help.mitLicense"),
            Self::Twemoji => "Twemoji (CC-BY 4.0)".into(),
        }
    }

    fn text(self) -> &'static str {
        match self {
            Self::Paperboard => include_str!("../art/POLYFORM.md"),
            Self::Mit => include_str!("../art/MIT.md"),
            Self::Twemoji => include_str!("../art/TWEMOJI.md"),
        }
    }
}

struct Report {
    browser: bool,
    /// What's sent along, which is what was shown. `None` while it's looked for.
    details: Option<Result<String, String>>,
    busy: bool,
}

/// What one window shows of this. What was typed stays until it's sent.
#[derive(Default)]
pub struct Dialog {
    license: Option<License>,
    report: Option<Report>,
    typed: String,
    without: bool,
}

impl Dialog {
    fn can_send(&self) -> bool {
        let ready = |report: &Report| !report.busy && (self.without || matches!(report.details, Some(Ok(_))));
        !self.typed.trim().is_empty() && self.report.as_ref().is_some_and(ready)
    }
}

pub enum News {
    Details(io::Result<String>),
    Sent(Result<(), fetch::Trouble>),
}

pub struct Help {
    /// Each with the window that it's for.
    pub news: mpsc::UnboundedSender<(u64, News)>,
}

fn act(act: Act) -> Action {
    Action::new(crate::Act::Help(act))
}

impl Help {
    fn tell(&self, view: u64, news: impl Future<Output = News> + Send + 'static) {
        let told = self.news.clone();
        // quiet: fails only when the panel itself is ending
        tokio::spawn(async move { drop(told.send((view, news.await))) });
    }

    /// Anew each time, so that it has the latest there is.
    fn gather(&self, panel: &Panel, own: &Own, view: u64) {
        let (parts, names) = (own.parts().to_vec(), computers::all(panel).map(|own| own.name.clone()).collect());
        self.tell(view, async move {
            let details = spawn_blocking(move || report::details(&place::home()?, &parts, names)).await;
            News::Details(details.unwrap_or_else(|error| Err(io::Error::other(error))))
        });
    }

    pub fn act(&self, panel: &Panel, own: &Own, view: u64, window: &mut Window, act: Act, value: &Value) {
        let dialog = &mut window.help;
        match act {
            Act::Report(browser) => {
                dialog.report = Some(Report { browser, details: None, busy: false });
                self.gather(panel, own, view);
            }
            Act::Again => {
                if let Some(report) = &mut dialog.report {
                    report.details = None;
                    self.gather(panel, own, view);
                }
            }
            Act::Typed => dialog.typed = value.as_str().unwrap_or_default().into(),
            Act::Include => dialog.without = !value.as_bool().unwrap_or(true),
            Act::Send if dialog.can_send() => {
                let Some((report, address)) = dialog.report.as_mut().zip(own.address("issues")) else { return };
                report.busy = true;
                let details = report.details.as_ref().and_then(|details| details.as_deref().ok()).filter(|_| !dialog.without);
                let issue = report::issue(&dialog.typed, details.unwrap_or_default(), report.browser);
                let address = format!("{address}/v1/issues");
                self.tell(view, async move { News::Sent(fetch::answer::<IgnoredAny>(&address, &issue).await.map(drop)) });
            }
            Act::Send => {}
            Act::Read(license) => dialog.license = Some(license),
            Act::Close => (dialog.license, dialog.report) = (None, dialog.report.take().filter(|report| report.busy)),
        }
    }

    pub fn on_news(&self, panel: &Panel, windows: &mut HashMap<u64, Window>, view: u64, news: News) {
        let Some(window) = windows.get_mut(&view) else { return };
        let Some(report) = &mut window.help.report else { return };
        match news {
            News::Details(details) => report.details = Some(details.map_err(|error| error.to_string())),
            News::Sent(Ok(())) => {
                (window.help.report, window.help.typed) = (None, String::new());
                window.toast(panel, view, ToastVariant::Success, window.say("report.sent"), window.say("report.thanks"));
            }
            News::Sent(Err(error)) => {
                report.busy = false;
                window.toast(panel, view, ToastVariant::Danger, window.say("report.sendFailed"), error.say(&window.lang));
            }
        }
    }

    pub fn page(window: &Window) -> Vec<Node> {
        let item = |key: String, title, hint: &str, only, button: PaperButton| {
            Node::from(PaperSettingItem { key, title, description: window.say(hint), only, children: nodes![button], ..Default::default() })
        };
        // The two that show this look the same, but what's sent says which one it was
        let report = [(ShownIn::Window, false), (ShownIn::Browser, true)].map(|(only, browser)| {
            let button = PaperButton {
                key: format!("report {browser}"),
                on_click: act(Act::Report(browser)),
                children: nodes![icon("bug_report"), window.say("help.report")],
                ..Default::default()
            };
            item(format!("report {browser}"), window.say("help.report"), "help.reportHint", Some(only), button)
        });
        let licenses = [(License::Paperboard, "help.paperboardLicenseHint"), (License::Mit, "help.mitLicenseHint"), (License::Twemoji, "help.twemojiHint")];
        let licenses = licenses.map(|(license, hint)| {
            let button = PaperButton {
                key: format!("{license:?}"),
                size: ControlSize::Small,
                on_click: act(Act::Read(license)),
                children: nodes![window.say("help.view")],
                ..Default::default()
            };
            item(format!("{license:?}"), license.title(window), hint, None, button)
        });
        nodes![
            PaperSettingList { key: "report".into(), children: report.into() },
            PaperSectionHeader { icon: "license".into(), title: window.say("help.licenses"), ..Default::default() },
            PaperSettingList { key: "licenses".into(), children: licenses.into() }
        ]
    }

    pub fn dialog(window: &Window) -> Option<Node> {
        let own = &window.help;
        if let Some(license) = own.license {
            let modal = PaperModal {
                key: "license dialog".into(),
                title: license.title(window),
                size: ModalSize::Large,
                on_close: act(Act::Close),
                children: nodes![PaperMarkdown { text: license.text().into(), ..Default::default() }],
                ..Default::default()
            };
            return Some(modal.into());
        }
        let report = own.report.as_ref()?;
        let hint = |key: &str| PaperText { preset: PaperTextPreset::Hint, children: window.say(key), ..Default::default() };
        let typed = PaperInput {
            key: "report".into(),
            label: window.say("report.whatWentWrong"),
            placeholder: window.say("report.whatWentWrongHint"),
            auto_focus: true,
            rows: Some(6),
            full_width: true,
            max_length: Some(report::MOST),
            disabled: report.busy,
            value: own.typed.clone(),
            on_input: act(Act::Typed),
            ..Default::default()
        };
        let include = PaperCheckbox {
            key: "include".into(),
            checked: !own.without,
            disabled: report.busy,
            label: window.say("report.includeDetails"),
            description: window.say("report.includeDetailsHint"),
            on_change: act(Act::Include),
        };
        let code = |text| PaperCode { wrap: true, children: text };
        let (failed, sent) = match &report.details {
            _ if own.without => (None, code(window.say("report.nothingSent")).into()),
            None => (None, PaperLoader { centered: true, label: window.say("report.gathering"), ..Default::default() }.into()),
            Some(Err(why)) => {
                let error = PaperError {
                    title: window.say("report.gatherFailed"),
                    error: why.clone(),
                    action: window.say("preferences.tryAgain"),
                    on_action: act(Act::Again),
                    ..Default::default()
                };
                (Some(error.into()), hint("report.nothingToShow").into())
            }
            Some(Ok(details)) => {
                let children = nodes![code(details.clone())];
                let height = Some(PaperSize::PanelHeightSmall);
                (None, PaperFlex { key: "sent".into(), height, scrollable: true, children, ..Default::default() }.into())
            }
        };
        let sent = PaperCollapsible { key: "see".into(), icon: "visibility".into(), title: window.say("report.seeSent"), children: vec![sent] };
        let details = [Some(include.into()), failed, Some(sent.into())].into_iter().flatten().collect();
        let details = PaperFlex { gap: PaperSpacing::Half, children: details, ..Default::default() };
        let cancel = PaperButton {
            key: "cancel".into(),
            variant: PaperButtonVariant::Text,
            disabled: report.busy,
            on_click: act(Act::Close),
            children: nodes![window.say("cancel")],
            ..Default::default()
        };
        let send = PaperButton {
            key: "send".into(),
            variant: PaperButtonVariant::Primary,
            disabled: !own.can_send(),
            on_click: act(Act::Send),
            children: nodes![window.say(if report.busy { "report.sending" } else { "report.send" })],
            ..Default::default()
        };
        let modal = PaperModal {
            key: "report dialog".into(),
            title: window.say("help.report"),
            on_close: if report.busy { Action::default() } else { act(Act::Close) },
            children: nodes![PaperFlex { gap: PaperSpacing::Full, children: nodes![typed, details, hint("report.goesTo")], ..Default::default() }],
            footer: nodes![cancel, send],
            ..Default::default()
        };
        Some(modal.into())
    }
}
