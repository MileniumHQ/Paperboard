// Pure WebCrypto WebAuthn registration & assertion verifier (ES256 P-256, EdDSA Ed25519, RS256).
// Zero external dependencies so it runs identically in Cloudflare Workers, Bun, Node, and browsers.
// Shared by Paperboard Cloud (account auth) and Paperboard Daemon (pinned passkey verification).

import type { WebAuthnAssertionPayload, WebAuthnRegistrationPayload } from "./types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64UrlEncode(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const binary = atob(normalized + pad);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(new ArrayBuffer(total));
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
    return diff === 0;
}

export async function sha256(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    const buf = new Uint8Array(new ArrayBuffer(data.length));
    buf.set(data);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
}

/**
 * What a passkey signs to approve a device's sign-in: Cloud's nonce for the
 * approval and, for a desktop, its computer's link challenge, so one touch
 * both approves the sign-in and links the computer.
 */
export async function deviceApprovalChallenge(nonce: string, linkChallenge: string | null): Promise<string> {
    const text = `paperboard device approval\n${nonce}\n${linkChallenge ?? ""}`;
    return base64UrlEncode(await sha256(new TextEncoder().encode(text)));
}

// ---------------------------------------------------------------------------
// Minimal RFC 8949 CBOR decoder (supports ints, bytes, strings, arrays, maps,
// booleans, null — everything WebAuthn attestationObject & COSE keys use).
// ---------------------------------------------------------------------------

export type CborValue =
    | number
    | boolean
    | null
    | string
    | Uint8Array
    | CborValue[]
    | Map<CborValue, CborValue>;

interface CborCursor {
    bytes: Uint8Array;
    offset: number;
}

function readUint(cur: CborCursor, ai: number): number {
    if (ai < 24) return ai;
    const view = new DataView(cur.bytes.buffer, cur.bytes.byteOffset, cur.bytes.byteLength);
    if (ai === 24) {
        if (cur.offset + 1 > cur.bytes.length) throw new Error("CBOR truncated uint8");
        const v = view.getUint8(cur.offset);
        cur.offset += 1;
        return v;
    }
    if (ai === 25) {
        if (cur.offset + 2 > cur.bytes.length) throw new Error("CBOR truncated uint16");
        const v = view.getUint16(cur.offset, false);
        cur.offset += 2;
        return v;
    }
    if (ai === 26) {
        if (cur.offset + 4 > cur.bytes.length) throw new Error("CBOR truncated uint32");
        const v = view.getUint32(cur.offset, false);
        cur.offset += 4;
        return v;
    }
    if (ai === 27) {
        if (cur.offset + 8 > cur.bytes.length) throw new Error("CBOR truncated uint64");
        const hi = view.getUint32(cur.offset, false);
        const lo = view.getUint32(cur.offset + 4, false);
        cur.offset += 8;
        return hi * 0x100000000 + lo;
    }
    throw new Error(`CBOR unsupported additional info: ${ai}`);
}

function decodeCborItem(cur: CborCursor, depth = 0): CborValue {
    if (depth > 32) throw new Error("CBOR nesting too deep");
    if (cur.offset >= cur.bytes.length) throw new Error("CBOR unexpected end");
    const initial = cur.bytes[cur.offset++]!;
    const major = initial >> 5;
    const ai = initial & 0x1f;

    switch (major) {
        case 0: // unsigned int
            return readUint(cur, ai);
        case 1: // negative int
            return -1 - readUint(cur, ai);
        case 2: {
            // byte string
            const len = readUint(cur, ai);
            if (cur.offset + len > cur.bytes.length) throw new Error("CBOR truncated bytes");
            const slice = cur.bytes.slice(cur.offset, cur.offset + len);
            cur.offset += len;
            return slice;
        }
        case 3: {
            // text string
            const len = readUint(cur, ai);
            if (cur.offset + len > cur.bytes.length) throw new Error("CBOR truncated string");
            const slice = cur.bytes.subarray(cur.offset, cur.offset + len);
            cur.offset += len;
            return decoder.decode(slice);
        }
        case 4: {
            // array
            const len = readUint(cur, ai);
            const arr: CborValue[] = [];
            for (let i = 0; i < len; i++) arr.push(decodeCborItem(cur, depth + 1));
            return arr;
        }
        case 5: {
            // map
            const len = readUint(cur, ai);
            const map = new Map<CborValue, CborValue>();
            for (let i = 0; i < len; i++) {
                const k = decodeCborItem(cur, depth + 1);
                const v = decodeCborItem(cur, depth + 1);
                map.set(k, v);
            }
            return map;
        }
        case 7: {
            if (ai === 20) return false;
            if (ai === 21) return true;
            if (ai === 22 || ai === 23) return null;
            throw new Error(`CBOR unsupported simple value: ${ai}`);
        }
        default:
            throw new Error(`CBOR unsupported major type: ${major}`);
    }
}

