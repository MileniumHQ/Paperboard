// Home's canvas: widgets in cells, and the gallery that more of them come from. What it looks like and how it moves are
// v0.5's; what's on it is the panel's.
import { PaperButton, PaperIcon, PaperModal, PaperPresence, PaperText } from "@mileniumhq/paperui";
import { type Accessor, batch, createContext, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, useContext } from "solid-js";
import { createDrag, type Drag } from "./drag";
import { across, fits, type Ground, PAGE, pageOf, phoneGround, type Placement, rectOf, type Room, sizeOf, type Tile, windowGround } from "./layout";
import styles from "./home.module.css";
import type { Node } from "../tree";
import { Children, Paint, useView } from "../view";
import { say } from "../words";

/** How long it's waited for that what was let go is shown where it is now. */
const SETTLES = 1000;

/** What Home rises over. */
export interface Rising {
    phone: Accessor<boolean>;
    raised: Accessor<boolean>;
    /** Nothing covers it, the row that peeks included. */
    seen: Accessor<boolean>;
    /** It's being arranged, so it stays where it is. */
    setArranged: (is: boolean) => void;
    setScroller: (scroller: HTMLElement) => void;
    /** How tall a row is drawn. */
    setRow: (height: number) => void;
}

export const Rising = createContext<Rising>();

/** What the gallery knows of the canvas. */
interface Around {
    phone: Accessor<boolean>;
    ground: Accessor<Ground>;
    press: (event: PointerEvent, preview: Node) => void;
    add: (preview: Node) => void;
    done: () => void;
    /** How much of Home it covers. */
    covers: (width: number) => void;
}

const Around = createContext<Around>();

const px = (box: Record<string, number>) => Object.fromEntries(Object.entries(box).map(([side, length]) => [side, `${length}px`]));
const nameOf = (size: string) => size.replace("x", "×");

/** Something over the page has Escape first. A closed menu stays there, hidden. */
export function isCovered(): boolean {
    const open = document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]');
    return [...open].some((own) => own.getAttribute("aria-hidden") !== "true" && own.getClientRects().length > 0);
}

/** Escape, wherever the keyboard is, once what's over the page has had it. */
export function onEscape(is: Accessor<boolean>, then: () => void) {
    createEffect(
        on(is, (is) => {
            if (!is) return;
            const heard = (event: KeyboardEvent) => {
                if (event.key !== "Escape" || event.defaultPrevented || isCovered()) return;
                event.preventDefault();
                then();
            };
            // What's open is seen before Escape closes it
            window.addEventListener("keydown", heard, true);
            onCleanup(() => window.removeEventListener("keydown", heard, true));
        }),
    );
}

