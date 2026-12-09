// The connection to one computer's Paperboard Server: the local identity
// proof, the embedded daemon, pinned TLS for paired remotes, reconnects
// with backoff, the heartbeat and the RPC framing. What the daemon can be
// asked is PaperCraneClient.ts.
import { WebSocket, type RawData } from "ws";
import { logger } from "daemon/core/logger";
import { EventEmitter } from "events";
import * as path from "path";
import * as crypto from "crypto";
import { startPaperCraneServer, ServerInstance, DEFAULT_PORT } from "daemon";
import { PROTOCOL_VERSION } from "daemon/core/protocol";
import { PAPERCRANE_VERSION } from "daemon/system/discovery";
import { semverGt } from "@mileniumhq/release";
import type { ProgressEvent, RpcAction, RpcParams, RpcResult } from "@mileniumhq/paperapi/protocol";
import {
    readCraneHandshake, verifyDaemonProof,
    DAEMON_CHALLENGE_HEADER, DAEMON_PROOF_TYPE,
    type CraneHandshakeFile,
} from "daemon/security/handshake";
import { getLocalDir } from "daemon/core/paths";
import {
    peerCertPem,
    pinnedRequest,
    type PinnedRequestInit,
    type PinnedResponse,
} from "daemon/security/pinnedTls";
import type { TLSSocket } from "tls";
import { PinnableWebSocket } from "daemon/security/pinnableWebSocket";
import { dialPinned, type PinnedDial } from "daemon/security/pinnedDial";
import { bracketHost } from "./probeTarget";
import { errorMessage } from "@mileniumhq/paperapi/errors";


/** how far a download, an install or an update is (update:inUse's name which of its updates in target) */
export type ProgressPayload = ProgressEvent;

// Prove the peer on the very socket that will carry credentials. A proof
// from a separate HTTP probe would leave a port-replacement race before WS.
async function verifiedLocalSocket(creds: CraneHandshakeFile): Promise<WebSocket> {
    const challenge = crypto.randomBytes(32).toString("hex");
    const ws = new PinnableWebSocket(`ws://127.0.0.1:${creds.port}`, {
        headers: { [DAEMON_CHALLENGE_HEADER]: challenge },
        handshakeTimeout: 1500,
        maxPayload: 16 * 1024 * 1024,
    });
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => fail(new Error("Local daemon identity proof timed out")), 1500);
        const cleanup = () => {
            clearTimeout(timer);
            ws.off("message", onProof);
            ws.off("close", closed);
        };
        const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            cleanup();
            ws.terminate();
            reject(err);
        };
        const closed = () => fail(new Error("Local daemon closed before proving its identity"));
        const onProof = (raw: RawData) => {
            try {
                const text = raw.toString();
                if (text.length > 1024) throw new Error("Oversized local daemon identity proof");
                const message = JSON.parse(text);
                if (message.type !== DAEMON_PROOF_TYPE || !verifyDaemonProof(creds.token, challenge, message.proof)) {
                    throw new Error("Local daemon identity proof mismatch");
                }
                settled = true;
                cleanup();
                ws.off("error", fail);
                resolve(ws);
            } catch (err) {
                fail(err instanceof Error ? err : new Error(String(err)));
            }
        };
        ws.once("message", onProof);
        ws.once("error", fail);
        ws.once("close", closed);
    });
}

export interface TargetStatus {
    connected: boolean;
    isRemote: boolean;
    host: string;
    port: number;
    error?: string;
    versionMismatch?: { remote?: string; local: string };
}

/**
 * Paired computers must run the same Paperboard Server version as this app.
 * Returns null when compatible, or a clear user-facing explanation when not.
 */
