//! Files: how they're shown, chosen, renamed, and dragged to where they go.
mod browser;
mod fetch;
mod glyph;
mod ink;
mod kind;
mod listing;
mod photos;
mod preview;
mod shape;
mod view;

pub(crate) use preview::document;

use std::{path::PathBuf, rc::Rc, time::Duration};

use gpui::{prelude::FluentBuilder, *};
use paper::{FileKind, FileRef};

use crate::{
    FONT,
    tokens::{self as t, Theme},
};

pub use browser::{Does, FileBrowser, Menu, Shown, dot};
pub use fetch::Fetches;
pub use ink::Language;
pub(crate) use photos::photos_edge;
pub(crate) use shape::NARROW;
pub use view::{FileView, Filling};

/// Files held over a folder for this long open it.
pub const SPRING: Duration = Duration::from_millis(900);

/// Files of the computer that this window is on, for the panel.
pub enum Handed {
    /// Someone has yet to choose them: files, or a folder.
    Pick(FileKind),
    Paths(Vec<PathBuf>),
    /// One that isn't on a disk, by its name.
    Bytes(String, Vec<u8>),
}

/// Some of a file view's, on their way to where they're let go.
#[derive(Clone)]
pub struct Carried {
    pub files: Rc<[FileRef]>,
    pub words: SharedString,
    /// How far into the file the pointer went down.
    pub at: Point<Pixels>,
}

impl Carried {
    /// What letting go over this folder would do: true for a copy, false for a move, and `None`
    /// when it can't be done. `list` is the one the folder is in, as far as that's known.
    pub fn copies(&self, folder: &str, list: Option<&str>, moves: bool, held: Modifiers) -> Option<bool> {
        let own = || self.files.iter().filter(|file| Some(file.list.as_str()) == list);
        let is_in = |file: &FileRef| folder == file.path || folder.strip_prefix(&file.path).is_some_and(|rest| rest.starts_with('/'));
        if own().any(is_in) {
            return None;
        }
        let mac = cfg!(target_os = "macos");
        let copies = if held.alt || (held.control && !mac) {
            true
        } else if if mac { held.platform } else { held.shift } {
            false
        } else {
            !moves
        };
        let parent = |file: &FileRef| file.path.rsplit_once('/').map_or("", |(parent, _)| parent).to_string();
        // Nothing moves to where it is
        (copies || own().all(|file| parent(file) != folder)).then_some(copies)
    }
}

impl Render for Carried {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        let own = div()
            .px(px(t::UIGAP))
            .py(px(t::UIGAP_HALF))
            .rounded(px(t::BORDER_RADIUS))
            .font_family(FONT)
            .text_size(px(t::TEXT_SIZE_3))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(theme.text)
            .bg(theme.surface_raised)
            .border_1()
            .border_color(theme.border)
            .when(!theme.dark, |own| own.shadow_md())
            .whitespace_nowrap()
            .child(self.words.clone());
        // Beside the pointer, wherever on the file that is
        div().pl(self.at.x + px(t::UIGAP)).pt(self.at.y + px(t::UIGAP)).child(own)
    }
}
