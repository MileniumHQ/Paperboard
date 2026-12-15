// Daemon Cloud runtime coordinator: owns CloudTrustStore, CloudRelayClient, CloudMeshSync and
// CloudPeerLinker (which links paired computers along with this one), plus local
// host-authenticated HTTP routes (/cloud/*) for the desktop app to link/unlink and inspect
// local trust state.

import type { WebAuthnAssertionPayload } from "@mileniumhq/paperapi/cloud";
import type * as http from "http";
import WebSocket from "ws";
import { logger } from "../core/logger";
import { isRecord, unrefTimer } from "../core/storage";
import type { PaperCraneAuth } from "../security/auth";
import { isMainBearer } from "../server/davAuth";
import type { BlocksMcp } from "../mcp/server";
import type { Peers } from "../peers/peers";
import { CloudTrustStore, type PinnedPasskeyInput } from "./trustStore";
import {
    CloudRelayClient,
    relayFrameText,
    type CraneStream,
    type CraneStreamPeer,
    type RelayTunnelHandlers,
} from "./relayClient";
import { CloudMeshSync } from "./meshSync";
import { CloudPeerLinker } from "./peerLink";
import { PAPERCRANE_VERSION } from "../system/discovery";

export { CloudTrustStore, CLOUD_TRUST_FILE } from "./trustStore";
export type { CloudLinkRecord, DaemonIdentityKeyPair, PinnedPasskey, PinnedPasskeyInput } from "./trustStore";
export {
    CloudRelayClient,
    DaemonRelaySession,
    MAX_CRANES_PER_SESSION,
    MAX_RELAY_SESSIONS,
    relayFrameText,
} from "./relayClient";
export {
    MCP_TOOL_REQUIRED_SCOPE,
    McpGrantError,
    computeMcpGrantChallenge,
    isMcpToolAllowedByScopes,
    verifyMcpGrant,
} from "./mcpGrant";
export type {
    CloudRelayClientOptions,
    CraneStream,
    CraneStreamPeer,
    DaemonRelaySessionOptions,
    RelayTunnelHandlers,
    TunnelHttpRequest,
    TunnelHttpResponse,
    TunnelMcpRequest,
    TunnelRpcRequest,
    TunnelRpcResponse,
} from "./relayClient";
export { CloudMeshSync } from "./meshSync";
export { CloudPeerLinker } from "./peerLink";
export type { CloudMeshSyncOptions, MeshFactsPayload, MeshPullResult, PeerIdentityLookup } from "./meshSync";

export const CLOUD_HTTP_PREFIX = "/cloud/";
const MAX_LOCAL_BODY = 256 * 1024;
/** Largest answer the HTTP tunnel carries back: it travels as one encrypted frame. */
export const MAX_TUNNEL_HTTP_BODY = 8 * 1024 * 1024;
const LOOPBACK_TIMEOUT_MS = 30_000;

// actions a passkey client can't take on this computer's own credential:
// revoking it would sign the owner's app out, and pairing mints new ones
const LOOPBACK_REFUSED = new Set(["auth:revoke-self", "auth:pair", "auth:pair-begin"]);

/**
 * What to do with a frame a passkey client sent toward this computer's
 * daemon. Its sign-in (auth:verify) carries this computer's credential in
 * place of whatever the client put there; actions on that credential are
 * answered here; everything else passes byte for byte.
 */
export function loopbackCraneFrame(data: string, token: string): { forward: string } | { answer: string } {
    let frame: unknown;
    try {
        frame = JSON.parse(data);
    } catch {
        // quiet: the daemon answers a frame it can't read itself
        return { forward: data };
    }
    if (!isRecord(frame)) return { forward: data };
    if (frame.action === "auth:verify") {
        const params = isRecord(frame.params) ? frame.params : {};
        return { forward: JSON.stringify({ ...frame, params: { ...params, token } }) };
    }
    if (typeof frame.action === "string" && LOOPBACK_REFUSED.has(frame.action)) {
        return {
            answer: JSON.stringify({
                type: "response",
                id: frame.id ?? null,
                result: null,
                error: `${frame.action} isn't available over Paperboard Cloud`,
                code: "FORBIDDEN",
            }),
        };
    }
    return { forward: data };
}