export function versionMismatchError(
    remoteVersion: string | undefined,
    expectedVersion: string = PAPERCRANE_VERSION,
): string | null {
    if (remoteVersion === expectedVersion) return null;
    if (!remoteVersion) {
        return `This computer is running an older Paperboard Server (this Paperboard is ${expectedVersion}). Update Paperboard Server on that computer to connect.`;
    }
    if (semverGt(expectedVersion, remoteVersion)) {
        return `This computer is running Paperboard Server ${remoteVersion}, which is older than this Paperboard (${expectedVersion}). Update Paperboard Server on that computer to connect.`;
    }
    if (semverGt(remoteVersion, expectedVersion)) {
        return `This computer is running Paperboard Server ${remoteVersion}, which is newer than this Paperboard (${expectedVersion}). Update Paperboard on this computer to connect.`;
    }
    return `This computer is running Paperboard Server ${remoteVersion}, while this Paperboard is ${expectedVersion}. Both computers must be on the same version to connect.`;
}

const DEFAULT_RPC_TIMEOUT_MS = 30_000;

// a daemon closes a socket that has not authenticated within its handshake
// window (10s), so the token is verified as part of connecting
const AUTH_TIMEOUT_MS = 10_000;

export interface PaperCraneClientOptions {
    /** ping interval; a socket that misses one pong is treated as dead */
    heartbeatMs?: number;
    /** a computer whose packets are dropped (firewall, VPN, off the LAN) fails
     * its connect within this, not at the OS's TCP timeout minutes later */
    connectTimeoutMs?: number;
    reconnectBaseMs?: number;
    reconnectMaxMs?: number;
    /** version required from paired remote daemons (defaults to PAPERCRANE_VERSION) */
    expectedVersion?: string;
}

// the daemon answered a call with an error (as opposed to a timeout or a
// dropped socket, which say nothing about the request itself)
class DaemonRefusal extends Error {}

// Close codes after which retrying with the same credential cannot work.
const CREDENTIAL_CLOSE_CODES = new Set([4401, 4403]);
export class PaperCraneConnection extends EventEmitter {
    private ws: WebSocket | null = null;
    private host: string = "localhost";
    private port: number = DEFAULT_PORT;
    protected token?: string;
    // remote daemon certificate: pinned after pairing, captured during it
    private cert?: string;
    private trustOnFirstUse = false;
    // this data directory's own daemon, as opposed to a paired or pairing
    // one: set by what was asked for (no credential, no certificate), never
    // by the address, which an ssh tunnel to another computer shares
    private own = true;
    private embeddedServer: ServerInstance | null = null;
    private isConnected: boolean = false;
    private localIdentityVerified = false;
    private requestIdCounter = 1;
    private pendingRequests = new Map<
        number,
        {
            resolve: (val: unknown) => void;
            reject: (err: Error) => void;
            timer: NodeJS.Timeout;
            socket: WebSocket;
        }
    >();
    // single-flight guard so concurrent calls don't race reentrant connects
    private connectingPromise: Promise<TargetStatus> | null = null;
    // Every connect or disconnect starts a new generation; handlers of an
    // older socket see a stale generation and leave the client alone.
    private generation = 0;
    // what the owner asked to connect to, replayed by automatic reconnects
    // (a local client re-resolves its daemon instead of reusing a token)
    private target: { hosts: string[]; port?: number; token?: string; cert?: string } | null = null;
    // drops the dials of an attempt still finding which address answers
    private cancelDials: (() => void) | null = null;
    private heartbeat: NodeJS.Timeout | null = null;
    private reconnectTimer: NodeJS.Timeout | null = null;
    private reconnectAttempts = 0;
    // why the last connection attempt or connection ended, shown while offline
    private lastError?: string;
    // set when a paired remote runs a different Paperboard Server version
    private versionMismatch?: { remote?: string; local: string };
    // set when the daemon refused the credential; retrying cannot help
    private credentialRejected = false;
    // a ping is out and no pong came back yet
    private awaitingPong = false;
    private readonly heartbeatMs: number;
    private readonly connectTimeoutMs: number;
    private readonly reconnectBaseMs: number;
    private readonly reconnectMaxMs: number;
    private readonly expectedVersion: string;
    // progress pushes by download id, while the call they belong to runs
    protected readonly progressListeners = new Map<string, (payload: ProgressPayload) => void>();

    constructor(options: PaperCraneClientOptions = {}) {
        super();
        this.heartbeatMs = options.heartbeatMs ?? 15_000;
        this.connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
        this.reconnectBaseMs = options.reconnectBaseMs ?? 1_000;
        this.reconnectMaxMs = options.reconnectMaxMs ?? 15_000;
        this.expectedVersion = options.expectedVersion ?? PAPERCRANE_VERSION;
    }

