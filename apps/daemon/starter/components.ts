// PaperUI's components. Paperboard draws them: a panel only says which ones, and with what props.
// Any prop can be left out. This file comes with Paperboard: don't change it.

/** What a component gives, for another one's `children`. */
export type Node = Record<string, unknown>;
/** Text can stand among components, and what's false, null, undefined or empty is left out. */
export type Children = Child[];
export type Child = Node | string | false | null | undefined | Child[];

function make<Props extends object>(name: string, holds: string[]) {
    const nodes = (all: Children): Node[] =>
        all.flat(Infinity as 1).flatMap((own) => (own === false || own === null || own === undefined || own === "" ? [] : [typeof own === "string" ? { Text: own } : (own as Node)]));
    return (props: Props = {} as Props): Node => {
        const own = { ...props } as Record<string, unknown>;
        for (const key of holds) if (own[key] !== undefined) own[key] = nodes([own[key]].flat() as Children);
        return { [name]: own };
    };
}

export type FlexDirection = "column" | "row";
export type Align = "stretch" | "start" | "center" | "end" | "baseline";
export type Justify = "start" | "center" | "end" | "space-between";
export type PaperBackgroundSurface = "surface-raised" | "surface" | "surface-sunken" | "surface-app" | "surface-inset" | "surface-element";
export type PaperSpacing = "none" | "onefourth" | "half" | "threefourths" | "full" | "sixfourths" | "double" | "triple" | "quadruple" | "inset";
export type PaperSize = "panel" | "panel-height" | "panel-small" | "panel-height-small" | "panel-medium" | "panel-height-medium" | "panel-large" | "panel-height-large" | "panel-wide" | "panel-height-wide" | "sidebar" | "loader" | "field-small" | "field-medium" | "field" | "field-wide" | "bar" | "card-min" | "split-side" | "menu-max";
export type PageWidth = "normal" | "wide" | "full" | "photos";
export type PageFill = "never" | "wide" | "always";
export type PaperRole = "primary" | "brand" | "success" | "danger" | "warning" | "attention" | "extra-1" | "extra-2" | "extra-3";
export type CardSurface = "front" | "frontest" | "back" | "element" | "transparent";
export type AvatarSize = "medium" | "small" | "large" | "xlarge";
export type AvatarShape = "circle" | "square" | "sharp";
export type FileKind = "file" | "folder";
export type SeparatorDirection = "horizontal" | "vertical";
export type PaperTextPreset = "headline" | "header" | "subheader" | "title" | "subtitle" | "heading" | "section" | "label" | "text" | "body" | "hint" | "error" | "caption";
export type TextFamily = "body" | "code" | "rounded";
export type PaperColor = "primary" | "brand" | "success" | "danger" | "warning" | "attention" | "extra-1" | "extra-2" | "extra-3" | "surface-raised" | "surface" | "surface-sunken" | "surface-app" | "surface-inset" | "surface-element" | "border-subtle" | "border" | "border-strong" | "border-emphasis" | "text" | "text-muted" | "text-subtle" | "text-faint" | "primary-ink" | "success-ink" | "danger-ink" | "contrast" | "on-color" | "on-primary";
export type ControlSize = "medium" | "tiny" | "small" | "large";
export type PaperBadgeVariant = "monochrome" | "primary" | "brand" | "success" | "danger" | "warning" | "attention" | "extra-1" | "extra-2" | "extra-3";
export type LoaderStatus = "loading" | "indeterminate" | "success" | "error" | "waiting";
export type PaperButtonVariant = "primary" | "brand" | "success" | "danger" | "warning" | "attention" | "extra-1" | "extra-2" | "extra-3" | "text" | "outline";
export type InputType = "text" | "password" | "search" | "number" | "url" | "symbol";
export type ShownIn = "window" | "browser";
export type Direction = "vertical" | "horizontal";
export type ListVariant = "separated" | "menu";
export type ModalSize = "medium" | "small" | "large" | "full";
export type MenuPlacement = "below" | "below-right";

export interface Place {
    title?: string;
    /** Leaves it for the one before. Without it, it can't be left. */
    onBack?: (value: any) => unknown;
}

export interface StyledColor {
    name?: string;
    /** `#55ff55`, as the words have it. */
    color?: string;
    /** What it's drawn as on the light theme and on the dark one. Without them it's drawn as it is. */
    light?: string;
    dark?: string;
}

export interface Shot {
    src?: string;
    dark?: string;
    /** What it shows. */
    alt?: string;
}

