import "testkit/setup";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { pairCranes } from "testkit/pairing";
import { waitFor, within, TEST_TIMEOUT_MS } from "testkit/wait";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { describe, expect, spyOn, test } from "bun:test";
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
    deviceApprovalChallenge,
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
    type RelayRoutedMessage,
    type RelayWireMessage,
    type TunnelInnerMessage,
    type WebAuthnAssertionPayload,
} from "@mileniumhq/paperapi/cloud";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import {
    CLOUD_TRUST_FILE,
    CloudMeshSync,
    CloudPeerLinker,
    CloudRelayClient,
    CloudTrustStore,
    computeMcpGrantChallenge,
    DaemonRelaySession,
    loopbackCraneFrame,
    MAX_CRANES_PER_SESSION,
    readCapped,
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

/** A passkey approving a sign-in that carries this computer's link challenge, as the browser signs it. */
async function signApproval(passkey: VirtualPasskey, challenge: string, site: { origin: string; rpId: string }, approvalNonce = "approval-nonce") {
    const signed = await deviceApprovalChallenge(approvalNonce, challenge);
    return { approvalNonce, assertion: await passkey.signAssertion({ ...site, challenge: signed }) };
}

async function createLinkedTrustStore(
    dir: string,
    passkey: VirtualPasskey,
    opts: {
        computerId?: string;
        accountId?: string;
        cloudOrigin?: string;
        appOrigin?: string;
        meshId?: string;
    } = {},
    store = new CloudTrustStore(dir),
): Promise<CloudTrustStore> {
    const cloudOrigin = opts.cloudOrigin ?? "https://cloud.paperboard.dev";
    const origin = opts.appOrigin ?? cloudOrigin;
    const { challenge } = store.issueLinkChallenge();
    await store.linkLocal({
        computerId: opts.computerId ?? "comp-alpha",
        accountId: opts.accountId ?? "acct-1",
        cloudOrigin,
        appOrigin: origin,
        meshId: opts.meshId ?? "mesh-1",
        passkey,
        ...(await signApproval(passkey, challenge, { origin, rpId: new URL(origin).hostname })),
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
            const link = { passkey, cloudOrigin: origin, appOrigin: origin, computerId: "c", accountId: "a", meshId: "m" };
            const first = store.issueLinkChallenge();
            expect(base64UrlDecode(first.challenge)).toHaveLength(32);
            const approvalNonce = "nonce";
            const approved = (challenge: string) => deviceApprovalChallenge(approvalNonce, challenge);
            const unsigned = await passkey.signAssertion({ ...site, challenge: await approved(first.challenge), userVerified: false });
            await expect(store.linkLocal({ ...link, approvalNonce, assertion: unsigned })).rejects.toThrow("verification");
            const replay = await passkey.signAssertion({ ...site, challenge: await approved(first.challenge) });
            await expect(store.linkLocal({ ...link, approvalNonce, assertion: replay })).rejects.toThrow("challenge");
            store.issueLinkChallenge();
            await expect(store.linkLocal({ ...link, approvalNonce, assertion: replay })).rejects.toThrow("challenge");
            let { challenge } = store.issueLinkChallenge();
            const assertion = await other.signAssertion({ ...site, challenge: await approved(challenge) });
            await expect(store.linkLocal({ ...link, approvalNonce, assertion })).rejects.toThrow("signature");
            // the passkey signed this computer's challenge inside another sign-in's approval, or bare
            ({ challenge } = store.issueLinkChallenge());
            const elsewhere = await passkey.signAssertion({ ...site, challenge: await approved(challenge) });
            await expect(store.linkLocal({ ...link, approvalNonce: "another", assertion: elsewhere })).rejects.toThrow("challenge");
            ({ challenge } = store.issueLinkChallenge());
            const bare = await passkey.signAssertion({ ...site, challenge });
            await expect(store.linkLocal({ ...link, approvalNonce, assertion: bare })).rejects.toThrow("challenge");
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

describe("Linking paired computers", () => {
    test("a paired computer takes its peer's link only for its own join, with the token it made", async () => {
        const dirs = [makeTempDir(), makeTempDir()];
        try {
            const owner = await createVirtualPasskey("owner");
            const linked = await createLinkedTrustStore(dirs[0]!, owner, { meshId: "mesh-home" });
            const joining = new CloudTrustStore(dirs[1]!);
            expect(joining.joinRequest()).toBeNull();
            const identityPublicKey = await joining.getIdentityPublicKey();
            const join = joining.joinRequest()!;
            expect(join.identityPublicKey).toBe(identityPublicKey);
            expect(joining.joinRequest()!.daemonTokenHash).toBe(join.daemonTokenHash);
            expect(linked.joinRequest()).toBeNull();

            const handover = linked.handover("comp-beta", join.daemonTokenHash)!;
            await expect(joining.adoptPeerLink("comp-gamma", handover)).rejects.toThrow("another computer");
            await expect(joining.adoptPeerLink("comp-beta", { ...handover, daemonTokenHash: "x".repeat(43) })).rejects.toThrow("older join");
            await expect(joining.adoptPeerLink("comp-beta", { ...handover, passkeys: [] })).rejects.toThrow("Invalid");
            expect(joining.isLinked()).toBe(false);

            const link = await joining.adoptPeerLink("comp-beta", handover);
            expect(link).toMatchObject({ computerId: "comp-beta", accountId: "acct-1", meshId: "mesh-home", meshSecret: linked.getLink()!.meshSecret });
            // Cloud got only the hash of the token the computer signs in with
            expect(base64UrlEncode(await sha256(encoder.encode(link.daemonToken)))).toBe(join.daemonTokenHash);
            expect(new CloudTrustStore(dirs[1]!).getPinnedPasskeyIds()).toEqual(["owner"]);
            expect(joining.joinRequest()).toBeNull();
            await expect(joining.adoptPeerLink("comp-beta", handover)).rejects.toThrow("already linked");

            // unlinked again, it asks with a new token, so the old link is spent
            joining.unlinkLocal();
            expect(joining.joinRequest()!.daemonTokenHash).not.toBe(join.daemonTokenHash);
            await expect(joining.adoptPeerLink("comp-beta", handover)).rejects.toThrow("older join");
        } finally {
            for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("a computer has one daemon token, however it links: signing in, through a peer, or both at once", async () => {
        const dirs = [makeTempDir(), makeTempDir()];
        try {
            const owner = await createVirtualPasskey("owner");
            const linked = await createLinkedTrustStore(dirs[0]!, owner, { meshId: "mesh-home" });
            const joining = new CloudTrustStore(dirs[1]!);
            await joining.getIdentityPublicKey();
            const join = joining.joinRequest()!;
            // the token survives a restart, so a join Cloud already took still matches
            expect(new CloudTrustStore(dirs[1]!).joinRequest()!.daemonTokenHash).toBe(join.daemonTokenHash);

            // a sign-in starts here; a paired computer links this one before it ends
            const site = { origin: "https://cloud.paperboard.dev", rpId: "cloud.paperboard.dev" };
            const { challenge, daemonTokenHash } = joining.issueLinkChallenge();
            expect(daemonTokenHash).toBe(join.daemonTokenHash);
            const adopted = await joining.adoptPeerLink("comp-beta", linked.handover("comp-beta", join.daemonTokenHash)!);
            const signedIn = await joining.linkLocal({
                computerId: "comp-beta", accountId: "acct-1", cloudOrigin: site.origin, appOrigin: site.origin, meshId: "mesh-home",
                passkey: owner, ...(await signApproval(owner, challenge, site)),
            });
            expect(signedIn.daemonToken).toBe(adopted.daemonToken);
            expect(signedIn.meshSecret).toBe(adopted.meshSecret);

            // signing in again keeps the token Cloud already has
            expect(joining.issueLinkChallenge().daemonTokenHash).toBe(daemonTokenHash);
        } finally {
            for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("a link that can't be saved isn't taken", async () => {
        const dirs = [makeTempDir(), makeTempDir()];
        try {
            const owner = await createVirtualPasskey("owner");
            const linked = await createLinkedTrustStore(dirs[0]!, owner);
            const joining = new CloudTrustStore(dirs[1]!);
            await joining.getIdentityPublicKey();
            const join = joining.joinRequest()!;
            // a folder where the trust file goes: nothing can be written over it
            const trustFile = path.join(dirs[1]!, CLOUD_TRUST_FILE);
            const saved = fs.readFileSync(trustFile);
            fs.rmSync(trustFile);
            fs.mkdirSync(path.join(trustFile, "blocked"), { recursive: true });
            await expect(joining.adoptPeerLink("comp-beta", linked.handover("comp-beta", join.daemonTokenHash)!)).rejects.toThrow();
            expect(joining.getLink()).toBeNull();
            expect(joining.joinRequest()!.daemonTokenHash).toBe(join.daemonTokenHash);
            fs.rmSync(trustFile, { recursive: true });
            fs.writeFileSync(trustFile, saved);
            await joining.adoptPeerLink("comp-beta", linked.handover("comp-beta", join.daemonTokenHash)!);
            expect(new CloudTrustStore(dirs[1]!).getLink()).toMatchObject({ computerId: "comp-beta" });
        } finally {
            for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("a linked computer has Cloud list its unlinked peer, then hands it the link; a refusal links nothing", async () => {
        const dirs = [makeTempDir(), makeTempDir()];
        try {
            const owner = await createVirtualPasskey("owner");
            const storeA = await createLinkedTrustStore(dirs[0]!, owner, { computerId: "comp-a", cloudOrigin: "https://cloud.test" });
            const tokenA = storeA.getLink()!.daemonToken;
            const storeB = new CloudTrustStore(dirs[1]!);
            await storeB.getIdentityPublicKey();
            const enrolled: { authorization: string | null; body: Record<string, unknown> }[] = [];
            let refuse = true;
            const cloud = (async (input: RequestInfo | URL, init?: RequestInit) => {
                expect(String(input)).toBe("https://cloud.test/v1/computers/enroll");
                enrolled.push({ authorization: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
                return refuse ? new Response('{"error":"computer_unlinked"}', { status: 409 }) : Response.json({ computerId: "comp-b" });
            }) as typeof fetch;
            const facts = { name: "Beta", os: "linux", arch: "x64", daemonVersion: "1.0.0" };
            const ready: string[] = [];
            let bLinked = 0;
            const linkerA = new CloudPeerLinker({ trustStore: storeA, ownId: () => "comp-a", ownFacts: () => facts, onReady: (id) => ready.push(id), onLinked: () => undefined, fetchImpl: cloud });
            const linkerB = new CloudPeerLinker({ trustStore: storeB, ownId: () => "comp-b", ownFacts: () => facts, onReady: () => undefined, onLinked: () => bLinked++, fetchImpl: cloud });

            // Cloud refuses (unlinked by hand): nothing's handed over, and it isn't asked again at once
            linkerA.hear("comp-b", linkerB.say("comp-a"), false);
            await waitFor("Cloud's answer", () => enrolled.length === 1);
            linkerA.hear("comp-b", linkerB.say("comp-a"), false);
            expect(linkerA.say("comp-b")).toEqual({});
            expect(enrolled).toHaveLength(1);

            // signing in again clears it: the next join goes through
            refuse = false;
            linkerA.reset();
            const join = linkerB.say("comp-a");
            linkerA.hear("comp-b", join, false);
            await waitFor("the link to be ready", () => ready.includes("comp-b"));
            const sent = enrolled[1]!;
            expect(sent.authorization).toBe(`Bearer ${tokenA}`);
            expect(sent.body).toMatchObject({ computerId: "comp-b", name: "Beta", daemonTokenHash: join.join!.daemonTokenHash, identityPublicKey: await storeB.getIdentityPublicKey() });
            expect(JSON.stringify(sent.body)).not.toContain(tokenA);

            // the same join, heard again before B took the link, doesn't enroll twice
            linkerA.hear("comp-b", linkerB.say("comp-a"), false);
            expect(enrolled).toHaveLength(2);

            linkerB.hear("comp-a", linkerA.say("comp-b"), true);
            await waitFor("B to take the link", () => bLinked === 1);
            expect(storeB.getLink()).toMatchObject({ computerId: "comp-b", accountId: "acct-1", meshId: storeA.getLink()!.meshId });
            expect(linkerB.say("comp-a")).toEqual({});
            // linked, B stops asking, and A lets go of the link it held for it
            linkerA.hear("comp-b", linkerB.say("comp-a"), true);
            expect(linkerA.say("comp-b")).toEqual({});
        } finally {
            for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("a computer moved to another account while Cloud enrolled its peer hands nothing over", async () => {
        const dirs = [makeTempDir(), makeTempDir()];
        try {
            const owner = await createVirtualPasskey("owner");
            const storeA = await createLinkedTrustStore(dirs[0]!, owner, { computerId: "comp-a", cloudOrigin: "https://cloud.test" });
            const tokenA = storeA.getLink()!.daemonToken;
            const storeB = new CloudTrustStore(dirs[1]!);
            await storeB.getIdentityPublicKey();
            let enrolls = 0;
            // while Cloud enrolls B in acct-1, A (unlinked by hand while offline) is signed in to acct-2 with the same token
            const cloud = (async () => {
                if (++enrolls === 1) {
                    await createLinkedTrustStore(dirs[0]!, owner, { computerId: "comp-a", accountId: "acct-2", cloudOrigin: "https://cloud.test" }, storeA);
                }
                return Response.json({ computerId: "comp-b" });
            }) as unknown as typeof fetch;
            const facts = { name: "Beta", os: "linux", arch: "x64", daemonVersion: "1.0.0" };
            const linkerA = new CloudPeerLinker({ trustStore: storeA, ownId: () => "comp-a", ownFacts: () => facts, onReady: () => undefined, onLinked: () => undefined, fetchImpl: cloud });
            const linkerB = new CloudPeerLinker({ trustStore: storeB, ownId: () => "comp-b", ownFacts: () => facts, onReady: () => undefined, onLinked: () => undefined, fetchImpl: cloud });

            // nothing is handed over for acct-1: the next sync asks Cloud again, for the account A is in now
            await waitFor("Cloud to be asked again", () => {
                expect(linkerA.say("comp-b")).toEqual({});
                linkerA.hear("comp-b", linkerB.say("comp-a"), false);
                return enrolls === 2;
            });
            expect(storeA.getLink()).toMatchObject({ accountId: "acct-2", daemonToken: tokenA });
        } finally {
            for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("signing in on one computer links the computer paired with it, which unlinks itself once Cloud drops it", async () => {
        // a fake Cloud: lists what a linked computer enrolls, and takes relay sockets only with a listed token
        const listed = new Map<string, string>();
        const hashOf = (authorization?: string) =>
            `hash:${base64UrlEncode(new Uint8Array(createHash("sha256").update(authorization?.replace(/^Bearer /, "") ?? "").digest()))}`;
        let sponsor = "";
        const unlinked = new Set<string>();
        let unlinkedAsked = 0;
        const enrolled: Record<string, unknown>[] = [];
        const server = createServer((req, res) => {
            let body = "";
            req.on("data", (chunk) => (body += chunk));
            req.on("end", () => {
                if (req.url === "/v1/computers/enroll" && listed.get(hashOf(req.headers.authorization)) === sponsor) {
                    const sent = JSON.parse(body) as Record<string, string>;
                    if (unlinked.has(sent.computerId!)) {
                        unlinkedAsked++;
                        res.statusCode = 409;
                        res.end('{"error":"computer_unlinked"}');
                        return;
                    }
                    enrolled.push(sent);
                    listed.set(`hash:${sent.daemonTokenHash}`, sent.computerId!);
                    res.setHeader("content-type", "application/json");
                    res.end(JSON.stringify({ computerId: sent.computerId }));
                    return;
                }
                res.end('{"envelopes":[]}');
            });
        });
        const relay = new WebSocketServer({ noServer: true });
        const relayed: string[] = [];
        server.on("upgrade", (req, socket, head) => {
            const computer = listed.get(hashOf(req.headers.authorization));
            if (!computer) {
                const refusal = '{"error":"invalid_daemon_token"}';
                socket.end(`HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${refusal.length}\r\nConnection: close\r\n\r\n${refusal}`);
                return;
            }
            relayed.push(computer);
            relay.handleUpgrade(req, socket, head, (ws) => relay.emit("connection", ws));
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const site = { origin, rpId: "127.0.0.1" };
        const cranes: CraneProcess[] = [];
        try {
            const request = async (crane: CraneProcess, route: string, body?: object) => {
                const result = await fetch(crane.httpUrl + "/cloud/" + route, {
                    method: body ? "POST" : "GET",
                    headers: { Authorization: `Bearer ${crane.token}`, "Content-Type": "application/json" },
                    body: body && JSON.stringify(body),
                });
                const response = (await result.json()) as Record<string, string>;
                if (!result.ok) throw new Error(response.error);
                return response;
            };
            const owner = await createVirtualPasskey("owner");
            for (let i = 0; i < 2; i++) cranes.push(await startCrane({ dataDir: dataDir(), host: "0.0.0.0" }));
            const [a, b] = cranes as [CraneProcess, CraneProcess];
            const load = (crane: CraneProcess) => new CloudTrustStore(path.join(crane.dataDir, "local"));
            const idA = (await request(a, "status")).localComputerId!;
            const idB = (await request(b, "status")).localComputerId!;
            const { challenge, daemonTokenHash } = await request(a, "link/challenge", {});
            // as Cloud does when the app links A: it stores only the hash A gave
            sponsor = idA;
            listed.set(`hash:${daemonTokenHash}`, idA);
            await request(a, "link", {
                computerId: idA, accountId: "home", cloudOrigin: origin, appOrigin: origin,
                meshId: "mesh-home", passkey: owner, ...(await signApproval(owner, challenge, site)),
            });

            await pairCranes(a, b);
            await waitFor("B to be linked through A", () => load(b).isLinked());
            const linkB = load(b).getLink()!;
            expect(linkB).toMatchObject({ computerId: idB, accountId: "home", meshId: "mesh-home", cloudOrigin: origin, meshSecret: load(a).getLink()!.meshSecret });
            expect(load(b).getPinnedPasskeyIds()).toEqual(["owner"]);
            expect(enrolled).toHaveLength(1);
            expect(enrolled[0]).toMatchObject({ computerId: idB, identityPublicKey: (await request(b, "status")).identityPublicKey });
            expect(JSON.stringify(enrolled)).not.toContain(linkB.daemonToken);
            await waitFor("B to reach the relay with its own token", () => relayed.includes(idB));

            // Cloud unlinks B: its relay is refused, B unlinks itself, and A can't link it back
            unlinked.add(idB);
            listed.delete(`hash:${enrolled[0]!.daemonTokenHash as string}`);
            for (const ws of relay.clients) ws.terminate();
            await waitFor("B to unlink itself", () => !load(b).getLink());
            await waitFor("A to ask Cloud again and be refused", () => enrolled.length === 1 && unlinkedAsked > 0);
            expect(load(b).getLink()).toBeNull();
            expect(load(a).isLinked()).toBe(true);
        } finally {
            for (const crane of cranes) await crane.stop();
            for (const ws of relay.clients) ws.terminate();
            relay.close();
            server.close();
        }
    }, TEST_TIMEOUT_MS);

    test("the relay refusing this computer's token reports it revoked; another refusal doesn't", async () => {
        const dir = makeTempDir();
        const server = createServer((_req, res) => res.end());
        let body = "";
        let asked = 0;
        server.on("upgrade", (_req, socket) => {
            asked++;
            socket.end(`HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const store = await createLinkedTrustStore(dir, await createVirtualPasskey("owner"), { cloudOrigin: origin });
        const relay = new CloudRelayClient({ trustStore: store, initialBackoffMs: 60_000, handlers: { onRpcRequest: async () => ({ result: null }) } });
        try {
            let revokedCount = 0;
            relay.on("revoked", () => revokedCount++);
            // a 401 that isn't Cloud's (a proxy, a sign-in page in the way)
            const dropped = new Promise<void>((resolve) => relay.once("disconnected", () => resolve()));
            relay.start();
            await within("the relay to be refused", dropped);
            expect(asked).toBe(1);
            expect(revokedCount).toBe(0);

            body = '{"error":"invalid_daemon_token"}';
            const revoked = new Promise<void>((resolve) => relay.once("revoked", () => resolve()));
            relay.reconnectNow();
            await within("the relay to report the token revoked", revoked);
            expect(store.isLinked()).toBe(true);
        } finally {
            relay.stop();
            server.close();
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
                await createLinkedTrustStore(dir, ownerKey, {
                    computerId, accountId: `acct-${i}`, cloudOrigin: `http://127.0.0.1:${port}`,
                }, store);
                const { daemonToken } = store.getLink()!;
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
                const auth: RelayClientAuth = {
                    type: "e2e:client_auth",
                    authKind: "passkey",
                    assertion: await ownerKey.signAssertion({
                        challenge: base64UrlEncode(transcriptHash),
                        rpId: "127.0.0.1",
                        origin: `http://127.0.0.1:${port}`,
                    }),
                };
                ws.send(JSON.stringify({ ...auth, clientId: `ws-client-${i}` } satisfies RelayRoutedMessage));
                const authRes = (await authPromise) as RelayAuthResult;
                expect(authRes.ok).toBe(true);

                const rpcPromise = nextMessage();
                const reqFrame = await clientCipher.encryptJson({
                    kind: "rpc_request",
                    id: "r-1",
                    method: "panels:list",
                } satisfies TunnelInnerMessage);
                ws.send(JSON.stringify({ type: "e2e:frame", ...reqFrame, clientId: `ws-client-${i}` } satisfies RelayRoutedMessage));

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
            const link = { computerId: localComputerId, accountId: "home", cloudOrigin: origin, appOrigin: origin, meshId, passkey: owner, ...(await signApproval(owner, challenge, site)) };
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

/** Frames a fake relay heard from the daemon, taken out as a test waits for each. */
function relayInbox(ws: WebSocket) {
    const queue: Record<string, unknown>[] = [];
    ws.on("message", (raw) => queue.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>));
    return {
        queue,
        next: (what: string, match: (frame: Record<string, unknown>) => boolean) =>
            waitFor(what, () => {
                const at = queue.findIndex(match);
                return at >= 0 ? queue.splice(at, 1)[0] : undefined;
            }),
    };
}

/** A client signing in to the daemon through a fake relay, as Cloud's DeviceLink hands its frames over. */
async function relayClientHandshake(
    ws: WebSocket,
    inbox: ReturnType<typeof relayInbox>,
    clientId: string,
    passkey: VirtualPasskey,
    site: { rpId: string; origin: string },
    beforeAuth?: () => Promise<void>,
) {
    const hybrid = await generateHybridClientKeyPair();
    ws.send(JSON.stringify({
        type: "e2e:client_hello",
        algorithm: CLOUD_E2E_ALG,
        clientId,
        x25519PublicKey: base64UrlEncode(hybrid.x25519PublicKeyRaw),
        mlKemPublicKey: base64UrlEncode(hybrid.mlKemPublicKey),
    } satisfies RelayClientHello));
    const hello = (await inbox.next("the daemon's hello", (f) => f.clientId === clientId && f.type === "e2e:daemon_hello")) as unknown as RelayDaemonHello;
    const daemonX25519 = base64UrlDecode(hello.x25519PublicKey);
    const mlKemCiphertext = base64UrlDecode(hello.mlKemCiphertext);
    const transcriptHash = await computeHandshakeTranscriptHash({
        computerId: hello.computerId,
        daemonNonce: base64UrlDecode(hello.daemonNonce),
        clientX25519PublicKey: hybrid.x25519PublicKeyRaw,
        clientMlKemPublicKey: hybrid.mlKemPublicKey,
        daemonX25519PublicKey: daemonX25519,
        mlKemCiphertext,
    });
    const sharedSecret = await clientFinishHybrid(hybrid, daemonX25519, mlKemCiphertext);
    const cipher = new E2ETunnelCipher("client", await deriveTunnelSessionKeys(sharedSecret, transcriptHash));
    await beforeAuth?.();
    const auth: RelayClientAuth = {
        type: "e2e:client_auth",
        authKind: "passkey",
        assertion: await passkey.signAssertion({ ...site, challenge: base64UrlEncode(transcriptHash) }),
    };
    ws.send(JSON.stringify({ ...auth, clientId } satisfies RelayRoutedMessage));
    const result = (await inbox.next("the auth result", (f) => f.clientId === clientId && f.type === "e2e:auth_result")) as unknown as RelayAuthResult;
    const send = async (inner: TunnelInnerMessage) => {
        ws.send(JSON.stringify({ type: "e2e:frame", ...(await cipher.encryptJson(inner)), clientId } satisfies RelayRoutedMessage));
    };
    const receive = async (what: string) => {
        const wire = (await inbox.next(what, (f) => f.clientId === clientId && f.type === "e2e:frame")) as unknown as RelayEncryptedFrame;
        return cipher.decryptJson<TunnelInnerMessage>(wire.seq, wire.ciphertext);
    };
    return { result, send, receive };
}

/** A fake Cloud relay for one linked in-process CloudRelayClient. */
async function fakeRelay(dir: string, handlers: ConstructorParameters<typeof CloudRelayClient>[0]["handlers"], options: { autoPong?: boolean; heartbeatMs?: number } = {}) {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", autoPong: options.autoPong ?? true });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    const port = (wss.address() as { port: number }).port;
    const owner = await createVirtualPasskey("pk-owner");
    const store = await createLinkedTrustStore(dir, owner, { cloudOrigin: `http://127.0.0.1:${port}` });
    const sockets: WebSocket[] = [];
    wss.on("connection", (ws) => sockets.push(ws));
    const relay = new CloudRelayClient({ trustStore: store, handlers, initialBackoffMs: 10, heartbeatMs: options.heartbeatMs });
    relay.start();
    const ws = await waitFor("the daemon to reach the relay", () => sockets[0]);
    return {
        ws,
        sockets,
        store,
        owner,
        site: { rpId: "127.0.0.1", origin: `http://127.0.0.1:${port}` },
        async stop() {
            relay.stop();
            for (const client of wss.clients) client.terminate();
            await new Promise<void>((resolve) => wss.close(() => resolve()));
        },
    };
}

describe("Cloud hardening", () => {
    test("passkeys verify against the linked app origin, not Cloud's API origin, across a restart", async () => {
        const dir = makeTempDir();
        try {
            const owner = await createVirtualPasskey("pk-owner");
            const second = await createVirtualPasskey("pk-second");
            await createLinkedTrustStore(dir, owner, {
                cloudOrigin: "https://api.paperboard.dev",
                appOrigin: "https://app.paperboard.dev",
            });
            const store = new CloudTrustStore(dir);
            expect(store.getLink()?.appOrigin).toBe("https://app.paperboard.dev");
            const api = { rpId: "api.paperboard.dev", origin: "https://api.paperboard.dev" };
            const app = { rpId: "app.paperboard.dev", origin: "https://app.paperboard.dev" };
            const first = store.issuePinChallenge(second);
            await expect(store.pinPasskeyWithAssertion(await owner.signAssertion({ ...api, challenge: first.challenge }))).rejects.toThrow("origin");
            const { challenge } = store.issuePinChallenge(second);
            await store.pinPasskeyWithAssertion(await owner.signAssertion({ ...app, challenge }));
            expect(store.getPinnedPasskeyIds().sort()).toEqual(["pk-owner", "pk-second"]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("mesh fact versions keep rising across a restart even when the clock goes back", async () => {
        const dir = makeTempDir();
        const clock = spyOn(Date, "now");
        try {
            const store = await createLinkedTrustStore(dir, await createVirtualPasskey("pk-owner"));
            const first = store.nextMeshVersion();
            clock.mockReturnValue(first - 3_600_000);
            const restarted = new CloudTrustStore(dir);
            expect(restarted.nextMeshVersion()).toBe(first + 1);
            // Cloud holds a newer envelope of ours, from before a restore
            restarted.raiseMeshVersion(first + 500);
            expect(new CloudTrustStore(dir).nextMeshVersion()).toBe(first + 501);
        } finally {
            clock.mockRestore();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("a session that doesn't finish signing in is closed, and one holds a bounded number of sockets", async () => {
        const dir = makeTempDir();
        try {
            const owner = await createVirtualPasskey("pk-owner");
            const store = await createLinkedTrustStore(dir, owner);
            const sent: RelayWireMessage[] = [];
            const stalled = new DaemonRelaySession({ trustStore: store, handlers: {}, send: (m) => sent.push(m), handshakeTimeoutMs: 20 });
            const hybrid = await generateHybridClientKeyPair();
            await stalled.handleMessage({
                type: "e2e:client_hello",
                algorithm: CLOUD_E2E_ALG,
                clientId: "slow",
                x25519PublicKey: base64UrlEncode(hybrid.x25519PublicKeyRaw),
                mlKemPublicKey: base64UrlEncode(hybrid.mlKemPublicKey),
            });
            await waitFor("the handshake to time out", () => stalled.getState() === "closed");
            expect(sent.at(-1)).toEqual({ type: "e2e:auth_result", ok: false, error: "Handshake timed out" });

            let opened = 0;
            const { session, sent: out, clientCipher } = await openPasskeySession(makeTempDir(), {
                onCraneStream: () => {
                    opened += 1;
                    return {
                        send: () => {
                            // quiet: the test counts sockets, not frames
                        },
                        close: () => {
                            // quiet: nothing to release in the fake socket
                        },
                    };
                },
            });
            for (let i = 0; i <= MAX_CRANES_PER_SESSION; i++) {
                const frame = await clientCipher.encryptJson({ kind: "crane", data: "{}", channel: `panel-${i}` } satisfies TunnelInnerMessage);
                await session.handleMessage({ type: "e2e:frame", ...frame });
            }
            expect(opened).toBe(MAX_CRANES_PER_SESSION);
            const wire = await waitFor("the refusal", () => out[0] as RelayEncryptedFrame | undefined);
            expect(await clientCipher.decryptJson(wire.seq, wire.ciphertext)).toEqual({
                kind: "crane_closed",
                reason: "Too many open sockets on this session",
                channel: `panel-${MAX_CRANES_PER_SESSION}`,
            });
            session.close("done");
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("the relay routes frames only by the client they name", async () => {
        const dir = makeTempDir();
        const relay = await fakeRelay(dir, { onRpcRequest: async (req) => ({ result: req.method }) });
        try {
            const inbox = relayInbox(relay.ws);
            const client = await relayClientHandshake(relay.ws, inbox, "browser-1", relay.owner, relay.site, async () => {
                // stray frames, with no client or another one, used to reach the only session and close it
                relay.ws.send(JSON.stringify({ type: "e2e:frame", seq: 0, ciphertext: "AAAA" }));
                relay.ws.send(JSON.stringify({ type: "e2e:frame", seq: 0, ciphertext: "AAAA", clientId: "stranger" }));
                relay.ws.send(Buffer.from(JSON.stringify({ type: "relay:ping", ts: 7 })));
                await inbox.next("the pong", (f) => f.type === "relay:pong" && f.ts === 7);
            });
            expect(client.result).toMatchObject({ type: "e2e:auth_result", ok: true });
            await client.send({ kind: "rpc_request", id: "r-1", method: "panels:list" });
            expect(await client.receive("the RPC answer")).toEqual({ kind: "rpc_response", id: "r-1", result: "panels:list" });
        } finally {
            await relay.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("direct MCP requests answer malformed or out-of-scope grants with an error", async () => {
        const dir = makeTempDir();
        const called: unknown[] = [];
        const relay = await fakeRelay(dir, {
            onMcpRequest: async (req) => {
                called.push(req.payload);
                return { jsonrpc: "2.0", id: 9, result: { tools: [{ name: "read_block" }, { name: "run_block" }] } };
            },
        });
        try {
            const inbox = relayInbox(relay.ws);
            const base = {
                version: 1 as const,
                grantId: "g-1",
                accountId: "acct-1",
                clientId: "agent",
                clientName: "Agent",
                scopes: ["read"] as McpScope[],
                computerIds: ["comp-alpha"],
                issuedAt: 1,
                expiresAt: Date.now() + 60_000,
                passkeyId: relay.owner.id,
            };
            const grant: McpSignedGrant = {
                ...base,
                webauthn: await relay.owner.signAssertion({ ...relay.site, challenge: await computeMcpGrantChallenge(base) }),
            };
            const ask = async (id: string, sentGrant: unknown, payload: unknown) => {
                relay.ws.send(JSON.stringify({ kind: "mcp_request", id, grant: sentGrant, payload }));
                const reply = await inbox.next(`the answer to ${id}`, (f) => f.kind === "mcp_response" && f.id === id);
                return reply.payload as { id?: unknown; error?: { code: number; message: string }; result?: { tools: { name: string }[] } };
            };
            const call = (id: number, params: unknown) => ({ jsonrpc: "2.0", id, method: "tools/call", params });

            for (const [i, bad] of [
                undefined,
                { ...grant, computerIds: "*" },
                { ...grant, scopes: "run_dangerous" },
                { ...grant, scopes: ["root"] },
                { ...grant, webauthn: { ...grant.webauthn, id: "someone-else", rawId: "someone-else" } },
                { ...grant, expiresAt: Date.now() + 120_000 },
            ].entries()) {
                const answer = await ask(`bad-${i}`, bad, call(i, { name: "read_block" }));
                expect(answer.id).toBe(i);
                expect(answer.error?.code).toBe(-32001);
            }
            // a tools/call whose params aren't an object names no tool it may call
            expect((await ask("no-params", grant, call(20, "run_block"))).error?.code).toBe(-32003);
            expect((await ask("out-of-scope", grant, call(21, { name: "run_block" }))).error?.code).toBe(-32003);
            expect(called).toEqual([]);
            const list = await ask("list", grant, { jsonrpc: "2.0", id: 9, method: "tools/list" });
            expect(list.result?.tools.map((tool) => tool.name)).toEqual(["read_block"]);
        } finally {
            await relay.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("a relay socket that stops answering pings is dropped and reconnected", async () => {
        const dir = makeTempDir();
        const relay = await fakeRelay(dir, {}, { autoPong: false, heartbeatMs: 40 });
        try {
            const dropped = new Promise<void>((resolve) => relay.ws.once("close", () => resolve()));
            await within("the silent socket to drop", dropped);
            await waitFor("the daemon to reconnect", () => relay.sockets[1]);
        } finally {
            await relay.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("the HTTP tunnel stops reading an answer past its cap", async () => {
        expect(await readCapped(new Response("small"), 8)).toEqual(Buffer.from("small"));
        expect(await readCapped(new Response(new Uint8Array(64)), 8)).toBeNull();
        expect(await readCapped(new Response(null), 8)).toEqual(Buffer.alloc(0));
    });

    test("a passkey client's PaperCrane socket signs in with this computer's credential and can't spend it", async () => {
        const host = "host-token";
        const verify = loopbackCraneFrame(JSON.stringify({ id: "1", action: "auth:verify", params: { token: "guess" } }), host);
        expect("forward" in verify && JSON.parse(verify.forward)).toEqual({ id: "1", action: "auth:verify", params: { token: host } });
        const call = JSON.stringify({ id: "2", action: "panels:list", params: { token: "guess" } });
        expect(loopbackCraneFrame(call, host)).toEqual({ forward: call });
        expect(loopbackCraneFrame("not json", host)).toEqual({ forward: "not json" });

        // end to end, through a real daemon linked to a fake relay
        const server = createServer((_req, res) => res.end('{"envelopes":[]}'));
        const wss = new WebSocketServer({ server });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const site = { origin, rpId: "127.0.0.1" };
        const relaySockets: WebSocket[] = [];
        wss.on("connection", (ws) => relaySockets.push(ws));
        const crane = await startCrane({ dataDir: dataDir() });
        try {
            const owner = await createVirtualPasskey("owner");
            const local = async (route: string, body?: object) => {
                const res = await fetch(`${crane.httpUrl}/cloud/${route}`, {
                    method: body ? "POST" : "GET",
                    headers: { Authorization: `Bearer ${crane.token}`, "Content-Type": "application/json" },
                    body: body && JSON.stringify(body),
                });
                return (await res.json()) as Record<string, string>;
            };
            const { localComputerId } = await local("status");
            const { challenge } = await local("link/challenge", {});
            await local("link", {
                computerId: localComputerId, accountId: "home", cloudOrigin: origin, appOrigin: origin,
                meshId: "m", passkey: owner, ...(await signApproval(owner, challenge, site)),
            });
            const ws = await waitFor("the daemon to reach the relay", () => relaySockets[0]);
            const inbox = relayInbox(ws);
            const client = await relayClientHandshake(ws, inbox, "browser", owner, site);
            expect(client.result.ok).toBe(true);

            const crane1 = async (frame: object) => {
                await client.send({ kind: "crane", data: JSON.stringify(frame) });
                const inner = await client.receive("a crane answer");
                if (inner.kind !== "crane") throw new Error(`expected a crane frame, got ${inner.kind}`);
                return JSON.parse(inner.data) as { id: string; result?: { success?: boolean; revoked?: boolean }; code?: string };
            };
            expect((await crane1({ id: "v", action: "auth:verify", params: { token: "guess" } })).result?.success).toBe(true);
            expect((await crane1({ id: "r", action: "auth:revoke-self", params: {} })).code).toBe("FORBIDDEN");
            await client.send({ kind: "rpc_request", id: "rpc-revoke", method: "auth:revoke-self" });
            expect(await client.receive("the RPC refusal")).toMatchObject({ kind: "rpc_response", id: "rpc-revoke", error: { code: "FORBIDDEN" } });
            // the computer's own credential still works
            await (await crane.rpc()).close();
        } finally {
            await crane.stop();
            for (const client of wss.clients) client.terminate();
            wss.close();
            server.close();
        }
    }, TEST_TIMEOUT_MS);
});
