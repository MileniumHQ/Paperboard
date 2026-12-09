// How a block is called through the daemon: the request, and how far it has
// come for a caller that listens. blocksApi and a page's contract client both
// call through here; it isn't part of the API panels import.
import { newClientId } from "./channels";
import { getTransport } from "./ipc";

type Transport = ReturnType<typeof getTransport>;
// the calls each transport is hearing the progress of, by progressId: one
// listener per transport for all of them while any call listens, so calls at
// once don't each subscribe, and a transport no call listens on holds nothing open
const progressListeners = new WeakMap<Transport, { heard: Map<string, (done: number) => void>; off: () => void }>();

function hearProgress(transport: Transport, progressId: string, onProgress: (done: number) => void): () => void {
    let listening = progressListeners.get(transport);
    if (!listening) {
        const heard = new Map<string, (done: number) => void>();
        const off = transport.subscribeEvent("blocks:progress", ({ progressId: id, progress }) => heard.get(id)?.(progress));
        listening = { heard, off };
        progressListeners.set(transport, listening);
    }
    const { heard, off } = listening;
    heard.set(progressId, onProgress);
    return () => {
        heard.delete(progressId);
        if (heard.size > 0 || progressListeners.get(transport) !== listening) return;
        progressListeners.delete(transport);
        off();
    };
}

/**
 * Calls a registry entry. `waitMs` is how long this caller waits before it
 * stops listening (a page's contract call; the entry may still finish);
 * left out, it waits for the answer.
 */
export async function callEntry<T>(panelId: string, entry: string, request: unknown, options?: { computer?: string; onProgress?: (done: number) => void; waitMs?: number | null }): Promise<T> {
    const transport = getTransport(options?.computer);
    await transport.ensureConnected();
    const onProgress = options?.onProgress;
    if (!onProgress) return (await transport.call("blocks:call", { panelId, entry, request }, options?.waitMs ?? null)).result as T;
    const progressId = newClientId(panelId);
    const stop = hearProgress(transport, progressId, onProgress);
    try {
        return (await transport.call("blocks:call", { panelId, entry, request, progressId }, options?.waitMs ?? null)).result as T;
    } finally {
        stop();
    }
}