export interface PaperFlexProps {
    key?: string;
    direction?: FlexDirection;
    align?: Align;
    justify?: Justify;
    background?: PaperBackgroundSurface;
    gap?: PaperSpacing;
    padding?: PaperSpacing;
    paddingX?: PaperSpacing;
    paddingY?: PaperSpacing;
    width?: PaperSize;
    height?: PaperSize;
    /** Children that don't fit beside each other go under each other. */
    wrap?: boolean;
    /** Takes the room its siblings leave. */
    grow?: boolean;
    /** The same up to this, or without an end where the view is as narrow as a phone. */
    upTo?: PaperSize;
    /** It grows from what's in it, this many times as much as a sibling with one, and has at least `minWidth`. */
    share?: number;
    minWidth?: PaperSize;
    /** It's at least so tall, whatever is in it. */
    minHeight?: PaperSize;
    /** Down, or across when it's a row. */
    scrollable?: boolean;
    /** It's shown from its end, and stays there when something comes after that, unless someone scrolled away. It goes back there once this is another number. */
    atEnd?: number;
    /** A line is between its children, which share the room. With two it can be dragged. On a phone they're over each other. */
    panes?: boolean;
    /** Nothing in it can be used, and it's faint. */
    inert?: boolean;
    children?: Children;
}

/** What a view holds that's read from top to bottom: a column in its middle, which scrolls. For `Photos` it's as wide as the view, and begins where photos and their bar have their headings. */
export interface PaperPageProps {
    key?: string;
    width?: PageWidth;
    /** The column is just as tall as the view, and what's in it scrolls by itself: always, or only where it's wider than a phone. */
    fill?: PageFill;
    children?: Children;
}

/** A menu, and beside it what's chosen there. Where there's no room for both, the menu has it all and what's chosen covers it. The window sees to that, and to the way back, by itself. */
export interface PaperPanelProps {
    key?: string;
    /** A `PaperList` that's a menu. When it's `Horizontal`, it's a strip over what's chosen instead where there's no room for both, as in a dialog. */
    menu?: Children;
    children?: Children;
}

/** A list, and beside it what's chosen there. Where there's no room for both, the list has it all, and what's chosen covers it while `detailActive`. */
export interface PaperSplitProps {
    key?: string;
    side?: Children;
    detailActive?: boolean;
    /** Of what covers the list. */
    detailTitle?: string;
    /** Someone goes back to the list. */
    onDetailClose?: (value: any) => unknown;
    children?: Children;
}

/** Where someone is in the panel, from its top: a server, a folder. The bar over the panel names them after it, and then what's chosen in a `PaperPanel` and a `PaperSplit` that are in it. */
export interface PaperPlacesProps {
    key?: string;
    places?: Place[];
    children?: Children;
}

/** Something with a list at its end that says what's shown there. Where there's no room for both, the list is over it, and no taller than a third. */
export interface PaperAsideProps {
    key?: string;
    children?: Children;
    /** A `PaperList`. */
    aside?: Children;
}

/** Tabs along the top of what they open, or down its side. On a phone, and where the side has no room for them, they're always along the top. The window sees to that, and to the button that turns them, by itself. */
export interface PaperTabsProps {
    key?: string;
    /** They're down the side. */
    vertical?: boolean;
    /** Its button is pressed. */
    onTurn?: (value: any) => unknown;
    /** A `PaperList`. */
    tabs?: Children;
    /** Small buttons after them. */
    tools?: Children;
    children?: Children;
}

/** The name of a page. Its children stand at its end. */
export interface PaperPageHeaderProps {
    icon?: string;
    title?: string;
    subtitle?: string;
    /** A dot in this color before the subtitle. */
    status?: PaperRole;
    children?: Children;
}

/** Columns of one width: as many as fit, or `columns`. */
export interface PaperGridProps {
    key?: string;
    /** The narrowest a column may be. */
    min?: PaperSize;
    columns?: number;
    /** That many instead where the view is as narrow as a phone. */
    phone?: number;
    /** Fewer children than columns share the whole row. */
    fit?: boolean;
    /** Every row is as tall as the tallest, as for a sheet of `PaperMediaCard`s. */
    even?: boolean;
    /** One row, each `min` wide. It's scrolled across, on past the edges of the page it's in. */
    across?: boolean;
    /** Between them. `Full` unless this says otherwise. */
    gap?: PaperSpacing;
    children?: Children;
}

