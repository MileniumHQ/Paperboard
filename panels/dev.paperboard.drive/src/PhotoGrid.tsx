// Photos as squares, under the month they were taken in or another heading, or
// in one run. A timeline can hold tens of thousands: only the rows near the
// screen are drawn, and the rest hold their place with a shape of the same
// proportions.
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { cx, PaperIcon, PaperText } from "@mileniumhq/paperui";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { t } from "./lang";
import { baseOf } from "./lib/contract";
import type { PhotoHere, PhotosHere } from "./photos";
import styles from "./Photos.module.css";

/** how many rows are drawn, or not, together */
const ROWS = 6;
/** how wide a photo is about to be, on a phone and on anything wider, in CSS pixels */
const TILE = { narrow: 124, wide: 168 };
const NARROW = 560;
const MOST_COLUMNS = 16;

/** A date is the clock's where it was taken, kept as if that were UTC. */
export const takenText = (taken: number, options: Intl.DateTimeFormatOptions) => new Date(taken).toLocaleString(currentLanguage(), { ...options, timeZone: "UTC" });

interface Part {
    /** its first photo's place among them all */
    from: number;
    name: string | null;
    photos: readonly PhotoHere[];
}

/** What a run of photos is under: photos next to each other with the same key are under one heading. */
export interface Heading {
    key: string;
    name: () => string;
}
export const byMonth = (photo: PhotoHere): Heading => ({ key: new Date(photo.taken).toISOString().slice(0, -17), name: () => takenText(photo.taken, { month: "long", year: "numeric" }) });

export interface PhotoGridRef {
    focus(): void;
    /** moves by this many photos; the one it's on now */
    step(delta: number): PhotoHere | null;
    toTop(): void;
    /** goes to the last photo taken in a year */
    goToYear(year: number): void;
}

export interface PhotoGridProps {
    label: string;
    photos: readonly PhotoHere[];
    /** the heading each is under; without it they're one run */
    heading?: (photo: PhotoHere) => Heading;
    tiles: PhotosHere["tiles"];
    selected: ReadonlySet<string>;
    /** a press chooses a photo instead of opening it */
    selecting: boolean;
    onSelect: (selected: ReadonlySet<string>) => void;
    onOpen: (photo: PhotoHere) => void;
    onDelete: () => void;
    onMenu: (e: MouseEvent, photo: PhotoHere) => void;
    ref: (grid: PhotoGridRef) => void;
}

