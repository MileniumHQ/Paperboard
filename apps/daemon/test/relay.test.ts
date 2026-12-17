import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import { WebSocketServer } from "ws";
import { base64UrlEncode, MCP_GRANT_FORBIDDEN, MCP_GRANT_INVALID } from "@mileniumhq/paperapi/cloud";
import {
    BROWSER_PASS_MS,
    type Endorsement,
    type ListedComputer,
    type McpGrant,
    readListings,
    type RememberedPass,
    type Member,
    type VerifiedComputer,
    passkeyAssert,
    relyingPartyOf,
    SESSION_IDLE_MS,
    type Session,
    type SignedMcpGrant,
    startSession,
    untrusted,
    Verified,
} from "@mileniumhq/paperapi/cloud/trust";
import { expectTrustUnchanged, installPasskeys, lyingRelay, type Tamper, tampers, VirtualPasskey } from "testkit/lyingCloud";
import { waitFor } from "testkit/wait";
import { tempDir } from "testkit/fs";
import type { CloudTrustStore } from "../src/cloud/trustStore";
import { type Computer, computer, linkWith, pair, settleAll, stopComputers, sync } from "./helpers/paired";
import {
    CloudRelayClient,
    DaemonRelaySession,
    MAX_PENDING_HANDSHAKES,
    type RelayTunnelHandlers,
} from "../src/cloud/relayClient";
import { McpGrantDispatcher } from "../src/cloud/mcpGrant";
import {
    createRemoteTunnelHandlers,
    dispatchRemoteAssetHttp,
    dispatchRemoteRpc,
} from "../src/cloud/remoteDispatch";
import { RPC } from "@mileniumhq/paperapi/protocol";
import { PaperCraneEngine } from "../src/engine/index";
import { blocksMcp } from "../src/mcp/server";
import type { BlocksTools } from "../src/mcp/tools";
import { PaperCraneAuth } from "../src/security/auth";
import { setupWebSocketServer } from "../src/server/ws";
import { createTlsIdentity } from "../src/security/tlsIdentity";
import type { RemoteEntry } from "../src/system/remotes";
import * as https from "https";
import * as net from "net";
import type { AddressInfo } from "net";

const CLOUD_ORIGIN = "https://cloud.paperboard.test";
const APP_ORIGIN = "https://app.paperboard.test";
const RP = relyingPartyOf(APP_ORIGIN);
const ACCOUNT_ID = "acct_test_1";

const randomB64_32 = () => base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));

const makeTempDir = () => tempDir("pb-relay-test-");

afterEach(() => {
    stopComputers();
});

interface LinkedFixture {
    dir: string;
    computer: Computer;
    store: CloudTrustStore;
    passkey: VirtualPasskey;
    /** the link touches, as Cloud keeps them for the account */
    endorsements: Endorsement[];
    listing: ListedComputer;
    passkeys: Array<{ credentialId: string; publicKeyCose: string }>;
    readTrust: () => Promise<unknown>;
    /** the other computers paired with this one before it linked, each as a fixture of its own */
    paired: LinkedFixture[];
}

/** what Cloud lists a computer with, as a browser reads it */
async function listingOf(c: Computer): Promise<ListedComputer> {
    const link = (await c.store.link())!;
    const [listing] = await readListings(untrusted([{ computerId: link.computerId, meshId: link.meshId, identityPublicKey: c.identityKey, name: "Test Computer", os: process.platform, arch: process.arch, online: true, certs: [] }]));
    return listing!;
}

/** A computer (with `paired` others paired first) genuinely linked to a VirtualPasskey through the door. */
async function createLinkedFixture(extraPasskeys: VirtualPasskey[] = [], paired = 0): Promise<LinkedFixture> {
    const c = await computer(1);
    const others = [];
    for (let i = 0; i < paired; i++) {
        const other = await computer(2 + i);
        await pair(other, c);
        others.push(other);
    }
    await settleAll(c, ...others);
    const passkey = await VirtualPasskey.create("ES256", RP.rpId);
    const allPasskeys = [passkey, ...extraPasskeys];
    const endorsements: Endorsement[] = [];
    for (const pk of allPasskeys) {
        const proof = await linkWith(c, pk, RP, { cloudOrigin: CLOUD_ORIGIN, appOrigin: APP_ORIGIN }, ACCOUNT_ID);
        endorsements.push(Verified.expect(proof, "link_approval").endorsement);
    }
    await settleAll(c, ...others);
    const passkeys = allPasskeys.map((p) => ({ credentialId: p.credentialId, publicKeyCose: p.publicKeyCose }));
    const fixtureOf = async (x: Computer, rest: LinkedFixture[]): Promise<LinkedFixture> => ({
        dir: x.dir,
        computer: x,
        store: x.store,
        passkey,
        endorsements,
        listing: await listingOf(x),
        passkeys,
        readTrust: async () => ({ link: await x.store.link(), trust: x.store.trust(), grants: x.store.grants(), members: x.store.members() }),
        paired: rest,
    });
    const siblings = await Promise.all(others.map((x) => fixtureOf(x, [])));
    return fixtureOf(c, siblings);
}

async function signMcpGrantWithPasskey(
    passkey: VirtualPasskey,
    grant: McpGrant,
): Promise<SignedMcpGrant> {
    const undo = installPasskeys([passkey], APP_ORIGIN);
    try {
        const assertion = await passkeyAssert({ kind: "mcp_grant", grant }, { rpId: RP.rpId, allow: [passkey.credentialId] });
        return { grant, credentialId: passkey.credentialId, assertion };
    } finally {
        undo();
    }
}

interface RelayPair {
    clientSession: Session;
    /** the pass a touch got, once the daemon's ready came (null when a pass opened the session) */
    remember: () => RememberedPass | null;
    daemonSession: DaemonRelaySession;
    clientInbox: unknown[];
    relay: ReturnType<typeof lyingRelay>;
    /** the computer as the browser's door verified it: its members are what the browser keeps */
    computer: VerifiedComputer;
}

/** the code the daemon refused the session with, in the clear */
const refusalOf = (pair: RelayPair) =>
    pair.relay.client.received.map((f: string) => JSON.parse(f) as { type: string; code?: string }).find((f) => f.type === "session:refused")?.code;