/** Over a list or a card. Its children stand at its end. */
export interface PaperSectionHeaderProps {
    icon?: string;
    title?: string;
    /** Instead of an icon, a picture as a `PaperIcon`. */
    front?: Children;
    /** How many there are of what's under it. */
    count?: number;
    /** It begins where the page does, in the color of its text. */
    quiet?: boolean;
    children?: Children;
}

export interface PaperCardProps {
    key?: string;
    surface?: CardSurface;
    /** A card has some unless this says otherwise. */
    padding?: PaperSpacing;
    gap?: PaperSpacing;
    accent?: PaperRole;
    /** Takes the room its siblings leave, but no less than `minHeight`. */
    flex?: boolean;
    /** It's as tall as what's in it, but no taller than the room there is. Then that scrolls by itself. */
    shrink?: boolean;
    minHeight?: PaperSize;
    onClick?: (value: any) => unknown;
    children?: Children;
}

/** A card with a picture along its top. */
export interface PaperMediaCardProps {
    key?: string;
    /** A picture, by its name (`ViewMessage::AskPicture`). */
    banner?: string;
    /** Another one for the dark theme. */
    bannerDark?: string;
    /** Of a picture that's too tall, its top is shown. */
    bannerTop?: boolean;
    /** Pictures beside that one, by their names too. Up to four are shown. */
    banners?: string[];
    /** Or small pictures that make it up together, by what's fetched. Up to four are shown. */
    tiles?: string[];
    /** There's nothing around it, and the first of those is a circle over the title, as for a person. `symbol` is in it until that's there. */
    round?: boolean;
    /** What the banner shows. */
    bannerAlt?: string;
    /** In the banner's place, until there's a picture. */
    instead?: Children;
    icon?: Children;
    /** Instead of that, a picture by its name, or a symbol until there's one. */
    picture?: string;
    symbol?: string;
    /** That picture has a shape of its own: it's larger, and nothing is around it. */
    plainIcon?: boolean;
    /** A short line over the title. */
    overline?: string;
    overlineIcon?: string;
    title?: string;
    subtitle?: string;
    /** Each of those is on one line, ending in an ellipsis. */
    truncate?: boolean;
    description?: string;
    badge?: Children;
    footerLeft?: Children;
    footerRight?: Children;
    disabled?: boolean;
    /** Of cards to choose from, whether it's the chosen one. */
    selected?: boolean;
    /** It stands out from the page unless this says otherwise. */
    effect?: boolean;
    onClick?: (value: any) => unknown;
    onContextMenu?: (value: any) => unknown;
}

export interface PaperAvatarProps {
    key?: string;
    /** A picture, by its name. */
    src?: string;
    /** Or a small picture, by what's fetched. */
    tile?: string;
    alt?: string;
    size?: AvatarSize;
    shape?: AvatarShape;
    /** Shown without a picture, and until it's there. */
    fallbackIcon?: string;
    /** Of that icon, and of what's behind it. */
    accent?: PaperRole;
    /** As a button's. */
    picks?: FileKind;
    /** What a press on it does, for `onEdit`. */
    editLabel?: string;
    onEdit?: (value: any) => unknown;
    onContextMenu?: (value: any) => unknown;
}

/** One thing worth knowing at a glance. */
export interface PaperStatTileProps {
    icon?: string;
    label?: string;
    value?: string;
    tone?: PaperRole;
    /** How much that is of the most it can be. */
    meter?: PaperProgressProps;
}

export interface PaperSeparatorProps {
    direction?: SeparatorDirection;
    /** Without room around it, from end to end. */
    flush?: boolean;
}

export interface PaperTextProps {
    preset?: PaperTextPreset;
    /** A step of `text-size-*`, over the preset's. */
    size?: number;
    weight?: number;
    family?: TextFamily;
    color?: PaperColor;
    /** One line, ending in an ellipsis. */
    truncate?: boolean;
    /** Words that are too long go on in the next line. */
    breakWord?: boolean;
    /** It's only there where the view is wider than a phone. */
    wide?: boolean;
    inset?: boolean;
    align?: Align;
    /** May have looks of its own (`styled`). */
    children?: string;
    /** How the colors of those looks are drawn. */
    colors?: StyledColor[];
}

/** Code in a box, with a button that copies it. */
export interface PaperCodeProps {
    /** A line that's too long goes on below, and isn't scrolled to. */
    wrap?: boolean;
    children?: string;
}

