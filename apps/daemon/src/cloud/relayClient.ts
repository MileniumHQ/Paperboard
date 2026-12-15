// Daemon E2E Remote Access Relay Client.
//
// Maintains an authenticated outbound WebSocket to Paperboard Cloud's DeviceLink DO:
//   GET ${cloudOrigin}/v1/relay/daemon/${computerId}  (Authorization: Bearer ${daemonToken})
//
// Security invariant ("can't", not "won't"):
//   Cloud only forwards opaque RelayWireMessage frames. Every remote client must complete
//   a hybrid X25519 + ML-KEM-768 key exchange and authenticate directly to this daemon
//   with a WebAuthn assertion from a passkey pinned in CloudTrustStore (or a passkey-signed
//   McpSignedGrant). Unpinned passkeys, tampered assertions, wrong origins, expired or
//   out-of-scope MCP grants, and replayed frames are rejected locally by the daemon.

import { EventEmitter } from "events";
import * as crypto from "crypto";
import WebSocket from "ws";
import {
    base64UrlDecode,
    base64UrlEncode,
    CLOUD_E2E_ALG,
    computeHandshakeTranscriptHash,
    daemonRespondHybrid,
    deriveTunnelSessionKeys,
    E2ETunnelCipher,
    signDaemonHello,
    verifyWebAuthnAssertion,
    type McpSignedGrant,
    type RelayAuthResult,
    type RelayClientAuth,
    type RelayClientHello,
    type RelayDaemonHello,
    type RelayEncryptedFrame,
    type RelayWireMessage,
    type TunnelInnerMessage,
} from "@mileniumhq/paperapi/cloud";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import {
    filterMcpAnswer,
    McpGrantError,
    MCP_GRANT_INVALID,
    mcpRpcError,
    refuseMcpRequest,
    verifyMcpGrant,
} from "./mcpGrant";
import { passkeySite, type CloudLinkRecord, type CloudTrustStore } from "./trustStore";

const HANDSHAKE_TIMEOUT_MS = 30_000;
/** Open PaperCrane sockets one session may hold: the shell plus its panels. */
export const MAX_CRANES_PER_SESSION = 32;
/** Client sessions one relay connection serves at once. */
export const MAX_RELAY_SESSIONS = 64;

export interface TunnelRpcRequest {
    id: string;
    method: string;
    params?: unknown;
}

export interface TunnelRpcResponse {
    result?: unknown;
    error?: { code: string; message: string };
}

export interface TunnelHttpRequest {
    id: string;
    method: string;
    path: string;
    headers: Record<string, string>;
    bodyBase64?: string;
}

export interface TunnelHttpResponse {
    status: number;
    headers: Record<string, string>;
    bodyBase64?: string;
}

export interface TunnelMcpRequest {
    id: string;
    payload: unknown;
}

/** The client's end of a crane stream, as the daemon side writes to it. */
export interface CraneStreamPeer {
    /** a frame the daemon sent */
    send: (data: string) => void;
    /** the daemon's socket closed, and why */
    closed: (reason: string) => void;
}

/** The daemon's end of a crane stream: a PaperCrane socket to this computer. */
export interface CraneStream {
    send: (data: string) => void;
    close: () => void;
}

export interface RelayTunnelHandlers {
    onRpcRequest?: (req: TunnelRpcRequest) => Promise<TunnelRpcResponse>;
    /** opens a PaperCrane socket to this computer for a passkey session, at its first crane frame */
    onCraneStream?: (peer: CraneStreamPeer) => CraneStream;
    onHttpRequest?: (req: TunnelHttpRequest) => Promise<TunnelHttpResponse>;
    onMcpRequest?: (req: TunnelMcpRequest, grant: McpSignedGrant | null) => Promise<unknown>;
}

export interface DaemonRelaySessionOptions {
    trustStore: CloudTrustStore;
    handlers: RelayTunnelHandlers;
    send: (msg: RelayWireMessage) => void;
    close?: (reason?: string) => void;
    now?: () => number;
    /** how long a client has to finish the handshake (default 30s) */
    handshakeTimeoutMs?: number;
}

type SessionState = "awaiting_client_hello" | "awaiting_client_auth" | "authenticated" | "closed";

