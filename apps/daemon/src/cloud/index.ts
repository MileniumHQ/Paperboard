// Daemon Cloud runtime coordinator: owns CloudTrustStore, CloudRelayClient, and CloudMeshSync,
// plus local host-authenticated HTTP routes (/cloud/*) for the desktop app to link/unlink
// and inspect local trust state.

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
import { CloudRelayClient, type CraneStream, type CraneStreamPeer, type RelayTunnelHandlers } from "./relayClient";
import { CloudMeshSync } from "./meshSync";

export { CloudTrustStore, CLOUD_TRUST_FILE } from "./trustStore";
export type { CloudLinkRecord, DaemonIdentityKeyPair, PinnedPasskey, PinnedPasskeyInput } from "./trustStore";
export {
    CloudRelayClient,
    DaemonRelaySession,
    MCP_TOOL_REQUIRED_SCOPE,
    computeMcpGrantChallenge,
    isMcpToolAllowedByScopes,
} from "./relayClient";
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
export type { CloudMeshSyncOptions, MeshFactsPayload, MeshPullResult, PeerIdentityLookup } from "./meshSync";

export const CLOUD_HTTP_PREFIX = "/cloud/";
const MAX_LOCAL_BODY = 256 * 1024;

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

    private connectMesh(): void {
        this.opts.peers.setCloudExchange({
            offer: () => this.trustStore.peerOffer(),
            exchange: (id, keys) => this.trustStore.registerPeerIdentityKey(id, keys),
        });
        this.meshSync.start();
    }

    start(): void {
        if (this.started) return;
        this.started = true;
        if (this.trustStore.isLinked()) {
            this.relay.start();
            this.connectMesh();
        }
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
                    daemonToken: requiredString(body.daemonToken),
                    meshId: requiredString(body.meshId),
                    passkey: body.passkey as PinnedPasskeyInput,
                    assertion: body.assertion as WebAuthnAssertionPayload,
                });
                if (this.started) {
                    this.relay.reconnectNow();
                    this.meshSync.stop();
                    this.connectMesh();
                }
                sendJson(200, {
                    ok: true,
                    computerId: link.computerId,
                    meshId: link.meshId,
                    pinnedPasskeyCount: this.trustStore.getPinnedPasskeyIds().length,
                });
                return;
            }
            if (pathname === "/cloud/unlink" && method === "POST") {
                this.relay.stop();
                this.meshSync.stop();
                this.opts.peers.setCloudExchange(undefined);
                this.trustStore.unlinkLocal();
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
        const res = await fetch(target, {
            redirect: "manual",
            method: req.method,
            headers,
            body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
        });
        const outHeaders: Record<string, string> = {};
        res.headers.forEach((v, k) => {
            outHeaders[k] = v;
        });
        const buf = Buffer.from(await res.arrayBuffer());
        return {
            status: res.status,
            headers: outHeaders,
            bodyBase64: buf.length > 0 ? buf.toString("base64") : undefined,
        };
    }

    /**
     * A PaperCrane socket to this daemon for a client that signed in with a
     * passkey: its frames pass as they are, carrying this computer's own
     * credential in place of whatever the client put in them. The passkey
     * proved the owner, so the client never holds a token of this computer's.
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
        const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { "x-paperboard-token": token } });
        // what the client sent before the socket opened, in order
        const waiting: string[] = [];
        let ended = false;
        const end = (reason: string) => {
            if (ended) return;
            ended = true;
            waiting.length = 0;
            peer.closed(reason);
        };
        const withToken = (data: string): string => {
            let frame: unknown;
            try {
                frame = JSON.parse(data);
            } catch {
                // quiet: the daemon answers a frame it can't read itself
                return data;
            }
            if (!isRecord(frame) || !isRecord(frame.params)) return data;
            return JSON.stringify({ ...frame, params: { ...frame.params, token } });
        };
        ws.on("open", () => {
            for (const data of waiting.splice(0)) ws.send(data);
        });
        ws.on("message", (raw) => peer.send(raw.toString("utf8")));
        ws.on("close", (code, reason) => end(`${code}${reason.length ? ` ${reason.toString("utf8")}` : ""}`));
        ws.on("error", (err) => end(err.message));
        return {
            send: (data) => {
                if (ended) return;
                const framed = withToken(data);
                if (ws.readyState === WebSocket.OPEN) ws.send(framed);
                else waiting.push(framed);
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
        const { port, token } = this.opts.getLocalEndpoint();
        if (!port) {
            return Promise.resolve({
                error: { code: "UNAVAILABLE", message: "Local daemon WebSocket endpoint not ready" },
            });
        }
        return new Promise((resolve) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
                headers: token ? { "x-paperboard-token": token } : undefined,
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
            }, 30_000);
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

function requiredString(value: unknown): string {
    if (typeof value !== "string" || !value) throw new Error("Missing Cloud link field");
    return value;
}