    public getEmbeddedServer(): ServerInstance | null {
        return this.embeddedServer;
    }

    public getHost(): string {
        return this.host;
    }

    public getPort(): number {
        return this.port;
    }

    public getToken(): string | undefined {
        return this.token;
    }

    public getLocalCredentials(): CraneHandshakeFile | null {
        if (!this.isConnected || !this.localIdentityVerified || !this.own || !this.token) return null;
        return { port: this.port, token: this.token };
    }

    public getCert(): string | undefined {
        return this.cert;
    }

    // HTTP to this computer's own daemon in plaintext on loopback, pinned
    // TLS for a paired remote at any address
    public async request(subpath: string, init: PinnedRequestInit = {}): Promise<PinnedResponse> {
        const cleanSub = subpath.startsWith("/") ? subpath : `/${subpath}`;
        if (this.own) {
            const res = await fetch(`http://127.0.0.1:${this.port}${cleanSub}`, {
                method: init.method,
                headers: init.headers,
                body: init.body,
                signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
            });
            return {
                status: res.status,
                ok: res.ok,
                headers: Object.fromEntries(res.headers),
                body: Buffer.from(await res.arrayBuffer()),
            };
        }
        if (!this.cert) throw new Error(this.missingCertMessage());
        return pinnedRequest(`https://${bracketHost(this.host)}:${this.port}${cleanSub}`, this.cert, init);
    }

    private missingCertMessage(): string {
        return `${this.host} has no pinned certificate. Remove this computer and pair it again`;
    }

    public getStatus(): TargetStatus {
        const isRemote = !this.own;
        return {
            connected: this.isConnected,
            isRemote,
            host: this.host,
            port: this.port,
            ...(!this.isConnected && this.lastError ? { error: this.lastError } : {}),
            ...(!this.isConnected && this.versionMismatch ? { versionMismatch: this.versionMismatch } : {}),
        };
    }

    /**
     * Connects to an unpaired remote daemon and accepts whatever certificate
     * it presents. That certificate is pinned for every later connection.
     */
    public async connectForPairing(host: string, port: number): Promise<TargetStatus> {
        this.trustOnFirstUse = true;
        try {
            return await this.connect(host, port);
        } finally {
            this.trustOnFirstUse = false;
        }
    }

    /**
     * Connects to a daemon. A paired computer can be known by more than one
     * address (its .local name and the IP it last answered at): all of them
     * are dialed at once, and its pinned certificate says which one is it.
     */
    public async connect(
        host: string | readonly string[] = "127.0.0.1",
        port?: number,
        token?: string,
        cert?: string,
    ): Promise<TargetStatus> {
        if (this.connectingPromise) return this.connectingPromise;
        const hosts = [...new Set(typeof host === "string" ? [host] : host)];
        if (hosts.length === 0) throw new Error("A computer needs an address to connect to");
        // pairing dials without a credential and must not be retried
        this.target = this.trustOnFirstUse ? null : { hosts, port, token, cert };
        const attempt: Promise<TargetStatus> = this.open(hosts, port, token, cert).finally(() => {
            if (this.connectingPromise === attempt) this.connectingPromise = null;
        });
        this.connectingPromise = attempt;
        return attempt;
    }

    // this data directory's daemon, proven by its handshake; else a fresh
    // embedded one, which this client owns
    private async localDaemonSocket(gen: number): Promise<WebSocket> {
        const socket = (await this.storedDaemonSocket()) ?? (await this.startEmbeddedDaemon());
        if (gen !== this.generation) {
            socket.terminate();
            throw new Error("Connection attempt was superseded");
        }
        return socket;
    }

    // the daemon crane.json names, once it proved it is this data directory's
    private async storedDaemonSocket(): Promise<WebSocket | null> {
        const stored = readCraneHandshake();
        if (!stored) return null;
        try {
            const socket = await verifiedLocalSocket(stored);
            this.port = stored.port;
            this.token = stored.token;
            return socket;
        } catch (err) {
            // Recovery is a freshly authenticated daemon; never send the
            // stored credential to a peer that failed proof.
            logger.warn("[PaperCraneClient] local daemon identity unavailable; starting a fresh daemon:", err);
            return null;
        }
    }

