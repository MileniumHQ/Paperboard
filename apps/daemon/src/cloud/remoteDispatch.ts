// Remote operator dispatch: every request from an E2E passkey session runs
// under an explicit remote principal — never with the host bearer token.
// Credential minting, pairing, trust management, arbitrary proxying and
// delegation are denied here (including nested/tunneled frames), normal panel
// scope checks stay in force, and HTTP through the tunnel serves only
// normalized panel asset reads with fixed headers and no redirects.

import * as fs from "fs";
import * as path from "path";
import { decode, object, optional, parseJson, SESSION_MAX_FRAME_BYTES, text } from "@mileniumhq/paperapi/cloud/trust";
import { lookupMime } from "../core/mime";
import { isMissingPathError } from "../core/pathContainment";
import { unrefTimer } from "../core/storage";
import { decodePathSegments, resolveLocalPanelFile } from "../panels/panelAssets";
import { buildPanelCsp } from "../panels/panelNet";
import type { CraneStream, CraneStreamPeer, RelayTunnelHandlers, TunnelHttpRequest, TunnelHttpResponse, TunnelRpcRequest, TunnelRpcResponse } from "./relayClient";

/**
 * Largest raw asset body carried in one encrypted HTTP response frame.
 * Sized so base64 encoding plus the JSON wrapper stays inside SESSION_MAX_FRAME_BYTES.
 */
export const MAX_TUNNEL_HTTP_BODY = Math.floor(((SESSION_MAX_FRAME_BYTES - 8192) * 3) / 4);

const REMOTE_RPC_TIMEOUT_MS = 30_000;
const MAX_IF_NONE_MATCH_LENGTH = 512;

/**
 * Explicit principal for an authenticated remote passkey session.
 * Never carries a host bearer token and is never `isOwnHost()`.
 */
export interface RemoteOperatorPrincipal {
    readonly kind: "remote_operator";
    /** Optional permanent panel scope (same boundary as auth:scope). */
    readonly panelId?: string | null;
}

/** An in-process RPC channel opened by the WebSocket server for a remote principal. */
export interface RemoteRpcChannel {
    send(raw: string): void;
    close(reason?: string): void;
}

export type OpenRemoteChannel = (
    peer: CraneStreamPeer,
    principal: RemoteOperatorPrincipal,
) => RemoteRpcChannel;

/** Actions a remote operator may never invoke: credential minting, pairing, trust management, proxying, delegation. */
export const DENIED_REMOTE_ACTIONS = new Set<string>([
    // Credential minting and revocation
    "auth:panel-token",
    "auth:revoke-self",
    "backup:location-secrets",
    // Pairing
    "auth:pair",
    "auth:pair-begin",
    "system:pairing-start",
    "system:pairing-cancel",
    "system:pairing-status",
    // Trust management and host-only lifecycle
    "system:update",
    "system:close-all",
    "monitor:subscribe",
    "monitor:unsubscribe",
    // Arbitrary proxying and delegation
    "remote:open",
    "remote:close",
    "tunnel",
    "mcp:message",
]);

/** Action prefixes denied to remote operators (all peer pairing/trust management). */
const DENIED_REMOTE_PREFIXES = ["peer:"] as const;

/** Only auth:verify (no-op identity handshake) and auth:scope (narrowing) are allowed under auth:. */
const ALLOWED_REMOTE_AUTH_ACTIONS = new Set<string>(["auth:verify", "auth:scope"]);

/** Top-level WS frame types denied to remote operators (prevents nested/proxied tunnels). */
export const DENIED_REMOTE_FRAME_TYPES = new Set<string>(["remote:open", "remote:close", "tunnel"]);

/** True when an RPC action is denied to a remote operator principal. Fails closed on non-strings. */
export function isDeniedRemoteAction(action: unknown): boolean {
    if (typeof action !== "string" || action.length === 0) return true;
    if (DENIED_REMOTE_ACTIONS.has(action)) return true;
    if (action.startsWith("auth:") && !ALLOWED_REMOTE_AUTH_ACTIONS.has(action)) return true;
    if (DENIED_REMOTE_PREFIXES.some((prefix) => action.startsWith(prefix))) return true;
    return false;
}

