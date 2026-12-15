import { EventEmitter } from "events";
import * as os from "os";
import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "http";
import { PaperCraneEngine } from "../engine/index";
import { PaperCraneAuth } from "../security/auth";
import { logger } from "../core/logger";
import { isRecord, unrefTimer } from "../core/storage";
import { getDetailedOsInfo } from "../system/osInfo";
import { mdnsHostName } from "./hostname";
import { requireHost } from "../security/principal";
import {
    remoteRefusalReason,
    type RemoteOperatorPrincipal,
    type RemoteRpcChannel,
} from "../cloud/remoteDispatch";
import { blocksRegistry } from "./actions";
import type { RpcContext } from "../rpc/context";
import { rpcDispatcher } from "../rpc/dispatch";
import { terminalRpc } from "../rpc/terminal";
import { processRpc } from "../rpc/process";
import { filesRpc } from "../rpc/files";
import { packagesRpc } from "../rpc/packages";
import { panelsRpc } from "../rpc/panels";
import { blocksRpc } from "../rpc/blocks";
import { mcpRpc } from "../mcp/rpc";
import { systemRpc } from "../rpc/system";
import { devicesRpc } from "../rpc/devices";
import { secretsRpc } from "../rpc/secrets";
import { endpointsRpc } from "../rpc/endpoints";
import { backupServiceFor, backupsRpc } from "../rpc/backups";
import { portsRpc } from "../rpc/ports";
import { problemsFor, problemsRpc } from "../rpc/problems";
import { peersRpc } from "../rpc/peers";
import type { PanelKeeper } from "../peers/panelKeeper";
import type { Peers } from "../peers/peers";
import { DEVICES_EVENT, PANELS_EVENT, PEERS_EVENT, SHARED_EVENT } from "@mileniumhq/paperapi/channels";
import { devices } from "../system/devices";
import { pagesRpc } from "../rpc/pages";
import { PROTOCOL_VERSION, ErrorCode } from "../core/protocol";
import { cloudAllows, panelId as panelIdShape, readParams, readValue } from "@mileniumhq/paperapi/protocol";
import { invalidParams, rpcErrorCode } from "../rpc/errors";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { TrafficMonitor } from "./monitor";
import { secretsMatch } from "../security/secretCompare";
import { MONITOR_PROTOCOL, MONITOR_SUBSCRIBE, MONITOR_UNSUBSCRIBE } from "@mileniumhq/paperapi/monitorProtocol";
import { BACKUP_PROGRESS_EVENT, BACKUPS_EVENT } from "@mileniumhq/paperapi/channels";
import { PROBLEMS_EVENT } from "@mileniumhq/paperapi/problemShape";
import { HANDSHAKE_TIMEOUT_MS, MAX_WS_PAYLOAD, sendBounded } from "./wsFrames";
import { EventSubscriptions, LISTENED_PREFIX, listenedEvents } from "./wsEvents";
import { SocketIdentities, SocketIdentity } from "./wsIdentity";
import { getLocalDir } from "../core/paths";
import { readTlsCert } from "../security/tlsIdentity";
import { certFingerprint } from "../security/pinnedTls";
import { handleAuth } from "./wsAuth";
import { socketTunnels, type TunnelOptions } from "./wsTunnels";
import { startSelfBlocks } from "./selfBlocks";
import { CORE_BLOCKS_PANEL } from "@mileniumhq/paperapi/blocksSchema";

export { MAX_WS_PAYLOAD };

// the fingerprint of the certificate the socket was served with, "" on a plain one
function servedCertificate(req: IncomingMessage): string {
    if (!(req.socket as { encrypted?: boolean }).encrypted) return "";
    const cert = readTlsCert(getLocalDir());
    if (!cert) throw new Error("This computer's certificate is missing");
    return certFingerprint(cert);
}

