//! PaperUI's components, as a panel describes them. Names and props are PaperUI's own
//! (`packages/paperui`): the web library is one way to draw this, and `paperui` here is another.
//!
//! On the wire a component is `{"PaperButton":{..props}}`, with any prop left out having PaperUI's
//! default, and `{"Text":"Close"}` is the text between two tags.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

use crate::{message::WidgetSize, names::*};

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
        #[allow(clippy::large_enum_variant, reason = "a tree has few of the large ones")]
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
    PaperEmptyState, PaperButton, PaperToggle, PaperInput, PaperStyledInput, PaperList, PaperListItem,
    PaperListAction, PaperListLabel, PaperModal, PaperContextMenu, PaperContextMenuItem, PaperContextMenuSub, PaperContextMenuHeader,
    PaperTerminal, PaperQuote, PaperPage, PaperSectionHeader, PaperPageHeader, PaperGrid,
    PaperMediaCard, PaperAvatar, PaperStatTile, PaperCopyButton, PaperConsole, PaperLink, PaperSelector,
    PaperSelectorItem, PaperSelectMenu, PaperSelectMenuItem, PaperProgress, PaperPanel, PaperSplit,
    PaperChip, PaperSettingList, PaperSettingItem, PaperRange, PaperFileBar, PaperFileView,
    PaperPlaces, PaperCheckbox, PaperError, PaperLoaderGroup, PaperWizardStep,
    PaperMarkdown, PaperImage, PaperGallery, PaperTable, PaperTableRow, PaperSwatch, PaperFileBrowser, PaperPageBar, PaperButtonGroup, PaperAside,
    PaperTabs, PaperCode, PaperCollapsible, PaperMap, PaperWidgetGrid, PaperWidgetTile, PaperWidgetGallery,
    PaperWidgetPreview, PaperWidget, PaperWidgetDot, PaperWidgetStat, PaperWidgetStats, PaperWidgetRows, PaperWidgetMessage,
    PaperWidgetRing, PaperWidgetTrend, PaperWidgetDrop, PaperClock, PaperStripes,
}

