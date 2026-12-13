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
    sha256,
    signDaemonHello,
    verifyWebAuthnAssertion,
    type McpScope,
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
import type { CloudTrustStore } from "./trustStore";

const encoder = new TextEncoder();

export const MCP_TOOL_REQUIRED_SCOPE: Record<string, McpScope> = {
    search_blocks: "discover",
    block_choices: "discover",
    block_field: "read",
    read_block: "read",
    run_block: "run",
    run_dangerous_block: "run_dangerous",
};

/**
 * Computes the canonical WebAuthn challenge string for an McpSignedGrant.
 * Both the owner's consent flow (signing) and the daemon (verifying) compute this exact value.
 */
export async function computeMcpGrantChallenge(
    grant: Omit<McpSignedGrant, "webauthn">,
): Promise<string> {
    const canonical = JSON.stringify({
        version: grant.version,
        grantId: grant.grantId,
        accountId: grant.accountId,
        clientId: grant.clientId,
        clientName: grant.clientName,
        scopes: [...grant.scopes].sort(),
        computerIds: [...grant.computerIds].sort(),
        issuedAt: grant.issuedAt,
        expiresAt: grant.expiresAt,
        passkeyId: grant.passkeyId,
    });
    const digest = await sha256(encoder.encode(`paperboard-mcp-grant-v1:${canonical}`));
    return base64UrlEncode(digest);
}

/** Returns whether the given MCP tool name is permitted by the grant's scopes. */
export function isMcpToolAllowedByScopes(toolName: string, scopes: readonly McpScope[]): boolean {
    const required = MCP_TOOL_REQUIRED_SCOPE[toolName];
    if (!required) return false;
    return scopes.includes(required);
}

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
    expectedRpId?: string;
    expectedOrigins?: string[];
    now?: () => number;
}

type SessionState = "awaiting_client_hello" | "awaiting_client_auth" | "authenticated" | "closed";

interface PendingHandshake {
    computerId: string;
    accountId: string;
    cloudOrigin: string;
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

