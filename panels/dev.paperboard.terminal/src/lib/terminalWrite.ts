import { t } from "../lang";

// the most characters (UTF-16 units) one term:write may carry; the daemon
// refuses a longer one (apps/daemon/src/rpc/terminal.ts)
const TERMINAL_WRITE_MAX = 64 * 1024;

// the most one write to a terminal may hold in all. Its pieces are all in
// flight at once, and the daemon closes a socket with over 1024 requests in
// flight, so a paste stays far below that: 256 pieces
const TERMINAL_PASTE_MAX = 256 * TERMINAL_WRITE_MAX;

const megabytes = (chars: number) => Math.round((chars / 1024 / 1024) * 10) / 10;

/** why `data` can't be written to a terminal, or null when it can */
export function writeRefusal(data: string): string | null {
    if (data.length <= TERMINAL_PASTE_MAX) return null;
    return t("screen.pasteTooBig", { size: megabytes(data.length), max: megabytes(TERMINAL_PASTE_MAX) });
}

/** `data` in pieces of at most `max` units, never splitting a surrogate pair */
function writeChunks(data: string, max = TERMINAL_WRITE_MAX): string[] {
    const chunks: string[] = [];
    let start = 0;
    while (data.length - start > max) {
        let end = start + max;
        const last = data.charCodeAt(end - 1);
        if (last >= 0xd800 && last <= 0xdbff) end--;
        chunks.push(data.slice(start, end));
        start = end;
    }
    chunks.push(data.slice(start));
    return chunks;
}

/**
 * Writes text of any length up to TERMINAL_PASTE_MAX to one of a computer's terminals. Text
 * longer than one write may carry goes as consecutive writes, all sent at
 * once so nothing typed meanwhile lands between them. Rejects with the
 * first refusal, and refuses an oversized paste before sending any of it.
 */
export async function writeTerminal(shells: { write(id: string, data: string): Promise<void> }, id: string, data: string): Promise<void> {
    const refusal = writeRefusal(data);
    if (refusal) throw new Error(refusal);
    await Promise.all(writeChunks(data).map((chunk) => shells.write(id, chunk)));
}
