// Bounded registry JSON fetch: no unbounded downloads, no hanging lookups.
// Kept transport-free so the Origami-served panel library can reuse the
// exact same bound as the shell's registry reads.

// the index is screen-printer-sized metadata, never more than 1MB
export const REGISTRY_INDEX_MAX_BYTES = 1024 * 1024;
export const REGISTRY_INDEX_TIMEOUT_MS = 10_000;

// The registry names what went wrong in a small {"error": "..."} body (a
// record it can't read, say); carry that reason instead of a bare status.
// Only a declared, small body is read, and only a well-formed JSON string.
const REFUSAL_MAX_BYTES = 4096;
async function registryRefusal(res: Response): Promise<string> {
    const declared = Number(res.headers.get("content-length"));
    if (!Number.isFinite(declared) || declared <= 0 || declared > REFUSAL_MAX_BYTES) return "";
    // quiet: the status says it was refused, with or without the reason
    const body = await res.text().catch(() => "");
    const match = /"error"\s*:\s*("(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")/.exec(body);
    return match ? `: ${JSON.parse(match[1]) as string}` : "";
}

// "Failed to fetch", "fetch failed" and "signal is aborted without reason"
// name no server and no way on
function unreachable(timedOut: boolean, cause: unknown): Error {
    const what = timedOut ? "Paperboard's registry didn't answer in time." : "Couldn't reach Paperboard's registry.";
    return new Error(`${what} Check the internet connection and try again.`, { cause });
}

export async function fetchRegistryJson(
    url: string,
    timeoutMs = REGISTRY_INDEX_TIMEOUT_MS,
    maxBytes = REGISTRY_INDEX_MAX_BYTES,
): Promise<Record<string, any>> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);
    const cutOff = (err: unknown): never => {
        throw unreachable(timedOut, err);
    };
    try {
        const res = await fetch(url, {
            signal: controller.signal,
        }).catch(cutOff);
        if (!res.ok) {
            // the status rides along: a 404 means the registry has no such record
            throw Object.assign(new Error(`Registry returned HTTP ${res.status}${await registryRefusal(res)}`), { status: res.status });
        }
        // bound at the stream boundary: a declared Content-Length over the
        // cap is refused before a single byte is buffered
        const declared = Number(res.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > maxBytes) {
            controller.abort();
            throw new Error(
                `Registry index exceeds ${maxBytes} bytes; refusing to parse`,
            );
        }
        let blob: Blob;
        if (res.body) {
            // streamed reads abort the moment the accumulated bytes exceed
            // the cap — a lying Content-Length or missing header cannot
            // balloon memory behind the fetch's back
            const reader = res.body.getReader();
            const chunks: Uint8Array[] = [];
            let received = 0;
            while (true) {
                const { done, value } = await reader.read().catch(cutOff);
                if (done) break;
                received += value.byteLength;
                if (received > maxBytes) {
                    controller.abort();
                    throw new Error(
                        `Registry index exceeds ${maxBytes} bytes; refusing to parse`,
                    );
                }
                chunks.push(value);
            }
            blob = new Blob(chunks as BlobPart[], { type: "application/json" });
        } else {
            blob = await res.blob().catch(cutOff);
            if (blob.size > maxBytes) {
                throw new Error(
                    `Registry index exceeds ${maxBytes} bytes; refusing to parse`,
                );
            }
        }
        const text = await blob.text();
        try {
            return JSON.parse(text) as Record<string, any>;
        } catch (err) {
            // a network's sign-in page answers for every address
            throw new Error("Paperboard's registry answered with something that can't be read. This network may have a sign-in page to get past first.", { cause: err });
        }
    } finally {
        clearTimeout(timer);
    }
}
