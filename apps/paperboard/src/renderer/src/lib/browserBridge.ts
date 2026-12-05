// Browser-mode stand-in for the Electron preload bridge: the same wire
// (ShellWire in shared/shellContract.ts), carried over the host's HTTP
// bridge (src/main/browserHost.ts) instead of IPC. Invokes reject with the
// handler's message exactly like a failed ipcRenderer.invoke.
import type { ShellWire } from "../../../shared/shellContract";
import { BRIDGE_KEY_HEADER, BRIDGE_KEY_PARAM } from "../../../shared/browserBridgeKey";

// localStorage is this origin's alone (its port included), unlike the cookie
const BRIDGE_KEY_STORE = "paperboard.bridgeKey";
// a probe any signed-in tab may make: whether the host takes a key
const KEY_CHECK = "/_shell/invoke/app-version";
// an events stream the host closed is opened again after this, and after
// twice as long each time the host can't be reached, up to the cap
const EVENTS_REOPEN_MS = 2_000;
const EVENTS_REOPEN_MAX_MS = 30_000;

/** The key every /_shell/ call and panel document carries besides the
 * cookie, as this origin keeps it for all its tabs. Null before this
 * browser signs in. */
export function bridgeKey(): string | null {
    return localStorage.getItem(BRIDGE_KEY_STORE);
}

/** the address with this origin's key in its query */
export const keyed = (url: string): string => {
    const target = new URL(url, location.origin);
    target.searchParams.set(BRIDGE_KEY_PARAM, bridgeKey() ?? "");
    return target.href;
};

let adopted: Promise<void> | null = null;

/** Sign-in lands on the shell with the key in the fragment. It leaves the
 * address bar at once, and is kept only when the host takes it: any site can
 * open this address with a fragment of its own, and that must not replace
 * the key the other tabs use. Every bridge call waits for this. */
export function bridgeKeyAdopted(): Promise<void> {
    adopted ??= (async () => {
        const given = new URLSearchParams(location.hash.slice(1)).get(BRIDGE_KEY_PARAM);
        if (!given) return;
        history.replaceState(history.state, "", location.pathname + location.search);
        const check = await fetch(KEY_CHECK, { method: "POST", headers: { "Content-Type": "application/json", [BRIDGE_KEY_HEADER]: given }, body: "{}" });
        if (check.ok) localStorage.setItem(BRIDGE_KEY_STORE, given);
        else if (check.status !== 401) throw new Error(`Paperboard couldn't check this tab's sign-in: HTTP ${check.status} ${await check.text()}`);
    })();
    return adopted;
}

/** after signing out: the key of a session that's gone */
export function forgetBridgeKey(): void {
    localStorage.removeItem(BRIDGE_KEY_STORE);
}

/** the headers of a call to the host's /_shell/ bridge */
export async function bridgeHeaders(contentType = "application/json"): Promise<Record<string, string>> {
    await bridgeKeyAdopted();
    return { "Content-Type": contentType, [BRIDGE_KEY_HEADER]: bridgeKey() ?? "" };
}

type Listener = (payload: unknown) => void;

async function post(kind: "invoke" | "send", channel: string, args: unknown): Promise<Response> {
    const res = await fetch(`/_shell/${kind}/${encodeURIComponent(channel)}`, {
        method: "POST",
        headers: await bridgeHeaders(),
        body: JSON.stringify({ args }),
    });
    if (res.status === 401) {
        // the session ended (expired, or signed out in another tab): the
        // signed-out page says how to get back in
        location.assign("/signed-out.html?reason=ended");
    }
    if (!res.ok) {
        throw new Error(`[shell] ${channel} failed: HTTP ${res.status} ${await res.text()}`);
    }
    return res;
}

export function createBrowserBridge(): ShellWire {
    // the sign-in fragment leaves the address bar as the shell starts
    bridgeKeyAdopted().catch((err) => {
        // quiet: every bridge call waits for this and fails with its error
        void err;
    });
    const listeners = new Map<string, Set<Listener>>();
    let source: EventSource | null = null;
    // a call waits for the pushes to be heard, so what changes after its
    // answer isn't missed
    let listening: Promise<void> | null = null;

    const hear = (opened: EventSource, channel: string) =>
        opened.addEventListener(channel, (message) => {
            let payload: unknown;
            try {
                payload = JSON.parse((message as MessageEvent).data);
            } catch (err) {
                // quiet: dev browser mode only: a malformed event from the dev server has no action to fail
                console.error(`[shell] unreadable ${channel} event:`, err);
                return;
            }
            for (const listener of listeners.get(channel) ?? []) listener(payload);
        });

    // The stream is opened with the key of its moment. When the host closes
    // it (a refused key, after this browser signed in again), it opens again
    // with the key this origin has now; a probe first sends a tab whose
    // session ended to the signed-out page.
    // tries until the host answers: a 401 has gone to the signed-out page
    const reopen = (delay: number) =>
        setTimeout(() => {
            post("invoke", "app-version", undefined).then(open, (err) => {
                // quiet: the stream comes back on the next try; meanwhile every call the shell makes fails loudly with the same cause
                console.error("[shell] the events stream is closed, trying again:", err);
                reopen(Math.min(delay * 2, EVENTS_REOPEN_MAX_MS));
            });
        }, delay);

    const open = () => {
        listening = bridgeKeyAdopted().then(
            () =>
                new Promise<void>((resolve) => {
                    const opened = (source = new EventSource(keyed("/_shell/events")));
                    for (const channel of listeners.keys()) hear(opened, channel);
                    opened.addEventListener("open", () => resolve(), { once: true });
                    opened.addEventListener("error", () => {
                        resolve();
                        if (opened.readyState === EventSource.CLOSED) reopen(EVENTS_REOPEN_MS);
                    });
                }),
        );
    };

    return {
        async invoke(channel, args) {
            await listening;
            const res = await post("invoke", channel, args);
            const body = (await res.json()) as { ok: boolean; result?: unknown; error?: string };
            if (!body.ok) throw new Error(body.error || `${channel} failed`);
            return body.result;
        },
        send(channel, args) {
            // quiet: send() mirrors ipcRenderer.send, which has no answer to fail with; dev browser mode only
            void post("send", channel, args).catch((err) => console.error(err));
        },
        on(channel, listener) {
            let set = listeners.get(channel);
            if (!set) {
                listeners.set(channel, (set = new Set()));
                if (!listening) open();
                else if (source) hear(source, channel);
            }
            set.add(listener);
            return () => {
                set.delete(listener);
            };
        },
    };
}
