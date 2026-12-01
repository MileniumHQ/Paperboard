// How keys are named and read on this device.
export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
/** whether the key that begins a shortcut is held: ⌘, or Ctrl off a Mac */
export const mod = (e: KeyboardEvent) => (isMac() ? e.metaKey : e.ctrlKey);
/** Up to the enclosing folder: Backspace, or ↑ with Alt or the platform's own key. */
export const isGoUp = (e: KeyboardEvent) => (e.key === "ArrowUp" && (mod(e) || e.altKey)) || (e.key === "Backspace" && !e.metaKey && !e.ctrlKey);
export const keyName = (key: string) => (isMac() ? `⌘${key.replace("Shift+", "⇧")}` : `Ctrl+${key}`);
/** whether someone is typing, or something over the page has the keyboard */
export const elsewhere = (target: EventTarget | null) => target instanceof Element && target.closest("input:not([type=radio], [type=checkbox]), textarea, [contenteditable], [role=dialog]") !== null;
