// A page drawn with the real PaperUI components: each node type to its
// component, with its props. The editor's canvas, Preview and the library's
// thumbnails all draw through here; only `editing` and the item box differ.
// Rows are keyed on node ids, so a node keeps its view while the document
// around it changes.
import { children as resolve, createContext, createMemo, For, Index, Show, useContext, type Accessor, type Component, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
    cx,
    getVarCss,
    PaperAudio,
    PaperBadge,
    PaperButton,
    PaperCard,
    PaperCode,
    PaperEffect,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperImage,
    PaperLink,
    PaperList,
    PaperListItem,
    PaperMarkdown,
    PaperNavbar,
    PaperPageHeader,
    PaperProgress,
    PaperQuote,
    PaperSectionHeader,
    PaperSeparator,
    PaperSpacer,
    PaperStatTile,
    PaperText,
    PaperVideo,
    type PaperBackgroundSurface,
    type PaperButtonVariant,
    type PaperCardSurface,
    type PaperRole,
    type PaperTextPreset,
} from "@mileniumhq/paperui";
import { isFill, isNavLinks, isValueRef, PAGE, STACK, type PageNode, type PropValue } from "../lib/contract";
import { axisOf, createNode, type Axis } from "../lib/document";
import { SPACING, specOf, type Align, type Background, type Spacing } from "../lib/components";
import { useImageUrl } from "../editor/images";
import { CardsLook, Filled } from "./look";
import { holds, listOf, numberOf, textOf, type Values } from "./values";
import { t } from "../lang";
import styles from "./render.module.css";

/** What one node's box is given: the canvas draws its own box around a node with these. */
export interface ItemProps {
    id: string;
    /** the node's layout class (render.module.css): it takes its share of a row, or keeps its own size */
    class: string;
    /** its Show when doesn't hold now (only drawn while editing) */
    unmet: boolean;
    children: JSX.Element;
}

/** Where a page's nodes come from, and how it is drawn. */
export interface PageSource {
    /** the node with this id in what is drawn */
    node(id: string): PageNode | undefined;
    /** the page's values now */
    values: Accessor<Values>;
    /** drawn to be edited: every node shows, a node whose Show when doesn't hold set back, unset values by name, and empty containers say so */
    editing: boolean;
    /** each node's box; a plain one when not given */
    Item?: Component<ItemProps>;
    /** a button with an event was pressed; not given while editing */
    fire?(event: string): void;
    /** the library's thumbnail: an empty container sketches content in it, so what it is for reads at a glance */
    sketch?: true;
}

const Source = createContext<PageSource>();
/** Drawn inside a card: what has a card of its own drops it, so no box sits in a box. */
const InCard = createContext(false);

function useSource(): PageSource {
    const source = useContext(Source);
    if (!source) throw new Error("A page node is drawn outside PageView");
    return source;
}

/** Draws a page from its root node down. */
export function PageView(props: { source: PageSource; root: string }): JSX.Element {
    return (
        <Source.Provider value={props.source}>
            <Show when={props.source.node(props.root)}>
                <PageRoot id={props.root} />
            </Show>
        </Source.Provider>
    );
}

const ALIGN: Record<Align, string> = { start: "flex-start", center: "center", end: "flex-end" };
/** The page's own backgrounds as surfaces: "Panel" is the panel's own background. */
const PAGE_BACKGROUND: Record<Background, PaperBackgroundSurface | "transparent"> = {
    front: "surface",
    frontest: "surface-raised",
    back: "surface-app",
    element: "surface-element",
    transparent: "transparent",
};

