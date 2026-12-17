// Daemon E2E Remote Access Relay Client.
//
// Maintains an authenticated outbound WebSocket to Paperboard Cloud's DeviceLink DO:
//   GET ${cloudOrigin}/v1/relay/daemon/${computerId}  (Authorization: Bearer ${daemonToken})
//
// Security invariant ("can't", not "won't"):
//   - Every hybrid ML-KEM-768 + X25519 handshake, passkey touch check, key
//     derivation, sequence check, and encrypted ready check happens inside the
//     signing door's Session object (`@mileniumhq/paperapi/cloud/trust`).
//   - Sessions are fenced by the link's revision; any trust change (unlink, a
//     passkey added or removed, a computer removed) closes them immediately.
//   - No Cloud error (401, 4401, disconnect) ever changes local trust.
//   - Wire framing with DeviceLink DO: top-level JSON object carrying `clientId`
//     alongside the `session:*` fields; `clientId` is stripped before passing
//     messages into the door's strict codecs and re-attached on outbound sends.

import { EventEmitter } from "events";
import WebSocket from "ws";
import type { TunnelInnerMessage } from "@mileniumhq/paperapi/cloud";
import {
    CloudContractError,
    decode,
    object,
    oneOf,
    optional,
    parseJson,
    PendingDaemonSession,
    relayPasses,
    respondToSession,
    Session,
    SESSION_IDLE_MS,
    SESSION_MAX_FRAME_BYTES,
    type SessionDaemonHello,
    type SessionWire,
    text,
    type Untrusted,
    untrusted,
    type VerifiedMcpGrant,
} from "@mileniumhq/paperapi/cloud/trust";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { BlocksMcp, McpSession } from "../mcp/server";
import { McpGrantDispatcher } from "./mcpGrant";
import type { CloudTrustStore } from "./trustStore";

const HANDSHAKE_TIMEOUT_MS = 30_000;
/** Open PaperCrane sockets one session may hold: the shell plus its panels. */
export const MAX_CRANES_PER_SESSION = 32;
/** Client sessions one relay connection serves at once. */
export const MAX_RELAY_SESSIONS = 64;
/** Partial handshakes allowed concurrently across one relay connection. */
export const MAX_PENDING_HANDSHAKES = 16;
/** Concurrent ML-KEM-768 + X25519 handshakes allowed at once. */
export const MAX_CONCURRENT_KEM = 4;
/** Largest raw wire frame accepted from the relay socket before JSON parsing. */
export const MAX_RELAY_WIRE_BYTES = 2 * 1024 * 1024;
/** Frames buffered while session authentication is in flight. */
export const MAX_QUEUED_FRAMES = 64;
/** Inbound encrypted frames allowed in flight per session. */
export const MAX_IN_FLIGHT_FRAMES = 64;
/** Maximum lifetime of a single remote session (12 hours). */
export const MAX_SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000;
/** Authenticated heartbeat cadence inside an active session. */
export const DEFAULT_SESSION_HEARTBEAT_MS = Math.floor(SESSION_IDLE_MS / 3);
const MAX_CLIENT_ID_LENGTH = 128;

export type RelaySessionOutbound =
    | SessionDaemonHello
    | SessionWire
    | { type: "session:refused"; code: string };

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
    /** opens a PaperCrane channel to this computer for a passkey session, at its first crane frame */
    onCraneStream?: (peer: CraneStreamPeer) => CraneStream;
    onHttpRequest?: (req: TunnelHttpRequest) => Promise<TunnelHttpResponse>;
    /** optional custom MCP request handler; receives the door-verified grant proof */
    onMcpRequest?: (req: TunnelMcpRequest, grant: VerifiedMcpGrant, session: McpSession | null) => Promise<unknown>;
}

export interface DaemonRelaySessionOptions {
    trustStore: CloudTrustStore;
    handlers: RelayTunnelHandlers;
    send: (msg: RelaySessionOutbound) => void;
    close?: (reason?: string) => void;
    now?: () => number;
    /** how long a client has to finish the handshake and send encrypted ready (default 30s) */
    handshakeTimeoutMs?: number;
    /** authenticated heartbeat cadence (default SESSION_IDLE_MS / 3) */
    sessionHeartbeatMs?: number;
    /** maximum lifetime of one session (default 12h) */
    maxLifetimeMs?: number;
    /** max frames buffered while auth is in flight */
    maxQueuedFrames?: number;
    /** optional hook to gate concurrent KEM work (used by CloudRelayClient) */
    acquireKem?: () => (() => void) | null;
    /** a browser pass issued before this doesn't open a session (CloudRelayClient's `relay:passes`) */
    passesNotBefore?: () => number;
}