export default function PhotoGrid(props: PhotoGridProps) {
    let scroller!: HTMLDivElement;
    const [columns, setColumns] = createSignal(4);
    const parts = createMemo((): Part[] => {
        const heading = props.heading;
        if (!heading) return props.photos.length === 0 ? [] : [{ from: 0, name: null, photos: props.photos }];
        const found: { key: string; name: string; from: number; photos: PhotoHere[] }[] = [];
        props.photos.forEach((photo, i) => {
            const { key, name } = heading(photo);
            if (found.at(-1)?.key !== key) found.push({ key, name: name(), from: i, photos: [] });
            found.at(-1)!.photos.push(photo);
        });
        return found;
    });
    const blocksOf = (photos: readonly PhotoHere[]) => {
        const size = columns() * ROWS;
        return Array.from({ length: Math.ceil(photos.length / size) }, (_, i) => photos.slice(i * size, (i + 1) * size));
    };

    // what the arrows are on: it stays with its photo as others come and go
    const [cursor, setCursor] = createSignal<string | null>(null);
    const index = createMemo(() => new Map(props.photos.map(({ key }, i) => [key, i])));
    const at = () => index().get(cursor() ?? "") ?? -1;
    /** where a range chosen with Shift begins */
    let anchor: string | null = null;

    // ---------------------------------------------------------------- what's near the screen
    const near = new Map<Element, (is: boolean) => void>();
    let observer: IntersectionObserver | undefined;
    const watchNear = (el: Element, heard: (is: boolean) => void) => {
        near.set(el, heard);
        observer?.observe(el);
        onCleanup(() => {
            near.delete(el);
            observer?.unobserve(el);
        });
    };
    onMount(() => {
        observer = new IntersectionObserver((entries) => entries.forEach(({ target, isIntersecting }) => near.get(target)?.(isIntersecting)), { root: scroller, rootMargin: "75% 0px" });
        for (const el of near.keys()) observer.observe(el);
        const resized = new ResizeObserver(([entry]) => {
            const width = entry!.contentRect.width;
            // a view that isn't shown has no width, and keeps its columns
            if (width > 0) setColumns(Math.min(MOST_COLUMNS, Math.max(3, Math.round(width / (width < NARROW ? TILE.narrow : TILE.wide)))));
        });
        resized.observe(scroller);
        onCleanup(() => {
            observer?.disconnect();
            resized.disconnect();
        });
    });

    /** Brings a photo onto the screen: its rows first, which are drawn once they're near. */
    const reveal = (key: string) => {
        const tile = () => scroller.querySelector(`[data-photo="${CSS.escape(key)}"]`);
        if (!tile()) {
            const i = index().get(key);
            const part = parts().findLast(({ from }) => from <= (i ?? -1));
            if (i === undefined || !part) return;
            scroller.querySelector(`[data-from="${part.from + Math.floor((i - part.from) / (columns() * ROWS)) * columns() * ROWS}"]`)?.scrollIntoView({ block: "nearest" });
        }
        requestAnimationFrame(() => tile()?.scrollIntoView({ block: "nearest" }));
    };
    const go = (to: number) => {
        const photo = props.photos[Math.min(props.photos.length - 1, Math.max(0, to))];
        if (!photo) return null;
        setCursor(photo.key);
        reveal(photo.key);
        return photo;
    };
    props.ref({
        focus: () => scroller.focus({ preventScroll: true }),
        step: (delta) => go(at() + delta),
        toTop: () => scroller.scrollTo({ top: 0 }),
        goToYear: (year) => {
            const part = parts().find(({ photos }) => new Date(photos[0]!.taken).getUTCFullYear() === year);
            if (part) scroller.querySelector(`[data-part="${part.from}"]`)?.scrollIntoView({ block: "start" });
        },
    });

    // ---------------------------------------------------------------- choosing
    const toggle = (key: string) => {
        const next = new Set(props.selected);
        if (!next.delete(key)) next.add(key);
        anchor = key;
        props.onSelect(next);
    };
    const range = (to: string) => {
        const [a, b] = [index().get(anchor ?? "") ?? index().get(to)!, index().get(to)!];
        props.onSelect(new Set([...props.selected, ...props.photos.slice(Math.min(a, b), Math.max(a, b) + 1).map(({ key }) => key)]));
    };
    const photoAt = (e: Event) => {
        const key = e.target instanceof Element ? e.target.closest("[data-photo]")?.getAttribute("data-photo") : null;
        return key == null ? null : (props.photos[index().get(key) ?? -1] ?? null);
    };
    const onClick = (e: MouseEvent) => {
        const photo = photoAt(e);
        if (!photo) return;
        setCursor(photo.key);
        // a finger sees no check until photos are being chosen: its tap there opens the photo
        const finger = e instanceof PointerEvent && e.pointerType === "touch";
        const onCheck = !finger && e.target instanceof Element && e.target.closest("[data-check]") !== null;
        if (e.shiftKey) range(photo.key);
        else if (onCheck || props.selecting || e.metaKey || e.ctrlKey) toggle(photo.key);
        else {
            anchor = photo.key;
            props.onOpen(photo);
        }
    };
    const onKeyDown = (e: KeyboardEvent) => {
        const all = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a";
        const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns(), ArrowDown: columns(), Home: -Infinity, End: Infinity }[e.key];
        const on = props.photos[at()];
        if (all) props.onSelect(new Set(props.photos.map(({ key }) => key)));
        else if (step !== undefined && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (e.shiftKey) anchor ??= cursor();
            const photo = go(at() === -1 ? 0 : at() + step);
            if (e.shiftKey && photo) range(photo.key);
            else anchor = photo?.key ?? null;
        } else if (e.key === "Enter" && on) props.onOpen(on);
        else if (e.key === " " && on) (props.selecting ? toggle(on.key) : props.onOpen(on));
        else if (e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) props.onDelete();
        else return;
        e.preventDefault();
    };

    return (
        <div
            ref={scroller}
            class={styles.scroller}
            classList={{ [styles.selecting]: props.selecting }}
            role="listbox"
            aria-label={props.label}
            aria-multiselectable="true"
            aria-activedescendant={at() === -1 ? undefined : `photo-${at()}`}
            tabIndex={0}
            onClick={onClick}
            onKeyDown={onKeyDown}
            onContextMenu={(e) => {
                const photo = photoAt(e);
                if (!photo) return;
                e.preventDefault();
                setCursor(photo.key);
                props.onMenu(e, photo);
            }}
        >
            <Index each={parts()}>
                {(part) => (
                    <section class={styles.part} role="group" aria-label={part().name ?? props.label} data-part={part().from}>
                        <Show when={part().name}>
                            {(name) => (
                                <PaperText preset="label" class={styles.partName}>
                                    {name()}
                                </PaperText>
                            )}
                        </Show>
                        <Index each={blocksOf(part().photos)}>
                            {(block, i) => (
                                <Block near={watchNear} photos={block()} columns={columns()} from={part().from + i * columns() * ROWS}>
                                    {(photo) => <Tile photo={photo} id={`photo-${index().get(photo.key)}`} tiles={props.tiles} selected={props.selected.has(photo.key)} current={cursor() === photo.key} />}
                                </Block>
                            )}
                        </Index>
                    </section>
                )}
            </Index>
        </div>
    );
}

