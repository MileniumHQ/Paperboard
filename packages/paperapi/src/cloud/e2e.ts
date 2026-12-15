// Hybrid post-quantum (X25519 + ML-KEM-768) end-to-end key exchange & AES-256-GCM tunnel cipher,
// plus encrypted mesh fact envelope helpers.
// Cloud relays these bytes blindly and never sees plaintext or session keys.

import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { CLOUD_E2E_ALG, type CloudMeshFactEnvelope } from "./types";
import { base64UrlDecode, base64UrlEncode, concatBytes, sha256 } from "./webauthn";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface HybridClientKeyPair {
    x25519PrivateKey: CryptoKey;
    x25519PublicKeyRaw: Uint8Array;
    mlKemSecretKey: Uint8Array;
    mlKemPublicKey: Uint8Array;
}

export async function generateHybridClientKeyPair(): Promise<HybridClientKeyPair> {
    const x25519 = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
        "deriveBits",
    ])) as CryptoKeyPair;
    const x25519PublicKeyRaw = new Uint8Array(await crypto.subtle.exportKey("raw", x25519.publicKey));
    const mlKem = ml_kem768.keygen();
    return {
        x25519PrivateKey: x25519.privateKey,
        x25519PublicKeyRaw,
        mlKemSecretKey: mlKem.secretKey,
        mlKemPublicKey: mlKem.publicKey,
    };
}

export interface DaemonHandshakeResult {
    daemonX25519PublicKeyRaw: Uint8Array;
    mlKemCiphertext: Uint8Array;
    sharedSecret: Uint8Array;
}

/** Daemon side: generates ephemeral X25519 key + encapsulates ML-KEM-768 to client's public key. */
export async function daemonRespondHybrid(
    clientX25519PublicKeyRaw: Uint8Array,
    clientMlKemPublicKey: Uint8Array,
): Promise<DaemonHandshakeResult> {
    const daemonX25519 = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
        "deriveBits",
    ])) as CryptoKeyPair;
    const daemonX25519PublicKeyRaw = new Uint8Array(
        await crypto.subtle.exportKey("raw", daemonX25519.publicKey),
    );
    const clientPubBuf = new Uint8Array(new ArrayBuffer(clientX25519PublicKeyRaw.length));
    clientPubBuf.set(clientX25519PublicKeyRaw);
    const clientX25519Key = await crypto.subtle.importKey(
        "raw",
        clientPubBuf,
        { name: "X25519" },
        false,
        [],
    );
    const x25519Bits = new Uint8Array(
        await crypto.subtle.deriveBits(
            { name: "X25519", public: clientX25519Key },
            daemonX25519.privateKey,
            256,
        ),
    );
    const { cipherText, sharedSecret: kemSecret } = ml_kem768.encapsulate(clientMlKemPublicKey);
    return {
        daemonX25519PublicKeyRaw,
        mlKemCiphertext: cipherText,
        sharedSecret: concatBytes(x25519Bits, kemSecret),
    };
}

/** Client side: finishes X25519 DH + decapsulates ML-KEM-768 ciphertext. */
export async function clientFinishHybrid(
    clientKeys: HybridClientKeyPair,
    daemonX25519PublicKeyRaw: Uint8Array,
    mlKemCiphertext: Uint8Array,
): Promise<Uint8Array> {
    const daemonPubBuf = new Uint8Array(new ArrayBuffer(daemonX25519PublicKeyRaw.length));
    daemonPubBuf.set(daemonX25519PublicKeyRaw);
    const daemonX25519Key = await crypto.subtle.importKey(
        "raw",
        daemonPubBuf,
        { name: "X25519" },
        false,
        [],
    );
    const x25519Bits = new Uint8Array(
        await crypto.subtle.deriveBits(
            { name: "X25519", public: daemonX25519Key },
            clientKeys.x25519PrivateKey,
            256,
        ),
    );
    const kemSecret = ml_kem768.decapsulate(mlKemCiphertext, clientKeys.mlKemSecretKey);
    return concatBytes(x25519Bits, kemSecret);
}

export interface HandshakeTranscriptInput {
    computerId: string;
    daemonNonce: Uint8Array;
    clientX25519PublicKey: Uint8Array;
    clientMlKemPublicKey: Uint8Array;
    daemonX25519PublicKey: Uint8Array;
    mlKemCiphertext: Uint8Array;
}

/** Computes the canonical SHA-256 transcript hash used as the WebAuthn challenge & HKDF salt. */
export async function computeHandshakeTranscriptHash(
    input: HandshakeTranscriptInput,
): Promise<Uint8Array<ArrayBuffer>> {
    return sha256(
        concatBytes(
            encoder.encode(`${CLOUD_E2E_ALG}:transcript:`),
            encoder.encode(input.computerId),
            new Uint8Array([0]),
            input.daemonNonce,
            input.clientX25519PublicKey,
            input.clientMlKemPublicKey,
            input.daemonX25519PublicKey,
            input.mlKemCiphertext,
        ),
    );
}

