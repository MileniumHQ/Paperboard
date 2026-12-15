// The one byte format every purpose-bound challenge, signature and digest in
// Cloud trust is made from: a JSON array of a tag and its fields, with no
// whitespace. Strings, safe non-negative integers and string lists only, so
// the same values give the same bytes in Bun, browsers and Workers.
import { base64UrlEncode, sha256 } from "../webauthn";

export type CanonField = string | number | readonly string[];

const encoder = new TextEncoder();

function checkText(value: string): void {
    // a lone surrogate has no UTF-8 form, so two runtimes could encode it differently
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) {
        throw new Error("Canonical text holds a lone surrogate");
    }
}

/** the exact bytes of [tag, ...fields] */
export function canonBytes(tag: string, fields: readonly CanonField[]): Uint8Array<ArrayBuffer> {
    if (!/^pb-[a-z0-9-]+-v[0-9]+$/.test(tag)) throw new Error(`Bad canonical tag: ${tag}`);
    for (const field of fields) {
        if (typeof field === "string") checkText(field);
        else if (typeof field === "number") {
            if (!Number.isSafeInteger(field) || field < 0) throw new Error(`Canonical number out of range: ${field}`);
        } else if (Array.isArray(field)) {
            for (const item of field) {
                if (typeof item !== "string") throw new Error("Canonical lists hold strings only");
                checkText(item);
            }
        } else throw new Error("Unsupported canonical field");
    }
    const bytes = encoder.encode(JSON.stringify([tag, ...fields]));
    return new Uint8Array(bytes);
}

/** SHA-256 of [tag, ...fields] */
export function canonDigest(tag: string, fields: readonly CanonField[]): Promise<Uint8Array<ArrayBuffer>> {
    return sha256(canonBytes(tag, fields));
}

/** base64url SHA-256 of [tag, ...fields] */
export async function canonDigestB64(tag: string, fields: readonly CanonField[]): Promise<string> {
    return base64UrlEncode(await canonDigest(tag, fields));
}
