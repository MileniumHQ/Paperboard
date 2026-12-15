// The components people can put on a page: a fixed list of PaperUI
// components, each with what it starts as and what can be changed about it.
// This is data only. The canvas maps each type to the real PaperUI
// component, and the inspector draws each prop's control.
import type { PaperSpacingSize } from "@mileniumhq/paperui";
import { PAGE, STACK, type PropValue } from "./contract";
import { t } from "../lang";

/** Where a component sits in the library; "common" is a pick that also shows in its own category. */
export type Category = "common" | "text" | "media" | "inputs" | "data" | "layout";
export const CATEGORIES: readonly Category[] = ["common", "text", "media", "inputs", "data", "layout"];

export const categoryLabel = (category: Category): string =>
    ({
        common: t("categories.common"),
        text: t("categories.text"),
        media: t("categories.media"),
        inputs: t("categories.inputs"),
        data: t("categories.data"),
        layout: t("categories.layout"),
    })[category];

/**
 * How a prop is edited:
 * - text: one line of plain text (a link's address)
 * - richText: text mixed with values (RichText)
 * - icon: a PaperSymbol (an icon, an emoji or a monogram), or empty for none
 * - choice: one of `choices` (a style, a tone)
 * - spacing / align / background: the plain-word settings (SPACING, ALIGNS, BACKGROUNDS)
 * - toggle: on or off
 * - number: a number, or a number value (ValueRef)
 * - valueList: a list value (ValueRef)
 * - image: a picture the owner chooses (editor/images.ts), by its name, or "" for none
 * - background: also a fill of the owner's own (a color, a gradient, a picture)
 * - links: a navbar's links, each words and an address
 */
export type ControlKind = "text" | "richText" | "icon" | "choice" | "spacing" | "align" | "background" | "toggle" | "number" | "valueList" | "image" | "links";

export interface Choice {
    value: string;
    label: () => string;
}

export interface PropSpec {
    key: string;
    label: () => string;
    control: ControlKind;
    /** a choice control's options */
    choices?: readonly Choice[];
    /** under "More" in the inspector, not with the main settings */
    more?: true;
}

export interface ComponentSpec {
    /** the node type a page document stores */
    type: string;
    /** its own category; `common` also lists it under Common */
    category: Exclude<Category, "common">;
    common?: true;
    label: () => string;
    /** a Material Symbols name */
    icon: string;
    /** the props a new one starts with, in the current language */
    defaults: () => Record<string, PropValue>;
    props: readonly PropSpec[];
    /** holds other nodes, stacked */
    children?: true;
    /** its children side by side rather than stacked (a navbar's buttons) */
    axis?: "row";
    /** fires its node's named event when pressed */
    fires?: true;
    /**
     * How wide it is in a container. "own": its own size, following Align in
     * a column (a button). "tile": a tile's width in a column, following
     * Align, and stretched to the row's height beside others (a stat).
     * Anything else takes the whole width.
     */
    size?: "own" | "tile";
    /** words: in a column it sits closer to words just above it, as lines of one passage do */
    prose?: true;
    /** at a page's top level it runs edge to edge, its content still keeping to the page's width; anywhere else it is a box */
    bleed?: true;
    /** its library tile shows its icon: at its defaults it draws nothing, or too little to see */
    iconTile?: true;
    /** its library tile draws it across the tile, since it has no width of its own (a line, a bar, a card); anything else is drawn at its own size, centered */
    wideTile?: true;
}

// ─── The plain-word settings ────────────────────────────────────────────────

export type Spacing = "tight" | "normal" | "roomy";
/** Each spacing on PaperUI's spacing scale, for padding and gap alike. */
export const SPACING: Record<Spacing, PaperSpacingSize> = { tight: "half", normal: "full", roomy: "double" };
export const SPACINGS: readonly Choice[] = [
    { value: "tight", label: () => t("settings.spacing.tight") },
    { value: "normal", label: () => t("settings.spacing.normal") },
    { value: "roomy", label: () => t("settings.spacing.roomy") },
];

