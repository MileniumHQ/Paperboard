// What this window did to files, the last one first, so it can be taken
// back: ⌘Z, or Undo where it's offered.
import { createSignal } from "solid-js";
import { showError } from "@mileniumhq/paperui";

const KEPT = 50;

interface Done {
    /** what it was, as "Couldn't undo …" says it */
    what: string;
    undo: () => Promise<void>;
}

export type Undo = ReturnType<typeof createUndo>;

export function createUndo() {
    const [done, setDone] = createSignal<readonly Done[]>([]);
    const [busy, setBusy] = createSignal(false);

    async function take(one: Done) {
        if (busy() || !done().includes(one)) return;
        setBusy(true);
        setDone((all) => all.filter((other) => other !== one));
        try {
            await one.undo();
        } catch (err) {
            showError(`Couldn't undo ${one.what}`, err);
        } finally {
            setBusy(false);
        }
    }

    return {
        /** It was done, and can be taken back; what takes back exactly this, for an Undo button. */
        add(what: string, undo: () => Promise<void>): () => void {
            const one = { what, undo };
            setDone((all) => [...all, one].slice(-KEPT));
            return () => void take(one);
        },
        /** what the last one was, if there is one */
        last: () => done().at(-1)?.what ?? null,
        undo: () => {
            const one = done().at(-1);
            if (one) void take(one);
        },
    };
}
