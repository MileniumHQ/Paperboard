//! What the widgets of all panels have in common. A panel draws each on its line, as it draws a window.
use crate::{Action, ControlSize, Node, PaperButton, PaperIcon, ViewMessage, WidgetAsk, nodes};

/// One that Home shows, here or on another computer.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Shown {
    pub lang: String,
    pub ask: WidgetAsk,
}

impl Shown {
    /// What was chosen for it, or nothing.
    pub fn option(&self, id: &str) -> &str {
        self.ask.options.get(id).map_or("", String::as_str)
    }

    pub fn is_wide(&self) -> bool {
        self.ask.size.w > 1
    }

    pub fn is_tall(&self) -> bool {
        self.ask.size.h > 1
    }
}

/// Shows the panel itself.
pub fn open() -> ViewMessage {
    ViewMessage::Open { panel: String::new(), at: String::new(), with: None }
}

/// One under a message.
pub fn button(words: impl Into<Node>, on_click: Action) -> PaperButton {
    PaperButton { size: ControlSize::Tiny, on_click, children: vec![words.into()], ..Default::default() }
}

/// One beside the title, which there's only room for as an icon.
pub fn icon_button(symbol: &str, title: String, on_click: Action) -> PaperButton {
    let children = nodes![PaperIcon { symbol: symbol.into(), ..Default::default() }];
    PaperButton { size: ControlSize::Tiny, icon: true, title, on_click, children, ..Default::default() }
}