export interface PaperIconProps {
    /** A Material Symbol's name. */
    symbol?: string;
    /** A picture instead, by its name (`ViewMessage::AskPicture`). */
    src?: string;
    /** Also a picture's: all that's drawn of it is its shape. */
    color?: PaperColor;
    /** Instead of the one that what it's in gives it. */
    size?: ControlSize;
    /** Or as large as a step of `text-size-*`. */
    textSize?: number;
    /** What it means, when nothing beside it says so. */
    label?: string;
}

export interface PaperBadgeProps {
    variant?: PaperBadgeVariant;
    icon?: string;
    children?: string;
}

export interface PaperLoaderProps {
    loaderStatus?: LoaderStatus;
    size?: ControlSize;
    percent?: number;
    label?: string;
    /** A short line under the label, such as how much of a download is here. */
    subtitle?: string;
    centered?: boolean;
}

/** What someone wrote for a page on the web, as Markdown with HTML in it. */
export interface PaperMarkdownProps {
    text?: string;
    /** The names of the pictures in it, by their address. The others aren't shown. */
    pictures?: Record<string, string>;
}

/** A picture as large as it is, or as wide as the room there is. New in this version. */
export interface PaperImageProps {
    /** By its name, and another one for the dark theme. */
    src?: string;
    dark?: string;
    /** How many of its pixels are one here, as for a screenshot of a sharp screen. */
    scale?: number;
    /** What it shows. */
    alt?: string;
    /** Nothing is around it. */
    plain?: boolean;
    /** Then its corners are round, as for a banner. */
    round?: boolean;
    /** It's as wide as the room there is, and as high as that. */
    square?: boolean;
    /** What's in the middle of a square one that has no picture yet. */
    children?: Children;
}

/** Pictures in one row, which goes on to the side. */
export interface PaperGalleryProps {
    key?: string;
    /** For a screen reader. */
    label?: string;
    /** What the buttons at its sides do. */
    previous?: string;
    next?: string;
    pictures?: Shot[];
    /** Sent with the place of the one that was pressed. */
    onOpen?: (value: number) => unknown;
}

/** A dot in a color that means something, such as that someone is online. */
export interface PaperSwatchProps {
    color?: PaperColor;
    /** Or one that someone chose, as `#55ff55`. */
    own?: string;
    size?: AvatarSize;
}

/** What there is to know of something: what each line is about, and what that is. */
export interface PaperTableProps {
    rows?: [string, string][];
    /** `PaperTableRow`s under those, for what's more than words. */
    children?: Children;
}

export interface PaperTableRowProps {
    /** What it's about. */
    label?: string;
    children?: Children;
}

/** `PaperLoader`s for the steps of something, one under the other. */
export interface PaperLoaderGroupProps {
    children?: Children;
}

/** One step on the way to something, in the middle of the view, and the way on from it in a bar under that. */
export interface PaperWizardStepProps {
    key?: string;
    width?: PaperSize;
    /** It's as tall as what's in it unless this says otherwise. */
    height?: PaperSize;
    /** What's in it is just as tall as the view, and scrolls by itself. */
    fill?: boolean;
    /** Which of the steps it is, for the dots in the middle of the bar. Without `steps` there are none. */
    step?: number;
    steps?: number;
    /** At Escape, unless something in it has a use for that. */
    onEscape?: (value: any) => unknown;
    children?: Children;
    /** At the start of the bar. */
    back?: Children;
    footer?: Children;
}

/** A notice among what it's about. */
export interface PaperQuoteProps {
    variant?: PaperRole;
    icon?: string;
    title?: string;
    /** Its button that closes it, for one that outlives what it says. */
    onDismiss?: (value: any) => unknown;
    children?: Children;
}

/** Something that went wrong, where it did. One that's over is a toast. */
export interface PaperErrorProps {
    /** What went wrong. */
    title?: string;
    /** Why. What's after its first line is folded under it. */
    error?: string;
    /** It has the room its siblings leave, and its words are in the middle of that. */
    fill?: boolean;
    /** The words of its button. Without them it has none. */
    action?: string;
    busy?: boolean;
    onAction?: (value: any) => unknown;
}

export interface PaperEmptyStateProps {
    icon?: string;
    title?: string;
    description?: string;
    children?: Children;
}

