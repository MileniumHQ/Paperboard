// What can be done to a page document, as pure functions: each takes a
// document and gives back a new one, keeping every node it didn't change
// (the canvas keys its rows on node ids).
//
// Layout is made by dropping. Every container lays its children out along
// one axis: the page and cards stack them (column), a stack goes by its
// `direction`. Dropping along a node's parent axis puts the new node beside
// it in that parent; dropping across it wraps the two in a stack of the
// other direction. Stacks tidy themselves after every change: an empty one
// goes, one with a single child gives way to it, and one running the same
// way as its parent joins it. A stack with a Show when condition is kept
// while it has children, so the condition isn't lost.
import { DEFAULT_STYLE, PAGE, STACK, type Condition, type PageDocument, type PageNode, type PropValue } from "./contract";
import { specOf } from "./components";
import { t } from "../lang";

/** Where a dragged node lands: above, below, left or right of a node, or inside an empty container. */
export type DropKind = "before" | "after" | "left" | "right" | "inside";
export interface DropTarget {
    kind: DropKind;
    /** the node it lands next to, or in */
    of: string;
}

export type Axis = "row" | "column";

/** A new node of a type, with that type's default props, and no children yet when it holds any. */
export function createNode(type: string): PageNode {
    const spec = specOf(type);
    return { id: crypto.randomUUID(), type, props: spec.defaults(), ...(spec.children ? { children: [] } : {}) };
}

/** A new, empty page document. */
export function createDocument(): PageDocument {
    return { values: [], style: { ...DEFAULT_STYLE }, root: createNode(PAGE) };
}

/** The axis a container lays its children out along. */
export function axisOf(node: PageNode): Axis {
    if (node.type === STACK) return node.props.direction === "row" ? "row" : "column";
    return specOf(node.type).axis ?? "column";
}

/** What a node is called where people see it: its component's name, and a stack by its axis. */
export function labelOf(node: PageNode): string {
    if (node.type === STACK) return axisOf(node) === "row" ? t("components.row") : t("components.column");
    return specOf(node.type).label();
}

/** The node with this id, or undefined. */
export function findNode(doc: PageDocument, id: string): PageNode | undefined {
    return pathTo(doc, id)?.at(-1);
}

/** Every node from the page down to this one; undefined when the document has no such node. */
export function pathTo(doc: Pick<PageDocument, "root">, id: string): PageNode[] | undefined {
    const walk = (node: PageNode): PageNode[] | undefined => {
        if (node.id === id) return [node];
        for (const child of node.children ?? []) {
            const below = walk(child);
            if (below) return [node, ...below];
        }
        return undefined;
    };
    return walk(doc.root);
}

/**
 * The places a node can be dropped around `id`: its four sides, and inside
 * it when it is an empty container. The page itself only takes a drop
 * inside, while it is empty. With `dragging`, a node already on the page,
 * nothing in that node's own subtree is offered.
 */
export function dropTargets(doc: PageDocument, id: string, dragging?: string): DropTarget[] {
    const path = pathTo(doc, id);
    if (!path) throw new Error(`The page has no node ${id}`);
    if (dragging !== undefined && path.some((node) => node.id === dragging)) return [];
    const node = path[path.length - 1];
    const targets: DropTarget[] = [];
    if (node.children?.length === 0) targets.push({ kind: "inside", of: id });
    if (node.type !== PAGE) for (const kind of ["before", "after", "left", "right"] as const) targets.push({ kind, of: id });
    return targets;
}

/** Puts `node` (a new one, from createNode) at `target`. */
export function insertNode(doc: PageDocument, node: PageNode, target: DropTarget): PageDocument {
    return tidy(doc, place(doc.root, node, target));
}

/** Moves a node already on the page to `target`; refused for the page itself or a target inside the node. */
export function moveNode(doc: PageDocument, id: string, target: DropTarget): PageDocument {
    const path = pathTo(doc, id);
    if (!path) throw new Error(`The page has no node ${id}`);
    if (path.length === 1) throw new Error("The page itself can't be moved");
    const targetPath = pathTo(doc, target.of);
    if (!targetPath) throw new Error(`The page has no node ${target.of}`);
    if (targetPath.some((node) => node.id === id)) throw new Error("A node can't be moved into itself");
    // taken out untidied, so the target is still where it was
    return tidy(doc, place(detach(doc.root, id), path[path.length - 1], target));
}

