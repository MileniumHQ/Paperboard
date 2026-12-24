//! The page of collections: a row of each kind, or all of one kind.
use paper::*;

use super::{
    made::{Collection, Section},
    shown::{json, name_of},
};
use crate::{
    WORDS,
    window::{Act, Menu, Window},
};

/// A row has so many. The rest are behind "See All".
const ROW: usize = 12;
/// A row with fewer has nothing more to see.
const FEW: usize = 6;

impl Window {
    pub(super) fn collections(&self) -> Node {
        let page = &self.photos;
        let middle = |inside: Node| {
            let children = vec![inside];
            Node::from(PaperFlex { key: "none".into(), grow: true, justify: Justify::Center, align: Align::Center, children, ..Default::default() })
        };
        if page.is_empty() {
            return middle(match page.is_known() {
                true => {
                    let (title, description) = (self.say("photos.empty"), self.say("photos.emptyNote"));
                    PaperEmptyState { icon: "photo_library".into(), title, description, ..Default::default() }.into()
                }
                false => PaperLoader { loader_status: LoaderStatus::Indeterminate, label: self.say("photos.looking"), ..Default::default() }.into(),
            });
        }
        if let Some(section) = page.section {
            let children = page.all(section).map(|own| self.card(own)).collect();
            let grid = PaperGrid { key: "all".into(), min: Some(PaperSize::FieldWide), even: true, children, ..Default::default() };
            return PaperPage { key: format!("{section:?}"), width: PageWidth::Wide, children: nodes![grid], ..Default::default() }.into();
        }
        let mut children: Vec<Node> = page.troubles().into_iter().map(|why| self.trouble(why)).collect();
        for section in [Section::Days, Section::Albums, Section::Trips, Section::Places] {
            let cards: Vec<_> = page.all(section).take(ROW).map(|own| self.card(own)).collect();
            let inside: Node = match (cards.is_empty(), section) {
                (false, _) => PaperGrid { min: Some(PaperSize::FieldWide), across: true, children: cards, ..Default::default() }.into(),
                (true, Section::Albums) => {
                    let hint = PaperText { preset: PaperTextPreset::Hint, children: self.say("albums.none"), ..Default::default() };
                    PaperFlex { padding_x: Some(PaperSpacing::Full), children: nodes![hint], ..Default::default() }.into()
                }
                (true, _) => continue,
            };
            let more = (page.all(section).count() > FEW).then(|| PaperButton {
                key: "all".into(),
                size: ControlSize::Small,
                variant: PaperButtonVariant::Text,
                on_click: Action::new(Act::Section(Some(section))),
                children: nodes![self.say("collections.seeAll")],
                ..Default::default()
            });
            children.push(self.section(section, more.into_iter().map(Node::from).collect(), inside));
        }
        let lists: Vec<_> = [Section::Kinds, Section::More].into_iter().filter_map(|section| self.list_of(section)).collect();
        children.push(PaperGrid { key: "lists".into(), min: Some(PaperSize::CardMin), fit: true, children: lists, ..Default::default() }.into());
        let all = PaperFlex { gap: PaperSpacing::Double, children, ..Default::default() };
        PaperPage { key: "collections".into(), width: PageWidth::Wide, children: nodes![all], ..Default::default() }.into()
    }

    fn section(&self, section: Section, tools: Vec<Node>, inside: Node) -> Node {
        let header = PaperSectionHeader { title: self.say(name_of(section)), children: tools, ..Default::default() };
        PaperFlex { key: format!("{section:?}"), gap: PaperSpacing::Half, children: nodes![header, inside], ..Default::default() }.into()
    }

    fn list_of(&self, section: Section) -> Option<Node> {
        let item = |own: &Collection| {
            let count =
                PaperText { size: Some(2), color: Some(PaperColor::TextMuted), children: lang::grouped(&self.lang, own.count as u64), ..Default::default() };
            Node::from(PaperListItem {
                value: json(&own.which),
                icon: own.icon.into(),
                on_click: Action::new(Act::Photos(own.which.clone())),
                children: own.name.clone(),
                actions: nodes![count],
                ..Default::default()
            })
        };
        let children: Vec<_> = self.photos.all(section).map(item).collect();
        let list = PaperList { standalone: true, full_width: true, children, ..Default::default() };
        (!list.children.is_empty()).then(|| self.section(section, Vec::new(), list.into()))
    }

    fn card(&self, own: &Collection) -> Node {
        let count = WORDS.get(&self.lang, "photos.count", &[("count", &own.count)]);
        PaperMediaCard {
            key: json(&own.which),
            tiles: own.covers.clone(),
            title: own.name.clone(),
            subtitle: [own.note.as_str(), &count].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · "),
            on_click: Action::new(Act::Photos(own.which.clone())),
            on_context_menu: own.album.clone().map_or_else(Action::default, |album| Action::new(Act::Menu(Menu::Album(album, false)))),
            ..Default::default()
        }
        .into()
    }

    fn trouble(&self, why: String) -> Node {
        PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title: self.say("albums.unreadable"), children: nodes![why] }.into()
    }

    /// The albums that photos can be put in.
    pub(super) fn album_list(&self) -> Option<Node> {
        let item = |own: &Collection| {
            let album = own.album.clone()?;
            Some(Node::from(PaperListItem {
                value: album.id.clone(),
                icon: own.icon.into(),
                description: WORDS.get(&self.lang, "photos.count", &[("count", &own.count)]),
                on_click: Action::new(Act::PutIn(album)),
                children: own.name.clone(),
                ..Default::default()
            }))
        };
        let children: Vec<_> = self.photos.all(Section::Albums).filter_map(item).collect();
        (!children.is_empty()).then(|| PaperList { key: "albums".into(), standalone: true, full_width: true, children, ..Default::default() }.into())
    }
}