    private async startEmbeddedDaemon(): Promise<WebSocket> {
        try {
            await this.embeddedServer?.stop();
            this.embeddedServer = null;
            const freshToken = "pc_" + crypto.randomBytes(24).toString("hex");
            this.embeddedServer = await startPaperCraneServer({
                port: 0,
                host: "127.0.0.1",
                headless: true,
                staticToken: freshToken,
                remotesFile: path.join(getLocalDir(), "paired_computers.json"),
                stopWorkloadsOnExit: true,
            });
            if (!this.embeddedServer.port) throw new Error("it started without a port");
            this.port = this.embeddedServer.port;
            this.token = freshToken;
            return await verifiedLocalSocket({ port: this.port, token: freshToken });
        } catch (err) {
            await this.embeddedServer?.stop().catch(() => undefined); // quiet: surfacing the start failure below
            this.embeddedServer = null;
            throw new Error(`Paperboard Server couldn't start on this computer: ${errorMessage(err)}`, { cause: err });
        }
    }

    /**
     * The addresses or port a paired computer is known by changed (it was
     * found somewhere new): reconnects use them. A computer that is offline is
     * dialed at the new addresses now; a connected one keeps its socket.
     */
    public retarget(hosts: readonly string[], port: number): void {
        if (!this.target || hosts.length === 0) return;
        this.target = { ...this.target, hosts: [...new Set(hosts)], port };
        if (!this.isConnected && !this.connectingPromise) this.wake();
    }

