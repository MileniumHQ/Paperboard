// Which drop zones the canvas offers near the pointer: the nearest first, a
// few at most, never inside what is being dragged, and inside only an empty
// container the pointer is over.
import { describe, expect, it } from "bun:test";
import { createDocument, createNode, insertNode } from "../src/lib/document";
import type { PageDocument } from "../src/lib/contract";
import { distanceTo, nearestZones, SHOWN_ZONES, type Rect } from "../src/canvas/zones";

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

    it("offers inside only while the pointer is over the container", () => {
        expect(distanceTo("inside", rect, { x: 10, y: 10 })).toBe(0);
        expect(distanceTo("inside", rect, { x: 110, y: 10 })).toBe(Infinity);
    });

    it("breaks a tie between sides on one line by their middles", () => {
        const wide = { x: 0, y: 0, width: 400, height: 50 };
        const first = { x: 0, y: 0, width: 100, height: 50 };
        const point = { x: 50, y: -5 };
        expect(distanceTo("before", first, point)).toBeLessThan(distanceTo("before", wide, point));
    });
});

describe("nearestZones", () => {
    it("puts the nearest first and shows a few at most", () => {
        const { doc, text, card, rects } = page();
        const zones = nearestZones(doc, rects, { x: 200, y: 55 });
        expect(zones.length).toBe(SHOWN_ZONES);
        expect(zones[0].target.of).toBe(text.id);
        expect(zones[0].target.kind).toBe("after");
        expect(zones[1].target).toEqual({ kind: "before", of: card.id });
        for (let i = 1; i < zones.length; i++) expect(zones[i].distance).toBeGreaterThanOrEqual(zones[i - 1].distance);
    });

    it("offers inside an empty card the pointer is over", () => {
        const { doc, card, rects } = page();
        expect(nearestZones(doc, rects, { x: 200, y: 160 })[0].target).toEqual({ kind: "inside", of: card.id });
    });

    it("offers no place in the node being dragged", () => {
        const { doc, card, rects } = page();
        const zones = nearestZones(doc, rects, { x: 200, y: 160 }, card.id, Infinity);
        expect(zones.length).toBeGreaterThan(0);
        expect(zones.some((zone) => zone.target.of === card.id)).toBe(false);
    });

    it("offers inside a page only while it is empty", () => {
        const { doc, rects } = page();
        expect(nearestZones(doc, rects, { x: 200, y: 290 }, undefined, Infinity).some((zone) => zone.target.of === doc.root.id)).toBe(false);
        const empty = createDocument();
        const zones = nearestZones(empty, new Map([[empty.root.id, { x: 0, y: 0, width: 400, height: 300 }]]), { x: 200, y: 150 });
        expect(zones).toEqual([{ target: { kind: "inside", of: empty.root.id }, distance: 0 }]);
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
        expect(nearestZones(doc, rects, { x: 300, y: 200 })[0].target).toEqual({ kind: "after", of: button.id });
        // beside it, across its container, a side keeps the button's own height
        expect(nearestZones(doc, rects, { x: 95, y: 135 })[0].target).toEqual({ kind: "right", of: button.id });
    });

    it("skips a node that wasn't drawn", () => {
        const { doc, text, rects } = page();
        rects.delete(text.id);
        expect(nearestZones(doc, rects, { x: 200, y: 30 }, undefined, Infinity).some((zone) => zone.target.of === text.id)).toBe(false);
    });
});
