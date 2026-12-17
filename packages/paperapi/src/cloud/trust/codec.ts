// Strict codecs for everything that comes from Cloud: Worker answers, D1 rows,
// relay frames, account data. Such a value is `Untrusted` until a codec takes
// it apart: exact keys, fixed lengths and bounds, or an error. A decoded value
// is only well formed, never trusted; trust comes only from the signing door.
import { base64UrlDecode, base64UrlEncode } from "../webauthn";

declare const UNTRUSTED: unique symbol;
/** a value from Cloud nothing may read until a codec decodes it */
export interface Untrusted {
    readonly [UNTRUSTED]: "untrusted";
}

/** marks a value that came from Cloud */
export function untrusted(value: unknown): Untrusted {
    return value as Untrusted;
}

export type ContractErrorCode =
    | "malformed"
    | "too_large"
    | "redirected"
    | "bad_signature"
    | "bad_proof"
    | "unsupported_algorithm"
    | "expired"
    | "wrong_target"
    /** a browser trusts no computer its passkey linked: link again from a computer */
    | "not_trusted";

/** a Cloud value or proof this computer refuses: `path` names the field */
export class CloudContractError extends Error {
    constructor(
        readonly code: ContractErrorCode,
        readonly path: string,
        detail?: string,
    ) {
        super(`${code} at ${path}${detail ? `: ${detail}` : ""}`);
        this.name = "CloudContractError";
    }
}

export type Codec<T> = (value: unknown, path: string) => T;

/**
 * Decodes a value from Cloud, or throws CloudContractError. It takes only
 * `Untrusted`, so a `res.json()` or a cast can't slip through unmarked; a
 * local value (config, a constant) calls its codec directly.
 */
export function decode<T>(codec: Codec<T>, value: Untrusted, path = "$"): T {
    return codec(value, path);
}

const fail = (path: string, detail: string): never => {
    throw new CloudContractError("malformed", path, detail);
};

const B64 = /^[A-Za-z0-9_-]*$/;

/** canonical unpadded base64url of exactly `bytes` bytes, or of `min`..`max` bytes */
export function b64(bytes: number | readonly [number, number]): Codec<string> {
    const [min, max] = typeof bytes === "number" ? [bytes, bytes] : bytes;
    return (value, path) => {
        if (typeof value !== "string" || !B64.test(value) || value.length > Math.ceil((max * 4) / 3)) return fail(path, "not base64url");
        let decoded: Uint8Array;
        try {
            decoded = base64UrlDecode(value);
        } catch {
            return fail(path, "not base64url");
        }
        if (decoded.length < min || decoded.length > max || base64UrlEncode(decoded) !== value) return fail(path, "wrong length or not canonical");
        return value;
    };
}

/** a 32-byte value: keys, ids, nonces, hashes */
export const b64_32 = b64(32);

