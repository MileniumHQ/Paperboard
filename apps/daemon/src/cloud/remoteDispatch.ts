// Remote operator dispatch: every request from an E2E passkey session runs
// under an explicit remote principal — never with the host bearer token.
// The actions the RPC table marks cloud: "deny" (credential minting, pairing,
// trust management, proxying) are refused; a tunnel it opens to another computer
// of the mesh is narrowed the same way there. Normal panel scope checks stay
// in force, and HTTP through the tunnel serves only
// normalized panel asset reads with fixed headers and no redirects: this
// computer's, or another computer's of the mesh, which it brings over.

import * as fs from "fs";
import * as path from "path";
import { decode, object, optional, parseJson, SESSION_MAX_FRAME_BYTES, text } from "@mileniumhq/paperapi/cloud/trust";
import { cloudAllows } from "@mileniumhq/paperapi/protocol";
import { lookupMime } from "../core/mime";
import { isMissingPathError } from "../core/pathContainment";
import { unrefTimer } from "../core/storage";
import { decodePathSegments, resolveLocalPanelFile } from "../panels/panelAssets";
import { buildPanelCsp } from "../panels/panelNet";
import { pinnedRequest, type PinnedResponse } from "../security/pinnedTls";
import { remoteHosts, type RemoteEntry } from "../system/remotes";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import type { CraneStream, CraneStreamPeer, RelayTunnelHandlers, TunnelHttpRequest, TunnelHttpResponse, TunnelRpcRequest, TunnelRpcResponse } from "./relayClient";

/**
 * Largest raw asset body carried in one encrypted HTTP response frame.
 * Sized so base64 encoding plus the JSON wrapper stays inside SESSION_MAX_FRAME_BYTES.
 */
export const MAX_TUNNEL_HTTP_BODY = Math.floor(((SESSION_MAX_FRAME_BYTES - 8192) * 3) / 4);

const REMOTE_RPC_TIMEOUT_MS = 30_000;
// within the browser's own 30 s for the request, the hops to the computer the tunnel reaches included
const PEER_ASSET_TIMEOUT_MS = 20_000;
// an address that hasn't answered by then doesn't hold up the next
const PEER_ASSET_STAGGER_MS = 1_500;
// what passes from another computer's answer: what its own daemon set, never a cookie or a redirect
const PEER_ASSET_HEADERS = ["content-type", "content-length", "cache-control", "etag", "last-modified", "content-security-policy"];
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

/** Human-readable refusal message for an action denied over Cloud. */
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

/** the mesh's other computers, as the shared list has them: the only ones panel files are brought from */
export interface MeshComputers {
    remote(id: string): RemoteEntry | undefined;
}

/**
 * Restricted HTTP asset handler for the E2E tunnel.
 * - Only GET and HEAD are allowed.
 * - Only normalized `/panel/<panelId>/<subpath>` routes are allowed (no query/hash, no traversal, no `/cloud/`, `/dav/`, `/mcp`, etc.),
 *   and `/peer/<computerId>/panel/<panelId>/<subpath>` for a computer on the shared list.
 * - Only `if-none-match` is read from request headers; response headers are fixed.
 * - Reads directly from disk via `resolveLocalPanelFile` — no loopback proxy, no host bearer, no redirects.
 */