// strict origin allowlist, exact hostname match
export function isAllowedOrigin(origin: string): boolean {
    if (!origin) return false;
    const lower = origin.toLowerCase();
    // custom schemes have an opaque origin of scheme://. file:// is NOT
    // served: any HTML file opened locally could otherwise hold a WS
    // origin the daemon binds 0.0.0.0 for — the token still gates every
    // call, but the scheme allowlist shouldn't invite it.
    if (
        lower.startsWith("vscode-webview:") ||
        lower.startsWith("electron:") ||
        lower.startsWith("paperboard:") ||
        lower.startsWith("panel:") ||
        lower.startsWith("board:")
    ) {
        return true;
    }
    try {
        const url = new URL(lower);
        return (
            url.hostname === "localhost" ||
            // *.localhost is loopback by definition (browsers never send it
            // to DNS); browser mode serves the shell and each panel there
            url.hostname.endsWith(".localhost") ||
            url.hostname === "127.0.0.1" ||
            url.hostname === "::1" ||
            url.hostname === "[::1]"
        );
    } catch (err) {
        // unparseable origin fails closed (deny) — logged so a flood of
        // denies stays diagnosable instead of mysterious
        logger.debug("[ws] origin allowlist parse failed, denying:", err);
        return false;
    }
}

// WebSocket RPC server: admission, identity, tunnels and auth live in the
// ws* modules; this wires them per socket and dispatches the RPC actions
// to rpc/*.
interface ServerOptions extends TunnelOptions {
    staticToken?: string | null;
    peers?: Peers;
    keeper?: PanelKeeper;
    networkOpen?: () => boolean;
    exitForUpdate?: () => void;
}

const MAX_LOGGED_TEXT = 500;
// what a socket sent, paired or not, stays a short part of one log line
const logText = (text: string) => text.slice(0, MAX_LOGGED_TEXT).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");

const MAX_CONNECTIONS = 4096;
const PANELS_SAID_AFTER_MS = 50;

// every action PaperAPI's protocol/rpc.ts declares, past the auth gate
const dispatch = rpcDispatcher([
    terminalRpc, processRpc, filesRpc, packagesRpc, panelsRpc, blocksRpc,
    systemRpc, secretsRpc, endpointsRpc, backupsRpc, portsRpc, problemsRpc, pagesRpc, peersRpc, devicesRpc, mcpRpc,
]);
const MAX_IN_FLIGHT_PER_SOCKET = 1024;

export interface WebSocketServerHandle {
    /**
     * Opens an in-process RPC channel for an authenticated remote operator.
     * Never uses or proxies the host bearer token; refuses what the RPC table marks cloud: "deny"
     * and preserves normal panel scope checks.
     */
    openRemoteChannel(
        peer: { send: (data: string) => void; closed: (reason: string) => void },
        principal: RemoteOperatorPrincipal,
    ): RemoteRpcChannel;
}

async function remoteComputerFacts(peers?: Peers) {
    const osInfo = await getDetailedOsInfo();
    const mdnsName = mdnsHostName();
    return {
        hostname: os.hostname().replace(/\.local$/i, ""),
        os: osInfo.os,
        osVersion: osInfo.osVersion,
        distroId: osInfo.distroId,
        distroName: osInfo.distroName,
        flavor: osInfo.flavor,
        machine: osInfo.machine,
        board: osInfo.board,
        operator: osInfo.operator,
        icon: peers?.ownIcon() ?? osInfo.icon,
        arch: process.arch,
        ...(mdnsName ? { mdnsName } : {}),
    };
}

