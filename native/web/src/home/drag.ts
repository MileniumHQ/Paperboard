// Carrying a widget across Home with a finger or the mouse: from the gallery, or from its tile. It follows the pointer,
// scrolls Home at its edges, turns a phone's page at its sides, and lands where it's let go if there's room.
import { haptic } from "@mileniumhq/paperui";
import { type Accessor, createMemo, createSignal, onCleanup } from "solid-js";
import { fits, type Ground, type Placement, type Room, type Size, sizeOf, snap, type Tile } from "./layout";
import type { Node } from "../tree";

/** A press that moves less than this isn't a drag. */
const SLIP = 4;
/** This near to an edge, Home scrolls by that much. */
const EDGE = 48;
const SCROLLS = 16;
/** On a phone, a widget of the gallery is picked up by holding it still this long. Moving sooner scrolls the gallery. */
const HOLD = 400;
const HOLD_SLIP = 8;
/** Held this near to a side, a phone's page turns after that long. */
const SIDE = 28;
const TURNS = 550;
/** From the gallery, a widget hangs from the pointer near its top. */
const HANGS = 0.3;

interface Point {
    x: number;
    y: number;
}

export interface Drag {
    /** A `PaperWidgetPreview` or a `PaperWidgetTile`. */
    node: Node;
    isNew: boolean;
    size: Size;
    /** Where it's held, in cells from its corner. */
    grab: Point;
    start: Point;
    pointer: Point;
    /** It moved, so it's no press anymore. */
    moves: boolean;
}

export interface DragOptions {
    phone: Accessor<boolean>;
    scroller: () => HTMLElement;
    grid: () => HTMLElement;
    ground: Accessor<Ground>;
    room: Accessor<Room>;
    tiles: Accessor<Tile[]>;
    /** Changes whenever Home scrolls under a pointer that may be still. */
    scrolled: Accessor<number>;
    page: Accessor<number>;
    turn: (page: number) => void;
    /** Pressed, not dragged. */
    press: (drag: Drag) => void;
    drop: (drag: Drag, place: Placement) => void;
    /** What was held in a phone's gallery was let go. */
    sheetDone: () => void;
}

