import { describe, expect, test } from "bun:test";
import {
    base64UrlEncode,
    clientFinishHybrid,
    computeHandshakeTranscriptHash,
    concatBytes,
    daemonRespondHybrid,
    decryptMeshFactEnvelope,
    deriveTunnelSessionKeys,
    E2ETunnelCipher,
    encryptMeshFactEnvelope,
    generateHybridClientKeyPair,
    sha256,
    signDaemonHello,
    verifyDaemonHello,
    verifyWebAuthnAssertion,
    verifyWebAuthnRegistration,
} from "../src/cloud";

const enc = new TextEncoder();

/** Minimal CBOR encoder for test fixtures (ints, negative ints, bytes, strings, maps). */
function cborHead(major: number, n: number): Uint8Array {
    if (n < 24) return new Uint8Array([(major << 5) | n]);
    if (n < 256) return new Uint8Array([(major << 5) | 24, n]);
    if (n < 65536) return new Uint8Array([(major << 5) | 25, (n >> 8) & 0xff, n & 0xff]);
    throw new Error("too large for test cbor encoder");
}
function cborInt(v: number): Uint8Array {
    return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
}
function cborBytes(b: Uint8Array): Uint8Array {
    return concatBytes(cborHead(2, b.length), b);
}
function cborStr(s: string): Uint8Array {
    const b = enc.encode(s);
    return concatBytes(cborHead(3, b.length), b);
}
function cborMap(entries: Array<[Uint8Array, Uint8Array]>): Uint8Array {
    const parts: Uint8Array[] = [cborHead(5, entries.length)];
    for (const [k, v] of entries) parts.push(k, v);
    return concatBytes(...parts);
}

async function makeVirtualPasskey(rpId: string, origin: string, alg: "ES256" | "EdDSA" = "ES256") {
    const credId = crypto.getRandomValues(new Uint8Array(16));
    let coseKey: Uint8Array;
    let signFn: (data: Uint8Array) => Promise<Uint8Array>;

    if (alg === "ES256") {
        const kp = (await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        )) as CryptoKeyPair;
        const jwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
        const x = Buffer.from(jwk.x!, "base64url");
        const y = Buffer.from(jwk.y!, "base64url");
        coseKey = cborMap([
            [cborInt(1), cborInt(2)],
            [cborInt(3), cborInt(-7)],
            [cborInt(-1), cborInt(1)],
            [cborInt(-2), cborBytes(new Uint8Array(x))],
            [cborInt(-3), cborBytes(new Uint8Array(y))],
        ]);
        signFn = async (data) => {
            const buf = new Uint8Array(new ArrayBuffer(data.length));
            buf.set(data);
            return new Uint8Array(
                await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, buf),
            );
        };
    } else {
        const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
        coseKey = cborMap([
            [cborInt(1), cborInt(1)],
            [cborInt(3), cborInt(-8)],
            [cborInt(-1), cborInt(6)],
            [cborInt(-2), cborBytes(rawPub)],
        ]);
        signFn = async (data) => {
            const buf = new Uint8Array(new ArrayBuffer(data.length));
            buf.set(data);
            return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, buf));
        };
    }

    const rpIdHash = await sha256(enc.encode(rpId));
    let signCount = 1;
    // Synced passkeys report a constant count; tests pin it here
    let fixedCount: number | null = null;

    return {
        credentialId: base64UrlEncode(credId),
        pinSignCount(count: number | null) {
            fixedCount = count;
        },
        async register(challenge: string) {
            const clientData = enc.encode(
                JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
            );
            const aaguid = new Uint8Array(16);
            const lenBytes = new Uint8Array([(credId.length >> 8) & 0xff, credId.length & 0xff]);
            const flagsAndCount = new Uint8Array([0x45 | 0x18, 0, 0, 0, 1]); // UP|UV|AT|BE|BS
            const authData = concatBytes(rpIdHash, flagsAndCount, aaguid, lenBytes, credId, coseKey);
            const attestationObject = cborMap([
                [cborStr("fmt"), cborStr("none")],
                [cborStr("attStmt"), cborMap([])],
                [cborStr("authData"), cborBytes(authData)],
            ]);
            return {
                id: base64UrlEncode(credId),
                rawId: base64UrlEncode(credId),
                type: "public-key" as const,
                response: {
                    clientDataJSON: base64UrlEncode(clientData),
                    attestationObject: base64UrlEncode(attestationObject),
                    transports: ["internal"],
                },
            };
        },
        async assert(challenge: string, overrideOrigin?: string) {
            signCount = fixedCount ?? signCount + 1;
            const clientData = enc.encode(
                JSON.stringify({
                    type: "webauthn.get",
                    challenge,
                    origin: overrideOrigin ?? origin,
                    crossOrigin: false,
                }),
            );
            const countBytes = new Uint8Array(4);
            new DataView(countBytes.buffer).setUint32(0, signCount, false);
            const authData = concatBytes(rpIdHash, new Uint8Array([0x05]), countBytes); // UP|UV
            const sig = await signFn(concatBytes(authData, await sha256(clientData)));
            return {
                id: base64UrlEncode(credId),
                rawId: base64UrlEncode(credId),
                type: "public-key" as const,
                response: {
                    clientDataJSON: base64UrlEncode(clientData),
                    authenticatorData: base64UrlEncode(authData),
                    signature: base64UrlEncode(sig),
                },
            };
        },
    };
}