export function WidgetGrid(props: { node: Node }) {
    const view = useView();
    const { phone, raised, seen, setArranged, setScroller, setRow } = useContext(Rising)!;
    let scroller!: HTMLDivElement;
    let grid!: HTMLDivElement;
    let edit: HTMLButtonElement | undefined;
    let addMore: HTMLButtonElement | undefined;
    const elements = new Map<string, HTMLElement>();
    const [room, setRoom] = createSignal<Room>({ width: 0, height: 0, gutter: 0 });
    const [covered, setCovered] = createSignal(0);
    const [selected, setSelected] = createSignal<string>();
    const [sheet, setSheet] = createSignal(false);
    const [scrolled, setScrolled] = createSignal(0);
    const [page, setPage] = createSignal(0);
    /** What was let go somewhere else, and may not be shown there yet. */
    const [moved, setMoved] = createSignal<{ key: string; x: number; y: number }>();
    // What it said before it knew that this is a phone, or that it isn't one anymore, is of the other Home
    const isHere = () => props.node.phone === phone();
    const editing = () => isHere() && !!props.node.editing;
    const nodes = () => (isHere() ? (props.node.children as Node[]) : []);
    const tiles = createMemo(() => nodes().map(({ key, x, y, size }): Tile => ({ key, size: sizeOf(size), ...(moved()?.key === key ? { x: moved()!.x, y: moved()!.y } : { x, y }) })));
    const placeOf = (key: string) => tiles().find((tile) => tile.key === key)!;

    createEffect(
        on(moved, (own) => {
            if (!own) return;
            const timer = setTimeout(setMoved, SETTLES);
            onCleanup(() => clearTimeout(timer));
        }),
    );

    const carrying = createDrag({
        phone,
        scroller: () => scroller,
        grid: () => grid,
        ground: () => ground(),
        room,
        tiles,
        scrolled,
        page,
        turn: (page) => turn(page),
        press: (own) => (own.isNew ? add(own.node) : setSelected(own.node.key)),
        drop: (own, place) => (own.isNew ? add(own.node, place) : move(own.node.key, place)),
        sheetDone: () => closeSheet(),
    });
    const dragged = (): Drag | undefined => (carrying.drag()?.moves ? carrying.drag() : undefined);
    const ground = createMemo(() => (phone() ? phoneGround(room(), tiles(), !!dragged()) : windowGround(room(), tiles(), editing(), editing() ? covered() : 0)));
    const isPlaced = (place: Placement, key?: string) => fits(tiles(), place, key, phone() ? ground().rows : undefined);

    // Its rows rise after each other
    const order = createMemo(() => new Map([...new Set(tiles().map((tile) => tile.y))].sort((a, b) => a - b).map((y, order) => [y, order])));

    // The panel hears how much room there is
    const told = createMemo(() => JSON.stringify({ phone: phone(), across: across(room()), rows: phone() ? ground().rows : 0, seen: seen(), peeks: !raised() }));
    createEffect(on([told, () => room().width > 0], ([told, isMeasured]) => isMeasured && view.tell(props.node.onRoom, JSON.parse(told))));
    createEffect(() => setRow(ground().cell * ground().scale));

    onMount(() => {
        setScroller(scroller);
        const sized = new ResizeObserver(() => {
            // Hidden, it has no size
            if (!scroller.clientWidth) return;
            const style = getComputedStyle(scroller);
            const [gutter, left, right, top, bottom] = [style.getPropertyValue("--paper-uigap"), style.paddingLeft, style.paddingRight, style.paddingTop, style.paddingBottom].map(parseFloat);
            setRoom({ width: scroller.clientWidth - left - right, height: scroller.clientHeight - top - bottom, gutter });
        });
        sized.observe(scroller);
        onCleanup(() => sized.disconnect());
    });

    // The canvas glides only to make room for the gallery, so it stays with a window that's resized
    const [eases, setEases] = createSignal(false);
    createEffect(
        on(
            editing,
            (editing) => {
                setArranged(editing);
                setEases(true);
                const seconds = parseFloat(getComputedStyle(scroller).getPropertyValue("--paper-mid-transition")) || 0;
                const timer = setTimeout(() => setEases(false), seconds * 1000);
                onCleanup(() => clearTimeout(timer));
                if (editing) return void (phone() && setSheet(true));
                carrying.stop();
                batch(() => {
                    setSheet(false);
                    setSelected();
                });
                queueMicrotask(() => (edit ?? scroller.parentElement!.querySelector<HTMLElement>(`.${styles.centerState} button`))?.focus());
            },
            { defer: true },
        ),
    );
    onCleanup(() => setArranged(false));

    const done = () => view.tell(props.node.onDone, null);
    onEscape(() => editing() && seen() && !carrying.drag(), done);

    function closeSheet() {
        if (!sheet()) return;
        setSheet(false);
        queueMicrotask(() => addMore?.focus());
    }

    function turn(page: number) {
        const still = document.documentElement.dataset.paperuiMotion === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches;
        scroller.scrollTo({ left: page * room().width, behavior: still ? "auto" : "smooth" });
    }

    let adds = false;
    /** Without a place, it goes to the first one with room. */
    function add(preview: Node, place?: Placement) {
        adds = true;
        const { across, visible } = ground();
        view.tell(props.node.onAdd, { key: preview.key, at: place ? [place.x, place.y] : null, across: Math.min(across, visible), page: page() });
    }
    // One that was added here is the one that's arranged next, and has to be in view
    createEffect(
        on(
            () => tiles().map((tile) => tile.key),
            (now, before = []) => {
                const own = now.find((key) => !before.includes(key));
                if (!adds || !own || !before.every((key) => now.includes(key))) return;
                adds = false;
                setSelected(own);
                if (!phone()) return;
                closeSheet();
                queueMicrotask(() => turn(pageOf(placeOf(own))));
            },
            { defer: true },
        ),
    );

    function move(key: string, { x, y, size }: Placement) {
        if (!isPlaced({ x, y, size }, key)) return;
        setMoved({ key, x, y });
        view.tell(props.node.onMove, { key, x, y });
    }

    function remove(key: string) {
        // The keyboard stays on Home
        const place = tiles().findIndex((tile) => tile.key === key);
        const next = tiles()[place + 1] ?? tiles()[place - 1];
        if (selected() === key) (next ? elements.get(next.key)?.querySelector<HTMLElement>("[tabindex]") : undefined)?.focus();
        view.tell(props.node.onRemove, key);
    }

    function onKey(event: KeyboardEvent, key: string) {
        const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[event.key];
        const { x, y, size } = placeOf(key);
        if (step) move(key, { x: x + step[0], y: y + step[1], size });
        else if (event.key === "Delete" || event.key === "Backspace") remove(key);
        else return;
        event.preventDefault();
    }

    const pressTile = (event: PointerEvent, tile: Node) => {
        const box = elements.get(tile.key)!.getBoundingClientRect();
        const { cell, inset, scale } = ground();
        const grab = (pointer: number, edge: number) => ((pointer - edge) / scale + inset) / cell;
        carrying.press(event, tile, { x: grab(event.clientX, box.left), y: grab(event.clientY, box.top) });
    };

    const ghost = () => {
        const { size, grab, pointer } = dragged()!;
        const { cell, inset, scale } = ground();
        const corner = (pointer: number, grab: number) => pointer - (grab * cell - inset) * scale;
        const box = px({ left: corner(pointer.x, grab.x), top: corner(pointer.y, grab.y), width: size.w * cell - inset * 2, height: size.h * cell - inset * 2 });
        return { ...box, transform: `scale(${scale})` };
    };
    // It's still there while it goes
    const gallery = createMemo<Node | undefined>((last) => props.node.gallery[0] ?? last);
    const pages = () => Array.from({ length: ground().pages }, (_, page) => page);
    const around: Around = {
        phone,
        ground,
        press: (event, preview) => (phone() ? carrying.hold(event, preview) : carrying.press(event, preview)),
        add,
        done,
        covers: setCovered,
    };

    return (
        <Around.Provider value={around}>
            <div class={styles.home} classList={{ [styles.phone]: phone(), [styles.raised]: raised() }}>
                <div class={styles.canvasArea}>
                    <div
                        ref={scroller}
                        class={styles.scroller}
                        classList={{ [styles.editing]: editing(), [styles.dragging]: !!dragged() }}
                        onScroll={() => {
                            setScrolled((times) => times + 1);
                            if (phone() && room().width) setPage(Math.min(ground().pages - 1, Math.round(scroller.scrollLeft / room().width)));
                        }}
                    >
                        <div class={styles.stage} style={px({ width: ground().width, height: ground().height })}>
                            <div
                                ref={grid}
                                class={styles.grid}
                                classList={{ [styles.easing]: eases(), [styles.dots]: !phone() && editing() }}
                                style={{
                                    ...px({ width: phone() ? ground().width : (ground().width - ground().left) / ground().scale, height: ground().height / ground().scale }),
                                    transform: phone() ? "none" : `translateX(${ground().left}px) scale(${ground().scale})`,
                                    "--home-cell": `${ground().cell}px`,
                                }}
                            >
                                {/* Where a swipe stops */}
                                <For each={pages()}>
                                    {(page) => (
                                        <div class={styles.page} style={px({ left: page * room().width, width: room().width })}>
                                            <Show when={editing()}>
                                                <div
                                                    class={`${styles.pageDots} ${styles.dots}`}
                                                    style={px({ left: room().gutter, width: PAGE * ground().cell, height: ground().rows * ground().cell })}
                                                />
                                            </Show>
                                        </div>
                                    )}
                                </For>
                                <For each={nodes()}>
                                    {(tile) => (
                                        <div
                                            ref={(own) => {
                                                elements.set(tile.key, own);
                                                onCleanup(() => elements.delete(tile.key));
                                            }}
                                            class={styles.tile}
                                            classList={{
                                                [styles.lifted]: !dragged()?.isNew && dragged()?.node.key === tile.key,
                                                [styles.selected]: editing() && selected() === tile.key,
                                            }}
                                            style={{ ...px(rectOf(ground(), room(), placeOf(tile.key))), "--home-row": String(order().get(placeOf(tile.key).y) ?? 0) }}
                                            data-key={tile.key}
                                        >
                                            <div class={styles.card}>
                                                <Children of={tile.children} />
                                            </div>
                                            <Show when={editing()}>
                                                <div
                                                    class={styles.editOverlay}
                                                    tabindex="0"
                                                    role="button"
                                                    aria-label={say("paperui", "home.movable", { name: tile.label, size: nameOf(tile.size) })}
                                                    onPointerDown={(event) => pressTile(event, tile)}
                                                    onKeyDown={(event) => onKey(event, tile.key)}
                                                    onFocus={() => setSelected(tile.key)}
                                                >
                                                    <PaperButton
                                                        size="tiny"
                                                        icon
                                                        class={styles.removeBadge}
                                                        aria-label={say("paperui", "home.remove", { name: tile.label })}
                                                        onPointerDown={(event: PointerEvent) => event.stopPropagation()}
                                                        onClick={() => remove(tile.key)}
                                                    >
                                                        remove
                                                    </PaperButton>
                                                </div>
                                            </Show>
                                        </div>
                                    )}
                                </For>
                                <Show when={carrying.target()}>
                                    {(target) => (
                                        <div
                                            class={styles.dropOutline}
                                            classList={{ [styles.dropInvalid]: !target().valid }}
                                            style={px(rectOf(ground(), room(), target().place))}
                                            aria-hidden="true"
                                        />
                                    )}
                                </Show>
                            </div>
                        </div>
                    </div>
                    <Show when={isHere() && props.node.center.length > 0}>
                        <div class={styles.centerState}>
                            <Children of={props.node.center} />
                        </div>
                    </Show>
                    <Show when={isHere() && !editing() && props.node.onEdit !== null}>
                        <div class={styles.toolbar}>
                            <PaperButton
                                ref={(own: HTMLButtonElement) => {
                                    edit = own;
                                    onCleanup(() => (edit = undefined));
                                }}
                                size="tiny"
                                variant="text"
                                onClick={() => view.tell(props.node.onEdit, null)}
                            >
                                <PaperIcon>edit</PaperIcon>
                                {say("paperui", "home.edit")}
                            </PaperButton>
                        </div>
                    </Show>
                    {/* A phone's gallery is a sheet, so there has to be a way back to it, and out */}
                    <Show when={phone() && editing()}>
                        <div class={styles.toolbar}>
                            <PaperButton ref={(own: HTMLButtonElement) => (addMore = own)} size="small" onClick={() => setSheet(true)}>
                                {say("paperui", "home.add")}
                            </PaperButton>
                            <PaperButton size="small" variant="primary" onClick={done}>
                                {say("paperui", "home.done")}
                            </PaperButton>
                        </div>
                    </Show>
                    <Show when={ground().pages > 1}>
                        <div class={styles.pageIndicator} role="group" aria-label={say("paperui", "home.pages")}>
                            <For each={pages()}>
                                {(own) => (
                                    <button
                                        type="button"
                                        class={styles.pageDot}
                                        aria-label={say("paperui", "home.page", { page: own + 1, pages: ground().pages })}
                                        aria-current={page() === own ? "page" : undefined}
                                        onClick={() => turn(own)}
                                    />
                                )}
                            </For>
                        </div>
                    </Show>
                    <Show when={props.node.note.length > 0}>
                        <div class={styles.banner}>
                            <Children of={props.node.note} />
                        </div>
                    </Show>
                </div>
                <PaperModal
                    open={phone() && sheet() && editing()}
                    concealed={carrying.conceals()}
                    onClose={closeSheet}
                    // Inside a source, the system's Back goes to all of them, as the gallery's own button does
                    onBack={phone() && (gallery()?.onBack ?? null) !== null ? () => view.tell(gallery()!.onBack, null) : undefined}
                    placement="bottom"
                    size="full"
                    noHeader
                    noPadding
                    aria-label={say("paperui", "home.gallery")}
                >
                    <div
                        class={styles.sheetBody}
                        // A widget that's carried out of the gallery doesn't scroll it
                        on:touchmove={{ handleEvent: (event: TouchEvent) => carrying.drag() && event.preventDefault(), passive: false }}
                    >
                        <Show when={phone() && gallery()}>{(own) => <Paint node={own()} />}</Show>
                    </div>
                </PaperModal>
                <PaperPresence when={!phone() && editing()} motion="slide-end">
                    <Show when={gallery()}>{(own) => <Paint node={own()} />}</Show>
                </PaperPresence>
                <Show when={dragged()?.node.key} keyed>
                    <div class={styles.ghost} style={ghost()} aria-hidden="true">
                        <Children of={dragged()?.node.children} />
                    </div>
                </Show>
            </div>
        </Around.Provider>
    );
}