interface PendingHandshake {
    link: CloudLinkRecord;
    sharedSecret: Uint8Array;
    transcriptHash: Uint8Array<ArrayBuffer>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Per-client E2E handshake + encrypted frame state machine on the daemon side.
 * Independently testable without a network socket, and driven by CloudRelayClient over WS.
 */
export class DaemonRelaySession {
    private state: SessionState = "awaiting_client_hello";
    private pending: PendingHandshake | null = null;
    private cipher: E2ETunnelCipher | null = null;
    private authKind: "passkey" | "mcp_grant" | null = null;
    private mcpGrant: McpSignedGrant | null = null;
    private readonly now: () => number;
    // frames decrypt strictly in order, and go out in the order they were
    // numbered: the relay hands them over as they come, without waiting
    private inbound: Promise<unknown> = Promise.resolve();
    private outbound: Promise<unknown> = Promise.resolve();
    private readonly cranes = new Map<string, CraneStream>();
    private handshakeTimer: ReturnType<typeof setTimeout> | null;

    constructor(private readonly opts: DaemonRelaySessionOptions) {
        this.now = opts.now ?? (() => Date.now());
        // a client that never finishes signing in doesn't hold a session open
        this.handshakeTimer = setTimeout(() => {
            this.handshakeTimer = null;
            if (this.state !== "authenticated") this.failAuth("Handshake timed out");
        }, opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);
        unrefTimer(this.handshakeTimer);
    }

    private clearHandshakeTimer(): void {
        if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
    }

    getState(): SessionState {
        return this.state;
    }

    getAuthKind(): "passkey" | "mcp_grant" | null {
        return this.authKind;
    }

    getMcpGrant(): McpSignedGrant | null {
        return this.mcpGrant;
    }

    close(reason?: string): void {
        if (this.state === "closed") return;
        this.state = "closed";
        this.clearHandshakeTimer();
        this.pending = null;
        this.cipher = null;
        for (const crane of this.cranes.values()) {
            crane.close();
        }
        this.cranes.clear();
        this.opts.close?.(reason);
    }

    async sendEncrypted(message: TunnelInnerMessage): Promise<void> {
        if (this.state !== "authenticated" || !this.cipher) {
            throw new Error("Cannot send encrypted frame before authentication completes");
        }
        const cipher = this.cipher;
        const sent = this.outbound.then(async () => {
            const frame = await cipher.encryptJson(message);
            // a session closed meanwhile sends nothing more
            if (this.state !== "authenticated") return;
            const wire: RelayEncryptedFrame = {
                type: "e2e:frame",
                seq: frame.seq,
                ciphertext: frame.ciphertext,
            };
            this.opts.send(wire);
        });
        this.outbound = sent.catch(() => {
            // quiet: the caller of this send hears its failure
        });
        return sent;
    }

    async handleMessage(msg: RelayWireMessage): Promise<void> {
        if (msg.type === "relay:ping") {
            this.opts.send({ type: "relay:pong", ts: msg.ts });
            return;
        }
        if (msg.type === "relay:pong") {
            return;
        }
        if (this.state === "closed") {
            return;
        }

        switch (msg.type) {
            case "e2e:client_hello":
                await this.handleClientHello(msg);
                return;
            case "e2e:client_auth":
                await this.handleClientAuth(msg);
                return;
            case "e2e:frame":
                await this.handleEncryptedFrame(msg);
                return;
            default:
                return;
        }
    }

    private failAuth(error: string): void {
        const result: RelayAuthResult = { type: "e2e:auth_result", ok: false, error };
        this.opts.send(result);
        this.close(error);
    }