/** True when a raw WS frame `type` is denied to a remote operator principal. */
export function isDeniedRemoteFrameType(type: unknown): boolean {
    return typeof type === "string" && DENIED_REMOTE_FRAME_TYPES.has(type);
}

/** Human-readable refusal message for a denied remote action or frame type. */
export function remoteRefusalReason(actionOrType: string): string {
    return `${actionOrType} isn't available over Paperboard Cloud`;
}

function plainResponse(status: number, text: string, extraHeaders?: Record<string, string>): TunnelHttpResponse {
    return {
        status,
        headers: {
            "content-type": "text/plain",
            "x-content-type-options": "nosniff",
            ...extraHeaders,
        },
        bodyBase64: Buffer.from(text, "utf8").toString("base64"),
    };
}

function readIfNoneMatch(headers: Record<string, string>): string | null {
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === "if-none-match" && typeof value === "string") {
            return value.length <= MAX_IF_NONE_MATCH_LENGTH ? value : null;
        }
    }
    return null;
}

/**
 * Restricted HTTP asset handler for the E2E tunnel.
 * - Only GET and HEAD are allowed.
 * - Only normalized `/panel/<panelId>/<subpath>` routes are allowed (no query/hash, no traversal, no `/cloud/`, `/dav/`, `/mcp`, etc.).
 * - Only `if-none-match` is read from request headers; response headers are fixed.
 * - Reads directly from disk via `resolveLocalPanelFile` — no loopback proxy, no host bearer, no redirects.
 */
