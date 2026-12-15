// The layout rules a page document keeps: dropping beside makes a row, a row
// left with one child dissolves, no empty stacks are left over, and a node
// can't be moved into itself.
import { describe, expect, it } from "bun:test";
import { STACK, type PageDocument, type PageNode } from "../src/lib/contract";
import { createDocument, createNode, dropTargets, insertNode, moveNode, pathTo, removeNode, updateNode } from "../src/lib/document";

/** The tree as types, stacks with their direction: compact enough to compare whole. */
function outline(node: PageNode): unknown {
    const name = node.type === STACK ? `${node.type}:${node.props.direction}` : node.type;
    return node.children ? { [name]: node.children.map(outline) } : name;
}

/** A page with text nodes a, b, c stacked, by name. */
function stacked(): { doc: PageDocument; ids: Record<string, string> } {
    let doc = createDocument();
    const ids: Record<string, string> = {};
    let last: string | undefined;
    for (const name of ["a", "b", "c"]) {
        const node = createNode("text");
        ids[name] = node.id;
        doc = insertNode(doc, node, last ? { kind: "after", of: last } : { kind: "inside", of: doc.root.id });
        last = node.id;
    }
    return { doc, ids };
}

const textIds = (node: PageNode): string[] => (node.children ? node.children.flatMap(textIds) : [node.id]);

describe("dropping", () => {
    it("stacks a node above or below another in the page", () => {
        const { doc, ids } = stacked();
        expect(doc.root.children!.map((node) => node.id)).toEqual([ids.a, ids.b, ids.c]);
        const d = createNode("text");
        const next = insertNode(doc, d, { kind: "before", of: ids.b });
        expect(next.root.children!.map((node) => node.id)).toEqual([ids.a, d.id, ids.b, ids.c]);
    });

    it("wraps a node and the one dropped beside it in a row", () => {
        const { doc, ids } = stacked();
        const d = createNode("button");
        const next = insertNode(doc, d, { kind: "left", of: ids.b });
        expect(outline(next.root)).toEqual({ page: ["text", { "stack:row": ["button", "text"] }, "text"] });
        expect(textIds(next.root)).toEqual([ids.a, d.id, ids.b, ids.c]);
    });

    it("adds to a row beside one of its children instead of nesting another row", () => {
        const { doc, ids } = stacked();
        const row = insertNode(doc, createNode("button"), { kind: "right", of: ids.b });
        const next = insertNode(row, createNode("badge"), { kind: "right", of: ids.b });
        expect(outline(next.root)).toEqual({ page: ["text", { "stack:row": ["text", "badge", "button"] }, "text"] });
    });

    it("stacks inside a row when dropped above one of its children", () => {
        const { doc, ids } = stacked();
        const row = insertNode(doc, createNode("button"), { kind: "right", of: ids.b });
        const next = insertNode(row, createNode("badge"), { kind: "before", of: ids.b });
        expect(outline(next.root)).toEqual({ page: ["text", { "stack:row": [{ "stack:column": ["badge", "text"] }, "button"] }, "text"] });
    });

    it("fills an empty card, and offers inside only while it is empty", () => {
        const empty = createDocument();
        const card = createNode("card");
        expect(dropTargets(empty, empty.root.id)).toEqual([{ kind: "inside", of: empty.root.id }]);
        const doc = insertNode(empty, card, { kind: "inside", of: empty.root.id });
        expect(dropTargets(doc, doc.root.id)).toEqual([]);
        expect(dropTargets(doc, card.id).map((target) => target.kind)).toEqual(["inside", "before", "after", "left", "right"]);
        const text = createNode("text");
        const filled = insertNode(doc, text, { kind: "inside", of: card.id });
        expect(outline(filled.root)).toEqual({ page: [{ card: ["text"] }] });
        expect(dropTargets(filled, card.id).map((target) => target.kind)).toEqual(["before", "after", "left", "right"]);
        expect(() => insertNode(filled, createNode("text"), { kind: "inside", of: card.id })).toThrow();
    });

    it("lines a navbar's buttons up in its own row", () => {
        const empty = createDocument();
        const navbar = createNode("navbar");
        const sign = createNode("button");
        let doc = insertNode(empty, navbar, { kind: "inside", of: empty.root.id });
        doc = insertNode(doc, sign, { kind: "inside", of: navbar.id });
        expect(outline(insertNode(doc, createNode("button"), { kind: "right", of: sign.id }).root)).toEqual({ page: [{ navbar: ["button", "button"] }] });
        expect(outline(insertNode(doc, createNode("button"), { kind: "after", of: sign.id }).root)).toEqual({ page: [{ navbar: [{ "stack:column": ["button", "button"] }] }] });
    });

    it("keeps every node it didn't change", () => {
        const { doc, ids } = stacked();
        const next = insertNode(doc, createNode("button"), { kind: "right", of: ids.b });
        expect(next.root.children![0]).toBe(doc.root.children![0]);
        expect(next.root.children![2]).toBe(doc.root.children![2]);
    });
});