export function WidgetGallery(props: { node: Node }) {
    const view = useView();
    const { phone, done, covers } = useContext(Around)!;
    let own!: HTMLElement;
    let list!: HTMLDivElement;
    let back: HTMLButtonElement | undefined;
    let isDone: HTMLButtonElement | undefined;
    onMount(() => {
        if (phone()) return;
        const sized = new ResizeObserver(() => covers(own.offsetWidth + parseFloat(getComputedStyle(own).right)));
        sized.observe(own);
        onCleanup(() => sized.disconnect());
        queueMicrotask(() => isDone?.focus());
    });
    // The keyboard goes along to a source, and back to all of them
    createEffect(on(() => props.node.onBack !== null, (inside) => queueMicrotask(() => (inside ? back : list.querySelector<HTMLElement>("input"))?.focus()), { defer: true }));
    return (
        <aside ref={own} class={styles.library} classList={{ [styles.librarySheet]: phone() }} aria-label={say("paperui", "home.gallery")}>
            <div class={styles.libraryHeader}>
                <Show when={props.node.onBack !== null}>
                    <PaperButton
                        ref={(own: HTMLButtonElement) => (back = own)}
                        size="small"
                        variant="text"
                        icon
                        onClick={() => view.tell(props.node.onBack, null)}
                        aria-label={say("paperui", "home.back")}
                    >
                        arrow_back
                    </PaperButton>
                </Show>
                <div class={styles.libraryTitle}>
                    <PaperText preset="heading">{props.node.title}</PaperText>
                    <PaperText preset="hint">{props.node.hint}</PaperText>
                </div>
                {/* A sheet has a button of its own to close it */}
                <Show when={!phone()}>
                    <PaperButton ref={(own: HTMLButtonElement) => (isDone = own)} size="small" variant="primary" onClick={done}>
                        {say("paperui", "home.done")}
                    </PaperButton>
                </Show>
            </div>
            <div ref={list} class={styles.libraryList}>
                <Children of={props.node.children} />
            </div>
        </aside>
    );
}