    private async handleClientHello(msg: RelayClientHello): Promise<void> {
        if (this.state !== "awaiting_client_hello") {
            this.failAuth("Unexpected client_hello");
            return;
        }
        if (msg.algorithm !== CLOUD_E2E_ALG) {
            this.failAuth(`Unsupported E2E algorithm: ${String(msg.algorithm)}`);
            return;
        }
        const link = this.opts.trustStore.getLink();
        const pinnedIds = this.opts.trustStore.getPinnedPasskeyIds();
        if (!link || pinnedIds.length === 0) {
            this.failAuth("Computer is not linked to Paperboard Cloud");
            return;
        }

        let clientX25519: Uint8Array<ArrayBuffer>;
        let clientMlKem: Uint8Array<ArrayBuffer>;
        try {
            clientX25519 = base64UrlDecode(msg.x25519PublicKey);
            clientMlKem = base64UrlDecode(msg.mlKemPublicKey);
            if (clientX25519.length !== 32 || clientMlKem.length !== 1184) {
                throw new Error("Invalid ephemeral public key length");
            }
        } catch (err) {
            this.failAuth(err instanceof Error ? err.message : "Invalid client_hello keys");
            return;
        }

        try {
            const daemonNonce = new Uint8Array(new ArrayBuffer(32));
            crypto.randomFillSync(daemonNonce);

            const hybrid = await daemonRespondHybrid(clientX25519, clientMlKem);
            const transcriptHash = await computeHandshakeTranscriptHash({
                computerId: link.computerId,
                daemonNonce,
                clientX25519PublicKey: clientX25519,
                clientMlKemPublicKey: clientMlKem,
                daemonX25519PublicKey: hybrid.daemonX25519PublicKeyRaw,
                mlKemCiphertext: hybrid.mlKemCiphertext,
            });
            const identity = await this.opts.trustStore.getIdentityKeyPair();
            const daemonSignature = await signDaemonHello(identity.privateKey, transcriptHash);

            if (this.getState() === "closed") return;
            this.pending = {
                link,
                sharedSecret: hybrid.sharedSecret,
                transcriptHash,
            };
            this.state = "awaiting_client_auth";

            const reply: RelayDaemonHello = {
                type: "e2e:daemon_hello",
                algorithm: CLOUD_E2E_ALG,
                computerId: link.computerId,
                daemonNonce: base64UrlEncode(daemonNonce),
                x25519PublicKey: base64UrlEncode(hybrid.daemonX25519PublicKeyRaw),
                mlKemCiphertext: base64UrlEncode(hybrid.mlKemCiphertext),
                daemonSignature,
                pinnedPasskeyIds: pinnedIds,
            };
            this.opts.send(reply);
        } catch (err) {
            this.failAuth(err instanceof Error ? err.message : "Handshake initialization failed");
        }
    }

    private async handleClientAuth(msg: RelayClientAuth): Promise<void> {
        if (this.state !== "awaiting_client_auth" || !this.pending) {
            this.failAuth("Unexpected client_auth");
            return;
        }
        const pending = this.pending;

        try {
            if (msg.authKind === "passkey") {
                if (!msg.assertion) {
                    this.failAuth("Missing WebAuthn assertion");
                    return;
                }
                const pinned = this.opts.trustStore.getPinnedPasskey(msg.assertion.id);
                if (!pinned) {
                    this.failAuth("Passkey is not pinned on this computer");
                    return;
                }
                const verified = await verifyWebAuthnAssertion({
                    payload: msg.assertion,
                    publicKeyCose: pinned.publicKeyCose,
                    expectedChallenge: base64UrlEncode(pending.transcriptHash),
                    ...passkeySite(pending.link.appOrigin),
                    previousSignCount: pinned.signCount,
                    requireUserVerification: true,
                });
                if (this.pending !== pending) return;
                this.opts.trustStore.recordPasskeySignCount(pinned.id, verified.signCount);
                this.authKind = "passkey";
                this.mcpGrant = null;
            } else if (msg.authKind === "mcp_grant") {
                const grant = await verifyMcpGrant(msg.mcpGrant, pending.link, this.opts.trustStore, this.now());
                if (this.pending !== pending) return;
                this.authKind = "mcp_grant";
                this.mcpGrant = grant;
            } else {
                this.failAuth(`Unsupported authKind: ${String(msg.authKind)}`);
                return;
            }

            const keys = await deriveTunnelSessionKeys(pending.sharedSecret, pending.transcriptHash);
            if (this.pending !== pending) return;
            this.cipher = new E2ETunnelCipher("daemon", keys);
            this.pending = null;
            this.state = "authenticated";
            this.clearHandshakeTimer();
            this.opts.send({ type: "e2e:auth_result", ok: true });
        } catch (err) {
            this.failAuth(err instanceof Error ? err.message : "Authentication failed");
        }
    }