export type Align = "start" | "center" | "end";
export const ALIGNS: readonly Choice[] = [
    { value: "start", label: () => t("settings.align.start") },
    { value: "center", label: () => t("settings.align.center") },
    { value: "end", label: () => t("settings.align.end") },
];

/** PaperCard's surfaces, shown as swatches. */
export type Background = "front" | "frontest" | "back" | "element" | "transparent";
export const BACKGROUNDS: readonly Choice[] = [
    { value: "front", label: () => t("settings.background.front") },
    { value: "frontest", label: () => t("settings.background.frontest") },
    { value: "back", label: () => t("settings.background.back") },
    { value: "element", label: () => t("settings.background.element") },
    { value: "transparent", label: () => t("settings.background.transparent") },
];

const TONES: readonly Choice[] = [
    { value: "primary", label: () => t("settings.tone.primary") },
    { value: "success", label: () => t("settings.tone.success") },
    { value: "warning", label: () => t("settings.tone.warning") },
    { value: "danger", label: () => t("settings.tone.danger") },
];

// the props most components share
const spacing: PropSpec = { key: "spacing", label: () => t("settings.spacing.label"), control: "spacing" };
const align: PropSpec = { key: "align", label: () => t("settings.align.label"), control: "align" };
const background: PropSpec = { key: "background", label: () => t("settings.background.label"), control: "background" };
const icon: PropSpec = { key: "icon", label: () => t("props.icon"), control: "icon" };
const tone: PropSpec = { key: "tone", label: () => t("props.tone"), control: "choice", choices: TONES };
/** set off the page by PaperUI's depth */
const raised: PropSpec = { key: "raised", label: () => t("props.raised"), control: "toggle", more: true };
/** its outline; off, it sits on its surface alone */
const border: PropSpec = { key: "border", label: () => t("props.border"), control: "toggle" };

const rich = (text: string): PropValue => [{ text }];

// ─── The library ────────────────────────────────────────────────────────────

