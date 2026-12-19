// What Builder's page and its service say to each other, and the page
// document they pass back and forth. Both import this file, so it runs in
// the browser and in Node and imports neither.
import { defineContract, shape, type Infer, type Shape } from "@mileniumhq/paperapi";
import { googleFont } from "./fonts";

/** Passed explicitly to every API call: ambient scope resolves to the last panel imported. */
export const PANEL_ID = "dev.paperboard.builder";

// ─── Values ─────────────────────────────────────────────────────────────────
// A page's values are set by the Blocks panel ("Set page value") and only
// shown by the page. The document names them; the service keeps what each
// holds now, so the editor saving a page never overwrites what Blocks set.

const valueType = shape.oneOf("text", "number", "list");
export type ValueType = Infer<typeof valueType>;

const valueDefinition = shape.object({ name: shape.text(), type: valueType });
/** A value the page declares: its name (unique in the page) and its type. */
export type ValueDefinition = Infer<typeof valueDefinition>;

const valueData = shape.either(
    shape.object({ type: shape.oneOf("text"), value: shape.text() }),
    shape.object({ type: shape.oneOf("number"), value: shape.number() }),
    shape.object({ type: shape.oneOf("list"), value: shape.list(shape.text()) }),
);
/** What a value holds now, with its type. */
export type ValueData = Infer<typeof valueData>;

/** A value as the page shows it: its name, type and what it holds now. */
export type PageValue = { name: string } & ValueData;

const valueRef = shape.object({ value: shape.text() });
/** A place that shows a value, by its name. */
export type ValueRef = Infer<typeof valueRef>;

const textSegment = shape.either(shape.object({ text: shape.text() }), valueRef);
/** A piece of rich text: literal text, or a value shown in its place. */
export type TextSegment = Infer<typeof textSegment>;
/** Text that mixes literal pieces with values; the editor shows values as chips. */
export type RichText = TextSegment[];

const conditionOp = shape.oneOf("is", "isNot", "more", "less");
/** How a condition compares: is / is not for every type; more / less for numbers only. */
export type ConditionOp = Infer<typeof conditionOp>;

const condition = shape.object({
    /** the value compared, by name */
    value: shape.text(),
    op: conditionOp,
    /** the literal it is compared to; for a list value, "is" means the list holds it */
    to: shape.either(shape.text(), shape.number()),
});
/** "Show when": one value compared to a literal. */
export type Condition = Infer<typeof condition>;

// ─── The page document ──────────────────────────────────────────────────────

/** A color as #rrggbb, in lowercase. */
export type HexColor = `#${string}`;
const isHexColor = (value: unknown): value is HexColor => typeof value === "string" && /^#[\da-f]{6}$/.test(value);

const hexColor = shape.read((value): HexColor => {
    if (!isHexColor(value)) throw new Error("expected a color as #rrggbb");
    return value;
});
const imageName = shape.read((value): string => {
    if (typeof value !== "string" || !isImageName(value)) throw new Error("expected a picture's name");
    return value;
});

/** Which way a gradient runs: top to bottom, left to right, or corner to corner. */
export const GRADIENT_DIRECTIONS = ["down", "across", "diagonal"] as const;

const fill = shape.either(
    shape.object({ color: hexColor }),
    shape.object({ from: hexColor, to: hexColor, direction: shape.oneOf(...GRADIENT_DIRECTIONS) }),
    shape.object({ image: imageName }),
);
/** A background of the owner's own, over a surface: one color, a gradient of two, or a picture. */
export type Fill = Infer<typeof fill>;

const navLink = shape.object({ label: shape.text(), url: shape.text() });
/** One of a navbar's links: its words and where it goes. */
export type NavLink = Infer<typeof navLink>;

const propValue = shape.either(shape.text(), shape.number(), shape.boolean(), shape.list(textSegment), shape.list(navLink), valueRef, fill);
/**
 * One prop's value: literal text, a number, a toggle, rich text, a value
 * (a number prop showing a number value, a list prop showing a list value),
 * a background of the owner's own, or a navbar's links. Which one a prop
 * takes is its control's (lib/components.ts).
 */
export type PropValue = Infer<typeof propValue>;

const isObject = (value: PropValue | undefined): value is Exclude<PropValue, string | number | boolean | unknown[]> =>
    typeof value === "object" && !Array.isArray(value);
/** A prop showing a value, by its name. */
export const isValueRef = (value: PropValue | undefined): value is ValueRef => isObject(value) && "value" in value;
/** Rich text: every piece literal text or a value (an empty list is either). */
export const isRichText = (value: PropValue | undefined): value is RichText =>
    Array.isArray(value) && value.every((part) => "text" in part || "value" in part);