/** Removes a node and everything in it; a stack it leaves with one child dissolves. */
export function removeNode(doc: PageDocument, id: string): PageDocument {
    if (id === doc.root.id) throw new Error("The page itself can't be removed");
    if (!findNode(doc, id)) throw new Error(`The page has no node ${id}`);
    return tidy(doc, detach(doc.root, id));
}

/**
 * Changes a node: `props` are merged into its props, and `showWhen` or
 * `event` set, or cleared with null. A stack turned to its parent's
 * direction joins its parent, so the node may be gone afterwards.
 */
export function updateNode(
    doc: PageDocument,
    id: string,
    change: { props?: Record<string, PropValue>; showWhen?: Condition | null; event?: string | null },
): PageDocument {
    if (!findNode(doc, id)) throw new Error(`The page has no node ${id}`);
    const root = edit(doc.root, id, (node) => {
        const next: PageNode = { ...node, props: change.props ? { ...node.props, ...change.props } : node.props };
        if (change.showWhen === null) delete next.showWhen;
        else if (change.showWhen) next.showWhen = change.showWhen;
        if (change.event === null) delete next.event;
        else if (change.event !== undefined) next.event = change.event;
        return next;
    });
    return tidy(doc, root);
}

// ─── Inside ─────────────────────────────────────────────────────────────────

/** `node` with the node `id` replaced by what `change` makes of it; the same object when `id` isn't under it. */
function edit(node: PageNode, id: string, change: (node: PageNode) => PageNode): PageNode {
    if (node.id === id) return change(node);
    if (!node.children) return node;
    let changed = false;
    const children = node.children.map((child) => {
        const next = edit(child, id, change);
        if (next !== child) changed = true;
        return next;
    });
    return changed ? { ...node, children } : node;
}

/** `root` without the node `id`, untidied. */
function detach(root: PageNode, id: string): PageNode {
    const parent = pathTo({ root }, id)!.at(-2)!;
    return edit(root, parent.id, (node) => ({ ...node, children: node.children!.filter((child) => child.id !== id) }));
}

/** `root` with `node` placed at `target`, untidied. */
function place(root: PageNode, node: PageNode, target: DropTarget): PageNode {
    const path = pathTo({ root }, target.of);
    if (!path) throw new Error(`The page has no node ${target.of}`);
    const of = path[path.length - 1];
    if (target.kind === "inside") {
        if (of.children?.length !== 0) throw new Error("Only an empty container takes a drop inside it");
        return edit(root, of.id, (container) => ({ ...container, children: [node] }));
    }
    const parent = path.at(-2);
    if (!parent) throw new Error("Nothing can be dropped beside the page itself");
    const axis: Axis = target.kind === "left" || target.kind === "right" ? "row" : "column";
    const first = target.kind === "before" || target.kind === "left";
    return edit(root, parent.id, (container) => {
        const children = [...container.children!];
        const index = children.findIndex((child) => child.id === of.id);
        if (axis === axisOf(container)) {
            children.splice(first ? index : index + 1, 0, node);
        } else {
            const stack: PageNode = { ...createNode(STACK), props: { direction: axis }, children: first ? [node, of] : [of, node] };
            children.splice(index, 1, stack);
        }
        return { ...container, children };
    });
}

function tidy(doc: PageDocument, root: PageNode): PageDocument {
    const next = tidyNode(root);
    return next === doc.root ? doc : { ...doc, root: next };
}

/** A container with its stacks tidied (see the top of this file); the same object when nothing changed. */
function tidyNode(node: PageNode): PageNode {
    if (!node.children) return node;
    const axis = axisOf(node);
    const children: PageNode[] = [];
    let changed = false;
    const add = (child: PageNode) => {
        if (child.type !== STACK) {
            children.push(child);
            return;
        }
        const inner = child.children!;
        if (inner.length === 0) {
            changed = true;
            return;
        }
        if (inner.length === 1 && !(child.showWhen && inner[0].showWhen)) {
            changed = true;
            add(child.showWhen ? { ...inner[0], showWhen: child.showWhen } : inner[0]);
            return;
        }
        if (!child.showWhen && axisOf(child) === axis) {
            changed = true;
            inner.forEach(add);
            return;
        }
        children.push(child);
    };
    for (const child of node.children) {
        const next = tidyNode(child);
        if (next !== child) changed = true;
        add(next);
    }
    return changed ? { ...node, children } : node;
}