export interface PaperButtonProps {
    key?: string;
    size?: ControlSize;
    variant?: PaperButtonVariant;
    /** A square one, holding only a `PaperIcon`. */
    icon?: boolean;
    fullWidth?: boolean;
    disabled?: boolean;
    busy?: boolean;
    done?: boolean;
    /** It stands out from the page, as a `PaperEffect` makes it. */
    effect?: boolean;
    /** It's one that stays pressed, and whether it is. */
    pressed?: boolean;
    /** Where the view is as narrow as a phone, it's only its icon. */
    wideWords?: boolean;
    /** It's only there where the view is wider than a phone. */
    wide?: boolean;
    /** Enter presses it, for one in a dialog. */
    autoFocus?: boolean;
    /** Said on hover, and to a screen reader. */
    title?: string;
    /** The keys that do the same, said on hover after the title. They work where something else says so. */
    keybind?: string;
    /** It has a file or a folder chosen first, and `onClick` is sent with `FilesOffered`. */
    picks?: FileKind;
    /** The key of a file view. It's sent with the `FileRef`s that are chosen there. */
    of?: string;
    /** It's a link: a page with `https:` that opens in the browser, instead of `onClick`. */
    href?: string;
    onClick?: (value: any) => unknown;
    children?: Children;
}

/** A few buttons on one track, one of which is `pressed`. */
export interface PaperButtonGroupProps {
    /** For a screen reader. */
    label?: string;
    size?: ControlSize;
    children?: Children;
}

/** Puts `text` on the clipboard, which the window does by itself. */
export interface PaperCopyButtonProps {
    text?: string;
    title?: string;
    /** Words beside its icon. Then it's as large as other buttons. */
    label?: string;
    variant?: PaperButtonVariant;
    disabled?: boolean;
}

/** Opens a page in the browser. Only `https:` ones. */
export interface PaperLinkProps {
    href?: string;
    /** A step of `text-size-*`, for one among smaller words. */
    size?: number;
    children?: string;
}

export interface PaperToggleProps {
    key?: string;
    checked?: boolean;
    disabled?: boolean;
    title?: string;
    /** Sent with whether it's on now. */
    onChange?: (value: boolean) => unknown;
}

/** A button that shows and hides what's under it. The window keeps whether it does. */
export interface PaperCollapsibleProps {
    key?: string;
    icon?: string;
    title?: string;
    children?: Children;
}

export interface PaperCheckboxProps {
    key?: string;
    checked?: boolean;
    disabled?: boolean;
    label?: string;
    description?: string;
    /** Sent with whether it's checked now. */
    onChange?: (value: boolean) => unknown;
}

/** Keeps what's typed itself: `value` replaces it only when it changes here. One for a symbol has it picked instead, among icons, emoji and letters, and says so with `onChange`. */
export interface PaperInputProps {
    key?: string;
    value?: string;
    label?: string;
    placeholder?: string;
    icon?: string;
    size?: ControlSize;
    type?: InputType;
    fullWidth?: boolean;
    /** It has several lines, and room for this many. */
    rows?: number;
    autoFocus?: boolean;
    disabled?: boolean;
    error?: string;
    /** It looks wrong, as with an `error`, where something beside it says why. */
    invalid?: boolean;
    /** Sent with the text, at each change. */
    onInput?: (value: string) => unknown;
    /** Sent with the text, at Enter. */
    onSubmit?: (value: string) => unknown;
    /** After that, or without it after `onChange`, it's empty at once, for what's written next. */
    clears?: boolean;
    /** Sent at Escape. */
    onEscape?: (value: any) => unknown;
    /** Sent with the text, at Enter or when it's left, if that's something else than before. */
    onChange?: (value: string) => unknown;
    /** Sent when it's left, whatever is in it. */
    onBlur?: (value: any) => unknown;
    /** The most characters. */
    maxLength?: number;
    /** It's a folder of the computer that the window is on, and a button with these words has someone pick it. A browser can't do that, and leaves it out. */
    choose?: string;
    /** Buttons beside it. */
    action?: Children;
}

/** Things to set, one under the other. */
export interface PaperSettingListProps {
    key?: string;
    /** `PaperSettingItem`s. */
    children?: Children;
}

/** One of them, and what sets it: that gets its title as its name. What's typed in or dragged is as wide as a field, or as the list where it's as narrow as a phone. */
export interface PaperSettingItemProps {
    key?: string;
    title?: string;
    /** Of that, such as for a command. */
    family?: TextFamily;
    description?: string;
    /** What can go wrong with it, in bold after that. */
    warning?: string;
    /** It's left out anywhere else. */
    only?: ShownIn;
    children?: Children;
}