function PageRoot(props: { id: string }): JSX.Element {
    const source = useSource();
    const node = () => source.node(props.id)!;
    const spacing = () => (node().props.spacing as Spacing | undefined) ?? "normal";
    const align = () => (node().props.align as Align | undefined) ?? "start";
    const background = () => node().props.background ?? "back";
    return (
        <Backdrop background={background()} class={styles.pageFill}>
            <PaperFlex
                class={styles.page}
                direction="column"
                fullWidth
                paddingY={SPACING[spacing()]}
                background={isFill(background()) ? "transparent" : PAGE_BACKGROUND[background() as Background]}
                style={{ "--builder-page-padding": GAP[spacing()] }}
            >
                {/* a page on a wide screen reads like one: its content keeps to a page's width */}
                <PaperFlex class={styles.content} data-page-content direction="column" gap={SPACING[spacing()]} align={ALIGN[align()]} style={flow(spacing())}>
                    <Children of={node} spacing={spacing()} align={align()} empty={t("canvas.emptyPage")} />
                </PaperFlex>
            </PaperFlex>
        </Backdrop>
    );
}

/** A surface word as a color, as PaperCard draws each. */
const SURFACE: Record<Background, string> = {
    front: getVarCss("surface"),
    frontest: getVarCss("surface-raised"),
    back: getVarCss("surface-sunken"),
    element: getVarCss("surface-element"),
    transparent: "transparent",
};

/**
 * `children` on the box's background: worked out again from a fill of the
 * owner's own, or from the cards color when the box is drawn in it (Front or
 * Frontest), so what is drawn on it reads. One view, moved between them as
 * the background changes.
 */
function Backdrop(props: { background: PropValue | undefined; class: string; children: JSX.Element }): JSX.Element {
    const view = resolve(() => props.children);
    const fill = () => (isFill(props.background) ? props.background : undefined);
    const onCards = () => props.background === "front" || props.background === "frontest";
    return (
        <Show
            when={fill()}
            fallback={
                <Show when={onCards()} fallback={view()}>
                    <CardsLook class={props.class}>{view()}</CardsLook>
                </Show>
            }
        >
            {(on) => (
                <Filled fill={on()} class={props.class}>
                    {view()}
                </Filled>
            )}
        </Show>
    );
}

/** Each spacing as a length, and one step tighter: the room between lines of one passage. */
const GAP: Record<Spacing, string> = { tight: getVarCss("uigap-half"), normal: getVarCss("uigap"), roomy: getVarCss("uigap-double") };
const TIGHTER: Record<Spacing, string> = { tight: getVarCss("uigap-onefourth"), normal: getVarCss("uigap-half"), roomy: getVarCss("uigap") };

/** What a column tells its items about its spacing (render.module.css): words under words sit one step closer. */
function flow(spacing: Spacing): JSX.CSSProperties {
    return { "--builder-gap": GAP[spacing], "--builder-tight": TIGHTER[spacing] };
}

/** A container's children, keyed on their ids; while editing, an empty one says what to do. */
function Children(props: {
    of: Accessor<PageNode>;
    spacing: Spacing;
    align: Align;
    /** what an empty one says while edited; without it, an empty one draws nothing (a navbar's buttons) */
    empty?: string;
}): JSX.Element {
    const source = useSource();
    const ids = createMemo(() => props.of().children?.map((child) => child.id) ?? [], [], {
        equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
    });
    const axis = () => axisOf(props.of());
    return (
        <Show
            when={ids().length > 0}
            fallback={
                <Show when={props.empty}>
                    {(empty) => (source.sketch ? <Sketch /> : <Show when={source.editing}>{<EmptyHint text={empty()} />}</Show>)}
                </Show>
            }
        >
            <For each={ids()}>{(id) => <Node id={id} spacing={props.spacing} align={props.align} axis={axis()} top={props.of().type === PAGE} />}</For>
        </Show>
    );
}

function EmptyHint(props: { text: string }): JSX.Element {
    return (
        <PaperFlex fullWidth padding="full" align="center" justify="center">
            <PaperText preset="hint" align="center">
                {props.text}
            </PaperText>
        </PaperFlex>
    );
}

/** Lines standing in for content, in the accent color: an empty container in the library. */
function Sketch(): JSX.Element {
    return (
        <PaperFlex direction="column" gap="half" fullWidth>
            <span class={cx(styles.sketchLine, styles.sketchTitle)} />
            <span class={styles.sketchLine} />
            <span class={cx(styles.sketchLine, styles.sketchShort)} />
        </PaperFlex>
    );
}