export const COMPONENTS: readonly ComponentSpec[] = [
    // text
    {
        type: "header",
        prose: true,
        category: "text",
        common: true,
        label: () => t("components.header"),
        icon: "title",
        defaults: () => ({ title: rich(t("defaults.title")), subtitle: rich(""), icon: "" }),
        props: [
            { key: "title", label: () => t("props.title"), control: "richText" },
            { key: "subtitle", label: () => t("props.subtitle"), control: "richText" },
            icon,
        ],
    },
    {
        type: "text",
        prose: true,
        category: "text",
        common: true,
        label: () => t("components.text"),
        icon: "notes",
        defaults: () => ({ text: rich(t("defaults.text")), style: "body", align: "start" }),
        props: [
            { key: "text", label: () => t("props.text"), control: "richText" },
            {
                key: "style",
                label: () => t("props.style"),
                control: "choice",
                choices: [
                    { value: "headline", label: () => t("settings.textStyle.headline") },
                    { value: "title", label: () => t("settings.textStyle.title") },
                    { value: "subheading", label: () => t("settings.textStyle.subheading") },
                    { value: "heading", label: () => t("settings.textStyle.heading") },
                    { value: "body", label: () => t("settings.textStyle.body") },
                    { value: "caption", label: () => t("settings.textStyle.caption") },
                ],
            },
            align,
        ],
    },
    {
        type: "sectionHeader",
        prose: true,
        category: "text",
        label: () => t("components.sectionHeader"),
        icon: "segment",
        defaults: () => ({ title: rich(t("defaults.title")), icon: "" }),
        props: [{ key: "title", label: () => t("props.title"), control: "richText" }, icon],
    },
    {
        type: "link",
        size: "own",
        prose: true,
        category: "text",
        common: true,
        label: () => t("components.link"),
        icon: "link",
        defaults: () => ({ text: rich(t("defaults.link")), url: "", marker: true }),
        props: [
            { key: "text", label: () => t("props.text"), control: "richText" },
            { key: "url", label: () => t("props.url"), control: "text" },
            { key: "marker", label: () => t("props.marker"), control: "toggle" },
        ],
    },
    {
        type: "quote",
        category: "text",
        label: () => t("components.quote"),
        icon: "format_quote",
        defaults: () => ({ title: rich(""), text: rich(t("defaults.text")), tone: "primary", icon: "" }),
        props: [
            { key: "title", label: () => t("props.title"), control: "richText" },
            { key: "text", label: () => t("props.text"), control: "richText" },
            tone,
            { ...icon, more: true },
        ],
    },
    {
        type: "markdown",
        prose: true,
        category: "text",
        label: () => t("components.markdown"),
        icon: "markdown",
        defaults: () => ({ text: rich(t("defaults.text")) }),
        props: [{ key: "text", label: () => t("props.text"), control: "richText" }],
    },
    {
        type: "code",
        category: "text",
        label: () => t("components.code"),
        icon: "code",
        defaults: () => ({ text: rich(t("defaults.code")) }),
        props: [{ key: "text", label: () => t("props.text"), control: "richText" }],
    },

    // media
    {
        type: "icon",
        size: "own",
        category: "media",
        common: true,
        label: () => t("components.icon"),
        icon: "star",
        iconTile: true,
        defaults: () => ({ icon: "star" }),
        props: [icon],
    },
    {
        type: "image",
        category: "media",
        common: true,
        label: () => t("components.image"),
        icon: "image",
        // a new one has no picture yet, so it draws nothing
        iconTile: true,
        defaults: () => ({ image: "", alt: "" }),
        props: [
            { key: "image", label: () => t("props.image"), control: "image" },
            { key: "alt", label: () => t("props.description"), control: "text" },
        ],
    },
    {
        type: "video",
        category: "media",
        label: () => t("components.video"),
        icon: "movie",
        iconTile: true,
        defaults: () => ({ url: "" }),
        props: [{ key: "url", label: () => t("props.videoUrl"), control: "text" }],
    },
    {
        type: "audio",
        category: "media",
        label: () => t("components.audio"),
        icon: "music_note",
        iconTile: true,
        defaults: () => ({ url: "" }),
        props: [{ key: "url", label: () => t("props.audioUrl"), control: "text" }],
    },

    // inputs
    {
        type: "button",
        size: "own",
        category: "inputs",
        common: true,
        fires: true,
        label: () => t("components.button"),
        icon: "smart_button",
        defaults: () => ({ label: rich(t("defaults.button")), icon: "", style: "primary", raised: false }),
        props: [
            { key: "label", label: () => t("props.label"), control: "richText" },
            icon,
            {
                key: "style",
                label: () => t("props.style"),
                control: "choice",
                choices: [
                    { value: "primary", label: () => t("settings.buttonStyle.primary") },
                    { value: "outline", label: () => t("settings.buttonStyle.outline") },
                    { value: "text", label: () => t("settings.buttonStyle.text") },
                    { value: "danger", label: () => t("settings.buttonStyle.danger") },
                ],
            },
            raised,
        ],
    },

    // data
    {
        type: "stat",
        size: "tile",
        category: "data",
        common: true,
        label: () => t("components.stat"),
        icon: "monitoring",
        defaults: () => ({ label: rich(t("defaults.label")), value: rich(t("defaults.value")), icon: "", tone: "primary", raised: false, border: true }),
        props: [
            { key: "label", label: () => t("props.label"), control: "richText" },
            { key: "value", label: () => t("props.value"), control: "richText" },
            icon,
            border,
            { ...tone, more: true },
            raised,
        ],
    },
    {
        type: "badge",
        size: "own",
        prose: true,
        category: "data",
        common: true,
        label: () => t("components.badge"),
        icon: "label",
        defaults: () => ({ text: rich(t("defaults.badge")), tone: "primary", icon: "" }),
        props: [{ key: "text", label: () => t("props.text"), control: "richText" }, tone, { ...icon, more: true }],
    },
    {
        type: "progress",
        category: "data",
        label: () => t("components.progress"),
        icon: "linear_scale",
        wideTile: true,
        defaults: () => ({ value: 0, max: 100, tone: "primary" }),
        props: [
            { key: "value", label: () => t("props.value"), control: "number" },
            { key: "max", label: () => t("props.max"), control: "number", more: true },
            { ...tone, more: true },
        ],
    },
    {
        type: "list",
        category: "data",
        common: true,
        label: () => t("components.list"),
        icon: "format_list_bulleted",
        iconTile: true,
        defaults: () => ({ ordered: false, border: true }),
        props: [
            { key: "items", label: () => t("props.items"), control: "valueList" },
            { key: "ordered", label: () => t("props.ordered"), control: "toggle" },
            border,
        ],
    },
    {
        type: "emptyState",
        category: "data",
        label: () => t("components.emptyState"),
        icon: "inbox",
        // drawn small, its message is one stray word: its icon says more
        iconTile: true,
        defaults: () => ({ title: rich(t("defaults.title")), description: rich(""), icon: "inbox" }),
        props: [
            { key: "title", label: () => t("props.title"), control: "richText" },
            { key: "description", label: () => t("props.description"), control: "richText" },
            icon,
        ],
    },

    // layout
    {
        type: "card",
        category: "layout",
        common: true,
        children: true,
        label: () => t("components.card"),
        icon: "crop_square",
        wideTile: true,
        defaults: () => ({ spacing: "normal", align: "start", background: "front", border: true, raised: false }),
        props: [spacing, align, background, border, raised],
    },
    {
        type: "section",
        category: "layout",
        children: true,
        bleed: true,
        label: () => t("components.section"),
        icon: "view_day",
        wideTile: true,
        defaults: () => ({ spacing: "roomy", align: "center", background: "front" }),
        props: [spacing, align, background],
    },
    {
        type: "navbar",
        category: "layout",
        children: true,
        axis: "row",
        bleed: true,
        label: () => t("components.navbar"),
        icon: "toolbar",
        wideTile: true,
        defaults: () => ({ logo: "", icon: "", title: rich(t("defaults.title")), links: [{ label: t("defaults.link"), url: "" }], background: "transparent" }),
        props: [
            { key: "logo", label: () => t("props.logo"), control: "image" },
            icon,
            { key: "title", label: () => t("props.title"), control: "richText" },
            { key: "links", label: () => t("props.links"), control: "links" },
            background,
        ],
    },
    {
        type: "divider",
        category: "layout",
        common: true,
        label: () => t("components.divider"),
        icon: "horizontal_rule",
        wideTile: true,
        defaults: () => ({}),
        props: [],
    },
    {
        type: "space",
        category: "layout",
        label: () => t("components.space"),
        icon: "expand",
        iconTile: true,
        defaults: () => ({ size: "normal" }),
        props: [{ key: "size", label: () => t("props.size"), control: "spacing" }],
    },
];