impl Node {
    /// This one, and those in it, except for what's in a menu or dialog.
    pub fn each<'a>(&'a self, see: &mut impl FnMut(&'a Self)) {
        see(self);
        let children = match self {
            Self::PaperFlex(own) => &own.children,
            Self::PaperCard(own) => &own.children,
            Self::PaperPage(own) => &own.children,
            Self::PaperGrid(own) => &own.children,
            Self::PaperPanel(own) => &own.children,
            Self::PaperSplit(own) => &own.children,
            Self::PaperPlaces(own) => &own.children,
            Self::PaperWizardStep(own) => &own.children,
            Self::PaperAside(own) => &own.children,
            Self::PaperTabs(own) => &own.children,
            Self::PaperImage(own) => &own.children,
            Self::PaperWidgetGrid(own) => {
                own.children.iter().chain(&own.gallery).for_each(|child| child.each(see));
                return;
            }
            Self::PaperWidgetTile(own) => &own.children,
            Self::PaperWidgetGallery(own) => &own.children,
            Self::PaperWidgetPreview(own) => &own.children,
            Self::PaperWidget(own) => &own.children,
            _ => return,
        };
        children.iter().for_each(|child| child.each(see));
    }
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
    ($($(#[$note:meta])* $name:ident { $first:ident $(, $rest:ident)* $(,)? })*) => {
        $($(#[$note])* #[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        pub enum $name { #[default] $first, $($rest),* })*
    };
}

// The first one is the default
choices! {
    FlexDirection { Column, Row }
    Align { Stretch, Start, Center, End, Baseline }
    Justify { Start, Center, End, SpaceBetween }
    Direction { Vertical, Horizontal }
    ControlSize { Medium, Tiny, Small, Large }
    ShownIn { Window, Browser }
    ModalSize { Medium, Small, Large, Full }
    CardSurface { Front, Frontest, Back, Element, Transparent }
    TextFamily { Body, Code, Rounded }
    InputType { Text, Password, Search, Number, Url, Symbol }
    ListVariant { Separated, Menu }
    PageWidth { Normal, Wide, Full, Photos }
    MenuPlacement { Below, BelowRight }
    PageFill { Never, Wide, Always }
    AvatarSize { Medium, Small, Large, Xlarge }
    AvatarShape { Circle, Square, Sharp }
    FileViewMode { Icons, List, Photos }
    FileHeadings { Month, Moment, Nothing }
    /// What's in the bar over files, or in one under it: a line that says something, or chips in a row that's scrolled across.
    FileBarRow { Tools, Note, Chips }
    FileSortKey { Name, Modified, Size, Kind }
    FileKind { File, Folder }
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
        height: Option<PaperSize>,
        /// Children that don't fit beside each other go under each other.
        wrap: bool,
        /// Takes the room its siblings leave.
        grow: bool,
        /// The same up to this, or without an end where the view is as narrow as a phone.
        up_to: Option<PaperSize>,
        /// It grows from what's in it, this many times as much as a sibling with one, and has at least `min_width`.
        share: Option<u8>,
        min_width: Option<PaperSize>,
        /// It's at least so tall, whatever is in it.
        min_height: Option<PaperSize>,
        /// Down, or across when it's a row.
        scrollable: bool,
        /// It's shown from its end, and stays there when something comes after that, unless someone scrolled away. It goes
        /// back there once this is another number.
        at_end: Option<u32>,
        /// A line is between its children, which share the room. With two it can be dragged. On a phone they're over
        /// each other.
        panes: bool,
        /// Nothing in it can be used, and it's faint.
        inert: bool,
        children: Vec<Node>,
    }
    /// What a view holds that's read from top to bottom: a column in its middle, which scrolls. For `Photos` it's
    /// as wide as the view, and begins where photos and their bar have their headings.
    PaperPage {
        key: String,
        width: PageWidth,
        /// The column is just as tall as the view, and what's in it scrolls by itself: always, or only
        /// where it's wider than a phone.
        fill: PageFill,
        children: Vec<Node>,
    }
    /// A menu, and beside it what's chosen there. Where there's no room for both, the menu has it
    /// all and what's chosen covers it. The window sees to that, and to the way back, by itself.
    PaperPanel {
        key: String,
        /// A `PaperList` that's a menu. When it's `Horizontal`, it's a strip over what's chosen instead where there's
        /// no room for both, as in a dialog.
        menu: Vec<Node>,
        children: Vec<Node>,
    }
    /// A list, and beside it what's chosen there. Where there's no room for both, the list has it
    /// all, and what's chosen covers it while `detail_active`.
    PaperSplit {
        key: String,
        side: Vec<Node>,
        detail_active: bool,
        /// Of what covers the list.
        detail_title: String,
        /// Someone goes back to the list.
        on_detail_close: Action,
        children: Vec<Node>,
    }
    /// Where someone is in the panel, from its top: a server, a folder. The bar over the panel names
    /// them after it, and then what's chosen in a `PaperPanel` and a `PaperSplit` that are in it.
    PaperPlaces {
        key: String,
        places: Vec<Place>,
        children: Vec<Node>,
    }
    /// Something with a list at its end that says what's shown there. Where there's no room for both, the list is
    /// over it, and no taller than a third.
    PaperAside {
        key: String,
        children: Vec<Node>,
        /// A `PaperList`.
        aside: Vec<Node>,
    }
    /// Tabs along the top of what they open, or down its side. On a phone, and where the side has no room for them,
    /// they're always along the top. The window sees to that, and to the button that turns them, by itself.
    PaperTabs {
        key: String,
        /// They're down the side.
        vertical: bool,
        /// Its button is pressed.
        on_turn: Action,
        /// A `PaperList`.
        tabs: Vec<Node>,
        /// Small buttons after them.
        tools: Vec<Node>,
        children: Vec<Node>,
    }
    /// The name of a page. Its children stand at its end.
    PaperPageHeader {
        icon: String,
        title: String,
        subtitle: String,
        /// A dot in this color before the subtitle.
        status: Option<PaperRole>,
        children: Vec<Node>,
    }
    /// Columns of one width: as many as fit, or `columns`.
    PaperGrid {
        key: String,
        /// The narrowest a column may be.
        min: Option<PaperSize>,
        columns: Option<u8>,
        /// That many instead where the view is as narrow as a phone.
        phone: Option<u8>,
        /// Fewer children than columns share the whole row.
        fit: bool,
        /// Every row is as tall as the tallest, as for a sheet of `PaperMediaCard`s.
        even: bool,
        /// One row, each `min` wide. It's scrolled across, on past the edges of the page it's in.
        across: bool,
        /// Between them. `Full` unless this says otherwise.
        gap: Option<PaperSpacing>,
        children: Vec<Node>,
    }
    /// Over a list or a card. Its children stand at its end.
    PaperSectionHeader {
        icon: String,
        title: String,
        /// Instead of an icon, a picture as a `PaperIcon`.
        front: Vec<Node>,
        /// How many there are of what's under it.
        count: Option<u32>,
        /// It begins where the page does, in the color of its text.
        quiet: bool,
        children: Vec<Node>,
    }
    PaperCard {
        key: String,
        surface: CardSurface,
        /// A card has some unless this says otherwise.
        padding: Option<PaperSpacing>,
        gap: PaperSpacing,
        accent: Option<PaperRole>,
        /// Takes the room its siblings leave, but no less than `min_height`.
        flex: bool,
        /// It's as tall as what's in it, but no taller than the room there is. Then that scrolls by itself.
        shrink: bool,
        min_height: Option<PaperSize>,
        on_click: Action,
        children: Vec<Node>,
    }
    /// A card with a picture along its top.
    PaperMediaCard {
        key: String,
        /// A picture, by its name (`ViewMessage::AskPicture`).
        banner: String,
        /// Another one for the dark theme.
        banner_dark: String,
        /// Of a picture that's too tall, its top is shown.
        banner_top: bool,
        /// Pictures beside that one, by their names too. Up to four are shown.
        banners: Vec<String>,
        /// Or small pictures that make it up together, by what's fetched. Up to four are shown.
        tiles: Vec<String>,
        /// There's nothing around it, and the first of those is a circle over the title, as for a person. `symbol`
        /// is in it until that's there.
        round: bool,
        /// What the banner shows.
        banner_alt: String,
        /// In the banner's place, until there's a picture.
        instead: Vec<Node>,
        icon: Vec<Node>,
        /// Instead of that, a picture by its name, or a symbol until there's one.
        picture: String,
        symbol: String,
        /// That picture has a shape of its own: it's larger, and nothing is around it.
        plain_icon: bool,
        /// A short line over the title.
        overline: String,
        overline_icon: String,
        title: String,
        subtitle: String,
        /// Each of those is on one line, ending in an ellipsis.
        truncate: bool,
        description: String,
        badge: Vec<Node>,
        footer_left: Vec<Node>,
        footer_right: Vec<Node>,
        disabled: bool,
        /// Of cards to choose from, whether it's the chosen one.
        selected: Option<bool>,
        /// It stands out from the page unless this says otherwise.
        effect: Option<bool>,
        on_click: Action,
        on_context_menu: Action,
    }
    PaperAvatar {
        key: String,
        /// A picture, by its name.
        src: String,
        /// Or a small picture, by what's fetched.
        tile: String,
        alt: String,
        size: AvatarSize,
        shape: AvatarShape,
        /// Shown without a picture, and until it's there.
        fallback_icon: String,
        /// Of that icon, and of what's behind it.
        accent: Option<PaperRole>,
        /// As a button's.
        picks: Option<FileKind>,
        /// What a press on it does, for `on_edit`.
        edit_label: String,
        on_edit: Action,
        on_context_menu: Action,
    }
    /// One thing worth knowing at a glance.
    PaperStatTile {
        icon: String,
        label: String,
        value: String,
        tone: Option<PaperRole>,
        /// How much that is of the most it can be.
        meter: Option<PaperProgress>,
    }
    PaperSeparator {
        direction: SeparatorDirection,
        /// Without room around it, from end to end.
        flush: bool,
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
        /// Words that are too long go on in the next line.
        break_word: bool,
        /// It's only there where the view is wider than a phone.
        wide: bool,
        inset: bool,
        align: Align,
        /// May have looks of its own (`styled`).
        children: String,
        /// How the colors of those looks are drawn.
        colors: Vec<StyledColor>,
    }
    /// Code in a box, with a button that copies it.
    PaperCode {
        /// A line that's too long goes on below, and isn't scrolled to.
        wrap: bool,
        children: String,
    }
    PaperIcon {
        /// A Material Symbol's name.
        symbol: String,
        /// A picture instead, by its name (`ViewMessage::AskPicture`).
        src: String,
        /// Also a picture's: all that's drawn of it is its shape.
        color: Option<PaperColor>,
        /// Instead of the one that what it's in gives it.
        size: Option<ControlSize>,
        /// Or as large as a step of `text-size-*`.
        text_size: Option<u8>,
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
        /// A short line under the label, such as how much of a download is here.
        subtitle: String,
        centered: bool,
    }
    /// What someone wrote for a page on the web, as Markdown with HTML in it.
    PaperMarkdown {
        text: String,
        /// The names of the pictures in it, by their address. The others aren't shown.
        pictures: BTreeMap<String, String>,
    }
    /// A picture as large as it is, or as wide as the room there is. New in this version.
    PaperImage {
        /// By its name, and another one for the dark theme.
        src: String,
        dark: String,
        /// How many of its pixels are one here, as for a screenshot of a sharp screen.
        scale: Option<u8>,
        /// What it shows.
        alt: String,
        /// Nothing is around it.
        plain: bool,
        /// Then its corners are round, as for a banner.
        round: bool,
        /// It's as wide as the room there is, and as high as that.
        square: bool,
        /// What's in the middle of a square one that has no picture yet.
        children: Vec<Node>,
    }
    /// Pictures in one row, which goes on to the side.
    PaperGallery {
        key: String,
        /// For a screen reader.
        label: String,
        /// What the buttons at its sides do.
        previous: String,
        next: String,
        pictures: Vec<Shot>,
        /// Sent with the place of the one that was pressed.
        on_open: Action,
    }
    /// All folders of something as a tree, and beside it the file that's open, in which text is written. The window
    /// keeps which ones are open, and asks before what someone wrote is lost.
    PaperFileBrowser {
        key: String,
        /// What the top folder is called.
        root_label: String,
        /// What lists a folder, and what a file is got by: a `/` and a path go after each, as with a `PaperFileView`.
        list: String,
        source: String,
        /// Sent with a `FileSaved`, whose offer is `Taken` once that's done, or `undone` with why.
        on_save: Action,
        /// Said beside a text that was saved.
        saved: String,
        /// Sent with `FilesPut` once files are let go on a folder, which only then can be dragged.
        on_put: Action,
        /// Buttons over the tree. Sent with the folder that's chosen there, or the one that the chosen file is in.
        tools: Vec<Node>,
        /// What's in the menu of a file, a folder, and the tree itself. Sent with the `FileRef` that it's about.
        file_menu: Vec<Node>,
        folder_menu: Vec<Node>,
        space_menu: Vec<Node>,
    }
    /// A dot in a color that means something, such as that someone is online.
    PaperSwatch {
        color: PaperColor,
        /// Or one that someone chose, as `#55ff55`.
        own: String,
        size: AvatarSize,
    }
    /// What there is to know of something: what each line is about, and what that is.
    PaperTable {
        rows: Vec<[String; 2]>,
        /// `PaperTableRow`s under those, for what's more than words.
        children: Vec<Node>,
    }
    PaperTableRow {
        /// What it's about.
        label: String,
        children: Vec<Node>,
    }
    /// `PaperLoader`s for the steps of something, one under the other.
    PaperLoaderGroup {
        children: Vec<Node>,
    }
    /// One step on the way to something, in the middle of the view, and the way on from it in a bar under that.
    PaperWizardStep {
        key: String,
        width: PaperSize,
        /// It's as tall as what's in it unless this says otherwise.
        height: Option<PaperSize>,
        /// What's in it is just as tall as the view, and scrolls by itself.
        fill: bool,
        /// Which of the steps it is, for the dots in the middle of the bar. Without `steps` there are none.
        step: u8,
        steps: u8,
        /// At Escape, unless something in it has a use for that.
        on_escape: Action,
        children: Vec<Node>,
        /// At the start of the bar.
        back: Vec<Node>,
        footer: Vec<Node>,
    }
    /// A notice among what it's about.
    PaperQuote {
        variant: Option<PaperRole>,
        icon: String,
        title: String,
        /// Its button that closes it, for one that outlives what it says.
        on_dismiss: Action,
        children: Vec<Node>,
    }
    /// Something that went wrong, where it did. One that's over is a toast.
    PaperError {
        /// What went wrong.
        title: String,
        /// Why. What's after its first line is folded under it.
        error: String,
        /// It has the room its siblings leave, and its words are in the middle of that.
        fill: bool,
        /// The words of its button. Without them it has none.
        action: String,
        busy: bool,
        on_action: Action,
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
        /// It stands out from the page, as a `PaperEffect` makes it.
        effect: bool,
        /// It's one that stays pressed, and whether it is.
        pressed: Option<bool>,
        /// Where the view is as narrow as a phone, it's only its icon.
        wide_words: bool,
        /// It's only there where the view is wider than a phone.
        wide: bool,
        /// Enter presses it, for one in a dialog.
        auto_focus: bool,
        /// Said on hover, and to a screen reader.
        title: String,
        /// The keys that do the same, said on hover after the title. They work where something else says so.
        keybind: String,
        /// It has a file or a folder chosen first, and `on_click` is sent with `FilesOffered`.
        picks: Option<FileKind>,
        /// The key of a file view. It's sent with the `FileRef`s that are chosen there.
        of: String,
        /// It's a link: a page with `https:` that opens in the browser, instead of `on_click`.
        href: String,
        on_click: Action,
        children: Vec<Node>,
    }
    /// A few buttons on one track, one of which is `pressed`.
    PaperButtonGroup {
        /// For a screen reader.
        label: String,
        size: ControlSize,
        children: Vec<Node>,
    }
    /// Puts `text` on the clipboard, which the window does by itself.
    PaperCopyButton {
        text: String,
        title: String,
        /// Words beside its icon. Then it's as large as other buttons.
        label: String,
        variant: PaperButtonVariant,
        disabled: bool,
    }
    /// Opens a page in the browser. Only `https:` ones.
    PaperLink {
        href: String,
        /// A step of `text-size-*`, for one among smaller words.
        size: Option<u8>,
        children: String,
    }
    PaperToggle {
        key: String,
        checked: bool,
        disabled: bool,
        title: String,
        /// Sent with whether it's on now.
        on_change: Action,
    }
    /// A button that shows and hides what's under it. The window keeps whether it does.
    PaperCollapsible {
        key: String,
        icon: String,
        title: String,
        children: Vec<Node>,
    }
    PaperCheckbox {
        key: String,
        checked: bool,
        disabled: bool,
        label: String,
        description: String,
        /// Sent with whether it's checked now.
        on_change: Action,
    }
    /// Keeps what's typed itself: `value` replaces it only when it changes here. One for a symbol has it picked instead, among
    /// icons, emoji and letters, and says so with `on_change`.
    PaperInput {
        key: String,
        value: String,
        label: String,
        placeholder: String,
        icon: String,
        size: ControlSize,
        r#type: InputType,
        full_width: bool,
        /// It has several lines, and room for this many.
        rows: Option<u8>,
        auto_focus: bool,
        disabled: bool,
        error: String,
        /// It looks wrong, as with an `error`, where something beside it says why.
        invalid: bool,
        /// Sent with the text, at each change.
        on_input: Action,
        /// Sent with the text, at Enter.
        on_submit: Action,
        /// After that, or without it after `on_change`, it's empty at once, for what's written next.
        clears: bool,
        /// Sent at Escape.
        on_escape: Action,
        /// Sent with the text, at Enter or when it's left, if that's something else than before.
        on_change: Action,
        /// Sent when it's left, whatever is in it.
        on_blur: Action,
        /// The most characters.
        max_length: Option<u32>,
        /// It's a folder of the computer that the window is on, and a button with these words has someone pick it. A browser
        /// can't do that, and leaves it out.
        choose: String,
        /// Buttons beside it.
        action: Vec<Node>,
    }
    /// Words that look different in parts, with what gives them their looks above.
    PaperStyledInput {
        key: String,
        /// What's written, with its looks (`styled`).
        value: String,
        /// What it's for, when nothing beside it says so.
        label: String,
        /// The most lines there can be, or none for any number.
        lines: Option<u32>,
        /// The most characters, without what ends a line.
        max_length: Option<u32>,
        colors: Vec<StyledColor>,
        /// The color of words without one, as one of `colors`.
        default_color: String,
        /// The looks that words can have besides a color.
        formats: Vec<StyledFormat>,
        auto_focus: bool,
        /// Sent with what's written, at each change.
        on_input: Action,
    }
    /// Things to set, one under the other.
    PaperSettingList {
        key: String,
        /// `PaperSettingItem`s.
        children: Vec<Node>,
    }
    /// One of them, and what sets it: that gets its title as its name. What's typed in or dragged is
    /// as wide as a field, or as the list where it's as narrow as a phone.
    PaperSettingItem {
        key: String,
        title: String,
        /// Of that, such as for a command.
        family: TextFamily,
        description: String,
        /// What can go wrong with it, in bold after that.
        warning: String,
        /// It's left out anywhere else.
        only: Option<ShownIn>,
        children: Vec<Node>,
    }
    /// A number that's dragged to what it should be.
    PaperRange {
        key: String,
        value: f64,
        min: f64,
        max: f64,
        /// 1 unless this says otherwise.
        step: Option<f64>,
        /// How it's told, such as `{value} GB`.
        format_value: String,
        /// Where there's a tick under it.
        marks: Vec<f64>,
        disabled: bool,
        /// Sent with the number once it's let go of, and at each key.
        on_change: Action,
    }
    /// A filter, or another way to look at something, that's on or off.
    PaperChip {
        icon: String,
        /// Instead of that, a small rectangle this wide and tall, for the size of something.
        shape: Option<WidgetSize>,
        selected: bool,
        count: Option<u32>,
        on_click: Action,
        children: String,
    }
    /// A choice between a few things, all of them in view.
    PaperSelector {
        key: String,
        direction: Direction,
        /// The chosen item's `value`.
        value: String,
        /// Sent with the chosen item's `value`.
        on_value_change: Action,
        /// `PaperSelectorItem`s.
        children: Vec<Node>,
    }
    PaperSelectorItem {
        value: String,
        icon: Vec<Node>,
        /// May have looks of its own (`styled`).
        description: String,
        disabled: bool,
        children: String,
    }
    /// A choice between many things, in a menu that opens.
    PaperSelectMenu {
        key: String,
        /// The chosen item's `value`.
        value: String,
        label: String,
        placeholder: String,
        disabled: bool,
        full_width: bool,
        /// The menu has a field to search it with.
        searchable: bool,
        search_placeholder: String,
        /// Sent with the chosen item's `value`.
        on_value_change: Action,
        /// `PaperSelectMenuItem`s.
        children: Vec<Node>,
    }
    PaperSelectMenuItem {
        value: String,
        icon: String,
        /// Instead of an icon, a picture as a `PaperIcon`.
        front: Vec<Node>,
        /// A line under it.
        description: String,
        disabled: bool,
        children: String,
    }
    /// How much of something is done.
    PaperProgress {
        /// Out of 100. Without one it only says that something is going on.
        value: Option<f32>,
        variant: Option<PaperRole>,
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
        /// What's behind the list shows where it has no rows.
        clear: bool,
        scrollable: bool,
        /// Takes the room its siblings leave.
        flex: bool,
        /// Sent with the chosen item's `value`.
        on_value_change: Action,
        /// Items that aren't `fixed` can be dragged. Sent with the `value` of each, in the new order.
        on_reorder: Action,
        children: Vec<Node>,
    }
    PaperListItem {
        /// What tells it from the others.
        value: String,
        icon: String,
        /// Instead of an icon, such as a `PaperAvatar`.
        front: Vec<Node>,
        loader_status: Option<LoaderStatus>,
        /// Only said on hover. Its name is in `children`.
        title: String,
        /// A line under its name.
        description: String,
        /// A second line under that.
        more: String,
        /// Lines under those, such as `PaperText`s in other looks.
        about: Vec<Node>,
        /// That's on one line, ending in an ellipsis.
        truncate: bool,
        /// A dot in this color before the description, for how a computer or a place is doing.
        status: Option<PaperRole>,
        disabled: bool,
        on_click: Action,
        /// Shows a close button.
        on_closed: Action,
        on_context_menu: Action,
        /// Files can be let go on it. Sent with `FilesPut`, whose folder is the top.
        on_put: Action,
        /// Files of these lists move there, unless the keys ask for a copy. Others are copied.
        moves: Vec<String>,
        /// Can't be dragged in a list whose items can, and isn't in its order.
        fixed: bool,
        /// Its name.
        children: String,
        /// Controls at the end of the row.
        actions: Vec<Node>,
    }
    /// A row that does something instead of being chosen, such as to add one to the list.
    PaperListAction {
        key: String,
        icon: String,
        disabled: bool,
        on_click: Action,
        children: String,
    }
    PaperListLabel {
        children: String,
    }
    /// The bar over files: what they're shown as, and at its end what can be done there.
    PaperFileBar {
        key: String,
        /// The way to the folder, from the top. The last one is where someone is.
        items: Vec<Crumb>,
        /// The way is always there, as in a dialog. Otherwise the bar over the panel says it, and here it's only
        /// there to let files go on while some are dragged.
        named: bool,
        /// Sent with the `value` of one before the last.
        on_navigate: Action,
        /// Files can be let go on one. Sent with `FilesPut`, whose folder is its `value`.
        on_put: Action,
        /// The list that the folders are in. Its files move, and others are copied.
        list: String,
        mode: FileViewMode,
        /// Sent with a `FileViewMode`, `Icons` or `List`. Without it there's no choice of one.
        on_mode: Action,
        /// It's over photos, and begins and ends where their headings do.
        photos: bool,
        row: FileBarRow,
        children: Vec<Node>,
    }
    /// The top of what a dialog shows, and the way to there. Its children stand at its end.
    PaperPageBar {
        title: String,
        /// What's in it, from the top.
        crumbs: Vec<String>,
        /// Sent with the place of the one that someone goes back to: 0 is the title.
        on_navigate: Action,
        children: Vec<Node>,
    }
    /// What a folder holds, as icons or as a list. The window gets that itself, with
    /// `ViewMessage::Fetch`, and keeps what's chosen, what's opened in place and what's being renamed.
    PaperFileView {
        key: String,
        /// For a screen reader.
        label: String,
        /// The names of what lists it: files that a `/` and a folder's path go after, whose bytes are
        /// lines of `FileRows`. What several of them list is shown as one folder.
        lists: Vec<String>,
        /// What a file's path goes after to get the file, for each of these. With them, the window shows a
        /// file that's opened by itself.
        sources: Vec<String>,
        /// What a file's path goes after to get more that's known of it, for each of these: JSON of
        /// `FileFact`s, which the window shows beside the file.
        facts: Vec<String>,
        /// What a photo's path goes after to get a small square of it, for each of these.
        squares: Vec<String>,
        /// The folder's path. The top is empty.
        folder: String,
        /// What the top is called, for saying where a file is.
        top: String,
        /// As photos they are squares, the last one first by its `when`. A press opens one, unless it's on
        /// its check or some are chosen: then it chooses it.
        mode: FileViewMode,
        /// What photos are under: the month they were taken in, or those of one moment together.
        headings: FileHeadings,
        /// A press on a photo chooses it, before any is.
        choosing: bool,
        sort: FileSort,
        /// Folders in the list don't open in place.
        flat: bool,
        /// What the date is of, when that isn't when something changed.
        date_label: String,
        /// Those that were cut.
        faded: Vec<FileRef>,
        /// The paths to choose once they're there. Again when this is different.
        chosen: Vec<String>,
        /// Chooses all that have this tag, once it's another one.
        chosen_tag: String,
        /// Goes to the first photo of this year, once it's another one.
        year: Option<i16>,
        /// And the only one of them gets a field for its name.
        renaming: bool,
        /// Sent with a `FileSort`.
        on_sort: Action,
        /// Sent with the `FileRef`s that are chosen, when they're others.
        on_choose: Action,
        /// The same with only how many they are.
        on_count: Action,
        /// Sent with a `FileTotal`, when that's another one. With it, what's in that isn't said below the files.
        on_known: Action,
        /// Sent with a `FileRef`, at Enter or a double click, and for a file at Space.
        on_open: Action,
        /// Sent with a `FileNamed`.
        on_rename: Action,
        /// With it, text is written in where a file is shown. Sent with a `FileSaved`, whose offer is `Taken` once
        /// that's done, or `undone`.
        on_save: Action,
        /// These are sent with the chosen `FileRef`s, at the usual keys.
        on_delete: Action,
        on_copy: Action,
        on_cut: Action,
        /// At the usual key. Sent with nothing.
        on_paste: Action,
        on_undo: Action,
        /// To the folder that this one is in, at Backspace.
        on_up: Action,
        /// Files can be let go on it, and on its folders. Sent with `FilesPut`. Its own move.
        on_put: Action,
        /// What's in the menu of one file, one folder, several of either, and the folder itself. The first three
        /// begin with what they're about.
        file_menu: Vec<Node>,
        folder_menu: Vec<Node>,
        several_menu: Vec<Node>,
        /// Beside the name of a file that's shown. Buttons are sent with it, as an item of a menu is.
        file_tools: Vec<Node>,
        space_menu: Vec<Node>,
        /// Shown while there's nothing in it.
        empty: Vec<Node>,
    }
    /// Without a title it has no bar at its top, and without `on_close` only what's in it closes it. One that comes
    /// after another is over that.
    PaperModal {
        key: String,
        title: String,
        icon: String,
        size: ModalSize,
        /// What's in it reaches its edges, and scrolls by itself. It's taller when it's `Full`, when it has places
        /// to go to, and when it has no title, as a wizard.
        fill: bool,
        /// On a phone it's a page of its own that covers the panel, with this name.
        page: String,
        /// Where someone is in it, after its title.
        crumbs: Vec<String>,
        /// Sent with the place of the one that someone goes back to: 0 is the title.
        on_navigate: Action,
        /// Shows a back button.
        on_back: Action,
        on_close: Action,
        children: Vec<Node>,
        footer: Vec<Node>,
    }
    /// Opens under the component whose key is `target`, or at the pointer without one.
    PaperContextMenu {
        key: String,
        target: String,
        /// Of `target`: with their left edges in line, or their right ones.
        placement: MenuPlacement,
        on_close: Action,
        children: Vec<Node>,
    }
    PaperContextMenuItem {
        icon: String,
        description: String,
        keybind: String,
        danger: bool,
        disabled: bool,
        /// It's only there where the view is wider than a phone.
        wide: bool,
        checked: bool,
        /// In a `PaperFileView`'s menus, only its keys work: something else shows it.
        hidden: bool,
        /// In a `PaperFileView`'s menu of one file, the window chooses it, besides those that are.
        chooses: bool,
        /// As a button's.
        picks: Option<FileKind>,
        /// In a `PaperFileView`'s menus, it's only there when all it's about have this tag. Or with
        /// `untagged`, when not all of them do.
        tag: String,
        untagged: bool,
        /// In a `PaperFileView`'s menus, sent with the `FileRef`s that it's about.
        on_click: Action,
        children: String,
    }
    /// Its items are in a menu of their own, beside this one.
    PaperContextMenuSub {
        icon: String,
        label: String,
        /// Only `PaperContextMenuItem`s.
        children: Vec<Node>,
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
    /// Something large from above, made of square pictures. It's dragged and zoomed, it says which place is under the
    /// pointer, and it goes to one that's typed. New in this version: v0.5's Game Server panel drew its own.
    PaperMap {
        key: String,
        /// Its pictures are fetched as `<file>/<column>.<row>/<version>`. Another file is another map, which is shown
        /// as a whole first. None is a map of nothing.
        file: String,
        /// How much of it one shows, in the measure of its places. The one at column 0 and row 0 begins at 0, 0.
        side: u32,
        tiles: Vec<MapTile>,
        /// Where there's something: its left, top, right and bottom.
        whole: [i32; 4],
        /// Goes there, each time that the number is another one.
        goes: Option<MapPlace>,
        markers: Vec<MapMarker>,
        /// What's said of a place across and down: "X" and "Z".
        axes: [String; 2],
        /// At its top left.
        tools: Vec<Node>,
        /// At its bottom left.
        notes: Vec<Node>,
        /// In its middle, when there's nothing to show.
        empty: Vec<Node>,
    }
    /// Home's canvas: widgets in cells, wherever someone put them. The window has four more cells across whenever there's
    /// room for those, and draws all of it smaller where there isn't enough. While it's edited, widgets are dragged, and
    /// more come from a gallery beside them. In v0.5 the app drew its own.
    PaperWidgetGrid {
        key: String,
        /// It's in pages of four cells across, each as wide as the view.
        phone: bool,
        editing: bool,
        /// `PaperWidgetTile`s.
        children: Vec<Node>,
        /// In its middle, when there's nothing to show.
        center: Vec<Node>,
        /// Over its corner: that it isn't kept.
        note: Vec<Node>,
        /// A `PaperWidgetGallery`, while it's edited.
        gallery: Vec<Node>,
        /// Sent with a `WidgetRoom` whenever that's another one.
        on_room: Action,
        on_edit: Action,
        on_done: Action,
        /// Sent with a `WidgetMoved`.
        on_move: Action,
        /// Sent with a tile's key.
        on_remove: Action,
        /// Sent with a `WidgetAdded`.
        on_add: Action,
    }
    PaperWidgetTile {
        key: String,
        /// The first cell across and down that it's in, and how many of them.
        x: u32,
        y: u32,
        size: WidgetSize,
        /// What it's called while it's moved.
        label: String,
        children: Vec<Node>,
    }
    PaperWidgetGallery {
        title: String,
        hint: String,
        /// Without it there's nothing to go back to.
        on_back: Action,
        children: Vec<Node>,
    }
    /// A widget as it would look, on a piece of Home that's `most` large. It's dragged to where it goes, or pressed.
    PaperWidgetPreview {
        key: String,
        size: WidgetSize,
        most: WidgetSize,
        label: String,
        disabled: bool,
        children: Vec<Node>,
    }
    /// What's in a tile: a line that says what it is, and under it a figure, rows or a message.
    PaperWidget {
        title: String,
        icon: String,
        /// Instead of that, a picture by its name.
        picture: String,
        /// Words and `PaperWidgetDot`s, which are left out where the title needs the room.
        detail: Vec<Node>,
        /// One small button after those.
        action: Vec<Node>,
        footer: Vec<Node>,
        /// The whole tile can be pressed.
        on_press: Action,
        press_label: String,
        children: Vec<Node>,
    }
    /// How something is, in words.
    PaperWidgetDot {
        /// Without one it's a hollow dot.
        tone: Option<PaperRole>,
        children: String,
    }
    /// The figure that a widget is about.
    PaperWidgetStat {
        value: String,
        caption: String,
        /// A dot after the caption, and words after that.
        dot: Option<PaperRole>,
        dot_label: String,
        tone: Option<PaperRole>,
        /// How much of a bar under it is filled, from 0 to 1, and in which color.
        meter: Option<f32>,
        meter_tone: PaperRole,
        /// All of it in words.
        label: String,
        /// Said on hover.
        hint: String,
    }
    /// Those next to each other.
    PaperWidgetStats {
        label: String,
        stats: Vec<PaperWidgetStat>,
    }
    /// Those that don't fit are left out, and counted.
    PaperWidgetRows {
        rows: Vec<WidgetRow>,
    }
    PaperWidgetMessage {
        title: String,
        /// Left out where there's no room for it.
        description: String,
        tone: Option<PaperRole>,
        /// Said on hover, for what there's no room for at all.
        hint: String,
        /// `PaperButton`s.
        children: Vec<Node>,
    }
    /// What something is made of, as a ring with a figure in it. The parts are named beside it, or under it when it's tall.
    PaperWidgetRing {
        label: String,
        value: String,
        /// What to show with as many rows for names as this one's place, counted from 1, or with more after the last one.
        /// The last part of each is what's left, which isn't in the ring.
        fits: Vec<Vec<WidgetPart>>,
        /// A `PaperWidgetTrend` beside it, which is for a tall one.
        trend: Vec<PaperWidgetTrend>,
    }
    /// How something went until now.
    PaperWidgetTrend {
        label: String,
        lines: Vec<WidgetLine>,
        /// How many figures it's wide. When there are fewer, they're at its end.
        span: u32,
        /// What's under a line is in its color too.
        fill: bool,
    }
    /// A whole tile that files can be let go on. A press has someone choose them.
    PaperWidgetDrop {
        icon: String,
        /// For a screen reader.
        label: String,
        /// Sent with `FilesOffered`.
        on_offer: Action,
        children: String,
    }
    /// The time of the window. A square one has hands.
    PaperClock {
        size: WidgetSize,
    }
    /// Each a `PaperColor` or `#rrggbb`, from the top.
    PaperStripes {
        label: String,
        stripes: Vec<String>,
    }
    /// What a program says, a line at a time, and a field to answer it. The lines are in `file`, a
    /// `live` one if there may be more: each is a `ConsoleLine` as JSON, and ends in a line break.
    PaperConsole {
        /// With the same key, another file's lines take the place of these once they're there.
        key: String,
        file: String,
        /// It's a text from a file: its lines are close together, without marks or colors for what they are.
        plain: bool,
        show_input: bool,
        placeholder: String,
        /// The icon before what's typed.
        prompt: String,
        /// Sent with what was typed, at Enter.
        on_command: Action,
        /// Shown while there are no lines.
        empty: Vec<Node>,
    }
}

/// One of a `PaperPlaces`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Place {
    pub title: String,
    /// Leaves it for the one before. Without it, it can't be left.
    pub on_back: Action,
}

/// One step of a `PaperFileBar`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Crumb {
    pub value: String,
    pub label: String,
}

/// What a `PaperFileView` has.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileTotal {
    pub count: usize,
    /// All of them together, in bytes.
    pub size: u64,
    /// Those that there are photos of, the last one first.
    pub years: Vec<i16>,
    /// What the lists say of themselves (`FileRows::note`), and why some of them can't be shown.
    pub notes: Vec<String>,
    pub failed: Vec<String>,
    /// There won't be more.
    pub whole: bool,
}

/// Folders come first either way.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileSort {
    pub by: FileSortKey,
    /// The last one first.
    pub down: bool,
}

