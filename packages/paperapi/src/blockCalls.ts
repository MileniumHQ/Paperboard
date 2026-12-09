// How a block is called through the daemon: the request, how far it has come
// for a caller that listens, and its cancel once the caller stops waiting.
// blocksApi and a page's contract client both call through here; it isn't
// part of the API panels import.
import { newClientId } from "./channels";
import { debugErr } from "./debug";
import { getTransport } from "./ipc";

type Transport = ReturnType<typeof getTransport>;
// the calls each transport is hearing the progress of, by callId: one
// listener per transport for all of them while any call listens, so calls at
// once don't each subscribe, and a transport no call listens on holds nothing open
const progressListeners = new WeakMap<Transport, { heard: Map<string, (done: number) => void>; off: () => void }>();

function hearProgress(transport: Transport, callId: string, onProgress: (done: number) => void): () => void {
    let listening = progressListeners.get(transport);
    if (!listening) {
        const heard = new Map<string, (done: number) => void>();
        const off = transport.subscribeEvent("blocks:progress", ({ callId: id, progress }) => heard.get(id)?.(progress));
        listening = { heard, off };
        progressListeners.set(transport, listening);
    }
    const { heard, off } = listening;
    heard.set(callId, onProgress);
    return () => {
        heard.delete(callId);
        if (heard.size > 0 || progressListeners.get(transport) !== listening) return;
        progressListeners.delete(transport);
        off();
    };
}

export interface EntryCallOptions {
    computer?: string;
    onProgress?: (done: number) => void;
    /** milliseconds this caller waits before it cancels the call; null waits for the answer */
    timeoutMs: number | null;
    /** cancels the call when it aborts */
    signal?: AbortSignal;
}

/**
 * Calls a registry entry. A caller that stops waiting (its `timeoutMs`
 * passed, or its `signal` aborted) cancels the call: the daemon drops it, and
 * the block hears so through its own signal.
 */
export async function callEntry<T>(panelId: string, entry: string, request: unknown, options: EntryCallOptions): Promise<T> {
    const { signal, timeoutMs, onProgress } = options;
    if (timeoutMs !== null && !(Number.isFinite(timeoutMs) && timeoutMs > 0)) throw new RangeError(`A call waits a number of milliseconds over 0, or null for as long as it takes; got ${timeoutMs}`);
    signal?.throwIfAborted();
    const transport = getTransport(options.computer);
    await transport.ensureConnected();
    signal?.throwIfAborted();
    const callId = newClientId(panelId);
    const stopHearing = onProgress ? hearProgress(transport, callId, onProgress) : () => {};
    const answer = transport.call("blocks:call", { panelId, entry, request, callId, ...(onProgress ? { progress: true } : {}) }, null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopListening = () => {};
    const givenUp = new Promise<never>((_, reject) => {
        const giveUp = (why: unknown) => {
            // quiet: a cancel that can't be sent means the connection is gone, and the daemon drops the call with it
            transport.call("blocks:cancel", { callId }).catch((err: unknown) => debugErr(`cancelling ${panelId}:${entry}`, err));
            reject(why);
        };
        if (timeoutMs !== null) timer = setTimeout(() => giveUp(new Error(`The panel didn't answer in ${timeoutMs < 1000 ? `${timeoutMs} ms` : `${Math.round(timeoutMs / 1000)} s`}, so the call was cancelled`)), timeoutMs);
        if (signal) {
            const aborted = () => giveUp(signal.reason);
            signal.addEventListener("abort", aborted, { once: true });
            stopListening = () => signal.removeEventListener("abort", aborted);
        }
    });
    // quiet: a call given up on is refused by the daemon too, and that refusal has nobody to reach
    answer.catch(() => {});
    try {
        return (await Promise.race([answer, givenUp])).result as T;
    } finally {
        clearTimeout(timer);
        stopListening();
        stopHearing();
    }
}
