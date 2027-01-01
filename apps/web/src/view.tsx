// Draws what a panel sent with PaperUI.
import {
    PaperAvatar,
    PaperBadge,
    PaperButton,
    PaperButtonGroup,
    PaperCard,
    PaperCenteredInterface,
    PaperCheckbox,
    PaperCollapsible,
    PaperChip,
    PaperCode,
    PaperConsole,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperContextMenuSub,
    PaperCopyButton,
    PaperEffect,
    PaperEmptyState,
    PaperError,
    PaperFlex,
    PaperGrid,
    PaperIcon,
    PaperInput,
    PaperInterfaceGroup,
    PaperInterfaceItem,
    PaperLink,
    PaperList,
    PaperListItem,
    PaperListAction,
    PaperListLabel,
    PaperLoader,
    PaperLoaderGroup,
    PaperMarkdown,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperModal,
    PaperPage,
    PaperPageBar,
    PaperPageHeader,
    PaperPanel,
    PaperProgress,
    PaperRange,
    PaperQuote,
    PaperSectionHeader,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperSelector,
    PaperSelectorItem,
    PaperSeparator,
    PaperSettingItem,
    PaperSlidePage,
    PaperSettingList,
    PaperSplit,
    PaperStyledInput,
    PaperStatTile,
    PaperSwatch,
    PaperTable,
    PaperText,
    PaperToggle,
    ansiStyle,
    createPaperCompact,
    createPaperMobile,
    createPlace,
    getVarCss,
    paperFileViewPicked,
    readAnsi,
    showError,
    showToast,
    usePaper,
    usePaperPanel,
    type MarkdownImage,
} from "@mileniumhq/paperui";
import { createContext, createEffect, createMemo, createSignal, createUniqueId, For, Index, indexArray, on, onCleanup, onMount, mergeProps, Show, untrack, useContext, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { Dynamic } from "solid-js/web";
import { Files, isFile, whole } from "./files";
import { FileBrowser } from "./browser";
import { Gallery } from "./gallery";
import { dropTarget, FileBar, FileView, shortcut } from "./fileview";
import { WidgetGallery, WidgetGrid, WidgetPreview } from "./home/grid";
import { sizeOf } from "./home/layout";
import { WIDGETS } from "./home/widgets";
import { Keys } from "./keys";
import { Lines } from "./lines";
import { AreaMap } from "./map";
import { pressed, Screen, type Wire } from "./screen";
import type { Ref } from "./listing";
import type { Node } from "./tree";
import { lang, say } from "./words";
import { Turn } from "./turn";

/** How many small pictures are kept. */
const SMALLS = 500;

/** Where someone is in a panel. */
export interface Place {
    title: () => string;
    /** Whether it can be left. */
    canBack: () => boolean;
}

/** What the components of one view share. */
export class View {
    /** From the panel's top. PaperUI knows them by the same order. */
    readonly places = createSignal<(Place & { made: number })[]>([]);
    private made = 0;
    readonly screens = new Map<number, Screen>();
    /** The consoles in view. */
    /** By name. Empty for one that was asked for and hasn't come. */
    private readonly pictures = createStore<Record<string, string>>({});
    /** The terminal in use. */
    front?: Screen;
    /** What's typed in one, with the keys that are held in the row over a phone's keyboard. */
    turn = (text: string) => text;
    /** Where a menu with no target opens. */
    pointer = { x: 0, y: 0 };
    readonly files: Files;
    private readonly smalls = new Map<string, Blob | null>();
    /** What's chosen in each file view, by its key. */
    readonly chosen = new Map<string, () => Ref[]>();
    /** How much of its room the first of two panes has, by the key of what they're in. */
    readonly shares = new Map<string, number>();
    /** What of a file view is being dragged. */
    dragged: Ref[] = [];

    constructor(readonly wire: Wire) {
        this.files = new Files(wire, lang);
    }

    /** Names a place in the bar for as long as it's `open`. Whatever is at it has PaperUI know it too. */
    place(place: Place & { open: () => boolean }) {
        const own = { ...place, made: this.made++ };
        const isOpen = createMemo(() => place.open() && !!place.title().trim());
        const [, set] = this.places;
        createEffect(() => {
            if (!isOpen()) return;
            set((all) => [...all, own].sort((a, b) => a.made - b.made));
            onCleanup(() => set((all) => all.filter((other) => other !== own)));
        });
    }

    /** Asks someone who'd lose what they wrote whether to go on. */
    leaving?: () => Promise<boolean>;

    /** Tells the panel what someone did, once nothing is lost by that. */
    act(on: unknown, value: unknown = null) {
        if (on === null) return;
        if (typeof on === "function") return on();
        if (!this.leaving) return this.tell(on, value);
        void this.leaving().then((go) => go && this.tell(on, value));
    }

    tell(on: unknown, value: unknown) {
        this.wire.message({ is: "act", on, value });
    }

    screen(stream: number): Screen {
        let screen = this.screens.get(stream);
        if (screen) return screen;
        screen = new Screen(stream, this.wire);
        screen.turn = (text) => this.turn(text);
        this.screens.set(stream, screen);
        return screen;
    }

    /** The small picture of a file, as the file was at `when`. Those seen last are kept. */
    async small(name: string, when: string, signal: AbortSignal): Promise<Blob | null> {
        const key = `${name} ${when}`;
        const own = this.smalls.get(key);
        this.smalls.delete(key);
        const blob =
            own ??
            (await whole(this.files, name, "", signal).catch(() => {
                // quiet: a file that no picture can be made of keeps its icon, and says what's wrong when it's opened
                return null;
            }));
        if (signal.aborted) return null;
        this.smalls.set(key, blob);
        if (this.smalls.size > SMALLS) this.smalls.delete(this.smalls.keys().next().value!);
        return blob;
    }

    /** Nobody sees it anymore, and it's only open for what it offered. */
    left() {
        this.wire.message({ is: "left" });
    }

    /** Has the person save a file. */
    async save(file: string) {
        try {
            await this.files.save(file);
        } catch (error) {
            showError(say("paperui", "files.saveFailed"), error);
        }
    }

    stream(stream: number, bytes: Uint8Array) {
        if (isFile(stream)) return this.files.bytes(stream, bytes);
        // What was on its way to one that has left is nobody's
        if (bytes.length) return this.screens.get(stream)?.print(bytes);
        this.screens.get(stream)?.dispose();
        this.screens.delete(stream);
    }

    /** On a new connection, the panel has to be told what's in view again. */
    reconnected() {
        for (const screen of this.screens.values()) screen.ask(true);
        this.files.reconnected();
        for (const [name, file] of Object.entries(this.pictures[0])) if (!file) this.wire.message({ is: "askPicture", name });
    }

    /** A picture's address, once it's here. */
    picture(name: string): string | undefined {
        if (!name) return;
        const [pictures, set] = this.pictures;
        if (pictures[name] === undefined) {
            queueMicrotask(() => {
                if (untrack(() => pictures[name]) !== undefined) return;
                set(name, "");
                this.wire.message({ is: "askPicture", name });
            });
        }
        return pictures[name] || undefined;
    }

    pictured(name: string, data: string) {
        // Browsers go by what's in a picture, not by what it's said to be
        this.pictures[1](name, `data:image/png;base64,${data}`);
    }

    dispose() {
        this.files.dispose();
        for (const screen of this.screens.values()) screen.dispose();
    }
}

const Current = createContext<View>();
export const useView = () => useContext(Current)!;

export function ViewRoot(props: { view: View; root: Node }) {
    return (
        <Current.Provider value={props.view}>
            <div
                class="view"
                on:pointerdown={{ handleEvent: (event) => (props.view.pointer = { x: event.clientX, y: event.clientY }), capture: true }}
            >
                <Paint node={props.root} />
                <Keys view={props.view} />
            </div>
        </Current.Provider>
    );
}

/** Which way the menu of a `PaperPanel` goes, when that depends on the room there is. */
const Strip = createContext<() => "horizontal" | "vertical" | undefined>(() => undefined);

/** Words after a dot in the color of what they say. */
function Status(props: { of: "success"; children: JSX.Element }) {
    return (
        <span class="status">
            <span class="dot" style={{ background: getVarCss(props.of) }} />
            {props.children}
        </span>
    );
}

/** One of a `PaperPlaces`. */
function Step(props: { place: { title: string; onBack: unknown } }) {
    const view = useView();
    const canBack = () => props.place.onBack !== null;
    const own = { open: () => true, title: () => props.place.title, canBack };
    view.place(own);
    createPlace({ ...own, onBack: () => view.act(props.place.onBack) });
    return null;
}

/** A dialog that's a page on a phone. */
function Covering(props: { node: Node }) {
    const view = useView();
    const [open, setOpen] = createSignal(false);
    // It slides in, and is closed once it has slid away
    onMount(() => setOpen(true));
    view.place({ open: () => true, title: () => props.node.page, canBack: () => true });
    return (
        <PaperSlidePage enabled open={open()} title={props.node.page} onBack={() => setOpen(false)} onClosed={() => view.act(props.node.onClose)}>
            <PaperFlex direction="column" padding="full" scrollable="y" fullHeight>
                <Children of={props.node.children} />
            </PaperFlex>
        </PaperSlidePage>
    );
}

/** What's chosen in a `PaperPanel`, which PaperUI has as a place of its own. */
function ChosenStep(props: { value: string }) {
    const panel = usePaperPanel()!;
    const entry = () => panel.entry!(props.value);
    useView().place({
        open: () => (panel.compact!() ? panel.pageOpen!() : !!entry()),
        title: () => entry()?.title() ?? "",
        canBack: () => panel.compact!(),
    });
    return null;
}

type Part = (props: { node: Node }) => JSX.Element;

export function Paint(props: { node: Node }) {
    return <Dynamic component={PARTS[props.node.is] ?? WIDGETS[props.node.is] ?? Unknown} node={props.node} />;
}

export const Children = (props: { of?: Node[] }) => <For each={props.of}>{(child) => <Paint node={child} />}</For>;

/** How large a widget is, as a small drawing of that. */
const Shape = (props: { of: string }) => {
    const side = (cells: number) => `calc(${getVarCss("uigap-half")} * ${cells})`;
    return <span class="shape" style={{ width: side(sizeOf(props.of).w), height: side(sizeOf(props.of).h) }} aria-hidden="true" />;
};

/** The symbol, when that's all there is: PaperUI has a look of its own for one that's only named. */
const plainSymbol = ([own, more]: Node[]) => (own?.is === "PaperIcon" && !more && !own.src && !own.color && !own.size && own.symbol) || undefined;

/** Sent by a newer panel. */
function Unknown(props: { node: Node }) {
    console.error(`this version can't draw ${props.node.is}`);
    return null;
}

/** Escape leaves a step, unless something open on it took the key first. */
function StepLeft(props: { on: unknown }) {
    const view = useView();
    const onKey = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.defaultPrevented || props.on === null) return;
        event.preventDefault();
        view.act(props.on);
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
    return null;
}