    private async open(
        hosts: string[],
        port: number | undefined,
        token: string | undefined,
        cert: string | undefined,
    ): Promise<TargetStatus> {
        this.closeSocket();
        const gen = this.generation;
        let host = hosts[0]!;
        this.host = host;
        if (port) this.port = port;
        this.token = token;
        this.cert = cert;

        // a connection that fails before it has a socket: Settings shows why
        // this computer is offline
        const failBeforeSocket = (err: unknown, retry: boolean): never => {
            if (gen === this.generation) {
                this.lastError = errorMessage(err);
                this.emit("status", this.getStatus());
                if (retry) this.scheduleReconnect();
            }
            throw err;
        };

        this.own = !token && !cert && !this.trustOnFirstUse;
        // a credential goes only where a pinned certificate guards it
        if (token && !cert) failBeforeSocket(new Error(this.missingCertMessage()), false);

        let localSocket: WebSocket | undefined;
        if (this.own) {
            // a daemon that didn't start may start on the next try
            try { localSocket = await this.localDaemonSocket(gen); }
            catch (err) { failBeforeSocket(err, true); }
        }

        this.localIdentityVerified = localSocket !== undefined;
        let ws: WebSocket;
        if (localSocket) {
            ws = localSocket;
        } else if (cert) {
            // every address the computer is known by, at once (pinnedDial.ts)
            const dial = ((): PinnedDial => {
                try {
                    return dialPinned(hosts, this.port, cert, { timeoutMs: this.connectTimeoutMs, token });
                } catch (err) {
                    // an unreadable pinned certificate fails the same way every time
                    return failBeforeSocket(new Error(`Cannot connect to ${bracketHost(host)}:${this.port}: ${errorMessage(err)}`, { cause: err }), false);
                }
            })();
            this.cancelDials = dial.cancel;
            try {
                const first = await dial.result;
                ws = first.socket;
                host = first.host;
                this.host = host;
            } catch (err) {
                failBeforeSocket(err, true);
            } finally {
                if (this.cancelDials === dial.cancel) this.cancelDials = null;
            }
        } else {
            ws = new PinnableWebSocket(`wss://${bracketHost(host)}:${this.port}`, { rejectUnauthorized: false });
        }
        return new Promise((resolve, reject) => {
            this.ws = ws;
            let settled = false;
            const current = () => gen === this.generation && this.ws === ws;
            const settleError = (message: string) => {
                if (settled) return;
                settled = true;
                reject(new Error(message));
            };
            const fail = (message: string) => {
                this.lastError = message;
                settleError(message);
            };
            // a newer attempt or disconnect() took over: this one still settles,
            // so nothing waiting on it (connectingPromise, call()) waits forever
            const superseded = () => settleError("Connection attempt was superseded");
            const connectTimer = setTimeout(() => {
                if (!current()) return;
                fail(`Could not reach ${bracketHost(host)}:${this.port}: no answer within ${this.connectTimeoutMs / 1000} s`);
                ws.terminate();
            }, this.connectTimeoutMs);

            if (!localSocket && !cert) {
                // pairing: capture the certificate before any credential is sent
                ws.on("upgrade", (res) => {
                    try {
                        this.cert = peerCertPem(res.socket as TLSSocket);
                    } catch (err) {
                        ws.emit("error", err);
                        ws.terminate();
                    }
                });
            }

            const onOpen = async () => {
                clearTimeout(connectTimer);
                if (!current()) return superseded();
                // An open socket is not an authenticated one. Verify the
                // credential before reporting connected: the daemon closes
                // a socket that stays unauthenticated past its handshake
                // window, which showed an idle remote as "Connection Lost"
                // seconds after every launch.
                if (this.token) {
                    let facts: RpcResult<"auth:verify">;
                    try {
                        // the daemon answers with what the computer is now: an OS
                        // upgrade since pairing shows on the next sign-in
                        facts = await this.request_("auth:verify", {}, AUTH_TIMEOUT_MS, ws);
                        this.emit("facts", facts);
                    } catch (err) {
                        if (!current()) return superseded();
                        const reason = errorMessage(err);
                        if (err instanceof DaemonRefusal) {
                            this.credentialRejected = true;
                            fail(`${host} refused this app's pairing (${reason}). Remove this computer and pair it again`);
                        } else {
                            fail(`Could not sign in to ${host}: ${reason}`);
                        }
                        ws.close();
                        return;
                    }
                    if (!current()) return superseded();
                    if (!this.own && !this.trustOnFirstUse) {
                        let remoteVersion = typeof facts?.version === "string" ? facts.version : undefined;
                        if (!remoteVersion) {
                            // older daemons didn't include version in auth:verify; ask system:info
                            try {
                                const info = await this.request_("system:info", {}, AUTH_TIMEOUT_MS, ws);
                                if (typeof info?.version === "string") remoteVersion = info.version;
                            } catch {
                                // quiet: if system:info also fails, treat as older incompatible daemon
                            }
                            if (!current()) return superseded();
                        }
                        const mismatch = versionMismatchError(remoteVersion, this.expectedVersion);
                        if (mismatch) {
                            this.versionMismatch = { ...(remoteVersion ? { remote: remoteVersion } : {}), local: this.expectedVersion };
                            fail(mismatch);
                            this.emit("status", this.getStatus());
                            ws.close();
                            return;
                        }
                    }
                }
                this.isConnected = true;
                this.lastError = undefined;
                this.versionMismatch = undefined;
                this.reconnectAttempts = 0;
                this.startHeartbeat(ws);
                this.emit("status", this.getStatus());
                if (!settled) {
                    settled = true;
                    resolve(this.getStatus());
                }
            };
            ws.on("open", onOpen);
            if (ws.readyState === WebSocket.OPEN) queueMicrotask(onOpen);

            ws.on("error", (err: Error) => {
                if (!current()) return superseded();
                // the connect timed out, and said so
                if (settled && !this.isConnected) return;
                fail(
                    `Cannot connect to the Paperboard server daemon at ${bracketHost(host)}:${this.port}` +
                        (err?.message ? `: ${err.message}` : ""),
                );
                this.emit("status", this.getStatus());
            });

            ws.on("message", (raw: RawData) => this.onFrame(ws, raw));

            ws.on("close", (code: number, reason: Buffer) => {
                clearTimeout(connectTimer);
                // calls sent on this socket can never be answered now
                for (const [id, pending] of this.pendingRequests) {
                    if (pending.socket !== ws) continue;
                    this.pendingRequests.delete(id);
                    clearTimeout(pending.timer);
                    pending.reject(new Error("Paperboard Server connection closed"));
                }
                if (!current()) return superseded();
                this.stopHeartbeat();
                this.ws = null;
                this.isConnected = false;
                this.localIdentityVerified = false;
                const why = reason?.toString("utf8");
                if (CREDENTIAL_CLOSE_CODES.has(code)) {
                    this.credentialRejected = true;
                    this.lastError = `${host} closed the connection: ${why || code}. Remove this computer and pair it again`;
                } else if (!this.lastError) {
                    this.lastError = why ? `Connection closed: ${why}` : "Connection closed";
                }
                fail(this.lastError);
                this.emit("status", this.getStatus());
                this.scheduleReconnect();
            });
        });
    }