export type SessionState =
    | "awaiting_hello"
    | "handshaking"
    | "awaiting_auth"
    | "authenticating"
    | "awaiting_ready"
    | "ready"
    | "closed";

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

const innerChannel = optional(text(128));
const innerCrane = object({ kind: oneOf("crane"), data: text(SESSION_MAX_FRAME_BYTES), channel: innerChannel });
const innerCraneClosed = object({ kind: oneOf("crane_closed"), reason: text(2048, 0), channel: innerChannel });
const innerRpcRequest = object({
    kind: oneOf("rpc_request"),
    id: text(128),
    method: text(128),
    params: optional((v: unknown) => v),
});
const innerHttpHeaders = (value: unknown, path: string): Record<string, string> => {
    if (!isRecord(value)) throw new CloudContractError("malformed", path, "headers must be an object");
    const entries = Object.entries(value);
    if (entries.length > 64) throw new CloudContractError("too_large", path, "too many headers");
    const out: Record<string, string> = {};
    for (const [k, v] of entries) {
        if (k.length === 0 || k.length > 128 || typeof v !== "string" || v.length > 4096) {
            throw new CloudContractError("malformed", `${path}.${k}`, "invalid header");
        }
        out[k] = v;
    }
    return out;
};
const innerHttpRequest = object({
    kind: oneOf("http_request"),
    id: text(128),
    method: text(16),
    path: text(4096),
    headers: innerHttpHeaders,
    bodyBase64: optional(text(SESSION_MAX_FRAME_BYTES, 0)),
});

function decodeInnerMessage(body: unknown): TunnelInnerMessage | null {
    if (!isRecord(body) || typeof body.kind !== "string") return null;
    try {
        switch (body.kind) {
            case "crane":
                return decode(innerCrane, untrusted(body), "inner");
            case "crane_closed":
                return decode(innerCraneClosed, untrusted(body), "inner");
            case "rpc_request":
                return decode(innerRpcRequest, untrusted(body), "inner");
            case "http_request":
                return decode(innerHttpRequest, untrusted(body), "inner");
            default:
                return null;
        }
    } catch {
        // quiet: malformed inner message is dropped without throwing out of receive
        return null;
    }
}

/**
 * Per-client E2E handshake + encrypted frame state machine on the daemon side.
 * All cryptography and sequence/ready enforcement lives inside the signing
 * door's `Session` object. Independently testable without a network socket.
 */
export class DaemonRelaySession {
    private state: SessionState = "awaiting_hello";
    private pending: PendingDaemonSession | null = null;
    private session: Session | null = null;
    /** the link revision the handshake began under: a change ends the session */
    private boundRevision: string | null = null;
    private boundLinkId: string | null = null;
    private readonly now: () => number;
    private readonly maxQueuedFrames: number;
    private readonly queuedFrames: Untrusted[] = [];
    private inFlightFrames = 0;
    private readonly cranes = new Map<string, CraneStream>();
    private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly offTrustChange: () => void;
    /** when the client's hello came */
    readonly startedAt: number;

    constructor(private readonly opts: DaemonRelaySessionOptions) {
        this.now = opts.now ?? (() => Date.now());
        this.startedAt = this.now();
        this.maxQueuedFrames = opts.maxQueuedFrames ?? MAX_QUEUED_FRAMES;

        this.handshakeTimer = setTimeout(() => {
            this.handshakeTimer = null;
            if (this.state !== "ready" && this.state !== "closed") {
                this.refuse("handshake_timeout", "Handshake timed out");
            }
        }, opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);
        unrefTimer(this.handshakeTimer);

        this.offTrustChange = opts.trustStore.onChange(() => {
            this.checkTrustBinding();
        });
    }

    getState(): SessionState {
        return this.state;
    }

    getLinkId(): string | null {
        return this.boundLinkId;
    }

    isPendingHandshake(): boolean {
        return this.state !== "ready" && this.state !== "closed";
    }