/** The title of the setting that a control is in, which PaperUI's gives it no other way. */
const Setting = createContext<() => string>(() => "");

/** The files that a menu is about. */
const About = createContext<() => unknown>(() => null);

/** Says where files go that are picked in a menu. */
const Into = createContext<(offered: unknown) => unknown>((offered) => offered);

/** What a panel was told of what's typed. When it says one of these, it has only heard so far. */
class Told {
    private told: string[] = [];

    tell(value: string): string {
        if (this.told[this.told.length - 1] !== value) this.told = [...this.told, value].slice(-200);
        return value;
    }

    hears(value: string): boolean {
        const place = this.told.indexOf(value);
        this.told.splice(0, place + 1);
        return place >= 0;
    }
}

/** Has a person choose files, or a folder with all that's in it, and sends them as `FilesOffered`. */
export function pick(view: View, kind: "file" | "folder", on: unknown, value = (offered: unknown) => offered) {
    const field = document.createElement("input");
    field.type = "file";
    field.multiple = true;
    field.webkitdirectory = kind === "folder";
    field.onchange = () => view.act(on, value(view.files.offer(paperFileViewPicked(field.files!))));
    field.click();
}

/** The line between two panes, which can be dragged. */
function PaneLine(props: { of: string }) {
    const view = useView();
    let line!: HTMLDivElement;
    const share = (first: number) => line.parentElement!.style.setProperty("--first", `${first}`);
    onMount(() => share(view.shares.get(props.of) ?? 0.5));
    const move = (event: PointerEvent) => {
        if (!line.hasPointerCapture(event.pointerId)) return;
        const all = line.parentElement!.getBoundingClientRect();
        const first = getComputedStyle(line.parentElement!).flexDirection === "row" ? (event.clientX - all.left) / all.width : (event.clientY - all.top) / all.height;
        view.shares.set(props.of, Math.min(1, Math.max(0, first)));
        share(view.shares.get(props.of)!);
    };
    return (
        <div
            ref={line}
            class="pane-line"
            onPointerDown={(event) => {
                event.preventDefault();
                line.setPointerCapture(event.pointerId);
            }}
            onPointerMove={move}
        />
    );
}

/** How near to its end something still counts as being there, in pixels. */
const NEAR = 24;

/** Keeps what's scrolled at its end while something comes after that, unless someone scrolled away. */
function keepAtEnd(element: HTMLElement, back: () => unknown) {
    let there = true;
    const go = () => (element.scrollTop = element.scrollHeight);
    const more = new MutationObserver(() => there && go());
    element.addEventListener("scroll", () => (there = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR), { passive: true });
    more.observe(element, { childList: true });
    onCleanup(() => more.disconnect());
    createEffect(on(back, () => ((there = true), go())));
}

/** What a prop left empty is to PaperUI. */
const some = <T,>(value: T | null | ""): T | undefined => value || undefined;

/** Takes the keyboard from a shell, which keeps every key from a menu, until this is gone. */
function lendKeyboard(view: View) {
    const before = document.activeElement;
    if (before instanceof HTMLElement) before.blur();
    onCleanup(() =>
        setTimeout(() => {
            // Something else took it: a dialog the menu opened, or a field
            if (document.activeElement && document.activeElement !== document.body) return;
            if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus();
            else view.front?.term.focus();
        }),
    );
}

/** A menu opens where it's asked for. */
function asksMenu(view: View, on: unknown, event: MouseEvent) {
    if (on === null) return;
    event.preventDefault();
    view.pointer = { x: event.clientX, y: event.clientY };
    view.act(on);
}

/** Words whose end is cut off where there's no room, and are all there under the pointer. */
function OneLine(props: { size: 1 | 2 | 3; weight?: 600 | 700; color?: "text-subtle"; children: string }) {
    return <PaperText as="div" size={props.size} weight={props.weight} color={props.color} truncate title={props.children}>{props.children}</PaperText>;
}

/** Small pictures of files that fill their box together: one, or up to four in two columns. */
function Tiles(props: { names: string[] }) {
    // The same ones stay while others come and go
    const names = createMemo(() => props.names.slice(0, 4), [], { equals: (a, b) => a.join("\n") === b.join("\n") });
    return <div class="tiles"><For each={names()}>{(name) => <Tile name={name} />}</For></div>;
}

/** Where such a picture is, once it's here. It's fetched when there's a name. */
function createSmall(name: () => string | undefined) {
    const view = useView();
    const [address, setAddress] = createSignal<string>();
    createEffect(on(name, (name) => {
        if (!name) return void setAddress();
        const gone = new AbortController();
        let own: string | undefined;
        void view.small(name, "", gone.signal).then((picture) => {
            if (picture && !gone.signal.aborted) setAddress((own = URL.createObjectURL(picture)));
        });
        onCleanup(() => {
            gone.abort();
            if (own) URL.revokeObjectURL(own);
        });
    }));
    return address;
}

function Tile(props: { name: string }) {
    const [near, setNear] = createSignal(false);
    const address = createSmall(() => (near() ? props.name : undefined));
    const seen = new IntersectionObserver(([{ isIntersecting }]) => {
        if (!isIntersecting) return;
        seen.disconnect();
        setNear(true);
    }, { rootMargin: "50%" });
    onCleanup(() => seen.disconnect());
    return <div ref={(own) => seen.observe(own)}><Show when={address()}>{(own) => <img src={own()} alt="" draggable={false} />}</Show></div>;
}