/** A number that's dragged to what it should be. */
export interface PaperRangeProps {
    key?: string;
    value?: number;
    min?: number;
    max?: number;
    /** 1 unless this says otherwise. */
    step?: number;
    /** How it's told, such as `{value} GB`. */
    formatValue?: string;
    /** Where there's a tick under it. */
    marks?: number[];
    disabled?: boolean;
    /** Sent with the number once it's let go of, and at each key. */
    onChange?: (value: number) => unknown;
}

/** A filter, or another way to look at something, that's on or off. */
export interface PaperChipProps {
    icon?: string;
    /** Instead of that, a small rectangle this wide and tall, for the size of something. */
    shape?: string;
    selected?: boolean;
    count?: number;
    onClick?: (value: any) => unknown;
    children?: string;
}

/** A choice between a few things, all of them in view. */
export interface PaperSelectorProps {
    key?: string;
    direction?: Direction;
    /** The chosen item's `value`. */
    value?: string;
    /** Sent with the chosen item's `value`. */
    onValueChange?: (value: string) => unknown;
    /** `PaperSelectorItem`s. */
    children?: Children;
}

export interface PaperSelectorItemProps {
    value?: string;
    icon?: Children;
    /** May have looks of its own (`styled`). */
    description?: string;
    disabled?: boolean;
    children?: string;
}

/** A choice between many things, in a menu that opens. */
export interface PaperSelectMenuProps {
    key?: string;
    /** The chosen item's `value`. */
    value?: string;
    label?: string;
    placeholder?: string;
    disabled?: boolean;
    fullWidth?: boolean;
    /** The menu has a field to search it with. */
    searchable?: boolean;
    searchPlaceholder?: string;
    /** Sent with the chosen item's `value`. */
    onValueChange?: (value: string) => unknown;
    /** `PaperSelectMenuItem`s. */
    children?: Children;
}

export interface PaperSelectMenuItemProps {
    value?: string;
    icon?: string;
    /** Instead of an icon, a picture as a `PaperIcon`. */
    front?: Children;
    /** A line under it. */
    description?: string;
    disabled?: boolean;
    children?: string;
}

/** How much of something is done. */
export interface PaperProgressProps {
    /** Out of 100. Without one it only says that something is going on. */
    value?: number;
    variant?: PaperRole;
}

export interface PaperListProps {
    key?: string;
    direction?: Direction;
    variant?: ListVariant;
    /** The chosen item's `value`. */
    value?: string;
    compact?: boolean;
    borderless?: boolean;
    standalone?: boolean;
    fullWidth?: boolean;
    /** What's behind the list shows where it has no rows. */
    clear?: boolean;
    scrollable?: boolean;
    /** Takes the room its siblings leave. */
    flex?: boolean;
    /** Sent with the chosen item's `value`. */
    onValueChange?: (value: string) => unknown;
    /** Items that aren't `fixed` can be dragged. Sent with the `value` of each, in the new order. */
    onReorder?: (value: string[]) => unknown;
    children?: Children;
}

export interface PaperListItemProps {
    /** What tells it from the others. */
    value?: string;
    icon?: string;
    /** Instead of an icon, such as a `PaperAvatar`. */
    front?: Children;
    loaderStatus?: LoaderStatus;
    /** Only said on hover. Its name is in `children`. */
    title?: string;
    /** A line under its name. */
    description?: string;
    /** A second line under that. */
    more?: string;
    /** Lines under those, such as `PaperText`s in other looks. */
    about?: Children;
    /** That's on one line, ending in an ellipsis. */
    truncate?: boolean;
    /** A dot in this color before the description, for how a computer or a place is doing. */
    status?: PaperRole;
    disabled?: boolean;
    onClick?: (value: any) => unknown;
    /** Shows a close button. */
    onClosed?: (value: any) => unknown;
    onContextMenu?: (value: any) => unknown;
    /** Files can be let go on it. Sent with `FilesPut`, whose folder is the top. */
    onPut?: (value: any) => unknown;
    /** Files of these lists move there, unless the keys ask for a copy. Others are copied. */
    moves?: string[];
    /** Can't be dragged in a list whose items can, and isn't in its order. */
    fixed?: boolean;
    /** Its name. */
    children?: string;
    /** Controls at the end of the row. */
    actions?: Children;
}

/** A row that does something instead of being chosen, such as to add one to the list. */
export interface PaperListActionProps {
    key?: string;
    icon?: string;
    disabled?: boolean;
    onClick?: (value: any) => unknown;
    children?: string;
}

export interface PaperListLabelProps {
    children?: string;
}