    private clearTimers(): void {
        if (this.handshakeTimer) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
        }
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
        if (this.lifetimeTimer) {
            clearTimeout(this.lifetimeTimer);
            this.lifetimeTimer = null;
        }
    }

    private checkTrustBinding(): void {
        if (this.state === "closed") return;
        if (!this.opts.trustStore.isLinked()) {
            this.close("Computer unlinked");
            return;
        }
        if (this.boundRevision !== null && this.opts.trustStore.revision() !== this.boundRevision) {
            this.close("Trust state changed");
        }
    }

    close(reason?: string): void {
        if (this.state === "closed") return;
        this.state = "closed";
        this.offTrustChange();
        this.clearTimers();
        this.pending = null;
        this.queuedFrames.length = 0;
        const active = this.session;
        this.session = null;
        active?.close();
        for (const crane of this.cranes.values()) {
            crane.close();
        }
        this.cranes.clear();
        this.opts.close?.(reason);
    }

    /** the owner ended every browser's access: the browser hears why, and the session closes */
    endAccess(): void {
        this.refuse("access_ended", "Browser access was ended");
    }

    private refuse(code: string, reason: string): void {
        if (this.state === "closed") return;
        try {
            this.opts.send({ type: "session:refused", code });
        } catch {
            // quiet: best-effort refusal hint before closing
        }
        this.close(reason);
    }

    /** Sends an encrypted application message once both readies have completed. */
    async sendEncrypted(message: TunnelInnerMessage): Promise<void> {
        if (this.state !== "ready" || !this.session || !this.session.ready) {
            throw new Error("Cannot send encrypted frame before session is ready");
        }
        await this.session.send(message);
    }

    /**
     * Handles one wire message (already stripped of top-level `clientId`) as
     * `Untrusted`. Never throws out of listeners; invalid traffic closes the
     * session cleanly.
     */
    async handleMessage(raw: Untrusted): Promise<void> {
        if (this.state === "closed") return;
        const peek = raw as unknown;
        if (!isRecord(peek) || typeof peek.type !== "string") {
            this.close("Malformed session message");
            return;
        }

        switch (peek.type) {
            case "session:hello":
                await this.handleHello(raw);
                return;
            case "session:auth":
                await this.handleAuth(raw);
                return;
            case "session:frame":
                await this.handleFrame(raw);
                return;
            case "session:refused":
                this.close("Peer refused session");
                return;
            default:
                this.close(`Unexpected message type: ${peek.type}`);
                return;
        }
    }

    private async handleHello(raw: Untrusted): Promise<void> {
        if (this.state !== "awaiting_hello") {
            this.refuse("unexpected_message", "Unexpected session:hello");
            return;
        }

        const releaseKem = this.opts.acquireKem ? this.opts.acquireKem() : () => undefined;
        if (!releaseKem) {
            this.refuse("busy", "Too many concurrent handshakes");
            return;
        }

        this.state = "handshaking";
        try {
            const link = await this.opts.trustStore.link();
            const trust = this.opts.trustStore.trust();
            if (!link || !trust) {
                this.refuse("not_linked", "Computer is not linked to Paperboard Cloud");
                return;
            }
            const identity = await this.opts.trustStore.getIdentityKeyPair();
            if (this.getState() === "closed") return;

            this.boundRevision = link.revision;
            this.boundLinkId = link.linkId;

            const { daemonHello, pending } = await respondToSession({
                hello: raw,
                computerId: link.computerId,
                identityKey: identity.privateKey,
                daemonKey: identity.publicKeyBase64Url,
                members: this.opts.trustStore.members(),
                trust,
            });
            if (this.getState() === "closed") return;

            // Verify trust didn't change while KEM ran
            if (this.opts.trustStore.revision() !== this.boundRevision) {
                this.refuse("link_changed", "Trust state changed during handshake");
                return;
            }

            this.pending = pending;
            this.state = "awaiting_auth";
            this.opts.send(daemonHello);
        } catch (err) {
            const code = err instanceof CloudContractError ? err.code : "handshake_failed";
            this.refuse(code, err instanceof Error ? err.message : "Handshake failed");
        } finally {
            releaseKem();
        }
    }

    private async handleAuth(raw: Untrusted): Promise<void> {
        if (this.state !== "awaiting_auth" || !this.pending) {
            this.refuse("unexpected_message", "Unexpected session:auth");
            return;
        }
        const pending = this.pending;
        this.pending = null;
        this.state = "authenticating";

        try {
            const trust = this.opts.trustStore.trust();
            if (!trust || this.opts.trustStore.revision() !== this.boundRevision) {
                this.refuse("link_changed", "Trust state changed before authentication");
                return;
            }
            const identity = await this.opts.trustStore.getIdentityKeyPair();

            const { session } = await pending.authenticate({
                auth: raw,
                trust,
                issuerKey: (computerId) => this.opts.trustStore.identityKeyOf(computerId),
                passesNotBefore: this.opts.passesNotBefore?.() ?? 0,
                computerId: this.opts.trustStore.computerId(),
                identityKey: identity.privateKey,
                dispatch: (body) => this.onDecryptedBody(body),
                transmit: (wire) => {
                    if (this.state !== "closed") this.opts.send(wire);
                },
                now: this.now(),
            });

            if (this.getState() === "closed") {
                session.close();
                return;
            }

            // Re-verify trust binding after async WebAuthn verification
            if (this.opts.trustStore.revision() !== this.boundRevision) {
                session.close();
                this.refuse("link_changed", "Trust state changed during authentication");
                return;
            }

            this.session = session;
            this.state = "awaiting_ready";

            // Drain any frames that arrived right after session:auth while it verified
            const buffered = this.queuedFrames.splice(0);
            for (const frame of buffered) {
                if (this.getState() === "closed") break;
                await this.deliverFrame(frame);
            }
        } catch (err) {
            const code = err instanceof CloudContractError ? err.code : "auth_failed";
            this.refuse(code, err instanceof Error ? err.message : "Authentication failed");
        }
    }

    private async handleFrame(raw: Untrusted): Promise<void> {
        if (this.state === "authenticating") {
            if (this.queuedFrames.length >= this.maxQueuedFrames) {
                this.close("Too many queued frames during authentication");
                return;
            }
            this.queuedFrames.push(raw);
            return;
        }
        if ((this.state !== "awaiting_ready" && this.state !== "ready") || !this.session) {
            this.close("Encrypted frame received before authentication");
            return;
        }
        await this.deliverFrame(raw);
    }

    private async deliverFrame(raw: Untrusted): Promise<void> {
        const session = this.session;
        if (!session || this.state === "closed") return;
        if (this.inFlightFrames >= MAX_IN_FLIGHT_FRAMES) {
            this.close("Too many in-flight frames");
            return;
        }
        this.inFlightFrames++;
        try {
            await session.receive(raw, this.now());
            if (this.session !== session || this.getState() === "closed") return;
            if (this.state === "awaiting_ready" && session.ready) {
                this.markReady();
            }
        } catch (err) {
            this.close(err instanceof Error ? err.message : "Frame decryption failed");
        } finally {
            this.inFlightFrames--;
        }
    }

    private markReady(): void {
        this.state = "ready";
        if (this.handshakeTimer) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
        }
        const heartbeatMs = this.opts.sessionHeartbeatMs ?? DEFAULT_SESSION_HEARTBEAT_MS;
        this.heartbeatTimer = setInterval(() => {
            if (this.state !== "ready" || !this.session) return;
            const now = this.now();
            if (this.session.idle(now)) {
                this.close("Session idle timeout");
                return;
            }
            void this.session.heartbeat(now).catch(() => {
                // quiet: heartbeat failure closes the session
                this.close("Heartbeat send failed");
            });
        }, heartbeatMs);
        unrefTimer(this.heartbeatTimer);

        this.lifetimeTimer = setTimeout(() => {
            this.lifetimeTimer = null;
            this.close("Session lifetime reached");
        }, this.opts.maxLifetimeMs ?? MAX_SESSION_LIFETIME_MS);
        unrefTimer(this.lifetimeTimer);
    }

    private onDecryptedBody(body: unknown): void {
        if (this.state !== "ready") return;
        const inner = decodeInnerMessage(body);
        if (!inner) {
            logger.warn("[CloudRelay] dropped malformed inner tunnel message");
            return;
        }
        if (inner.kind === "crane") {
            this.forwardCrane(inner.data, inner.channel);
            return;
        }
        if (inner.kind === "crane_closed") {
            this.endCrane(inner.channel);
            return;
        }
        void this.dispatchInner(inner).catch((err) => {
            logger.error("[CloudRelay] failed to dispatch tunnel message:", err);
        });
    }

    private endCrane(channel?: string): void {
        const key = channel ?? "";
        const stream = this.cranes.get(key);
        this.cranes.delete(key);
        stream?.close();
    }

    private forwardCrane(data: string, channel?: string): void {
        const key = channel ?? "";
        const sayClosed = (reason: string) =>
            void this.sendEncrypted({ kind: "crane_closed", reason, ...(channel ? { channel } : {}) }).catch((err) => {
                logger.error("[CloudRelay] couldn't say the crane stream closed:", err);
            });
        if (!this.opts.handlers.onCraneStream) return sayClosed("This computer doesn't carry PaperCrane over Cloud");
        let stream = this.cranes.get(key);
        if (!stream) {
            if (this.cranes.size >= MAX_CRANES_PER_SESSION) return sayClosed("Too many open sockets on this session");
            const opened = this.opts.handlers.onCraneStream({
                send: (out) => {
                    if (this.cranes.get(key) !== opened || this.state !== "ready") return;
                    void this.sendEncrypted({ kind: "crane", data: out, ...(channel ? { channel } : {}) }).catch((err) => {
                        logger.error("[CloudRelay] couldn't send a crane frame:", err);
                    });
                },
                closed: (reason) => {
                    if (this.cranes.get(key) !== opened) return;
                    this.cranes.delete(key);
                    if (this.state === "ready") sayClosed(reason);
                },
            });
            this.cranes.set(key, opened);
            stream = opened;
        }
        stream.send(data);
    }

    private async dispatchInner(inner: TunnelInnerMessage): Promise<void> {
        if (this.state !== "ready") return;
        if (inner.kind === "rpc_request") {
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
                if (this.state !== "ready") return;
                await this.sendEncrypted({
                    kind: "rpc_response",
                    id: inner.id,
                    ...(res.error ? { error: res.error } : { result: res.result }),
                });
            } catch (err) {
                if (this.state !== "ready") return;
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
                if (this.state !== "ready") return;
                await this.sendEncrypted({
                    kind: "http_response",
                    id: inner.id,
                    status: res.status,
                    headers: res.headers,
                    bodyBase64: res.bodyBase64,
                });
            } catch (err) {
                if (this.state !== "ready") return;
                await this.sendEncrypted({
                    kind: "http_response",
                    id: inner.id,
                    status: 500,
                    headers: { "content-type": "text/plain" },
                    bodyBase64: Buffer.from(err instanceof Error ? err.message : String(err)).toString("base64"),
                });
            }
        }
    }
}