/** Runs a full client + daemon handshake over lyingRelay with real ML-KEM, X25519, Ed25519, and AES-GCM. */
async function connectOverLyingRelay(
    fixture: LinkedFixture,
    opts: {
        tamper?: Tamper;
        handlers?: RelayTunnelHandlers;
        now?: () => number;
        handshakeTimeoutMs?: number;
        sessionHeartbeatMs?: number;
        clientId?: string;
        /** open with this pass instead of a touch: no passkey answers then */
        pass?: RememberedPass;
        /** what the browser knows of the paired computers from before */
        known?: Member[];
    } = {},
): Promise<RelayPair> {
    const clientId = opts.clientId ?? "client-1";
    const relay = lyingRelay(opts.tamper ?? tampers.honest());
    const now = opts.now ?? (() => Date.now());
    const clientInbox: unknown[] = [];

    const daemonSession = new DaemonRelaySession({
        trustStore: fixture.store,
        handlers: opts.handlers ?? {},
        now,
        handshakeTimeoutMs: opts.handshakeTimeoutMs,
        sessionHeartbeatMs: opts.sessionHeartbeatMs,
        send: (msg) => relay.daemon.send(JSON.stringify({ ...msg, clientId })),
    });

    relay.daemon.onFrame((raw) => {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const { clientId: _cid, ...payload } = parsed;
        // returned, so relay.idle() waits for the daemon to finish with it
        return daemonSession.handleMessage(untrusted(payload));
    });

    const { hello, pending } = await startSession(fixture.listing.computerId);
    let resolveDaemonHello!: (msg: Record<string, unknown>) => void;
    const daemonHelloPromise = new Promise<Record<string, unknown>>((resolve) => {
        resolveDaemonHello = resolve;
    });
    let clientSession: Session | null = null;
    const earlyDaemonFrames: Record<string, unknown>[] = [];

    relay.client.onFrame((raw) => {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const { clientId: _cid, ...payload } = parsed;
        if (payload.type === "session:daemon_hello" || payload.type === "session:refused") {
            resolveDaemonHello(payload);
            return undefined;
        }
        if (payload.type !== "session:frame") return undefined;
        // returned, so relay.idle() waits for the client to finish with it
        if (clientSession) {
            return clientSession.receive(untrusted(payload), now()).catch(() => {
                // quiet: tampered daemon frames are expected to fail receive
            });
        }
        earlyDaemonFrames.push(payload);
        return undefined;
    });

    relay.client.send(JSON.stringify({ ...hello, clientId }));
    const daemonReply = await daemonHelloPromise;
    if (daemonReply.type !== "session:daemon_hello") {
        throw new Error(`Daemon refused hello: ${JSON.stringify(daemonReply)}`);
    }

    let remember: () => RememberedPass | null = () => null;
    let computer: VerifiedComputer;
    const undo = opts.pass ? () => undefined : installPasskeys([fixture.passkey], APP_ORIGIN);
    try {
        ({ session: clientSession, remember, computer } = await pending.finish({
            daemonHello: untrusted(daemonReply),
            listing: fixture.listing,
            known: opts.known ?? [],
            unlock: opts.pass ? { pass: opts.pass } : { touch: { passkeys: untrusted(fixture.passkeys), endorsements: untrusted(fixture.endorsements), unlocks: untrusted([]), rp: RP } },
            dispatch: (body) => clientInbox.push(body),
            transmit: (wire) => relay.client.send(JSON.stringify({ ...wire, clientId })),
            now: now(),
        }));
    } finally {
        undo();
    }

    for (const f of earlyDaemonFrames.splice(0)) {
        await clientSession.receive(untrusted(f), now());
    }
    await relay.idle();

    return { clientSession, remember, daemonSession, clientInbox, relay, computer };
}