/** Computes the exact payload the daemon signs with its Ed25519 identity key in daemon_hello. */
export async function signDaemonHello(
    daemonEd25519PrivateKey: CryptoKey,
    transcriptHash: Uint8Array,
): Promise<string> {
    const payload = concatBytes(encoder.encode("paperboard-daemon-hello-v1:"), transcriptHash);
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, daemonEd25519PrivateKey, payload));
    return base64UrlEncode(sig);
}

export async function verifyDaemonHello(
    daemonEd25519PublicKeyRaw: Uint8Array,
    transcriptHash: Uint8Array,
    signatureBase64Url: string,
): Promise<boolean> {
    const pubBuf = new Uint8Array(new ArrayBuffer(daemonEd25519PublicKeyRaw.length));
    pubBuf.set(daemonEd25519PublicKeyRaw);
    const key = await crypto.subtle.importKey("raw", pubBuf, { name: "Ed25519" }, false, ["verify"]);
    const payload = concatBytes(encoder.encode("paperboard-daemon-hello-v1:"), transcriptHash);
    const sig = base64UrlDecode(signatureBase64Url);
    return crypto.subtle.verify({ name: "Ed25519" }, key, sig, payload);
}

export interface TunnelSessionKeys {
    clientToDaemon: CryptoKey;
    daemonToClient: CryptoKey;
}

export async function deriveTunnelSessionKeys(
    sharedSecret: Uint8Array,
    transcriptHash: Uint8Array,
): Promise<TunnelSessionKeys> {
    const secretBuf = new Uint8Array(new ArrayBuffer(sharedSecret.length));
    secretBuf.set(sharedSecret);
    const saltBuf = new Uint8Array(new ArrayBuffer(transcriptHash.length));
    saltBuf.set(transcriptHash);

    const ikm = await crypto.subtle.importKey("raw", secretBuf, "HKDF", false, ["deriveKey"]);
    const clientToDaemon = await crypto.subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: saltBuf,
            info: encoder.encode(`${CLOUD_E2E_ALG}:c2d`),
        },
        ikm,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
    const daemonToClient = await crypto.subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: saltBuf,
            info: encoder.encode(`${CLOUD_E2E_ALG}:d2c`),
        },
        ikm,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
    return { clientToDaemon, daemonToClient };
}

function buildCounterIv(directionByte: number, seq: number): Uint8Array<ArrayBuffer> {
    if (!Number.isSafeInteger(seq) || seq < 0) {
        throw new Error(`Invalid tunnel frame sequence: ${seq}`);
    }
    const iv = new Uint8Array(new ArrayBuffer(12));
    iv[0] = directionByte;
    const view = new DataView(iv.buffer);
    const hi = Math.floor(seq / 0x100000000);
    const lo = seq >>> 0;
    view.setUint32(4, hi, false);
    view.setUint32(8, lo, false);
    return iv;
}

/** Stateful bidirectional AES-256-GCM tunnel cipher with strict monotonic sequence enforcement. */
export class E2ETunnelCipher {
    private sendSeq = 0;
    private recvSeq = 0;
    private broken = false;
    private readonly sendKey: CryptoKey;
    private readonly recvKey: CryptoKey;
    private readonly sendDir: number;
    private readonly recvDir: number;

    constructor(role: "client" | "daemon", keys: TunnelSessionKeys) {
        if (role === "client") {
            this.sendKey = keys.clientToDaemon;
            this.recvKey = keys.daemonToClient;
            this.sendDir = 1;
            this.recvDir = 2;
        } else {
            this.sendKey = keys.daemonToClient;
            this.recvKey = keys.clientToDaemon;
            this.sendDir = 2;
            this.recvDir = 1;
        }
    }

    async encryptJson(message: unknown): Promise<{ seq: number; ciphertext: string }> {
        const seq = this.sendSeq++;
        const iv = buildCounterIv(this.sendDir, seq);
        const plaintext = encoder.encode(JSON.stringify(message));
        const ct = new Uint8Array(
            await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: iv }, this.sendKey, plaintext),
        );
        return { seq, ciphertext: base64UrlEncode(ct) };
    }

    /**
     * Frames must come in order; the next number is taken before decrypting,
     * so two copies of one frame can't both pass, and a frame that fails to
     * decrypt ends the tunnel for good.
     */
    async decryptJson<T = unknown>(seq: number, ciphertextBase64Url: string): Promise<T> {
        if (this.broken) throw new Error("Tunnel closed after a bad frame");
        if (seq !== this.recvSeq) {
            this.broken = true;
            throw new Error(`Out-of-order or replayed tunnel frame: expected ${this.recvSeq}, got ${seq}`);
        }
        this.recvSeq++;
        const iv = buildCounterIv(this.recvDir, seq);
        try {
            const ct = base64UrlDecode(ciphertextBase64Url);
            const pt = new Uint8Array(
                await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: iv }, this.recvKey, ct),
            );
            return JSON.parse(decoder.decode(pt)) as T;
        } catch (err) {
            this.broken = true;
            throw err;
        }
    }
}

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