export function setupWebSocketServer(
    wss: WebSocketServer,
    engine: PaperCraneEngine,
    auth: PaperCraneAuth,
    options: ServerOptions = {},
): WebSocketServerHandle {
    const identities = new SocketIdentities();
    let inFlightTotal = 0;
    // the traffic tap behind `paperapi monitor`; inert until a host subscribes
    const monitor = new TrafficMonitor((listener) => engine.onLifecycle(listener), sendBounded);
    // the devices are looked at only while a socket listens for their changes
    let offDevices: (() => void) | null = null;
    const followDevices = () => {
        const wanted = events.wants(DEVICES_EVENT);
        if (wanted && !offDevices) offDevices = devices.onChanged(() => events.deliver(DEVICES_EVENT, {}, null));
        else if (!wanted && offDevices) {
            offDevices();
            offDevices = null;
        }
    };
    // which of each panel's Blocks events a flow listens for: the panel hears when its own change
    let listened = new Map<string, string[]>();
    // the blocks this process answers itself hear it here, as a socket's panel hears it over the wire
    const listenedHere = new Map<string, Set<(entries: readonly string[]) => void>>();
    const tellListened = () => {
        const now = listenedEvents(events.names());
        const changed = [...new Set([...listened.keys(), ...now.keys()])].filter((panel) => (listened.get(panel) ?? []).join("\n") !== (now.get(panel) ?? []).join("\n"));
        listened = now;
        for (const panel of changed) {
            events.deliver(`${LISTENED_PREFIX}${panel}`, { entries: now.get(panel) ?? [] }, null);
            for (const heard of [...(listenedHere.get(panel) ?? [])]) heard(now.get(panel) ?? []);
        }
    };
    const events: EventSubscriptions = new EventSubscriptions(monitor, () => {
        followDevices();
        tellListened();
    });
    // a running backup's steps reach its panel and the shell
    const offBackupProgress = backupServiceFor(engine).onProgress((change) => events.deliver(BACKUP_PROGRESS_EVENT, change, null));
    const offBackups = backupServiceFor(engine).onChanged((panelId, target) => events.deliver(BACKUPS_EVENT, { panelId, target }, null));
    // a panel's problems changed: the shell shows them by its name, and its page may follow its own
    const offProblems = problemsFor(engine).onChange((panelId, problems) => events.deliver(PROBLEMS_EVENT, { panelId, problems }, panelId));
    const onPeers = () => events.deliver(PEERS_EVENT, {}, null);
    options.peers?.on("change", onPeers);
    const onShared = (panelId: string) => events.deliver(SHARED_EVENT, { panelId }, null);
    options.peers?.on("shared", onShared);
    const offDataDeleted = engine.onPanelDataDeleted((panelId) => options.peers?.clearShared(panelId));
    // several at once (every service starting) are said once
    let panelsTimer: ReturnType<typeof setTimeout> | null = null;
    const offPanels = engine.onPanelsChanged(() => {
        panelsTimer ??= setTimeout(() => {
            panelsTimer = null;
            events.deliver(PANELS_EVENT, {}, null);
        }, PANELS_SAID_AFTER_MS);
        unrefTimer(panelsTimer);
    });
    // Paperboard's own blocks, beside the paired computers they speak of
    const self = options.peers && options.keeper
        ? startSelfBlocks({ engine, peers: options.peers, keeper: options.keeper }, {
              register: async (panelId, blocks) => blocksRegistry.host(panelId, blocks),
              unregister: async (panelId, entry) => blocksRegistry.unhost(panelId, entry),
              emit: async (panelId, entry, payload) => events.deliver(`blocks:${panelId}:${entry}`, payload, null),
              listened: (panelId, heard) => {
                  const hearers = listenedHere.get(panelId) ?? new Set();
                  listenedHere.set(panelId, hearers.add(heard));
                  heard(listened.get(panelId) ?? []);
                  return () => void hearers.delete(heard);
              },
          })
        : null;
    self?.ready.catch((err: unknown) => logger.error("[Blocks] Paperboard's own blocks couldn't be registered:", err));
    wss.options.maxPayload = Math.min(wss.options.maxPayload ?? MAX_WS_PAYLOAD, MAX_WS_PAYLOAD);
    const revokeSockets = (sockets?: Set<WebSocket>) => {
        for (const socket of sockets ?? []) {
            events.forget(socket);
            socket.close(4401, "Credential revoked");
        }
    };
    const offRevocations = identities.watchRevocations(auth, revokeSockets);
    wss.once("close", () => {
        offRevocations();
        offBackupProgress();
        offBackups();
        offProblems();
        // events.clear() below lets the devices go
        options.peers?.off("change", onPeers);
        options.peers?.off("shared", onShared);
        offDataDeleted();
        offPanels();
        self?.stop();
        blocksRegistry.unhost(CORE_BLOCKS_PANEL);
        if (panelsTimer) clearTimeout(panelsTimer);
        identities.clear();
        events.clear();
        monitor.clear();
    });

    // tunnels reach the computers on the shared list, by the id every computer knows them by
    const peers = options.peers;
    const tunnelOptions: TunnelOptions = peers
        ? { ...options, listed: (id) => peers.remote(id), down: (id) => peers.isDown(id), missed: (id, why) => peers.missed(id, why) }
        : options;

    wss.on("connection", (ws, req) => {
        // Parser errors happen before a message event; contain them here.
        ws.on("error", (err) => {
            logger.warn("[ws] connection refused/closed after socket error:", err.message);
            ws.terminate();
        });
        if (wss.clients.size > MAX_CONNECTIONS) {
            ws.close(4429, "Connection limit reached");
            return;
        }
        const origin = (req.headers.origin || "").toLowerCase();
        // absent Origin is a non-browser client, browsers always send one
        if (origin && !isAllowedOrigin(origin)) {
            ws.close(4403, "Forbidden Origin");
            return;
        }

        let inFlight = 0;
        // the requests running for this socket, by their id: a "cancel" frame aborts one
        const requests = new Map<unknown, AbortController>();
        let releasePreAuth: (() => void) | null = null;
        if (!auth.noAuth) {
            releasePreAuth = identities.admitPreAuth(String(req?.socket?.remoteAddress ?? ""));
            if (!releasePreAuth) {
                ws.close(4429, "Connection limit reached");
                return;
            }
        }
        let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
        const identity = new SocketIdentity(ws, identities, Boolean(auth.noAuth), () => {
            clearTimeout(handshakeTimer);
            releasePreAuth?.();
        });
        // the handshake window is the caller's: while this daemon starts and
        // holds the other computers' tokens, its own wait doesn't count against
        // them (a 4401 tells a computer its credential was refused, and it stops)
        void auth.peersLetIn().then(() => {
            if (identity.authenticated || ws.readyState !== WebSocket.OPEN) return;
            handshakeTimer = setTimeout(() => {
                if (!identity.authenticated) ws.close(4401, "Authentication timed out");
            }, HANDSHAKE_TIMEOUT_MS);
            handshakeTimer.unref?.();
        });
        const tunnels = socketTunnels(ws, identity, tunnelOptions);

        const sendEvent: RpcContext["sendEvent"] = (event, payload) => {
            if (!sendBounded(ws, JSON.stringify({ type: "event", event, payload }))) {
                ws.close(4429, "Slow event consumer");
            }
        };

        const isOwnHost = () => {
            const hostToken = options.staticToken;
            return !!hostToken && !!identity.token && identity.panelId === null &&
                identity.relayTo === null && secretsMatch(identity.token, hostToken);
        };

        const broadcastEvent: RpcContext["broadcastEvent"] = (event, payload) => events.deliver(event, payload, identity.panelId);

        ws.on("close", () => {
            clearTimeout(handshakeTimer);
            releasePreAuth?.();
            identity.unindex();
            events.forget(ws);
            monitor.unsubscribe(ws);
            engine.detachStreams(ws);
            if (blocksRegistry.handleSocketClose(ws)) {
                broadcastEvent("blocks:registry-updated", { type: "socket:closed" });
            }
            // the socket is dead: close upstreams, notify no one
            tunnels.closeAll();
        });

        ws.on("message", async (raw) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (identity.authenticated && identity.token && !auth.verifyToken(identity.token)) {
                ws.close(4401, "Credential revoked");
                return;
            }
            if (inFlight >= MAX_IN_FLIGHT_PER_SOCKET || inFlightTotal >= 4096) {
                ws.close(4429, "Too many concurrent requests");
                return;
            }
            inFlight++;
            inFlightTotal++;
            // kept for the catch below so failures always answer
            let failedId: unknown = null;
            let failedAction: string | null = null;
            // records this request's answer for the monitor, once; null
            // while nobody watches, so an unwatched daemon builds nothing
            let tapAnswer: ((error?: string, code?: string) => void) | null = null;
            // this request's id while it can be cancelled, and what cancels it
            let cancelled: unknown = undefined;
            const cancel = new AbortController();
            try {
                const maybe: unknown = JSON.parse(raw.toString("utf8"));

                // replies from background services — only from authenticated
                // sockets, so an unauthenticated LAN peer cannot inject
                // results into another socket's pending calls
                if (isRecord(maybe) && maybe.type === "action_reply") {
                    if (!identity.authenticated) {
                        logger.debug("[ws] dropping pre-auth action_reply frame");
                        return;
                    }
                    if (typeof maybe.callId === "string") {
                        blocksRegistry.handleReply(maybe.callId, maybe.result, maybe.error != null ? String(maybe.error) : undefined, ws);
                    }
                    return;
                }
                // the caller stopped waiting for one of its requests: what can stop of it does
                if (isRecord(maybe) && maybe.type === "cancel") {
                    requests.get(maybe.id)?.abort(new Error("The caller stopped waiting for it"));
                    return;
                }
                if (isRecord(maybe) && maybe.type === "action_progress") {
                    if (!identity.authenticated) {
                        logger.debug("[ws] dropping pre-auth action_progress frame");
                        return;
                    }
                    if (typeof maybe.callId === "string") blocksRegistry.handleProgress(maybe.callId, maybe.progress, ws);
                    return;
                }

                if (tunnels.handleFrame(maybe)) return;

                if (!isRecord(maybe)) throw invalidParams("a frame is an object");
                failedId = maybe.id ?? null;
                const { id, action, params } = maybe;
                failedAction = typeof action === "string" ? action : null;
                if (monitor.active) {
                    const at = Date.now();
                    const started = performance.now();
                    tapAnswer = (error, code) => {
                        tapAnswer = null;
                        monitor.rpc({ panel: identity.panelId, method: action, params, at, started, error: error ?? undefined, code });
                    };
                }

                const send = (rid: unknown, result: unknown, error?: string, code?: string) => {
                    if (rid === id) tapAnswer?.(error, code);
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: "response", id: rid, result, error, ...(code ? { code } : {}) }));
                    }
                };
                const reply = (result: unknown, error?: string, code?: string) => send(id, result, error, code);

                if (id !== undefined && id !== null) {
                    requests.set(id, cancel);
                    cancelled = id;
                }
                const rpcCtx: RpcContext = {
                    signal: cancel.signal,
                    wss,
                    ws,
                    engine,
                    auth,
                    callerPanelId: () => identity.panelId,
                    callerToken: () => identity.token,
                    isOwnHost,
                    viaCloud: identity.viaCloud,
                    remoteAddress: String(req?.socket?.remoteAddress ?? ""),
                    peers: options.peers ?? null,
                    keeper: options.keeper ?? null,
                    networkOpen: () => options.networkOpen?.() ?? false,
                    exitForUpdate: options.exitForUpdate ?? null,
                    sendEvent,
                    broadcastEvent,
                    listened: (panelId) => listened.get(panelId) ?? [],
                    reply: send,
                };

                // protocol version: warn-once per socket for frameless
                // clients, refuse hard mismatches with a typed error
                const frameParams = isRecord(params) ? params : {};
                if (frameParams.v !== undefined && frameParams.v !== PROTOCOL_VERSION) {
                    reply(
                        null,
                        `Protocol version mismatch: daemon speaks ${PROTOCOL_VERSION}, client offered ${String(frameParams.v)}`,
                        ErrorCode.BAD_PROTOCOL,
                    );
                    return;
                }

                // a tunnel a Cloud session opened asks only what Cloud may, auth included
                if (identity.viaCloud && !cloudAllows(action)) {
                    reply(null, remoteRefusalReason(String(action)), ErrorCode.FORBIDDEN);
                    return;
                }
                if (await handleAuth(action, params, { ws, auth, identity, remoteAddress: req?.socket?.remoteAddress, certificate: () => servedCertificate(req), reply, revokeSockets, peers: options.peers })) return;

                if (action === "events:subscribe") {
                    reply({ success: true, count: events.subscribe(ws, readParams(action, params).events) });
                    return;
                }

                // the traffic monitor sees every panel's calls, so it is for
                // this computer's own host credential (local/crane.json)
                // only: never a panel, a relay, or a paired computer's token
                if (action === MONITOR_SUBSCRIBE) {
                    if (!isOwnHost()) {
                        reply(null, `${MONITOR_SUBSCRIBE} needs this computer's own host credential (local/crane.json)`, ErrorCode.FORBIDDEN);
                        return;
                    }
                    const panelId = frameParams.panelId === undefined ? null : readValue(panelIdShape(), frameParams.panelId, "panelId");
                    reply({ success: true, protocol: MONITOR_PROTOCOL });
                    monitor.subscribe(ws, panelId);
                    return;
                }
                if (action === MONITOR_UNSUBSCRIBE) {
                    monitor.unsubscribe(ws);
                    reply({ success: true });
                    return;
                }

                if (await dispatch(action, id, params, rpcCtx)) return;
                reply(null, `Unknown action: ${action}`, ErrorCode.NOT_FOUND);
            } catch (err) {
                // always answer with a sanitized message, never a stack.
                // malformed calls (PaperAPI's protocol/rpc.ts shapes) get a typed
                // INVALID_PARAMS; everything else is INTERNAL.
                try {
                    const error = `Request failed: ${errorMessage(err) || "internal error"}`;
                    const code = rpcErrorCode(err);
                    tapAnswer?.(error, code);
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(
                            JSON.stringify({
                                type: "response",
                                id: failedId,
                                result: null,
                                error,
                                code,
                            }),
                        );
                    }
                } catch (replyErr) {
                    logger.debug("[Paperboard Server:RPC] error reply failed:", replyErr);
                }
                const failed = `[Paperboard Server:RPC] ${failedAction === null ? "a frame" : logText(failedAction)} failed:`;
                const reason = logText(errorMessage(err) || String(err));
                // a socket that hasn't signed in may be anyone who reaches the
                // port: its junk is answered, never written to this computer's log
                // a request its caller stopped failed because it was asked to; any other failure after the stop is still logged
                const stopped = cancel.signal.aborted && (err === cancel.signal.reason || (err instanceof Error && err.cause === cancel.signal.reason));
                if (identity.authenticated && !stopped) logger.error(failed, reason);
                else logger.debug(failed, reason);
                if (err instanceof SyntaxError) ws.close(1007, "Malformed RPC frame");
            } finally {
                if (cancelled !== undefined) requests.delete(cancelled);
                inFlight--;
                inFlightTotal--;
            }
        });
    });

    const openRemoteChannel: WebSocketServerHandle["openRemoteChannel"] = (peer, principal) => {
        // Explicit in-process channel for a passkey-authenticated remote operator:
        // never holds a bearer token and is never isOwnHost(). Its tunnels reach
        // the mesh's other computers as panels' do, each narrowed to what Cloud
        // may ask there too (auth:cloud), and to its panel when it has one.
        const emitter = new EventEmitter();
        let closed = false;
        let scopedPanelId: string | null = principal.panelId ?? null;
        let inFlight = 0;
        const requests = new Map<unknown, AbortController>();

        const teardown = (reason = "Remote channel closed") => {
            if (closed) return;
            closed = true;
            virtualWs.readyState = WebSocket.CLOSED;
            for (const controller of requests.values()) controller.abort(new Error(reason));
            requests.clear();
            events.forget(virtualWs);
            engine.detachStreams(virtualWs);
            tunnels.closeAll();
            if (blocksRegistry.handleSocketClose(virtualWs)) {
                events.deliver("blocks:registry-updated", { type: "socket:closed" }, scopedPanelId);
            }
            emitter.emit("close");
            peer.closed(reason);
        };

        const virtualWs = Object.assign(emitter, {
            readyState: WebSocket.OPEN as number,
            bufferedAmount: 0,
            send(payload: string) {
                if (!closed) peer.send(payload);
            },
            close(_code?: number, reason?: string | Buffer) {
                teardown(typeof reason === "string" ? reason : reason?.toString("utf8") || "Remote channel closed");
            },
        }) as unknown as WebSocket & { readyState: number };
        const tunnels = socketTunnels(virtualWs, { authenticated: true, get panelId() { return scopedPanelId; }, relayTo: null, viaCloud: true }, tunnelOptions);

        const sendEvent: RpcContext["sendEvent"] = (event, payload) => {
            if (!closed) peer.send(JSON.stringify({ type: "event", event, payload }));
        };
        const broadcastEvent: RpcContext["broadcastEvent"] = (event, payload) => events.deliver(event, payload, scopedPanelId);

        const handleRaw = async (raw: string) => {
            if (closed) return;
            if (inFlight >= MAX_IN_FLIGHT_PER_SOCKET || inFlightTotal >= 4096) {
                teardown("Too many concurrent requests");
                return;
            }
            inFlight++;
            inFlightTotal++;
            let failedId: unknown = null;
            let failedAction: string | null = null;
            let cancelled: unknown = undefined;
            const cancel = new AbortController();
            try {
                const maybe: unknown = JSON.parse(raw);

                if (tunnels.handleFrame(maybe)) return;

                if (isRecord(maybe) && maybe.type === "action_reply") {
                    if (typeof maybe.callId === "string") {
                        blocksRegistry.handleReply(maybe.callId, maybe.result, maybe.error != null ? String(maybe.error) : undefined, virtualWs);
                    }
                    return;
                }
                if (isRecord(maybe) && maybe.type === "cancel") {
                    requests.get(maybe.id)?.abort(new Error("The caller stopped waiting for it"));
                    return;
                }
                if (isRecord(maybe) && maybe.type === "action_progress") {
                    if (typeof maybe.callId === "string") blocksRegistry.handleProgress(maybe.callId, maybe.progress, virtualWs);
                    return;
                }

                if (!isRecord(maybe)) throw invalidParams("a frame is an object");
                failedId = maybe.id ?? null;
                const { id, action, params } = maybe;
                failedAction = typeof action === "string" ? action : null;

                const send = (rid: unknown, result: unknown, error?: string, code?: string) => {
                    if (!closed) {
                        peer.send(JSON.stringify({ type: "response", id: rid, result, error, ...(code ? { code } : {}) }));
                    }
                };
                const reply = (result: unknown, error?: string, code?: string) => send(id, result, error, code);

                if (id !== undefined && id !== null) {
                    requests.set(id, cancel);
                    cancelled = id;
                }

                const frameParams = isRecord(params) ? params : {};
                if (frameParams.v !== undefined && frameParams.v !== PROTOCOL_VERSION) {
                    reply(
                        null,
                        `Protocol version mismatch: daemon speaks ${PROTOCOL_VERSION}, client offered ${String(frameParams.v)}`,
                        ErrorCode.BAD_PROTOCOL,
                    );
                    return;
                }

                if (action === "auth:verify") {
                    // Remote operator is already passkey-authenticated; never touches or inserts the host bearer.
                    reply({ success: true, ...(scopedPanelId === null ? await remoteComputerFacts(options.peers) : {}) });
                    return;
                }

                if (action === "auth:scope") {
                    requireHost(scopedPanelId, action);
                    scopedPanelId = readParams(action, params).panelId;
                    reply({ success: true });
                    return;
                }

                if (action === "events:subscribe") {
                    reply({ success: true, count: events.subscribe(virtualWs, readParams(action, params).events) });
                    return;
                }

                const rpcCtx: RpcContext = {
                    signal: cancel.signal,
                    wss,
                    ws: virtualWs,
                    engine,
                    auth,
                    callerPanelId: () => scopedPanelId,
                    callerToken: () => null,
                    isOwnHost: () => false,
                    viaCloud: true,
                    remoteAddress: "cloud-remote",
                    peers: options.peers ?? null,
                    keeper: options.keeper ?? null,
                    networkOpen: () => options.networkOpen?.() ?? false,
                    exitForUpdate: null,
                    sendEvent,
                    broadcastEvent,
                    listened: (panelId) => listened.get(panelId) ?? [],
                    reply: send,
                };

                if (await dispatch(action, id, params, rpcCtx)) return;
                reply(null, `Unknown action: ${String(action)}`, ErrorCode.NOT_FOUND);
            } catch (err) {
                try {
                    const error = `Request failed: ${errorMessage(err) || "internal error"}`;
                    const code = rpcErrorCode(err);
                    if (!closed) {
                        peer.send(JSON.stringify({ type: "response", id: failedId, result: null, error, code }));
                    }
                } catch (replyErr) {
                    logger.debug("[Paperboard Server:RemoteRPC] error reply failed:", replyErr);
                }
                const stopped = cancel.signal.aborted && (err === cancel.signal.reason || (err instanceof Error && err.cause === cancel.signal.reason));
                if (!stopped) {
                    logger.error(`[Paperboard Server:RemoteRPC] ${failedAction === null ? "a frame" : logText(failedAction)} failed:`, logText(errorMessage(err) || String(err)));
                }
                if (err instanceof SyntaxError) teardown("Malformed RPC frame");
            } finally {
                if (cancelled !== undefined) requests.delete(cancelled);
                inFlight--;
                inFlightTotal--;
            }
        };

        return {
            send: (raw: string) => {
                if (!closed) void handleRaw(raw);
            },
            close: (reason?: string) => teardown(reason),
        };
    };

    return { openRemoteChannel };
}