/** A card with a round picture, and nothing around it. */
function Round(props: { node: Node }) {
    const view = useView();
    return (
        <button
            type="button"
            class="round"
            aria-label={[props.node.bannerAlt || props.node.title, props.node.subtitle].filter(Boolean).join(", ")}
            onClick={() => view.act(props.node.onClick)}
            onContextMenu={(event) => asksMenu(view, props.node.onContextMenu, event)}
            data-key={some(props.node.key)}
        >
            <span>
                <PaperIcon symbol={props.node.symbol} />
                <For each={props.node.tiles.slice(0, 1)}>{(name: string) => <Tile name={name} />}</For>
            </span>
            <Show when={props.node.title}><OneLine size={2} weight={600}>{props.node.title}</OneLine></Show>
        </button>
    );
}

/** Words that may have looks of their own. */
function Styled(props: { text: string; colors?: Node["colors"] }) {
    return (
        <Show when={props.text.includes("\x1b")} fallback={props.text}>
            <Index each={readAnsi(props.text)}>{(part) => <span class="shaded" style={{ ...ansiStyle(part().look, props.colors), "font-weight": part().look.bold ? "bolder" : undefined }}>{part().look.hidden ? part().text.replace(/\S/gu, "▒") : part().text}</span>}</Index>
        </Show>
    );
}

