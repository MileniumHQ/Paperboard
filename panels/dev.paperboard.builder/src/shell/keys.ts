// The editor's undo keys: ⌘Z and ⇧⌘Z on a Mac, Ctrl+Z and Ctrl+Y (or
// Ctrl+Shift+Z) elsewhere, wherever the focus is but in a text field, which
// undoes its own typing, or a dialog or menu.
import { onCleanup } from "solid-js";
import type { Editor } from "../editor/store";
import { previewing } from "./view";

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** A shortcut's name as menus show it: "⌘Z" on a Mac, "Ctrl+Z" elsewhere; `shift` adds Shift. */
export const keyName = (key: string, shift = false) => (isMac() ? `${shift ? "⇧" : ""}⌘${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`);
/** the redo shortcut's name */
export const redoKey = () => (isMac() ? keyName("Z", true) : keyName("Y"));

const elsewhere = (target: EventTarget | null) =>
    target instanceof Element && target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='dialog'], [role='menu'], [role='menubar'], [role='listbox']") !== null;

/** Undoes and redoes `editor`'s changes from the keyboard while the calling component lives, unless `held` (its computer is away). */
export function useUndoKeys(editor: Editor, held: () => boolean): void {
    const onKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.altKey || !(isMac() ? e.metaKey : e.ctrlKey) || previewing() || held() || elsewhere(e.target)) return;
        const key = e.key.toLowerCase();
        const redo = key === "y" ? !isMac() && !e.shiftKey : key === "z" && e.shiftKey;
        if (key !== "z" && !redo) return;
        e.preventDefault();
        if (redo) editor.redo();
        else editor.undo();
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
}
