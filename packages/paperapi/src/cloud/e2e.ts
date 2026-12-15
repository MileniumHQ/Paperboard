// Encrypted mesh fact envelopes. Remote sessions live in ./trust/session.
import type { CloudMeshFactEnvelope } from "./types";
import { base64UrlDecode, base64UrlEncode, concatBytes } from "./webauthn";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---------------------------------------------------------------------------
// Encrypted Mesh Fact Sync (Cloud stores opaque ciphertext only)
// ---------------------------------------------------------------------------

async function deriveMeshSyncKey(meshSecret: Uint8Array, meshId: string): Promise<CryptoKey> {
    const secretBuf = new Uint8Array(new ArrayBuffer(meshSecret.length));
    secretBuf.set(meshSecret);
    const ikm = await crypto.subtle.importKey("raw", secretBuf, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: encoder.encode(`paperboard-mesh-sync-v1:${meshId}`),
            info: encoder.encode("aes-256-gcm"),
        },
        ikm,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
}

function meshEnvelopeSigningPayload(env: Omit<CloudMeshFactEnvelope, "signature">): Uint8Array<ArrayBuffer> {
    return concatBytes(
        encoder.encode(
            `paperboard-mesh-fact-v1:${env.meshId}:${env.computerId}:${env.version}:${env.updatedAt}:${env.iv}:${env.ciphertext}`,
        ),
    );
}

export async function encryptMeshFactEnvelope(opts: {
    meshId: string;
    computerId: string;
    version: number;
    meshSecret: Uint8Array;
    daemonEd25519PrivateKey: CryptoKey;
    facts: unknown;
    now?: number;
}): Promise<CloudMeshFactEnvelope> {
    const key = await deriveMeshSyncKey(opts.meshSecret, opts.meshId);
    const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
    const aad = encoder.encode(`${opts.meshId}:${opts.computerId}:${opts.version}`);
    const plaintext = encoder.encode(JSON.stringify(opts.facts));
    const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, plaintext),
    );
    const base = {
        meshId: opts.meshId,
        computerId: opts.computerId,
        version: opts.version,
        updatedAt: opts.now ?? Date.now(),
        iv: base64UrlEncode(iv),
        ciphertext: base64UrlEncode(ct),
    };
    const sig = new Uint8Array(
        await crypto.subtle.sign({ name: "Ed25519" }, opts.daemonEd25519PrivateKey, meshEnvelopeSigningPayload(base)),
    );
    return { ...base, signature: base64UrlEncode(sig) };
}

export async function decryptMeshFactEnvelope<T = unknown>(opts: {
    envelope: CloudMeshFactEnvelope;
    meshSecret: Uint8Array;
    daemonEd25519PublicKeyRaw: Uint8Array;
}): Promise<T> {
    const pubBuf = new Uint8Array(new ArrayBuffer(opts.daemonEd25519PublicKeyRaw.length));
    pubBuf.set(opts.daemonEd25519PublicKeyRaw);
    const pubKey = await crypto.subtle.importKey("raw", pubBuf, { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
        { name: "Ed25519" },
        pubKey,
        base64UrlDecode(opts.envelope.signature),
        meshEnvelopeSigningPayload(opts.envelope),
    );
    if (!valid) {
        throw new Error("Mesh fact envelope signature invalid");
    }
    const key = await deriveMeshSyncKey(opts.meshSecret, opts.envelope.meshId);
    const aad = encoder.encode(
        `${opts.envelope.meshId}:${opts.envelope.computerId}:${opts.envelope.version}`,
    );
    const pt = new Uint8Array(
        await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: base64UrlDecode(opts.envelope.iv), additionalData: aad },
            key,
            base64UrlDecode(opts.envelope.ciphertext),
        ),
    );
    return JSON.parse(decoder.decode(pt)) as T;
}