/** A navbar's links (an empty list is either). */
export const isNavLinks = (value: PropValue | undefined): value is NavLink[] =>
    Array.isArray(value) && value.every((part) => "label" in part && "url" in part);
/** A prop holding a background of the owner's own. */
export const isFill = (value: PropValue | undefined): value is Fill => isObject(value) && !("value" in value);

// ─── Images ─────────────────────────────────────────────────────────────────
// An Image node names a picture the owner chose: the page copies it into the
// panel's files as images/<name>, picked (files.importFile) or dropped
// (putImage, then finishImage), and reads it back in pieces (readImage).
// A name is only ever made once, so a picture never changes under its name.

/** The folder of the panel's files that pictures are kept in. */
export const IMAGES = "images";
/** The most bytes a picture can be: a page's picture, not a photo library's original. */
export const IMAGE_BYTES = 25 * 1024 * 1024;
/** The most bytes one readImage or putImage piece carries. */
export const IMAGE_PIECE_BYTES = 4 * 1024 * 1024;
/** A picture's name: a random UUID, so it can't point anywhere else. */
export const isImageName = (name: string): boolean => /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(name);

/** The node types the document itself knows; every other type is a component in lib/components.ts. */
export const PAGE = "page";
/** Children side by side or stacked, made and dissolved by dropping (lib/document.ts), never from the library. */
export const STACK = "stack";

/**
 * One thing on a page. `children` is there exactly when the node holds
 * others (the page, a stack, a card); a stack's `props.direction` is "row"
 * (Side by side) or "column" (Stacked).
 */
export interface PageNode {
    id: string;
    /** PAGE, STACK, or a component's type id */
    type: string;
    props: Record<string, PropValue>;
    children?: PageNode[];
    /** shown only while this holds */
    showWhen?: Condition;
    /** the named event a button fires when pressed; a Blocks trigger listens for it */
    event?: string;
}

// recursive: a node's children are nodes, checked when a check reaches them
const pageNode: Shape<PageNode> = {
    check: (value, at, strict) => pageNodeFields.check(value, at, strict),
};
const pageNodeFields = shape.object({
    id: shape.text(),
    type: shape.text(),
    props: shape.record(propValue),
    children: shape.optional(shape.list(pageNode)),
    showWhen: shape.optional(condition),
    event: shape.optional(shape.text()),
});

// ─── The site's look ────────────────────────────────────────────────────────
// A few choices, each a PaperUI token set over the site's pages alone
// (canvas/look.tsx): the editor around them keeps Paperboard's own look. The
// first four are the presets every site has; the rest are finer choices a
// site may make, and each one left out keeps the preset's.

/** The page's main color: buttons, links, progress. Any other is a #rrggbb color. */
export const ACCENTS = ["blue", "purple", "green", "orange", "pink", "teal"] as const;
export const CORNERS = ["sharp", "normal", "round"] as const;
export const FONTS = ["standard", "rounded", "mono"] as const;
/** auto follows the visitor's light or dark setting */
export const MODES = ["auto", "light", "dark"] as const;
/** how much room is around and between things */
export const DENSITIES = ["compact", "normal", "roomy"] as const;
/** how far cards lift off the page */
export const SHADOWS = ["flat", "soft", "raised"] as const;
/** headings' letter spacing */
export const HEADING_SPACINGS = ["tight", "normal", "wide"] as const;
/** the most a custom corner radius can be, in pixels */
export const MAX_RADIUS = 32;

const fontName = shape.read((value): string => {
    if (typeof value !== "string" || !googleFont(value)) throw new Error("expected one of Builder's Google Fonts");
    return value;
});
const radius = shape.read((value): number => {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_RADIUS) throw new Error(`expected whole pixels from 0 to ${MAX_RADIUS}`);
    return value;
});

const pageStyle = shape.object({
    accent: shape.either(shape.oneOf(...ACCENTS), hexColor),
    corners: shape.oneOf(...CORNERS),
    font: shape.oneOf(...FONTS),
    mode: shape.oneOf(...MODES),
    /** the page's own background, and its cards' (worked out from the page's without one); it decides light or dark itself, over mode */
    surfaces: shape.optional(shape.object({ page: hexColor, cards: shape.optional(hexColor) })),
    /** a Google Font for headings and titles; without one they use the body's */
    headingFont: shape.optional(fontName),
    /** a Google Font for everything else, over font */
    bodyFont: shape.optional(fontName),
    headingSpacing: shape.optional(shape.oneOf(...HEADING_SPACINGS)),
    /** corner radius in pixels, over corners */
    radius: shape.optional(radius),
    density: shape.optional(shape.oneOf(...DENSITIES)),
    shadows: shape.optional(shape.oneOf(...SHADOWS)),
});
/** How the page looks, over PaperUI's own. */
export type PageStyle = Infer<typeof pageStyle>;

