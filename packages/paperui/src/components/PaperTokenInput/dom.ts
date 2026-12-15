// Between token text and the editable element that shows it. The element
// holds only text nodes and token elements, one per segment, so an offset
// maps to a DOM point and back by counting: text by its characters, a token
// as one. A line break the browser added inside (during IME composition) is
// read too, so the text can always be read back from what is on screen.
import { normalizeTokens, type PaperTokenSegment, type PaperTokenText } from "./tokens";

/** The attribute a token element carries: its token. */
export const TOKEN_ATTR = "data-paper-token";
/** A trailing <br> that only makes a final empty line show; it is no text. */
const TAIL_ATTR = "data-paper-token-tail";

const isToken = (node: Node): node is HTMLElement => node instanceof Element && node.hasAttribute(TOKEN_ATTR);
const isTail = (node: Node) => node instanceof Element && node.hasAttribute(TAIL_ATTR);

/** How many characters a child of the field stands for. */
function childLength(node: Node): number {
    if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").length;
    if (isToken(node)) return 1;
    if (isTail(node)) return 0;
    if (node.nodeName === "BR") return 1;
    return readChildren(node).reduce((sum, segment) => sum + ("token" in segment ? 1 : segment.text.length), 0);
}

function readChildren(parent: Node): PaperTokenText {
    const out: PaperTokenSegment[] = [];
    for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) out.push({ text: child.nodeValue ?? "" });
        else if (isToken(child)) out.push({ token: child.getAttribute(TOKEN_ATTR)! });
        else if (isTail(child)) continue;
        else if (child.nodeName === "BR") out.push({ text: "\n" });
        else out.push(...readChildren(child));
    }
    return out;
}

/** The text the field shows now. */
export function readTokens(root: Node): PaperTokenText {
    return normalizeTokens(readChildren(root));
}

/**
 * Shows the text in the field: a text node per run of text and `makeToken`'s
 * element per token. A final line break gets a <br> after it, or the empty
 * line it starts would not show.
 */
export function renderTokens(root: HTMLElement, segments: readonly PaperTokenSegment[], makeToken: (token: string) => HTMLElement): void {
    const doc = root.ownerDocument;
    const nodes: Node[] = segments.map((segment) => {
        if ("text" in segment) return doc.createTextNode(segment.text);
        const element = makeToken(segment.token);
        element.setAttribute(TOKEN_ATTR, segment.token);
        element.setAttribute("contenteditable", "false");
        return element;
    });
    const last = segments.at(-1);
    if (last && "text" in last && last.text.endsWith("\n")) {
        const tail = doc.createElement("br");
        tail.setAttribute(TAIL_ATTR, "");
        nodes.push(tail);
    }
    root.replaceChildren(...nodes);
}

/**
 * The offset of a DOM point in the field. A point inside a token is before it
 * at its start, else after it, unless `inToken` says which side to take.
 */
export function offsetOf(root: Node, node: Node, offset: number, inToken?: "before" | "after"): number {
    if (node === root) {
        let at = 0;
        for (let i = 0; i < offset && i < root.childNodes.length; i++) at += childLength(root.childNodes[i]!);
        return at;
    }
    // the child of the field the point is in
    let top: Node = node;
    while (top.parentNode && top.parentNode !== root) top = top.parentNode;
    if (top.parentNode !== root) return 0;
    let at = 0;
    for (const child of root.childNodes) {
        if (child === top) break;
        at += childLength(child);
    }
    if (top.nodeType === Node.TEXT_NODE) return at + Math.min(offset, childLength(top));
    if (isToken(top)) {
        if (inToken) return at + (inToken === "before" ? 0 : 1);
        return at + (offset === 0 && isFirstPoint(top, node) ? 0 : 1);
    }
    // an element the browser added: count what comes before the point inside it
    const range = root.ownerDocument!.createRange();
    range.setStart(top, 0);
    range.setEnd(node, offset);
    return at + readTokens(range.cloneContents()).reduce((sum, segment) => sum + ("token" in segment ? 1 : segment.text.length), 0);
}

/** Whether a DOM point at `node` is inside one of the field's tokens, where the browser takes no typing. */
export function isInToken(root: Node, node: Node): boolean {
    for (let at: Node | null = node; at && at !== root; at = at.parentNode) {
        if (at.parentNode === root) return isToken(at);
    }
    return false;
}

/** Whether `node` is the first place inside `top`: the start of a point there is the start of top. */
function isFirstPoint(top: Node, node: Node): boolean {
    for (let at: Node | null = node; at && at !== top; at = at.parentNode) {
        if (at.previousSibling) return false;
    }
    return true;
}

/**
 * The DOM point for an offset. Beside a token it is in the neighbouring
 * text when there is some, so the caret takes that text's line and style.
 */
export function pointAt(root: Node, offset: number): { node: Node; offset: number } {
    let at = 0;
    const children = root.childNodes;
    for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        if (isTail(child)) return { node: root, offset: i };
        const length = childLength(child);
        if (child.nodeType === Node.TEXT_NODE && offset <= at + length) return { node: child, offset: offset - at };
        if (offset === at) return { node: root, offset: i };
        if (offset < at + length) return { node: root, offset: i + 1 };
        at += length;
    }
    return { node: root, offset: children.length };
}