export function createDrag(options: DragOptions) {
    const [drag, setDrag] = createSignal<Drag>();
    /** It's carried out of the gallery's sheet, which has to stay for the finger's sake. */
    const [conceals, setConceals] = createSignal(false);

    const target = createMemo(() => {
        const own = drag();
        options.scrolled();
        if (!own?.moves) return;
        const ground = options.ground();
        const box = options.grid().getBoundingClientRect();
        const at = (pointer: number, edge: number, grab: number) => (pointer - edge) / ground.scale - grab * ground.cell;
        const place = snap(ground, options.room(), at(own.pointer.x, box.left, own.grab.x), at(own.pointer.y, box.top, own.grab.y), own.size);
        if (!place) return;
        return { place, valid: fits(options.tiles(), place, own.isNew ? undefined : own.node.key, options.phone() ? ground.rows : undefined) };
    });

    let turning = 0;
    let turns: ReturnType<typeof setTimeout> | undefined;
    const turn = () => {
        const next = Math.min(options.ground().pages - 1, Math.max(0, options.page() + turning));
        if (next !== options.page()) {
            haptic("selection");
            options.turn(next);
        }
        turns = setTimeout(turn, TURNS);
    };

    const onMove = (event: PointerEvent) => {
        const own = drag();
        if (!own) return;
        const pointer = { x: event.clientX, y: event.clientY };
        const moves = own.moves || Math.hypot(pointer.x - own.start.x, pointer.y - own.start.y) > SLIP;
        if (moves && !own.moves) haptic("lift");
        setDrag({ ...own, pointer, moves });
        if (!moves) return;
        const scroller = options.scroller();
        const box = scroller.getBoundingClientRect();
        if (pointer.y > box.bottom - EDGE) scroller.scrollTop += SCROLLS;
        else if (pointer.y < box.top + EDGE) scroller.scrollTop -= SCROLLS;
        if (!options.phone()) return;
        const side = pointer.x < box.left + SIDE ? -1 : pointer.x > box.right - SIDE ? 1 : 0;
        if (side === turning) return;
        turning = side;
        clearTimeout(turns);
        if (side) turns = setTimeout(turn, TURNS);
    };
    const onUp = () => {
        const [own, at] = [drag(), target()];
        end();
        if (!own) return;
        if (!own.moves) return options.press(own);
        if (!at?.valid) return haptic("warning");
        haptic("land");
        options.drop(own, at.place);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && end();
    /** A finger that stays asks for the page's menu. */
    const noMenu = (event: Event) => event.preventDefault();
    const listeners = new Map<string, (event: any) => unknown>([
        ["pointermove", onMove],
        ["pointerup", onUp],
        ["pointercancel", () => end()],
        ["keydown", onKey],
        ["blur", () => end()],
        ["contextmenu", noMenu],
    ]);
    let captured: { by: Element; pointer: number } | undefined;

    function begin(by: Element, pointer: number, own: Drag) {
        end();
        captured = { by, pointer };
        by.setPointerCapture(pointer);
        setDrag(own);
        for (const [name, listener] of listeners) window.addEventListener(name, listener);
    }

    function end() {
        for (const [name, listener] of listeners) window.removeEventListener(name, listener);
        if (captured?.by.hasPointerCapture(captured.pointer)) captured.by.releasePointerCapture(captured.pointer);
        captured = undefined;
        clearTimeout(turns);
        turning = 0;
        setDrag();
        if (!conceals()) return;
        setConceals(false);
        options.sheetDone();
    }

    const at = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });
    const fromGallery = (node: Node) => ({ node, isNew: true, size: sizeOf(node.size), grab: { x: sizeOf(node.size).w / 2, y: HANGS } });

    /** Pressed on a widget that can be dragged. */
    function press(event: PointerEvent, node: Node, grab?: Point) {
        if (event.button !== 0) return;
        event.preventDefault();
        const own = grab ? { node, isNew: false, size: sizeOf(node.size), grab } : fromGallery(node);
        begin(event.currentTarget as Element, event.pointerId, { ...own, start: at(event), pointer: at(event), moves: false });
    }

    let stopHold: (() => void) | undefined;
    /** Pressed on a widget of a phone's gallery. */
    function hold(event: PointerEvent, node: Node) {
        if (event.button !== 0) return;
        event.preventDefault();
        stopHold?.();
        const [by, id, start] = [event.currentTarget as Element, event.pointerId, at(event)];
        let pointer = start;
        const own = new AbortController();
        const timer = setTimeout(() => {
            stopHold?.();
            haptic("lift");
            setConceals(true);
            begin(by, id, { ...fromGallery(node), start, pointer, moves: true });
        }, HOLD);
        stopHold = () => {
            clearTimeout(timer);
            own.abort();
            stopHold = undefined;
        };
        const listen = <K extends "pointermove" | "pointerup" | "pointercancel">(name: K, heard: (event: PointerEvent) => void) =>
            window.addEventListener(name, (event) => event.pointerId === id && heard(event), { signal: own.signal });
        listen("pointermove", (event) => {
            pointer = at(event);
            if (Math.hypot(pointer.x - start.x, pointer.y - start.y) > HOLD_SLIP) stopHold?.();
        });
        listen("pointerup", () => {
            stopHold?.();
            options.press({ ...fromGallery(node), start, pointer, moves: false });
        });
        listen("pointercancel", () => stopHold?.());
        window.addEventListener("contextmenu", noMenu, { signal: own.signal });
    }

    /** Ends whatever is going on. */
    const stop = () => {
        stopHold?.();
        end();
    };
    onCleanup(stop);
    return { drag, target, conceals, press, hold, stop };
}
