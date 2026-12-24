// Photos as squares, under the month they were taken in or another heading. There can be tens of thousands:
// only the rows near the screen are drawn, and the others hold their place with a shape of their size.
import { PaperContextMenu, PaperContextMenuItem, PaperIcon, useContextMenuState } from "@mileniumhq/paperui";
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { Entry } from "./listing";
import { clockOf, say } from "./words";

/** How many rows are drawn, or not, together. */
const ROWS = 6;
/** About how wide a photo is, on a phone and on anything wider. */
const NARROW = 560;
const TILE = { narrow: 124, wide: 168 };
const [LEAST, MOST] = [3, 16];

/** The last one first. Those of one moment and size are together, and the tagged ones last of them. */
export function inOrder(photos: Entry[]): Entry[] {
    return photos.toSorted((a, b) => (b.when ?? 0) - (a.when ?? 0) || (a.size ?? 0) - (b.size ?? 0) || a.tagged - b.tagged || (a.path < b.path ? -1 : 1));
}

interface Part {
    /** The place of its first. */
    from: number;
    name: string;
    year: number;
    photos: Entry[];
}

export interface PhotosRef {
    focus(): void;
    /** Goes this many further, and gives the one that's there. */
    step(by: number): Entry | undefined;
}

/** They're in order already. */
export function Photos(props: {
    ref: (own: PhotosRef) => void;
    label: string;
    photos: Entry[];
    headings: "month" | "moment" | "nothing";
    /** A press chooses one. */
    choosing: boolean;
    chosen: string[];
    onChoose: (paths: string[]) => void;
    onOpen: (photo: Entry) => void;
    onDelete: () => void;
    onMenu: (event: MouseEvent, photo: Entry) => void;
    small: (photo: Entry, gone: AbortSignal) => Promise<Blob | null>;
}) {
    let scroller!: HTMLDivElement;
    const [columns, setColumns] = createSignal(4);
    const years = useContextMenuState();
    const chosen = createMemo(() => new Set(props.chosen));

    const parts = createMemo(() => {
        const found: Part[] = [];
        let last: string | undefined;
        props.photos.forEach((photo, place) => {
            const when = photo.when ?? 0;
            const taken = new Date(when);
            const same = { month: `${taken.getUTCFullYear()} ${taken.getUTCMonth()}`, moment: `${when} ${photo.size}`, nothing: "" }[props.headings];
            if (same !== last) {
                const name = props.headings === "nothing" ? "" : clockOf(when, props.headings);
                found.push({ from: place, name, year: taken.getUTCFullYear(), photos: [] });
            }
            last = same;
            found.at(-1)!.photos.push(photo);
        });
        return found;
    });
    const firstOfYears = createMemo(() => parts().filter(({ year }, at, all) => year !== all[at - 1]?.year));
    const blocksOf = (photos: Entry[]) => {
        const size = columns() * ROWS;
        return Array.from({ length: Math.ceil(photos.length / size) }, (_, at) => photos.slice(at * size, (at + 1) * size));
    };

    /** The one whose heading is at the top, which has the way to another year. */
    const [top, setTop] = createSignal(0);
    const onScroll = () => {
        const headings = [...scroller.children] as HTMLElement[];
        setTop(Math.max(headings.findLastIndex((own) => own.offsetTop - scroller.offsetTop <= scroller.scrollTop), 0));
    };

    // ---------- where the keys go on from ----------
    const [lead, setLead] = createSignal("");
    const places = createMemo(() => new Map(props.photos.map(({ path }, place) => [path, place])));
    /** The other end of what Shift chooses. */
    let anchor = "";
    /** Its rows come first, which are drawn once they're near. */
    const show = (place: number) => {
        const tile = () => scroller.querySelector(`#photo-${place}`);
        if (!tile()) {
            const { from } = parts().findLast(({ from }) => from <= place)!;
            const size = columns() * ROWS;
            scroller.querySelector(`[data-from="${place - ((place - from) % size)}"]`)?.scrollIntoView({ block: "nearest" });
        }
        requestAnimationFrame(() => tile()?.scrollIntoView({ block: "nearest" }));
    };
    const go = (place: number) => {
        const photo = props.photos[Math.min(Math.max(place, 0), props.photos.length - 1)];
        if (!photo) return;
        setLead(photo.path);
        show(places().get(photo.path)!);
        return photo;
    };
    /** The one above or below, which is the nearest one where a row is shorter. */
    const beside = (place: number, down: boolean) => {
        const at = parts().findLastIndex(({ from }) => from <= place);
        const { from, photos } = parts()[at];
        const column = (place - from) % columns();
        const inRow = ({ from, photos }: Part, first: number) => from + Math.min(first + column, photos.length - 1);
        const lastRow = (count: number) => Math.floor((count - 1) / columns()) * columns();
        const first = place - from - column;
        const next = parts()[at + (down ? 1 : -1)];
        if (down) return first < lastRow(photos.length) ? inRow(parts()[at], first + columns()) : next ? inRow(next, 0) : from + photos.length - 1;
        return first > 0 ? inRow(parts()[at], first - columns()) : next ? inRow(next, lastRow(next.photos.length)) : 0;
    };
    props.ref({
        focus: () => scroller.focus({ preventScroll: true }),
        step: (by) => go((places().get(lead()) ?? -1) + by),
    });

    // ---------- choosing ----------
    const flip = (path: string) => {
        anchor = path;
        props.onChoose(chosen().has(path) ? props.chosen.filter((own) => own !== path) : [...props.chosen, path]);
    };
    const chooseUpto = (path: string) => {
        const [from, to] = [places().get(anchor) ?? places().get(path)!, places().get(path)!];
        props.onChoose(props.photos.slice(Math.min(from, to), Math.max(from, to) + 1).map(({ path }) => path));
    };
    const photoAt = (event: Event) => {
        const tile = event.target instanceof Element && event.target.closest("[role=option]");
        return tile ? props.photos[Number(tile.id.slice("photo-".length))] : undefined;
    };
    const onClick = (event: MouseEvent) => {
        const photo = photoAt(event);
        if (!photo) return;
        setLead(photo.path);
        // A finger sees no check until some are being chosen
        const onCheck = (event as PointerEvent).pointerType !== "touch" && !!(event.target as Element).closest(".check");
        if (event.shiftKey) chooseUpto(photo.path);
        else if (onCheck || props.choosing || event.metaKey || event.ctrlKey) flip(photo.path);
        else {
            anchor = photo.path;
            props.onOpen(photo);
        }
    };
    const onKey = (event: KeyboardEvent) => {
        const main = event.metaKey || event.ctrlKey;
        const place = places().get(lead());
        const photo = place === undefined ? undefined : props.photos[place];
        const steps: Record<string, () => number> = {
            ArrowLeft: () => place! - 1,
            ArrowRight: () => place! + 1,
            ArrowUp: () => beside(place!, false),
            ArrowDown: () => beside(place!, true),
            Home: () => 0,
            End: () => props.photos.length - 1,
        };
        if (main && event.key.toLowerCase() === "a") props.onChoose(props.photos.map(({ path }) => path));
        else if (steps[event.key] && !main && !event.altKey) {
            const next = go(place === undefined ? 0 : steps[event.key]());
            if (event.shiftKey && next) chooseUpto(next.path);
            else anchor = next?.path ?? "";
        } else if (event.key === " " && photo && props.choosing) flip(photo.path);
        else if ((event.key === "Enter" || event.key === " ") && photo) props.onOpen(photo);
        else if ((event.key === "Delete" || (event.key === "Backspace" && event.metaKey)) && props.chosen.length) props.onDelete();
        else if (event.key === "Escape" && props.choosing) props.onChoose([]);
        else return;
        event.preventDefault();
    };

    // ---------- what's near the screen ----------
    const near = new Map<Element, (is: boolean) => void>();
    let observer: IntersectionObserver | undefined;
    const watch = (own: Element, heard: (is: boolean) => void) => {
        near.set(own, heard);
        observer?.observe(own);
        onCleanup(() => {
            near.delete(own);
            observer?.unobserve(own);
        });
    };
    onMount(() => {
        observer = new IntersectionObserver((all) => all.forEach(({ target, isIntersecting }) => near.get(target)?.(isIntersecting)), { root: scroller, rootMargin: "75% 0px" });
        for (const own of near.keys()) observer.observe(own);
        const sized = new ResizeObserver(([{ contentRect: { width } }]) => {
            // One that isn't shown has no width, and keeps its columns
            if (width) setColumns(Math.min(Math.max(Math.round(width / (width < NARROW ? TILE.narrow : TILE.wide)), LEAST), MOST));
        });
        sized.observe(scroller);
        onCleanup(() => {
            observer!.disconnect();
            sized.disconnect();
        });
    });

    return (
        <>
            <div
                ref={scroller}
                class="photos"
                classList={{ choosing: props.choosing }}
                style={{ "--columns": columns() }}
                role="listbox"
                aria-label={props.label}
                aria-multiselectable="true"
                aria-activedescendant={places().has(lead()) ? `photo-${places().get(lead())}` : undefined}
                tabIndex={0}
                onClick={onClick}
                onKeyDown={onKey}
                onScroll={onScroll}
                onContextMenu={(event) => {
                    const photo = photoAt(event);
                    if (!photo) return;
                    event.preventDefault();
                    setLead(photo.path);
                    props.onMenu(event, photo);
                }}
            >
                <Index each={parts()}>
                    {(part, at) => (
                        <section role="group" aria-label={part().name || props.label} data-part={part().from}>
                            <Show when={part().name}>
                                <header>
                                    <span>{part().name}</span>
                                    <Show when={at === top() && firstOfYears().length > 1}>
                                        <button type="button" aria-label={say("paperui", "files.years")} aria-haspopup="menu" onClick={(event) => years.openBelow(event.currentTarget, { align: "right" })}>
                                            {part().year}
                                            <PaperIcon symbol="arrow_drop_down" />
                                        </button>
                                    </Show>
                                </header>
                            </Show>
                            <Index each={blocksOf(part().photos)}>
                                {(block, nth) => (
                                    <Block near={watch} count={block().length} columns={columns()} from={part().from + nth * columns() * ROWS}>
                                        <For each={block()}>
                                            {(photo) => (
                                                <Tile photo={photo} place={places().get(photo.path)!} small={props.small} chosen={chosen().has(photo.path)} current={lead() === photo.path} />
                                            )}
                                        </For>
                                    </Block>
                                )}
                            </Index>
                        </section>
                    )}
                </Index>
            </div>
            <PaperContextMenu open={years.isOpen()} target={years.target()} placement={years.placement()} onClose={years.close}>
                <For each={firstOfYears()}>
                    {({ year, from }) => (
                        <PaperContextMenuItem onClick={() => scroller.querySelector(`[data-part="${from}"]`)?.scrollIntoView({ block: "start" })}>{String(year)}</PaperContextMenuItem>
                    )}
                </For>
            </PaperContextMenu>
        </>
    );
}