// C0/C1 controls and lone surrogates have no business in a label
const BAD_TEXT = /[\u0000-\u001f\u007f-\u009f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** whether `value` is a string of `min`..`max` UTF-16 units with no control characters */
export function isText(value: unknown, max: number, min = 1): value is string {
    return typeof value === "string" && value.length >= min && value.length <= max && !BAD_TEXT.test(value);
}

/** a string of `min`..`max` UTF-16 units with no control characters */
export function text(max: number, min = 1): Codec<string> {
    return (value, path) => (isText(value, max, min) ? value : fail(path, "bad text"));
}

/** `value`'s first `max` UTF-16 units at most, never splitting a character's surrogate pair */
export function cutText(value: string, max: number): string {
    const cut = value.slice(0, max);
    return /[\uD800-\uDBFF]$/.test(cut) && value.length > max ? cut.slice(0, -1) : cut;
}

/** a safe integer in `min`..`max` */
export function int(min: number, max = Number.MAX_SAFE_INTEGER): Codec<number> {
    return (value, path) => {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return fail(path, "bad integer");
        return value;
    };
}

export const bool: Codec<boolean> = (value, path) => (typeof value === "boolean" ? value : fail(path, "not a boolean"));

export function oneOf<const T extends readonly string[]>(...options: T): Codec<T[number]> {
    return (value, path) => (typeof value === "string" && options.includes(value) ? (value as T[number]) : fail(path, "unknown value"));
}

export function nullable<T>(codec: Codec<T>): Codec<T | null> {
    return (value, path) => (value === null ? null : codec(value, path));
}

export function list<T>(codec: Codec<T>, max: number): Codec<T[]> {
    return (value, path) => {
        if (!Array.isArray(value) || value.length > max) return fail(path, "bad list");
        return value.map((item, i) => codec(item, `${path}[${i}]`));
    };
}

/** a list of strings in strictly ascending order: no duplicates, one spelling */
export function sortedSet(codec: Codec<string>, max: number): Codec<string[]> {
    const inner = list(codec, max);
    return (value, path) => {
        const items = inner(value, path);
        for (let i = 1; i < items.length; i++) if (!(items[i - 1]! < items[i]!)) fail(path, "not sorted and unique");
        return items;
    };
}

const OPTIONAL = Symbol("optional");
type OptionalCodec<T> = Codec<T | undefined> & { [OPTIONAL]: true };

/** a field that may be absent (never present as undefined or null unless the inner codec allows null) */
export function optional<T>(codec: Codec<T>): OptionalCodec<T> {
    const wrapped = ((value: unknown, path: string) => codec(value, path)) as OptionalCodec<T>;
    wrapped[OPTIONAL] = true;
    return wrapped;
}

type Fields = Record<string, Codec<unknown>>;
type Decoded<F extends Fields> = {
    [K in keyof F as F[K] extends OptionalCodec<unknown> ? never : K]: F[K] extends Codec<infer T> ? T : never;
} & {
    [K in keyof F as F[K] extends OptionalCodec<unknown> ? K : never]?: F[K] extends Codec<infer T> ? Exclude<T, undefined> : never;
};

/** a plain object with exactly these keys: an unknown key is an error */
export function object<F extends Fields>(fields: F): Codec<Decoded<F>> {
    return (value, path) => {
        if (typeof value !== "object" || value === null || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
            return fail(path, "not an object");
        }
        const record = value as Record<string, unknown>;
        for (const key of Object.keys(record)) if (!Object.hasOwn(fields, key)) fail(`${path}.${key}`, "unknown key");
        const out: Record<string, unknown> = {};
        for (const [key, codec] of Object.entries(fields)) {
            if (!Object.hasOwn(record, key)) {
                if (OPTIONAL in codec) continue;
                fail(`${path}.${key}`, "missing");
            }
            out[key] = codec(record[key], `${path}.${key}`);
        }
        return out as Decoded<F>;
    };
}

/** an http(s) origin with nothing after it; plain http only for this machine */
export const origin: Codec<string> = (value, path) => {
    if (typeof value !== "string" || value.length > 256) return fail(path, "bad origin");
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return fail(path, "bad origin");
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.origin !== value || (url.protocol !== "https:" && !(url.protocol === "http:" && local))) return fail(path, "bad origin");
    return value;
};

/** parses JSON of at most `maxBytes` UTF-8 bytes */
export function parseJson(raw: string, maxBytes: number, path = "$"): Untrusted {
    if (new TextEncoder().encode(raw).length > maxBytes) throw new CloudContractError("too_large", path);
    try {
        return untrusted(JSON.parse(raw));
    } catch {
        throw new CloudContractError("malformed", path, "not JSON");
    }
}

/**
 * Reads a Cloud answer's JSON body: a redirect is refused (fetch must be
 * called with `redirect: "manual"`), and the body is cut off past `maxBytes`
 * before it's parsed.
 */
export async function readJsonResponse(res: Response, maxBytes: number): Promise<Untrusted> {
    if (res.redirected || (res.status >= 300 && res.status < 400) || res.type === "opaqueredirect") {
        await res.body?.cancel();
        throw new CloudContractError("redirected", "$");
    }
    const length = Number(res.headers.get("content-length"));
    if (Number.isFinite(length) && length > maxBytes) {
        await res.body?.cancel();
        throw new CloudContractError("too_large", "$");
    }
    if (!res.body) return parseJson("", maxBytes);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
            await reader.cancel();
            throw new CloudContractError("too_large", "$");
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    let raw: string;
    try {
        raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new CloudContractError("malformed", "$", "not UTF-8");
    }
    return parseJson(raw, maxBytes);
}