/** The top of what a dialog shows, and the way to there. Its children stand at its end. */
export interface PaperPageBarProps {
    title?: string;
    /** What's in it, from the top. */
    crumbs?: string[];
    /** Sent with the place of the one that someone goes back to: 0 is the title. */
    onNavigate?: (value: number) => unknown;
    children?: Children;
}

/** Without a title it has no bar at its top, and without `onClose` only what's in it closes it. One that comes after another is over that. */
export interface PaperModalProps {
    key?: string;
    title?: string;
    icon?: string;
    size?: ModalSize;
    /** What's in it reaches its edges, and scrolls by itself. It's taller when it's `Full`, when it has places to go to, and when it has no title, as a wizard. */
    fill?: boolean;
    /** On a phone it's a page of its own that covers the panel, with this name. */
    page?: string;
    /** Where someone is in it, after its title. */
    crumbs?: string[];
    /** Sent with the place of the one that someone goes back to: 0 is the title. */
    onNavigate?: (value: number) => unknown;
    /** Shows a back button. */
    onBack?: (value: any) => unknown;
    onClose?: (value: any) => unknown;
    children?: Children;
    footer?: Children;
}

/** Opens under the component whose key is `target`, or at the pointer without one. */
export interface PaperContextMenuProps {
    key?: string;
    target?: string;
    /** Of `target`: with their left edges in line, or their right ones. */
    placement?: MenuPlacement;
    onClose?: (value: any) => unknown;
    children?: Children;
}

export interface PaperContextMenuItemProps {
    icon?: string;
    description?: string;
    keybind?: string;
    danger?: boolean;
    disabled?: boolean;
    /** It's only there where the view is wider than a phone. */
    wide?: boolean;
    checked?: boolean;
    /** In a `PaperFileView`'s menus, only its keys work: something else shows it. */
    hidden?: boolean;
    /** In a `PaperFileView`'s menu of one file, the window chooses it, besides those that are. */
    chooses?: boolean;
    /** As a button's. */
    picks?: FileKind;
    /** In a `PaperFileView`'s menus, it's only there when all it's about have this tag. Or with `untagged`, when not all of them do. */
    tag?: string;
    untagged?: boolean;
    /** In a `PaperFileView`'s menus, sent with the `FileRef`s that it's about. */
    onClick?: (value: any) => unknown;
    children?: string;
}

/** Its items are in a menu of their own, beside this one. */
export interface PaperContextMenuSubProps {
    icon?: string;
    label?: string;
    /** Only `PaperContextMenuItem`s. */
    children?: Children;
}

export interface PaperContextMenuHeaderProps {
    children?: string;
}

/** Each a `PaperColor` or `#rrggbb`, from the top. */
export interface PaperStripesProps {
    label?: string;
    stripes?: string[];
}

/** What a program says, a line at a time, and a field to answer it. The lines are in `file`, a `live` one if there may be more: each is a `ConsoleLine` as JSON, and ends in a line break. */
export interface PaperConsoleProps {
    /** With the same key, another file's lines take the place of these once they're there. */
    key?: string;
    file?: string;
    /** It's a text from a file: its lines are close together, without marks or colors for what they are. */
    plain?: boolean;
    showInput?: boolean;
    placeholder?: string;
    /** The icon before what's typed. */
    prompt?: string;
    /** Sent with what was typed, at Enter. */
    onCommand?: (value: string) => unknown;
    /** Shown while there are no lines. */
    empty?: Children;
}