/// One line about what's in a folder.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileRows {
    /// These are there, or are different now.
    pub put: Vec<FileRow>,
    /// The paths of those that aren't there anymore.
    pub gone: Vec<String>,
    /// All that's there now has been said.
    pub whole: bool,
    /// Said below them until there's another one, such as that there are more. With one that isn't empty,
    /// they're shown before it's `whole`: it's still looked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileRow {
    /// What tells it from the others, and a folder's path. Its parts are apart by `/`.
    pub path: String,
    /// What it's called, when that isn't the last part of its path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub kind: FileKind,
    /// A file's, in bytes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// How many are in a folder.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// The name of another picture of it there, for windows that can't draw a photo as it is.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub drawn: String,
    /// Milliseconds since 1970.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<u64>,
    /// When a photo was taken, as the clock showed it there: in milliseconds since 1970, as if that were
    /// UTC. The mode for photos goes by this, and the last one is first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub when: Option<i64>,
    /// The mode for photos has those with less of this first, whenever they were taken.
    #[serde(skip_serializing_if = "is_first")]
    pub rank: u32,
    /// Where it is, in a list from many folders.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub place: String,
    /// The name of a small picture of it, on the computer that listed it. The window gets it when it's in
    /// view.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub picture: String,
    /// A Material Symbol instead of a folder's own.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub icon: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge: Option<FileBadge>,
    /// For the items of the view's menus that are only for some, by their `tag`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// It's shown, and that's all.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
}

