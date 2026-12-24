//! Making albums, and what they're called.
use folders::short;
use paper::*;

use super::AlbumInfo;
use crate::{
    WORDS,
    window::{Act, Window},
};

impl Window {
    pub fn album_menu(&self, album: &AlbumInfo) -> Vec<Node> {
        nodes![
            self.item("edit", "files.rename", "", Act::AskRenameAlbum(album.clone())),
            PaperContextMenuItem { danger: true, ..self.item("delete", "albums.delete", "", Act::AskDeleteAlbum(album.clone())) }
        ]
    }

    fn album_name(&self, words: &str, name: &str, act: Act) -> PaperInput {
        PaperInput {
            key: "name".into(),
            label: self.say(words),
            placeholder: self.say("albums.name"),
            value: name.into(),
            full_width: true,
            auto_focus: true,
            on_input: Action::new(Act::AlbumName),
            on_submit: Action::new(act),
            ..Default::default()
        }
    }

    fn do_it(&self, name: &str, words: &str, act: Act) -> PaperButton {
        PaperButton {
            key: "do it".into(),
            variant: PaperButtonVariant::Primary,
            disabled: name.trim().is_empty(),
            on_click: Action::new(act),
            children: nodes![self.say(words)],
            ..Default::default()
        }
    }

    /// Which album these go in: one there is, or a new one.
    pub fn add_dialog(&self, count: usize, name: &str) -> Node {
        let field = PaperFlex { grow: true, children: nodes![self.album_name("albums.new", name, Act::MakeAlbum)], ..Default::default() };
        let children = nodes![field, self.do_it(name, "albums.create", Act::MakeAlbum)];
        let new = PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap: PaperSpacing::Half, children, ..Default::default() };
        let mut children = nodes![new];
        children.extend(self.album_list());
        PaperModal {
            key: "to album".into(),
            title: WORDS.get(&self.lang, "albums.addTitle", &[("count", &count)]),
            size: ModalSize::Small,
            on_close: Action::new(Act::CloseDialog),
            children: nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }],
            ..Default::default()
        }
        .into()
    }

    pub fn rename_dialog(&self, name: &str) -> Node {
        let cancel = PaperButton {
            key: "cancel".into(),
            variant: PaperButtonVariant::Text,
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        };
        PaperModal {
            key: "rename album".into(),
            title: self.say("albums.renameTitle"),
            size: ModalSize::Small,
            on_close: Action::new(Act::CloseDialog),
            children: nodes![self.album_name("albums.name", name, Act::RenameAlbum)],
            footer: nodes![cancel, self.do_it(name, "files.rename", Act::RenameAlbum)],
            ..Default::default()
        }
        .into()
    }

    pub fn added(&self, count: usize, name: &str) -> String {
        WORDS.get(&self.lang, "albums.added", &[("count", &count), ("name", &short(name))])
    }
}