    // a daemon frame: an answer to a call on this socket, or a push
    private onFrame(ws: WebSocket, raw: RawData): void {
        let msg: { type?: string; id?: number; error?: string; result?: unknown; event?: string; payload?: unknown };
        try {
            msg = JSON.parse(raw.toString());
        } catch (err) {
            // a frame this app can't read may have been an answer: the
            // socket's calls fail now instead of each waiting out its timeout
            logger.error(`[PaperCraneClient] ${this.host} sent a frame that isn't JSON; closing the connection:`, err);
            if (this.ws === ws) this.lastError = "Paperboard Server sent a message this app can't read";
            ws.terminate();
            return;
        }
        if (msg.type === "response") {
            const handler = msg.id !== undefined ? this.pendingRequests.get(msg.id) : undefined;
            if (!handler || handler.socket !== ws) return;
            this.pendingRequests.delete(msg.id!);
            clearTimeout(handler.timer);
            if (msg.error) handler.reject(new DaemonRefusal(msg.error));
            else handler.resolve(msg.result);
        } else if (msg.type === "event") {
            this.handlePushEvent(msg.event ?? "", msg.payload);
        }
    }

    // A computer that drops (sleep, network change, daemon restart) comes
    // back by itself: one pending retry at a time, exponential backoff.
    private scheduleReconnect(): void {
        if (!this.target || this.credentialRejected || this.reconnectTimer) return;
        const delay = Math.min(
            this.reconnectBaseMs * 2 ** this.reconnectAttempts,
            this.reconnectMaxMs,
        );
        this.reconnectAttempts++;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.reconnectNow();
        }, delay);
        this.reconnectTimer.unref?.();
    }

    private reconnectNow(): void {
        const target = this.target;
        if (!target) return;
        this.connect(target.hosts, target.port, target.token, target.cert).catch((err) => {
            // the attempt's close handler schedules the next one
            logger.debug(`[PaperCraneClient] reconnect to ${target.hosts.join(" / ")} failed:`, err);
        });
    }

    /**
     * The machine woke up or the network changed: a sleeping socket can look
     * open while its peer is long gone. Probe a connected socket at once and
     * retry a disconnected one now instead of waiting out the backoff.
     */
    public wake(): void {
        if (this.isConnected && this.ws) {
            this.probeHeartbeat(this.ws);
            return;
        }
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.reconnectAttempts = 0;
        if (!this.credentialRejected) this.reconnectNow();
    }

    private startHeartbeat(ws: WebSocket): void {
        this.stopHeartbeat();
        this.awaitingPong = false;
        ws.on("pong", () => {
            this.awaitingPong = false;
        });
        this.heartbeat = setInterval(() => this.probeHeartbeat(ws), this.heartbeatMs);
        this.heartbeat.unref?.();
    }

    private probeHeartbeat(ws: WebSocket): void {
        if (this.ws !== ws) return;
        if (this.awaitingPong) {
            // no answer since the last ping: the peer or the path is gone
            this.lastError = "The computer stopped responding";
            ws.terminate();
            return;
        }
        this.awaitingPong = true;
        try {
            ws.ping();
        } catch (err) {
            logger.debug("[PaperCraneClient] ping failed:", err);
            ws.terminate();
        }
    }

    private stopHeartbeat(): void {
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.heartbeat = null;
    }

    // ends the current socket without touching the owner's intent
    private closeSocket(): void {
        this.generation++;
        this.cancelDials?.();
        this.localIdentityVerified = false;
        this.stopHeartbeat();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.credentialRejected = false;
        this.versionMismatch = undefined;
        if (this.ws) {
            try {
                this.ws.close();
            } catch (err) {
                logger.debug("[PaperCraneClient] closing the old socket threw:", err);
            }
            this.ws = null;
        }
        this.isConnected = false;
    }

    // the owner is done with this computer: no automatic reconnects
    public disconnect() {
        this.target = null;
        // the attempt under way settles as superseded; the next connect starts afresh
        this.connectingPromise = null;
        this.closeSocket();
    }

    // separate from disconnect so reconnects never kill long-running children
    public async stopEmbeddedServer(): Promise<void> {
        const server = this.embeddedServer;
        this.embeddedServer = null;
        await server?.stop();
    }

    // panels own their streams through PaperAPI's transport; this client
    // only hears progress for the updater's package downloads, and passes on
    // what its owner subscribed to
    private handlePushEvent(event: string, payload: unknown) {
        if (event !== "progress") {
            this.emit("push", event);
            return;
        }
        if (!payload || typeof payload !== "object" || typeof (payload as ProgressPayload).downloadId !== "string") return;
        const progress = payload as ProgressPayload;
        this.progressListeners.get(progress.downloadId)?.(progress);
    }

    /** Asks the daemon; params and answer types come from PaperAPI's protocol/rpc.ts. */
    public async call<A extends RpcAction>(
        action: A,
        params: RpcParams<A>,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
    ): Promise<RpcResult<A>> {
        if (this.connectingPromise) await this.connectingPromise;
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            const t = this.target ?? { hosts: [this.host], port: this.port, token: this.token, cert: this.cert };
            await this.connect(t.hosts, t.port, t.token, t.cert);
        }
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            throw new Error(`Cannot connect to the Paperboard server daemon at ${bracketHost(this.host)}:${this.port}`);
        }

        return this.request_(action, params, timeoutMs, this.ws);
    }

    private request_<A extends RpcAction>(
        action: A,
        params: RpcParams<A>,
        timeoutMs: number,
        socket: WebSocket,
    ): Promise<RpcResult<A>> {
        const id = this.requestIdCounter++;
        // token last: a params object that happens to carry a token (or a
        // typo'd field) can never clobber the real credential — same
        // polarity as PaperAPI's CraneTransport. v marks the wire protocol
        // version from the shared constant; the daemon refuses unknown
        // versions with a typed BAD_PROTOCOL error instead of guessing.
        const finalParams = { ...params, token: this.token, v: PROTOCOL_VERSION };
        return new Promise<RpcResult<A>>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingRequests.delete(id);
                reject(new Error(`Paperboard Server RPC '${action}' timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            this.pendingRequests.set(id, {
                resolve: (value) => resolve(value as RpcResult<A>),
                reject,
                timer,
                socket,
            });
            // a frame that couldn't be sent is never answered: fail now, not at the timeout
            socket.send(JSON.stringify({ id, action, params: finalParams }), (err) => {
                if (!err || !this.pendingRequests.delete(id)) return;
                clearTimeout(timer);
                reject(new Error(`Paperboard Server RPC '${action}' couldn't be sent: ${err.message}`));
            });
        });
    }

    protected async withProgress<T>(
        options: { onProgress?: (payload: ProgressPayload) => void },
        run: (downloadId: string | null) => Promise<T>,
    ): Promise<T> {
        if (!options.onProgress) return run(null);
        return this.withProgressId(`progress-${crypto.randomUUID()}`, options.onProgress, run);
    }

    // progress pushes carrying this id go to onProgress while run runs
    protected async withProgressId<T>(
        downloadId: string,
        onProgress: (payload: ProgressPayload) => void,
        run: (downloadId: string) => Promise<T>,
    ): Promise<T> {
        this.progressListeners.set(downloadId, onProgress);
        try {
            return await run(downloadId);
        } finally {
            this.progressListeners.delete(downloadId);
        }
    }
}