export interface DaemonCloudOptions {
    dir: string;
    peers: Peers;
    mcp: BlocksMcp;
    getLocalEndpoint: () => { port: number; token: string | null };
}

export class DaemonCloud {
    readonly trustStore: CloudTrustStore;
    readonly relay: CloudRelayClient;
    readonly meshSync: CloudMeshSync;
    readonly peerLinker: CloudPeerLinker;
    private readonly mcpSession;
    private started = false;

    constructor(private readonly opts: DaemonCloudOptions) {
        this.trustStore = new CloudTrustStore(opts.dir);
        this.mcpSession = opts.mcp.session();

        const handlers: RelayTunnelHandlers = {
            onRpcRequest: async (req) => this.dispatchLoopbackRpc(req.id, req.method, req.params),
            onCraneStream: (peer) => this.openLoopbackCrane(peer),
            onHttpRequest: async (req) => this.dispatchLoopbackHttp(req),
            onMcpRequest: async (req) => this.mcpSession.handle(req.payload),
        };

        this.relay = new CloudRelayClient({
            trustStore: this.trustStore,
            handlers,
        });
        // Cloud no longer knows this computer's token: it was unlinked from the account
        this.relay.on("revoked", () => {
            logger.warn("[DaemonCloud] Cloud no longer takes this computer's link; unlinking it here");
            try {
                this.unlinked();
            } catch (err) {
                // quiet: no one to tell from a relay event; the relay is stopped, and the next start hears the same refusal and tries again
                logger.error("[DaemonCloud] couldn't unlink this computer:", err);
            }
        });

        this.peerLinker = new CloudPeerLinker({
            trustStore: this.trustStore,
            ownId: () => this.opts.peers.ownId(),
            ownFacts: () => ({ name: this.opts.peers.ownName(), os: process.platform, arch: process.arch, daemonVersion: PAPERCRANE_VERSION }),
            onReady: (peerId) => this.opts.peers.askNow(peerId),
            onLinked: () => this.linked(),
        });

        this.meshSync = new CloudMeshSync({
            trustStore: this.trustStore,
            getLocalFacts: () => this.opts.peers.sharedLines(),
            mergePeerFacts: (lines) => this.opts.peers.mergeSharedLines(lines),
            peerKeys: {
                getPeerIdentityPublicKey: (id) => this.trustStore.getPeerIdentityPublicKey(
                    id, (peerId) => this.opts.peers.group().some((peer) => peer.id === peerId),
                ),
            },
        });
    }

    // paired computers hear this one's keys once it's linked, and link it while it isn't
    private talkToPeers(): void {
        this.opts.peers.setCloudExchange({
            offer: () => this.trustStore.peerOffer(),
            exchange: (id, keys) => this.trustStore.registerPeerIdentityKey(id, keys),
            say: (id) => this.peerLinker.say(id),
            hear: (id, talk, linked) => this.peerLinker.hear(id, talk, linked),
        });
    }

    start(): void {
        if (this.started) return;
        this.started = true;
        if (this.trustStore.isLinked()) {
            this.relay.start();
            this.meshSync.start();
        }
        // a join carries the identity key, so it's made before the first sync
        this.trustStore.getIdentityKeyPair()
            .catch((err) => {
                // quiet: no one to tell at startup; without a key this computer can't ask to join, but a linked one still links its peers
                logger.error("[DaemonCloud] this computer's identity key wasn't made:", err);
            })
            .finally(() => {
                if (this.started) this.talkToPeers();
            });
    }