    constructor(private readonly opts: DaemonRelaySessionOptions) {
        this.now = opts.now ?? (() => Date.now());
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
                computerId: link.computerId,
                accountId: link.accountId,
                cloudOrigin: link.cloudOrigin,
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
        const originUrl = new URL(pending.cloudOrigin);
        const appOriginRaw = process.env.PAPERBOARD_CLOUD_APP_ORIGIN?.trim();
        const appOriginUrl = appOriginRaw ? new URL(appOriginRaw) : null;
        const expectedRpId = this.opts.expectedRpId ?? appOriginUrl?.hostname ?? originUrl.hostname;
        const expectedOrigins =
            this.opts.expectedOrigins ??
            (appOriginUrl && appOriginUrl.origin !== originUrl.origin
                ? [appOriginUrl.origin, originUrl.origin]
                : [originUrl.origin]);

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
                    expectedRpId,
                    expectedOrigins,
                    previousSignCount: pinned.signCount,
                    requireUserVerification: true,
                });
                if (this.pending !== pending) return;
                this.opts.trustStore.recordPasskeySignCount(pinned.id, verified.signCount);
                this.authKind = "passkey";
                this.mcpGrant = null;
            } else if (msg.authKind === "mcp_grant") {
                if (!msg.mcpGrant) {
                    this.failAuth("Missing MCP signed grant");
                    return;
                }
                const grant = msg.mcpGrant;
                if (grant.version !== 1) {
                    this.failAuth(`Unsupported MCP grant version: ${String(grant.version)}`);
                    return;
                }
                if (grant.accountId !== pending.accountId) {
                    this.failAuth("MCP grant account mismatch");
                    return;
                }
                if (!grant.computerIds.includes("*") && !grant.computerIds.includes(pending.computerId)) {
                    this.failAuth("MCP grant does not cover this computer");
                    return;
                }
                if (grant.expiresAt <= this.now()) {
                    this.failAuth("MCP grant has expired");
                    return;
                }
                if (!grant.webauthn || grant.webauthn.id !== grant.passkeyId) {
                    this.failAuth("MCP grant passkey mismatch");
                    return;
                }
                const pinned = this.opts.trustStore.getPinnedPasskey(grant.passkeyId);
                if (!pinned) {
                    this.failAuth("MCP grant passkey is not pinned on this computer");
                    return;
                }
                const expectedChallenge = await computeMcpGrantChallenge(grant);
                await verifyWebAuthnAssertion({
                    payload: grant.webauthn,
                    publicKeyCose: pinned.publicKeyCose,
                    expectedChallenge,
                    expectedRpId,
                    expectedOrigins,
                    requireUserVerification: true,
                });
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
            if (this.authKind === "mcp_grant" && this.mcpGrant) {
                const rpcId = isRecord(payload) && (typeof payload.id === "string" || typeof payload.id === "number")
                    ? payload.id
                    : null;
                if (this.mcpGrant.expiresAt <= this.now()) {
                    await this.sendEncrypted({
                        kind: "mcp_response",
                        id: inner.id,
                        payload: {
                            jsonrpc: "2.0",
                            id: rpcId,
                            error: { code: -32001, message: "MCP grant has expired" },
                        },
                    });
                    return;
                }
                if (isRecord(payload) && payload.method === "tools/call") {
                    const params = isRecord(payload.params) ? payload.params : {};
                    const toolName = typeof params.name === "string" ? params.name : "";
                    if (!isMcpToolAllowedByScopes(toolName, this.mcpGrant.scopes)) {
                        const needed = MCP_TOOL_REQUIRED_SCOPE[toolName] ?? "unknown";
                        await this.sendEncrypted({
                            kind: "mcp_response",
                            id: inner.id,
                            payload: {
                                jsonrpc: "2.0",
                                id: rpcId,
                                error: {
                                    code: -32003,
                                    message: `MCP grant does not permit tool "${toolName}" (requires scope "${needed}")`,
                                },
                            },
                        });
                        return;
                    }
                }
            }

            if (!this.opts.handlers.onMcpRequest) {
                await this.sendEncrypted({
                    kind: "mcp_response",
                    id: inner.id,
                    payload: {
                        jsonrpc: "2.0",
                        id: isRecord(payload) ? (payload.id ?? null) : null,
                        error: { code: -32603, message: "MCP handler not available" },
                    },
                });
                return;
            }

            let responsePayload = await this.opts.handlers.onMcpRequest(
                { id: inner.id, payload },
                this.mcpGrant,
            );

            // Filter tools/list results to only tools permitted by the MCP grant's scopes
            if (
                this.authKind === "mcp_grant" &&
                this.mcpGrant &&
                isRecord(payload) &&
                payload.method === "tools/list" &&
                isRecord(responsePayload) &&
                isRecord(responsePayload.result) &&
                Array.isArray(responsePayload.result.tools)
            ) {
                const scopes = this.mcpGrant.scopes;
                responsePayload = {
                    ...responsePayload,
                    result: {
                        ...responsePayload.result,
                        tools: responsePayload.result.tools.filter(
                            (tool) =>
                                isRecord(tool) &&
                                typeof tool.name === "string" &&
                                isMcpToolAllowedByScopes(tool.name, scopes),
                        ),
                    },
                };
            }

            await this.sendEncrypted({
                kind: "mcp_response",
                id: inner.id,
                payload: responsePayload,
            });
        }
    }
}

export interface CloudRelayClientOptions {
    trustStore: CloudTrustStore;
    handlers: RelayTunnelHandlers;
    expectedRpId?: string;
    expectedOrigins?: string[];
    initialBackoffMs?: number;
    maxBackoffMs?: number;
}

const DEFAULT_INITIAL_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;

