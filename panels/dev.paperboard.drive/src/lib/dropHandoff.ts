// Files dropped on the Drop files widget are added from Drive itself, which
// asks where they go. The widget holds them and offers them to the frames
// beside it in its window; Drive's page takes them once, whenever it is
// open, and says so. A Drive that opens later says it's ready, and is offered
// them then.
import type { PaperFileViewFiles } from "@mileniumhq/paperui";

const OFFER = "paperboard-drive:offer";
const READY = "paperboard-drive:ready";
const TAKEN = "paperboard-drive:taken";

export interface DropOffer {
    id: string;
    files: PaperFileViewFiles;
}

/** The frames beside this one in its window: the shell's other frames, the widgets' and the panels'. */
function besides(): Window[] {
    const parent = window.parent;
    if (parent === window) return [];
    return Array.from({ length: parent.frames.length }, (_, i) => parent.frames[i]!).filter((frame) => frame !== window);
}

function isOffer(data: unknown): data is { type: typeof OFFER } & DropOffer {
    if (typeof data !== "object" || data === null) return false;
    const { type, id, files } = data as { type?: unknown; id?: unknown; files?: Partial<PaperFileViewFiles> };
    return type === OFFER && typeof id === "string" && Array.isArray(files?.files) && Array.isArray(files?.folders);
}

/**
 * The widget's side: offers files until Drive takes them. `taken` runs once
 * Drive has them. Offering again replaces what wasn't taken yet.
 */
export function createDropOffers(taken: () => void) {
    let waiting: DropOffer | null = null;
    const offer = (to: Window) => waiting && to.postMessage({ type: OFFER, ...waiting }, "*");
    const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: unknown; id?: unknown } | null;
        if (!data || !waiting || !event.source) return;
        if (data.type === READY) offer(event.source as Window);
        else if (data.type === TAKEN && data.id === waiting.id) {
            waiting = null;
            taken();
        }
    };
    window.addEventListener("message", onMessage);
    return {
        offer(files: PaperFileViewFiles) {
            waiting = { id: crypto.randomUUID(), files };
            for (const frame of besides()) offer(frame);
        },
        /** whether files wait for Drive */
        waiting: () => waiting !== null,
        dispose: () => window.removeEventListener("message", onMessage),
    };
}

/** Drive's side: hears offers, takes each once, and says it's ready for any made before it opened. */
export function takeDropOffers(take: (files: PaperFileViewFiles) => void): () => void {
    const seen = new Set<string>();
    const onMessage = (event: MessageEvent) => {
        if (!isOffer(event.data) || !event.source) return;
        const { id, files } = event.data;
        (event.source as Window).postMessage({ type: TAKEN, id }, "*");
        if (seen.has(id)) return;
        seen.add(id);
        take(files);
    };
    window.addEventListener("message", onMessage);
    for (const frame of besides()) frame.postMessage({ type: READY }, "*");
    return () => window.removeEventListener("message", onMessage);
}