export function decodeCbor(bytes: Uint8Array): { value: CborValue; bytesRead: number } {
    const cur: CborCursor = { bytes, offset: 0 };
    const value = decodeCborItem(cur);
    return { value, bytesRead: cur.offset };
}

// ---------------------------------------------------------------------------
// Authenticator data & COSE public key parsing
// ---------------------------------------------------------------------------

export interface ParsedAuthenticatorData {
    rpIdHash: Uint8Array;
    flags: number;
    userPresent: boolean;
    userVerified: boolean;
    backupEligible: boolean;
    backedUp: boolean;
    attestedCredentialDataIncluded: boolean;
    signCount: number;
    aaguid?: Uint8Array;
    credentialId?: Uint8Array;
    credentialPublicKeyCose?: Uint8Array;
}

export function parseAuthenticatorData(authData: Uint8Array): ParsedAuthenticatorData {
    if (authData.length < 37) {
        throw new Error("WebAuthn authenticatorData too short");
    }
    const rpIdHash = authData.slice(0, 32);
    const flags = authData[32]!;
    const view = new DataView(authData.buffer, authData.byteOffset, authData.byteLength);
    const signCount = view.getUint32(33, false);

    const parsed: ParsedAuthenticatorData = {
        rpIdHash,
        flags,
        userPresent: (flags & 0x01) !== 0,
        userVerified: (flags & 0x04) !== 0,
        backupEligible: (flags & 0x08) !== 0,
        backedUp: (flags & 0x10) !== 0,
        attestedCredentialDataIncluded: (flags & 0x40) !== 0,
        signCount,
    };

    if (parsed.attestedCredentialDataIncluded) {
        if (authData.length < 55) {
            throw new Error("WebAuthn attested credential data truncated");
        }
        parsed.aaguid = authData.slice(37, 53);
        const credIdLen = view.getUint16(53, false);
        const credIdEnd = 55 + credIdLen;
        if (authData.length < credIdEnd) {
            throw new Error("WebAuthn credentialId truncated");
        }
        parsed.credentialId = authData.slice(55, credIdEnd);
        const keySlice = authData.subarray(credIdEnd);
        const { bytesRead } = decodeCbor(keySlice);
        parsed.credentialPublicKeyCose = keySlice.slice(0, bytesRead);
    }

    return parsed;
}

export interface ImportedCoseKey {
    algorithm: number;
    cryptoKey: CryptoKey;
}

/** Imports a COSE public key (ES256 = -7, EdDSA = -8, RS256 = -257) into WebCrypto. */
export async function importCosePublicKey(coseBytes: Uint8Array): Promise<ImportedCoseKey> {
    const { value } = decodeCbor(coseBytes);
    if (!(value instanceof Map)) {
        throw new Error("COSE public key must be a CBOR map");
    }
    const kty = value.get(1);
    const alg = value.get(3);
    if (typeof alg !== "number") {
        throw new Error("COSE public key missing algorithm");
    }

    // EC2 P-256 (ES256, alg = -7)
    if (kty === 2 && alg === -7) {
        const crv = value.get(-1);
        const x = value.get(-2);
        const y = value.get(-3);
        if (crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array)) {
            throw new Error("Invalid ES256 COSE key parameters");
        }
        const cryptoKey = await crypto.subtle.importKey(
            "jwk",
            {
                kty: "EC",
                crv: "P-256",
                x: base64UrlEncode(x),
                y: base64UrlEncode(y),
                ext: true,
            },
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["verify"],
        );
        return { algorithm: alg, cryptoKey };
    }

    // OKP Ed25519 (EdDSA, alg = -8)
    if (kty === 1 && alg === -8) {
        const crv = value.get(-1);
        const x = value.get(-2);
        if (crv !== 6 || !(x instanceof Uint8Array) || x.length !== 32) {
            throw new Error("Invalid Ed25519 COSE key parameters");
        }
        const raw = new Uint8Array(new ArrayBuffer(x.length));
        raw.set(x);
        const cryptoKey = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, true, [
            "verify",
        ]);
        return { algorithm: alg, cryptoKey };
    }

    // RSA (RS256, alg = -257)
    if (kty === 3 && alg === -257) {
        const n = value.get(-1);
        const e = value.get(-2);
        if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) {
            throw new Error("Invalid RS256 COSE key parameters");
        }
        const cryptoKey = await crypto.subtle.importKey(
            "jwk",
            {
                kty: "RSA",
                n: base64UrlEncode(n),
                e: base64UrlEncode(e),
                ext: true,
            },
            { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
            true,
            ["verify"],
        );
        return { algorithm: alg, cryptoKey };
    }

    throw new Error(`Unsupported COSE key type/algorithm: kty=${String(kty)} alg=${alg}`);
}

