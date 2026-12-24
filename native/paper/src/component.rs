//! PaperUI's components, as a panel describes them. Names and props are PaperUI's own
//! (`packages/paperui`): the web library is one way to draw this, and `paperui` here is another.
//!
//! On the wire a component is `{"PaperButton":{..props}}`, with any prop left out having PaperUI's
//! default, and `{"Text":"Close"}` is the text between two tags.
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

use crate::names::*;

/// What a handler prop (`onClick`) holds: any JSON of the panel's choosing. Using the component
/// sends it back unchanged, so a panel can put an enum of its own in here.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Action(Option<Value>);

impl Action {
    pub fn new(action: impl Serialize) -> Self {
        // Fails only for a map whose keys aren't text, which is a mistake in the panel
        Self(Some(serde_json::to_value(action).expect("an action has to be JSON")))
    }

    pub fn is_none(&self) -> bool {
        self.0.is_none()
    }

    pub fn read<T: DeserializeOwned>(self) -> serde_json::Result<T> {
        serde_json::from_value(self.0.unwrap_or_default())
    }
}

macro_rules! components {
    ($($name:ident),* $(,)?) => {
        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
        pub enum Node {
            Text(String),
            $($name($name),)*
        }
        $(impl From<$name> for Node {
            fn from(component: $name) -> Self { Self::$name(component) }
        })*
    };
}

components! {
    PaperFlex, PaperCard, PaperSeparator, PaperText, PaperIcon, PaperBadge, PaperLoader,
    PaperEmptyState, PaperButton, PaperToggle, PaperInput, PaperList, PaperListItem,
    PaperListLabel, PaperModal, PaperContextMenu, PaperContextMenuItem, PaperContextMenuHeader,
    PaperTerminal, PaperQuote, PaperPage, PaperSectionHeader,
}

impl From<&str> for Node {
    fn from(text: &str) -> Self {
        Self::Text(text.into())
    }
}

impl From<String> for Node {
    fn from(text: String) -> Self {
        Self::Text(text)
    }
}

/// Children of any kind, in order: `nodes![icon, "Close"]`.
#[macro_export]
macro_rules! nodes {
    ($($child:expr),* $(,)?) => { vec![$($crate::Node::from($child)),*] };
}

