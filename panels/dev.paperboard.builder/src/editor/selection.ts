// What can be done to the selection from anywhere: the canvas's keys and the
// top bar's Edit menu share these.
import { untrack } from "solid-js";
import { pathTo, removeNode } from "../lib/document";
import type { Editor } from "./store";

/** The selected node's parent, while something other than the page is selected. */
export function parentOfSelected(editor: Editor): string | undefined {
    const doc = editor.document();
    const id = editor.selected();
    if (!doc || id === undefined || id === doc.root.id) return undefined;
    return pathTo(doc, id)?.at(-2)?.id;
}

/** Selects the selected node's parent, and returns it: undefined when there was none. */
export function selectParent(editor: Editor): string | undefined {
    const parent = untrack(() => parentOfSelected(editor));
    if (parent !== undefined) editor.select(parent);
    return parent;
}

/** Deletes the selected node and selects its parent, and returns the parent: undefined when nothing was deleted. */
export function deleteSelected(editor: Editor): string | undefined {
    const parent = untrack(() => parentOfSelected(editor));
    const id = untrack(editor.selected);
    if (parent === undefined || id === undefined) return undefined;
    editor.apply((doc) => removeNode(doc, id));
    editor.select(parent);
    return parent;
}
