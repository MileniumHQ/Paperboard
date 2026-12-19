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
import { DEFAULT_STYLE, PAGE, STACK, type Condition, type PageDocument, type PageNode, type PropValue, type SiteDocument, type SitePage } from "./contract";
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
    return { values: [], root: createNode(PAGE) };
}

/** A new, empty page of a site, named. */
export function createPage(name: string): SitePage {
    return { id: crypto.randomUUID(), name, ...createDocument() };
}

/** A new site with PaperUI's own look and one empty page, named. */
export function createSite(firstPage: string): SiteDocument {
    return { style: { ...DEFAULT_STYLE }, pages: [createPage(firstPage)] };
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

// ─── Values ─────────────────────────────────────────────────────────────────
// A value is named in three places: rich text, a number or list setting
// showing it, and a node's Show when. Renaming one renames it in all of them.

/** Whether a setting's value mentions value `name`. */
function mentions(value: PropValue, name: string): boolean {
    if (Array.isArray(value)) return value.some((part) => "value" in part && part.value === name);
    return typeof value === "object" && "value" in value && value.value === name;
}

/** `value` (a setting's value) with every mention of value `from` named `to` instead; the same object when it has none. */
function renamedIn(value: PropValue, from: string, to: string): PropValue {
    if (!mentions(value, from)) return value;
    if (Array.isArray(value)) return value.map((part) => ("value" in part && part.value === from ? { value: to } : part)) as PropValue;
    return { value: to };
}

/** `node` and everything in it with value `from` named `to`; the same object when nothing in it names `from`. */
function renameIn(node: PageNode, from: string, to: string): PageNode {
    let changed = false;
    const props: Record<string, PropValue> = {};
    for (const [key, value] of Object.entries(node.props)) {
        props[key] = renamedIn(value, from, to);
        if (props[key] !== value) changed = true;
    }
    const showWhen = node.showWhen?.value === from ? { ...node.showWhen, value: to } : node.showWhen;
    const children = node.children?.map((child) => renameIn(child, from, to));
    if (showWhen !== node.showWhen || children?.some((child, i) => child !== node.children![i])) changed = true;
    if (!changed) return node;
    const next: PageNode = { ...node, props };
    if (showWhen) next.showWhen = showWhen;
    if (children) next.children = children;
    return next;
}

/** Whether anything on the page shows value `name` or depends on it. */
export function usesValue(doc: PageDocument, name: string): boolean {
    const uses = (node: PageNode): boolean =>
        node.showWhen?.value === name || Object.values(node.props).some((value) => mentions(value, name)) || !!node.children?.some(uses);
    return uses(doc.root);
}

/**
 * Renames value `from` to `to`, everywhere the page names it. Throws when
 * the page has no `from`, or `to` is blank or another value's name.
 */
export function renameValue(doc: PageDocument, from: string, to: string): PageDocument {
    if (!doc.values.some((value) => value.name === from)) throw new Error(`The page has no value ${from}`);
    if (!to.trim() || to !== to.trim()) throw new Error(t("values.nameNeeded"));
    if (to === from) return doc;
    if (doc.values.some((value) => value.name === to)) throw new Error(t("values.nameTaken"));
    return {
        ...doc,
        values: doc.values.map((value) => (value.name === from ? { ...value, name: to } : value)),
        root: renameIn(doc.root, from, to),
    };
}

/** Removes value `name`. Throws while the page still shows it or depends on it. */
export function removeValue(doc: PageDocument, name: string): PageDocument {
    if (!doc.values.some((value) => value.name === name)) throw new Error(`The page has no value ${name}`);
    if (usesValue(doc, name)) throw new Error(t("values.inUse", { name }));
    return { ...doc, values: doc.values.filter((value) => value.name !== name) };
}

// ─── A site's pages ─────────────────────────────────────────────────────────
// A site keeps every page it has: each change gives back a new site, keeping
// the pages it didn't change.

/** The page with this id, or undefined. */
export function findPage(site: SiteDocument, id: string): SitePage | undefined {
    return site.pages.find((page) => page.id === id);
}

/** Changes page `id` by `change`, a change of one page's document; the page keeps its id and name. */
export function changePage(site: SiteDocument, id: string, change: (page: PageDocument) => PageDocument): SiteDocument {
    const page = findPage(site, id);
    if (!page) throw new Error(`The site has no page ${id}`);
    const next = change(page);
    if (next === page) return site;
    return { ...site, pages: site.pages.map((p) => (p.id === id ? { ...next, id: page.id, name: page.name } : p)) };
}

/** Adds `page` at the end. */
export function addPage(site: SiteDocument, page: SitePage): SiteDocument {
    return { ...site, pages: [...site.pages, page] };
}

/** Renames page `id`; throws for a blank name. */
export function renamePage(site: SiteDocument, id: string, name: string): SiteDocument {
    const page = findPage(site, id);
    if (!page) throw new Error(`The site has no page ${id}`);
    if (!name.trim()) throw new Error(t("service.name"));
    if (name.trim() === page.name) return site;
    return { ...site, pages: site.pages.map((p) => (p.id === id ? { ...p, name: name.trim() } : p)) };
}

/** Removes page `id`; a site keeps at least one page. */
export function removePage(site: SiteDocument, id: string): SiteDocument {
    if (!findPage(site, id)) throw new Error(`The site has no page ${id}`);
    if (site.pages.length === 1) throw new Error(t("pages.lastPage"));
    return { ...site, pages: site.pages.filter((page) => page.id !== id) };
}

/** Puts the pages in this order; `ids` names every page once. */
export function reorderPages(site: SiteDocument, ids: readonly string[]): SiteDocument {
    if (ids.length !== site.pages.length || new Set(ids).size !== ids.length) throw new Error("Name each page once to reorder them");
    const pages = ids.map((id) => {
        const page = findPage(site, id);
        if (!page) throw new Error(`The site has no page ${id}`);
        return page;
    });
    return pages.every((page, i) => page === site.pages[i]) ? site : { ...site, pages };
}

/** A name none of the site's pages has: Page 1, Page 2, … */
export function freshPageName(site: SiteDocument): string {
    const taken = new Set(site.pages.map((page) => page.name));
    let number = site.pages.length + 1;
    while (taken.has(t("pages.numbered", { number }))) number++;
    return t("pages.numbered", { number });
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