describe("Relay E2E sessions (real ML-KEM + X25519 + Ed25519 + AES-GCM)", () => {
    test("valid handshake and encrypted RPC round-trip over honest relay with clientId framing", async () => {
        const fixture = await createLinkedFixture();
        let rpcCalls = 0;
        const { clientSession, daemonSession, clientInbox, relay } = await connectOverLyingRelay(fixture, {
            clientId: "browser-abc",
            handlers: {
                onRpcRequest: async (req) => {
                    rpcCalls++;
                    return { result: { echo: req.method, params: req.params } };
                },
            },
        });

        expect(daemonSession.getState()).toBe("ready");
        expect(clientSession.ready).toBe(true);

        // Verify exact clientId framing on the wire in both directions
        expect(relay.daemon.received.length).toBeGreaterThanOrEqual(3);
        for (const frame of relay.daemon.received) {
            expect((JSON.parse(frame) as { clientId?: string }).clientId).toBe("browser-abc");
        }
        for (const frame of relay.client.received) {
            expect((JSON.parse(frame) as { clientId?: string }).clientId).toBe("browser-abc");
        }

        await clientSession.send({ kind: "rpc_request", id: "r1", method: "system:ip", params: {} });
        await waitFor("the answer to r1", () => clientInbox.length > 0);

        expect(rpcCalls).toBe(1);
        expect(clientInbox).toEqual([{ kind: "rpc_response", id: "r1", result: { echo: "system:ip", params: {} } }]);
        daemonSession.close();
        clientSession.close();
    });

    test("a touch keeps a pass, and the pass opens the next sessions with no passkey", async () => {
        const fixture = await createLinkedFixture();
        const touched = await connectOverLyingRelay(fixture);
        const kept = touched.remember()!;
        expect(kept.pass).toMatchObject({ computerId: fixture.listing.computerId, credentialId: fixture.passkey.credentialId });
        // the browser keeps who the touch showed are paired, and opens with the pass on that alone
        const known = Verified.expect(touched.computer, "computer").members;
        expect(known.map((m) => m.key)).toEqual([fixture.computer.identityKey]);
        expect(Math.abs(kept.pass.expiresAt - (Date.now() + BROWSER_PASS_MS))).toBeLessThan(60_000);
        touched.clientSession.close();
        touched.daemonSession.close();

        const { clientSession, daemonSession, clientInbox, remember } = await connectOverLyingRelay(fixture, {
            pass: kept,
            known,
            handlers: { onRpcRequest: async (req) => ({ result: req.method }) },
        });
        expect(daemonSession.getState()).toBe("ready");
        // a pass makes no pass: the touch's expiry stands
        expect(remember()).toBeNull();
        await clientSession.send({ kind: "rpc_request", id: "r1", method: "system:ip", params: {} });
        await waitFor("the answer to r1", () => clientInbox.length > 0);
        expect(clientInbox).toEqual([{ kind: "rpc_response", id: "r1", result: "system:ip" }]);
        clientSession.close();
        daemonSession.close();
    });

    test("a pass opens nothing once it expires, its passkey is removed, or it's used without its browser key", async () => {
        const other = await VirtualPasskey.create("ES256", RP.rpId);
        const fixture = await createLinkedFixture([other]);
        const touched = await connectOverLyingRelay(fixture);
        const kept = touched.remember()!;
        const known = Verified.expect(touched.computer, "computer").members;
        touched.clientSession.close();
        touched.daemonSession.close();
        const refused = async (opts: Parameters<typeof connectOverLyingRelay>[1]) => {
            let pair: RelayPair | undefined;
            expect(await expectTrustUnchanged(fixture.readTrust, async () => (pair = await connectOverLyingRelay(fixture, { known, ...opts })))).toBeNull();
            expect(pair!.clientSession.ready).toBe(false);
            expect(pair!.daemonSession.getState()).toBe("closed");
            return refusalOf(pair!);
        };

        expect(await refused({ pass: kept, now: () => kept.pass.expiresAt })).toBe("expired");
        // someone who copied the pass but not the key that never leaves the browser
        const stranger = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair;
        expect(await refused({ pass: { pass: kept.pass, privateKey: stranger.privateKey } })).toBe("bad_signature");

        await fixture.store.removePasskey(fixture.passkey.credentialId);
        expect(await refused({ pass: kept })).toBe("wrong_target");
    });

    test("ending browser access: passes from before stop counting and sessions from before end, but no touch and no later pass is refused", async () => {
        const fixture = await createLinkedFixture();
        const client = new CloudRelayClient({ trustStore: fixture.store, handlers: {}, handshakeTimeoutMs: 60_000 });
        const touched = await connectOverLyingRelay(fixture);
        const kept = touched.remember()!;
        const known = Verified.expect(touched.computer, "computer").members;
        touched.clientSession.close();
        touched.daemonSession.close();

        // a session through the relay client, as Cloud carries it: what the daemon answered, and the pass a touch got
        const outbound = new Map<string, Array<Record<string, unknown>>>();
        const open = async (clientId: string, pass?: RememberedPass) => {
            const said: Array<Record<string, unknown>> = [];
            outbound.set(clientId, said);
            const send = (frame: object) => client.handleRawFrame(JSON.stringify({ ...frame, clientId }), (m) => said.push(m as Record<string, unknown>));
            const { hello, pending } = await startSession(fixture.listing.computerId);
            send(hello);
            await waitFor("the daemon's hello", () => said.length > 0);
            const { clientId: _routed, ...daemonHello } = said.shift()!;
            const undo = pass ? () => undefined : installPasskeys([fixture.passkey], APP_ORIGIN);
            const opened = await pending.finish({
                daemonHello: untrusted(daemonHello),
                listing: fixture.listing,
                known,
                unlock: pass ? { pass } : { touch: { passkeys: untrusted(fixture.passkeys), endorsements: untrusted(fixture.endorsements), unlocks: untrusted([]), rp: RP } },
                dispatch: () => undefined,
                transmit: send,
                now: Date.now(),
            }).finally(undo);
            await waitFor("the daemon's answer", () => said.length > 0);
            const answer = said.shift()!;
            if (answer.type === "session:refused") return { outcome: answer.code, pass: null };
            const { clientId: _again, ...ready } = answer;
            await opened.session.receive(untrusted(ready), Date.now());
            return { outcome: "ready", pass: opened.remember() };
        };

        expect((await open("before", kept)).outcome).toBe("ready");
        // whoever runs Cloud ends every browser's access, and says so for a time far past this computer's clock
        expect(await expectTrustUnchanged(fixture.readTrust, async () => {
            client.handleRawFrame(JSON.stringify({ type: "relay:passes", notBefore: Date.now() + 365 * 24 * 60 * 60 * 1000 }), () => undefined);
        })).toBeNull();
        // the session open from before hears why it ended
        expect(outbound.get("before")).toEqual([{ type: "session:refused", code: "access_ended", clientId: "before" }]);
        expect((await open("old pass", kept)).outcome).toBe("expired");
        // a fresh touch still opens, and the pass it gets works: the time past the clock was taken as now
        const fresh = await open("touch");
        expect(fresh.outcome).toBe("ready");
        expect((await open("new pass", fresh.pass!)).outcome).toBe("ready");
        // an older time, or a malformed one, changes nothing
        client.handleRawFrame(JSON.stringify({ type: "relay:passes", notBefore: 1 }), () => undefined);
        client.handleRawFrame(JSON.stringify({ type: "relay:passes", notBefore: "soon" }), () => undefined);
        expect((await open("new pass again", fresh.pass!)).outcome).toBe("ready");
        expect((await open("old pass again", kept)).outcome).toBe("expired");
        client.stop();
    });

    test("a lying relay can't swap the browser key a touch asks a pass for", async () => {
        const fixture = await createLinkedFixture();
        const stranger = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const strangerKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", stranger.publicKey)));
        let pair: RelayPair | undefined;
        const swapped = async () => {
            pair = await connectOverLyingRelay(fixture, {
                // client frame 1 is the session:auth, in the clear
                tamper: tampers.rewrite("client", 1, (frame) => JSON.stringify({ ...(JSON.parse(frame) as object), browserKey: strangerKey })),
            });
        };
        expect(await expectTrustUnchanged(fixture.readTrust, swapped)).toBeNull();
        expect(pair!.clientSession.ready).toBe(false);
        expect(pair!.daemonSession.getState()).toBe("closed");
        expect(refusalOf(pair!)).toBe("bad_signature");
    });

    test("swapped hello.computerId is refused with zero handler calls and trust unchanged", async () => {
        const fixture = await createLinkedFixture();
        let handlerCalls = 0;
        const err = await expectTrustUnchanged(fixture.readTrust, async () => {
            await connectOverLyingRelay(fixture, {
                tamper: tampers.rewrite("client", 0, (frame) => {
                    const obj = JSON.parse(frame) as Record<string, unknown>;
                    obj.computerId = randomB64_32();
                    return JSON.stringify(obj);
                }),
                handlers: {
                    onRpcRequest: async () => {
                        handlerCalls++;
                        return { result: "should never run" };
                    },
                },
            });
        });

        expect(err).toBeTruthy();
        expect(handlerCalls).toBe(0);
    });

    test("reordered encrypted frames close the session with zero handler calls and trust unchanged", async () => {
        const fixture = await createLinkedFixture();
        let handlerCalls = 0;

        // Client frame indices: 0 = session:hello, 1 = session:auth, 2 = ready (seq 0), 3 = msg1 (seq 1), 4 = msg2 (seq 2)
        expect(await expectTrustUnchanged(fixture.readTrust, async () => {
            const { clientSession, daemonSession, relay } = await connectOverLyingRelay(fixture, {
                tamper: tampers.swapWithNext("client", 3),
                handlers: {
                    onRpcRequest: async () => {
                        handlerCalls++;
                        return { result: "ok" };
                    },
                },
            });
            expect(daemonSession.getState()).toBe("ready");

            await clientSession.send({ kind: "rpc_request", id: "r1", method: "system:ip" });
            await clientSession.send({ kind: "rpc_request", id: "r2", method: "system:ip" });
            await relay.idle();

            expect(daemonSession.getState()).toBe("closed");
            expect(handlerCalls).toBe(0);
            clientSession.close();
        })).toBeNull();
    });

    test("duplicated encrypted frame closes the session and never runs handler twice", async () => {
        const fixture = await createLinkedFixture();
        let handlerCalls = 0;

        // Duplicate client frame 3 (first app message, seq 1)
        expect(await expectTrustUnchanged(fixture.readTrust, async () => {
            const { clientSession, daemonSession, relay } = await connectOverLyingRelay(fixture, {
                tamper: tampers.duplicate("client", 3),
                handlers: {
                    onRpcRequest: async () => {
                        handlerCalls++;
                        return { result: "ok" };
                    },
                },
            });

            await clientSession.send({ kind: "rpc_request", id: "r1", method: "system:ip" });
            await relay.idle();
            await waitFor("the first copy to run", () => handlerCalls === 1);

            expect(handlerCalls).toBe(1);
            expect(daemonSession.getState()).toBe("closed");
            clientSession.close();
        })).toBeNull();
    });

    test("missing ready (client drops ready and sends seq 1, or times out before ready) yields zero handler calls", async () => {
        const fixture = await createLinkedFixture();
        let handlerCalls = 0;

        // Case 1: relay drops client's ready frame (index 2); next frame has seq 1 → rejected immediately
        expect(await expectTrustUnchanged(fixture.readTrust, async () => {
            const { clientSession, daemonSession, relay } = await connectOverLyingRelay(fixture, {
                tamper: tampers.drop("client", 2),
                handlers: {
                    onRpcRequest: async () => {
                        handlerCalls++;
                        return { result: "ok" };
                    },
                },
            });
            expect(daemonSession.getState()).toBe("awaiting_ready");

            await clientSession.send({ kind: "rpc_request", id: "r1", method: "system:ip" });
            await relay.idle();

            expect(daemonSession.getState()).toBe("closed");
            expect(handlerCalls).toBe(0);
            clientSession.close();
        })).toBeNull();

        // Case 2: client never sends ready → handshake timeout closes session
        expect(await expectTrustUnchanged(fixture.readTrust, async () => {
            const { clientSession, daemonSession } = await connectOverLyingRelay(fixture, {
                tamper: tampers.drop("client", 2),
                handshakeTimeoutMs: 40,
                handlers: {
                    onRpcRequest: async () => {
                        handlerCalls++;
                        return { result: "ok" };
                    },
                },
            });
            expect(daemonSession.getState()).toBe("awaiting_ready");
            await waitFor("the handshake to time out", () => daemonSession.getState() === "closed");
            expect(daemonSession.getState()).toBe("closed");
            expect(handlerCalls).toBe(0);
            clientSession.close();
        })).toBeNull();
    });

    test("oversized frames and many partial handshakes are bounded with zero handler calls", async () => {
        const fixture = await createLinkedFixture();
        let handlerCalls = 0;
        const outbound: unknown[] = [];

        const client = new CloudRelayClient({
            trustStore: fixture.store,
            maxWireBytes: 4096,
            maxPendingHandshakes: 4,
            handshakeTimeoutMs: 60_000,
            handlers: {
                onRpcRequest: async () => {
                    handlerCalls++;
                    return { result: "ok" };
                },
            },
        });

        expect(await expectTrustUnchanged(fixture.readTrust, async () => {
            // Oversized raw wire frame is dropped cleanly without throwing
            const huge = JSON.stringify({ type: "session:hello", clientId: "c-big", pad: "x".repeat(5000) });
            client.handleRawFrame(huge, (m) => outbound.push(m));
            expect(outbound.length).toBe(0);

            // Flood with more partial handshakes than maxPendingHandshakes
            const total = 8;
            for (let i = 0; i < total; i++) {
                const { hello } = await startSession(fixture.listing.computerId);
                client.handleRawFrame(JSON.stringify({ ...hello, clientId: `partial-${i}` }), (m) => outbound.push(m));
            }
            await waitFor("an answer to every hello", () => outbound.length === total);

            const refused = outbound.filter((m) => (m as { type?: string; code?: string }).type === "session:refused");
            const hellos = outbound.filter((m) => (m as { type?: string }).type === "session:daemon_hello");
            expect(hellos.length).toBe(4);
            expect(refused.length).toBe(total - 4);
            expect(handlerCalls).toBe(0);
        })).toBeNull();

        expect(MAX_PENDING_HANDSHAKES).toBeGreaterThan(0);
        client.stop();
    });

    test("trust changes (a removed passkey, here or on a paired computer, and an unlink) close active sessions at once", async () => {
        const second = await VirtualPasskey.create("Ed25519", RP.rpId);
        const third = await VirtualPasskey.create("Ed25519", RP.rpId);
        const fixture = await createLinkedFixture([second, third], 1);
        const other = fixture.paired[0]!;

        // 1. a passkey removed here
        const pair1 = await connectOverLyingRelay(fixture);
        expect(pair1.daemonSession.getState()).toBe("ready");
        fixture.store.removePasskey(second.credentialId);
        expect(pair1.daemonSession.getState()).toBe("closed");
        pair1.clientSession.close();

        // 2. a passkey removed on a paired computer, as this one hears it
        const pair2 = await connectOverLyingRelay(fixture);
        expect(pair2.daemonSession.getState()).toBe("ready");
        other.store.removePasskey(third.credentialId);
        await sync(other.computer, fixture.computer);
        expect(pair2.daemonSession.getState()).toBe("closed");
        pair2.clientSession.close();

        // 3. an unlink
        const pair3 = await connectOverLyingRelay(fixture);
        expect(pair3.daemonSession.getState()).toBe("ready");
        fixture.store.unlink();
        expect(pair3.daemonSession.getState()).toBe("closed");
        pair3.clientSession.close();
    });

    test("a pass one computer gave opens the others while they list it and trust its passkey", async () => {
        const fixture = await createLinkedFixture([], 1);
        const other = fixture.paired[0]!;
        const touched = await connectOverLyingRelay(fixture);
        const kept = touched.remember()!;
        const known = Verified.expect(touched.computer, "computer").members;
        expect(known.map((m) => m.key).sort()).toEqual([fixture.computer.identityKey, other.computer.identityKey].sort());
        touched.clientSession.close();
        touched.daemonSession.close();

        const opened = await connectOverLyingRelay(other, { pass: kept, known });
        expect(opened.daemonSession.getState()).toBe("ready");
        opened.clientSession.close();
        opened.daemonSession.close();

        // once the other computer no longer lists the one that gave it, the pass opens nothing there
        void other.computer.peers.remove(fixture.computer.cert); // quiet: it isn't running, so the removal is written at once
        let pair: RelayPair | undefined;
        expect(await expectTrustUnchanged(other.readTrust, async () => (pair = await connectOverLyingRelay(other, { pass: kept, known })))).toBeNull();
        expect(pair!.daemonSession.getState()).toBe("closed");
        expect(refusalOf(pair!)).toBe("wrong_target");
    });

    test("session closes when peer exceeds local inactivity deadline", async () => {
        const fixture = await createLinkedFixture();
        let clock = 1_000_000;
        const { clientSession, daemonSession } = await connectOverLyingRelay(fixture, {
            now: () => clock,
            sessionHeartbeatMs: 25,
        });
        expect(daemonSession.getState()).toBe("ready");

        clock += SESSION_IDLE_MS + 1000;
        await waitFor("the idle session to close", () => daemonSession.getState() === "closed");
        expect(daemonSession.getState()).toBe("closed");
        clientSession.close();
    });
});