export interface CloudRelayClientOptions {
    trustStore: CloudTrustStore;
    handlers: RelayTunnelHandlers;
    /** Local BlocksMcp server for per-grant isolated Cloud MCP sessions. */
    mcp?: BlocksMcp;
    now?: () => number;
    initialBackoffMs?: number;
    maxBackoffMs?: number;
    /** how often to ping Cloud; a ping unanswered by the next one drops the socket (default 25s) */
    heartbeatMs?: number;
    /** how long the relay socket has to open (default 15s) */
    connectTimeoutMs?: number;
    /** how long each client has to finish the E2E handshake and ready (default 30s) */
    handshakeTimeoutMs?: number;
    /** authenticated heartbeat cadence inside each E2E session */
    sessionHeartbeatMs?: number;
    /** max lifetime per E2E session */
    maxSessionLifetimeMs?: number;
    /** max concurrent pending handshakes (default 16) */
    maxPendingHandshakes?: number;
    /** max concurrent KEM encapsulations (default 4) */
    maxConcurrentKem?: number;
    /** max raw wire bytes per relay frame (default 2 MB) */
    maxWireBytes?: number;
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

/** Byte length of a WebSocket RawData payload without decoding to UTF-8 first. */
export function relayFrameByteLength(raw: WebSocket.RawData): number {
    if (Array.isArray(raw)) return raw.reduce((sum, buf) => sum + buf.byteLength, 0);
    if (raw instanceof ArrayBuffer) return raw.byteLength;
    return raw.byteLength;
}

/** A WebSocket message as text, whichever form ws handed it over in. */
export function relayFrameText(raw: WebSocket.RawData): string {
    if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
    if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
    return raw.toString("utf8");
}

/**
 * Outbound WebSocket client connecting the daemon to Paperboard Cloud's DeviceLink DO
 * with exponential backoff reconnect. Every client frame carries top-level `clientId`,
 * which is stripped before entering the door's codecs and re-attached on outbound sends.
 * Sessions and sockets are fenced by `linkId`; no Cloud error ever alters local trust.
 */
export class CloudRelayClient extends EventEmitter {
    private ws: WebSocket | null = null;
    private activeLinkId: string | null = null;
    /** the link revision the socket was opened under */
    private activeRevision: string | null = null;
    private readonly sessions = new Map<string, DaemonRelaySession>();
    /**
     * Browser passes issued before this don't count: the owner, or whoever
     * runs Cloud, ended every browser's access (`relay:passes`). Cloud says
     * it again whenever this computer connects, so it isn't kept on disk.
     */
    private passesNotBefore = 0;
    /** lives from start() to stop(), as the relay connection does */
    private mcpDispatcher: McpGrantDispatcher | null = null;
    private activeKem = 0;
    private running = false;
    private connecting = false;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private offTrustChange: (() => void) | null = null;
    private backoffMs: number;
    private readonly initialBackoffMs: number;
    private readonly maxBackoffMs: number;
    private readonly maxPendingHandshakes: number;
    private readonly maxConcurrentKem: number;
    private readonly maxWireBytes: number;

