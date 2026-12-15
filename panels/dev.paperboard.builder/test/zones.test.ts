// Where a drag over the canvas lands: in the innermost container under the
// pointer, at the nearest place there, never inside what is being dragged,
// and inside only an empty container the pointer is over; and how that place
// is marked.
import { describe, expect, it } from "bun:test";
import { createDocument, createNode, insertNode } from "../src/lib/document";
import type { PageDocument } from "../src/lib/contract";
import { distanceTo, markerOf, nearestTarget, type Marker, type Rect } from "../src/canvas/zones";

/** A page with a text above a card, as drawn in a 400×300 column. */
function page() {
    let doc: PageDocument = createDocument();
    const text = createNode("text");
    const card = createNode("card");
    doc = insertNode(doc, text, { kind: "inside", of: doc.root.id });
    doc = insertNode(doc, card, { kind: "after", of: text.id });
    const rects = new Map<string, Rect>([
        [doc.root.id, { x: 0, y: 0, width: 400, height: 300 }],
        [text.id, { x: 10, y: 10, width: 380, height: 40 }],
        [card.id, { x: 10, y: 60, width: 380, height: 200 }],
    ]);
    return { doc, text, card, rects };
}

describe("distanceTo", () => {
    const rect = { x: 0, y: 0, width: 100, height: 50 };

    it("measures a side from the nearest point along it", () => {
        expect(Math.round(distanceTo("before", rect, { x: 50, y: -10 }))).toBe(10);
        expect(Math.round(distanceTo("after", rect, { x: 50, y: 60 }))).toBe(10);
        expect(Math.round(distanceTo("left", rect, { x: -5, y: 25 }))).toBe(5);
        // past the end of the side, it is the distance to its corner
        expect(Math.round(distanceTo("right", rect, { x: 103, y: 54 }))).toBe(5);
    });

    it("breaks a tie between sides on one line by their middles", () => {
        const wide = { x: 0, y: 0, width: 400, height: 50 };
        const first = { x: 0, y: 0, width: 100, height: 50 };
        const point = { x: 50, y: -5 };
        expect(distanceTo("before", first, point)).toBeLessThan(distanceTo("before", wide, point));
    });
});

