// What the built-in blocks do that isn't a few lines of arithmetic: web
// requests, time, positions in lists and text. Pure functions the
// interpreter calls; each throws a plain Error the interpreter pins on the
// block that asked.
import { runStopped } from "./failure";
import { blockFile, errorMessage, isMediaType } from "@mileniumhq/paperapi";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

/** The longest a web request may take, in milliseconds; a file may take longer, for as long as its bytes keep coming. */
export const WEB_TIMEOUT_MS = 30_000;
/** The most a web request may answer with, in characters. */
export const WEB_MAX_CHARS = 5_000_000;

/**
 * https anywhere, plain http only to this machine.
 */
export function webRefusal(raw: string): string | null {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return t("blockFunctions.notAddress", { address: raw.length > 80 ? `${raw.slice(0, 80)}…` : raw });
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol === "http:") {
        return host === "localhost" || host === "127.0.0.1" || host === "[::1]" ? null : t("blockFunctions.plainHttp", { host });
    }
    if (url.protocol !== "https:") return t("blockFunctions.httpsOnly", { protocol: url.protocol });
    return null;
}

export type WebAnswer = "TEXT" | "JSON" | "FILE";

/** What a downloaded file is called: the name its answer gives, or the last part of its address. */
function fileNameOf(url: string, response: Response): string {
    const disposition = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(response.headers.get("content-disposition") ?? "");
    const given = disposition?.[1] ?? new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    let name = given;
    try {
        name = decodeURIComponent(given);
    } catch {
        name = given; // quiet: a name that isn't percent-encoded is its own name
    }
    return name.trim() || new URL(url).hostname;
}

/** The answer's text, or null once it runs past `max` characters: what is past that is not read. */
async function textUpTo(response: Response, max: number): Promise<string | null> {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        text += decoder.decode(value, { stream: true });
        if (text.length > max) {
            await reader.cancel();
            return null;
        }
    }
}

/**
 * Fetches a URL and reads the answer as text, JSON or a file; a non-2xx
 * answer fails, and so does text longer than WEB_MAX_CHARS. A file goes
 * to this computer's daemon as it arrives, however big it is.
 */
export async function web(method: "GET" | "POST", url: string, body: unknown, answer: WebAnswer, signal: AbortSignal): Promise<unknown> {
    const refused = webRefusal(url);
    if (refused) throw new Error(refused);
    // the time runs from the start; for a file, from the last bytes that came
    const timeout = new AbortController();
    let timer = setTimeout(() => timeout.abort(), WEB_TIMEOUT_MS);
    const stillComing = () => {
        clearTimeout(timer);
        timer = setTimeout(() => timeout.abort(), WEB_TIMEOUT_MS);
    };
    let answered = false;
    // a stop or the time running out says so, whether it came while asking or while reading
    const failed = (err: unknown) => {
        if (signal.aborted) return new Error(runStopped());
        if (timeout.signal.aborted) return new Error(answered ? t("blockFunctions.sentNothing", { url, seconds: String(WEB_TIMEOUT_MS / 1000) }) : t("blockFunctions.noAnswer", { url, seconds: String(WEB_TIMEOUT_MS / 1000) }));
        return new Error(t("blockFunctions.failed", { method, url, error: errorMessage(err) }));
    };
    try {
        let response: Response;
        let text: string | null = "";
        try {
            response = await fetch(url, {
                method,
                signal: AbortSignal.any([signal, timeout.signal]),
                ...(method === "POST" ? { body: JSON.stringify(body ?? null), headers: { "content-type": "application/json" } } : {}),
            });
            answered = true;
            if (!response.ok) await response.body?.cancel();
            else if (answer === "FILE") {
                // from the answer on, the time runs from the last bytes that came
                stillComing();
                const given = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
                const bytes = (response.body ?? new Blob().stream()).pipeThrough(
                    new TransformStream<Uint8Array, Uint8Array>({
                        transform(chunk, out) {
                            stillComing();
                            out.enqueue(chunk);
                        },
                    }),
                );
                return await blockFile(fileNameOf(url, response), isMediaType(given) ? given : "application/octet-stream", bytes);
            } else text = await textUpTo(response, WEB_MAX_CHARS);
        } catch (err) {
            throw failed(err);
        }
        if (!response.ok) throw new Error(t("blockFunctions.answered", { method, url, status: String(response.status), text: response.statusText }).trim());
        if (text === null) throw new Error(t("blockFunctions.tooLong", { url, max: String(WEB_MAX_CHARS) }));
        if (answer === "TEXT") return text;
        try {
            return JSON.parse(text);
        } catch (err) {
            throw new Error(t("blockFunctions.notJson", { url, error: errorMessage(err) }));
        }
    } finally {
        clearTimeout(timer);
    }
}

const UNIT_MS = { SECONDS: 1000, MINUTES: 60_000, HOURS: 3_600_000, DAYS: 86_400_000 } as const;
export type TimeUnit = keyof typeof UNIT_MS;

export function unitMs(unit: string): number {
    const ms = UNIT_MS[unit as TimeUnit];
    if (!ms) throw new Error(`Unknown unit ${unit}`);
    return ms;
}

function dateOf(timestamp: number): Date {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) throw new Error(t("blockFunctions.notMoment", { timestamp: String(timestamp) }));
    return date;
}