    constructor(private readonly opts: CloudRelayClientOptions) {
        super();
        this.initialBackoffMs = opts.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
        this.maxBackoffMs = opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
        this.backoffMs = this.initialBackoffMs;
        this.maxPendingHandshakes = opts.maxPendingHandshakes ?? MAX_PENDING_HANDSHAKES;
        this.maxConcurrentKem = opts.maxConcurrentKem ?? MAX_CONCURRENT_KEM;
        this.maxWireBytes = opts.maxWireBytes ?? MAX_RELAY_WIRE_BYTES;
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        this.mcpDispatcher = new McpGrantDispatcher({
            trustStore: this.opts.trustStore,
            mcp: this.opts.mcp,
            onRequest: this.opts.handlers.onMcpRequest,
            now: this.opts.now,
        });
        this.offTrustChange = this.opts.trustStore.onChange(() => this.onTrustChanged());
        void this.connect();
    }

    stop(): void {
        this.running = false;
        this.offTrustChange?.();
        this.offTrustChange = null;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.stopHeartbeat();
        this.closeSessions("Relay client stopped");
        this.mcpDispatcher?.close();
        this.mcpDispatcher = null;
        this.activeLinkId = null;
        this.activeRevision = null;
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

    /** Reconnects immediately (e.g. after linking or linkId change). */
    reconnectNow(): void {
        if (!this.running) {
            this.start();
            return;
        }
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.stopHeartbeat();
        this.closeSessions("Reconnecting relay");
        const socket = this.ws;
        this.ws = null;
        this.activeLinkId = null;
        this.activeRevision = null;
        if (socket) {
            try {
                socket.close(1000, "Reconnecting");
            } catch {
                // quiet: socket may already be closing
            }
        }
        this.backoffMs = this.initialBackoffMs;
        void this.connect();
    }

    /** Routes a single raw text frame (also used by in-memory lying-relay tests). */
    handleRawFrame(rawText: string, send: (msg: unknown) => void, boundLinkId?: string): void {
        let parsed: Untrusted;
        try {
            parsed = parseJson(rawText, this.maxWireBytes, "relay");
        } catch (err) {
            logger.warn("[CloudRelay] dropped invalid or oversized relay frame:", err instanceof Error ? err.message : err);
            return;
        }
        const record = parsed as unknown;
        if (!isRecord(record)) return;
        this.route(record, send, boundLinkId ?? this.activeLinkId);
    }

    private onTrustChanged(): void {
        if (!this.running) return;
        if (!this.opts.trustStore.isLinked()) {
            this.closeSessions("Computer unlinked");
            const socket = this.ws;
            this.ws = null;
            this.activeLinkId = null;
            this.activeRevision = null;
            this.stopHeartbeat();
            if (socket) {
                try {
                    socket.close(1000, "Computer unlinked");
                } catch {
                    // quiet: socket may already be closing
                }
            }
            return;
        }
        if (this.activeRevision !== null && this.opts.trustStore.revision() !== this.activeRevision) {
            // the link or its passkeys changed: end every session and reconnect, under a new linkId if it's a new link
            this.reconnectNow();
        }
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

    private sendOnSocket(ws: WebSocket, msg: unknown): void {
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        try {
            ws.send(JSON.stringify(msg));
        } catch (err) {
            logger.warn("[CloudRelay] failed to send frame:", err instanceof Error ? err.message : err);
        }
    }

    private async connect(): Promise<void> {
        if (!this.running || this.connecting) return;
        this.connecting = true;
        let link;
        try {
            link = await this.opts.trustStore.link();
        } catch (err) {
            this.connecting = false;
            logger.warn("[CloudRelay] could not read link state:", err instanceof Error ? err.message : err);
            this.scheduleReconnect();
            return;
        }
        this.connecting = false;
        if (!this.running || !link) return;

        const url = toWebSocketUrl(link.target.cloudOrigin, link.computerId);
        const ws = new WebSocket(url, {
            headers: {
                Authorization: `Bearer ${this.opts.trustStore.daemonToken()}`,
            },
            handshakeTimeout: this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
            maxPayload: this.maxWireBytes,
        });
        this.ws = ws;
        this.activeLinkId = link.linkId;
        this.activeRevision = link.revision;
        const socketLinkId = link.linkId;

        ws.on("open", () => {
            if (this.ws !== ws) return;
            this.backoffMs = this.initialBackoffMs;
            this.startHeartbeat(ws);
            logger.info(`[CloudRelay] connected to ${link.target.cloudOrigin} as ${link.computerId}`);
            this.emit("connected");
        });

        ws.on("message", (raw: WebSocket.RawData) => {
            if (this.ws !== ws) return;
            if (relayFrameByteLength(raw) > this.maxWireBytes) {
                logger.warn("[CloudRelay] dropped oversized relay frame");
                return;
            }
            this.handleRawFrame(relayFrameText(raw), (out) => this.sendOnSocket(ws, out), socketLinkId);
        });

        ws.on("close", (code, reason) => {
            if (this.ws !== ws) return;
            this.ws = null;
            this.activeLinkId = null;
            this.activeRevision = null;
            this.stopHeartbeat();
            this.closeSessions("Relay socket closed");
            logger.info(`[CloudRelay] disconnected (${code} ${reason.toString("utf8")})`);
            this.emit("disconnected", code);
            this.scheduleReconnect();
        });

        // No Cloud refusal (401, 403, 5xx) ever changes local trust: close, back off, and stay disconnected.
        ws.on("unexpected-response", (_req, res) => {
            if (this.ws !== ws) return;
            let heard = false;
            const refused = () => {
                if (heard || this.ws !== ws) return;
                heard = true;
                logger.warn(`[CloudRelay] Cloud refused the connection (${res.statusCode}); local trust unchanged`);
                ws.terminate();
            };
            res.resume();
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

    private pendingHandshakeCount(): number {
        let count = 0;
        for (const s of this.sessions.values()) {
            if (s.isPendingHandshake()) count++;
        }
        return count;
    }

    private acquireKem(): (() => void) | null {
        if (this.activeKem >= this.maxConcurrentKem) return null;
        this.activeKem++;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.activeKem = Math.max(0, this.activeKem - 1);
        };
    }

    private route(frame: Record<string, unknown>, send: (msg: unknown) => void, boundLinkId: string | null): void {
        // Direct MCP forward from DeviceLink DO: verify SignedMcpGrant through the door on every call.
        if (frame.kind === "mcp_request") {
            // a frame still arriving on a socket stop() closed: nothing answers it
            if (!this.mcpDispatcher) return;
            void this.mcpDispatcher
                .handleForward(untrusted(frame))
                .then((response) => {
                    if (boundLinkId && this.activeLinkId && this.activeLinkId !== boundLinkId) return;
                    send(response);
                })
                .catch((err) => {
                    logger.warn("[CloudRelay] dropped invalid MCP forward frame:", err instanceof Error ? err.message : err);
                });
            return;
        }

        if (typeof frame.type !== "string") return;
        const type = frame.type;

        if (type === "relay:ping") {
            const ts = typeof frame.ts === "number" ? frame.ts : Date.now();
            const cid = typeof frame.clientId === "string" && frame.clientId.length <= MAX_CLIENT_ID_LENGTH ? frame.clientId : null;
            send({ type: "relay:pong", ts, ...(cid ? { clientId: cid } : {}) });
            return;
        }
        if (type === "relay:pong") return;
        if (type === "relay:passes") {
            this.endPasses(frame);
            return;
        }

        const clientId = typeof frame.clientId === "string" ? frame.clientId : "";
        if (!clientId || clientId.length > MAX_CLIENT_ID_LENGTH) {
            logger.warn(`[CloudRelay] dropped a ${type} frame with invalid clientId`);
            return;
        }

        if (type === "relay:client_left") {
            const left = this.sessions.get(clientId);
            this.sessions.delete(clientId);
            left?.close("Client disconnected from relay");
            return;
        }

        // Strip top-level clientId before handing the message to the door's strict codecs.
        const { clientId: _stripped, ...wirePayload } = frame;

        if (type === "session:hello") {
            const replaced = this.sessions.get(clientId);
            if (replaced) {
                this.sessions.delete(clientId);
                replaced.close("Replaced by new client session");
            } else if (this.sessions.size >= MAX_RELAY_SESSIONS || this.pendingHandshakeCount() >= this.maxPendingHandshakes) {
                send({ type: "session:refused", code: "busy", clientId });
                return;
            }
            const sess = new DaemonRelaySession({
                trustStore: this.opts.trustStore,
                handlers: this.opts.handlers,
                now: this.opts.now,
                handshakeTimeoutMs: this.opts.handshakeTimeoutMs,
                sessionHeartbeatMs: this.opts.sessionHeartbeatMs,
                maxLifetimeMs: this.opts.maxSessionLifetimeMs,
                acquireKem: () => this.acquireKem(),
                passesNotBefore: () => this.passesNotBefore,
                send: (out) => send({ ...out, clientId }),
                close: () => {
                    if (this.sessions.get(clientId) === sess) this.sessions.delete(clientId);
                },
            });
            this.sessions.set(clientId, sess);
            this.deliver(sess, untrusted(wirePayload));
            return;
        }

        const active = this.sessions.get(clientId);
        if (active) this.deliver(active, untrusted(wirePayload));
    }

    /**
     * Cloud's word that browser passes issued before `notBefore` no longer
     * count, and sessions opened before it end. Cloud may say so because the
     * worst it does is ask people to unlock again: a touch never checks it,
     * nothing here touches trust, and a time past this computer's clock is
     * taken as now, so no pass issued later is refused.
     */
    private endPasses(frame: Record<string, unknown>): void {
        let notBefore: number;
        try {
            ({ notBefore } = decode(relayPasses, untrusted(frame), "relay:passes"));
        } catch (err) {
            logger.warn("[CloudRelay] dropped an invalid relay:passes frame:", err instanceof Error ? err.message : err);
            return;
        }
        const at = Math.min(notBefore, this.opts.now?.() ?? Date.now());
        if (at <= this.passesNotBefore) return;
        this.passesNotBefore = at;
        let ended = 0;
        for (const [clientId, session] of [...this.sessions]) {
            if (session.startedAt > at) continue;
            this.sessions.delete(clientId);
            session.endAccess();
            ended++;
        }
        logger.info(`[CloudRelay] browser passes from before ${new Date(at).toISOString()} no longer count; ${ended} session(s) ended`);
    }

    private deliver(session: DaemonRelaySession, msg: Untrusted): void {
        void session.handleMessage(msg).catch((err) => {
            logger.error("[CloudRelay] session message handling failed:", err);
            session.close(err instanceof Error ? err.message : "Session failed");
        });
    }

    private scheduleReconnect(): void {
        if (!this.running || this.reconnectTimer) return;
        if (!this.opts.trustStore.isLinked()) return;
        const jitter = Math.floor(Math.random() * Math.min(500, this.backoffMs * 0.25));
        const delay = Math.min(this.maxBackoffMs, this.backoffMs) + jitter;
        this.backoffMs = Math.min(this.maxBackoffMs, this.backoffMs * 2);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            void this.connect();
        }, delay);
        unrefTimer(this.reconnectTimer);
    }
}