/** A node's box in its container: see render.module.css. */
function layout(node: PageNode, axis: Axis, top: boolean): string | undefined {
    const spec = specOf(node.type);
    if (top && spec.bleed) return styles.bleed;
    if (axis === "row") {
        if (spec.size === "own") return styles.ownInRow;
        return spec.children || spec.size === "tile" ? styles.fillInRow : styles.blockInRow;
    }
    return cx(spec.size === "own" ? undefined : spec.size === "tile" ? styles.tile : styles.block, spec.prose && styles.prose, isRow(node) && styles.rowBox);
}

const isRow = (node: PageNode) => node.type === STACK && axisOf(node) === "row";

function PlainItem(props: ItemProps): JSX.Element {
    return (
        <div class={props.class} data-node={props.id}>
            {props.children}
        </div>
    );
}

/** One node in its box, drawn by its type. */
function Node(props: { id: string; spacing: Spacing; align: Align; axis: Axis; /** on the page itself, not in a container */ top?: boolean }): JSX.Element {
    const source = useSource();
    // an unchanged node keeps its view quiet while the page around it changes
    const node = createMemo(() => source.node(props.id));
    const unmet = () => {
        const condition = node()?.showWhen;
        return condition !== undefined && !holds(condition, source.values());
    };
    const Item = source.Item ?? PlainItem;
    return (
        <Show when={node() && (source.editing || !unmet())}>
            <Item id={props.id} unmet={unmet()} class={cx(styles.item, layout(node()!, props.axis, props.top === true), unmet() && styles.unmet)}>
                <Dynamic component={VIEWS[node()!.type] ?? Unknown} node={() => node()!} spacing={props.spacing} align={props.align} />
            </Item>
        </Show>
    );
}

interface ViewProps {
    node: Accessor<PageNode>;
    /** the spacing and Align of the container it is in, which a stack keeps */
    spacing: Spacing;
    align: Align;
}

/** A type this Builder doesn't have: the document came from a newer one. */
function Unknown(props: ViewProps): JSX.Element {
    // specOf throws, saying which type
    return <>{specOf(props.node().type).label()}</>;
}

// ─── The views, by type ─────────────────────────────────────────────────────

/** The node's props, with text resolved through the page's values. */
function read(props: ViewProps) {
    const source = useSource();
    // a setting newer than the page reads as its default (a card's border)
    const defaults = createMemo(() => specOf(props.node().type).defaults());
    const prop = (key: string): PropValue | undefined => props.node().props[key] ?? defaults()[key];
    return {
        source,
        prop,
        text: (key: string) => textOf(prop(key), source.values(), source.editing),
        /** a text prop, or undefined when it is empty */
        optional: (key: string) => textOf(prop(key), source.values(), source.editing) || undefined,
        choice: <T extends string>(key: string) => prop(key) as T,
        /** a PaperSymbol (an icon, an emoji or a monogram), or undefined for none */
        icon: () => (prop("icon") as string | undefined) || undefined,
    };
}

const BUTTON: Record<string, PaperButtonVariant> = { primary: "primary", outline: "outline", text: "text", danger: "danger" };

/** Each text style as PaperText: a subheading is a headline's second line, larger than body, in the body's font. */
const TEXT_STYLE: Record<string, { preset: PaperTextPreset; size?: number }> = {
    headline: { preset: "headline" },
    title: { preset: "title" },
    subheading: { preset: "subtitle", size: 5 },
    heading: { preset: "heading" },
    body: { preset: "body" },
    caption: { preset: "caption" },
};

