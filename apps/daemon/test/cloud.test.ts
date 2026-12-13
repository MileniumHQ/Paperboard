import "testkit/setup";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { pairCranes } from "testkit/pairing";
import { waitFor, TEST_TIMEOUT_MS } from "testkit/wait";
import { createServer } from "node:http";
import { describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { WebSocketServer, type WebSocket } from "ws";
import {
    base64UrlDecode,
    base64UrlEncode,
    clientFinishHybrid,
    CLOUD_E2E_ALG,
    computeHandshakeTranscriptHash,
    concatBytes,
    deriveTunnelSessionKeys,
    E2ETunnelCipher,
    generateHybridClientKeyPair,
    sha256,
    verifyDaemonHello,
    type CloudMeshFactEnvelope,
    type McpScope,
    type McpSignedGrant,
    type RelayAuthResult,
    type RelayClientAuth,
    type RelayClientHello,
    type RelayDaemonHello,
    type RelayEncryptedFrame,
    type RelayWireMessage,
    type TunnelInnerMessage,
    type WebAuthnAssertionPayload,
} from "@mileniumhq/paperapi/cloud";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import {
    CLOUD_TRUST_FILE,
    CloudMeshSync,
    CloudRelayClient,
    CloudTrustStore,
    computeMcpGrantChallenge,
    DaemonRelaySession,
} from "../src/cloud/index";

const encoder = new TextEncoder();

function makeTempDir(prefix = "pb-cloud-test-"): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------------------
// Minimal CBOR encoder for constructing a real ES256 (P-256) COSE public key
// ---------------------------------------------------------------------------

function cborInt(n: number): Uint8Array {
    if (n >= 0) {
        if (n < 24) return new Uint8Array([n]);
        if (n < 256) return new Uint8Array([24, n]);
        throw new Error("unsupported int");
    }
    const v = -1 - n;
    if (v < 24) return new Uint8Array([0x20 | v]);
    if (v < 256) return new Uint8Array([0x38, v]);
    throw new Error("unsupported neg int");
}

function cborBytes(bytes: Uint8Array): Uint8Array {
    if (bytes.length < 24) {
        return concatBytes(new Uint8Array([0x40 | bytes.length]), bytes);
    }
    if (bytes.length < 256) {
        return concatBytes(new Uint8Array([0x58, bytes.length]), bytes);
    }
    throw new Error("unsupported byte string len");
}

function encodeEs256CoseKey(x: Uint8Array, y: Uint8Array): Uint8Array {
    // CBOR map of 5 pairs:
    //   1 (kty): 2 (EC2)
    //   3 (alg): -7 (ES256)
    //  -1 (crv): 1 (P-256)
    //  -2 (x):   32-byte x coordinate
    //  -3 (y):   32-byte y coordinate
    return concatBytes(
        new Uint8Array([0xa5]),
        cborInt(1), cborInt(2),
        cborInt(3), cborInt(-7),
        cborInt(-1), cborInt(1),
        cborInt(-2), cborBytes(x),
        cborInt(-3), cborBytes(y),
    );
}

interface VirtualPasskey {
    id: string;
    name: string;
    algorithm: -7;
    publicKeyCose: string;
    privateKey: CryptoKey;
    signCount: number;
    signAssertion(opts: {
        challenge: string;
        rpId: string;
        origin: string;
        userVerified?: boolean;
        advanceSignCount?: boolean;
    }): Promise<WebAuthnAssertionPayload>;
}

async function createVirtualPasskey(id: string, name = "Test Passkey"): Promise<VirtualPasskey> {
    const pair = (await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const x = base64UrlDecode(jwk.x!);
    const y = base64UrlDecode(jwk.y!);
    const cose = encodeEs256CoseKey(x, y);

    const passkey: VirtualPasskey = {
        id,
        name,
        algorithm: -7,
        publicKeyCose: base64UrlEncode(cose),
        privateKey: pair.privateKey,
        signCount: 0,
        async signAssertion({ challenge, rpId, origin, userVerified = true, advanceSignCount = true }) {
            if (advanceSignCount) passkey.signCount += 1;
            const clientDataJSON = encoder.encode(
                JSON.stringify({
                    type: "webauthn.get",
                    challenge,
                    origin,
                    crossOrigin: false,
                }),
            );
            const rpIdHash = await sha256(encoder.encode(rpId));
            const flags = 0x01 | (userVerified ? 0x04 : 0x00);
            const authData = new Uint8Array(new ArrayBuffer(37));
            authData.set(rpIdHash, 0);
            authData[32] = flags;
            new DataView(authData.buffer).setUint32(33, passkey.signCount, false);

            const clientDataHash = await sha256(clientDataJSON);
            const signedData = concatBytes(authData, clientDataHash);
            const rawSig = new Uint8Array(
                await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signedData),
            );
            return {
                id,
                rawId: id,
                type: "public-key",
                response: {
                    clientDataJSON: base64UrlEncode(clientDataJSON),
                    authenticatorData: base64UrlEncode(authData),
                    signature: base64UrlEncode(rawSig),
                },
            };
        },
    };
    return passkey;
}

async function createLinkedTrustStore(
    dir: string,
    passkey: VirtualPasskey,
    opts: { computerId?: string; accountId?: string; cloudOrigin?: string; meshId?: string; daemonToken?: string } = {},
    store = new CloudTrustStore(dir),
): Promise<CloudTrustStore> {
    const origin = opts.cloudOrigin ?? "https://cloud.paperboard.dev";
    const { challenge } = store.issueLinkChallenge();
    await store.linkLocal({
        computerId: opts.computerId ?? "comp-alpha",
        accountId: opts.accountId ?? "acct-1",
        cloudOrigin: origin,
        daemonToken: opts.daemonToken ?? "daemon-tok-secret",
        meshId: opts.meshId ?? "mesh-1",
        passkey,
        assertion: await passkey.signAssertion({ challenge, origin, rpId: new URL(origin).hostname }),
    });
    return store;
}

describe("CloudTrustStore", () => {
    test("link requires this daemon's single-use challenge, the matching key and user verification", async () => {
        const dir = makeTempDir();
        try {
            const store = new CloudTrustStore(dir);
            const passkey = await createVirtualPasskey("owner");
            const other = await createVirtualPasskey("owner");
            const origin = "https://cloud.paperboard.dev";
            const site = { origin, rpId: "cloud.paperboard.dev" };
            const link = { passkey, cloudOrigin: origin, computerId: "c", accountId: "a", meshId: "m", daemonToken: "token" };
            const first = store.issueLinkChallenge();
            expect(base64UrlDecode(first.challenge)).toHaveLength(32);
            const unsigned = await passkey.signAssertion({ ...site, challenge: first.challenge, userVerified: false });
            await expect(store.linkLocal({ ...link, assertion: unsigned })).rejects.toThrow("verification");
            const replay = await passkey.signAssertion({ ...site, challenge: first.challenge });
            await expect(store.linkLocal({ ...link, assertion: replay })).rejects.toThrow("challenge");
            store.issueLinkChallenge();
            await expect(store.linkLocal({ ...link, assertion: replay })).rejects.toThrow("challenge");
            const { challenge } = store.issueLinkChallenge();
            const assertion = await other.signAssertion({ ...site, challenge });
            await expect(store.linkLocal({ ...link, assertion })).rejects.toThrow("signature");
            expect(store.isLinked()).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("persists identity key and pinned passkeys with 0600 perms and enforces pinned-only passkey addition", async () => {
        const dir = makeTempDir();
        try {
            const ownerKey = await createVirtualPasskey("pk-owner", "Owner Key");
            const secondKey = await createVirtualPasskey("pk-second", "Second Key");
            const attackerKey = await createVirtualPasskey("pk-attacker", "Attacker Key");

            const store = await createLinkedTrustStore(dir, ownerKey);
            const trustFile = path.join(dir, CLOUD_TRUST_FILE);
            expect(fs.existsSync(trustFile)).toBe(true);
            if (process.platform !== "win32") {
                const mode = fs.statSync(trustFile).mode & 0o777;
                expect(mode).toBe(0o600);
            }

            const identityPub = await store.getIdentityPublicKey();

            // Reloading from disk preserves identity key & pinned passkeys
            const reloaded = new CloudTrustStore(dir);
            expect(await reloaded.getIdentityPublicKey()).toBe(identityPub);
            expect(reloaded.getPinnedPasskeyIds()).toEqual(["pk-owner"]);

            // Unpinned passkey CANNOT authorize adding a new passkey
            const site = { rpId: "cloud.paperboard.dev", origin: "https://cloud.paperboard.dev" };
            const first = reloaded.issuePinChallenge(secondKey);
            const attackerAssertion = await attackerKey.signAssertion({ ...site, challenge: first.challenge });
            await expect(reloaded.pinPasskeyWithAssertion(attackerAssertion)).rejects.toThrow("not pinned");
            const reused = await ownerKey.signAssertion({ ...site, challenge: first.challenge });
            await expect(reloaded.pinPasskeyWithAssertion(reused)).rejects.toThrow("challenge");
            reloaded.issuePinChallenge(secondKey);
            await expect(reloaded.pinPasskeyWithAssertion(reused)).rejects.toThrow("challenge");
            const { challenge } = reloaded.issuePinChallenge(secondKey);
            const ownerAssertion = await ownerKey.signAssertion({ ...site, challenge });
            await reloaded.pinPasskeyWithAssertion(ownerAssertion);
            await expect(reloaded.pinPasskeyWithAssertion(ownerAssertion)).rejects.toThrow("challenge");
            expect(reloaded.getPinnedPasskeyIds().sort()).toEqual(["pk-owner", "pk-second"]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

/** A session signed in with a pinned passkey, and the client's end of its cipher. */
async function openPasskeySession(dir: string, handlers: ConstructorParameters<typeof DaemonRelaySession>[0]["handlers"]) {
    const ownerKey = await createVirtualPasskey("pk-owner");
    const store = await createLinkedTrustStore(dir, ownerKey);
    const sent: RelayWireMessage[] = [];
    const session = new DaemonRelaySession({ trustStore: store, handlers, send: (msg) => sent.push(msg) });
    const clientHybrid = await generateHybridClientKeyPair();
    await session.handleMessage({
        type: "e2e:client_hello",
        algorithm: CLOUD_E2E_ALG,
        clientId: "client-browser-1",
        x25519PublicKey: base64UrlEncode(clientHybrid.x25519PublicKeyRaw),
        mlKemPublicKey: base64UrlEncode(clientHybrid.mlKemPublicKey),
    });
    const hello = sent.shift() as RelayDaemonHello;
    const daemonX25519 = base64UrlDecode(hello.x25519PublicKey);
    const mlKemCiphertext = base64UrlDecode(hello.mlKemCiphertext);
    const transcriptHash = await computeHandshakeTranscriptHash({
        computerId: hello.computerId,
        daemonNonce: base64UrlDecode(hello.daemonNonce),
        clientX25519PublicKey: clientHybrid.x25519PublicKeyRaw,
        clientMlKemPublicKey: clientHybrid.mlKemPublicKey,
        daemonX25519PublicKey: daemonX25519,
        mlKemCiphertext,
    });
    const sharedSecret = await clientFinishHybrid(clientHybrid, daemonX25519, mlKemCiphertext);
    const clientCipher = new E2ETunnelCipher("client", await deriveTunnelSessionKeys(sharedSecret, transcriptHash));
    await session.handleMessage({
        type: "e2e:client_auth",
        authKind: "passkey",
        assertion: await ownerKey.signAssertion({
            challenge: base64UrlEncode(transcriptHash),
            rpId: "cloud.paperboard.dev",
            origin: "https://cloud.paperboard.dev",
        }),
    });
    expect(sent.shift()).toEqual({ type: "e2e:auth_result", ok: true });
    return { session, sent, clientCipher };
}

describe("DaemonRelaySession E2E Handshake & Security Boundary", () => {
    test("carries one PaperCrane socket in order while frames arrive without waiting for each other", async () => {
        const dir = makeTempDir();
        try {
            const heard: string[] = [];
            let opened = 0;
            let closed = 0;
            const { session, sent, clientCipher } = await openPasskeySession(dir, {
                onCraneStream: (peer) => {
                    opened += 1;
                    return {
                        send: (data) => {
                            heard.push(data);
                            peer.send(`echo ${data}`);
                        },
                        close: () => {
                            closed += 1;
                        },
                    };
                },
            });

            // the relay hands frames over as they come: none waits for the one before
            const frames = await Promise.all(
                Array.from({ length: 24 }, (_, i) => clientCipher.encryptJson({ kind: "crane", data: `frame ${i}` } satisfies TunnelInnerMessage)),
            );
            await Promise.all(frames.map((frame) => session.handleMessage({ type: "e2e:frame", ...frame })));
            // wait for all 24 echoed frames to arrive deterministically
            const deadline = Date.now() + 2_000;
            while (sent.length < 24 && Date.now() < deadline) {
                // quiet: polling loop for async encrypted echo frames
                await new Promise((resolve) => setTimeout(resolve, 5));
            }

            const expected = frames.map((_, i) => `frame ${i}`);
            expect(session.getState()).toBe("authenticated");
            expect(opened).toBe(1);
            expect(heard).toEqual(expected);
            const echoes: string[] = [];
            for (const wire of sent as RelayEncryptedFrame[]) {
                const inner = await clientCipher.decryptJson<TunnelInnerMessage>(wire.seq, wire.ciphertext);
                if (inner.kind === "crane") echoes.push(inner.data);
            }
            expect(echoes).toEqual(expected.map((data) => `echo ${data}`));

            // a client that lets its socket go gets a fresh one with its next frame
            for (const inner of [{ kind: "crane_closed", reason: "reconnecting" }, { kind: "crane", data: "again" }] satisfies TunnelInnerMessage[]) {
                const frame = await clientCipher.encryptJson(inner);
                await session.handleMessage({ type: "e2e:frame", ...frame });
            }
            expect(closed).toBe(1);
            expect(opened).toBe(2);
            expect(heard.at(-1)).toBe("again");

            session.close("done");
            expect(closed).toBe(2);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("completes real hybrid X25519 + ML-KEM-768 handshake with ES256 passkey and runs encrypted RPC round-trip", async () => {
        const dir = makeTempDir();
        try {
            const ownerKey = await createVirtualPasskey("pk-owner");
            const store = await createLinkedTrustStore(dir, ownerKey);
            const daemonIdentity = await store.getIdentityKeyPair();

            const sent: RelayWireMessage[] = [];
            let closedReason: string | undefined;

            const session = new DaemonRelaySession({
                trustStore: store,
                handlers: {
                    onRpcRequest: async (req) => ({
                        result: { echo: req.method, params: req.params, ok: true },
                    }),
                },
                send: (msg) => sent.push(msg),
                close: (reason) => {
                    closedReason = reason;
                },
            });

            // 1. Client sends RelayClientHello
            const clientHybrid = await generateHybridClientKeyPair();
            const clientHello: RelayClientHello = {
                type: "e2e:client_hello",
                algorithm: CLOUD_E2E_ALG,
                clientId: "client-browser-1",
                x25519PublicKey: base64UrlEncode(clientHybrid.x25519PublicKeyRaw),
                mlKemPublicKey: base64UrlEncode(clientHybrid.mlKemPublicKey),
            };
            await session.handleMessage(clientHello);

            expect(sent.length).toBe(1);
            const daemonHello = sent[0] as RelayDaemonHello;
            expect(daemonHello.type).toBe("e2e:daemon_hello");
            expect(daemonHello.computerId).toBe("comp-alpha");
            expect(daemonHello.pinnedPasskeyIds).toEqual(["pk-owner"]);

            // 2. Client verifies daemon Ed25519 signature over transcript hash
            const daemonNonce = base64UrlDecode(daemonHello.daemonNonce);
            const daemonX25519 = base64UrlDecode(daemonHello.x25519PublicKey);
            const mlKemCiphertext = base64UrlDecode(daemonHello.mlKemCiphertext);
            const transcriptHash = await computeHandshakeTranscriptHash({
                computerId: daemonHello.computerId,
                daemonNonce,
                clientX25519PublicKey: clientHybrid.x25519PublicKeyRaw,
                clientMlKemPublicKey: clientHybrid.mlKemPublicKey,
                daemonX25519PublicKey: daemonX25519,
                mlKemCiphertext,
            });
            const sigOk = await verifyDaemonHello(
                daemonIdentity.publicKeyRaw,
                transcriptHash,
                daemonHello.daemonSignature,
            );
            expect(sigOk).toBe(true);

            // 3. Client finishes hybrid key exchange & signs transcriptHash with pinned passkey
            const sharedSecret = await clientFinishHybrid(clientHybrid, daemonX25519, mlKemCiphertext);
            const clientKeys = await deriveTunnelSessionKeys(sharedSecret, transcriptHash);
            const clientCipher = new E2ETunnelCipher("client", clientKeys);

            const assertion = await ownerKey.signAssertion({
                challenge: base64UrlEncode(transcriptHash),
                rpId: "cloud.paperboard.dev",
                origin: "https://cloud.paperboard.dev",
            });
            const clientAuth: RelayClientAuth = {
                type: "e2e:client_auth",
                authKind: "passkey",
                assertion,
            };
            await session.handleMessage(clientAuth);

            expect(sent.length).toBe(2);
            const authRes = sent[1] as RelayAuthResult;
            expect(authRes).toEqual({ type: "e2e:auth_result", ok: true });
            expect(session.getState()).toBe("authenticated");
            expect(closedReason).toBeUndefined();

            // 4. Encrypted RPC round-trip
            const rpcFrame = await clientCipher.encryptJson({
                kind: "rpc_request",
                id: "req-42",
                method: "system:info",
                params: { detail: true },
            } satisfies TunnelInnerMessage);
            await session.handleMessage({
                type: "e2e:frame",
                seq: rpcFrame.seq,
                ciphertext: rpcFrame.ciphertext,
            });

            expect(sent.length).toBe(3);
            const replyFrame = sent[2] as RelayEncryptedFrame;
            expect(replyFrame.type).toBe("e2e:frame");
            expect(replyFrame.seq).toBe(0);
            const decrypted = await clientCipher.decryptJson<TunnelInnerMessage>(
                replyFrame.seq,
                replyFrame.ciphertext,
            );
            expect(decrypted).toEqual({
                kind: "rpc_response",
                id: "req-42",
                result: { echo: "system:info", params: { detail: true }, ok: true },
            });

            // 5. Replayed frame (seq=0 again) MUST be rejected and close the session
            await session.handleMessage({
                type: "e2e:frame",
                seq: rpcFrame.seq,
                ciphertext: rpcFrame.ciphertext,
            });
            expect(session.getState()).toBe("closed");
            expect(closedReason).toContain("replayed");
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("rejects unpinned passkey, tampered assertion, and wrong origin", async () => {
        const dir = makeTempDir();
        try {
            const ownerKey = await createVirtualPasskey("pk-owner");
            const unpinnedKey = await createVirtualPasskey("pk-unpinned");
            const store = await createLinkedTrustStore(dir, ownerKey);

            const runAuthAttempt = async (
                buildAuth: (transcriptHash: Uint8Array) => Promise<RelayClientAuth>,
            ) => {
                const sent: RelayWireMessage[] = [];
                let closed = false;
                const session = new DaemonRelaySession({
                    trustStore: store,
                    handlers: {},
                    send: (m) => sent.push(m),
                    close: () => {
                        closed = true;
                    },
                });
                const clientHybrid = await generateHybridClientKeyPair();
                await session.handleMessage({
                    type: "e2e:client_hello",
                    algorithm: CLOUD_E2E_ALG,
                    clientId: "client-1",
                    x25519PublicKey: base64UrlEncode(clientHybrid.x25519PublicKeyRaw),
                    mlKemPublicKey: base64UrlEncode(clientHybrid.mlKemPublicKey),
                });
                const daemonHello = sent[0] as RelayDaemonHello;
                const transcriptHash = await computeHandshakeTranscriptHash({
                    computerId: daemonHello.computerId,
                    daemonNonce: base64UrlDecode(daemonHello.daemonNonce),
                    clientX25519PublicKey: clientHybrid.x25519PublicKeyRaw,
                    clientMlKemPublicKey: clientHybrid.mlKemPublicKey,
                    daemonX25519PublicKey: base64UrlDecode(daemonHello.x25519PublicKey),
                    mlKemCiphertext: base64UrlDecode(daemonHello.mlKemCiphertext),
                });
                await session.handleMessage(await buildAuth(transcriptHash));
                return { result: sent[1] as RelayAuthResult, closed, state: session.getState() };
            };

            // Unpinned passkey
            const unpinned = await runAuthAttempt(async (th) => ({
                type: "e2e:client_auth",
                authKind: "passkey",
                assertion: await unpinnedKey.signAssertion({
                    challenge: base64UrlEncode(th),
                    rpId: "cloud.paperboard.dev",
                    origin: "https://cloud.paperboard.dev",
                }),
            }));
            expect(unpinned.result.ok).toBe(false);
            expect(unpinned.result.error).toContain("not pinned");
            expect(unpinned.closed).toBe(true);

            // Tampered signature
            const tampered = await runAuthAttempt(async (th) => {
                const assertion = await ownerKey.signAssertion({
                    challenge: base64UrlEncode(th),
                    rpId: "cloud.paperboard.dev",
                    origin: "https://cloud.paperboard.dev",
                });
                const sigBytes = base64UrlDecode(assertion.response.signature);
                sigBytes[0] = sigBytes[0]! ^ 0xff;
                assertion.response.signature = base64UrlEncode(sigBytes);
                return { type: "e2e:client_auth", authKind: "passkey", assertion };
            });
            expect(tampered.result.ok).toBe(false);
            expect(tampered.result.error).toContain("signature invalid");
            expect(tampered.closed).toBe(true);

            // Wrong origin (phishing site)
            const wrongOrigin = await runAuthAttempt(async (th) => ({
                type: "e2e:client_auth",
                authKind: "passkey",
                assertion: await ownerKey.signAssertion({
                    challenge: base64UrlEncode(th),
                    rpId: "cloud.paperboard.dev",
                    origin: "https://evil.example.com",
                }),
            }));
            expect(wrongOrigin.result.ok).toBe(false);
            expect(wrongOrigin.result.error).toContain("origin");
            expect(wrongOrigin.closed).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("enforces MCP signed grant scopes, computerId, and expiry", async () => {
        const dir = makeTempDir();
        try {
            const ownerKey = await createVirtualPasskey("pk-owner");
            const store = await createLinkedTrustStore(dir, ownerKey, {
                computerId: "comp-alpha",
                accountId: "acct-1",
            });

            const signGrant = async (overrides: {
                scopes: McpScope[];
                computerIds: string[];
                expiresAt: number;
            }): Promise<McpSignedGrant> => {
                const base = {
                    version: 1 as const,
                    grantId: "grant-1",
                    accountId: "acct-1",
                    clientId: "claude-desktop",
                    clientName: "Claude Desktop",
                    scopes: overrides.scopes,
                    computerIds: overrides.computerIds,
                    issuedAt: 1_000,
                    expiresAt: overrides.expiresAt,
                    passkeyId: ownerKey.id,
                };
                const challenge = await computeMcpGrantChallenge(base);
                const webauthn = await ownerKey.signAssertion({
                    challenge,
                    rpId: "cloud.paperboard.dev",
                    origin: "https://cloud.paperboard.dev",
                });
                return { ...base, webauthn };
            };

            const now = 10_000;
            const mcpCalls: string[] = [];

            const startMcpSession = async (grant: McpSignedGrant) => {
                const sent: RelayWireMessage[] = [];
                const session = new DaemonRelaySession({
                    trustStore: store,
                    now: () => now,
                    handlers: {
                        onMcpRequest: async (req) => {
                            const p = req.payload as { id: number; method: string; params?: { name?: string } };
                            if (p.method === "tools/call") {
                                mcpCalls.push(p.params?.name ?? "");
                                return {
                                    jsonrpc: "2.0",
                                    id: p.id,
                                    result: { content: [{ type: "text", text: `ok:${p.params?.name}` }] },
                                };
                            }
                            if (p.method === "tools/list") {
                                return {
                                    jsonrpc: "2.0",
                                    id: p.id,
                                    result: {
                                        tools: [
                                            { name: "search_blocks" },
                                            { name: "read_block" },
                                            { name: "run_block" },
                                            { name: "run_dangerous_block" },
                                        ],
                                    },
                                };
                            }
                            return { jsonrpc: "2.0", id: p.id, result: {} };
                        },
                    },
                    send: (m) => sent.push(m),
                });

                const clientHybrid = await generateHybridClientKeyPair();
                await session.handleMessage({
                    type: "e2e:client_hello",
                    algorithm: CLOUD_E2E_ALG,
                    clientId: "mcp-proxy",
                    x25519PublicKey: base64UrlEncode(clientHybrid.x25519PublicKeyRaw),
                    mlKemPublicKey: base64UrlEncode(clientHybrid.mlKemPublicKey),
                });
                const daemonHello = sent[0] as RelayDaemonHello;
                const transcriptHash = await computeHandshakeTranscriptHash({
                    computerId: daemonHello.computerId,
                    daemonNonce: base64UrlDecode(daemonHello.daemonNonce),
                    clientX25519PublicKey: clientHybrid.x25519PublicKeyRaw,
                    clientMlKemPublicKey: clientHybrid.mlKemPublicKey,
                    daemonX25519PublicKey: base64UrlDecode(daemonHello.x25519PublicKey),
                    mlKemCiphertext: base64UrlDecode(daemonHello.mlKemCiphertext),
                });
                const sharedSecret = await clientFinishHybrid(
                    clientHybrid,
                    base64UrlDecode(daemonHello.x25519PublicKey),
                    base64UrlDecode(daemonHello.mlKemCiphertext),
                );
                const keys = await deriveTunnelSessionKeys(sharedSecret, transcriptHash);
                const clientCipher = new E2ETunnelCipher("client", keys);

                await session.handleMessage({
                    type: "e2e:client_auth",
                    authKind: "mcp_grant",
                    mcpGrant: grant,
                });

                return { session, sent, clientCipher, authResult: sent[1] as RelayAuthResult };
            };

            // 1. Valid grant with ["discover", "read"] allows read_block, blocks run_dangerous_block
            const readOnlyGrant = await signGrant({
                scopes: ["discover", "read"],
                computerIds: ["comp-alpha"],
                expiresAt: now + 60_000,
            });
            const { session, sent, clientCipher, authResult } = await startMcpSession(readOnlyGrant);
            expect(authResult.ok).toBe(true);

            // read_block succeeds
            const readFrame = await clientCipher.encryptJson({
                kind: "mcp_request",
                id: "m-1",
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_block" } },
            } satisfies TunnelInnerMessage);
            await session.handleMessage({ type: "e2e:frame", ...readFrame });
            const readReply = await clientCipher.decryptJson<{ kind: "mcp_response"; payload: { result?: unknown } }>(
                (sent[2] as RelayEncryptedFrame).seq,
                (sent[2] as RelayEncryptedFrame).ciphertext,
            );
            expect(readReply.payload.result).toEqual({
                content: [{ type: "text", text: "ok:read_block" }],
            });
            expect(mcpCalls).toEqual(["read_block"]);

            // run_dangerous_block is blocked by daemon without calling handler
            const dangerousFrame = await clientCipher.encryptJson({
                kind: "mcp_request",
                id: "m-2",
                payload: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "run_dangerous_block" } },
            } satisfies TunnelInnerMessage);
            await session.handleMessage({ type: "e2e:frame", ...dangerousFrame });
            const dangerousReply = await clientCipher.decryptJson<{
                kind: "mcp_response";
                payload: { error?: { code: number; message: string } };
            }>((sent[3] as RelayEncryptedFrame).seq, (sent[3] as RelayEncryptedFrame).ciphertext);
            expect(dangerousReply.payload.error?.code).toBe(-32003);
            expect(dangerousReply.payload.error?.message).toContain("run_dangerous");
            expect(mcpCalls).toEqual(["read_block"]);

            // tools/list is filtered to only permitted scopes
            const listFrame = await clientCipher.encryptJson({
                kind: "mcp_request",
                id: "m-3",
                payload: { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
            } satisfies TunnelInnerMessage);
            await session.handleMessage({ type: "e2e:frame", ...listFrame });
            const listReply = await clientCipher.decryptJson<{
                kind: "mcp_response";
                payload: { result: { tools: Array<{ name: string }> } };
            }>((sent[4] as RelayEncryptedFrame).seq, (sent[4] as RelayEncryptedFrame).ciphertext);
            expect(listReply.payload.result.tools.map((t) => t.name)).toEqual(["search_blocks", "read_block"]);

            // 2. Wrong computerId -> rejected at handshake
            const wrongComputerGrant = await signGrant({
                scopes: ["read"],
                computerIds: ["comp-other"],
                expiresAt: now + 60_000,
            });
            const wrongComputer = await startMcpSession(wrongComputerGrant);
            expect(wrongComputer.authResult.ok).toBe(false);
            expect(wrongComputer.authResult.error).toContain("computer");

            // 3. Expired grant -> rejected at handshake
            const expiredGrant = await signGrant({
                scopes: ["read"],
                computerIds: ["comp-alpha"],
                expiresAt: now - 1,
            });
            const expired = await startMcpSession(expiredGrant);
            expect(expired.authResult.ok).toBe(false);
            expect(expired.authResult.error).toContain("expired");
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("CloudRelayClient immediately serves a fresh E2E session on every account relink", async () => {
        const dir = makeTempDir();
        const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
        await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
        const port = (wss.address() as { port: number }).port;

        const store = new CloudTrustStore(dir);
        const relay = new CloudRelayClient({
            trustStore: store,
            initialBackoffMs: 60_000,
            handlers: { onRpcRequest: async (req) => ({ result: { handled: req.method } }) },
        });
        try {
            for (let i = 0; i < 4; i++) {
                const ownerKey = await createVirtualPasskey(`pk-${i}`);
                const computerId = `comp-${i}`;
                const daemonToken = `daemon-${i}`;
                await createLinkedTrustStore(dir, ownerKey, {
                    computerId, accountId: `acct-${i}`, daemonToken, cloudOrigin: `http://127.0.0.1:${port}`,
                }, store);
                const connected = new Promise<{ ws: WebSocket; authorization?: string }>((resolve) => {
                    wss.once("connection", (ws, req) => resolve({ ws, authorization: req.headers.authorization }));
                });
                if (i === 0) relay.start();
                else relay.reconnectNow();
                const { ws, authorization } = await connected;
                expect(authorization).toBe(`Bearer ${daemonToken}`);

                const nextMessage = () =>
                    new Promise<RelayWireMessage>((resolve) => {
                        ws.once("message", (raw) => resolve(JSON.parse(raw.toString("utf8")) as RelayWireMessage));
                    });

                const clientHybrid = await generateHybridClientKeyPair();
                const helloPromise = nextMessage();
                ws.send(
                    JSON.stringify({
                        type: "e2e:client_hello",
                        algorithm: CLOUD_E2E_ALG,
                        clientId: `ws-client-${i}`,
                        x25519PublicKey: base64UrlEncode(clientHybrid.x25519PublicKeyRaw),
                        mlKemPublicKey: base64UrlEncode(clientHybrid.mlKemPublicKey),
                    } satisfies RelayClientHello),
                );
                const daemonHello = (await helloPromise) as RelayDaemonHello;
                expect(daemonHello.computerId).toBe(computerId);
                expect(daemonHello.type).toBe("e2e:daemon_hello");

                const transcriptHash = await computeHandshakeTranscriptHash({
                    computerId: daemonHello.computerId,
                    daemonNonce: base64UrlDecode(daemonHello.daemonNonce),
                    clientX25519PublicKey: clientHybrid.x25519PublicKeyRaw,
                    clientMlKemPublicKey: clientHybrid.mlKemPublicKey,
                    daemonX25519PublicKey: base64UrlDecode(daemonHello.x25519PublicKey),
                    mlKemCiphertext: base64UrlDecode(daemonHello.mlKemCiphertext),
                });
                const sharedSecret = await clientFinishHybrid(
                    clientHybrid,
                    base64UrlDecode(daemonHello.x25519PublicKey),
                    base64UrlDecode(daemonHello.mlKemCiphertext),
                );
                const clientCipher = new E2ETunnelCipher(
                    "client",
                    await deriveTunnelSessionKeys(sharedSecret, transcriptHash),
                );

                const authPromise = nextMessage();
                ws.send(
                    JSON.stringify({
                        type: "e2e:client_auth",
                        authKind: "passkey",
                        assertion: await ownerKey.signAssertion({
                            challenge: base64UrlEncode(transcriptHash),
                            rpId: "127.0.0.1",
                            origin: `http://127.0.0.1:${port}`,
                        }),
                    } satisfies RelayClientAuth),
                );
                const authRes = (await authPromise) as RelayAuthResult;
                expect(authRes.ok).toBe(true);

                const rpcPromise = nextMessage();
                const reqFrame = await clientCipher.encryptJson({
                    kind: "rpc_request",
                    id: "r-1",
                    method: "panels:list",
                } satisfies TunnelInnerMessage);
                ws.send(JSON.stringify({ type: "e2e:frame", ...reqFrame }));

                const replyWire = (await rpcPromise) as RelayEncryptedFrame;
                const replyInner = await clientCipher.decryptJson<TunnelInnerMessage>(
                    replyWire.seq,
                    replyWire.ciphertext,
                );
                expect(replyInner).toEqual({
                    kind: "rpc_response",
                    id: "r-1",
                    result: { handled: "panels:list" },
                });

            }
        } finally {
            relay.stop();
            for (const client of wss.clients) client.terminate();
            await new Promise<void>((resolve) => wss.close(() => resolve()));
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("CloudMeshSync", () => {
    test("paired daemons exchange keys over LAN and can both read signed encrypted facts after restart", async () => {
        const server = createServer((_req, res) => res.end('{"envelopes":[]}'));
        const relay = new WebSocketServer({ server });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const cranes: CraneProcess[] = [];
        const request = async (crane: CraneProcess, route: string, body?: object) => {
            const result = await fetch(crane.httpUrl + "/cloud/" + route, {
                method: body ? "POST" : "GET",
                headers: { Authorization: `Bearer ${crane.token}`, "Content-Type": "application/json" },
                body: body && JSON.stringify(body),
            });
            const response = await result.json() as Record<string, string>;
            if (!result.ok) throw new Error(response.error);
            return response;
        };
        const owner = await createVirtualPasskey("owner");
        const site = { origin, rpId: "127.0.0.1" };
        async function computer(meshId: string) {
            const crane = await startCrane({ dataDir: dataDir(), host: "0.0.0.0" });
            cranes.push(crane);
            const { localComputerId, identityPublicKey } = await request(crane, "status");
            const { challenge } = await request(crane, "link/challenge", {});
            const assertion = await owner.signAssertion({ ...site, challenge });
            const link = { computerId: localComputerId, accountId: "home", cloudOrigin: origin, daemonToken: "daemon", meshId, passkey: owner, assertion };
            await request(crane, "link", link);
            await expect(request(crane, "link", link)).rejects.toThrow("challenge");
            return { crane, id: localComputerId, identityPublicKey, load: () => new CloudTrustStore(path.join(crane.dataDir, "local")) };
        }
        try {
            const a = await computer("mesh-home");
            const b = await computer("mesh-other");
            expect(a.load().getLink()!.meshSecret).not.toEqual(b.load().getLink()!.meshSecret);
            const extra = await createVirtualPasskey("second");
            const endorse = async (signer: VirtualPasskey) => {
                const { challenge } = await request(a.crane, "pin-passkey/challenge", { passkey: extra });
                return request(a.crane, "pin-passkey", { assertion: await signer.signAssertion({ ...site, challenge }) });
            };
            await expect(endorse(extra)).rejects.toThrow("not pinned");
            await endorse(owner);
            expect(a.load().getPinnedPasskeyIds()).toEqual(["owner", "second"]);
            await pairCranes(a.crane, b.crane);
            await waitFor("both daemons to learn the same mesh and each other's public keys", () => {
                const left = a.load();
                const right = b.load();
                return left.getPeerIdentityPublicKey(b.id, (id) => id === b.id) === b.identityPublicKey &&
                    right.getPeerIdentityPublicKey(a.id, (id) => id === a.id) === a.identityPublicKey &&
                    left.getLink()!.meshSecret === right.getLink()!.meshSecret;
            });
            for (const crane of cranes) await crane.stop();
            cranes.length = 0;
            const storeA = a.load();
            const storeB = b.load();
            expect(storeA.getLink()!.meshId).toBe("mesh-home");
            expect(storeB.getLink()!.meshId).toBe("mesh-home");
            expect(storeA.getPeerIdentityPublicKey(b.id, () => false)).toBeNull();
            expect(storeA.registerPeerIdentityKey(b.id, { ...storeB.peerOffer()!, accountId: "other" })).toBeUndefined();

            const storedOnCloud: CloudMeshFactEnvelope[] = [];
            const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input);
                if (init?.method === "PUT" && url.includes("/v1/mesh/mesh-home/facts")) {
                    const env = JSON.parse(String(init.body)) as CloudMeshFactEnvelope;
                    storedOnCloud.push(env);
                    return new Response(JSON.stringify({ ok: true }), { status: 200 });
                }
                if ((!init?.method || init.method === "GET") && url.includes("/v1/mesh/mesh-home/facts")) {
                    return new Response(JSON.stringify({ envelopes: storedOnCloud }), { status: 200 });
                }
                return new Response("Not found", { status: 404 });
            }) as typeof fetch;

            const factsA: SharedLine[] = [
                {
                    key: "home:window",
                    value: { secretMarker: "top-secret-layout-42" },
                    by: a.id,
                    count: 3,
                    life: 1,
                },
            ];
            const receivedByB: SharedLine[] = [];

            const receivedByA: SharedLine[] = [];
            const syncA = new CloudMeshSync({
                trustStore: storeA,
                getLocalFacts: () => factsA,
                mergePeerFacts: (lines) => !!receivedByA.push(...lines),
                peerKeys: { getPeerIdentityPublicKey: (id) => storeA.getPeerIdentityPublicKey(id, (peer) => peer === b.id) },
                fetchImpl: mockFetch,
            });

            const factsB = [{ ...factsA[0], by: b.id, count: 4 }];
            const syncB = new CloudMeshSync({
                trustStore: storeB,
                getLocalFacts: () => factsB,
                mergePeerFacts: (lines) => {
                    receivedByB.push(...lines);
                    return lines.length > 0;
                },
                peerKeys: { getPeerIdentityPublicKey: (id) => storeB.getPeerIdentityPublicKey(id, (peer) => peer === a.id) },
                fetchImpl: mockFetch,
            });

            // Peer A pushes encrypted envelope; Cloud sees ONLY ciphertext
            const pushed = await syncA.pushNow();
            expect(storedOnCloud.length).toBe(1);
            expect(JSON.stringify(pushed)).not.toContain("top-secret-layout-42");

            // Peer B pulls, verifies signature, decrypts, and merges
            const pullOk = await syncB.pullNow();
            expect(pullOk.appliedEnvelopes).toBe(1);
            expect(pullOk.rejectedEnvelopes).toBe(0);
            expect(pullOk.changed).toBe(true);
            expect(receivedByB).toEqual(factsA);

            await syncB.pushNow();
            expect((await syncA.pullNow()).appliedEnvelopes).toBe(1);
            expect(receivedByA).toEqual(factsB);

            // Tampered envelope on Cloud is REJECTED by Peer B
            const tampered: CloudMeshFactEnvelope = {
                ...pushed,
                version: pushed.version + 1,
                ciphertext: pushed.ciphertext.slice(0, -2) + (pushed.ciphertext.endsWith("AA") ? "BB" : "AA"),
            };
            storedOnCloud.length = 0;
            storedOnCloud.push(tampered);
            receivedByB.length = 0;

            const pullTampered = await syncB.pullNow();
            expect(pullTampered.appliedEnvelopes).toBe(0);
            expect(pullTampered.rejectedEnvelopes).toBe(1);
            expect(pullTampered.changed).toBe(false);
            expect(receivedByB.length).toBe(0);
        } finally {
            for (const crane of cranes) await crane.stop();
            for (const client of relay.clients) client.terminate();
            relay.close();
            server.close();
        }
    }, TEST_TIMEOUT_MS * 2);
});
