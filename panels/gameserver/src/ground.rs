//! The page of a server that has one map, which it makes from a few numbers, and starting over on another.
use paper::*;

use crate::{
    WORDS,
    games::Terrain,
    window::{Act, Computer, Dialog, Notice, Window, find, icon, row},
    words::{Ground, Look, Seen, Server, Status, To},
};

impl Window {
    pub fn terrain_of(server: &Server) -> Option<&'static dyn Terrain> {
        Self::game(server)?.runs?.terrain()
    }

    pub fn looks_at_ground(server: &Server) -> Look {
        Look::Ground { server: server.id.clone(), draws: true }
    }

    pub fn ground_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let words = Self::terrain_of(server).map(|own| own.words()).unwrap_or_default();
        let say = |key: &str| self.say(&format!("{words}.{key}"));
        let quote = |variant, symbol: &str, title: &str, body: &str| PaperQuote {
            variant: Some(variant),
            icon: symbol.into(),
            title: say(title),
            children: nodes![say(body)],
            ..Default::default()
        };
        let (own, trouble, picture, draws, failed) = match computer.seen(&Self::looks_at_ground(server)) {
            Some(Seen::Ground { own, trouble, picture, draws, failed }) => (own.as_ref(), trouble.as_deref(), picture.as_str(), *draws, failed.as_deref()),
            _ => (None, None, "", false, None),
        };
        let (offline, away) = (server.live.status == Status::Offline, computer.away.is_some());

        let mut children = nodes![PaperPageHeader { icon: "map".into(), title: self.say("tabs.map"), ..Default::default() }];
        children.extend(self.away(computer));
        if !offline && !away {
            children.extend(nodes![quote(PaperRole::Warning, "warning", "runningTitle", "stopToWipe")]);
        }
        if let Some(Notice::Wiped { trashed }) = self.notice {
            let body = if trashed { "wipedBodyTrashed" } else { "wipedBody" };
            children.extend(nodes![PaperQuote { on_dismiss: Action::new(Act::Dismiss), ..quote(PaperRole::Success, "check_circle", "wipedTitle", body) }]);
        }
        if let Some(why) = trouble {
            children.extend(nodes![PaperError { fill: own.is_none(), ..self.trouble_with(&format!("{words}.loadFailed"), why) }]);
        }
        if own.is_some() || trouble.is_none() {
            let subtle = |children| PaperText { preset: PaperTextPreset::Body, color: Some(PaperColor::TextSubtle), children, ..Default::default() };
            let instead = if let Some(why) = failed {
                let to = if own.is_some_and(|own| own.picture.is_none()) { Act::Draw(id.into()) } else { Act::Do(id.into(), To::AskFaces) };
                nodes![PaperError {
                    fill: true,
                    action: self.say("common.tryAgain"),
                    busy: server.live.status != Status::Online || away,
                    on_action: Action::new(to),
                    ..self.trouble_with(&format!("{words}.drawFailed"), why)
                }]
            } else if draws {
                nodes![PaperLoader { loader_status: LoaderStatus::Indeterminate, label: say("drawing"), ..Default::default() }]
            } else if own.is_some_and(|own| own.picture.is_none()) {
                nodes![subtle(say("drawsWhenRunning"))]
            } else {
                Vec::new()
            };
            let of = |own: &Ground, key: &str| WORDS.get(&self.lang, &format!("{words}.{key}"), &[("size", &own.size), ("seed", &own.seed)]);
            let shown = PaperImage {
                src: picture.into(),
                alt: own.map(|own| of(own, "pictureAlt")).unwrap_or_default(),
                square: true,
                children: instead,
                ..Default::default()
            };
            let left = PaperFlex {
                key: "picture".into(),
                up_to: Some(PaperSize::PanelSmall),
                min_width: Some(PaperSize::FieldWide),
                children: nodes![shown],
                ..Default::default()
            };
            let unread = || say("notRead");
            let made = own.map(|own| say(if own.made { "made" } else { "madeNextStart" }));
            let rows = [
                [say("size"), own.map_or_else(unread, |own| of(own, "sizeMetres"))],
                [say("seed"), own.map_or_else(unread, |own| own.seed.clone())],
                [say("status"), made.unwrap_or_else(unread)],
            ];
            let title = PaperText { size: Some(3), weight: Some(700), children: say("procedural"), ..Default::default() };
            let right = PaperFlex {
                key: "about".into(),
                gap: PaperSpacing::Half,
                grow: true,
                min_width: Some(PaperSize::FieldWide),
                children: nodes![title, subtle(say("proceduralBody")), PaperTable { rows: rows.into(), ..Default::default() }],
                ..Default::default()
            };
            let both = PaperFlex { wrap: true, align: Align::Start, padding: PaperSpacing::Full, ..row(PaperSpacing::Full, nodes![left, right]) };
            children.extend(nodes![PaperCard { padding: Some(PaperSpacing::None), children: nodes![both], ..Default::default() }]);
        }
        let wipe = PaperButton {
            variant: PaperButtonVariant::Danger,
            disabled: !offline || away || own.is_none(),
            on_click: Action::new(Act::Ask(Dialog::Wipe { server: id.into(), learned: false })),
            children: nodes![icon("restart_alt"), say("wipe")],
            ..Default::default()
        };
        children.extend(nodes![PaperFlex { justify: Justify::End, ..row(PaperSpacing::Full, nodes![wipe]) }]);
        PaperPage { key: "ground".into(), children, ..Default::default() }.into()
    }

    pub fn wipe_dialog(&self, computers: &[Computer], server: &str, learned: bool) -> Option<Node> {
        let words = Self::terrain_of(find(computers, server)?.1)?.words();
        let say = |key: &str| self.say(&format!("{words}.{key}"));
        let toggle = PaperToggle {
            key: "learned".into(),
            checked: learned,
            disabled: self.waits,
            title: say("blueprintsTitle"),
            on_change: Action::new(Act::WipeLearned),
        };
        let setting =
            PaperSettingItem { title: say("blueprintsTitle"), description: say("blueprintsDescription"), children: nodes![toggle], ..Default::default() };
        let children = nodes![
            PaperText { preset: PaperTextPreset::Body, children: say("wipeBody"), ..Default::default() },
            PaperSettingList { key: "settings".into(), children: nodes![setting] }
        ];
        let sure = PaperButton {
            key: "sure".into(),
            variant: PaperButtonVariant::Danger,
            disabled: self.waits,
            on_click: Action::new(Act::Wipe),
            children: nodes![say(if self.waits { "wiping" } else { "wipe" })],
            ..Default::default()
        };
        Some(Self::modal(say("wipeTitle"), ModalSize::Small, children, nodes![self.cancel(), sure]))
    }

    /// The server, and what's to be done to it.
    pub fn wipes(&self) -> Option<(String, To)> {
        let Some(Dialog::Wipe { server, learned }) = &self.dialog else { return None };
        Some((server.clone(), To::Wipe { learned: *learned }))
    }
}

/// Of a server on this computer.
pub fn wipe_failed(server: Option<(&Computer, &Server)>) -> String {
    let words = server.and_then(|(_, own)| Window::terrain_of(own)).map(|own| own.words()).unwrap_or_default();
    format!("{words}.wipeFailed")
}