/** A few rows: drawn while they're near the screen. */
function Block(props: { near: (el: Element, heard: (is: boolean) => void) => void; photos: readonly PhotoHere[]; columns: number; from: number; children: (photo: PhotoHere) => JSX.Element }) {
    let el!: HTMLDivElement;
    const [near, setNear] = createSignal(false);
    onMount(() => props.near(el, setNear));
    return (
        <div ref={el} data-from={props.from}>
            <Show
                when={near()}
                // as high as its rows, whatever the width: each photo is a square
                fallback={<svg class={styles.rest} viewBox={`0 0 ${props.columns} ${Math.ceil(props.photos.length / props.columns)}`} aria-hidden="true" />}
            >
                <div class={styles.grid} data-columns={props.columns}>
                    <For each={props.photos}>{props.children}</For>
                </div>
            </Show>
        </div>
    );
}

function Tile(props: { photo: PhotoHere; id: string; tiles: PhotosHere["tiles"]; selected: boolean; current: boolean }) {
    const [src, setSrc] = createSignal<string | null>(null);
    const [failed, setFailed] = createSignal(false);
    const [drawn, setDrawn] = createSignal(false);
    createEffect(
        on(
            () => `${props.photo.modified}|${props.photo.size}`,
            () => {
                const gone = new AbortController();
                onCleanup(() => gone.abort());
                props.tiles.get(props.photo, gone.signal).then(
                    (url) => {
                        if (gone.signal.aborted) return;
                        setFailed(false);
                        setSrc(url);
                    },
                    (err: unknown) => {
                        if (gone.signal.aborted) return;
                        // quiet: its square says it can't be drawn; opening it says why
                        console.debug(`[drive] “${props.photo.path}” couldn't be drawn:`, err);
                        setFailed(true);
                    },
                );
            },
        ),
    );
    return (
        <div
            id={props.id}
            class={cx(styles.tile, props.selected && styles.selected, props.current && styles.current)}
            role="option"
            aria-selected={props.selected}
            aria-label={t("photos.tile", { name: baseOf(props.photo.path), date: takenText(props.photo.taken, { dateStyle: "long" }) })}
            data-photo={props.photo.key}
        >
            <div class={styles.picture}>
                <Show when={src()} fallback={<Show when={failed()}><PaperIcon class={styles.broken}>broken_image</PaperIcon></Show>}>
                    {(url) => <img src={url()} alt="" draggable={false} decoding="async" classList={{ [styles.drawn]: drawn() }} onLoad={() => setDrawn(true)} />}
                </Show>
            </div>
            <span class={styles.check} data-check aria-hidden="true">
                <PaperIcon>{props.selected ? "check_circle" : "radio_button_unchecked"}</PaperIcon>
            </span>
        </div>
    );
}