    /** This computer just linked, itself or through a peer: go online and tell the peers at once. */
    private linked(): void {
        this.peerLinker.reset();
        if (!this.started) return;
        this.relay.reconnectNow();
        this.meshSync.stop();
        this.meshSync.start();
        this.talkToPeers();
    }

    /** This computer was unlinked: go offline, and ask the peers to link it again at once (Cloud says whether they may). */
    private unlinked(): void {
        this.relay.stop();
        this.meshSync.stop();
        this.trustStore.unlinkLocal();
        this.peerLinker.reset();
        if (this.started) this.talkToPeers();
    }

    stop(): void {
        this.started = false;
        this.opts.peers.setCloudExchange(undefined);
        this.relay.stop();
        this.meshSync.stop();
        this.mcpSession.close();
    }

    async status() {
        const identityPublicKey = await this.trustStore.getIdentityPublicKey();
        const link = this.trustStore.getLink();
        const pinnedPasskeys = this.trustStore.listPinnedPasskeys();
        return {
            linked: this.trustStore.isLinked(),
            connected: this.relay.isConnected(),
            identityPublicKey,
            localComputerId: this.opts.peers.ownId(),
            computerId: link?.computerId ?? null,
            accountId: link?.accountId ?? null,
            meshId: link?.meshId ?? null,
            cloudOrigin: link?.cloudOrigin ?? null,
            pinnedPasskeyCount: pinnedPasskeys.length,
            pinnedPasskeys: pinnedPasskeys.map((p) => ({
                id: p.id,
                name: p.name,
                algorithm: p.algorithm,
                pinnedAt: p.pinnedAt,
            })),
        };
    }

    /** Handles local host-authenticated HTTP control routes under /cloud/*. */
    serveLocalHttp(auth: PaperCraneAuth, req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
        if (!isMainBearer(auth, req)) {
            res.writeHead(401, {
                "Content-Type": "text/plain",
                "WWW-Authenticate": 'Bearer realm="Paperboard Server"',
            });
            res.end("Unauthorized");
            return;
        }

        const sendJson = (status: number, body: unknown) => {
            if (res.headersSent || res.destroyed) return;
            const raw = JSON.stringify(body);
            res.writeHead(status, {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(raw)),
            });
            res.end(raw);
        };

        const run = async () => {
            const method = (req.method || "GET").toUpperCase();
            if (pathname === "/cloud/status" && method === "GET") {
                sendJson(200, await this.status());
                return;
            }
            if (pathname === "/cloud/link/challenge" && method === "POST") {
                sendJson(200, this.trustStore.issueLinkChallenge());
                return;
            }
            if (pathname === "/cloud/link" && method === "POST") {
                const body = await readJsonBody(req);
                const link = await this.trustStore.linkLocal({
                    computerId: requiredString(body.computerId),
                    accountId: requiredString(body.accountId),
                    cloudOrigin: requiredString(body.cloudOrigin),
                    appOrigin: requiredString(body.appOrigin),
                    meshId: requiredString(body.meshId),
                    passkey: body.passkey as PinnedPasskeyInput,
                    assertion: body.assertion as WebAuthnAssertionPayload,
                    approvalNonce: requiredString(body.approvalNonce),
                });
                this.linked();
                sendJson(200, {
                    ok: true,
                    computerId: link.computerId,
                    meshId: link.meshId,
                    pinnedPasskeyCount: this.trustStore.getPinnedPasskeyIds().length,
                });
                return;
            }
            if (pathname === "/cloud/unlink" && method === "POST") {
                this.unlinked();
                sendJson(200, { ok: true });
                return;
            }
            if (pathname === "/cloud/pin-passkey/challenge" && method === "POST") {
                const body = await readJsonBody(req);
                sendJson(200, this.trustStore.issuePinChallenge(body.passkey as PinnedPasskeyInput));
                return;
            }
            if (pathname === "/cloud/pin-passkey" && method === "POST") {
                const body = await readJsonBody(req);
                const pinned = await this.trustStore.pinPasskeyWithAssertion(body.assertion as WebAuthnAssertionPayload);
                sendJson(200, { ok: true, passkey: pinned });
                return;
            }
            sendJson(404, { error: "Not found" });
        };