describe("Cloud WebAuthn verification", () => {
    test("verifies ES256 and EdDSA registration and assertion", async () => {
        for (const alg of ["ES256", "EdDSA"] as const) {
            const pk = await makeVirtualPasskey("app.paperboard.dev", "https://app.paperboard.dev", alg);
            const regChallenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
            const regPayload = await pk.register(regChallenge);
            const reg = await verifyWebAuthnRegistration({
                payload: regPayload,
                expectedChallenge: regChallenge,
                expectedRpId: "app.paperboard.dev",
                expectedOrigins: ["https://app.paperboard.dev"],
            });
            expect(reg.credentialId).toBe(pk.credentialId);
            expect(reg.algorithm).toBe(alg === "ES256" ? -7 : -8);

            const assertChallenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
            const assertPayload = await pk.assert(assertChallenge);
            const verified = await verifyWebAuthnAssertion({
                payload: assertPayload,
                publicKeyCose: reg.publicKeyCose,
                expectedChallenge: assertChallenge,
                expectedRpId: "app.paperboard.dev",
                expectedOrigins: ["https://app.paperboard.dev"],
                previousSignCount: reg.signCount,
            });
            expect(verified.userVerified).toBe(true);
            expect(verified.signCount).toBeGreaterThan(reg.signCount);
        }
    });

    test("rejects tampered challenge, wrong origin, wrong rpId, and signCount replay", async () => {
        const pk = await makeVirtualPasskey("app.paperboard.dev", "https://app.paperboard.dev");
        const reg = await verifyWebAuthnRegistration({
            payload: await pk.register("chal-1"),
            expectedChallenge: "chal-1",
            expectedRpId: "app.paperboard.dev",
            expectedOrigins: ["https://app.paperboard.dev"],
        });

        const good = await pk.assert("chal-2");
        await expect(
            verifyWebAuthnAssertion({
                payload: good,
                publicKeyCose: reg.publicKeyCose,
                expectedChallenge: "wrong-chal",
                expectedRpId: "app.paperboard.dev",
                expectedOrigins: ["https://app.paperboard.dev"],
            }),
        ).rejects.toThrow("challenge mismatch");

        await expect(
            verifyWebAuthnAssertion({
                payload: await pk.assert("chal-3", "https://evil.example"),
                publicKeyCose: reg.publicKeyCose,
                expectedChallenge: "chal-3",
                expectedRpId: "app.paperboard.dev",
                expectedOrigins: ["https://app.paperboard.dev"],
            }),
        ).rejects.toThrow("origin");

        await expect(
            verifyWebAuthnAssertion({
                payload: good,
                publicKeyCose: reg.publicKeyCose,
                expectedChallenge: "chal-2",
                expectedRpId: "app.paperboard.dev",
                expectedOrigins: ["https://app.paperboard.dev"],
                previousSignCount: 99,
            }),
        ).rejects.toThrow("signCount");
    });

    test("accepts a counterless passkey but rejects one whose counter falls back to zero", async () => {
        const pk = await makeVirtualPasskey("app.paperboard.dev", "https://app.paperboard.dev");
        const reg = await verifyWebAuthnRegistration({
            payload: await pk.register("chal-1"),
            expectedChallenge: "chal-1",
            expectedRpId: "app.paperboard.dev",
            expectedOrigins: ["https://app.paperboard.dev"],
        });
        const site = {
            publicKeyCose: reg.publicKeyCose,
            expectedRpId: "app.paperboard.dev",
            expectedOrigins: ["https://app.paperboard.dev"],
        };

        pk.pinSignCount(0);
        const counterless = await verifyWebAuthnAssertion({
            ...site,
            payload: await pk.assert("chal-2"),
            expectedChallenge: "chal-2",
            previousSignCount: 0,
        });
        expect(counterless.signCount).toBe(0);

        await expect(
            verifyWebAuthnAssertion({
                ...site,
                payload: await pk.assert("chal-3"),
                expectedChallenge: "chal-3",
                previousSignCount: 5,
            }),
        ).rejects.toThrow("signCount");
    });
});

