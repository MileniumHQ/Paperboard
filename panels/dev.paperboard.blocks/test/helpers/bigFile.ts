// A file bigger than one daemon message (20 MB) carries, for the tests that
// hand one through a flow: made as it's read, never held whole, and how its
// size and digest are checked as it's read back.
import { createHash } from "node:crypto";

/** How big it is: past the 20 MB one message carries. */
export const BIG_FILE_BYTES = 24 * 1024 * 1024 + 7;
/** Its bytes, a megabyte at a time, made as they're read. */
export function bigFile(): ReadableStream<Uint8Array> {
    let sent = 0;
    return new ReadableStream({
        pull(out) {
            if (sent >= BIG_FILE_BYTES) return out.close();
            const chunk = new Uint8Array(Math.min(1 << 20, BIG_FILE_BYTES - sent));
            for (let i = 0; i < chunk.length; i++) chunk[i] = (sent + i) % 251;
            sent += chunk.length;
            out.enqueue(chunk);
        },
    });
}

/** A stream's size and SHA-256, as Measure gives them. */
export async function measure(bytes: ReadableStream<Uint8Array>): Promise<string> {
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of bytes) {
        size += chunk.length;
        hash.update(chunk);
    }
    return `${size}:${hash.digest("hex")}`;
}