    private async handleEncryptedFrame(msg: RelayEncryptedFrame): Promise<void> {
        if (this.state !== "authenticated" || !this.cipher) {
            this.close("Encrypted frame received before authentication");
            return;
        }
        const cipher = this.cipher;
        // a crane frame is handed on in the same step that decrypts it, so
        // the daemon's socket gets them in the order they were sent
        const decrypted = this.inbound.then(async () => {
            const inner = await cipher.decryptJson<TunnelInnerMessage>(msg.seq, msg.ciphertext);
            if (this.cipher !== cipher) return inner;
            if (inner.kind === "crane") this.forwardCrane(inner.data, inner.channel);
            else if (inner.kind === "crane_closed") this.endCrane(inner.channel);
            return inner;
        });
        this.inbound = decrypted.catch(() => {
            // quiet: the frame's own handler below closes the session with why
        });
        let inner: TunnelInnerMessage;
        try {
            inner = await decrypted;
        } catch (err) {
            this.close(err instanceof Error ? err.message : "Frame decryption failed");
            return;
        }
        if (this.cipher !== cipher || inner.kind === "crane" || inner.kind === "crane_closed") return;

        try {
            await this.dispatchInner(inner);
        } catch (err) {
            logger.error("[CloudRelay] failed to dispatch tunnel frame:", err);
        }
    }

    // the client let a socket go: the next frame on that channel opens a fresh one,
    // with nothing the old one subscribed to
    private endCrane(channel?: string): void {
        const key = channel ?? "";
        const stream = this.cranes.get(key);
        this.cranes.delete(key);
        stream?.close();
    }

    // a frame for this computer's daemon, multiplexed per channel (shell + each open panel iframe)
    private forwardCrane(data: string, channel?: string): void {
        const key = channel ?? "";
        const sayClosed = (reason: string) =>
            void this.sendEncrypted({ kind: "crane_closed", reason, ...(channel ? { channel } : {}) }).catch((err) => {
                logger.error("[CloudRelay] couldn't say the crane stream closed:", err);
            });
        if (this.authKind !== "passkey") return sayClosed("MCP grant sessions cannot reach the daemon");
        if (!this.opts.handlers.onCraneStream) return sayClosed("This computer doesn't carry PaperCrane over Cloud");
        let stream = this.cranes.get(key);
        if (!stream) {
            if (this.cranes.size >= MAX_CRANES_PER_SESSION) return sayClosed("Too many open sockets on this session");
            const opened = this.opts.handlers.onCraneStream({
                send: (out) => {
                    if (this.cranes.get(key) !== opened) return;
                    void this.sendEncrypted({ kind: "crane", data: out, ...(channel ? { channel } : {}) }).catch((err) => {
                        logger.error("[CloudRelay] couldn't send a crane frame:", err);
                    });
                },
                closed: (reason) => {
                    if (this.cranes.get(key) !== opened) return;
                    this.cranes.delete(key);
                    if (this.state === "authenticated") sayClosed(reason);
                },
            });
            this.cranes.set(key, opened);
            stream = opened;
        }
        stream.send(data);
    }