macro_rules! props {
    ($($(#[$note:meta])* $name:ident { $($(#[$about:meta])* $prop:ident: $kind:ty,)* })*) => {
        $($(#[$note])*
        #[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
        #[serde(default, rename_all = "camelCase")]
        pub struct $name { $($(#[$about])* pub $prop: $kind,)* })*
    };
}

macro_rules! choices {
    ($($name:ident { $first:ident $(, $rest:ident)* $(,)? })*) => {
        $(#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        pub enum $name { #[default] $first, $($rest),* })*
    };
}

// The first one is the default
choices! {
    FlexDirection { Column, Row }
    Align { Stretch, Start, Center, End }
    Justify { Start, Center, End, SpaceBetween }
    Direction { Vertical, Horizontal }
    ControlSize { Medium, Tiny, Small, Large }
    ModalSize { Medium, Small, Large, Full }
    CardSurface { Front, Frontest, Back, Element, Transparent }
    TextFamily { Body, Code }
    InputType { Text, Password, Search }
    ListVariant { Separated, Menu }
}

props! {
    PaperFlex {
        key: String,
        direction: FlexDirection,
        align: Align,
        justify: Justify,
        background: Option<PaperBackgroundSurface>,
        gap: PaperSpacing,
        padding: PaperSpacing,
        padding_x: Option<PaperSpacing>,
        padding_y: Option<PaperSpacing>,
        width: Option<PaperSize>,
        /// Takes the room its siblings leave.
        grow: bool,
        scrollable: bool,
        children: Vec<Node>,
    }
    /// What a view holds that's read from top to bottom: a column in its middle, which scrolls.
    PaperPage {
        key: String,
        children: Vec<Node>,
    }
    /// Over a list or a card. Its children stand at its end.
    PaperSectionHeader {
        icon: String,
        title: String,
        children: Vec<Node>,
    }
    PaperCard {
        key: String,
        surface: CardSurface,
        padding: Option<PaperSpacing>,
        gap: PaperSpacing,
        accent: Option<PaperRole>,
        on_click: Action,
        children: Vec<Node>,
    }
    PaperSeparator {
        direction: SeparatorDirection,
    }
    PaperText {
        preset: PaperTextPreset,
        /// A step of `text-size-*`, over the preset's.
        size: Option<u8>,
        weight: Option<u16>,
        family: TextFamily,
        color: Option<PaperColor>,
        /// One line, ending in an ellipsis.
        truncate: bool,
        inset: bool,
        align: Align,
        children: String,
    }
    PaperIcon {
        /// A Material Symbol's name.
        symbol: String,
        color: Option<PaperColor>,
        /// What it means, when nothing beside it says so.
        label: String,
    }
    PaperBadge {
        variant: PaperBadgeVariant,
        icon: String,
        children: String,
    }
    PaperLoader {
        loader_status: LoaderStatus,
        size: ControlSize,
        percent: Option<f32>,
        label: String,
        centered: bool,
    }
    /// A notice among what it's about.
    PaperQuote {
        variant: Option<PaperRole>,
        icon: String,
        title: String,
        children: Vec<Node>,
    }
    PaperEmptyState {
        icon: String,
        title: String,
        description: String,
        children: Vec<Node>,
    }
    PaperButton {
        key: String,
        size: ControlSize,
        variant: PaperButtonVariant,
        /// A square one, holding only a `PaperIcon`.
        icon: bool,
        full_width: bool,
        disabled: bool,
        busy: bool,
        done: bool,
        /// Said on hover, and to a screen reader.
        title: String,
        on_click: Action,
        children: Vec<Node>,
    }
    PaperToggle {
        key: String,
        checked: bool,
        disabled: bool,
        title: String,
        /// Sent with whether it's on now.
        on_change: Action,
    }
    /// Keeps what's typed itself: `value` replaces it only when it changes here.
    PaperInput {
        key: String,
        value: String,
        label: String,
        placeholder: String,
        icon: String,
        size: ControlSize,
        r#type: InputType,
        full_width: bool,
        auto_focus: bool,
        disabled: bool,
        error: String,
        /// Sent with the text, at each change.
        on_input: Action,
        /// Sent with the text, at Enter.
        on_submit: Action,
    }
    PaperList {
        key: String,
        direction: Direction,
        variant: ListVariant,
        /// The chosen item's `value`.
        value: String,
        compact: bool,
        borderless: bool,
        standalone: bool,
        full_width: bool,
        scrollable: bool,
        /// Takes the room its siblings leave.
        flex: bool,
        /// Sent with the chosen item's `value`.
        on_value_change: Action,
        /// Items can be dragged. Sent with every `value`, in the new order.
        on_reorder: Action,
        children: Vec<Node>,
    }
    PaperListItem {
        value: String,
        icon: String,
        loader_status: Option<LoaderStatus>,
        title: String,
        description: String,
        /// A dot in this color before the description. New in this version: v0.5's app drew its own.
        status: Option<PaperRole>,
        disabled: bool,
        on_click: Action,
        /// Shows a close button.
        on_closed: Action,
        on_context_menu: Action,
        children: String,
        /// Controls at the end of the row.
        actions: Vec<Node>,
    }
    PaperListLabel {
        children: String,
    }
    PaperModal {
        key: String,
        title: String,
        icon: String,
        size: ModalSize,
        on_close: Action,
        children: Vec<Node>,
        footer: Vec<Node>,
    }
    /// Opens under the component whose key is `target`, or at the pointer without one.
    PaperContextMenu {
        key: String,
        target: String,
        on_close: Action,
        children: Vec<Node>,
    }
    PaperContextMenuItem {
        icon: String,
        description: String,
        keybind: String,
        danger: bool,
        disabled: bool,
        checked: bool,
        on_click: Action,
        children: String,
    }
    PaperContextMenuHeader {
        children: String,
    }
    /// A terminal's screen, drawn from what arrives on `stream`. What's typed goes back on it.
    /// New in this version: v0.5's web library had none, and its Terminal panel drew its own.
    PaperTerminal {
        key: String,
        stream: u32,
        focused: bool,
        /// At a prompt that runs each line of a paste as it lands, so a paste of several is asked about.
        confirm_paste: bool,
        on_focus: Action,
        /// What its menu has besides its own copy, paste and find.
        menu: Vec<Node>,
    }
}

choices! {
    SeparatorDirection { Horizontal, Vertical }
}