        void run().catch((err) => {
            logger.warn("[DaemonCloud] local control request failed:", err);
            sendJson(400, { error: err instanceof Error ? err.message : String(err) });
        });
    }

    private async dispatchLoopbackHttp(req: {
        method: string;
        path: string;
        headers: Record<string, string>;
        bodyBase64?: string;
    }) {
        const { port, token } = this.opts.getLocalEndpoint();
        if (!port) {
            return {
                status: 503,
                headers: { "content-type": "text/plain" },
                bodyBase64: Buffer.from("Local daemon HTTP endpoint not ready").toString("base64"),
            };
        }
        const safePath = req.path.startsWith("/") ? req.path : `/${req.path}`;
        const target = new URL(`http://127.0.0.1:${port}${safePath}`);
        if (target.pathname.startsWith("//") || target.pathname.startsWith(CLOUD_HTTP_PREFIX)) {
            return { status: 403, headers: {}, bodyBase64: undefined };
        }
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers)) {
            const lower = k.toLowerCase();
            if (lower === "host" || lower === "authorization" || lower === "content-length") continue;
            headers[k] = v;
        }
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }
        const body = req.bodyBase64 ? Buffer.from(req.bodyBase64, "base64") : undefined;
        const plain = (status: number, text: string) => ({
            status,
            headers: { "content-type": "text/plain" },
            bodyBase64: Buffer.from(text).toString("base64"),
        });
        // one deadline covers the answer and its whole body
        const signal = AbortSignal.timeout(LOOPBACK_TIMEOUT_MS);
        try {
            const res = await fetch(target, {
                redirect: "manual",
                method: req.method,
                headers,
                body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
                signal,
            });
            const buf = await readCapped(res, MAX_TUNNEL_HTTP_BODY);
            if (!buf) return plain(413, "This answer is too large to send over Paperboard Cloud");
            const outHeaders: Record<string, string> = {};
            res.headers.forEach((v, k) => {
                outHeaders[k] = v;
            });
            return {
                status: res.status,
                headers: outHeaders,
                bodyBase64: buf.length > 0 ? buf.toString("base64") : undefined,
            };
        } catch (err) {
            if (signal.aborted) return plain(504, "This computer's server took too long to answer");
            throw err;
        }
    }

    /**
     * A PaperCrane socket to this daemon for a client that signed in with a
     * passkey. The passkey proved the owner, so the socket signs in with this
     * computer's own credential (see loopbackCraneFrame), and the client
     * never holds it.
     */
    private openLoopbackCrane(peer: CraneStreamPeer): CraneStream {
        const { port, token } = this.opts.getLocalEndpoint();
        if (!port || !token) {
            queueMicrotask(() => peer.closed("This computer's server isn't ready"));
            return {
                send: () => {
                    // quiet: no-op socket while daemon server is not ready
                },
                close: () => {
                    // quiet: no-op socket while daemon server is not ready
                },
            };
        }
        const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
            headers: { "x-paperboard-token": token },
            handshakeTimeout: LOOPBACK_TIMEOUT_MS,
        });
        // what the client sent before the socket opened, in order
        const waiting: string[] = [];
        let ended = false;
        const end = (reason: string) => {
            if (ended) return;
            ended = true;
            waiting.length = 0;
            peer.closed(reason);
        };
        ws.on("open", () => {
            for (const data of waiting.splice(0)) ws.send(data);
        });
        ws.on("message", (raw) => peer.send(relayFrameText(raw)));
        ws.on("close", (code, reason) => end(`${code}${reason.length ? ` ${reason.toString("utf8")}` : ""}`));
        ws.on("error", (err) => end(err.message));
        return {
            send: (data) => {
                if (ended) return;
                const handled = loopbackCraneFrame(data, token);
                if ("answer" in handled) {
                    peer.send(handled.answer);
                    return;
                }
                if (ws.readyState === WebSocket.OPEN) ws.send(handled.forward);
                else waiting.push(handled.forward);
            },
            close: () => {
                ended = true;
                ws.close();
            },
        };
    }

    private dispatchLoopbackRpc(
        id: string,
        method: string,
        params: unknown,
    ): Promise<{ result?: unknown; error?: { code: string; message: string } }> {
        if (LOOPBACK_REFUSED.has(method)) {
            return Promise.resolve({
                error: { code: "FORBIDDEN", message: `${method} isn't available over Paperboard Cloud` },
            });
        }
        const { port, token } = this.opts.getLocalEndpoint();
        if (!port) {
            return Promise.resolve({
                error: { code: "UNAVAILABLE", message: "Local daemon WebSocket endpoint not ready" },
            });
        }
        return new Promise((resolve) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
                headers: token ? { "x-paperboard-token": token } : undefined,
                handshakeTimeout: LOOPBACK_TIMEOUT_MS,
            });
            let settled = false;
            const finish = (answer: { result?: unknown; error?: { code: string; message: string } }) => {
                if (settled) return;
                settled = true;
                try {
                    ws.close();
                } catch {
                    // quiet: socket may already be closed
                }
                resolve(answer);
            };
            const timer = setTimeout(() => {
                finish({ error: { code: "TIMEOUT", message: `RPC ${method} timed out` } });
            }, LOOPBACK_TIMEOUT_MS);
            unrefTimer(timer);

            const sendRpc = () => {
                ws.send(JSON.stringify({ id, action: method, params: params ?? {} }));
            };

            ws.on("open", () => {
                if (token) {
                    ws.send(JSON.stringify({ id: "__cloud_auth__", action: "auth:verify", params: { token } }));
                } else {
                    sendRpc();
                }
            });

            ws.on("message", (raw) => {
                try {
                    const msg = JSON.parse(raw.toString("utf8")) as {
                        id?: unknown;
                        result?: unknown;
                        error?: string;
                        code?: string;
                    };
                    if (msg.id === "__cloud_auth__") {
                        if (msg.error) {
                            clearTimeout(timer);
                            finish({ error: { code: msg.code ?? "AUTH_FAILED", message: msg.error } });
                            return;
                        }
                        sendRpc();
                        return;
                    }
                    if (msg.id === id) {
                        clearTimeout(timer);
                        if (msg.error) {
                            finish({ error: { code: msg.code ?? "RPC_ERROR", message: msg.error } });
                        } else {
                            finish({ result: msg.result });
                        }
                    }
                } catch {
                    // quiet: ignore non-JSON or unrelated frames
                }
            });

            ws.on("error", (err) => {
                clearTimeout(timer);
                finish({ error: { code: "CONNECTION_ERROR", message: err.message } });
            });

            // a socket the daemon closed before answering would otherwise wait out the timer
            ws.on("close", (code) => {
                clearTimeout(timer);
                finish({ error: { code: "CONNECTION_CLOSED", message: `This computer's server closed the call (${code})` } });
            });
        });
    }
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_LOCAL_BODY) {
                reject(new Error("Request body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                const text = Buffer.concat(chunks).toString("utf8").trim();
                const parsed = text ? JSON.parse(text) : {};
                if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                    reject(new Error("JSON body must be an object"));
                    return;
                }
                resolve(parsed as Record<string, unknown>);
            } catch {
                reject(new Error("Invalid JSON body"));
            }
        });
        req.on("error", reject);
    });
}

/** A response body, or null once it passes limit (the rest is never read). */
export async function readCapped(res: Response, limit: number): Promise<Buffer | null> {
    if (!res.body) return Buffer.alloc(0);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}

function requiredString(value: unknown): string {
    if (typeof value !== "string" || !value) throw new Error("Missing Cloud link field");
    return value;
}