    private async dispatchInner(inner: TunnelInnerMessage): Promise<void> {
        if (inner.kind === "rpc_request") {
            if (this.authKind === "mcp_grant") {
                await this.sendEncrypted({
                    kind: "rpc_response",
                    id: inner.id,
                    error: { code: "FORBIDDEN", message: "MCP grant sessions cannot call daemon RPC" },
                });
                return;
            }
            if (!this.opts.handlers.onRpcRequest) {
                await this.sendEncrypted({
                    kind: "rpc_response",
                    id: inner.id,
                    error: { code: "UNSUPPORTED", message: "RPC handler not available" },
                });
                return;
            }
            try {
                const res = await this.opts.handlers.onRpcRequest({
                    id: inner.id,
                    method: inner.method,
                    params: inner.params,
                });
                await this.sendEncrypted({
                    kind: "rpc_response",
                    id: inner.id,
                    ...(res.error ? { error: res.error } : { result: res.result }),
                });
            } catch (err) {
                await this.sendEncrypted({
                    kind: "rpc_response",
                    id: inner.id,
                    error: {
                        code: "INTERNAL_ERROR",
                        message: err instanceof Error ? err.message : String(err),
                    },
                });
            }
            return;
        }

        if (inner.kind === "http_request") {
            if (this.authKind === "mcp_grant") {
                await this.sendEncrypted({
                    kind: "http_response",
                    id: inner.id,
                    status: 403,
                    headers: { "content-type": "application/json" },
                    bodyBase64: Buffer.from(JSON.stringify({ error: "Forbidden for MCP grant" })).toString("base64"),
                });
                return;
            }
            if (!this.opts.handlers.onHttpRequest) {
                await this.sendEncrypted({
                    kind: "http_response",
                    id: inner.id,
                    status: 501,
                    headers: { "content-type": "text/plain" },
                    bodyBase64: Buffer.from("HTTP tunnel handler not available").toString("base64"),
                });
                return;
            }
            try {
                const res = await this.opts.handlers.onHttpRequest({
                    id: inner.id,
                    method: inner.method,
                    path: inner.path,
                    headers: inner.headers,
                    bodyBase64: inner.bodyBase64,
                });
                await this.sendEncrypted({
                    kind: "http_response",
                    id: inner.id,
                    status: res.status,
                    headers: res.headers,
                    bodyBase64: res.bodyBase64,
                });
            } catch (err) {
                await this.sendEncrypted({
                    kind: "http_response",
                    id: inner.id,
                    status: 500,
                    headers: { "content-type": "text/plain" },
                    bodyBase64: Buffer.from(err instanceof Error ? err.message : String(err)).toString("base64"),
                });
            }
            return;
        }

        if (inner.kind === "mcp_request") {
            const payload = inner.payload;
            const grant = this.authKind === "mcp_grant" ? this.mcpGrant : null;
            const answer = (body: unknown) => this.sendEncrypted({ kind: "mcp_response", id: inner.id, payload: body });
            const refusal = grant && refuseMcpRequest(payload, grant, this.now());
            if (refusal) return answer(refusal);
            if (!this.opts.handlers.onMcpRequest) {
                return answer(mcpRpcError(payload, -32603, "MCP handler not available"));
            }
            let result: unknown;
            try {
                result = await this.opts.handlers.onMcpRequest({ id: inner.id, payload }, grant);
            } catch (err) {
                return answer(mcpRpcError(payload, -32603, err instanceof Error ? err.message : "MCP handler failed"));
            }
            await answer(grant ? filterMcpAnswer(payload, result, grant) : result);
        }
    }
}

export interface CloudRelayClientOptions {
    trustStore: CloudTrustStore;
    handlers: RelayTunnelHandlers;
    initialBackoffMs?: number;
    maxBackoffMs?: number;
    /** how often to ping Cloud; a ping unanswered by the next one drops the socket (default 25s) */
    heartbeatMs?: number;
    /** how long the relay socket has to open (default 15s) */
    connectTimeoutMs?: number;
    /** how long each client has to finish the E2E handshake (default 30s) */
    handshakeTimeoutMs?: number;
}

const DEFAULT_INITIAL_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;
const DEFAULT_HEARTBEAT_MS = 25_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

function toWebSocketUrl(cloudOrigin: string, computerId: string): string {
    const parsed = new URL(cloudOrigin);
    parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    parsed.pathname = `/v1/relay/daemon/${encodeURIComponent(computerId)}`;
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
}

/** A WebSocket message as text, whichever form ws handed it over in. */
export function relayFrameText(raw: WebSocket.RawData): string {
    if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
    if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
    return raw.toString("utf8");
}

/**
 * Outbound WebSocket client connecting the daemon to Paperboard Cloud's DeviceLink DO
 * with exponential backoff reconnect. Every client frame names its clientId, and
 * goes only to that client's session.
 */
export class CloudRelayClient extends EventEmitter {
    private ws: WebSocket | null = null;
    private readonly sessions = new Map<string, DaemonRelaySession>();
    private running = false;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private backoffMs: number;
    private readonly initialBackoffMs: number;
    private readonly maxBackoffMs: number;

    constructor(private readonly opts: CloudRelayClientOptions) {
        super();
        this.initialBackoffMs = opts.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
        this.maxBackoffMs = opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
        this.backoffMs = this.initialBackoffMs;
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        this.connect();
    }

    stop(): void {
        this.running = false;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.stopHeartbeat();
        this.closeSessions("Relay client stopped");
        const socket = this.ws;
        this.ws = null;
        if (socket) {
            try {
                socket.close(1000, "Daemon stopping");
            } catch {
                // quiet: socket may already be closing
            }
        }
    }