const VIEWS: Record<string, Component<ViewProps>> = {
    header: (props) => {
        const r = read(props);
        return <PaperPageHeader title={r.text("title")} subtitle={r.optional("subtitle")} icon={r.icon()} flat={useContext(InCard)} />;
    },
    text: (props) => {
        const r = read(props);
        return (
            <PaperText {...TEXT_STYLE[r.choice<string>("style")]} align={r.choice<Align>("align")}>
                {r.text("text")}
            </PaperText>
        );
    },
    sectionHeader: (props) => {
        const r = read(props);
        // its title sits in from a card's edge below it; a thumbnail has no card, so it sits centered
        return <PaperSectionHeader class={r.source.sketch ? styles.flush : undefined} title={r.text("title")} icon={r.icon()} />;
    },
    link: (props) => {
        const r = read(props);
        return (
            <PaperLink href={(r.prop("url") as string) || undefined} external marker={r.prop("marker") === true}>
                {r.text("text")}
            </PaperLink>
        );
    },
    quote: (props) => {
        const r = read(props);
        return (
            <PaperQuote variant={r.choice<PaperRole>("tone")} title={r.optional("title")} icon={r.icon()}>
                {r.text("text")}
            </PaperQuote>
        );
    },
    markdown: (props) => {
        const r = read(props);
        return <PaperMarkdown text={r.text("text")} />;
    },
    code: (props) => {
        const r = read(props);
        return <PaperCode block>{r.text("text")}</PaperCode>;
    },
    icon: (props) => {
        const r = read(props);
        return <PaperIcon symbol={r.icon() ?? specOf("icon").icon} />;
    },
    image: (props) => {
        const r = read(props);
        return (
            <Show when={r.prop("image") as string} keyed fallback={<NoMedia type="image" />}>
                {(name) => <PageImage name={name} alt={(r.prop("alt") as string) || specOf("image").label()} />}
            </Show>
        );
    },
    video: (props) => {
        const r = read(props);
        return (
            <Show when={r.prop("url") as string} fallback={<NoMedia type="video" />}>
                {(url) => <PaperVideo src={url()} />}
            </Show>
        );
    },
    audio: (props) => {
        const r = read(props);
        return (
            <Show when={r.prop("url") as string} fallback={<NoMedia type="audio" />}>
                {(url) => <PaperAudio src={url()} fullWidth />}
            </Show>
        );
    },
    button: (props) => {
        const r = read(props);
        const press = () => {
            const event = props.node().event;
            if (event !== undefined) r.source.fire?.(event);
        };
        return (
            <Raised on={r.prop("raised") === true} variant={r.choice<string>("style") === "danger" ? "danger" : undefined} colorless={r.choice<string>("style") === "outline"}>
                <PaperButton variant={BUTTON[r.choice<string>("style")]} onClick={press}>
                    <Show when={r.icon()}>{(icon) => <PaperIcon symbol={icon()} />}</Show>
                    {r.text("label")}
                </PaperButton>
            </Raised>
        );
    },
    stat: (props) => {
        const r = read(props);
        return (
            <Raised on={r.prop("raised") === true} still fullWidth variant={r.choice<PaperRole>("tone")}>
                <PaperStatTile label={r.text("label")} value={r.text("value")} icon={r.icon()} tone={r.choice<PaperRole>("tone")} borderless={r.prop("border") !== true} />
            </Raised>
        );
    },
    badge: (props) => {
        const r = read(props);
        return (
            <PaperBadge class={styles.badge} variant={r.choice<PaperRole>("tone")} icon={r.icon()}>
                {r.text("text")}
            </PaperBadge>
        );
    },
    progress: (props) => {
        const r = read(props);
        return <PaperProgress value={numberOf(r.prop("value"), r.source.values()) ?? 0} max={numberOf(r.prop("max"), r.source.values()) ?? 100} variant={r.choice<PaperRole>("tone")} />;
    },
    list: (props) => {
        const r = read(props);
        const items = () => listOf(r.prop("items"), r.source.values());
        /** the list value it shows, once one is chosen */
        const chosen = () => {
            const ref = r.prop("items");
            return isValueRef(ref) ? ref.value : undefined;
        };
        const hint = () => {
            const name = chosen();
            return name === undefined ? t("canvas.emptyList") : t("canvas.noItems", { name: `{${name}}` });
        };
        return (
            <Show when={items().length > 0} fallback={<Show when={r.source.editing}>{<EmptyHint text={hint()} />}</Show>}>
                {/* rows, as PaperUI lists are; an ordered one numbers them */}
                <PaperList name={`list-${props.node().id}`} selectable={false} standalone={r.prop("border") === true} borderless={r.prop("border") !== true} fullWidth>
                    <Index each={items()}>
                        {(item, index) => (
                            <PaperListItem value={index} title={item()} icon={r.prop("ordered") === true ? <PaperText preset="label">{index + 1}</PaperText> : undefined}>
                                {item()}
                            </PaperListItem>
                        )}
                    </Index>
                </PaperList>
            </Show>
        );
    },
    emptyState: (props) => {
        const r = read(props);
        return <PaperEmptyState title={r.text("title")} description={r.optional("description")} icon={r.icon()} />;
    },
    card: (props) => {
        const r = read(props);
        const spacing = () => r.choice<Spacing>("spacing");
        // with no surface and no border there is no box to keep its content
        // off: its content lines up with what is beside it, as a group's does
        const bare = () => r.prop("background") === "transparent" && r.prop("border") !== true;
        return (
            <Raised on={r.prop("raised") === true} still fullWidth colorless>
                <Backdrop background={r.prop("background")} class={styles.cardFill}>
                    <PaperCard
                        surface={isFill(r.prop("background")) ? "transparent" : r.choice<PaperCardSurface>("background")}
                        borderless={r.prop("border") !== true}
                        padding={bare() ? "none" : SPACING[spacing()]}
                    >
                        <PaperFlex direction="column" gap={SPACING[spacing()]} align={ALIGN[r.choice<Align>("align")]} style={flow(spacing())}>
                            <InCard.Provider value={true}>
                                <Children of={props.node} spacing={spacing()} align={r.choice<Align>("align")} empty={t("canvas.emptyCard")} />
                            </InCard.Provider>
                        </PaperFlex>
                    </PaperCard>
                </Backdrop>
            </Raised>
        );
    },
    section: (props) => {
        const r = read(props);
        const spacing = () => r.choice<Spacing>("spacing");
        const align = () => r.choice<Align>("align");
        return (
            <Backdrop background={r.prop("background")} class={styles.sectionFill}>
                <section
                    class={styles.section}
                    style={{ background: isFill(r.prop("background")) ? "transparent" : SURFACE[r.choice<Background>("background")], "--builder-section-gap": GAP[spacing()] }}
                >
                    <PaperFlex class={styles.sectionContent} direction="column" gap={SPACING[spacing()]} align={ALIGN[align()]} style={flow(spacing())}>
                        <InCard.Provider value={false}>
                            <Children of={props.node} spacing={spacing()} align={align()} empty={t("canvas.emptySection")} />
                        </InCard.Provider>
                    </PaperFlex>
                </section>
            </Backdrop>
        );
    },
    navbar: (props) => {
        const r = read(props);
        const links = () => {
            const value = r.prop("links");
            return isNavLinks(value) ? value : [];
        };
        const logo = useImageUrl(() => (r.prop("logo") as string) || undefined);
        return (
            <Backdrop background={r.prop("background")} class={styles.navbarFill}>
                <div class={styles.navbar} style={{ background: isFill(r.prop("background")) ? "transparent" : SURFACE[r.choice<Background>("background")] }}>
                    <PaperNavbar
                        class={styles.navbarBar}
                        label={r.text("title")}
                        brand={
                            <>
                                <Show when={logo()} fallback={<Show when={r.icon()}>{(icon) => <PaperIcon symbol={icon()} />}</Show>}>
                                    {(src) => <PaperIcon class={styles.logo} src={src()} />}
                                </Show>
                                {/* a site's name: a title, at a bar's size */}
                                <PaperText preset="title" size={5}>
                                    {r.text("title")}
                                </PaperText>
                            </>
                        }
                        links={
                            <Index each={links()}>
                                {(link) => (
                                    <PaperButton variant="text" href={link().url || undefined} target="_blank" rel="noopener noreferrer">
                                        {link().label}
                                    </PaperButton>
                                )}
                            </Index>
                        }
                        actions={
                            <div class={styles.navbarActions} style={flow("normal")}>
                                <Children of={props.node} spacing="normal" align="end" />
                            </div>
                        }
                    />
                </div>
            </Backdrop>
        );
    },
    divider: () => <PaperSeparator />,
    space: (props) => {
        const r = read(props);
        return <PaperSpacer size={SPACING[r.choice<Spacing>("size")]} />;
    },
    [STACK]: (props) => {
        // a row of buttons, badges and tiles wraps when narrow, as words do (tiles two to a line on a
        // phone); a row with anything bigger stacks (render.module.css)
        const wraps = () => props.node().children!.every((child) => specOf(child.type).size !== undefined);
        return (
            <div
                class={cx(styles.stack, isRow(props.node()) ? styles.row : styles.column, wraps() && styles.wraps)}
                style={{ ...flow(props.spacing), "--builder-align": ALIGN[props.align] }}
            >
                <Children of={props.node} spacing={props.spacing} align={props.align} empty="" />
            </div>
        );
    },
};