function toWebSocketUrl(cloudOrigin: string, computerId: string): string {
    const parsed = new URL(cloudOrigin);
    parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    parsed.pathname = `/v1/relay/daemon/${encodeURIComponent(computerId)}`;
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
}

/**
 * Outbound WebSocket client connecting the daemon to Paperboard Cloud's DeviceLink DO
 * with exponential backoff reconnect.
 */
export class CloudRelayClient extends EventEmitter {
    private ws: WebSocket | null = null;
    private readonly sessions = new Map<string, DaemonRelaySession>();
    private running = false;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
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
        for (const s of this.sessions.values()) {
            s.close("Relay client stopped");
        }
        this.sessions.clear();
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
        });
        this.ws = ws;

        ws.on("open", () => {
            if (this.ws !== ws) return;
            this.backoffMs = this.initialBackoffMs;
            logger.info(`[CloudRelay] connected to ${link.cloudOrigin} as ${link.computerId}`);
            this.emit("connected");
        });

        ws.on("message", (raw: WebSocket.RawData) => {
            if (this.ws !== ws) return;
            let parsed: unknown;
            try {
                const text = typeof raw === "string" ? raw : Buffer.from(raw as Buffer).toString("utf8");
                parsed = JSON.parse(text);
            } catch {
                // quiet: ignore malformed relay frames
                return;
            }
            if (!isRecord(parsed)) return;

            // Direct MCP request from DeviceLink DO: verify passkey-signed grant locally and enforce scopes.
            if (parsed.kind === "mcp_request" && typeof parsed.id === "string") {
                void this.handleDirectMcpRequest(ws, parsed.id, parsed.grant as McpSignedGrant | undefined, parsed.payload);
                return;
            }

            if (typeof parsed.type !== "string") return;
            const msg = parsed as unknown as RelayWireMessage;
            const clientId = typeof parsed.clientId === "string" && parsed.clientId ? parsed.clientId : "__default__";

            if (msg.type === "relay:client_left") {
                const left = this.sessions.get(msg.clientId);
                if (left) {
                    this.sessions.delete(msg.clientId);
                    left.close("Client disconnected from relay");
                }
                return;
            }

            if (msg.type === "e2e:client_hello") {
                const helloClientId = msg.clientId || clientId;
                this.sessions.get(helloClientId)?.close("Replaced by new client session");
                const sess = new DaemonRelaySession({
                    trustStore: this.opts.trustStore,
                    handlers: this.opts.handlers,
                    expectedRpId: this.opts.expectedRpId,
                    expectedOrigins: this.opts.expectedOrigins,
                    send: (out) => {
                        if (ws.readyState === WebSocket.OPEN) {
                            ws.send(JSON.stringify({ ...out, clientId: helloClientId }));
                        }
                    },
                    close: () => {
                        if (this.sessions.get(helloClientId) === sess) {
                            this.sessions.delete(helloClientId);
                        }
                    },
                });
                this.sessions.set(helloClientId, sess);
                void sess.handleMessage(msg).catch((err) => {
                    logger.error("[CloudRelay] session message handling failed:", err);
                });
                return;
            }

            const active =
                this.sessions.get(clientId) ??
                (this.sessions.size === 1 ? this.sessions.values().next().value : undefined);
            if (active) {
                void active.handleMessage(msg).catch((err) => {
                    logger.error("[CloudRelay] session message handling failed:", err);
                });
            } else if (msg.type === "relay:ping") {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: "relay:pong", ts: msg.ts }));
                }
            }
        });

        ws.on("close", (code, reason) => {
            if (this.ws !== ws) return;
            this.ws = null;
            for (const s of this.sessions.values()) {
                s.close("Relay socket closed");
            }
            this.sessions.clear();
            logger.info(`[CloudRelay] disconnected (${code} ${reason.toString("utf8")})`);
            this.emit("disconnected", code);
            this.scheduleReconnect();
        });

        ws.on("error", (err) => {
            if (this.ws !== ws) return;
            logger.warn("[CloudRelay] socket error:", err.message);
            if (this.listenerCount("error")) this.emit("error", err);
        });
    }

    private async handleDirectMcpRequest(
        ws: WebSocket,
        id: string,
        grant: McpSignedGrant | undefined,
        payload: unknown,
    ): Promise<void> {
        const reply = (body: unknown) => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ kind: "mcp_response", id, payload: body }));
            }
        };
        const rpcId = isRecord(payload) ? (payload.id ?? null) : null;
        const rpcError = (code: number, message: string) => ({
            jsonrpc: "2.0",
            id: rpcId,
            error: { code, message },
        });

        const link = this.opts.trustStore.getLink();
        if (!link || !grant || grant.version !== 1 || !grant.webauthn) {
            reply(rpcError(-32001, "Missing or invalid MCP signed grant"));
            return;
        }
        if (
            grant.accountId !== link.accountId ||
            (!grant.computerIds.includes("*") && !grant.computerIds.includes(link.computerId))
        ) {
            reply(rpcError(-32003, "MCP grant is not valid for this computer"));
            return;
        }
        if (grant.expiresAt <= Date.now()) {
            reply(rpcError(-32001, "MCP grant has expired"));
            return;
        }
        const pinned = this.opts.trustStore.getPinnedPasskey(grant.passkeyId);
        if (!pinned) {
            reply(rpcError(-32001, "MCP grant passkey is not pinned on this computer"));
            return;
        }

        const originUrl = new URL(link.cloudOrigin);
        const appOriginRaw = process.env.PAPERBOARD_CLOUD_APP_ORIGIN?.trim();
        const appOriginUrl = appOriginRaw ? new URL(appOriginRaw) : null;
        const expectedRpId = this.opts.expectedRpId ?? appOriginUrl?.hostname ?? originUrl.hostname;
        const expectedOrigins =
            this.opts.expectedOrigins ??
            (appOriginUrl && appOriginUrl.origin !== originUrl.origin
                ? [appOriginUrl.origin, originUrl.origin]
                : [originUrl.origin]);

        try {
            const challenge = await computeMcpGrantChallenge(grant);
            await verifyWebAuthnAssertion({
                payload: grant.webauthn,
                publicKeyCose: pinned.publicKeyCose,
                expectedChallenge: challenge,
                expectedRpId,
                expectedOrigins,
                requireUserVerification: true,
            });
        } catch (err) {
            reply(rpcError(-32001, err instanceof Error ? err.message : "MCP grant signature invalid"));
            return;
        }

        if (this.ws !== ws) return;
        // Enforce per-tool scopes locally on the computer.
        const scopes = grant.scopes;
        if (isRecord(payload) && payload.method === "tools/call" && isRecord(payload.params)) {
            const toolName = typeof payload.params.name === "string" ? payload.params.name : "";
            if (!isMcpToolAllowedByScopes(toolName, scopes)) {
                reply(rpcError(-32003, `MCP grant does not permit tool "${toolName}"`));
                return;
            }
        }

        if (!this.opts.handlers.onMcpRequest) {
            reply(rpcError(-32603, "MCP handler not available"));
            return;
        }

        try {
            let responsePayload = await this.opts.handlers.onMcpRequest({ id, payload }, grant);
            if (
                isRecord(payload) &&
                payload.method === "tools/list" &&
                isRecord(responsePayload) &&
                isRecord(responsePayload.result) &&
                Array.isArray(responsePayload.result.tools)
            ) {
                responsePayload = {
                    ...responsePayload,
                    result: {
                        ...responsePayload.result,
                        tools: responsePayload.result.tools.filter(
                            (tool) =>
                                isRecord(tool) &&
                                typeof tool.name === "string" &&
                                isMcpToolAllowedByScopes(tool.name, scopes),
                        ),
                    },
                };
            }
            reply(responsePayload);
        } catch (err) {
            reply(rpcError(-32603, err instanceof Error ? err.message : "MCP handler failed"));
        }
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
