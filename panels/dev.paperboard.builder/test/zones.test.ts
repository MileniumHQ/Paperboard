// Where a drag over the canvas lands: in the innermost container under the
// pointer, at the nearest place there as it is drawn, never inside what is
// being dragged, and inside only an empty container the pointer is over; and
// how that place is marked.
import { describe, expect, it } from "bun:test";
import { createDocument, createNode, insertNode } from "../src/lib/document";
import type { PageDocument } from "../src/lib/contract";
import { distanceTo, landingAt, type Point, type Rect } from "../src/canvas/zones";

const nearestTarget = (doc: PageDocument, rects: ReadonlyMap<string, Rect>, point: Point, dragging?: string) => landingAt(doc, rects, point, dragging)?.target;
const markerAt = (doc: PageDocument, rects: ReadonlyMap<string, Rect>, point: Point) => landingAt(doc, rects, point)?.marker;

/** A page with a row of `count` buttons, each 100×40, laid out by `place` (its index → where it is drawn). */
function buttonRow(count: number, row: Rect, place: (index: number) => { x: number; y: number }) {
    let doc: PageDocument = createDocument();
    const buttons = Array.from({ length: count }, () => createNode("button"));
    doc = insertNode(doc, buttons[0], { kind: "inside", of: doc.root.id });
    for (let i = 1; i < count; i++) doc = insertNode(doc, buttons[i], { kind: "right", of: buttons[i - 1].id });
    const rowNode = doc.root.children![0]!;
    const rects = new Map<string, Rect>([
        [doc.root.id, { x: 0, y: 0, width: 400, height: 600 }],
        [rowNode.id, row],
    ]);
    buttons.forEach((button, index) => rects.set(button.id, { ...place(index), width: 100, height: 40 }));
    return { doc, buttons, rects };
}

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
    it("measures a side from the nearest point along it", () => {
        expect(Math.round(distanceTo(true, 0, [0, 100], { x: 50, y: -10 }))).toBe(10);
        expect(Math.round(distanceTo(false, 0, [0, 50], { x: -5, y: 25 }))).toBe(5);
        // past the end of the side, it is the distance to its corner
        expect(Math.round(distanceTo(false, 100, [0, 50], { x: 103, y: 54 }))).toBe(5);
    });

    it("breaks a tie between sides on one line by their middles", () => {
        const point = { x: 50, y: -5 };
        expect(distanceTo(true, 0, [0, 100], point)).toBeLessThan(distanceTo(true, 0, [0, 400], point));
    });
});