    isConnected(): boolean {
        return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
    }

    /** Reconnects immediately (e.g. after linking or token update). */
    reconnectNow(): void {
        this.stop();
        this.backoffMs = this.initialBackoffMs;
        this.start();
    }

    private closeSessions(reason: string): void {
        const sessions = [...this.sessions.values()];
        this.sessions.clear();
        for (const s of sessions) s.close(reason);
    }

    private stopHeartbeat(): void {
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
    }

    // a socket a network drop left half-open never closes on its own: one that
    // heard nothing since the last ping is dropped, and the close reconnects
    private startHeartbeat(ws: WebSocket): void {
        this.stopHeartbeat();
        let heard = true;
        const alive = () => {
            heard = true;
        };
        ws.on("pong", alive);
        ws.on("message", alive);
        this.heartbeatTimer = setInterval(() => {
            if (this.ws !== ws) return;
            if (!heard) {
                logger.warn("[CloudRelay] Cloud stopped answering; reconnecting");
                ws.terminate();
                return;
            }
            heard = false;
            ws.ping();
        }, this.opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
        unrefTimer(this.heartbeatTimer);
    }

    private send(ws: WebSocket, msg: unknown): void {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    }

    private connect(): void {
        if (!this.running) return;
        const link = this.opts.trustStore.getLink();
        if (!link || !this.opts.trustStore.isLinked()) {
            return;
        }

        const url = toWebSocketUrl(link.cloudOrigin, link.computerId);
        const ws = new WebSocket(url, {
            headers: {
                Authorization: `Bearer ${link.daemonToken}`,
            },
            handshakeTimeout: this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
        });
        this.ws = ws;

        ws.on("open", () => {
            if (this.ws !== ws) return;
            this.backoffMs = this.initialBackoffMs;
            this.startHeartbeat(ws);
            logger.info(`[CloudRelay] connected to ${link.cloudOrigin} as ${link.computerId}`);
            this.emit("connected");
        });

        ws.on("message", (raw: WebSocket.RawData) => {
            if (this.ws !== ws) return;
            let parsed: unknown;
            try {
                parsed = JSON.parse(relayFrameText(raw));
            } catch (err) {
                logger.warn("[CloudRelay] dropped a frame that isn't JSON:", err instanceof Error ? err.message : err);
                return;
            }
            if (isRecord(parsed)) this.route(ws, parsed);
        });

        ws.on("close", (code, reason) => {
            if (this.ws !== ws) return;
            this.ws = null;
            this.stopHeartbeat();
            this.closeSessions("Relay socket closed");
            logger.info(`[CloudRelay] disconnected (${code} ${reason.toString("utf8")})`);
            this.emit("disconnected", code);
            this.scheduleReconnect();
        });

        // Cloud refusing this computer's token means the account unlinked it;
        // any other refusal (an outage, a proxy in the way) is tried again
        ws.on("unexpected-response", (_req, res) => {
            if (this.ws !== ws) return;
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
                if (body.length < 4096) body += chunk;
            });
            let heard = false;
            const refused = () => {
                if (heard || this.ws !== ws) return;
                heard = true;
                logger.warn(`[CloudRelay] Cloud refused the connection (${res.statusCode})`);
                ws.terminate();
                if (res.statusCode === 401 && cloudError(body) === "invalid_daemon_token") this.emit("revoked");
            };
            res.on("end", refused);
            res.on("error", refused);
            res.on("close", refused);
        });

        ws.on("error", (err) => {
            if (this.ws !== ws) return;
            logger.warn("[CloudRelay] socket error:", err.message);
            if (this.listenerCount("error")) this.emit("error", err);
        });
    }

