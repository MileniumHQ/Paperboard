// Which drop zones are near the pointer while something is dragged over the
// page. The places themselves come from lib/document.ts (dropTargets); this
// only measures how far each one is, from the boxes the nodes were drawn in.
import type { PageDocument, PageNode } from "../lib/contract";
import { dropTargets, type DropKind, type DropTarget } from "../lib/document";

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
 * the pointer is in the empty container and out of reach otherwise. Sides
 * that lie on one line (a row and its first child share a top) go to the one
 * whose middle is nearer.
 */
export function distanceTo(kind: DropKind, rect: Rect, point: Point): number {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    if (kind === "inside") return point.x >= rect.x && point.x <= right && point.y >= rect.y && point.y <= bottom ? 0 : Infinity;
    const horizontal = kind === "before" || kind === "after";
    // the side as a segment: a fixed coordinate across, and a span along
    const across = kind === "before" ? rect.y : kind === "after" ? bottom : kind === "left" ? rect.x : right;
    const [from, to] = horizontal ? [rect.x, right] : [rect.y, bottom];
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
    const visit = (node: PageNode) => {
        const rect = rects.get(node.id);
        if (rect) {
            for (const target of dropTargets(doc, node.id, dragging)) {
                const distance = distanceTo(target.kind, rect, point);
                if (distance !== Infinity) zones.push({ target, distance });
            }
        }
        node.children?.forEach(visit);
    };
    visit(doc.root);
    return zones.sort((a, b) => a.distance - b.distance).slice(0, count);
}