/**
 * Set off the page by PaperUI's depth when `on`, as is otherwise. A `still`
 * one is a surface, not something to press: it keeps its depth under a pointer.
 */
function Raised(props: { on: boolean; still?: boolean; fullWidth?: boolean; variant?: PaperRole; colorless?: boolean; children: JSX.Element }): JSX.Element {
    // one view, moved into the effect and out of it as Raised flips
    const view = resolve(() => props.children);
    return (
        <Show when={props.on} fallback={view()}>
            <PaperEffect still={props.still} fullWidth={props.fullWidth} variant={props.variant} colorless={props.colorless}>
                {view()}
            </PaperEffect>
        </Show>
    );
}

/** A picture the owner chose, read from the service; while editing, a press selects it rather than opening it larger. */
function PageImage(props: { name: string; alt: string }): JSX.Element {
    const source = useSource();
    const url = useImageUrl(() => props.name);
    return (
        <Show when={url()}>
            {(src) => <PaperImage src={src()} alt={props.alt} preview={!source.editing} fullWidth />}
        </Show>
    );
}

/** A picture, video or audio not given yet: while editing, it says so; on the page, nothing. */
function NoMedia(props: { type: "image" | "video" | "audio" }): JSX.Element {
    const source = useSource();
    const spec = () => specOf(props.type);
    return (
        <Show when={source.editing}>
            <PaperEmptyState icon={spec().icon} title={spec().label()} description={props.type === "image" ? t("canvas.noImage") : t("canvas.noAddress")} />
        </Show>
    );
}