/** Converts an ASN.1 DER ECDSA P-256 signature to raw IEEE P1363 (64-byte r||s) for WebCrypto. */
function derToP1363(der: Uint8Array, componentLength = 32): Uint8Array<ArrayBuffer> {
    if (der.length < 8 || der[0] !== 0x30) {
        throw new Error("Invalid DER ECDSA signature");
    }
    let offset = 2;
    if (der[1]! & 0x80) {
        const lenBytes = der[1]! & 0x7f;
        offset = 2 + lenBytes;
    }
    if (der[offset] !== 0x02) throw new Error("Invalid DER ECDSA r marker");
    const rLen = der[offset + 1]!;
    const rBytes = der.subarray(offset + 2, offset + 2 + rLen);
    offset += 2 + rLen;

    if (der[offset] !== 0x02) throw new Error("Invalid DER ECDSA s marker");
    const sLen = der[offset + 1]!;
    const sBytes = der.subarray(offset + 2, offset + 2 + sLen);

    const out = new Uint8Array(new ArrayBuffer(componentLength * 2));
    const writeComp = (src: Uint8Array, destOffset: number) => {
        let start = 0;
        while (start < src.length && src[start] === 0 && src.length - start > componentLength) {
            start++;
        }
        const trimmed = src.subarray(start);
        if (trimmed.length > componentLength) {
            throw new Error("DER ECDSA component too large");
        }
        out.set(trimmed, destOffset + (componentLength - trimmed.length));
    };
    writeComp(rBytes, 0);
    writeComp(sBytes, componentLength);
    return out;
}

interface ClientData {
    type?: unknown;
    challenge?: unknown;
    origin?: unknown;
    crossOrigin?: unknown;
}

function verifyClientData(
    clientDataBytes: Uint8Array,
    expectedType: "webauthn.create" | "webauthn.get",
    expectedChallenge: string,
    expectedOrigins: string[],
): ClientData {
    let parsed: ClientData;
    try {
        parsed = JSON.parse(decoder.decode(clientDataBytes)) as ClientData;
    } catch {
        throw new Error("Invalid clientDataJSON");
    }
    if (parsed.type !== expectedType) {
        throw new Error(`Unexpected WebAuthn type: ${String(parsed.type)}`);
    }
    if (parsed.challenge !== expectedChallenge) {
        throw new Error("WebAuthn challenge mismatch");
    }
    if (typeof parsed.origin !== "string" || !expectedOrigins.includes(parsed.origin)) {
        throw new Error(`Unexpected WebAuthn origin: ${String(parsed.origin)}`);
    }
    if (parsed.crossOrigin === true) {
        throw new Error("Cross-origin WebAuthn ceremonies are not allowed");
    }
    return parsed;
}

export interface VerifyRegistrationOptions {
    payload: WebAuthnRegistrationPayload;
    expectedChallenge: string;
    expectedRpId: string;
    expectedOrigins: string[];
    requireUserVerification?: boolean;
}

export interface VerifiedRegistration {
    credentialId: string;
    algorithm: number;
    publicKeyCose: string;
    signCount: number;
    backedUp: boolean;
    transports: string[];
}