fn is_first(rank: &u32) -> bool {
    *rank == 0
}

impl FileRow {
    pub fn name(&self) -> &str {
        self.name.as_deref().unwrap_or_else(|| self.path.rsplit('/').next().unwrap_or_default())
    }
}

/// A small mark on a file or folder.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileBadge {
    /// A Material Symbol.
    pub icon: String,
    /// What it means.
    pub label: String,
    pub tone: Option<PaperRole>,
}

/// One in a `PaperFileView`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileRef {
    /// Which of the view's `lists` it's from.
    pub list: String,
    pub path: String,
    pub kind: FileKind,
}

/// Something that's known of a file.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileFact {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileNamed {
    pub file: FileRef,
    /// What it's to be called.
    pub name: String,
}

/// The largest text that's written in, in bytes.
pub const WRITTEN_MOST: u64 = 2 * 1024 * 1024;

/// Someone changed what's in a file.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileSaved {
    pub file: FileRef,
    /// What's to be in it, and then what was in it when that was written. When something else is there by now, it's
    /// left alone.
    pub offered: FilesOffered,
}

/// Files that a window has, for `everywhere::offered`. It keeps them, and stays open for them when it's left,
/// until it's told `ViewMessage::Taken`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FilesOffered {
    /// The window's own name for all of these.
    pub offer: String,
    pub files: Vec<FileOffered>,
    /// The paths of the folders they came in, each after the one it's in.
    pub folders: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileOffered {
    /// The window's own name for it.
    pub file: String,
    /// What it's called, after the folders it came in.
    pub path: String,
    pub size: u64,
    /// Milliseconds since 1970.
    pub modified: u64,
}