describe("landingAt", () => {
    it("lands on the nearest place", () => {
        const { doc, text, rects } = page();
        expect(nearestTarget(doc, rects, { x: 200, y: 53 })).toEqual({ kind: "after", of: text.id });
    });

    it("lands inside an empty card the pointer is over", () => {
        const { doc, card, rects } = page();
        expect(nearestTarget(doc, rects, { x: 200, y: 160 })).toEqual({ kind: "inside", of: card.id });
    });

    it("never lands in the node being dragged, and over it lands nowhere", () => {
        const { doc, text, card, rects } = page();
        // over its own box it stays where it is
        expect(nearestTarget(doc, rects, { x: 200, y: 160 }, card.id)).toBeUndefined();
        // just out of it, it lands beside the others, never in itself
        const target = nearestTarget(doc, rects, { x: 200, y: 52 }, card.id);
        expect(target).toEqual({ kind: "after", of: text.id });
    });

    it("lands beside a card that holds only the node being dragged, not in it", () => {
        const { doc: start, card, rects } = page();
        const only = createNode("text");
        const doc = insertNode(start, only, { kind: "inside", of: card.id });
        rects.set(only.id, { x: 20, y: 70, width: 360, height: 40 });
        // in the card, under the node: the only place left there is beside the card
        expect(nearestTarget(doc, rects, { x: 200, y: 240 }, only.id)).toEqual({ kind: "after", of: card.id });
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
        // on the row's edge it is still beside the row; further in, it joins the row beside the title
        expect(nearestTarget(doc, rects, { x: 150, y: 46 })).toEqual({ kind: "after", of: row.id });
        expect(nearestTarget(doc, rects, { x: 100, y: 30 })).toEqual({ kind: "left", of: title.id });
        expect(nearestTarget(doc, rects, { x: 250, y: 30 })).toEqual({ kind: "right", of: title.id });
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

    it("pairs up with a wide node anywhere in the quarter nearest its side, and nowhere else over it", () => {
        const { doc, text, rects } = page();
        // the text is 380 wide: its last quarter starts at 295
        expect(nearestTarget(doc, rects, { x: 300, y: 30 })).toEqual({ kind: "right", of: text.id });
        expect(nearestTarget(doc, rects, { x: 40, y: 30 })).toEqual({ kind: "left", of: text.id });
        expect(nearestTarget(doc, rects, { x: 200, y: 30 })?.kind).toBe("before");
        // near its top, even in that quarter, it goes above it
        expect(nearestTarget(doc, rects, { x: 300, y: 12 })).toEqual({ kind: "before", of: text.id });
    });

    it("keeps the place shown until another is clearly nearer", () => {
        const { doc, text, rects } = page();
        // a little past the text's middle: below it is nearer, but not by much
        const point = { x: 200, y: 34 };
        expect(nearestTarget(doc, rects, point)).toEqual({ kind: "after", of: text.id });
        expect(landingAt(doc, rects, point, undefined, { kind: "before", of: text.id })?.target).toEqual({ kind: "before", of: text.id });
        // further down, it moves
        expect(landingAt(doc, rects, { x: 200, y: 45 }, undefined, { kind: "before", of: text.id })?.target).toEqual({ kind: "after", of: text.id });
    });

    it("skips a node that wasn't drawn", () => {
        const { doc, text, rects } = page();
        rects.delete(text.id);
        expect(nearestTarget(doc, rects, { x: 200, y: 30 })?.of).not.toBe(text.id);
    });

    it("follows the lines a wrapped row is drawn in", () => {
        // six buttons, three to a line
        const { doc, buttons, rects } = buttonRow(6, { x: 0, y: 0, width: 340, height: 90 }, (i) => ({ x: (i % 3) * 120, y: Math.floor(i / 3) * 50 }));
        // between the fifth and the sixth, on the second line
        expect(nearestTarget(doc, rects, { x: 220, y: 70 })).toEqual({ kind: "right", of: buttons[4].id });
        expect(markerAt(doc, rects, { x: 220, y: 70 })).toEqual({ kind: "along", x: 230, y: 50, length: 40 });
        // at the start of the second line: before its first button, not on the first line
        expect(nearestTarget(doc, rects, { x: 18, y: 70 })).toEqual({ kind: "left", of: buttons[3].id });
    });

    it("stacks a row drawn stacked: above and below join it, nothing pairs up", () => {
        // a phone-width row: its two buttons drawn one above the other
        const { doc, buttons, rects } = buttonRow(2, { x: 0, y: 0, width: 300, height: 90 }, (i) => ({ x: 0, y: i * 50 }));
        // between them is in the row, between the first and the second
        expect(nearestTarget(doc, rects, { x: 50, y: 45 })).toEqual({ kind: "right", of: buttons[0].id });
        expect(markerAt(doc, rects, { x: 50, y: 45 })).toEqual({ kind: "across", x: 0, y: 45, length: 100 });
        // beside a button is still above or below it, never a new column with it
        expect(nearestTarget(doc, rects, { x: 102, y: 20 })?.kind).not.toBe("before");
        expect(nearestTarget(doc, rects, { x: 102, y: 20 })?.kind).not.toBe("after");
    });

    /** A page with a card with no padding, holding a row as big as itself, `height` tall. */
    function flushCard(height: number) {
        let doc: PageDocument = createDocument();
        const card = createNode("card");
        const button = createNode("button");
        const other = createNode("button");
        doc = insertNode(doc, card, { kind: "inside", of: doc.root.id });
        doc = insertNode(doc, button, { kind: "inside", of: card.id });
        doc = insertNode(doc, other, { kind: "right", of: button.id });
        const row = doc.root.children![0]!.children![0]!;
        const rects = new Map<string, Rect>([
            [doc.root.id, { x: 0, y: 0, width: 400, height: 300 }],
            [card.id, { x: 10, y: 10, width: 380, height }],
            [row.id, { x: 10, y: 10, width: 380, height }],
            [button.id, { x: 10, y: 10, width: 100, height }],
            [other.id, { x: 120, y: 10, width: 100, height }],
        ]);
        return { doc, card, row, other, rects };
    }

    it("keeps a band for a container drawn flush with the one it is in", () => {
        const { doc, card, row, other, rects } = flushCard(120);
        // on the card's edge: above the card, on the page
        expect(nearestTarget(doc, rects, { x: 200, y: 20 })).toEqual({ kind: "before", of: card.id });
        // a little further in: above the row, in the card
        expect(nearestTarget(doc, rects, { x: 200, y: 35 })).toEqual({ kind: "before", of: row.id });
        // further in: in the row
        expect(nearestTarget(doc, rects, { x: 200, y: 70 })).toEqual({ kind: "right", of: other.id });
    });

    it("keeps half of a small container drawn flush for itself", () => {
        const { doc, other, rects } = flushCard(40);
        for (const y of [21, 25, 30, 35, 39]) expect(nearestTarget(doc, rects, { x: 200, y })).toEqual({ kind: "right", of: other.id });
    });
});

describe("markers", () => {
    it("puts a slot between two nodes in the gap between them, across both", () => {
        const { doc, rects } = page();
        expect(markerAt(doc, rects, { x: 200, y: 53 })).toEqual({ kind: "across", x: 10, y: 55, length: 380 });
    });

    it("puts a slot with no neighbor on the node's edge, as wide as its widest sibling", () => {
        const { doc, rects } = page();
        const card = [...rects.keys()][2];
        rects.set(card, { x: 10, y: 60, width: 80, height: 200 });
        expect(markerAt(doc, rects, { x: 200, y: 262 })).toEqual({ kind: "across", x: 10, y: 260, length: 380 });
    });

    it("draws a drop that pairs up with a node along its side, with that node", () => {
        const { doc, text, rects } = page();
        expect(landingAt(doc, rects, { x: 392, y: 30 })).toEqual({
            target: { kind: "right", of: text.id },
            marker: { kind: "along", x: 390, y: 10, length: 40, partner: rects.get(text.id) },
        });
    });

    it("fills an empty container", () => {
        const { doc, card, rects } = page();
        expect(markerAt(doc, rects, { x: 200, y: 160 })).toEqual({ kind: "inside", box: rects.get(card.id)! });
    });
});
