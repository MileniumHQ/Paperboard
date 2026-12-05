// Browser-mode stand-in for the Electron preload bridge: the same wire
// (ShellWire in shared/shellContract.ts), carried over the host's HTTP
// bridge (src/main/browserHost.ts) instead of IPC. Invokes reject with the
// handler's message exactly like a failed ipcRenderer.invoke.
import type { ShellWire } from "../../../shared/shellContract";
import { BRIDGE_KEY_HEADER, BRIDGE_KEY_PARAM } from "../../../shared/browserBridgeKey";

// localStorage is this origin's alone (its port included), unlike the cookie
const BRIDGE_KEY_STORE = "paperboard.bridgeKey";

/** The key every /_shell/ call carries besides the cookie. Sign-in lands on
 * the shell with it in the fragment; it's kept for this origin's other tabs
 * and taken out of the address bar. Null before this browser signs in. */
export function bridgeKey(): string | null {
    const given = new URLSearchParams(location.hash.slice(1)).get(BRIDGE_KEY_PARAM);
    if (given) {
        localStorage.setItem(BRIDGE_KEY_STORE, given);
        history.replaceState(history.state, "", location.pathname + location.search);
    }
    return localStorage.getItem(BRIDGE_KEY_STORE);
}

/** after signing out: the key of a session that's gone */
export function forgetBridgeKey(): void {
    localStorage.removeItem(BRIDGE_KEY_STORE);
}

/** the headers of a JSON call to the host's /_shell/ bridge */
export function bridgeHeaders(contentType = "application/json"): Record<string, string> {
    return { "Content-Type": contentType, [BRIDGE_KEY_HEADER]: bridgeKey() ?? "" };
}

type Listener = (payload: unknown) => void;

async function post(kind: "invoke" | "send", channel: string, args: unknown): Promise<Response> {
    const res = await fetch(`/_shell/${kind}/${encodeURIComponent(channel)}`, {
        method: "POST",
        headers: bridgeHeaders(),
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
    const listeners = new Map<string, Set<Listener>>();
    let source: EventSource | null = null;
    // a call waits for the pushes to be heard, so what changes after its
    // answer isn't missed
    let listening: Promise<void> | null = null;

    const attach = (channel: string) => {
        if (!source) {
            const opened = (source = new EventSource(`/_shell/events?${new URLSearchParams({ [BRIDGE_KEY_PARAM]: bridgeKey() ?? "" })}`));
            listening = new Promise((resolve) => {
                opened.addEventListener("open", () => resolve(), { once: true });
                opened.addEventListener("error", () => resolve(), { once: true });
            });
        }
        source.addEventListener(channel, (message) => {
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
                attach(channel);
            }
            set.add(listener);
            return () => {
                set.delete(listener);
            };
        },
    };
}