/** A few rows, drawn while they're near the screen. */
function Block(props: { near: (own: Element, heard: (is: boolean) => void) => void; count: number; columns: number; from: number; children: JSX.Element }) {
    let own!: HTMLDivElement;
    const [near, setNear] = createSignal(false);
    onMount(() => props.near(own, setNear));
    return (
        <div ref={own} data-from={props.from}>
            <Show when={near()} fallback={<svg viewBox={`0 0 ${props.columns} ${Math.ceil(props.count / props.columns)}`} aria-hidden="true" />}>
                <div class="rows">{props.children}</div>
            </Show>
        </div>
    );
}

function Tile(props: { photo: Entry; place: number; small: (photo: Entry, gone: AbortSignal) => Promise<Blob | null>; chosen: boolean; current: boolean }) {
    /** Empty once there turned out to be none. */
    const [src, setSrc] = createSignal<string>();
    const [drawn, setDrawn] = createSignal(false);
    createEffect(
        on(
            () => props.photo,
            (photo) => {
                const gone = new AbortController();
                let address = "";
                onCleanup(() => {
                    gone.abort();
                    URL.revokeObjectURL(address);
                });
                void props.small(photo, gone.signal).then((blob) => {
                    if (gone.signal.aborted) return;
                    if (blob) address = URL.createObjectURL(blob);
                    setSrc(address);
                });
            },
        ),
    );
    return (
        <div
            id={`photo-${props.place}`}
            classList={{ chosen: props.chosen, current: props.current }}
            role="option"
            aria-selected={props.chosen}
            aria-label={`${props.photo.name}, ${clockOf(props.photo.when ?? 0, "moment")}`}
        >
            <div>
                <Show when={src()} fallback={src() === "" && <PaperIcon symbol="broken_image" tint="text-faint" />}>
                    {(src) => <img src={src()} alt="" draggable={false} decoding="async" classList={{ drawn: drawn() }} onLoad={() => setDrawn(true)} />}
                </Show>
            </div>
            <span class="check" aria-hidden="true">
                <PaperIcon symbol={props.chosen ? "check_circle" : "radio_button_unchecked"} />
            </span>
        </div>
    );
}