/**
 * A component type drawn with its defaults, shrunk and inert: the library's
 * live thumbnail. A container is drawn empty, as a new one starts.
 */
/**
 * One node and what is in it, drawn alone as it is on its page: what the
 * canvas carries while it is dragged. Wrap it in the page's look.
 */
export function NodeView(props: { source: PageSource; id: string }): JSX.Element {
    return (
        <Source.Provider value={props.source}>
            <Node id={props.id} spacing="normal" align="start" axis="column" />
        </Source.Provider>
    );
}

/** The page's own background as a color, as the page is drawn on it: a fill of the owner's own by the page's ground. */
export function pageGround(background: PropValue | undefined): string {
    const surface = isFill(background) ? undefined : PAGE_BACKGROUND[(background as Background | undefined) ?? "back"];
    return surface && surface !== "transparent" ? getVarCss(surface) : getVarCss("surface-app");
}

export function ComponentPreview(props: { type: string }): JSX.Element {
    return (
        <div class={cx(styles.thumbnail, specOf(props.type).wideTile && styles.wide)} inert aria-hidden="true">
            <Show when={props.type} keyed>
                {(type) => {
                    const node = createNode(type);
                    const source: PageSource = { node: (id) => (id === node.id ? node : undefined), values: () => ({}), editing: false, sketch: true };
                    return (
                        <Source.Provider value={source}>
                            <Node id={node.id} spacing="normal" align="center" axis="column" />
                        </Source.Provider>
                    );
                }}
            </Show>
        </div>
    );
}