// ─── The nodes the document makes itself ────────────────────────────────────
// Not in the library: the page is every document's root, and stacks are made
// and dissolved by dropping (lib/document.ts). They still have settings.

export const PAGE_SPEC: ComponentSpec = {
    type: PAGE,
    category: "layout",
    children: true,
    label: () => t("components.page"),
    icon: "web",
    defaults: () => ({ spacing: "normal", align: "start", background: "back" }),
    props: [spacing, align, background],
};

export const STACK_SPEC: ComponentSpec = {
    type: STACK,
    category: "layout",
    children: true,
    // a new stack is a row; one on a page is named by its axis (labelOf)
    label: () => t("components.row"),
    icon: "view_column",
    defaults: () => ({ direction: "row" }),
    props: [
        {
            key: "direction",
            label: () => t("props.direction"),
            control: "choice",
            choices: [
                { value: "column", label: () => t("settings.direction.column") },
                { value: "row", label: () => t("settings.direction.row") },
            ],
        },
    ],
};

const BY_TYPE = new Map([PAGE_SPEC, STACK_SPEC, ...COMPONENTS].map((spec) => [spec.type, spec]));

/** The spec of a node type; throws for a type Builder doesn't have (a document from a newer Builder). */
export function specOf(type: string): ComponentSpec {
    const spec = BY_TYPE.get(type);
    if (!spec) throw new Error(`Builder has no component "${type}"`);
    return spec;
}

/** The library's components in one category, Common included. */
export function componentsIn(category: Category): ComponentSpec[] {
    return COMPONENTS.filter((spec) => (category === "common" ? spec.common : spec.category === category));
}
