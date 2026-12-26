// The editable's element: a <div> for each line, with a <span> for each run
// that looks the same.
import { ansiStyle, type AnsiLook, type AnsiShade } from "./ansi";
import { linesOf, type Cell } from "./cells";
import styles from "./index.module.css";

const looks = new WeakMap<Node, AnsiLook>();

export function draw(root: HTMLElement, cells: readonly Cell[], shades?: readonly AnsiShade[], defaultColor?: string) {
    root.replaceChildren(
        ...linesOf(cells).map((runs) => {
            const line = document.createElement("div");
            for (const { text, look } of runs) {
                const run = document.createElement("span");
                run.textContent = text;
                for (const [name, value] of Object.entries(ansiStyle({ ...look, color: look.color ?? defaultColor }, shades))) run.style.setProperty(name, String(value));
                if (look.hidden) run.className = styles.hidden!;
                looks.set(run, look);
                line.append(run);
            }
            // an empty line needs something to be as high as the others
            if (!runs.length) line.append(document.createElement("br"));
            return line;
        }),
    );
}

const texts = (line: Node) => {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const found: Text[] = [];
    while (walker.nextNode()) found.push(walker.currentNode as Text);
    return found;
};

const length = (text: string) => Array.from(text).length;

/** The cells, after the browser wrote into the element itself, as an input method has it do. */
export function read(root: HTMLElement): Cell[] {
    let look: AnsiLook = {};
    return Array.from(root.childNodes).flatMap((line, at) => {
        const cells: Cell[] = at ? [{ text: "\n", look: {} }] : [];
        for (const node of texts(line)) {
            look = (node.parentNode && looks.get(node.parentNode)) ?? look;
            cells.push(...Array.from(node.data, (text) => ({ text, look })));
        }
        return cells;
    });
}

/** A place in the element as an offset into the cells. */
export function offsetAt(root: HTMLElement, node: Node, offset: number): number {
    const range = document.createRange();
    let before = 0;
    for (const [at, line] of Array.from(root.childNodes).entries()) {
        if (node === root && offset <= at) return before;
        if (line.contains(node)) {
            range.setStart(line, 0);
            range.setEnd(node, offset);
            return before + length(range.toString());
        }
        before += length(line.textContent ?? "") + 1;
    }
    return Math.max(0, before - 1);
}

/** An offset into the cells as a place in the element. */
export function placeAt(root: HTMLElement, offset: number): [Node, number] {
    let left = offset;
    for (const line of root.childNodes) {
        const long = length(line.textContent ?? "");
        if (left > long) {
            left -= long + 1;
            continue;
        }
        for (const node of texts(line)) {
            const chars = Array.from(node.data);
            if (left <= chars.length) return [node, chars.slice(0, left).join("").length];
            left -= chars.length;
        }
        return [line, 0];
    }
    return [root, root.childNodes.length];
}