/// What was let go on a folder, or pasted: files that the window has, or some of a `PaperFileView`'s.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FilesPut {
    pub folder: String,
    pub offered: Option<FilesOffered>,
    pub files: Vec<FileRef>,
    /// The files stay where they are too.
    pub copy: bool,
}

/// What fits a `PaperWidgetGrid`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetRoom {
    pub phone: bool,
    /// Cells next to each other. None before it's drawn.
    pub across: u32,
    /// How many there are over each other on a phone's page.
    pub rows: u32,
    /// Someone can see it now.
    pub seen: bool,
    /// Only the top of its first row is in view, under something else.
    pub peeks: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetMoved {
    pub key: String,
    pub x: u32,
    pub y: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetAdded {
    /// The key of its `PaperWidgetPreview`.
    pub key: String,
    /// The cell it was let go on. Without it, it goes to the first one with room.
    pub at: Option<(u32, u32)>,
    /// How many cells across are in view beside the gallery.
    pub across: u32,
    /// The page in view.
    pub page: u32,
}

/// One of a `PaperGallery`, by its name, and another one for the dark theme.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Shot {
    pub src: String,
    pub dark: String,
    /// What it shows.
    pub alt: String,
}

/// One of `PaperWidgetRows`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetRow {
    pub key: String,
    pub label: String,
    /// The label is something a program said, in the font of code.
    pub code: bool,
    pub detail: String,
    /// Before the label, a picture by its name, and this icon without one or until it's there.
    pub picture: String,
    pub icon: String,
    /// A dot before it, in this color or hollow.
    pub tone: Option<PaperRole>,
    pub hollow: bool,
    /// Said of it, when it's pressed.
    pub about: String,
    pub on_click: Action,
}