export const PaperFlex = make<PaperFlexProps>("PaperFlex", ["children"]);
export const PaperPage = make<PaperPageProps>("PaperPage", ["children"]);
export const PaperPanel = make<PaperPanelProps>("PaperPanel", ["menu", "children"]);
export const PaperSplit = make<PaperSplitProps>("PaperSplit", ["side", "children"]);
export const PaperPlaces = make<PaperPlacesProps>("PaperPlaces", ["children"]);
export const PaperAside = make<PaperAsideProps>("PaperAside", ["children", "aside"]);
export const PaperTabs = make<PaperTabsProps>("PaperTabs", ["tabs", "tools", "children"]);
export const PaperPageHeader = make<PaperPageHeaderProps>("PaperPageHeader", ["children"]);
export const PaperGrid = make<PaperGridProps>("PaperGrid", ["children"]);
export const PaperSectionHeader = make<PaperSectionHeaderProps>("PaperSectionHeader", ["front", "children"]);
export const PaperCard = make<PaperCardProps>("PaperCard", ["children"]);
export const PaperMediaCard = make<PaperMediaCardProps>("PaperMediaCard", ["instead", "icon", "badge", "footerLeft", "footerRight"]);
export const PaperAvatar = make<PaperAvatarProps>("PaperAvatar", []);
export const PaperStatTile = make<PaperStatTileProps>("PaperStatTile", []);
export const PaperSeparator = make<PaperSeparatorProps>("PaperSeparator", []);
export const PaperText = make<PaperTextProps>("PaperText", []);
export const PaperCode = make<PaperCodeProps>("PaperCode", []);
export const PaperIcon = make<PaperIconProps>("PaperIcon", []);
export const PaperBadge = make<PaperBadgeProps>("PaperBadge", []);
export const PaperLoader = make<PaperLoaderProps>("PaperLoader", []);
export const PaperMarkdown = make<PaperMarkdownProps>("PaperMarkdown", []);
export const PaperImage = make<PaperImageProps>("PaperImage", ["children"]);
export const PaperGallery = make<PaperGalleryProps>("PaperGallery", []);
export const PaperSwatch = make<PaperSwatchProps>("PaperSwatch", []);
export const PaperTable = make<PaperTableProps>("PaperTable", ["children"]);
export const PaperTableRow = make<PaperTableRowProps>("PaperTableRow", ["children"]);
export const PaperLoaderGroup = make<PaperLoaderGroupProps>("PaperLoaderGroup", ["children"]);
export const PaperWizardStep = make<PaperWizardStepProps>("PaperWizardStep", ["children", "back", "footer"]);
export const PaperQuote = make<PaperQuoteProps>("PaperQuote", ["children"]);
export const PaperError = make<PaperErrorProps>("PaperError", []);
export const PaperEmptyState = make<PaperEmptyStateProps>("PaperEmptyState", ["children"]);
export const PaperButton = make<PaperButtonProps>("PaperButton", ["children"]);
export const PaperButtonGroup = make<PaperButtonGroupProps>("PaperButtonGroup", ["children"]);
export const PaperCopyButton = make<PaperCopyButtonProps>("PaperCopyButton", []);
export const PaperLink = make<PaperLinkProps>("PaperLink", []);
export const PaperToggle = make<PaperToggleProps>("PaperToggle", []);
export const PaperCollapsible = make<PaperCollapsibleProps>("PaperCollapsible", ["children"]);
export const PaperCheckbox = make<PaperCheckboxProps>("PaperCheckbox", []);
export const PaperInput = make<PaperInputProps>("PaperInput", ["action"]);
export const PaperSettingList = make<PaperSettingListProps>("PaperSettingList", ["children"]);
export const PaperSettingItem = make<PaperSettingItemProps>("PaperSettingItem", ["children"]);
export const PaperRange = make<PaperRangeProps>("PaperRange", []);
export const PaperChip = make<PaperChipProps>("PaperChip", []);
export const PaperSelector = make<PaperSelectorProps>("PaperSelector", ["children"]);
export const PaperSelectorItem = make<PaperSelectorItemProps>("PaperSelectorItem", ["icon"]);
export const PaperSelectMenu = make<PaperSelectMenuProps>("PaperSelectMenu", ["children"]);
export const PaperSelectMenuItem = make<PaperSelectMenuItemProps>("PaperSelectMenuItem", ["front"]);
export const PaperProgress = make<PaperProgressProps>("PaperProgress", []);
export const PaperList = make<PaperListProps>("PaperList", ["children"]);
export const PaperListItem = make<PaperListItemProps>("PaperListItem", ["front", "about", "actions"]);
export const PaperListAction = make<PaperListActionProps>("PaperListAction", []);
export const PaperListLabel = make<PaperListLabelProps>("PaperListLabel", []);
export const PaperPageBar = make<PaperPageBarProps>("PaperPageBar", ["children"]);
export const PaperModal = make<PaperModalProps>("PaperModal", ["children", "footer"]);
export const PaperContextMenu = make<PaperContextMenuProps>("PaperContextMenu", ["children"]);
export const PaperContextMenuItem = make<PaperContextMenuItemProps>("PaperContextMenuItem", []);
export const PaperContextMenuSub = make<PaperContextMenuSubProps>("PaperContextMenuSub", ["children"]);
export const PaperContextMenuHeader = make<PaperContextMenuHeaderProps>("PaperContextMenuHeader", []);
export const PaperStripes = make<PaperStripesProps>("PaperStripes", []);
export const PaperConsole = make<PaperConsoleProps>("PaperConsole", ["empty"]);