/** A timestamp as people read it, in this computer's time zone. */
export function formatTime(timestamp: number, format: string): string {
    const date = dateOf(timestamp);
    switch (format) {
        case "DATE":
            return date.toLocaleDateString(currentLanguage(), { dateStyle: "medium" });
        case "TIME":
            return date.toLocaleTimeString(currentLanguage(), { timeStyle: "short" });
        case "DATETIME":
            return date.toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" });
        case "WEEKDAY":
            return date.toLocaleDateString(currentLanguage(), { weekday: "long" });
        case "ISO":
            return date.toISOString();
    }
    throw new Error(`Unknown format ${format}`);
}

/** One part of a timestamp, in this computer's time zone. */
export function timePart(timestamp: number, part: string): number {
    const date = dateOf(timestamp);
    switch (part) {
        case "YEAR":
            return date.getFullYear();
        case "MONTH":
            return date.getMonth() + 1;
        case "DAY":
            return date.getDate();
        case "HOUR":
            return date.getHours();
        case "MINUTE":
            return date.getMinutes();
        case "SECOND":
            return date.getSeconds();
    }
    throw new Error(`Unknown part ${part}`);
}

/**
 * Where a Blockly position points in something `length` long, 0-based.
 * Blockly counts from 1; "from end" #1 is the last.
 */
export function position(where: string, at: number | undefined, length: number, what: "list" | "text"): number {
    let index: number;
    switch (where) {
        case "FIRST":
            index = 0;
            break;
        case "LAST":
            index = length - 1;
            break;
        case "RANDOM":
            index = Math.floor(Math.random() * length);
            break;
        case "FROM_START":
            index = (at ?? NaN) - 1;
            break;
        case "FROM_END":
            index = length - (at ?? NaN);
            break;
        default:
            throw new Error(`Unknown position ${where}`);
    }
    if (!Number.isInteger(index) || index < 0 || index >= length) {
        if (length === 0) throw new Error(what === "list" ? t("blockFunctions.listEmpty") : t("blockFunctions.textEmpty"));
        const spot = where === "FROM_END" ? t("blockFunctions.fromEnd", { position: String(at) }) : t("blockFunctions.spot", { position: String(at ?? index + 1) });
        throw new Error(what === "list" ? t("blockFunctions.noPositionList", { spot, length: String(length) }) : t("blockFunctions.noPositionText", { spot, length: String(length) }));
    }
    return index;
}

export function median(nums: number[]): number {
    const sorted = [...nums].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function modes(nums: number[]): number[] {
    const counts = new Map<number, number>();
    for (const n of nums) counts.set(n, (counts.get(n) ?? 0) + 1);
    const most = Math.max(...counts.values());
    return [...counts].filter(([, c]) => c === most).map(([n]) => n);
}

export function standardDeviation(nums: number[]): number {
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
    return Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / nums.length);
}

const SMALL_PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37];

// Miller–Rabin with these bases is exact below 3.3 × 10^24, and every number
// a block holds past 2^53 is even; dividing by every number up to the root
// instead held the service for seconds
export function isPrime(n: number): boolean {
    if (!Number.isInteger(n) || n < 2) return false;
    for (const p of SMALL_PRIMES) if (n % p === 0) return n === p;
    const big = BigInt(n);
    let d = big - 1n;
    let twos = 0;
    while (d % 2n === 0n) {
        d /= 2n;
        twos++;
    }
    const power = (base: bigint, exp: bigint) => {
        let out = 1n;
        for (base %= big; exp > 0n; exp >>= 1n, base = (base * base) % big) if (exp & 1n) out = (out * base) % big;
        return out;
    };
    return SMALL_PRIMES.every((p) => {
        let x = power(BigInt(p), d);
        if (x === 1n || x === big - 1n) return true;
        for (let r = 1; r < twos; r++) {
            x = (x * x) % big;
            if (x === big - 1n) return true;
        }
        return false;
    });
}

export function regex(pattern: string): RegExp {
    try {
        return new RegExp(pattern);
    } catch (err) {
        throw new Error(t("blockFunctions.notPattern", { pattern, error: errorMessage(err) }));
    }
}

export function base64(mode: string, text: string): string {
    if (mode === "ENCODE") {
        let binary = "";
        for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
        return btoa(binary);
    }
    if (mode !== "DECODE") throw new Error(`Unknown mode ${mode}`);
    const clean = text.trim();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) throw new Error(t("blockFunctions.notBase64"));
    const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new Error(t("blockFunctions.base64NotText"));
    }
}

/** The longest text "pad" makes, in characters. */
export const MAX_PAD = 10_000;

/** Text made `length` long by adding `with` (a space when empty) at its start or end; longer text stays as it is. */
export function pad(text: string, length: number, side: string, with_: string): string {
    if (!Number.isInteger(length) || length < 0 || length > MAX_PAD) throw new Error(t("blockFunctions.padRange", { max: String(MAX_PAD) }));
    if (side !== "START" && side !== "END") throw new Error(`Unknown side ${side}`);
    // characters, as Length counts them: an emoji is one, in the text and in the fill
    const fill = [...(with_ || " ")];
    const missing = length - [...text].length;
    if (missing <= 0) return text;
    const padding = Array.from({ length: missing }, (_, i) => fill[i % fill.length]).join("");
    return side === "START" ? padding + text : text + padding;
}

/** The most decimals a number is written with. */
export const MAX_DECIMALS = 20;

/** A number as text with this many decimals, as this computer writes numbers; `grouped` puts in its thousands separators. */
export function formatNumber(n: number, decimals: number, grouped: boolean): string {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) throw new Error(t("blockFunctions.decimalsRange", { max: String(MAX_DECIMALS) }));
    return n.toLocaleString(currentLanguage(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped });
}
