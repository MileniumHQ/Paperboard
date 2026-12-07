// In a browser tab, the browser's Back is the app's Back, as a phone's is:
// it closes a dialog, goes back in the panel, then to the launcher. Opening
// those doesn't change the address, so one entry of Paperboard's own sits on
// top of the page's: Back takes it off, Paperboard goes back a step, and the
// entry is put back. With nothing of Paperboard's to go back from, Back
// leaves the page as it would any other.

const GUARD = "paperboard:back";

const guarded = (state: unknown) => typeof state === "object" && state !== null && (state as Record<string, unknown>)[GUARD] === true;

/** Follows the browser's Back with `back`, which answers whether it went back in Paperboard. Returns the stop. */
export function followBrowserBack(back: () => boolean): () => void {
    // a reload keeps its place on the entry already there
    if (!guarded(history.state)) history.pushState({ [GUARD]: true }, "");
    const popped = (event: PopStateEvent) => {
        // Forward, back onto the entry: nothing to do
        if (guarded(event.state)) return;
        if (back()) history.pushState({ [GUARD]: true }, "");
        else history.back();
    };
    window.addEventListener("popstate", popped);
    return () => window.removeEventListener("popstate", popped);
}

/** What the system Back closes first: a dialog, or a place a page of the shell keeps (true when one did). */
export function backInShell(): boolean {
    const event = new Event(GUARD, { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
}