// a computer reached only through the app's own pairing is no computer of the mesh
const noMesh = { remote: (): RemoteEntry | undefined => undefined };

/** another computer of the mesh, serving its panel files to its peer token as its daemon's /panel/ route does */
async function meshComputer() {
    const identity = createTlsIdentity();
    const token = "pc_peer_token";
    const asked: Array<{ path: string; headers: Record<string, unknown> }> = [];
    const server = https.createServer({ key: identity.key, cert: identity.cert }, (req, res) => {
        asked.push({ path: req.url ?? "", headers: { ...req.headers } });
        if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end("Unauthorized");
        if (req.url === "/panel/demo-panel/index.html") {
            res.writeHead(200, { "content-type": "text/html", "content-security-policy": "default-src 'self'", "set-cookie": "a=b", "x-far": "1" });
            return void res.end("<h1>Far</h1>");
        }
        if (req.url === "/panel/demo-panel/moved.js") return void res.writeHead(302, { location: "https://elsewhere.example/" }).end();
        res.writeHead(404, { "content-type": "text/plain" }).end("File Not Found");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const entry: RemoteEntry = { id: "far", name: "Far", host: "127.0.0.1", port: (server.address() as AddressInfo).port, cert: identity.cert, token };
    return { entry, asked, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe("Remote operator dispatch (explicit principal, no host bearer, restricted asset HTTP)", () => {
    test("denies credential minting, pairing, trust management and delegation with zero handler calls, and tunnels only to the mesh", async () => {
        const dir = makeTempDir();
        const prevDir = process.env.PAPERBOARD_DIR;
        process.env.PAPERBOARD_DIR = dir;
        const wss = new WebSocketServer({ noServer: true });
        const engine = new PaperCraneEngine(dir);
        const auth = new PaperCraneAuth(false);
        auth.injectToken("secret-host-bearer-never-leaked", "host");
        const wsHandle = setupWebSocketServer(wss, engine, auth, { staticToken: "secret-host-bearer-never-leaked" });

        try {
            // Valid non-denied RPC works through the remote operator principal
            const ipRes = await dispatchRemoteRpc(wsHandle.openRemoteChannel, { id: "ok-1", method: "system:ip" });
            expect(ipRes.error).toBeUndefined();
            expect(ipRes.result).toBeDefined();

            // Every action the RPC table denies over Cloud, and any it doesn't declare, fails with FORBIDDEN
            const denied = Object.entries(RPC).flatMap(([action, definition]) => (definition.cloud === "deny" ? [action] : []));
            expect(denied).toEqual(expect.arrayContaining(["auth:pair", "auth:panel-token", "peer:keep", "mcp:message", "blocks:secret-lend"]));
            for (const method of [...denied, "auth:unknown-future-action", "monitor:subscribe"]) {
                const res = await dispatchRemoteRpc(wsHandle.openRemoteChannel, { id: `deny-${method}`, method });
                expect(res.error?.code).toBe("FORBIDDEN");
            }

            // a channel opened for a Cloud caller has the dispatcher refuse them too, before any handler
            const refused: Array<Record<string, unknown>> = [];
            const direct = wsHandle.openRemoteChannel({ send: (raw) => refused.push(JSON.parse(raw) as Record<string, unknown>), closed: () => undefined }, { kind: "remote_operator" });
            const dispatched = ["peer:list", "mcp:message", "backup:location-secrets", "blocks:file-lend"];
            for (const action of dispatched) direct.send(JSON.stringify({ id: action, action, params: {} }));
            await waitFor("an answer to every denied action", () => refused.length === dispatched.length);
            for (const answer of refused) {
                expect(answer.code).toBe("FORBIDDEN");
                expect(answer.error).toBe(`${String(answer.id)} isn't available over Paperboard Cloud`);
            }
            direct.close();

            // Nested/proxy frames and panel scope checks on a remote crane channel
            const received: Array<Record<string, unknown>> = [];
            const channel = wsHandle.openRemoteChannel(
                {
                    send: (raw) => received.push(JSON.parse(raw) as Record<string, unknown>),
                    closed: () => undefined,
                },
                { kind: "remote_operator" },
            );

            // auth:verify succeeds without any bearer token
            channel.send(JSON.stringify({ id: "v1", action: "auth:verify", params: { token: "tunnel" } }));
            // a tunnel reaches only a computer of this mesh (remote.test.ts covers one that is), and a frame
            // for a tunnel that isn't open goes nowhere
            channel.send(JSON.stringify({ id: "t1", type: "remote:open", computerId: "other-pc" }));
            channel.send(JSON.stringify({ id: "t2", type: "tunnel", payload: JSON.stringify({ action: "auth:pair" }) }));
            // auth:scope narrows permanently to panel-a
            channel.send(JSON.stringify({ id: "s1", action: "auth:scope", params: { panelId: "panel-a" } }));
            // Attempt to re-scope to panel-b is refused by normal panel scope checks
            channel.send(JSON.stringify({ id: "s2", action: "auth:scope", params: { panelId: "panel-b" } }));
            const byId = (id: string) => received.find((m) => m.id === id);
            await waitFor("an answer to every frame", () => ["v1", "t1", "s1", "s2"].every(byId));
            expect((byId("v1")?.result as { success?: boolean })?.success).toBe(true);
            expect(byId("t1")).toMatchObject({ type: "tunnel-closed", reason: "unknown-computer" });
            expect(byId("t2")).toBeUndefined();
            expect((byId("s1")?.result as { success?: boolean })?.success).toBe(true);
            expect(byId("s2")?.code).toBe("FORBIDDEN");
            channel.close();
        } finally {
            wss.close();
            auth.dispose();
            if (prevDir === undefined) delete process.env.PAPERBOARD_DIR;
            else process.env.PAPERBOARD_DIR = prevDir;
        }
    });

    test("HTTP tunnel serves only normalized panel asset reads with fixed headers and no redirects", async () => {
        const dir = makeTempDir();
        const panelsDir = path.join(dir, "panels");
        const panelDir = path.join(panelsDir, "demo-panel");
        fs.mkdirSync(panelDir, { recursive: true });
        fs.writeFileSync(path.join(panelDir, "index.html"), "<h1>Hello</h1>", "utf8");
        fs.writeFileSync(path.join(dir, "secret.txt"), "top-secret", "utf8");

        const handlers = createRemoteTunnelHandlers({
            panelsDir,
            openRemoteChannel: () => ({ send: () => undefined, close: () => undefined }),
            mesh: noMesh,
        });

        // Valid GET asset
        const ok = await handlers.onHttpRequest!({
            id: "h1",
            method: "GET",
            path: "/panel/demo-panel/index.html",
            headers: { authorization: "Bearer ignored", "x-evil": "ignored" },
        });
        expect(ok.status).toBe(200);
        expect(ok.headers["x-content-type-options"]).toBe("nosniff");
        expect(ok.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
        expect(Buffer.from(ok.bodyBase64!, "base64").toString("utf8")).toBe("<h1>Hello</h1>");

        // ETag conditional read returns 304
        const notModified = await dispatchRemoteAssetHttp(panelsDir, noMesh, {
            id: "h2",
            method: "GET",
            path: "/panel/demo-panel/index.html",
            headers: { "If-None-Match": ok.headers.etag! },
        });
        expect(notModified.status).toBe(304);
        expect(notModified.bodyBase64).toBeUndefined();

        // Denied methods and routes
        const post = await dispatchRemoteAssetHttp(panelsDir, noMesh, {
            id: "h3",
            method: "POST",
            path: "/panel/demo-panel/index.html",
            headers: {},
        });
        expect(post.status).toBe(405);

        for (const badPath of [
            "/cloud/status",
            "/dav/session",
            "/mcp",
            "/health",
            "//panel/demo-panel/index.html",
            "/panel/demo-panel/index.html?token=1",
            "/panel/demo-panel/../../secret.txt",
        ]) {
            const denied = await dispatchRemoteAssetHttp(panelsDir, noMesh, {
                id: `bad-${badPath}`,
                method: "GET",
                path: badPath,
                headers: {},
            });
            expect(denied.status).toBeGreaterThanOrEqual(400);
            expect(denied.status).toBeLessThan(500);
        }
    });
});

describe("Mesh panel files through the tunnel", () => {
    test("another computer's panel files come only from the shared list, over its pinned certificate, with only their own headers", async () => {
        const panelsDir = path.join(makeTempDir(), "panels");
        const far = await meshComputer();
        // the same address, but a certificate that isn't the one paired
        const impostor = { ...far.entry, id: "impostor", cert: createTlsIdentity().cert };
        const mesh = { remote: (id: string) => [far.entry, impostor].find((entry) => entry.id === id) };
        const get = (p: string, method = "GET") => dispatchRemoteAssetHttp(panelsDir, mesh, { id: p, method, path: p, headers: { authorization: "Bearer browser", cookie: "c=d", "x-evil": "1" } });
        try {
            const ok = await get("/peer/far/panel/demo-panel/index.html");
            expect(ok.status).toBe(200);
            expect(Buffer.from(ok.bodyBase64!, "base64").toString("utf8")).toBe("<h1>Far</h1>");
            expect(ok.headers["content-security-policy"]).toBe("default-src 'self'");
            expect(ok.headers["x-content-type-options"]).toBe("nosniff");
            expect(ok.headers["set-cookie"]).toBeUndefined();
            expect(ok.headers["x-far"]).toBeUndefined();
            // the computer's root is its index, and nothing the browser sent went along: only the peer token
            expect((await get("/peer/far/panel/demo-panel/")).status).toBe(200);
            expect(far.asked.map((a) => a.path)).toEqual(["/panel/demo-panel/index.html", "/panel/demo-panel/index.html"]);
            for (const { headers } of far.asked) {
                expect(headers.authorization).toBe(`Bearer ${far.entry.token}`);
                expect(headers.cookie).toBeUndefined();
                expect(headers["x-evil"]).toBeUndefined();
            }
            expect((await get("/peer/far/panel/demo-panel/index.html", "HEAD")).bodyBase64).toBeUndefined();

            far.asked.length = 0;
            // a redirect isn't followed, and a pinned certificate that doesn't match gets nothing asked
            expect((await get("/peer/far/panel/demo-panel/moved.js")).status).toBe(502);
            expect((await get("/peer/impostor/panel/demo-panel/index.html")).status).toBe(502);
            expect((await get("/peer/far/panel/demo-panel/missing.js")).status).toBe(404);
            expect(far.asked.map((a) => a.path)).toEqual(["/panel/demo-panel/moved.js", "/panel/demo-panel/missing.js"]);

            far.asked.length = 0;
            for (const [bad, status] of [
                ["/peer/paired-only/panel/demo-panel/index.html", 404],
                ["/peer/far/panel/demo-panel/%2E%2E/%2E%2E/secret.txt", 400],
                ["/peer/far/panel/demo-panel/a%2Fb", 400],
                ["/peer/far/panel/Not%20A%20Panel/index.html", 400],
                ["/peer/far/dav/session", 400],
                ["/peer/far/panel/demo-panel/index.html?x=1", 403],
            ] as const) {
                expect({ bad, status: (await get(bad)).status }).toEqual({ bad, status });
            }
            expect((await get("/peer/far/panel/demo-panel/index.html", "POST")).status).toBe(405);
            expect(far.asked).toEqual([]);
            // a computer with no mesh behind it reaches none
            expect((await dispatchRemoteAssetHttp(panelsDir, noMesh, { id: "n", method: "GET", path: "/peer/far/panel/demo-panel/index.html", headers: {} })).status).toBe(404);
        } finally {
            await far.close();
        }
    });
});

describe("Mesh panel files from a computer with an address that stalls", () => {
    test("an address that takes the connection and never answers doesn't hold up the next past the browser's wait", async () => {
        const panelsDir = path.join(makeTempDir(), "panels");
        const far = await meshComputer();
        // the first address it was paired at takes connections and says nothing, as a stale one can
        const held: net.Socket[] = [];
        const stalled = net.createServer((socket) => void held.push(socket));
        await new Promise<void>((resolve, reject) => {
            stalled.once("error", reject);
            stalled.listen(far.entry.port, "::1", resolve);
        });
        const mesh = { remote: (id: string) => (id === "far" ? { ...far.entry, host: "::1", address: "127.0.0.1" } : undefined) };
        try {
            const started = Date.now();
            const ok = await dispatchRemoteAssetHttp(panelsDir, mesh, { id: "s", method: "GET", path: "/peer/far/panel/demo-panel/index.html", headers: {} });
            expect(ok.status).toBe(200);
            expect(Buffer.from(ok.bodyBase64!, "base64").toString("utf8")).toBe("<h1>Far</h1>");
            expect(Date.now() - started).toBeLessThan(10_000);
            expect(held.length).toBe(1);
        } finally {
            for (const socket of held) socket.destroy();
            await new Promise<void>((resolve) => stalled.close(() => resolve()));
            await far.close();
        }
    });
});

describe("MCP grant enforcement (door verification, scopes, revocation while queued, per-grant isolation)", () => {
    /** stand-in tools with one computer, so its own narrowing is itself */
    function oneComputer(tools: Omit<BlocksTools, "thisComputer">): BlocksTools {
        const all: BlocksTools = { ...tools, thisComputer: () => all };
        return all;
    }

    function makeMockTools(calls: Array<{ name: string; signal: AbortSignal }>, hold?: () => Promise<void>): BlocksTools {
        return oneComputer({
            list: () => [
                { name: "search_blocks", description: "search", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                { name: "block_choices", description: "choices", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                { name: "block_field", description: "field", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                { name: "read_block", description: "read", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                { name: "run_block", description: "run", inputSchema: { type: "object", properties: {} }, annotations: {} },
                { name: "run_dangerous_block", description: "danger", inputSchema: { type: "object", properties: {} }, annotations: { destructiveHint: true } },
            ],
            call: async (name, _args, signal) => {
                calls.push({ name, signal });
                if (hold) await hold();
                return { text: `ran:${name}` };
            },
        });
    }

    test("rejects wrong computer, out-of-scope tool, unknown tool/method, and expired grant with zero handler calls", async () => {
        const fixture = await createLinkedFixture();
        const link = (await fixture.store.link())!;
        const calls: Array<{ name: string; signal: AbortSignal }> = [];
        const now = 2_000_000;
        const dispatcher = new McpGrantDispatcher({
            trustStore: fixture.store,
            mcp: blocksMcp(makeMockTools(calls)),
            now: () => now,
        });

        try {
            // 1. Grant for the wrong computer
            const wrongComputerGrant = await signMcpGrantWithPasskey(fixture.passkey, {
                grantId: randomB64_32(),
                computerId: randomB64_32(),
                clientName: "AI Agent",
                scopes: ["discover"],
                expiresAt: now + 60_000,
            });
            expect(await expectTrustUnchanged(fixture.readTrust, async () => {
                const res = await dispatcher.handleForward(
                    untrusted({
                        kind: "mcp_request",
                        id: randomB64_32(),
                        grant: wrongComputerGrant,
                        payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_blocks", arguments: {} } },
                    }),
                );
                expect((res.payload as { error?: { code: number } }).error?.code).toBe(MCP_GRANT_INVALID);
            })).toBeNull();
            expect(calls.length).toBe(0);

            // 2. Expired grant
            const expiredGrant = await signMcpGrantWithPasskey(fixture.passkey, {
                grantId: randomB64_32(),
                computerId: link.computerId,
                clientName: "AI Agent",
                scopes: ["discover"],
                expiresAt: now - 1,
            });
            expect(await expectTrustUnchanged(fixture.readTrust, async () => {
                const res = await dispatcher.handleForward(
                    untrusted({
                        kind: "mcp_request",
                        id: randomB64_32(),
                        grant: expiredGrant,
                        payload: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_blocks", arguments: {} } },
                    }),
                );
                expect((res.payload as { error?: { code: number } }).error?.code).toBe(MCP_GRANT_INVALID);
            })).toBeNull();
            expect(calls.length).toBe(0);

            // 3. Valid discover-only grant: filters tools/list, rejects out-of-scope tool, unknown tool, and unknown method
            const discoverGrant = await signMcpGrantWithPasskey(fixture.passkey, {
                grantId: randomB64_32(),
                computerId: link.computerId,
                clientName: "AI Agent",
                scopes: ["discover"],
                expiresAt: now + 60_000,
            });

            // Discovery filtered to grant's scopes
            const listRes = await dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: discoverGrant,
                    payload: { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
                }),
            );
            const toolNames = ((listRes.payload as { result?: { tools: Array<{ name: string }> } }).result?.tools ?? []).map((t) => t.name);
            expect(toolNames).toEqual(["search_blocks", "block_choices"]);

            // Out-of-scope tool
            const outOfScope = await dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: discoverGrant,
                    payload: { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "run_block", arguments: {} } },
                }),
            );
            expect((outOfScope.payload as { error?: { code: number } }).error?.code).toBe(MCP_GRANT_FORBIDDEN);

            // Unknown tool fails closed
            const unknownTool = await dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: discoverGrant,
                    payload: { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "exec_shell", arguments: {} } },
                }),
            );
            expect((unknownTool.payload as { error?: { code: number } }).error?.code).toBe(MCP_GRANT_FORBIDDEN);

            // Unknown method fails closed
            const unknownMethod = await dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: discoverGrant,
                    payload: { jsonrpc: "2.0", id: 6, method: "resources/read", params: {} },
                }),
            );
            expect((unknownMethod.payload as { error?: { code: number } }).error?.code).toBe(MCP_GRANT_FORBIDDEN);
            expect(calls.length).toBe(0);

            // Allowed tool runs
            const allowed = await dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: discoverGrant,
                    payload: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "search_blocks", arguments: {} } },
                }),
            );
            expect((allowed.payload as { result?: { content: Array<{ text: string }> } }).result?.content[0]?.text).toBe("ran:search_blocks");
            expect(calls.length).toBe(1);
        } finally {
            dispatcher.close();
        }
    });

    test("answers standard JSON-RPC as it came: numeric and string ids, notifications without an answer, batches refused", async () => {
        const fixture = await createLinkedFixture();
        const link = (await fixture.store.link())!;
        const calls: Array<{ name: string; signal: AbortSignal }> = [];
        const now = 2_000_000;
        const dispatcher = new McpGrantDispatcher({ trustStore: fixture.store, mcp: blocksMcp(makeMockTools(calls)), now: () => now });
        const grant = await signMcpGrantWithPasskey(fixture.passkey, {
            grantId: randomB64_32(),
            computerId: link.computerId,
            clientName: "AI Agent",
            scopes: ["discover"],
            expiresAt: now + 60_000,
        });
        const send = async (payload: unknown) =>
            (await dispatcher.handleForward(untrusted({ kind: "mcp_request", id: randomB64_32(), grant, payload }))).payload as
                { jsonrpc?: string; id?: unknown; result?: unknown; error?: { code: number } } | null;

        try {
            const init = await send({
                jsonrpc: "2.0",
                id: 0,
                method: "initialize",
                params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "client", version: "1" } },
            });
            expect(init).toMatchObject({ jsonrpc: "2.0", id: 0 });
            expect(init?.result).toBeDefined();
            expect(await send({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
            expect(await send({ jsonrpc: "2.0", id: "list-1", method: "tools/list" })).toMatchObject({ jsonrpc: "2.0", id: "list-1" });
            const call = await send({ jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "search_blocks", arguments: {} } });
            expect(call).toMatchObject({ jsonrpc: "2.0", id: 42 });
            expect(calls.map((c) => c.name)).toEqual(["search_blocks"]);

            // a notification the grant doesn't allow is refused with no id to answer
            expect(await send({ jsonrpc: "2.0", method: "notifications/roots/list_changed" })).toMatchObject({ id: null, error: { code: MCP_GRANT_FORBIDDEN } });
            // a batch runs nothing
            const batch = await send([{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_blocks", arguments: {} } }]);
            expect(batch).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32600 } });
            expect(calls.length).toBe(1);
        } finally {
            dispatcher.close();
        }
    });

    test("grant revoked while call is queued refuses the queued call with zero handler calls", async () => {
        const fixture = await createLinkedFixture();
        const link = (await fixture.store.link())!;
        const calls: Array<{ name: string; signal: AbortSignal }> = [];
        let releaseFirst!: () => void;
        let firstStarted!: () => void;
        const firstStartedPromise = new Promise<void>((resolve) => {
            firstStarted = resolve;
        });
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });

        const now = 3_000_000;
        const dispatcher = new McpGrantDispatcher({
            trustStore: fixture.store,
            mcp: blocksMcp(
                makeMockTools(calls, async () => {
                    firstStarted();
                    await firstGate;
                }),
            ),
            now: () => now,
        });

        try {
            const grantId = randomB64_32();
            const signedGrant = await signMcpGrantWithPasskey(fixture.passkey, {
                grantId,
                computerId: link.computerId,
                clientName: "Queued Agent",
                scopes: ["discover"],
                expiresAt: now + 60_000,
            });

            // Start first call (blocks inside handler)
            const firstPromise = dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: signedGrant,
                    payload: { jsonrpc: "2.0", id: "q1", method: "tools/call", params: { name: "search_blocks", arguments: {} } },
                }),
            );
            await firstStartedPromise;

            // Queue second call behind the first
            const secondPromise = dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: signedGrant,
                    payload: { jsonrpc: "2.0", id: "q2", method: "tools/call", params: { name: "block_choices", arguments: {} } },
                }),
            );
            await waitFor("q2 to queue behind q1", () => dispatcher.callsInFlight() === 2);

            // Revoke the grant while q2 is queued
            fixture.store.revokeGrant(grantId);
            releaseFirst();

            const [firstRes, secondRes] = await Promise.all([firstPromise, secondPromise]);
            expect(firstRes.kind).toBe("mcp_response");
            expect((secondRes.payload as { error?: { code: number } }).error?.code).toBe(MCP_GRANT_INVALID);
            // Only q1 reached the handler; q2 had ZERO handler calls
            expect(calls.map((c) => c.name)).toEqual(["search_blocks"]);
        } finally {
            dispatcher.close();
        }
    });

    test("keeps MCP session state separate per grant (cancelling or revoking grant A does not affect grant B)", async () => {
        const fixture = await createLinkedFixture();
        const link = (await fixture.store.link())!;
        const calls: Array<{ name: string; signal: AbortSignal }> = [];
        const gates = new Map<string, () => void>();
        const started: string[] = [];

        const now = 4_000_000;
        const dispatcher = new McpGrantDispatcher({
            trustStore: fixture.store,
            mcp: blocksMcp(oneComputer({
                list: () => [
                    { name: "search_blocks", description: "search", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                    { name: "read_block", description: "read", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                ],
                call: async (name, _args, signal) => {
                    calls.push({ name, signal });
                    started.push(name);
                    await new Promise<void>((resolve) => {
                        gates.set(name, resolve);
                        signal.addEventListener("abort", () => resolve(), { once: true });
                    });
                    return { text: `done:${name}` };
                },
            })),
            now: () => now,
        });

        try {
            const grantAId = randomB64_32();
            const grantBId = randomB64_32();
            const grantA = await signMcpGrantWithPasskey(fixture.passkey, {
                grantId: grantAId,
                computerId: link.computerId,
                clientName: "Agent A",
                scopes: ["discover"],
                expiresAt: now + 60_000,
            });
            const grantB = await signMcpGrantWithPasskey(fixture.passkey, {
                grantId: grantBId,
                computerId: link.computerId,
                clientName: "Agent B",
                scopes: ["read"],
                expiresAt: now + 60_000,
            });

            // Both grants start a request with the SAME JSON-RPC id ("req-1") concurrently
            const pA = dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: grantA,
                    payload: { jsonrpc: "2.0", id: "req-1", method: "tools/call", params: { name: "search_blocks", arguments: {} } },
                }),
            );
            const pB = dispatcher.handleForward(
                untrusted({
                    kind: "mcp_request",
                    id: randomB64_32(),
                    grant: grantB,
                    payload: { jsonrpc: "2.0", id: "req-1", method: "tools/call", params: { name: "read_block", arguments: {} } },
                }),
            );
            await waitFor("both calls to start", () => started.length === 2);

            expect(started.sort()).toEqual(["read_block", "search_blocks"]);
            expect(dispatcher.activeSessionCount()).toBe(2);

            // Revoking grant A aborts A's session only; B's signal stays unaborted and completes normally
            fixture.store.revokeGrant(grantAId);
            const callA = calls.find((c) => c.name === "search_blocks")!;
            const callB = calls.find((c) => c.name === "read_block")!;
            expect(callA.signal.aborted).toBe(true);
            expect(callB.signal.aborted).toBe(false);
            expect(dispatcher.activeSessionCount()).toBe(1);

            gates.get("read_block")?.();
            const [, resB] = await Promise.all([pA, pB]);
            expect((resB.payload as { result?: { content: Array<{ text: string }> } }).result?.content[0]?.text).toBe("done:read_block");
        } finally {
            dispatcher.close();
        }
    });

    /** one tools/list call under `grant`, answered as the agent would see it */
    const listTools = (dispatcher: McpGrantDispatcher, grant: unknown) =>
        dispatcher
            .handleForward(untrusted({ kind: "mcp_request", id: randomB64_32(), grant, payload: { jsonrpc: "2.0", id: "l", method: "tools/list" } }))
            .then((res) => res.payload as { result?: unknown; error?: { code: number; message: string } });

    test("a call waiting for a slot is refused before its grant is checked", async () => {
        const fixture = await createLinkedFixture();
        const link = (await fixture.store.link())!;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const calls: Array<{ name: string; signal: AbortSignal }> = [];
        const dispatcher = new McpGrantDispatcher({ trustStore: fixture.store, mcp: blocksMcp(makeMockTools(calls, () => gate)), maxInFlight: 1 });
        try {
            const grant = await signMcpGrantWithPasskey(fixture.passkey, {
                grantId: randomB64_32(), computerId: link.computerId, clientName: "Agent", scopes: ["discover"], expiresAt: Date.now() + 60_000,
            });
            const first = dispatcher.handleForward(untrusted({
                kind: "mcp_request", id: randomB64_32(), grant, payload: { jsonrpc: "2.0", id: "1", method: "tools/call", params: { name: "search_blocks", arguments: {} } },
            }));
            await waitFor("the first call to run", () => calls.length === 1);
            // a grant that would fail its check is turned away for the slot, not the signature
            const forged = { ...grant, grant: { ...grant.grant, clientName: "Other Agent" } };
            expect((await listTools(dispatcher, forged)).error).toMatchObject({ code: -32000, message: "Too many concurrent MCP requests" });
            release();
            await first;
            expect(dispatcher.callsInFlight()).toBe(0);
            expect((await listTools(dispatcher, forged)).error?.code).toBe(MCP_GRANT_INVALID);
            expect(dispatcher.callsInFlight()).toBe(0);
        } finally {
            dispatcher.close();
        }
    });

    test("a full grant list refuses a new grant, and every kept grant stays listed and revocable", async () => {
        const fixture = await createLinkedFixture();
        const link = (await fixture.store.link())!;
        const dispatcher = new McpGrantDispatcher({ trustStore: fixture.store, mcp: blocksMcp(makeMockTools([])), maxSessions: 512 });
        const grantFor = (grantId: string) => signMcpGrantWithPasskey(fixture.passkey, {
            grantId, computerId: link.computerId, clientName: "Agent", scopes: ["discover"], expiresAt: Date.now() + 60_000,
        });
        try {
            const ids = Array.from({ length: 256 }, () => randomB64_32());
            for (const grantId of ids) expect((await listTools(dispatcher, await grantFor(grantId))).result).toBeDefined();

            const extra = await grantFor(randomB64_32());
            const refused = await listTools(dispatcher, extra);
            expect(refused.error?.code).toBe(MCP_GRANT_FORBIDDEN);
            expect(refused.error?.message).toContain("revoke one");
            expect(fixture.store.grants().map((g) => g.grantId).sort()).toEqual([...ids].sort());

            // the oldest is still the owner's to revoke, and that makes room
            fixture.store.revokeGrant(ids[0]!);
            expect((await listTools(dispatcher, await grantFor(ids[0]!))).error?.code).toBe(MCP_GRANT_INVALID);
            expect((await listTools(dispatcher, extra)).result).toBeDefined();
            expect(fixture.store.grants()).toHaveLength(256);
        } finally {
            dispatcher.close();
        }
    });

});