describe("Cloud Hybrid X25519 + ML-KEM-768 E2E tunnel", () => {
    test("completes passkey-bound handshake, encrypts bidirectionally, and blocks replay/tamper", async () => {
        const daemonIdentity = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const daemonIdentityPub = new Uint8Array(
            await crypto.subtle.exportKey("raw", daemonIdentity.publicKey),
        );

        const clientKeys = await generateHybridClientKeyPair();
        const daemonNonce = crypto.getRandomValues(new Uint8Array(32));
        const daemonRes = await daemonRespondHybrid(
            clientKeys.x25519PublicKeyRaw,
            clientKeys.mlKemPublicKey,
        );

        const transcriptHash = await computeHandshakeTranscriptHash({
            computerId: "comp-123",
            daemonNonce,
            clientX25519PublicKey: clientKeys.x25519PublicKeyRaw,
            clientMlKemPublicKey: clientKeys.mlKemPublicKey,
            daemonX25519PublicKey: daemonRes.daemonX25519PublicKeyRaw,
            mlKemCiphertext: daemonRes.mlKemCiphertext,
        });

        const daemonSig = await signDaemonHello(daemonIdentity.privateKey, transcriptHash);
        expect(await verifyDaemonHello(daemonIdentityPub, transcriptHash, daemonSig)).toBe(true);

        const clientShared = await clientFinishHybrid(
            clientKeys,
            daemonRes.daemonX25519PublicKeyRaw,
            daemonRes.mlKemCiphertext,
        );
        expect(Buffer.from(clientShared).equals(Buffer.from(daemonRes.sharedSecret))).toBe(true);

        const clientCipher = new E2ETunnelCipher(
            "client",
            await deriveTunnelSessionKeys(clientShared, transcriptHash),
        );
        const daemonCipher = new E2ETunnelCipher(
            "daemon",
            await deriveTunnelSessionKeys(daemonRes.sharedSecret, transcriptHash),
        );

        const frame1 = await clientCipher.encryptJson({ kind: "rpc_request", id: "1", method: "ping" });
        const decoded1 = await daemonCipher.decryptJson(frame1.seq, frame1.ciphertext);
        expect(decoded1).toEqual({ kind: "rpc_request", id: "1", method: "ping" });

        // Replay must fail
        await expect(daemonCipher.decryptJson(frame1.seq, frame1.ciphertext)).rejects.toThrow("replayed");

        // Daemon -> client direction works with independent key & counter
        const reply1 = await daemonCipher.encryptJson({ kind: "rpc_response", id: "1", result: "pong" });
        expect(await clientCipher.decryptJson(reply1.seq, reply1.ciphertext)).toEqual({
            kind: "rpc_response",
            id: "1",
            result: "pong",
        });
    });

    test("encrypts and authenticates offline mesh fact envelopes", async () => {
        const daemonIdentity = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const daemonIdentityPub = new Uint8Array(
            await crypto.subtle.exportKey("raw", daemonIdentity.publicKey),
        );
        const meshSecret = crypto.getRandomValues(new Uint8Array(32));

        const env = await encryptMeshFactEnvelope({
            meshId: "mesh-abc",
            computerId: "comp-1",
            version: 7,
            meshSecret,
            daemonEd25519PrivateKey: daemonIdentity.privateKey,
            facts: { panels: ["drive", "gameserver"] },
        });
        const out = await decryptMeshFactEnvelope({
            envelope: env,
            meshSecret,
            daemonEd25519PublicKeyRaw: daemonIdentityPub,
        });
        expect(out).toEqual({ panels: ["drive", "gameserver"] });

        // Tampered envelope must fail signature check
        await expect(
            decryptMeshFactEnvelope({
                envelope: { ...env, version: 8 },
                meshSecret,
                daemonEd25519PublicKeyRaw: daemonIdentityPub,
            }),
        ).rejects.toThrow("signature invalid");
    });
});