export async function verifyWebAuthnRegistration(
    opts: VerifyRegistrationOptions,
): Promise<VerifiedRegistration> {
    const clientDataBytes = base64UrlDecode(opts.payload.response.clientDataJSON);
    verifyClientData(clientDataBytes, "webauthn.create", opts.expectedChallenge, opts.expectedOrigins);

    const attestationBytes = base64UrlDecode(opts.payload.response.attestationObject);
    const { value: attObj } = decodeCbor(attestationBytes);
    if (!(attObj instanceof Map)) {
        throw new Error("attestationObject must be a CBOR map");
    }
    const authDataRaw = attObj.get("authData");
    if (!(authDataRaw instanceof Uint8Array)) {
        throw new Error("attestationObject missing authData");
    }

    const authData = parseAuthenticatorData(authDataRaw);
    const expectedRpIdHash = await sha256(encoder.encode(opts.expectedRpId));
    if (!equalBytes(authData.rpIdHash, expectedRpIdHash)) {
        throw new Error("WebAuthn rpIdHash mismatch");
    }
    if (!authData.userPresent) {
        throw new Error("WebAuthn user presence flag not set");
    }
    if (opts.requireUserVerification !== false && !authData.userVerified) {
        throw new Error("WebAuthn user verification required");
    }
    if (!authData.credentialId || !authData.credentialPublicKeyCose) {
        throw new Error("WebAuthn registration missing credential public key");
    }

    const imported = await importCosePublicKey(authData.credentialPublicKeyCose);
    const credentialId = base64UrlEncode(authData.credentialId);
    if (opts.payload.id && opts.payload.id !== credentialId) {
        throw new Error("WebAuthn credential ID mismatch");
    }

    return {
        credentialId,
        algorithm: imported.algorithm,
        publicKeyCose: base64UrlEncode(authData.credentialPublicKeyCose),
        signCount: authData.signCount,
        backedUp: authData.backedUp,
        transports: opts.payload.response.transports ?? [],
    };
}

export interface VerifyAssertionOptions {
    payload: WebAuthnAssertionPayload;
    publicKeyCose: string;
    expectedChallenge: string;
    expectedRpId: string;
    expectedOrigins: string[];
    previousSignCount?: number;
    requireUserVerification?: boolean;
}

export interface VerifiedAssertion {
    signCount: number;
    userVerified: boolean;
    backedUp: boolean;
}

export async function verifyWebAuthnAssertion(
    opts: VerifyAssertionOptions,
): Promise<VerifiedAssertion> {
    const clientDataBytes = base64UrlDecode(opts.payload.response.clientDataJSON);
    verifyClientData(clientDataBytes, "webauthn.get", opts.expectedChallenge, opts.expectedOrigins);

    const authDataBytes = base64UrlDecode(opts.payload.response.authenticatorData);
    const authData = parseAuthenticatorData(authDataBytes);

    const expectedRpIdHash = await sha256(encoder.encode(opts.expectedRpId));
    if (!equalBytes(authData.rpIdHash, expectedRpIdHash)) {
        throw new Error("WebAuthn rpIdHash mismatch");
    }
    if (!authData.userPresent) {
        throw new Error("WebAuthn user presence flag not set");
    }
    if (opts.requireUserVerification !== false && !authData.userVerified) {
        throw new Error("WebAuthn user verification required");
    }
    // WebAuthn §7.2 step 21: once either count is nonzero the authenticator
    // keeps one, and a count that didn't rise is a cloned or replayed key
    const previous = opts.previousSignCount;
    if (
        previous !== undefined &&
        (previous > 0 || authData.signCount > 0) &&
        authData.signCount <= previous
    ) {
        throw new Error("WebAuthn signCount did not advance (possible cloned authenticator)");
    }

    const clientDataHash = await sha256(clientDataBytes);
    const signedData = concatBytes(authDataBytes, clientDataHash);
    const sigBytes = base64UrlDecode(opts.payload.response.signature);
    const imported = await importCosePublicKey(base64UrlDecode(opts.publicKeyCose));

    let valid = false;
    if (imported.algorithm === -7) {
        const rawSig = sigBytes.length === 64 ? sigBytes : derToP1363(sigBytes, 32);
        valid = await crypto.subtle.verify(
            { name: "ECDSA", hash: "SHA-256" },
            imported.cryptoKey,
            rawSig,
            signedData,
        );
    } else if (imported.algorithm === -8) {
        valid = await crypto.subtle.verify({ name: "Ed25519" }, imported.cryptoKey, sigBytes, signedData);
    } else if (imported.algorithm === -257) {
        valid = await crypto.subtle.verify(
            { name: "RSASSA-PKCS1-v1_5" },
            imported.cryptoKey,
            sigBytes,
            signedData,
        );
    }

    if (!valid) {
        throw new Error("WebAuthn assertion signature invalid");
    }

    return {
        signCount: authData.signCount,
        userVerified: authData.userVerified,
        backedUp: authData.backedUp,
    };
}