const PARTS: Record<string, Part> = {
    PaperWidgetGrid: WidgetGrid,
    PaperWidgetGallery: WidgetGallery,
    PaperWidgetPreview: WidgetPreview,
    Text: (props) => <>{props.node.text}</>,
    PaperFlex: (props) => (
        <PaperFlex
            direction={props.node.direction}
            align={props.node.align}
            justify={props.node.justify}
            background={some(props.node.background)}
            gap={props.node.gap}
            padding={props.node.padding}
            paddingX={some(props.node.paddingX)}
            paddingY={some(props.node.paddingY)}
            width={some(props.node.width)}
            height={some(props.node.height)}
            flex={props.node.grow || undefined}
            grow={props.node.share ?? undefined}
            minWidth={props.node.minWidth ?? 0}
            // What fills a page gives way to the page; the rest is as tall as what's in it
            minHeight={some(props.node.minHeight) ?? (props.node.grow || props.node.share !== null || props.node.scrollable ? 0 : undefined)}
            wrap={props.node.wrap}
            scrollable={props.node.scrollable}
            inert={props.node.inert || undefined}
            class={
                [
                    props.node.scrollable && "scrolls",
                    props.node.upTo && "up-to",
                    props.node.inert && "away",
                    props.node.panes && (props.node.direction === "row" ? "panes across" : "panes"),
                ]
                    .filter(Boolean)
                    .join(" ") || undefined
            }
            style={props.node.upTo ? { "--up-to": getVarCss(`size-${props.node.upTo as "field"}`) } : undefined}
            data-key={some(props.node.key)}
            ref={(element: HTMLElement) => props.node.atEnd !== null && keepAtEnd(element, () => props.node.atEnd)}
        >
            <Children of={props.node.children} />
            <Show when={props.node.panes && props.node.children.length === 2}>
                <PaneLine of={props.node.key} />
            </Show>
        </PaperFlex>
    ),
    PaperCard: (props) => {
        const view = useView();
        return (
            <PaperCard
                surface={props.node.surface}
                padding={props.node.padding ?? "full"}
                gap={props.node.gap}
                accent={some(props.node.accent)}
                flex={props.node.flex || undefined}
                shrink={props.node.shrink || undefined}
                minHeight={props.node.shrink ? 0 : some(props.node.minHeight)}
                onClick={props.node.onClick === null ? undefined : () => view.act(props.node.onClick)}
                data-key={some(props.node.key)}
            >
                <Children of={props.node.children} />
            </PaperCard>
        );
    },
    PaperSeparator: (props) => <PaperSeparator direction={props.node.direction} flush={props.node.flush} />,
    PaperText: (props) => (
        <PaperText
            preset={props.node.preset}
            size={some(props.node.size)}
            weight={some(props.node.weight)}
            family={props.node.family === "rounded" ? undefined : props.node.family}
            rounded={props.node.family === "rounded"}
            color={some(props.node.color)}
            truncate={props.node.truncate}
            breakWord={props.node.breakWord}
            inset={props.node.inset}
            align={props.node.align === "stretch" ? undefined : props.node.align}
            class={props.node.colors.length ? "styled" : props.node.wide ? "wide-only" : undefined}
        >
            <Styled text={props.node.children} colors={props.node.colors} />
        </PaperText>
    ),
    PaperCollapsible: (props) => (
        <PaperCollapsible title={props.node.title} icon={some(props.node.icon)}>
            <Children of={props.node.children} />
        </PaperCollapsible>
    ),
    PaperCode: (props) => <PaperCode block wrap={props.node.wrap} language={props.node.wrap ? "text" : undefined}>{props.node.children}</PaperCode>,
    PaperIcon: (props) => {
        const view = useView();
        return (
            <PaperIcon
                symbol={props.node.src ? undefined : props.node.symbol}
                src={view.picture(props.node.src)}
                tint={some(props.node.color)}
                label={some(props.node.label)}
                style={{
                    "font-size": props.node.textSize
                        ? getVarCss(`text-size-${props.node.textSize as 1}`)
                        : props.node.size
                          ? getVarCss(`icon-size-${props.node.size as "medium"}`)
                          : undefined,
                    color: props.node.color ? getVarCss(props.node.color) : undefined,
                }}
            />
        );
    },
    PaperBadge: (props) => (
        <PaperBadge variant={props.node.variant} icon={some(props.node.icon)}>
            {props.node.children}
        </PaperBadge>
    ),
    PaperLoader: (props) => (
        <PaperLoader
            loaderStatus={props.node.loaderStatus}
            size={props.node.size}
            percent={props.node.percent ?? undefined}
            label={some(props.node.label)}
            subtitle={some(props.node.subtitle)}
            centered={props.node.centered}
        />
    ),
    PaperLoaderGroup: (props) => (
        <PaperLoaderGroup>
            <Children of={props.node.children} />
        </PaperLoaderGroup>
    ),
    PaperMarkdown: (props) => {
        const view = useView();
        const picture = (image: MarkdownImage) => (
            <Show when={view.picture(props.node.pictures[image.src] ?? "")} fallback={<PaperText as="span" color="text-subtle">{image.alt}</PaperText>}>
                {(own) => <img src={own()} alt={image.alt} title={image.title ?? undefined} />}
            </Show>
        );
        return <PaperMarkdown text={props.node.text} allowHtml renderImage={picture} />;
    },
    PaperTable: (props) => (
        <PaperTable>
            <tbody>
                <Index each={props.node.rows as [string, string][]}>
                    {(row) => (
                        <tr>
                            <th>{row()[0]}</th>
                            <td>{row()[1]}</td>
                        </tr>
                    )}
                </Index>
                <Children of={props.node.children} />
            </tbody>
        </PaperTable>
    ),
    PaperTableRow: (props) => (
        <tr>
            <th>{props.node.label}</th>
            <td><Children of={props.node.children} /></td>
        </tr>
    ),
    PaperWizardStep: (props) => (
        // PaperUI's wizard goes from step to step by itself. Here the panel does that, so this only looks like it
        <div class="view">
            <StepLeft on={props.node.onEscape} />
            <div class="step">
                <PaperCenteredInterface
                    width={getVarCss(`size-${props.node.width as "panel"}`)}
                    height={props.node.fill ? "100%" : props.node.height ? getVarCss(`size-${props.node.height as "panel"}`) : "auto"}
                >
                    <Show when={props.node.fill} fallback={<Children of={props.node.children} />}>
                        <div class="fills">
                            <Children of={props.node.children} />
                        </div>
                    </Show>
                </PaperCenteredInterface>
            </div>
            <Show when={props.node.footer.length}>
                <div class="way-on">
                    <div>
                        <Children of={props.node.back} />
                    </div>
                    <Show when={props.node.steps}>
                        <div class="dots">
                            <Index each={Array.from({ length: props.node.steps })}>
                                {(_, place) => <span classList={{ done: place < props.node.step, now: place === props.node.step }} />}
                            </Index>
                        </div>
                    </Show>
                    <div>
                        <Children of={props.node.footer} />
                    </div>
                </div>
            </Show>
        </div>
    ),
    PaperQuote: (props) => {
        const view = useView();
        const dismiss = () => (props.node.onDismiss === null ? undefined : () => view.act(props.node.onDismiss));
        return (
            <PaperQuote variant={props.node.variant ?? undefined} icon={some(props.node.icon)} title={some(props.node.title)} onDismiss={dismiss()} role="status">
                <Children of={props.node.children} />
            </PaperQuote>
        );
    },
    PaperError: (props) => {
        const view = useView();
        const action = () => (props.node.action ? { label: props.node.action, disabled: props.node.busy, onClick: () => view.act(props.node.onAction) } : undefined);
        return <PaperError title={props.node.title} error={some(props.node.error)} fill={props.node.fill} action={action()} />;
    },
    PaperPage: (props) => {
        const phone = createPaperCompact();
        const fills = () => props.node.fill === "always" || (props.node.fill === "wide" && !phone());
        return (
            <PaperFlex direction={fills() ? "column" : undefined} flex minHeight={0} scrollable={!fills()}>
                <PaperPage
                    width={props.node.width === "normal" ? "standard" : props.node.width === "photos" ? "full" : props.node.width}
                    class={props.node.width === "photos" ? "photo-page" : undefined}
                    fullHeight={fills() || undefined}
                    minHeight={fills() ? 0 : undefined}
                >
                    <Children of={props.node.children} />
                </PaperPage>
            </PaperFlex>
        );
    },
    PaperPanel: (props) => {
        // Its interface is named after what's chosen in the menu
        const menu = () => props.node.menu.find((node: Node) => node.is === "PaperList");
        const chosen = () => menu()?.value ?? "";
        const phone = createPaperCompact();
        const page = () => (
            <div class="view">
                <Children of={props.node.children} />
            </div>
        );
        return (
            <Show
                when={menu()?.direction === "horizontal"}
                fallback={
                    <PaperPanel>
                        <Children of={props.node.menu} />
                        <ChosenStep value={chosen()} />
                        <PaperInterfaceGroup value={chosen()}>
                            <PaperInterfaceItem value={chosen()} variant="full">
                                {/* A page in it stays under the bar of this one */}
                                {page()}
                            </PaperInterfaceItem>
                        </PaperInterfaceGroup>
                    </PaperPanel>
                }
            >
                <Strip.Provider value={() => (phone() ? "horizontal" : "vertical")}>
                    <PaperFlex direction={phone() ? "column" : "row"} flex minHeight={0} fullWidth>
                        <Children of={props.node.menu} />
                        {page()}
                    </PaperFlex>
                </Strip.Provider>
            </Show>
        );
    },
    PaperAside: (props) => {
        const phone = createPaperCompact();
        return (
            <PaperFlex direction={phone() ? "column-reverse" : "row"} flex minHeight={0} fullWidth>
                <div class="view">
                    <Children of={props.node.children} />
                </div>
                <div class="aside" classList={{ above: phone() }}>
                    <Children of={props.node.aside} />
                </div>
            </PaperFlex>
        );
    },
    PaperPlaces: (props) => {
        const phone = createPaperCompact();
        // PaperUI goes by what's made first, so these are there before the places in what's under them
        const steps = createMemo(indexArray(() => props.node.places as { title: string; onBack: unknown }[], (place) => <Step place={place()} />));
        const depth = () => props.node.places.filter((place: Node) => place.onBack !== null).length;
        // The menus and dialogs over the page come after it, and don't move with it
        const pages = () => {
            const over = props.node.children.findIndex(({ is }: Node) => is === "PaperModal" || is === "PaperContextMenu");
            return over < 0 ? props.node.children.length : over;
        };
        return (
            <div class="view">
                <Turn page={(steps(), props.node.children[0]?.id)} depth={depth()}>
                    <div class="view" classList={{ page: phone() && depth() > 0 }}>
                        <Children of={props.node.children.slice(0, pages())} />
                    </div>
                </Turn>
                <Children of={props.node.children.slice(pages())} />
            </div>
        );
    },
    PaperTabs: Tabs,
    PaperSplit: (props) => {
        const view = useView();
        const [covers, setCovers] = createSignal(false);
        view.place({ open: () => props.node.detailActive, title: () => props.node.detailTitle, canBack: covers });
        return (
            <PaperFlex flex minHeight={0} fullWidth>
                <PaperSplit
                    onCollapsedChange={setCovers}
                    side={
                        <PaperFlex direction="column" fullHeight minHeight={0}>
                            <Children of={props.node.side} />
                        </PaperFlex>
                    }
                    detailActive={props.node.detailActive}
                    detailTitle={props.node.detailTitle}
                    onDetailClose={() => view.act(props.node.onDetailClose)}
                >
                    <PaperFlex direction="column" flex minWidth={0} minHeight={0}>
                        <Children of={props.node.children} />
                    </PaperFlex>
                </PaperSplit>
            </PaperFlex>
        );
    },
    PaperChip: (props) => {
        const view = useView();
        return (
            <PaperChip
                icon={props.node.shape ? <Shape of={props.node.shape} /> : some(props.node.icon)}
                selected={props.node.selected}
                count={props.node.count ?? undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => view.act(props.node.onClick)}
            >
                {props.node.children}
            </PaperChip>
        );
    },
    PaperPageHeader: (props) => (
        <PaperPageHeader
            icon={some(props.node.icon)}
            title={props.node.title}
            subtitle={props.node.status ? <Status of={props.node.status}>{props.node.subtitle}</Status> : some(props.node.subtitle)}
        >
            {/* An empty list would still be something to show */}
            {props.node.children.length ? <Children of={props.node.children} /> : undefined}
        </PaperPageHeader>
    ),
    PaperGrid: (props) => {
        const phone = createPaperCompact();
        return (
        <Show
            when={props.node.even}
            fallback={
                <PaperGrid
                    min={some(props.node.min)}
                    columns={(phone() && props.node.phone) || (props.node.columns ?? undefined)}
                    fit={props.node.fit}
                    across={props.node.across}
                    style={props.node.gap ? { gap: getVarCss(`uigap-${props.node.gap as "double"}`) } : undefined}
                    data-key={some(props.node.key)}
                >
                    <Children of={props.node.children} />
                </PaperGrid>
            }
        >
            <PaperMediaCardGroup minCardWidth={some(props.node.min)} data-key={some(props.node.key)}>
                <Children of={props.node.children} />
            </PaperMediaCardGroup>
        </Show>
        );
    },
    PaperMediaCard: (props) => {
        const view = useView();
        // An empty list would still be something to show
        const held = (name: string) => (props.node[name].length ? <Children of={props.node[name]} /> : undefined);
        const instead = () => held("instead") && <PaperFlex center fullWidth fullHeight>{held("instead")}</PaperFlex>;
        const paper = usePaper();
        const own = () => (paper?.resolvedTheme() === "dark" && props.node.bannerDark) || props.node.banner;
        const several = () => [own(), ...props.node.banners].map((name) => view.picture(name)).filter((own) => own !== undefined);
        const banner = () => (props.node.banners.length ? several() : view.picture(own()));
        const title = () => {
            if (props.node.truncate) return <OneLine size={3} weight={600}>{props.node.title}</OneLine>;
            return props.node.tiles.length ? <PaperText size={2} weight={600}>{props.node.title}</PaperText> : props.node.title;
        };
        return (
        <Show when={!props.node.round} fallback={<Round node={props.node} />}>
            <PaperMediaCard
                banner={props.node.tiles.length ? <Tiles names={props.node.tiles} /> : (banner() ?? instead())}
                bannerAlt={props.node.bannerAlt}
                bannerPosition={props.node.bannerTop ? "top" : undefined}
                plainIcon={props.node.plainIcon}
                icon={held("icon") ?? view.picture(props.node.picture) ?? some(props.node.symbol)}
                overline={some(props.node.overline)}
                overlineIcon={some(props.node.overlineIcon)}
                title={title()}
                subtitle={props.node.truncate && props.node.subtitle ? <OneLine size={1} color="text-subtle">{props.node.subtitle}</OneLine> : some(props.node.subtitle)}
                description={some(props.node.description)}
                badge={held("badge")}
                footerLeft={held("footerLeft")}
                footerRight={held("footerRight")}
                disabled={props.node.disabled}
                selected={props.node.selected ?? undefined}
                effect={props.node.effect ?? undefined}
                onClick={props.node.onClick === null ? undefined : () => view.act(props.node.onClick)}
                onContextMenu={(event) => asksMenu(view, props.node.onContextMenu, event)}
                data-key={some(props.node.key)}
            />
        </Show>
        );
    },
    PaperAvatar: (props) => {
        const view = useView();
        const small = createSmall(() => some(props.node.tile));
        const edit = () => (props.node.picks ? pick(view, props.node.picks, props.node.onEdit) : view.act(props.node.onEdit));
        return (
            <PaperAvatar
                src={small() ?? view.picture(props.node.src)}
                alt={props.node.alt}
                size={props.node.size}
                shape={props.node.shape}
                fallbackIcon={some(props.node.fallbackIcon)}
                accent={some(props.node.accent)}
                editLabel={some(props.node.editLabel)}
                onEdit={props.node.onEdit === null ? undefined : edit}
                onContextMenu={(event) => asksMenu(view, props.node.onContextMenu, event)}
                data-key={some(props.node.key)}
            />
        );
    },
    PaperStatTile: (props) => (
        <PaperStatTile
            icon={some(props.node.icon)}
            label={props.node.label}
            value={props.node.value}
            tone={some(props.node.tone)}
            meter={props.node.meter ? { value: props.node.meter.value ?? 0, max: 100, variant: some(props.node.meter.variant) } : undefined}
        />
    ),
    PaperSwatch: (props) => <PaperSwatch color={props.node.own || props.node.color} size={props.node.size} />,
    PaperGallery: (props) => {
        const paper = usePaper();
        return <Gallery node={props.node} isDark={() => paper?.resolvedTheme() === "dark"} />;
    },
    PaperImage: (props) => {
        const view = useView();
        const paper = usePaper();
        // Its width goes by its pixels, which are known once it's here
        const [width, setWidth] = createSignal<number>();
        const name = () => (paper?.resolvedTheme() === "dark" && props.node.dark) || props.node.src;
        return (
            <Show
                when={view.picture(name())}
                fallback={
                    <Show when={props.node.square}>
                        <PaperFlex center direction="column" gap="half" fullWidth class="square">
                            <Children of={props.node.children} />
                        </PaperFlex>
                    </Show>
                }
            >
                {(address) => (
                    <img
                        class={props.node.square ? "square" : props.node.plain ? (props.node.round ? "plain round" : "plain") : "shot"}
                        src={address()}
                        alt={props.node.alt}
                        style={{ width: props.node.square || width() === undefined ? undefined : `${width()}px` }}
                        onLoad={(event) => setWidth(event.currentTarget.naturalWidth / (props.node.scale || 1))}
                    />
                )}
            </Show>
        );
    },
    PaperCopyButton: (props) => (
        <PaperCopyButton text={props.node.text} title={some(props.node.title)} label={some(props.node.label)} variant={props.node.variant} disabled={props.node.disabled} />
    ),
    PaperConsole: (props) => {
        const view = useView();
        const lines = new Lines(view.files);
        createEffect(on(() => props.node.file, (file) => lines.show(file)));
        onCleanup(() => lines.dispose());
        return (
            <PaperConsole
                entries={props.node.plain ? undefined : lines.entries()}
                text={props.node.plain ? lines.entries().map((line) => line.content).join("\n") : undefined}
                showInput={props.node.showInput}
                placeholder={some(props.node.placeholder)}
                prompt={props.node.prompt ? <PaperIcon symbol={props.node.prompt} /> : undefined}
                onCommand={(command) => view.act(props.node.onCommand, command)}
                empty={lines.isKnown() ? <Children of={props.node.empty} /> : undefined}
            />
        );
    },
    PaperSectionHeader: (props) => (
        <Show
            when={props.node.quiet}
            fallback={
                <PaperSectionHeader icon={props.node.front.length ? <Children of={props.node.front} /> : some(props.node.icon)} title={props.node.title} count={props.node.count ?? undefined}>
                    <Children of={props.node.children} />
                </PaperSectionHeader>
            }
        >
            <div class="quiet-header">
                <PaperText preset="label">{props.node.title}</PaperText>
                <div>
                    <Children of={props.node.children} />
                </div>
            </div>
        </Show>
    ),
    PaperEmptyState: (props) => (
        <PaperEmptyState icon={props.node.icon} title={props.node.title} description={some(props.node.description)}>
            <Children of={props.node.children} />
        </PaperEmptyState>
    ),
    PaperButton: (props) => {
        const view = useView();
        const about = useContext(About);
        const into = useContext(Into);
        const press = () => {
            const { picks, of, onClick } = props.node;
            if (picks) pick(view, picks, onClick, into);
            else view.act(onClick, of ? (view.chosen.get(of)?.() ?? []) : about());
        };
        // Made anew when it becomes a raised one, as an element can't be in both
        const button = () => (
            <PaperButton
                size={props.node.size}
                variant={props.node.variant}
                icon={props.node.icon}
                fullWidth={props.node.fullWidth}
                disabled={props.node.disabled}
                busy={props.node.busy}
                done={props.node.done}
                title={some(props.node.keybind ? `${props.node.title} (${shortcut(props.node.keybind)})` : props.node.title)}
                aria-label={some(props.node.title)}
                data-key={some(props.node.key)}
                class={props.node.wide ? "wider" : undefined}
                // The keyboard stays with the shell or text that has it. A field is left, which is when it checks what was typed
                onMouseDown={(event) => document.activeElement?.matches("textarea, [contenteditable=true]") && event.preventDefault()}
                aria-pressed={props.node.pressed ?? undefined}
                autofocus={props.node.autoFocus || undefined}
                href={props.node.href.startsWith("https:") ? props.node.href : undefined}
                target={props.node.href ? "_blank" : undefined}
                rel={props.node.href ? "noreferrer" : undefined}
                onClick={props.node.href ? undefined : press}
            >
                <For each={props.node.children as Node[]}>
                    {(child) => (
                        <Show when={props.node.wideWords && child.is === "Text"} fallback={<Paint node={child} />}>
                            <span class="wide-only">{child.text}</span>
                        </Show>
                    )}
                </For>
            </PaperButton>
        );
        const role = () => (props.node.variant === "text" || props.node.variant === "outline" ? undefined : props.node.variant);
        return (
            <Show when={props.node.effect} fallback={button()}>
                <PaperEffect variant={role()} disabled={props.node.disabled} fullWidth={props.node.fullWidth}>
                    {button()}
                </PaperEffect>
            </Show>
        );
    },
    PaperButtonGroup: (props) => (
        <PaperButtonGroup size={props.node.size} aria-label={some(props.node.label)}>
            <Children of={props.node.children} />
        </PaperButtonGroup>
    ),
    PaperLink: (props) => {
        const link = <PaperLink href={props.node.href.startsWith("https:") ? props.node.href : undefined}>{props.node.children}</PaperLink>;
        return props.node.size === null ? link : <PaperText size={props.node.size}>{link}</PaperText>;
    },
    PaperSelector: (props) => {
        const view = useView();
        return (
            <PaperSelector
                horizontal={props.node.direction === "horizontal"}
                name={createUniqueId()}
                value={props.node.value}
                onValueChange={(value) => view.act(props.node.onValueChange, value)}
            >
                <Children of={props.node.children} />
            </PaperSelector>
        );
    },
    PaperSelectorItem: (props) => (
        <PaperSelectorItem
            value={props.node.value}
            icon={plainSymbol(props.node.icon) ?? (props.node.icon.length ? <Children of={props.node.icon} /> : undefined)}
            description={props.node.description ? <Styled text={props.node.description} /> : undefined}
            disabled={props.node.disabled}
        >
            {props.node.children}
        </PaperSelectorItem>
    ),
    PaperSelectMenu: (props) => {
        const view = useView();
        return (
            <PaperSelectMenu
                name={createUniqueId()}
                value={props.node.value}
                label={some(props.node.label)}
                placeholder={some(props.node.placeholder)}
                disabled={props.node.disabled}
                fullWidth={props.node.fullWidth}
                searchable={props.node.searchable}
                searchPlaceholder={some(props.node.searchPlaceholder)}
                onValueChange={(value) => view.act(props.node.onValueChange, value)}
            >
                <Children of={props.node.children} />
            </PaperSelectMenu>
        );
    },
    PaperSelectMenuItem: (props) => (
        <PaperSelectMenuItem
            value={props.node.value}
            icon={props.node.front.length ? <Children of={props.node.front} /> : some(props.node.icon)}
            description={some(props.node.description)}
            disabled={props.node.disabled}
        >
            {props.node.children}
        </PaperSelectMenuItem>
    ),
    PaperProgress: (props) => <PaperProgress value={props.node.value ?? undefined} variant={props.node.variant ?? undefined} />,
    PaperToggle: (props) => {
        const view = useView();
        return (
            <PaperToggle
                checked={props.node.checked}
                disabled={props.node.disabled}
                title={some(props.node.title)}
                aria-label={some(useContext(Setting)() || props.node.title)}
                onChange={(on) => view.act(props.node.onChange, on)}
            />
        );
    },
    PaperCheckbox: (props) => {
        const view = useView();
        return (
            <PaperCheckbox
                checked={props.node.checked}
                disabled={props.node.disabled}
                label={some(props.node.label)}
                description={some(props.node.description)}
                onChange={(on) => view.act(props.node.onChange, on)}
            />
        );
    },
    PaperStyledInput: (props) => {
        const view = useView();
        const setting = useContext(Setting);
        const told = new Told();
        // What it shows is its own until the panel says something else
        const value = createMemo<string>((before) => (told.hears(props.node.value) ? before! : props.node.value));
        return (
            <PaperStyledInput
                value={value()}
                label={setting() || some(props.node.label)}
                lines={some(props.node.lines)}
                maxLength={some(props.node.maxLength)}
                colors={props.node.colors}
                defaultColor={some(props.node.defaultColor)}
                formats={props.node.formats}
                autofocus={props.node.autoFocus}
                onInput={(value) => view.act(props.node.onInput, told.tell(value))}
            />
        );
    },
    PaperInput: (props) => {
        const view = useView();
        const setting = useContext(Setting);
        // What's typed is the window's: the panel's value counts when it changes
        const [text, setText] = createSignal(props.node.value);
        let said = props.node.value;
        const told = new Told();
        createEffect(on(() => props.node.value, (value) => told.hears(value) || setText((said = value)), { defer: true }));
        const tell = (action: unknown, value: string) => action !== null && view.act(action, told.tell(value));
        // The panel saying so must not empty it again, with what's written by then
        const clear = () => setText((said = told.tell("")));
        const done = () => {
            if (text() === said) return;
            tell(props.node.onChange, (said = text()));
            if (props.node.clears && props.node.onChange !== null) clear();
        };
        let field: HTMLInputElement | undefined;
        // Most of what's pressed leaves the keyboard here, and is to know what was typed
        const pressed = (event: PointerEvent) => event.target !== field && done();
        document.addEventListener("pointerdown", pressed, true);
        onCleanup(() => document.removeEventListener("pointerdown", pressed, true));
        onMount(() => {
            if (!props.node.autoFocus) return;
            const before = document.activeElement;
            field?.focus();
            field?.select();
            // Whatever had the keyboard has it back once this is gone
            onCleanup(() => setTimeout(() => document.activeElement === document.body && before instanceof HTMLElement && before.focus({ preventScroll: true })));
        });
        return (
            <PaperInput
                ref={(element: HTMLInputElement) => (field = element)}
                value={text()}
                aria-label={some(setting())}
                label={some(props.node.label)}
                placeholder={some(props.node.placeholder)}
                icon={some(props.node.icon)}
                size={props.node.size === "tiny" ? "small" : props.node.size}
                type={props.node.type}
                multiline={props.node.rows !== null}
                rows={some(props.node.rows)}
                // The panel says what's wrong with a number, not the browser
                step={props.node.type === "number" ? "any" : undefined}
                fullWidth={props.node.fullWidth || (!!setting() && props.node.type !== "symbol")}
                disabled={props.node.disabled}
                error={some(props.node.error)}
                invalid={props.node.invalid || undefined}
                action={props.node.action.length ? <Children of={props.node.action} /> : undefined}
                // Picked, which is all that's done with it
                onChange={() => props.node.type === "symbol" && done()}
                onInput={(event) => {
                    setText(event.currentTarget.value);
                    tell(props.node.onInput, event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                    if (event.isComposing) return;
                    if (event.key === "Escape" && props.node.onEscape !== null) {
                        event.preventDefault();
                        event.stopPropagation();
                        return view.act(props.node.onEscape);
                    }
                    if (event.key !== "Enter" || props.node.rows !== null) return;
                    tell(props.node.onSubmit, text());
                    if (props.node.clears && props.node.onSubmit !== null) return clear();
                    done();
                }}
                maxLength={some(props.node.maxLength)}
                onBlur={() => {
                    done();
                    if (props.node.onBlur !== null) view.act(props.node.onBlur);
                }}
            />
        );
    },
    PaperSettingList: (props) => (
        <PaperSettingList autoHeight>
            <Children of={(props.node.children as Node[]).filter((child) => child.only !== "window")} />
        </PaperSettingList>
    ),
    PaperSettingItem: (props) => (
        <PaperSettingItem title={props.node.family === "code" ? <PaperText as="span" preset="label" family="code">{props.node.title}</PaperText> : props.node.title} description={props.node.warning ? <>{props.node.description} <strong>{props.node.warning}</strong></> : some(props.node.description)}>
            <Setting.Provider value={() => props.node.title}>
                <For each={props.node.children as Node[]}>
                    {(child) =>
                        (child.is === "PaperInput" && child.type !== "symbol") || child.is === "PaperRange" ? (
                            <PaperFlex width="field-wide">
                                <Paint node={child} />
                            </PaperFlex>
                        ) : (
                            <Paint node={child} />
                        )
                    }
                </For>
            </Setting.Provider>
        </PaperSettingItem>
    ),
    PaperRange: (props) => {
        const view = useView();
        // Where it was dragged to, until the panel says something else
        const [at, setAt] = createSignal<number | null>(null);
        createEffect(on(() => props.node.value, () => setAt(null), { defer: true }));
        return (
            <PaperRange
                aria-label={some(useContext(Setting)())}
                value={at() ?? props.node.value}
                min={props.node.min}
                max={props.node.max}
                step={some(props.node.step)}
                formatValue={
                    props.node.formatValue
                        ? (value) => props.node.formatValue.replace("{value}", value.toLocaleString(lang, { useGrouping: false }))
                        : undefined
                }
                marks={props.node.marks}
                disabled={props.node.disabled}
                onInput={setAt}
                onChange={(value) => {
                    if (value !== props.node.value) view.act(props.node.onChange, value);
                }}
            />
        );
    },
    PaperList: (props) => {
        const view = useView();
        const strip = useContext(Strip);
        const chooses = () => props.node.onValueChange !== null || props.node.children.some((item: Node) => item.onClick != null);
        return (
            <PaperList
                name={createUniqueId()}
                value={props.node.value}
                onValueChange={(value) => view.act(props.node.onValueChange, value)}
                selectable={chooses() as true}
                direction={(props.node.variant === "menu" && strip()) || props.node.direction}
                variant={props.node.variant}
                compact={props.node.compact}
                borderless={props.node.borderless}
                standalone={props.node.standalone}
                fullWidth={props.node.fullWidth}
                background={props.node.clear ? "transparent" : undefined}
                scrollable={props.node.scrollable}
                flex={props.node.flex || undefined}
                reorderable={props.node.onReorder !== null}
                onReorder={(order) => view.act(props.node.onReorder, order)}
                onItemClosed={
                    // With one, PaperList puts a close button on every item
                    props.node.children.some((item: Node) => item.onClosed != null)
                        ? (value) => view.act(props.node.children.find((item: Node) => item.value === value)?.onClosed ?? null)
                        : undefined
                }
                data-key={some(props.node.key)}
            >
                <Children of={props.node.children} />
            </PaperList>
        );
    },
    PaperListItem: (props) => {
        const description = () =>
            props.node.more ? (
                <PaperFlex direction="column" minWidth={0}>
                    <span>{props.node.description}</span>
                    <span>{props.node.more}</span>
                </PaperFlex>
            ) : props.node.about.length ? (
                <PaperFlex direction="column" gap="half" minWidth={0}>
                    {some(props.node.description)}
                    <Children of={props.node.about} />
                </PaperFlex>
            ) : (
                some(props.node.description)
            );
        const view = useView();
        const target = dropTarget(view, () => props.node.onPut, () => props.node.moves);
        return (
            <PaperListItem
                value={props.node.value}
                icon={props.node.front.length ? <Children of={props.node.front} /> : some(props.node.icon)}
                loaderStatus={some(props.node.loaderStatus)}
                title={some(props.node.title)}
                description={
                    <Show
                        when={props.node.status}
                        fallback={props.node.truncate ? <PaperText as="div" truncate size={1} weight={500}>{props.node.description}</PaperText> : description()}
                    >
                        <Status of={props.node.status}>{description()}</Status>
                    </Show>
                }
                disabled={props.node.disabled}
                fixed={props.node.fixed}
                closeable={props.node.onClosed !== null}
                class={target.isOver("", props.node.value) ? "dropHere" : undefined}
                {...target.handlers("", props.node.value)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => view.act(props.node.onClick)}
                onContextMenu={(event) => asksMenu(view, props.node.onContextMenu, event)}
                actions={props.node.actions.length ? <Children of={props.node.actions} /> : undefined}
            >
                {props.node.children}
            </PaperListItem>
        );
    },
    PaperFileBar: (props) => (
        <FileBar view={useView()} node={props.node}>
            <Children of={props.node.children} />
        </FileBar>
    ),
    PaperPageBar: (props) => {
        const view = useView();
        return (
            <PaperPageBar dense title={props.node.title} crumbs={props.node.crumbs} onSelectCrumb={(at) => view.act(props.node.onNavigate, at + 1)}>
                <Children of={props.node.children} />
            </PaperPageBar>
        );
    },
    PaperFileView: (props) => (
        <FileView
            view={useView()}
            node={props.node}
            draw={(nodes, about = () => null) => (
                <About.Provider value={about}>
                    <Children of={nodes} />
                </About.Provider>
            )}
        />
    ),
    PaperMap: (props) => <AreaMap view={useView()} node={props.node} draw={(nodes) => <Children of={nodes} />} />,
    PaperFileBrowser: (props) => (
        <FileBrowser
            view={useView()}
            node={props.node}
            draw={(nodes, about, folder) => (
                <About.Provider value={about}>
                    <Into.Provider value={(offered) => ({ folder: folder(), offered })}>
                        <Children of={nodes} />
                    </Into.Provider>
                </About.Provider>
            )}
        />
    ),
    PaperListAction: (props) => {
        const view = useView();
        return (
            <PaperListAction icon={some(props.node.icon)} disabled={props.node.disabled} data-key={some(props.node.key)} onClick={() => view.act(props.node.onClick)}>
                {props.node.children}
            </PaperListAction>
        );
    },
    PaperListLabel: (props) => <PaperListLabel>{props.node.children}</PaperListLabel>,
    PaperModal: (props) => {
        const view = useView();
        lendKeyboard(view);
        const phone = createPaperCompact();
        const modal = () => (
            <PaperModal
                open
                title={some(props.node.title)}
                crumbs={props.node.crumbs}
                onSelectCrumb={(place) => view.act(props.node.onNavigate, place + 1)}
                onBack={props.node.onBack === null ? undefined : () => view.act(props.node.onBack)}
                noHeader={!props.node.title}
                closeOnBackdropClick={props.node.onClose !== null}
                closeOnEsc={props.node.onClose !== null}
                icon={props.node.icon ? <PaperIcon symbol={props.node.icon} /> : undefined}
                size={props.node.size}
                noPadding={props.node.fill}
                onClose={props.node.onClose === null ? undefined : () => view.act(props.node.onClose)}
                footer={props.node.footer.length ? <Children of={props.node.footer} /> : undefined}
            >
                <Show when={props.node.fill} fallback={<Children of={props.node.children} />}>
                    <div class="fill" classList={{ tall: props.node.size === "full", places: props.node.onNavigate !== null, steps: !props.node.title }}>
                        <Children of={props.node.children} />
                    </div>
                </Show>
            </PaperModal>
        );
        return (
            <Show when={phone() && props.node.page} fallback={modal()}>
                <Covering node={props.node} />
            </Show>
        );
    },
    PaperContextMenu: (props) => {
        const view = useView();
        lendKeyboard(view);
        const target = () => (props.node.target ? document.querySelector<HTMLElement>(`[data-key="${CSS.escape(props.node.target)}"]`) : view.pointer);
        return (
            <PaperContextMenu
                open
                target={target()}
                placement={props.node.target ? props.node.placement : "mouse"}
                onClose={() => view.act(props.node.onClose)}
            >
                <Children of={props.node.children} />
            </PaperContextMenu>
        );
    },
    PaperContextMenuItem: (props) => {
        const view = useView();
        const about = useContext(About);
        const into = useContext(Into);
        const phone = createPaperCompact();
        return (
            <Show when={!props.node.wide || !phone()}>
                <PaperContextMenuItem
                    icon={some(props.node.icon)}
                    description={some(props.node.description)}
                    keybind={some(shortcut(props.node.keybind))}
                    danger={props.node.danger}
                    disabled={props.node.disabled}
                    checked={props.node.checked || undefined}
                    onClick={() => (props.node.picks ? pick(view, props.node.picks, props.node.onClick, into) : view.act(props.node.onClick, about()))}
                >
                    {props.node.children}
                </PaperContextMenuItem>
            </Show>
        );
    },
    PaperContextMenuSub: (props) => (
        <PaperContextMenuSub icon={some(props.node.icon)} label={props.node.label}>
            <Children of={props.node.children} />
        </PaperContextMenuSub>
    ),
    PaperContextMenuHeader: (props) => <PaperContextMenuHeader>{props.node.children}</PaperContextMenuHeader>,
    PaperTerminal: Terminal,
};

/** The narrowest that a terminal's tabs are down its side: a phone's width and a half. */
const SIDE = 780;

function Tabs(props: { node: Node }) {
    const view = useView();
    const phone = createPaperCompact();
    const mobile = createPaperMobile();
    const query = window.matchMedia(`(min-width: ${SIDE}px)`);
    const [hasSide, setHasSide] = createSignal(query.matches);
    const change = () => setHasSide(query.matches);
    query.addEventListener("change", change);
    onCleanup(() => query.removeEventListener("change", change));
    const vertical = () => props.node.vertical && hasSide();
    const own = () => props.node.tabs[0] as Node;
    const list = mergeProps(own, {
        get direction() {
            return vertical() ? "vertical" : "horizontal";
        },
        get compact() {
            return vertical() || phone();
        },
        get onReorder() {
            return mobile() ? null : own().onReorder;
        },
    }) as unknown as Node;
    let place!: HTMLDivElement;
    const [more, setMore] = createSignal({ before: false, after: false });
    const look = () => {
        const { scrollLeft: at, clientWidth: room, scrollWidth: all } = place.firstElementChild!;
        setMore({ before: at > 1, after: at + room < all - 1 });
    };
    const reveal = () => {
        if (own().value) place.querySelector(`[data-value="${CSS.escape(own().value)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
        look();
    };
    createEffect(on([() => own().value, vertical, phone, () => own().children.length], () => queueMicrotask(reveal)));
    onMount(() => {
        const strip = place.firstElementChild as HTMLElement;
        const turn = (event: WheelEvent) => {
            if (vertical() || strip.scrollWidth <= strip.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            event.preventDefault();
            strip.scrollLeft += event.deltaY;
        };
        const resized = new ResizeObserver(reveal);
        resized.observe(strip);
        strip.addEventListener("scroll", look, { passive: true });
        strip.addEventListener("wheel", turn, { passive: false });
        onCleanup(() => resized.disconnect());
    });
    const turns = () => say("paperui", vertical() ? "tabs.alongTop" : "tabs.downSide");
    return (
        <PaperFlex direction={vertical() ? "row" : "column"} flex minWidth={0} minHeight={0}>
            <PaperFlex
                direction={vertical() ? "column" : "row"}
                align={vertical() ? undefined : "center"}
                fullHeight={vertical()}
                minWidth={0}
                minHeight={0}
                background="surface-inset"
            >
                <PaperFlex
                    ref={(element: HTMLDivElement) => (place = element)}
                    // A tab that's chosen takes the keyboard from the shell, also when it's the one that's shown
                    onClick={() => setTimeout(() => place.contains(document.activeElement) && view.front?.term.focus())}
                    flex
                    minWidth={0}
                    minHeight={0}
                    class={vertical() ? undefined : ["tabs", more().before && "before", more().after && "after"].filter(Boolean).join(" ")}
                >
                    <Paint node={list} />
                </PaperFlex>
                <PaperFlex direction="row" align="center" gap="half" paddingX="half" paddingY={vertical() ? "half" : undefined}>
                    <Children of={props.node.tools} />
                    <Show when={hasSide()}>
                        <PaperButton size="tiny" icon title={turns()} aria-label={turns()} onClick={() => view.act(props.node.onTurn)}>
                            <PaperIcon symbol={vertical() ? "top_panel_open" : "side_navigation"} />
                        </PaperButton>
                    </Show>
                </PaperFlex>
            </PaperFlex>
            <PaperFlex direction="column" flex minWidth={0} minHeight={0} fullHeight={vertical()}>
                <Children of={props.node.children} />
            </PaperFlex>
        </PaperFlex>
    );
}

function Terminal(props: { node: Node }) {
    const view = useView();
    let place!: HTMLDivElement;
    const [menu, setMenu] = createSignal<{ x: number; y: number }>();
    const [asked, setAsked] = createSignal("");
    const [finding, setFinding] = createSignal(false);
    const [words, setWords] = createSignal("");
    const [missed, setMissed] = createSignal(false);
    const screen = () => view.screen(props.node.stream);
    const phone = createPaperCompact();
    const mobile = createPaperMobile();

    // The emulator moves in and out of the page with its tab
    createEffect(
        on(
            () => props.node.stream,
            () => {
                const own = screen();
                place.append(own.host);
                own.onFind = () => setFinding(true);
                own.onAsk = setAsked;
                own.shown();
                onCleanup(() => {
                    if (view.front === own) view.front = undefined;
                    own.onFind = own.onAsk = undefined;
                    if (own.host.parentElement === place) own.host.remove();
                });
            },
        ),
    );
    createEffect(() => {
        if (!props.node.focused) return;
        view.front = screen();
        // Not from under a dialog
        if (!document.querySelector("[role=dialog]")) view.front.term.focus();
    });
    createEffect(() => (screen().asks = props.node.confirmPaste));

    createEffect(on(menu, (now) => now && lendKeyboard(view)));

    const use = () => props.node.focused || view.act(props.node.onFocus);
    const find = (back = false) => setMissed(!!words() && !screen().find(words(), back));
    const endFind = () => {
        setFinding(false);
        setMissed(false);
        screen().endFind();
    };
    // A phone shows no pointer or selection handles, so a copy says it happened
    const copied = (what: string) => mobile() && showToast({ title: say("paperui", what), variant: "success", duration: 1500 });
    const copy = async () => (await screen().copy()) && copied("terminal.copied");
    const copyOutput = async () => (await screen().copyOutput()) && copied("terminal.outputCopied");
    const lines = () => asked().replace(/(\r\n|\r|\n)$/, "").split(/\r\n|\r|\n/);
    const tool = (symbol: string, key: string, onClick: () => void) => (
        <PaperButton size="tiny" icon title={say("paperui", key)} aria-label={say("paperui", key)} onClick={onClick}>
            <PaperIcon symbol={symbol} />
        </PaperButton>
    );
    return (
        <PaperFlex direction="column" flex minWidth={0} minHeight={0}>
            <Show when={finding()}>
                <PaperFlex direction="row" align="center" gap="half" padding="half" fullWidth>
                    <PaperInput
                        ref={(element: HTMLInputElement) => queueMicrotask(() => element.select())}
                        size="small"
                        fullWidth
                        icon="search"
                        placeholder={say("paperui", "find.placeholder")}
                        aria-label={say("paperui", "find.label")}
                        invalid={missed()}
                        value={words()}
                        onInput={(event) => {
                            setWords(event.currentTarget.value);
                            find();
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") find(event.shiftKey);
                            else if (event.key === "Escape") endFind();
                        }}
                    />
                    <Show when={missed()}>
                        <PaperText size={1} color="text-subtle" truncate>
                            {say("paperui", "find.noMatches")}
                        </PaperText>
                    </Show>
                    {tool("keyboard_arrow_up", "find.previous", () => find(true))}
                    {tool("keyboard_arrow_down", "find.next", () => find())}
                    {tool("close", "find.close", endFind)}
                </PaperFlex>
            </Show>
            <PaperFlex flex minWidth={0} minHeight={0} padding="full" background="surface-raised" onClick={() => screen().term.focus()}>
                <div
                    ref={place}
                    class="cells"
                    on:pointerdown={{ handleEvent: use, capture: true }}
                    onKeyDown={use}
                    onContextMenu={(event) => {
                        event.preventDefault();
                        setMenu({ x: event.clientX, y: event.clientY });
                    }}
                />
            </PaperFlex>
            <PaperContextMenu open={!!menu()} target={menu() ?? null} onClose={() => setMenu()}>
                <PaperContextMenuItem icon="content_copy" keybind={phone() ? undefined : pressed("C")} onClick={copy}>
                    {say("paperui", "terminal.copy")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="content_paste" keybind={phone() ? undefined : pressed("V")} onClick={() => screen().pasteCopied()}>
                    {say("paperui", "terminal.paste")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="output" onClick={copyOutput}>
                    {say("paperui", "terminal.copyOutput")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="search" keybind={phone() ? undefined : pressed("F")} onClick={() => setFinding(true)}>
                    {say("paperui", "terminal.find")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="keyboard_arrow_up" keybind={phone() ? undefined : pressed("↑")} onClick={() => screen().jump(true)}>
                    {say("paperui", "terminal.previousPrompt")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="keyboard_arrow_down" keybind={phone() ? undefined : pressed("↓")} onClick={() => screen().jump()}>
                    {say("paperui", "terminal.nextPrompt")}
                </PaperContextMenuItem>
                <Children of={props.node.menu} />
            </PaperContextMenu>
            <PaperModal
                open={!!asked()}
                size="small"
                title={say("paperui", "paste.title", { count: lines().length })}
                onClose={() => setAsked("")}
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setAsked("")}>
                            {say("paperui", "terminal.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="primary"
                            autofocus
                            onClick={() => {
                                screen().term.paste(asked());
                                setAsked("");
                                screen().term.focus();
                            }}
                        >
                            {say("paperui", "terminal.paste")}
                        </PaperButton>
                    </>
                }
            >
                <PaperFlex gap="half">
                    <PaperText preset="body">{say("paperui", "paste.body", { count: lines().length })}</PaperText>
                    <PaperCode block>{lines().slice(0, 12).join("\n") + (lines().length > 12 ? "\n…" : "")}</PaperCode>
                </PaperFlex>
            </PaperModal>
        </PaperFlex>
    );
}
