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

const contains = (box: Rect, point: Point) => point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;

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
    if (kind === "inside") return contains(rect, point) ? 0 : Infinity;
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
 * The place nearest `point` among every one dropTargets offers around each
 * node drawn in `rects`, or undefined when there is none. A place in a
 * container is offered only while the pointer is in that container's box:
 * outside a row, the pointer means the row's own container, so above or
 * well below a row lands beside the row, not stacked on one of its nodes.
 * The page takes every point. With `dragging`, a node already on the page,
 * no place in its own subtree is offered.
 */
export function nearestTarget(doc: PageDocument, rects: ReadonlyMap<string, Rect>, point: Point, dragging?: string): DropTarget | undefined {
    let nearest: { target: DropTarget; distance: number } | undefined;
    const visit = (node: PageNode, parent?: PageNode) => {
        const rect = rects.get(node.id);
        const parentRect = parent && rects.get(parent.id);
        if (parent && parent !== doc.root && (!parentRect || !contains(parentRect, point))) return;
        if (rect) {
            for (const target of dropTargets(doc, node.id, dragging)) {
                const lane = parent && parentRect && alongParent(target.kind, parent) ? parentRect : rect;
                const distance = distanceTo(target.kind, rect, point, lane);
                if (distance < (nearest?.distance ?? Infinity)) nearest = { target, distance };
            }
        }
        node.children?.forEach((child) => visit(child, node));
    };
    visit(doc.root);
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
