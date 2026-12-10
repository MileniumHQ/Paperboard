// What the built-in blocks do that isn't a few lines of arithmetic: web
// requests, time, positions in lists and text. Pure functions the
// interpreter calls; each throws a plain Error the interpreter pins on the
// block that asked.
import { RUN_STOPPED } from "./failure";
import { blockFile, errorMessage, MAX_BLOCK_FILE_BYTES } from "@mileniumhq/paperapi";

/** The longest a web request may take, in milliseconds. */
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
        return `"${raw.length > 80 ? `${raw.slice(0, 80)}…` : raw}" isn't a web address`;
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol === "http:") {
        return host === "localhost" || host === "127.0.0.1" || host === "[::1]" ? null : `Plain http only reaches this computer; use https for ${host}`;
    }
    if (url.protocol !== "https:") return `Only https web addresses work, not ${url.protocol}`;
    return null;
}

export type WebAnswer = "TEXT" | "JSON" | "FILE";

/** The answer's bytes, or null once they run past `max`: what is past that is not read. */
async function bytesUpTo(response: Response, max: number): Promise<Uint8Array | null> {
    if (!response.body) return new Uint8Array();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
    }
    return bytes;
}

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
 * answer fails, and so does text longer than WEB_MAX_CHARS or a file
 * bigger than a block can hand on.
 */
export async function web(method: "GET" | "POST", url: string, body: unknown, answer: WebAnswer, signal: AbortSignal): Promise<unknown> {
    const refused = webRefusal(url);
    if (refused) throw new Error(refused);
    const timeout = AbortSignal.timeout(WEB_TIMEOUT_MS);
    // a stop or the time running out says so, whether it came while asking or while reading
    const failed = (err: unknown) => {
        if (signal.aborted) return new Error(RUN_STOPPED);
        if (timeout.aborted) return new Error(`${url} didn't answer within ${WEB_TIMEOUT_MS / 1000} seconds`);
        return new Error(`${method} ${url} failed: ${errorMessage(err)}`);
    };
    let response: Response;
    let text: string | null = "";
    let bytes: Uint8Array | null = null;
    try {
        response = await fetch(url, {
            method,
            signal: AbortSignal.any([signal, timeout]),
            ...(method === "POST" ? { body: JSON.stringify(body ?? null), headers: { "content-type": "application/json" } } : {}),
        });
        if (!response.ok) await response.body?.cancel();
        else if (answer === "FILE") bytes = await bytesUpTo(response, MAX_BLOCK_FILE_BYTES);
        else text = await textUpTo(response, WEB_MAX_CHARS);
    } catch (err) {
        throw failed(err);
    }
    if (!response.ok) throw new Error(`${method} ${url} answered ${response.status} ${response.statusText}`.trim());
    if (answer === "FILE") {
        if (!bytes) throw new Error(`${url} answered with more than a block can hand on (${MAX_BLOCK_FILE_BYTES / (1024 * 1024)} MB)`);
        const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
        return blockFile(fileNameOf(url, response), type, bytes);
    }
    if (text === null) throw new Error(`${url} answered with more than ${WEB_MAX_CHARS} characters`);
    if (answer === "TEXT") return text;
    try {
        return JSON.parse(text);
    } catch (err) {
        throw new Error(`${url} didn't answer with JSON (${errorMessage(err)})`);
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
    if (Number.isNaN(date.getTime())) throw new Error(`${timestamp} isn't a moment in time`);
    return date;
}

/** A timestamp as people read it, in this computer's time zone. */
export function formatTime(timestamp: number, format: string): string {
    const date = dateOf(timestamp);
    switch (format) {
        case "DATE":
            return date.toLocaleDateString(undefined, { dateStyle: "medium" });
        case "TIME":
            return date.toLocaleTimeString(undefined, { timeStyle: "short" });
        case "DATETIME":
            return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
        case "WEEKDAY":
            return date.toLocaleDateString(undefined, { weekday: "long" });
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
export function position(where: string, at: number | undefined, length: number, what: string): number {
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
        throw new Error(length === 0 ? `The ${what} is empty` : `There's no ${where === "FROM_END" ? `#${at} from the end` : `#${at ?? index + 1}`} in a ${what} of ${length}`);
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

export function isPrime(n: number): boolean {
    if (!Number.isInteger(n) || n < 2) return false;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) return false;
    return true;
}

export function regex(pattern: string): RegExp {
    try {
        return new RegExp(pattern);
    } catch (err) {
        throw new Error(`"${pattern}" isn't a pattern: ${errorMessage(err)}`);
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
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) throw new Error("That isn't base64 text");
    const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new Error("That base64 isn't text");
    }
}

/** The longest text "pad" makes, in characters. */
export const MAX_PAD = 10_000;

/** Text made `length` long by adding `with` (a space when empty) at its start or end; longer text stays as it is. */
export function pad(text: string, length: number, side: string, with_: string): string {
    if (!Number.isInteger(length) || length < 0 || length > MAX_PAD) throw new Error(`Pad to a whole number of characters, 0 to ${MAX_PAD}`);
    const fill = with_ || " ";
    if (side === "START") return text.padStart(length, fill);
    if (side === "END") return text.padEnd(length, fill);
    throw new Error(`Unknown side ${side}`);
}

/** The most decimals a number is written with. */
export const MAX_DECIMALS = 20;

/** A number as text with this many decimals, as this computer writes numbers; `grouped` puts in its thousands separators. */
export function formatNumber(n: number, decimals: number, grouped: boolean): string {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) throw new Error(`A number has a whole number of decimals, 0 to ${MAX_DECIMALS}`);
    return n.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped });
}
