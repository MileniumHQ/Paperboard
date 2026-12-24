//! Photos in a window: those of every computer, the last one first.
use paper::{everywhere::key, *};

use super::Which;
use crate::{
    WORDS,
    window::{Act, Computer, Window, icon, row},
    words::{FACTS, FILE, PHOTOS, SQUARE, STARRED},
};

impl Window {
    /// How many are chosen now. With the last one gone, a press opens a photo again.
    pub fn counted(&mut self, count: usize) {
        (self.choosing, self.count) = (count > 0, count);
    }

    pub fn photos(&self, computers: &[Computer]) -> Vec<Node> {
        let (away, here): (Vec<_>, Vec<_>) = computers.iter().partition(|own| own.away.is_some());
        let list = format!("{PHOTOS}/{}", serde_json::to_string(&Which::All).expect("which photos is JSON"));
        let on_each = |what: &str| here.iter().map(|own| key(&own.info.id, what)).collect();
        let empty =
            PaperEmptyState { icon: "photo_library".into(), title: self.say("photos.empty"), description: self.say("photos.emptyNote"), ..Default::default() };
        let view = PaperFileView {
            key: PHOTOS.into(),
            label: self.say("photos.title"),
            sources: on_each(FILE),
            facts: on_each(FACTS),
            squares: on_each(SQUARE),
            lists: on_each(&list),
            mode: FileViewMode::Photos,
            headings: FileHeadings::Month,
            choosing: self.choosing,
            on_count: Action::new(Act::Counted),
            on_open: Action::new(Act::Open),
            on_delete: Action::new(Act::Trash),
            on_copy: Action::new(Act::Copy),
            on_undo: Action::new(Act::Undo),
            file_menu: self.photo_menu(1),
            several_menu: self.photo_menu(2),
            file_tools: self.file_tools(),
            empty: nodes![empty],
            ..Default::default()
        };
        let mut children = nodes![self.photo_bar()];
        if !away.is_empty() {
            children.push(self.away_note(&away));
        }
        children.push(view.into());
        children
    }

    fn photo_bar(&self) -> Node {
        let title = |words| PaperBreadcrumbs {
            key: "way".into(),
            label: self.say("photos.title"),
            items: vec![Crumb { value: String::new(), label: words }],
            ..Default::default()
        };
        let space = |children| PaperFlex { grow: true, children, ..Default::default() };
        let children = if self.choosing {
            let words = match self.count {
                0 => self.say("photos.choose"),
                count => WORDS.get(&self.lang, "photos.selected", &[("count", &count)]),
            };
            let of_chosen = |key: &str, symbol: &str, words: &str, act: Act| PaperButton {
                of: PHOTOS.into(),
                disabled: self.count == 0,
                ..self.tool(key, symbol, words, act)
            };
            nodes![
                self.tool("stop choosing", "close", "common.cancel", Act::Choosing(false)),
                space(nodes![title(words)]),
                of_chosen("download", "download", "files.download", Act::Download),
                of_chosen("trash", "delete", "files.trash", Act::Trash)
            ]
        } else {
            let choose = PaperButton {
                key: "choose".into(),
                size: ControlSize::Small,
                variant: PaperButtonVariant::Text,
                on_click: Action::new(Act::Choosing(true)),
                children: nodes![self.say("photos.select")],
                ..Default::default()
            };
            nodes![space(nodes![title(self.say("photos.title"))]), choose]
        };
        PaperFlex { key: "bar".into(), padding: PaperSpacing::Half, ..row(PaperSpacing::Half, children) }.into()
    }

    fn photo_menu(&self, count: usize) -> Vec<Node> {
        let mut items = Vec::new();
        if count == 1 {
            items.extend(nodes![self.item("visibility", "files.open", "Enter", Act::Open), self.item("folder", "files.reveal", "", Act::Reveal)]);
        }
        let star = |on: bool, words: &str| PaperContextMenuItem { tag: STARRED.into(), untagged: on, ..self.item("star", words, "", Act::Star(on)) };
        items.extend(nodes![
            self.item("download", if count == 1 { "files.download" } else { "files.downloadZip" }, "", Act::Download),
            star(true, "starred.add"),
            star(false, "starred.remove"),
            self.item("content_copy", "files.copy", "Mod+C", Act::Copy),
            PaperSeparator::default(),
            PaperContextMenuItem { danger: true, ..self.item("delete", "files.trash", "Delete", Act::Trash) }
        ]);
        items
    }

    /// Says that what's shown isn't all there is.
    fn away_note(&self, away: &[&Computer]) -> Node {
        let names: Vec<_> = away.iter().map(|own| own.info.name.as_str()).collect();
        let children = WORDS.get(&self.lang, "search.away", &[("computers", &names.join(", "))]);
        let note = PaperText { preset: PaperTextPreset::Caption, color: Some(PaperColor::TextMuted), children, ..Default::default() };
        let children = nodes![PaperIcon { color: Some(PaperColor::TextMuted), ..icon("cloud_off") }, note];
        PaperFlex { key: "away".into(), padding: PaperSpacing::Half, padding_x: Some(PaperSpacing::Full), ..row(PaperSpacing::Half, children) }.into()
    }
}