/** A new site's look: PaperUI's own. */
export const DEFAULT_STYLE: PageStyle = { accent: "blue", corners: "normal", font: "standard", mode: "auto" };

const pageDocument = shape.object({
    values: shape.list(valueDefinition),
    /** the page itself: a node of type PAGE, its children stacked */
    root: pageNode,
});
/** What one page is: its values and its tree of nodes. */
export type PageDocument = Infer<typeof pageDocument>;

const sitePage = shape.object({
    /** unique among every site's pages: Blocks names a page by it alone */
    id: shape.text(),
    name: shape.text(),
    values: shape.list(valueDefinition),
    root: pageNode,
});
/** A page in its site: its id and name over its document. */
export type SitePage = Infer<typeof sitePage>;

export const siteDocument = shape.object({
    /** the look every page of the site shares */
    style: pageStyle,
    /** the site's pages, in the order the Pages list shows them */
    pages: shape.list(sitePage),
});
/** Everything a site is: its look and its pages, edited and saved as one. */
export type SiteDocument = Infer<typeof siteDocument>;

const siteSummary = shape.object({
    id: shape.text(),
    name: shape.text(),
    /** when it was last changed in the editor, in ms; what Blocks sets doesn't count. Each save moves it on, so it also says which save the site is at */
    edited: shape.number(),
    /** why the site's file couldn't be read, for a broken site: it can only be deleted */
    error: shape.optional(shape.text()),
});
/** A site as the home screen shows it. */
export type SiteSummary = Infer<typeof siteSummary>;

const bySite = shape.object({ site: shape.text() });

const builderState = shape.object({
    /** every site, the most recently edited first */
    sites: shape.list(siteSummary),
    /** the service has read its sites */
    loaded: shape.boolean(),
});
/** What the service announces: its sites. */
export type BuilderState = Infer<typeof builderState>;

/** The longest name a site takes. */
export const MAX_SITE_NAME = 80;

export const builderContract = defineContract(PANEL_ID, {
    calls: {
        /** makes a site with one empty page */
        createSite: { input: shape.object({ name: shape.text() }), output: siteSummary },
        renameSite: { input: shape.object({ site: shape.text(), name: shape.text() }), output: shape.nothing() },
        /** a copy beside it, with what Blocks set its values to, under new page ids */
        duplicateSite: { input: bySite, output: siteSummary },
        /** removes the site, its pages and their values */
        deleteSite: { input: bySite, output: shape.nothing() },
        /** the site's document, and its `edited` as the document is: what a save of it is based on */
        loadSite: { input: bySite, output: shape.object({ document: siteDocument, edited: shape.number() }) },
        /**
         * Keeps the site's document, made from the site as it was at `base`
         * (its `edited`). Answers its new `edited`, which the sites list
         * announces too, or null when the site was saved since: then
         * nothing is kept, so two windows never write over each other.
         * `renamed` lists the values renamed since the last save, in order,
         * with their page: what Blocks set each to moves with it. A page
         * left out goes with its values.
         */
        saveSite: {
            input: shape.object({
                site: shape.text(),
                document: siteDocument,
                base: shape.number(),
                renamed: shape.optional(shape.list(shape.object({ page: shape.text(), from: shape.text(), to: shape.text() }))),
            }),
            output: shape.nullable(shape.number()),
        },
        /**
         * A button on the page was pressed: Blocks' "When <page> button
         * <button> is pressed" runs. Refused for an event the page's
         * document doesn't give a button: a visitor only fires what the
         * owner made.
         */
        fireEvent: { input: shape.object({ page: shape.text(), event: shape.text() }), output: shape.nothing() },
        /** the piece of picture `name` at `offset`, as base64, and the picture's whole size */
        readImage: { input: shape.object({ name: shape.text(), offset: shape.number() }), output: shape.object({ data: shape.text(), size: shape.number() }) },
        /** the piece of new picture `name` at `offset`, as base64; the picture can't be shown until finishImage */
        putImage: { input: shape.object({ name: shape.text(), offset: shape.number(), data: shape.text() }), output: shape.nothing() },
        /** every piece of picture `name` is in: it can be shown */
        finishImage: { input: shape.object({ name: shape.text() }), output: shape.nothing() },
        /** drops the pieces of picture `name` put so far */
        cancelImage: { input: shape.object({ name: shape.text() }), output: shape.nothing() },
    },
    state: {
        shape: builderState,
        initial: { sites: [], loaded: false },
    },
    keyed: {
        /** by page id: what each of its values holds now, by value name; a value Blocks never set is absent */
        values: shape.record(valueData),
    },
});
