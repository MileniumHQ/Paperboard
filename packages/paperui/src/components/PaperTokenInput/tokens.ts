// PaperTokenInput's text: literal pieces and tokens, where a token counts as
// one character. Every edit is an offset range replaced by new pieces, the
// way a plain string is edited, so the field can apply any edit the browser
// asks for without touching its DOM first.

/** A piece of token text: literal text, or a token shown in its place. */
export type PaperTokenSegment = { text: string } | { token: string };
/** Text mixed with tokens. */
export type PaperTokenText = PaperTokenSegment[];

/** What a token counts as in an offset: one character. */
const TOKEN_LENGTH = 1;

/** Merges neighbouring text and drops empty text, so equal text has one form. */
export function normalizeTokens(segments: readonly PaperTokenSegment[]): PaperTokenText {
    const out: PaperTokenText = [];
    for (const segment of segments) {
        if ("token" in segment) {
            out.push({ token: segment.token });
            continue;
        }
        if (segment.text === "") continue;
        const last = out.at(-1);
        if (last && "text" in last) out[out.length - 1] = { text: last.text + segment.text };
        else out.push({ text: segment.text });
    }
    return out;
}

const segmentLength = (segment: PaperTokenSegment) => ("token" in segment ? TOKEN_LENGTH : segment.text.length);

/** How many characters the text is, a token counting as one. */
export function tokenTextLength(segments: readonly PaperTokenSegment[]): number {
    let length = 0;
    for (const segment of segments) length += segmentLength(segment);
    return length;
}

/** The text between two offsets. */
export function sliceTokens(segments: readonly PaperTokenSegment[], from: number, to: number): PaperTokenText {
    const out: PaperTokenText = [];
    let at = 0;
    for (const segment of segments) {
        const length = segmentLength(segment);
        const start = Math.max(from, at);
        const end = Math.min(to, at + length);
        if (start < end) out.push("token" in segment ? { token: segment.token } : { text: segment.text.slice(start - at, end - at) });
        at += length;
    }
    return normalizeTokens(out);
}

/** The text with the range from..to replaced by `insert`. */
export function spliceTokens(segments: readonly PaperTokenSegment[], from: number, to: number, insert: readonly PaperTokenSegment[]): PaperTokenText {
    const length = tokenTextLength(segments);
    return normalizeTokens([...sliceTokens(segments, 0, from), ...insert, ...sliceTokens(segments, to, length)]);
}

/** Whether two texts say the same thing. */
export function tokensEqual(a: readonly PaperTokenSegment[], b: readonly PaperTokenSegment[]): boolean {
    const na = normalizeTokens(a);
    const nb = normalizeTokens(b);
    return (
        na.length === nb.length &&
        na.every((segment, i) => {
            const other = nb[i]!;
            return "token" in segment ? "token" in other && other.token === segment.token : "text" in other && other.text === segment.text;
        })
    );
}

/** The text as plain characters, each token written `{token}`. */
export function tokensToPlainText(segments: readonly PaperTokenSegment[]): string {
    return segments.map((segment) => ("token" in segment ? `{${segment.token}}` : segment.text)).join("");
}

/** Reads token text written by another field (the clipboard's JSON form); null when it isn't token text. */
export function parseTokenText(json: string): PaperTokenText | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(json);
    } catch {
        // quiet: anything that doesn't parse is pasted as plain text instead
        return null;
    }
    if (!Array.isArray(parsed)) return null;
    const out: PaperTokenText = [];
    for (const item of parsed as unknown[]) {
        if (typeof item !== "object" || item === null) return null;
        const record = item as Record<string, unknown>;
        if (typeof record.text === "string") out.push({ text: record.text });
        else if (typeof record.token === "string") out.push({ token: record.token });
        else return null;
    }
    return normalizeTokens(out);
}

/** The opening of a token search: `{` and what follows it up to the caret. */
export interface TokenTrigger {
    /** the offset of the `{` */
    start: number;
    /** what is typed after it */
    query: string;
}

/**
 * The `{` search the caret is in, if any: a `{` earlier in the same run of
 * text, with no `}` or line break between it and the caret.
 */
export function findTokenTrigger(segments: readonly PaperTokenSegment[], caret: number): TokenTrigger | null {
    let at = 0;
    for (const segment of segments) {
        const length = segmentLength(segment);
        if ("text" in segment && caret > at && caret <= at + length) {
            const before = segment.text.slice(0, caret - at);
            const open = before.lastIndexOf("{");
            if (open === -1) return null;
            const query = before.slice(open + 1);
            if (query.includes("}") || query.includes("\n")) return null;
            return { start: at + open, query };
        }
        at += length;
    }
    return null;
}
