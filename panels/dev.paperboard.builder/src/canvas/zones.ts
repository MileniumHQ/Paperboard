// Which drop zones are near the pointer while something is dragged over the
// page. The places themselves come from lib/document.ts (dropTargets); this
// only measures how far each one is, from the boxes the nodes were drawn in.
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

export interface Zone {
    target: DropTarget;
    /** how far the pointer is from it */
    distance: number;
}

/** How many of the nearest zones are shown at once. */
export const SHOWN_ZONES = 4;

/**
 * How far `point` is from dropping `kind` around a node drawn at `rect`: from
 * the side it lands on (above, below, left or right), or for inside, 0 while
 * the pointer is in the empty container and out of reach otherwise. A side
 * that lands in the node's own container (above or below in a column, left
 * or right in a row) is a line across that whole container, so `lane`, the
 * container's box, gives its span: below a short button is still below it
 * anywhere across the page. Sides that lie on one line (a row and its first
 * child share a top) go to the one whose middle is nearer.
 */
export function distanceTo(kind: DropKind, rect: Rect, point: Point, lane: Rect = rect): number {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    if (kind === "inside") return point.x >= rect.x && point.x <= right && point.y >= rect.y && point.y <= bottom ? 0 : Infinity;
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

/**
 * The zones nearest `point`, nearest first, at most `count`: every place
 * dropTargets offers around each node drawn in `rects`. With `dragging`, a
 * node already on the page, no place in its own subtree is offered.
 */
export function nearestZones(doc: PageDocument, rects: ReadonlyMap<string, Rect>, point: Point, dragging?: string, count = SHOWN_ZONES): Zone[] {
    const zones: Zone[] = [];
    const visit = (node: PageNode, parent?: PageNode) => {
        const rect = rects.get(node.id);
        if (rect) {
            const parentRect = parent && rects.get(parent.id);
            const axis = parent && axisOf(parent);
            for (const target of dropTargets(doc, node.id, dragging)) {
                const along = (target.kind === "before" || target.kind === "after") === (axis === "column");
                const distance = distanceTo(target.kind, rect, point, along && parentRect ? parentRect : rect);
                if (distance !== Infinity) zones.push({ target, distance });
            }
        }
        node.children?.forEach((child) => visit(child, node));
    };
    visit(doc.root);
    return zones.sort((a, b) => a.distance - b.distance).slice(0, count);
}
