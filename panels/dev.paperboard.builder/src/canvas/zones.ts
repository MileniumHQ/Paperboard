// Where a drag over the page lands, and how that place is drawn. The places
// themselves come from lib/document.ts (dropTargets); this measures how far
// each one is from the pointer, from the boxes the nodes were drawn in, and
// works out the marker that shows the nearest.
import type { PageDocument, PageNode } from "../lib/contract";
import { axisOf, dropTargets, pathTo, type DropKind, type DropTarget } from "../lib/document";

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

/** How far in from a container's edge the pointer must be to be in it, in CSS pixels; on the edge it is still beside it. */
const EDGE = 6;

/** Whether `point` is in `box`, past its edge. */
const within = (box: Rect, point: Point) =>
    point.x >= box.x + EDGE && point.x <= box.x + box.width - EDGE && point.y >= box.y + EDGE && point.y <= box.y + box.height - EDGE;

/**
 * How far `point` is from dropping `kind` around a node drawn at `rect`: from
 * the side it lands on (above, below, left or right). A side that lands in
 * the node's own container (above or below in a column, left or right in a
 * row) is a line across that whole container, so `lane`, the container's
 * box, gives its span: below a short button is still below it anywhere
 * across the page. Sides that lie on one line go to the one whose middle is
 * nearer.
 */
export function distanceTo(kind: Exclude<DropKind, "inside">, rect: Rect, point: Point, lane: Rect = rect): number {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    const horizontal = kind === "before" || kind === "after";
    // the side as a segment: a fixed coordinate across, and a span along
    const across = kind === "before" ? rect.y : kind === "after" ? bottom : kind === "left" ? rect.x : right;
    const [from, to] = horizontal ? [lane.x, lane.x + lane.width] : [lane.y, lane.y + lane.height];
    const at = horizontal ? point.x : point.y;
    const off = horizontal ? point.y - across : point.x - across;
    const along = Math.max(from - at, 0, at - to);
    const fromMiddle = Math.abs(at - (from + to) / 2);
    return Math.hypot(off, along) + fromMiddle / 100;
}

/** Whether a drop of `kind` lands in its node's own container (beside it along the container's axis), rather than pairing up with it. */
const alongParent = (kind: DropKind, parent: PageNode) => (kind === "before" || kind === "after") === (axisOf(parent) === "column");

/**
 * Where a drop at `point` lands, or undefined when nowhere. It lands in the
 * innermost container the pointer is in (the page takes every point; a
 * container's edge, EDGE wide, still counts as outside it): inside it when
 * it is empty, or else at the nearest place dropTargets offers around its
 * own nodes. So over a row inside a card, a drop goes in the row and never
 * above it or on the card's other nodes, however near their edges are; to
 * go above the row, point above it. With `dragging`, a node already on the
 * page, nothing in its own subtree is offered.
 */
export function nearestTarget(doc: PageDocument, rects: ReadonlyMap<string, Rect>, point: Point, dragging?: string): DropTarget | undefined {
    let container = doc.root;
    for (;;) {
        const inner = container.children?.find((child) => {
            const rect = rects.get(child.id);
            return child.children !== undefined && child.id !== dragging && rect !== undefined && within(rect, point);
        });
        if (!inner) break;
        container = inner;
    }
    const containerRect = rects.get(container.id);
    if (container.children?.length === 0) return dropTargets(doc, container.id, dragging).find((target) => target.kind === "inside");
    let nearest: { target: DropTarget; distance: number } | undefined;
    for (const node of container.children ?? []) {
        const rect = rects.get(node.id);
        if (!rect) continue;
        for (const target of dropTargets(doc, node.id, dragging)) {
            if (target.kind === "inside") continue;
            const lane = containerRect && alongParent(target.kind, container) ? containerRect : rect;
            const distance = distanceTo(target.kind, rect, point, lane);
            if (distance < (nearest?.distance ?? Infinity)) nearest = { target, distance };
        }
    }
    return nearest?.target;
}

/**
 * How a place is shown. A slot is a bar where the node will go: across (a
 * horizontal bar, `width` long at `x`, centered on `y`) or along (a vertical
 * one, `height` long at `y`, centered on `x`). Beside a node in its own
 * container the bar sits in the gap between it and its neighbor and spans
 * both; beside a node it pairs up with (a new row or column) the bar runs
 * along that node's side, and `partner` is that node's box, drawn too, so it
 * reads as "next to this one". With no neighbor it sits on the node's edge
 * and spans the widest of its siblings, the line the container's nodes
 * stand on. Inside an empty container it is that box.
 */
export type Marker = { kind: "across" | "along"; x: number; y: number; length: number; partner?: Rect } | { kind: "inside"; box: Rect };

export function markerOf(doc: PageDocument, rects: ReadonlyMap<string, Rect>, target: DropTarget): Marker | undefined {
    const rect = rects.get(target.of);
    if (!rect) return undefined;
    if (target.kind === "inside") return { kind: "inside", box: rect };
    const path = pathTo(doc, target.of);
    const parent = path?.at(-2);
    if (!parent) return undefined;
    const horizontal = target.kind === "before" || target.kind === "after";
    const first = target.kind === "before" || target.kind === "left";
    // the edge it lands on, and the span across it, as [start, end] on each axis
    const edge = (box: Rect, start: boolean) => (horizontal ? (start ? box.y : box.y + box.height) : start ? box.x : box.x + box.width);
    const span = (box: Rect): [number, number] => (horizontal ? [box.x, box.x + box.width] : [box.y, box.y + box.height]);
    const make = (at: number, [from, to]: [number, number], partner?: Rect): Marker =>
        horizontal ? { kind: "across", x: from, y: at, length: to - from, partner } : { kind: "along", x: at, y: from, length: to - from, partner };

    if (!alongParent(target.kind, parent)) return make(edge(rect, first), span(rect), rect);
    // in its own container: between it and the neighbor on that side, when they face each other
    const siblings = parent.children!;
    const neighborId = siblings[siblings.findIndex((child) => child.id === target.of) + (first ? -1 : 1)]?.id;
    const neighbor = neighborId === undefined ? undefined : rects.get(neighborId);
    const [from, to] = span(rect);
    if (neighbor) {
        const [nFrom, nTo] = span(neighbor);
        const facing = nFrom < to && nTo > from;
        if (facing) return make((edge(rect, first) + edge(neighbor, !first)) / 2, [Math.min(from, nFrom), Math.max(to, nTo)]);
    }
    const lane = siblings.reduce<[number, number]>(
        ([laneFrom, laneTo], child) => {
            const box = rects.get(child.id);
            if (!box) return [laneFrom, laneTo];
            const [childFrom, childTo] = span(box);
            return [Math.min(laneFrom, childFrom), Math.max(laneTo, childTo)];
        },
        [from, to],
    );
    return make(edge(rect, first), lane);
}
