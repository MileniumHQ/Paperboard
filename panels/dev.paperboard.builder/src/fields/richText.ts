// Pure conversions between Builder's RichText segments and a contenteditable
// DOM tree, plus `{` value-picker trigger matching. Kept free of browser
// globals so bun tests can exercise every round trip directly.
import type { RichText, TextSegment, ValueDefinition } from "../lib/contract";

export const CHIP_ATTR = "data-value-chip";
export const SENTINEL_ATTR = "data-sentinel";

const BLOCK_TAGS = new Set(["DIV", "P", "LI"]);
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** Minimal DOM shape read by domToRichText; satisfied by real Node/Element and test doubles. */
export interface RichTextDomNode {
    readonly nodeType: number;
    readonly nodeValue: string | null;
    readonly childNodes: ArrayLike<RichTextDomNode>;
    readonly tagName?: string;
    getAttribute?: (name: string) => string | null;
}

/** Minimal writable container and factory used by renderRichTextToDom. */
export interface RichTextDomContainer<N = Node> {
    replaceChildren(...nodes: N[]): void;
}

export interface RichTextDomFactory<N = Node> {
    createTextNode(data: string): N;
    createElement(tagName: string): N & { setAttribute(name: string, value: string): void };
}

/** Merges adjacent text segments and drops empty text segments. */
export function normalizeRichText(segments: readonly TextSegment[]): RichText {
    const out: RichText = [];
    for (const seg of segments) {
        if ("text" in seg) {
            if (seg.text === "") continue;
            const prev = out[out.length - 1];
            if (prev && "text" in prev) prev.text += seg.text;
            else out.push({ text: seg.text });
        } else {
            out.push({ value: seg.value });
        }
    }
    return out;
}

/** Structural equality of two RichText values after normalization. */
export function richTextEqual(a: readonly TextSegment[], b: readonly TextSegment[]): boolean {
    const na = normalizeRichText(a);
    const nb = normalizeRichText(b);
    if (na.length !== nb.length) return false;
    for (let i = 0; i < na.length; i++) {
        const sa = na[i]!;
        const sb = nb[i]!;
        if ("text" in sa) {
            if (!("text" in sb) || sa.text !== sb.text) return false;
        } else {
            if ("text" in sb || sa.value !== sb.value) return false;
        }
    }
    return true;
}

function endsWithNewline(segments: readonly TextSegment[]): boolean {
    for (let i = segments.length - 1; i >= 0; i--) {
        const seg = segments[i]!;
        if ("text" in seg) {
            if (seg.text.length > 0) return seg.text.endsWith("\n");
        } else {
            return false;
        }
    }
    return false;
}

/** Reads a contenteditable root into a normalized RichText array. */
export function domToRichText(root: RichTextDomNode, options?: { multiline?: boolean }): RichText {
    const multiline = Boolean(options?.multiline);
    const raw: TextSegment[] = [];

    const walk = (parent: RichTextDomNode, isRoot: boolean) => {
        const count = parent.childNodes.length;
        for (let i = 0; i < count; i++) {
            const child = parent.childNodes[i]!;
            if (child.nodeType === TEXT_NODE) {
                let text = (child.nodeValue ?? "").replace(/\u200B/g, "").replace(/\r\n?/g, "\n");
                if (!multiline) text = text.replace(/\n+/g, " ");
                if (text !== "") raw.push({ text });
                continue;
            }
            if (child.nodeType !== ELEMENT_NODE) continue;

            const chip = child.getAttribute?.(CHIP_ATTR);
            if (chip !== null && chip !== undefined) {
                raw.push({ value: chip });
                continue;
            }
            if (child.getAttribute?.(SENTINEL_ATTR) === "true") continue;

            const tag = (child.tagName ?? "").toUpperCase();
            if (tag === "BR") {
                if (!multiline) continue;
                // A lone <br> inside an otherwise empty root or block is the browser's caret placeholder.
                if (count === 1) continue;
                // A trailing <br> right after another <br> or at the end of a block is also a placeholder.
                if (!isRoot && i === count - 1) continue;
                raw.push({ text: "\n" });
                continue;
            }

            if (BLOCK_TAGS.has(tag)) {
                if (multiline && raw.length > 0) {
                    raw.push({ text: "\n" });
                } else if (!multiline && raw.length > 0) {
                    raw.push({ text: " " });
                }
                walk(child, false);
                continue;
            }

            walk(child, false);
        }
    };

    walk(root, true);
    return normalizeRichText(raw);
}

/** Renders normalized RichText into a DOM container using the caller's chip builder. */
export function renderRichTextToDom<N = Node>(
    container: RichTextDomContainer<N>,
    segments: readonly TextSegment[],
    createChip: (valueName: string) => N,
    factory: RichTextDomFactory<N>,
    options?: { multiline?: boolean },
): void {
    const normalized = normalizeRichText(segments);
    const nodes: N[] = [];
    for (const seg of normalized) {
        if ("text" in seg) {
            nodes.push(factory.createTextNode(seg.text));
        } else {
            nodes.push(createChip(seg.value));
        }
    }
    if (options?.multiline && endsWithNewline(normalized)) {
        const sentinel = factory.createElement("br");
        sentinel.setAttribute(SENTINEL_ATTR, "true");
        nodes.push(sentinel);
    }
    container.replaceChildren(...nodes);
}

/** Converts a copied DOM fragment to clean plain text (chips become `{name}`). */
export function richTextToPlainText(segments: readonly TextSegment[]): string {
    return normalizeRichText(segments)
        .map((seg) => ("text" in seg ? seg.text : `{${seg.value}}`))
        .join("");
}

/**
 * Finds an open `{query` trigger immediately before the caret inside a text node.
 * Returns null if no unclosed `{` is active before the caret.
 */
export function findValueTrigger(textBeforeCaret: string): { start: number; query: string } | null {
    const idx = textBeforeCaret.lastIndexOf("{");
    if (idx === -1) return null;
    const after = textBeforeCaret.slice(idx + 1);
    if (after.includes("}") || after.includes("\n")) return null;
    return { start: idx, query: after };
}

/** Filters page values by case-insensitive substring match on the value name. */
export function filterValues(values: readonly ValueDefinition[], query: string): ValueDefinition[] {
    const q = query.toLowerCase();
    if (q === "") return [...values];
    return values.filter((v) => v.name.toLowerCase().includes(q));
}