export async function dispatchRemoteAssetHttp(
    panelsDir: string,
    mesh: MeshComputers,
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
    if (url.pathname.startsWith("/peer/")) {
        return peerAsset(mesh, method, url.pathname.slice("/peer/".length));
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

/**
 * A panel file of another computer of the mesh, read from its daemon's own
 * `/panel/` route over its pinned certificate with the peer token, as the
 * desktop app's panel protocol reads it. Only computers on the shared list are
 * reached (never one only the app paired), the path is rebuilt from checked
 * segments, nothing the browser sent is passed on, and only the file's own
 * headers come back, with the CSP the serving computer derived for it.
 */
async function peerAsset(mesh: MeshComputers, method: string, encoded: string): Promise<TunnelHttpResponse> {
    const parts = decodePathSegments(encoded);
    if (!parts || parts.length < 3 || parts[1] !== "panel") return plainResponse(400, "Malformed panel file path");
    const [computerId, , panelId, ...rest] = parts as [string, string, string, ...string[]];
    if (!isPanelId(panelId)) return plainResponse(400, "Invalid panel id");
    const subPath = rest.length === 0 || (rest.length === 1 && rest[0] === "") ? ["index.html"] : rest;
    if (subPath.some((segment) => segment === "" || segment === "." || segment === ".." || segment.includes("\0"))) {
        return plainResponse(403, "Forbidden");
    }
    const computer = mesh.remote(computerId);
    if (!computer?.token) return plainResponse(404, "Unknown computer");

    const route = `/panel/${[panelId, ...subPath].map(encodeURIComponent).join("/")}`;
    let res: PinnedResponse;
    try {
        res = await firstAnswer(remoteHosts(computer), (host, signal) => {
            const where = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
            return pinnedRequest(`https://${where}:${computer.port}${route}`, computer.cert, {
                method,
                headers: { Authorization: `Bearer ${computer.token}` },
                timeoutMs: PEER_ASSET_TIMEOUT_MS,
                maxBytes: MAX_TUNNEL_HTTP_BODY,
                signal,
            });
        });
    } catch (err) {
        return plainResponse(502, `${computer.name ?? computerId} didn't answer: ${errorMessage(err)}`);
    }
    if (res.status >= 300 && res.status < 400) return plainResponse(502, `${computer.name ?? computerId} answered with a redirect`);
    const headers: Record<string, string> = { "x-content-type-options": "nosniff" };
    for (const name of PEER_ASSET_HEADERS) {
        const value = res.headers[name];
        if (typeof value === "string") headers[name] = value;
    }
    if (!res.ok) headers["content-type"] = "text/plain";
    return {
        status: res.status,
        headers,
        bodyBase64: method === "GET" && res.body.length > 0 ? res.body.toString("base64") : undefined,
    };
}

/**
 * The first answer from any of a computer's addresses, within
 * PEER_ASSET_TIMEOUT_MS: the next address is asked too once one fails or
 * hasn't answered in PEER_ASSET_STAGGER_MS, and the rest are ended once one
 * answers (any answer is that computer's: its certificate is pinned).
 */
function firstAnswer(hosts: readonly string[], ask: (host: string, signal: AbortSignal) => Promise<PinnedResponse>): Promise<PinnedResponse> {
    const all = [...new Set(hosts)];
    if (all.length === 0) return Promise.reject(new Error("it has no address"));
    const stop = new AbortController();
    return new Promise<PinnedResponse>((resolve, reject) => {
        let next = 0;
        let pending = 0;
        let stagger: ReturnType<typeof setTimeout> | undefined;
        const deadline = setTimeout(() => done(new Error("it took too long")), PEER_ASSET_TIMEOUT_MS);
        const done = (outcome: PinnedResponse | Error) => {
            clearTimeout(deadline);
            clearTimeout(stagger);
            stop.abort();
            if (outcome instanceof Error) reject(outcome);
            else resolve(outcome);
        };
        const askNext = () => {
            clearTimeout(stagger);
            if (stop.signal.aborted || next >= all.length) return;
            const host = all[next++]!;
            pending++;
            // an ask that throws at once fails like one that answered with an error
            Promise.resolve().then(() => ask(host, stop.signal)).then(done, (err: unknown) => {
                // quiet: the next address is asked, and the last failure is answered
                pending--;
                if (next < all.length) askNext();
                else if (pending === 0) done(err instanceof Error ? err : new Error(String(err)));
            });
            if (next < all.length) stagger = setTimeout(askNext, PEER_ASSET_STAGGER_MS);
        };
        askNext();
    });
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
 * An action the RPC table doesn't allow over Cloud is refused before any channel opens.
 */
export function dispatchRemoteRpc(
    openRemoteChannel: OpenRemoteChannel,
    req: TunnelRpcRequest,
    principal: RemoteOperatorPrincipal = { kind: "remote_operator" },
    timeoutMs: number = REMOTE_RPC_TIMEOUT_MS,
): Promise<TunnelRpcResponse> {
    if (!cloudAllows(req.method)) {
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
    /** The mesh's other computers, whose panel files are brought over. */
    mesh: MeshComputers;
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
        onHttpRequest: (req: TunnelHttpRequest) => dispatchRemoteAssetHttp(opts.panelsDir, opts.mesh, req),
    };
}