describe("nearestTarget", () => {
    it("lands on the nearest place", () => {
        const { doc, text, rects } = page();
        expect(nearestTarget(doc, rects, { x: 200, y: 53 })).toEqual({ kind: "after", of: text.id });
    });

    it("lands inside an empty card the pointer is over", () => {
        const { doc, card, rects } = page();
        expect(nearestTarget(doc, rects, { x: 200, y: 160 })).toEqual({ kind: "inside", of: card.id });
    });

    it("never lands in the node being dragged", () => {
        const { doc, card, rects } = page();
        const target = nearestTarget(doc, rects, { x: 200, y: 160 }, card.id);
        expect(target).toBeDefined();
        expect(target!.of).not.toBe(card.id);
    });

    it("lands inside a page only while it is empty", () => {
        const { doc, rects } = page();
        expect(nearestTarget(doc, rects, { x: 200, y: 290 })!.of).not.toBe(doc.root.id);
        const empty = createDocument();
        expect(nearestTarget(empty, new Map([[empty.root.id, { x: 0, y: 0, width: 400, height: 300 }]]), { x: 200, y: 150 })).toEqual({ kind: "inside", of: empty.root.id });
    });

    it("measures a side in its container across the whole container", () => {
        // a short button under a wide card: below the button, off to the side, is still below it
        let doc: PageDocument = createDocument();
        const card = createNode("card");
        const button = createNode("button");
        doc = insertNode(doc, card, { kind: "inside", of: doc.root.id });
        doc = insertNode(doc, button, { kind: "after", of: card.id });
        const rects = new Map<string, Rect>([
            [doc.root.id, { x: 0, y: 0, width: 400, height: 300 }],
            [card.id, { x: 10, y: 10, width: 380, height: 100 }],
            [button.id, { x: 10, y: 120, width: 80, height: 30 }],
        ]);
        expect(nearestTarget(doc, rects, { x: 300, y: 200 })).toEqual({ kind: "after", of: button.id });
        // beside it, across its container, a side keeps the button's own height
        expect(nearestTarget(doc, rects, { x: 95, y: 135 })).toEqual({ kind: "right", of: button.id });
    });

    it("lands beside a row while the pointer is outside it, and on its nodes inside it", () => {
        let doc: PageDocument = createDocument();
        const title = createNode("header");
        const button = createNode("button");
        doc = insertNode(doc, title, { kind: "inside", of: doc.root.id });
        doc = insertNode(doc, button, { kind: "right", of: title.id });
        const row = doc.root.children![0]!;
        const rects = new Map<string, Rect>([
            [doc.root.id, { x: 0, y: 0, width: 400, height: 300 }],
            [row.id, { x: 10, y: 10, width: 380, height: 40 }],
            [title.id, { x: 10, y: 10, width: 300, height: 40 }],
            [button.id, { x: 320, y: 10, width: 70, height: 40 }],
        ]);
        // below the row, and just above it, is the page
        expect(nearestTarget(doc, rects, { x: 150, y: 250 })).toEqual({ kind: "after", of: row.id });
        expect(nearestTarget(doc, rects, { x: 150, y: 8 })).toEqual({ kind: "before", of: row.id });
        // on the row's edge it is still beside the row; further in, it stacks on the title
        expect(nearestTarget(doc, rects, { x: 150, y: 46 })).toEqual({ kind: "after", of: row.id });
        expect(nearestTarget(doc, rects, { x: 150, y: 40 })).toEqual({ kind: "after", of: title.id });
    });

    it("lands in the innermost container, however near an outer place is", () => {
        // a card holding a caption over a row of one short button, as in a card's actions
        let doc: PageDocument = createDocument();
        const card = createNode("card");
        const caption = createNode("text");
        const button = createNode("button");
        const other = createNode("button");
        doc = insertNode(doc, card, { kind: "inside", of: doc.root.id });
        doc = insertNode(doc, caption, { kind: "inside", of: card.id });
        doc = insertNode(doc, button, { kind: "after", of: caption.id });
        doc = insertNode(doc, other, { kind: "right", of: button.id });
        const row = doc.root.children![0]!.children![1]!;
        const rects = new Map<string, Rect>([
            [doc.root.id, { x: 0, y: 0, width: 400, height: 300 }],
            [card.id, { x: 10, y: 10, width: 380, height: 120 }],
            [caption.id, { x: 22, y: 22, width: 356, height: 20 }],
            [row.id, { x: 22, y: 54, width: 356, height: 40 }],
            [button.id, { x: 22, y: 54, width: 100, height: 40 }],
            [other.id, { x: 132, y: 54, width: 100, height: 40 }],
        ]);
        // in the row's empty end, near its top and the caption: after the last button
        expect(nearestTarget(doc, rects, { x: 290, y: 64 })).toEqual({ kind: "right", of: other.id });
        // in the card, between the caption and the row: the gap between them
        expect(nearestTarget(doc, rects, { x: 290, y: 45 })).toEqual({ kind: "after", of: caption.id });
        // on the card's edge: beside the card
        expect(nearestTarget(doc, rects, { x: 200, y: 127 })).toEqual({ kind: "after", of: card.id });
    });

    it("skips a node that wasn't drawn", () => {
        const { doc, text, rects } = page();
        rects.delete(text.id);
        expect(nearestTarget(doc, rects, { x: 200, y: 30 })?.of).not.toBe(text.id);
    });
});

describe("markerOf", () => {
    it("puts a slot between two nodes in the gap between them, across both", () => {
        const { doc, text, card, rects } = page();
        const slot: Marker = { kind: "across", x: 10, y: 55, length: 380, partner: undefined };
        // the same slot, from either side of it
        expect(markerOf(doc, rects, { kind: "after", of: text.id })).toEqual(slot);
        expect(markerOf(doc, rects, { kind: "before", of: card.id })).toEqual(slot);
    });

    it("puts a slot with no neighbor on the node's edge, as wide as its widest sibling", () => {
        const { doc, card, rects } = page();
        rects.set(card.id, { x: 10, y: 60, width: 80, height: 200 });
        expect(markerOf(doc, rects, { kind: "after", of: card.id })).toEqual({ kind: "across", x: 10, y: 260, length: 380, partner: undefined });
    });

    it("draws a drop that pairs up with a node along its side, with that node", () => {
        const { doc, text, rects } = page();
        expect(markerOf(doc, rects, { kind: "right", of: text.id })).toEqual({ kind: "along", x: 390, y: 10, length: 40, partner: rects.get(text.id) });
    });

    it("fills an empty container", () => {
        const { doc, card, rects } = page();
        expect(markerOf(doc, rects, { kind: "inside", of: card.id })).toEqual({ kind: "inside", box: rects.get(card.id)! });
    });
});