describe("tidying", () => {
    it("dissolves a row left with one child: the child takes its place", () => {
        const { doc, ids } = stacked();
        const d = createNode("button");
        const row = insertNode(doc, d, { kind: "right", of: ids.b });
        const next = removeNode(row, d.id);
        expect(outline(next.root)).toEqual({ page: ["text", "text", "text"] });
        expect(textIds(next.root)).toEqual([ids.a, ids.b, ids.c]);
    });

    it("leaves no stack behind when a move empties it", () => {
        const { doc, ids } = stacked();
        const d = createNode("button");
        const row = insertNode(doc, d, { kind: "right", of: ids.b });
        // b leaves the row for the bottom of the page: the row has only d, and gives way to it
        const next = moveNode(row, ids.b, { kind: "after", of: ids.c });
        expect(outline(next.root)).toEqual({ page: ["text", "button", "text", "text"] });
        expect(textIds(next.root)).toEqual([ids.a, d.id, ids.c, ids.b]);
    });

    it("joins a stack turned to its parent's direction into the parent", () => {
        const { doc, ids } = stacked();
        const row = insertNode(doc, createNode("button"), { kind: "right", of: ids.b });
        const stack = row.root.children![1];
        const next = updateNode(row, stack.id, { props: { direction: "column" } });
        expect(outline(next.root)).toEqual({ page: ["text", "text", "button", "text"] });
    });

    it("keeps a card that is left empty: the person put it there", () => {
        const card = createNode("card");
        const text = createNode("text");
        const empty = createDocument();
        const doc = insertNode(insertNode(empty, card, { kind: "inside", of: empty.root.id }), text, { kind: "inside", of: card.id });
        const next = removeNode(doc, text.id);
        expect(outline(next.root)).toEqual({ page: [{ card: [] }] });
    });

    it("hands a dissolving stack's Show when to its last child", () => {
        const { doc, ids } = stacked();
        const d = createNode("button");
        let row = insertNode(doc, d, { kind: "right", of: ids.b });
        const condition = { value: "online", op: "is", to: "yes" } as const;
        row = updateNode(row, row.root.children![1].id, { showWhen: condition });
        const next = removeNode(row, d.id);
        expect(next.root.children![1]).toMatchObject({ id: ids.b, showWhen: condition });
    });
});

describe("moving", () => {
    it("refuses to move a node into its own subtree", () => {
        const { doc, ids } = stacked();
        const card = createNode("card");
        let withCard = insertNode(doc, card, { kind: "after", of: ids.c });
        const inner = createNode("text");
        withCard = insertNode(withCard, inner, { kind: "inside", of: card.id });
        expect(() => moveNode(withCard, card.id, { kind: "after", of: inner.id })).toThrow();
        expect(() => moveNode(withCard, card.id, { kind: "left", of: card.id })).toThrow();
        expect(dropTargets(withCard, inner.id, card.id)).toEqual([]);
        expect(dropTargets(withCard, card.id, card.id)).toEqual([]);
        expect(dropTargets(withCard, ids.a, card.id)).toHaveLength(4);
    });

    it("refuses to move or remove the page itself", () => {
        const { doc, ids } = stacked();
        expect(() => moveNode(doc, doc.root.id, { kind: "after", of: ids.a })).toThrow();
        expect(() => removeNode(doc, doc.root.id)).toThrow();
    });

    it("moves a node into a card, beside what is there", () => {
        const { doc, ids } = stacked();
        const card = createNode("card");
        let next = insertNode(doc, card, { kind: "after", of: ids.c });
        next = moveNode(next, ids.a, { kind: "inside", of: card.id });
        next = moveNode(next, ids.b, { kind: "right", of: ids.a });
        expect(outline(next.root)).toEqual({ page: ["text", { card: [{ "stack:row": ["text", "text"] }] }] });
        expect(pathTo(next, ids.b)!.map((node) => node.type)).toEqual(["page", "card", STACK, "text"]);
    });
});
