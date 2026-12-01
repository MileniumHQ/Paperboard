// What was copied or cut on this page, for pasting into any place. The
// system's clipboard is told its names, so files copied elsewhere since then
// are what a paste pastes.
import { createSignal } from "solid-js";
import type { PaperFileViewDropEffect } from "@mileniumhq/paperui";
import { baseOf, outermost } from "./lib/contract";

export interface Clip {
    /** the key of the place they are in */
    from: string;
    paths: readonly string[];
    /** cut ones move when they're pasted */
    effect: PaperFileViewDropEffect;
}

export type Clipboard = ReturnType<typeof createClipboard>;

export function createClipboard() {
    const [clip, setClip] = createSignal<Clip | null>(null);
    const textOf = (one: Clip) => one.paths.map(baseOf).join("\n");
    return {
        clip,
        /** Copies or cuts; `event` is the system's, when it was asked for with keys. */
        put(next: Clip, event?: ClipboardEvent) {
            const one = { ...next, paths: outermost(next.paths) };
            setClip(one);
            if (event?.clipboardData) {
                event.clipboardData.setData("text/plain", textOf(one));
                event.preventDefault();
                return;
            }
            // quiet: from a menu a page may not be allowed the system's clipboard, and the files still paste here
            navigator.clipboard?.writeText(textOf(one)).catch((err) => console.warn("[drive] the system's clipboard wasn't told:", err));
        },
        clear: () => setClip(null),
        /** what of a place was cut, and waits to be pasted */
        cutFrom: (place: string) => {
            const one = clip();
            return one?.effect === "move" && one.from === place ? one.paths : [];
        },
    };
}