    private route(ws: WebSocket, frame: Record<string, unknown>): void {
        // Direct MCP request from DeviceLink DO: verify passkey-signed grant locally and enforce scopes.
        if (frame.kind === "mcp_request" && typeof frame.id === "string") {
            const id = frame.id;
            void this.handleDirectMcpRequest(ws, id, frame.grant, frame.payload).catch((err) => {
                logger.error("[CloudRelay] direct MCP request failed:", err);
                this.send(ws, {
                    kind: "mcp_response",
                    id,
                    payload: mcpRpcError(frame.payload, -32603, err instanceof Error ? err.message : String(err)),
                });
            });
            return;
        }

        if (typeof frame.type !== "string") return;
        const msg = frame as unknown as RelayWireMessage;
        if (msg.type === "relay:ping") {
            this.send(ws, { type: "relay:pong", ts: msg.ts, ...(typeof frame.clientId === "string" ? { clientId: frame.clientId } : {}) });
            return;
        }
        if (msg.type === "relay:pong") return;

        const clientId = typeof frame.clientId === "string" ? frame.clientId : "";
        if (!clientId) {
            logger.warn(`[CloudRelay] dropped a ${msg.type} frame that names no client`);
            return;
        }

        if (msg.type === "relay:client_left") {
            const left = this.sessions.get(clientId);
            this.sessions.delete(clientId);
            left?.close("Client disconnected from relay");
            return;
        }

        if (msg.type === "e2e:client_hello") {
            const replaced = this.sessions.get(clientId);
            if (replaced) {
                this.sessions.delete(clientId);
                replaced.close("Replaced by new client session");
            } else if (this.sessions.size >= MAX_RELAY_SESSIONS) {
                this.send(ws, { type: "e2e:auth_result", ok: false, error: "Too many open sessions", clientId });
                return;
            }
            const sess = new DaemonRelaySession({
                trustStore: this.opts.trustStore,
                handlers: this.opts.handlers,
                handshakeTimeoutMs: this.opts.handshakeTimeoutMs,
                send: (out) => this.send(ws, { ...out, clientId }),
                close: () => {
                    if (this.sessions.get(clientId) === sess) this.sessions.delete(clientId);
                },
            });
            this.sessions.set(clientId, sess);
            this.deliver(sess, msg);
            return;
        }

        const active = this.sessions.get(clientId);
        if (active) this.deliver(active, msg);
    }

    private deliver(session: DaemonRelaySession, msg: RelayWireMessage): void {
        void session.handleMessage(msg).catch((err) => {
            logger.error("[CloudRelay] session message handling failed:", err);
            session.close(err instanceof Error ? err.message : "Session failed");
        });
    }

    private async handleDirectMcpRequest(ws: WebSocket, id: string, rawGrant: unknown, payload: unknown): Promise<void> {
        const reply = (body: unknown) => this.send(ws, { kind: "mcp_response", id, payload: body });
        const link = this.opts.trustStore.getLink();
        if (!link) {
            reply(mcpRpcError(payload, MCP_GRANT_INVALID, "Computer is not linked to Paperboard Cloud"));
            return;
        }
        let grant: McpSignedGrant;
        try {
            grant = await verifyMcpGrant(rawGrant, link, this.opts.trustStore, Date.now());
        } catch (err) {
            if (!(err instanceof McpGrantError)) throw err;
            reply(mcpRpcError(payload, err.code, err.message));
            return;
        }
        if (this.ws !== ws) return;

        const refusal = refuseMcpRequest(payload, grant, Date.now());
        if (refusal) {
            reply(refusal);
            return;
        }
        if (!this.opts.handlers.onMcpRequest) {
            reply(mcpRpcError(payload, -32603, "MCP handler not available"));
            return;
        }
        const answer = await this.opts.handlers.onMcpRequest({ id, payload }, grant);
        reply(filterMcpAnswer(payload, answer, grant));
    }

    private scheduleReconnect(): void {
        if (!this.running || this.reconnectTimer) return;
        if (!this.opts.trustStore.isLinked()) return;
        const jitter = Math.floor(Math.random() * Math.min(500, this.backoffMs * 0.25));
        const delay = Math.min(this.maxBackoffMs, this.backoffMs) + jitter;
        this.backoffMs = Math.min(this.maxBackoffMs, this.backoffMs * 2);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
        }, delay);
        unrefTimer(this.reconnectTimer);
    }
}

/** the error code in a Cloud error answer, if it is one */
function cloudError(body: string): string | undefined {
    try {
        const parsed = JSON.parse(body) as { error?: unknown };
        return typeof parsed.error === "string" ? parsed.error : undefined;
    } catch {
        // quiet: not Cloud's answer, so not a refusal of this computer
        return undefined;
    }
}