/** A preview is the widget as it would be, drawn as large as the card's width has room for. */
const PREVIEW_CELL = 88;
const PREVIEW_WIDTH = 252;

export function WidgetPreview(props: { node: Node }) {
    const { ground, press, add } = useContext(Around)!;
    const [size, most] = [() => sizeOf(props.node.size), () => sizeOf(props.node.most)];
    const cell = () => Math.min(PREVIEW_CELL, PREVIEW_WIDTH / most().w);
    const scale = () => cell() / ground().cell;
    const real = () => ({ width: size().w * ground().cell - ground().inset * 2, height: size().h * ground().cell - ground().inset * 2 });
    return (
        <div class={styles.previewStage}>
            {/* A piece of Home as large as its largest size, so sizes can be compared */}
            <div
                class={`${styles.previewPatch} ${styles.dots}`}
                style={{ ...px({ width: most().w * cell(), height: most().h * cell() }), "--home-cell": `${cell()}px` }}
            >
                <button
                    type="button"
                    class={styles.preview}
                    style={px({ width: real().width * scale(), height: real().height * scale() })}
                    disabled={props.node.disabled}
                    aria-label={props.node.label}
                    onPointerDown={(event) => !props.node.disabled && press(event, props.node)}
                    onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        add(props.node);
                    }}
                >
                    <div class={styles.previewScaled} style={{ ...px(real()), transform: `scale(${scale()})` }} aria-hidden="true">
                        <div class={styles.card}>
                            <Children of={props.node.children} />
                        </div>
                    </div>
                </button>
            </div>
        </div>
    );
}