/// One of a `PaperWidgetRing`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetPart {
    pub label: String,
    /// How much of the whole it is, from 0 to 1.
    pub share: f32,
    pub detail: String,
    /// None is for what's left.
    pub color: Option<PaperColor>,
}

/// One of a `PaperWidgetTrend`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetLine {
    pub label: String,
    /// From 0 to 1, the latest last.
    pub values: Vec<f32>,
    pub color: PaperColor,
    /// What the latest is, in words.
    pub detail: String,
}

/// How many lines a console holds. The oldest go first.
pub const CONSOLE_LINES: usize = 10_000;

/// What words can look like.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StyledFormat {
    Bold,
    Italic,
    Underline,
    Strikethrough,
    /// There's something to see, but not to read.
    Hidden,
}

/// One that words may have.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StyledColor {
    pub name: String,
    /// `#55ff55`, as the words have it.
    pub color: String,
    /// What it's drawn as on the light theme and on the dark one. Without them it's drawn as it is.
    pub light: String,
    pub dark: String,
}

/// One picture of a `PaperMap`: its column, its row, and its version, which is another once it shows something else.
/// The one before stays until that's there.
pub type MapTile = (i32, i32, u64);

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct MapPlace {
    pub number: u32,
    pub x: i32,
    pub y: i32,
}

/// Someone or something on a `PaperMap`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MapMarker {
    pub name: String,
    pub x: i32,
    pub y: i32,
    /// A picture's name. Without one it's a dot.
    pub src: String,
}

/// One line for a `PaperConsole`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ConsoleLine {
    pub r#type: ConsoleLineType,
    /// May have looks of its own (`styled`).
    pub content: String,
}

impl Default for ConsoleLine {
    fn default() -> Self {
        Self { r#type: ConsoleLineType::Output, content: String::new() }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConsoleLineType {
    Output,
    Command,
    Info,
    Warn,
    Error,
    /// Takes away all the lines before it, and isn't one itself.
    Clear,
}

choices! {
    SeparatorDirection { Horizontal, Vertical }
}