export async function dispatchRemoteAssetHttp(
    panelsDir: string,
    req: TunnelHttpRequest,
): Promise<TunnelHttpResponse> {
    const method = (req.method || "").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
        return plainResponse(405, "Method Not Allowed", { allow: "GET, HEAD" });
    }
    if (
        typeof req.path !== "string" ||
        !req.path.startsWith("/") ||
        req.path.startsWith("//") ||
        req.path.includes("\\") ||
        req.path.includes("\0")
    ) {
        return plainResponse(403, "Forbidden");
    }

    let url: URL;
    try {
        url = new URL(req.path, "http://remote.invalid");
    } catch {
        // quiet: malformed request path is refused with 400
        return plainResponse(400, "Bad Request");
    }
    if (url.origin !== "http://remote.invalid" || url.search !== "" || url.hash !== "") {
        return plainResponse(403, "Forbidden");
    }
    if (!url.pathname.startsWith("/panel/")) {
        return plainResponse(403, "Forbidden");
    }

    const parts = decodePathSegments(url.pathname.slice("/panel/".length));
    if (!parts || parts.length === 0) {
        return plainResponse(400, "Malformed panel file path");
    }
    const panelId = parts[0]!;
    const subPath = parts.slice(1).join("/") || "index.html";

    const resolution = resolveLocalPanelFile(panelsDir, panelId, subPath);
    if (resolution.kind === "invalid") return plainResponse(400, "Invalid panel id");
    if (resolution.kind === "not-found") return plainResponse(404, "File Not Found");
    if (resolution.kind === "forbidden") return plainResponse(403, "Forbidden");

    const filePath = resolution.file;
    const ext = path.extname(filePath).toLowerCase();

    let fd: number;
    try {
        fd = fs.openSync(filePath, "r");
    } catch (err) {
        if (isMissingPathError(err)) return plainResponse(404, "File Not Found");
        throw err;
    }

    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) return plainResponse(404, "File Not Found");
        if (stat.size > MAX_TUNNEL_HTTP_BODY) {
            return plainResponse(413, "This asset is too large to send over Paperboard Cloud");
        }

        const etag = `W/"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
        const ifNoneMatch = readIfNoneMatch(req.headers);
        if (ifNoneMatch && (ifNoneMatch.trim() === "*" || ifNoneMatch.split(",").some((tag) => tag.trim() === etag))) {
            return {
                status: 304,
                headers: {
                    etag,
                    "cache-control": "no-cache",
                    "x-content-type-options": "nosniff",
                },
            };
        }

        const headers: Record<string, string> = {
            "content-type": lookupMime(ext),
            "content-length": String(stat.size),
            "x-content-type-options": "nosniff",
            "cache-control": "no-cache",
            etag,
            "last-modified": stat.mtime.toUTCString(),
        };
        if (ext === ".html") {
            headers["content-security-policy"] = [buildPanelCsp(), "frame-ancestors 'none'"].join("; ");
        }

        if (method === "HEAD") {
            return { status: 200, headers };
        }

        const buf = Buffer.allocUnsafe(stat.size);
        let offset = 0;
        while (offset < stat.size) {
            const read = fs.readSync(fd, buf, offset, stat.size - offset, offset);
            if (read === 0) break;
            offset += read;
        }
        const slice = offset === stat.size ? buf : buf.subarray(0, offset);
        return {
            status: 200,
            headers: { ...headers, "content-length": String(slice.length) },
            bodyBase64: slice.length > 0 ? slice.toString("base64") : undefined,
        };
    } finally {
        try {
            fs.closeSync(fd);
        } catch {
            // quiet: best-effort fd close
        }
    }
}

const rpcResponseCodec = object({
    type: optional(text(32)),
    id: (v: unknown) => v,
    result: optional((v: unknown) => v),
    error: optional(text(4096, 0)),
    code: optional(text(64, 0)),
});

/**
 * Dispatches one RPC request through the explicit remote operator principal.
 * Denied methods are refused synchronously before opening any channel.
 */
export function dispatchRemoteRpc(
    openRemoteChannel: OpenRemoteChannel,
    req: TunnelRpcRequest,
    principal: RemoteOperatorPrincipal = { kind: "remote_operator" },
    timeoutMs: number = REMOTE_RPC_TIMEOUT_MS,
): Promise<TunnelRpcResponse> {
    if (isDeniedRemoteAction(req.method)) {
        return Promise.resolve({
            error: { code: "FORBIDDEN", message: remoteRefusalReason(String(req.method)) },
        });
    }

    return new Promise<TunnelRpcResponse>((resolve) => {
        let settled = false;
        let channel: RemoteRpcChannel | null = null;
        const finish = (answer: TunnelRpcResponse) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            channel?.close("RPC complete");
            resolve(answer);
        };

        const timer = setTimeout(() => {
            finish({ error: { code: "TIMEOUT", message: `RPC ${req.method} timed out` } });
        }, timeoutMs);
        unrefTimer(timer);

        channel = openRemoteChannel(
            {
                send: (raw) => {
                    try {
                        const msg = decode(rpcResponseCodec, parseJson(raw, SESSION_MAX_FRAME_BYTES, "rpc"), "rpc");
                        if (msg.id !== req.id) return;
                        if (msg.error) {
                            finish({ error: { code: msg.code ?? "RPC_ERROR", message: msg.error } });
                        } else {
                            finish({ result: msg.result });
                        }
                    } catch {
                        // quiet: ignore non-JSON or unrelated frames from internal channel
                    }
                },
                closed: (reason) => {
                    finish({ error: { code: "CONNECTION_CLOSED", message: reason || "Remote channel closed" } });
                },
            },
            principal,
        );

        channel.send(JSON.stringify({ id: req.id, action: req.method, params: req.params ?? {} }));
    });
}

export interface CreateRemoteTunnelHandlersOptions {
    /** Directory containing installed panels (`engine.resolvePath("panels")`). */
    panelsDir: string;
    /** In-process remote channel opener returned by `setupWebSocketServer`. */
    openRemoteChannel: OpenRemoteChannel;
    /** Optional timeout for one-shot RPC calls. */
    rpcTimeoutMs?: number;
}

/**
 * Builds the `RelayTunnelHandlers` for an authenticated remote passkey session.
 * Never touches or proxies the host bearer token.
 */
export function createRemoteTunnelHandlers(opts: CreateRemoteTunnelHandlersOptions): RelayTunnelHandlers {
    const principal: RemoteOperatorPrincipal = { kind: "remote_operator" };
    return {
        onCraneStream: (peer: CraneStreamPeer): CraneStream => opts.openRemoteChannel(peer, principal),
        onRpcRequest: (req: TunnelRpcRequest) => dispatchRemoteRpc(opts.openRemoteChannel, req, principal, opts.rpcTimeoutMs),
        onHttpRequest: (req: TunnelHttpRequest) => dispatchRemoteAssetHttp(opts.panelsDir, req),
    };
}
