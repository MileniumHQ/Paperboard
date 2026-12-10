// Downloads for the updaters, read and hashed in memory.
import { createHash } from "node:crypto";

const UPDATER_USER_AGENT = "Origami-Package-Updater/2.0";

// Every updater GET: the updater's User-Agent, a deadline that covers the
// body too (a stalled vendor fails the run instead of hanging it), and a
// failed status thrown with the URL.
async function get(url: string, fetchFn: typeof fetch, timeoutMs: number, headers: Record<string, string> = {}): Promise<Response> {
    const res = await fetchFn(url, {
        headers: { "User-Agent": UPDATER_USER_AGENT, ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`GET ${url} failed: ${res.status} ${res.statusText}`);
    return res;
}

export async function fetchBytes(url: string, fetchFn: typeof fetch, timeoutMs: number, headers: Record<string, string> = {}): Promise<Buffer> {
    return Buffer.from(await (await get(url, fetchFn, timeoutMs, headers)).arrayBuffer());
}

export async function fetchJson<T>(url: string, fetchFn: typeof fetch = fetch, headers: Record<string, string> = {}): Promise<T> {
    return (await (await get(url, fetchFn, 30_000, { Accept: "application/json", ...headers })).json()) as T;
}

export async function fetchText(url: string, fetchFn: typeof fetch = fetch): Promise<string> {
    return (await get(url, fetchFn, 30_000)).text();
}

export async function fetchHashed(url: string, fetchFn: typeof fetch, timeoutMs: number): Promise<{ sha256: string; size: number }> {
    const bytes = await fetchBytes(url, fetchFn, timeoutMs);
    return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.byteLength };
}
