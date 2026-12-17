// Where a drag over the page lands, and how that place is drawn. What a
// drop can do comes from lib/document.ts (dropTargets); this lays those
// places out from the boxes the nodes were drawn in, finds the one nearest
// the pointer, and the marker that shows it.
import type { PageDocument, PageNode } from "../lib/contract";
import { axisOf, dropTargets, type DropKind, type DropTarget } from "../lib/document";

export interface Point {
    x: number;
    y: number;
}

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** How far in from a container's edge the pointer must be to be in it, in CSS pixels, up to a quarter of its size; on the edge it is still beside it. */
const EDGE = 16;
/** How near a node's side, as a share of its size, the pointer must be to pair up with it there rather than go above or below it. */
const SIDE = 0.25;
/** How much nearer another place must be than the one shown before the marker moves there, in CSS pixels, so it doesn't flicker between two. */
const STICK = 8;

/** How far in from each side of a container's box the pointer must be to be in it. */
interface Insets {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/**
 * How a place is shown. A slot is a bar where the node will go: across (a
 * horizontal bar, `length` long from `x`, centered on `y`) or along (a
 * vertical one, `length` long from `y`, centered on `x`). Between two nodes
 * that follow each other the bar sits in the gap and spans the line they
 * stand on; beside a node it pairs up with (a new row or column) the bar
 * runs along that node's side, and `partner` is that node's box, drawn too,
 * so it reads as "next to this one". Inside an empty container it is that
 * box.
 */
export type Marker = { kind: "across" | "along"; x: number; y: number; length: number; partner?: Rect } | { kind: "inside"; box: Rect };

/** Where a drop lands, and how that is shown. */
export interface Landing {
    target: DropTarget;
    marker: Marker;
}

const sameRect = (a: Rect | undefined, b: Rect | undefined) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

/** Whether two markers are drawn the same. */
export function sameMarker(a: Marker, b: Marker): boolean {
    if (a.kind === "inside") return b.kind === "inside" && sameRect(a.box, b.box);
    if (b.kind === "inside") return false;
    return a.kind === b.kind && a.x === b.x && a.y === b.y && a.length === b.length && sameRect(a.partner, b.partner);
}

/** Whether two landings go to one place and are drawn the same. */
export const sameLanding = (a: Landing | undefined, b: Landing | undefined) =>
    a === b || (!!a && !!b && a.target.kind === b.target.kind && a.target.of === b.target.of && sameMarker(a.marker, b.marker));

/** A place a drop can land: what it does, how it is shown, and the line it is measured from. */
interface Slot extends Landing {
    /** whether it pairs up with the node it is beside, in a new row or column */
    pairs: boolean;
    /** the side it is measured from: a fixed coordinate across, and a span along it */
    horizontal: boolean;
    across: number;
    span: [number, number];
}

/**
 * How far `point` is from a side: a segment `horizontal` or not, at
 * `across`, spanning `span`. Sides that lie on one line go to the one whose
 * middle is nearer.
 */
export function distanceTo(horizontal: boolean, across: number, span: [number, number], point: Point): number {
    const at = horizontal ? point.x : point.y;
    const off = horizontal ? point.y - across : point.x - across;
    const along = Math.max(span[0] - at, 0, at - span[1]);
    return Math.hypot(off, along) + Math.abs(at - (span[0] + span[1]) / 2) / 100;
}

/** Two insets across `size`, shrunk alike to half of it at most, so however deep the nesting, half a container is still in it. */
const halfAtMost = (a: number, b: number, size: number): [number, number] => (a + b > size / 2 ? [(a * size) / 2 / (a + b), (b * size) / 2 / (a + b)] : [a, b]);

/** Whether `point` is in `rect`, its edges included. */
const within = (rect: Rect, point: Point) => point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;

/** Whether two boxes share a line across, as nodes side by side in a row do. */
const sameLine = (a: Rect, b: Rect) => a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The places a drop can land among `container`'s nodes, from where they
 * are drawn, not only from what the document says: a row narrower than a
 * phone stacks, and a row of buttons wraps, so its slots follow the lines
 * its nodes stand on. Along the container's own axis a slot is where the
 * drop joins it; across, it pairs up with a node (left of a node in a
 * column, above one in a row), but not in a row drawn stacked, where above
 * and below already join it.
 */
function slotsIn(doc: PageDocument, container: PageNode, rects: ReadonlyMap<string, Rect>, dragging?: string): Slot[] {
    const box = rects.get(container.id);
    const drawn = (container.children ?? []).flatMap((node) => {
        const rect = rects.get(node.id);
        return rect ? [{ node, rect }] : [];
    });
    if (!box) return [];
    const row = axisOf(container) === "row";
    // drawn as a row when any two nodes that follow each other stand side by side
    const flowsAcross = drawn.length > 1 ? drawn.some((item, index) => index > 0 && sameLine(drawn[index - 1].rect, item.rect)) : row;
    const slots: Slot[] = [];
    const add = (slot: Slot) => {
        // either side of one gap is one place: the first offered keeps it
        if (!slots.some((other) => sameMarker(other.marker, slot.marker))) slots.push(slot);
    };
    drawn.forEach(({ node, rect }, index) => {
        const offered = new Set(dropTargets(doc, node.id, dragging).map((target) => target.kind));
        const [start, end] = row ? (["left", "right"] as const) : (["before", "after"] as const);
        const prev = drawn[index - 1]?.rect;
        const next = drawn[index + 1]?.rect;
        if (flowsAcross) {
            // a bar between the nodes beside it in its line, as tall as that line
            const line = drawn.filter((other) => sameLine(other.rect, rect));
            const top = Math.min(...line.map((other) => other.rect.y));
            const bottom = Math.max(...line.map((other) => other.rect.y + other.rect.height));
            const bar = (kind: DropKind, x: number) =>
                offered.has(kind) && add({ target: { kind, of: node.id }, marker: { kind: "along", x, y: top, length: bottom - top }, pairs: false, horizontal: false, across: x, span: [top, bottom] });
            bar(start, prev && sameLine(prev, rect) ? (prev.x + prev.width + rect.x) / 2 : rect.x);
            bar(end, next && sameLine(next, rect) ? (rect.x + rect.width + next.x) / 2 : rect.x + rect.width);
        } else {
            // a bar across the container between the nodes above and below, measured across all of it
            const left = Math.min(...drawn.map((other) => other.rect.x));
            const right = Math.max(...drawn.map((other) => other.rect.x + other.rect.width));
            const bar = (kind: DropKind, y: number) =>
                offered.has(kind) &&
                add({ target: { kind, of: node.id }, marker: { kind: "across", x: left, y, length: right - left }, pairs: false, horizontal: true, across: y, span: [box.x, box.x + box.width] });
            bar(start, prev ? (prev.y + prev.height + rect.y) / 2 : rect.y);
            bar(end, next ? (rect.y + rect.height + next.y) / 2 : rect.y + rect.height);
        }
        // pairing up with it, along its own side; a stacked row has none
        if (row && !flowsAcross) return;
        const pairs = row ? (["before", "after"] as const) : (["left", "right"] as const);
        for (const kind of pairs) {
            if (!offered.has(kind)) continue;
            const first = kind === "before" || kind === "left";
            const horizontal = kind === "before" || kind === "after";
            const across = horizontal ? (first ? rect.y : rect.y + rect.height) : first ? rect.x : rect.x + rect.width;
            const span: [number, number] = horizontal ? [rect.x, rect.x + rect.width] : [rect.y, rect.y + rect.height];
            const marker: Marker = horizontal
                ? { kind: "across", x: rect.x, y: across, length: rect.width, partner: rect }
                : { kind: "along", x: across, y: rect.y, length: rect.height, partner: rect };
            add({ target: { kind, of: node.id }, marker, pairs: true, horizontal, across, span });
        }
    });
    return slots;
}

/**
 * Where a drop at `point` lands, and how it is shown, or undefined when
 * nowhere. It lands in the innermost container the pointer is in (the page
 * takes every point): inside it when it is empty, or else at the nearest of
 * its slots. A container's edge, EDGE wide (a quarter of a small one),
 * still counts as outside it, and one drawn flush with the container it is
 * in starts a further edge in, so between a card and a row that fills it
 * there is still a band that is the card's (above the row, in the card).
 * So over a row inside a card, a drop goes in the row and never above it or
 * on the card's other nodes, however near their edges are. Over a node, it
 * pairs up with it only in the SIDE of it nearest the side it pairs on, so
 * beside a wide node is a broad strip, not its last few pixels. `current`,
 * the place shown now, stays until another is STICK nearer. With
 * `dragging`, a node already on the page, nothing in its own subtree is
 * offered, and over where it is now it lands nowhere: let go there, it
 * stays.
 */
export function landingAt(doc: PageDocument, rects: ReadonlyMap<string, Rect>, point: Point, dragging?: string, current?: DropTarget): Landing | undefined {
    const home = dragging === undefined ? undefined : rects.get(dragging);
    if (home && within(home, point)) return undefined;
    let container = doc.root;
    let insets: Insets = { left: 0, top: 0, right: 0, bottom: 0 };
    for (;;) {
        const outer = rects.get(container.id);
        let entered: { node: PageNode; insets: Insets } | undefined;
        for (const child of container.children ?? []) {
            const rect = rects.get(child.id);
            if (child.children === undefined || child.id === dragging || !rect) continue;
            // what holds only the node carried has no place in it but where it already is: the drop goes beside it instead
            if (child.children.length > 0 && child.children.every((inner) => inner.id === dragging)) continue;
            // a side flush with the container's goes further in than the container's own
            const across = Math.min(EDGE, rect.width / 4);
            const down = Math.min(EDGE, rect.height / 4);
            const flush = (gap: number, inset: number, edge: number) => (outer && Math.abs(gap) < 1 ? inset + edge : edge);
            const [left, right] = halfAtMost(
                flush(rect.x - (outer?.x ?? 0), insets.left, across),
                flush((outer ? outer.x + outer.width : 0) - (rect.x + rect.width), insets.right, across),
                rect.width,
            );
            const [top, bottom] = halfAtMost(
                flush(rect.y - (outer?.y ?? 0), insets.top, down),
                flush((outer ? outer.y + outer.height : 0) - (rect.y + rect.height), insets.bottom, down),
                rect.height,
            );
            const inner: Insets = { left, top, right, bottom };
            const inside =
                point.x >= rect.x + inner.left && point.x <= rect.x + rect.width - inner.right && point.y >= rect.y + inner.top && point.y <= rect.y + rect.height - inner.bottom;
            if (inside) {
                entered = { node: child, insets: inner };
                break;
            }
        }
        if (!entered) break;
        container = entered.node;
        insets = entered.insets;
    }
    if (container.children?.length === 0) {
        const box = rects.get(container.id);
        const target = dropTargets(doc, container.id, dragging).find((target) => target.kind === "inside");
        return box && target ? { target, marker: { kind: "inside", box } } : undefined;
    }
    let slots = slotsIn(doc, container, rects, dragging);
    // over a node, it pairs up with it only near the side it pairs on, and nearer that side than the others: anywhere else it goes above or below
    const under = container.children?.find((child) => {
        const rect = rects.get(child.id);
        return child.id !== dragging && rect !== undefined && within(rect, point);
    });
    const rect = under && rects.get(under.id);
    if (under && rect) {
        const own = slots.filter((slot) => slot.pairs && slot.target.of === under.id);
        const toSides = Math.min(point.x - rect.x, rect.x + rect.width - point.x) / rect.width;
        const toEnds = Math.min(point.y - rect.y, rect.y + rect.height - point.y) / rect.height;
        const [near, other] = own[0]?.horizontal ? [toEnds, toSides] : [toSides, toEnds];
        slots = own.length > 0 && near < SIDE && near < other ? own : slots.filter((slot) => !own.includes(slot));
    }
    let nearest: { slot: Slot; distance: number } | undefined;
    for (const slot of slots) {
        const distance = distanceTo(slot.horizontal, slot.across, slot.span, point);
        if (distance < (nearest?.distance ?? Infinity)) nearest = { slot, distance };
    }
    // the place shown keeps the marker until another is clearly nearer
    const kept = current && slots.find((slot) => slot.target.kind === current.kind && slot.target.of === current.of);
    if (kept && nearest && distanceTo(kept.horizontal, kept.across, kept.span, point) - STICK <= nearest.distance) return { target: kept.target, marker: kept.marker };
    return nearest && { target: nearest.slot.target, marker: nearest.slot.marker };
}
