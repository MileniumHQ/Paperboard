// Paperboard in the browser: the shell served to the person's own browser
// instead of an Electron window. "Open in Browser" in the tray and `--web`
// open it; `--browser` serves it for development without opening a tab.
// This module is the HTTP host for it and imports nothing from Electron;
// the caller supplies the handlers.
//
// Sign-in (browserSessions.ts): Paperboard opens a link that works once,
// for a few minutes, and that gives the browser a session cookie. Without
// that cookie nothing but the signed-out page and the shell's own static
// files is served: no bridge, no events, no panels, no crane credentials.
// The cookie reaches every port on localhost, so whoever listens on another
// one gets it too. The bridge (/_shell/*) and panel documents, which carry
// the panel's daemon token, also need the session's bridge key, which sign-in
// hands the shell in the URL fragment and the shell keeps where only this
// origin reads it (src/shared/browserBridgeKey.ts). Signing out needs only
// the cookie: it takes access away.
//
// Everything is on one origin, as on Paperboard web; panels are trusted
// and share it:
//   shell   http://localhost:<port>/
//   panels  http://localhost:<port>/_panel/<computerId>/<panelId>/
//
// It binds to 127.0.0.1 only. The Host header must be ours (DNS-rebinding
// defense), and the shell bridge must carry the exact shell Origin, so
// another site's page cannot drive it even with the cookie attached.
import * as http from "http";
import type { Duplex, Readable } from "stream";
import { pipeline } from "stream/promises";
import { PANEL_PATH_ROOT, parsePanelPath } from "@mileniumhq/paperapi/panelPath";
import { logger } from "daemon/core/logger";
import type { BrowserSessions } from "./browserSessions";
import { readShellFile } from "./shellAssets";
import type { ShellServer } from "./communication/shellServer";
import type { ShellPush } from "../shared/shellContract";
import { BRIDGE_KEY_HEADER, BRIDGE_KEY_PARAM } from "../shared/browserBridgeKey";

// Every browser resolves localhost to this machine, Safari included, and
// treats it as a secure context.
export const BROWSER_HOST_NAME = "localhost";
// the page a browser without a session lands on
export const SIGNED_OUT_PAGE = "/signed-out.html";
export const SIGN_IN_PATH = "/_shell/sign-in";

// a Host header that names this machine some other way than our canonical
// name; the request is sent to the canonical origin, the one the bridge's
// Origin check and the session cookie expect
function isLoopbackAlias(host: string): boolean {
    const bare = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    return bare === "127.0.0.1" || bare === "::1" || bare === "paperboard.localhost";
}

// Cookies ignore ports, so each port gets its own name: the installed app
// and a development build on another port keep separate sessions. The name
// doesn't keep other ports from receiving it; the bridge key does that.
export const sessionCookieName = (port: number) => `pb_session_${port}`;

function readCookie(req: http.IncomingMessage, name: string): string | undefined {
    const header = req.headers.cookie;
    if (!header) return undefined;
    for (const part of header.split(";")) {
        const eq = part.indexOf("=");
        if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return undefined;
}

// bounds: tabs listening for pushes, bridge bodies
export const MAX_EVENT_CLIENTS = 16;
export const MAX_BRIDGE_BODY_BYTES = 64 * 1024;
// a tab that stops reading its stream is dropped, not buffered without bound
const MAX_EVENT_BACKLOG_BYTES = 1024 * 1024;
const EVENT_HEARTBEAT_MS = 25_000;

export interface BrowserHostOptions {
    // 0 picks a free port
    port: number;
    sessions: BrowserSessions;
    // built renderer (out/renderer); ignored when rendererDevUrl is set
    rendererDir?: string;
    // dev: proxy shell documents to the renderer dev server
    rendererDevUrl?: string;
    // the calls and sends the shell makes, read against the contract
    shell: ShellServer<void>;
    // `credential`: the answer holds the panel's daemon token
    servePanel: (computerId: string, panelId: string, pathname: string) => Promise<{ answer: Response; credential: boolean }>;
    // a panel's save and open dialogs run in the browser; these move the
    // bytes. Failures throw an error carrying a `code` the renderer reports.
    panelFiles?: {
        stat(args: unknown): Promise<{ size: number }>;
        read(args: unknown): Promise<{ size: number; body: Readable }>;
        write(args: unknown, body: Readable, size: number): Promise<unknown>;
    };
}

export interface BrowserHost {
    readonly port: number;
    readonly origin: string;
    /** a link that signs one browser in, once, for the next few minutes */
    signInUrl(): string;
    push(channel: ShellPush, payload: unknown): void;
    close(): Promise<void>;
}

// types a browser renders as a page with scripts when opened directly
const DOCUMENT_TYPE = /^\s*(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|[^;]*\+xml)\s*(;|$)/i;

class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

function readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BRIDGE_BODY_BYTES) {
                reject(new HttpError(413, "Request body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

function parseJson(text: string, what: string): unknown {
    try {
        return JSON.parse(text);
    } catch (err) {
        throw new HttpError(400, `Invalid ${what}: ${String(err)}`);
    }
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
    const body = await readBody(req);
    return body === "" ? undefined : parseJson(body, "JSON body");
}

function sendText(res: http.ServerResponse, status: number, text: string, extra: Record<string, string> = {}) {
    res.writeHead(status, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...extra,
    });
    res.end(text);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify(body));
}


export function startBrowserHost(opts: BrowserHostOptions): Promise<BrowserHost> {
    // each tab's events stream, by the session it was opened with: one whose
    // session ended (signed out in another tab, or expired) is closed, and
    // the tab finds itself signed out
    const eventClients = new Map<http.ServerResponse, string | undefined>();
    let port = 0;
    let shellHost = "";
    let origin = "";
    let closed = false;

    const sessionToken = (req: http.IncomingMessage) => readCookie(req, sessionCookieName(port));
    const signedIn = (req: http.IncomingMessage) => opts.sessions.isSignedIn(sessionToken(req));
    const assertSignedIn = (req: http.IncomingMessage) => {
        if (!signedIn(req)) {
            throw new HttpError(401, "Sign in to Paperboard in the browser: open it from Paperboard (Open in Browser in its tray menu, or paperboard --web).");
        }
    };
    // the cookie and the session's own bridge key: what the cookie alone,
    // which other localhost ports receive too, can't reach
    const assertBridgeKey = (
        req: http.IncomingMessage,
        bridgeKey: unknown,
        refusal = "This tab isn't signed in to Paperboard: open it again from Paperboard (Open in Browser in its tray menu, or paperboard --web).",
    ) => {
        if (!opts.sessions.canUseBridge(sessionToken(req), bridgeKey)) throw new HttpError(401, refusal);
    };
    const redirect = (res: http.ServerResponse, status: 302 | 303, location: string, extra: Record<string, string> = {}) => {
        res.writeHead(status, { location, "cache-control": "no-store", ...extra });
        res.end();
    };

    // GET /_shell/sign-in?link=<token>: the link Paperboard opened. It works
    // once; the browser keeps a session cookie and lands on the shell with
    // the link gone from its address bar. The bridge key rides in the
    // fragment, which the browser never sends to any server; the shell takes
    // it out of the address bar.
    const handleSignIn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
        const signed = opts.sessions.redeemSignInLink(url.searchParams.get("link"));
        if (!signed) {
            logger.warn("[BrowserHost] a sign-in link was refused: unknown, used, or expired");
            return redirect(res, 303, `${SIGNED_OUT_PAGE}?reason=link`);
        }
        const maxAge = Math.floor((signed.expiresAt - Date.now()) / 1000);
        redirect(res, 303, `/#${BRIDGE_KEY_PARAM}=${signed.bridgeKey}`, {
            "set-cookie": `${sessionCookieName(port)}=${signed.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
            "referrer-policy": "no-referrer",
        });
    };

    const handleSignOut = (req: http.IncomingMessage, res: http.ServerResponse) => {
        assertShellCaller(req);
        const token = sessionToken(req);
        opts.sessions.signOut(token);
        // this browser's other tabs hear it now, not at their next call
        for (const [client, of] of eventClients) {
            if (of === token) endEvents(client);
        }
        res.writeHead(204, {
            "cache-control": "no-store",
            "set-cookie": `${sessionCookieName(port)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
        });
        res.end();
    };

    // bridge calls must come from this host's own pages, never another site
    const assertShellCaller = (req: http.IncomingMessage) => {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        if (req.headers.origin !== origin) throw new HttpError(403, "Shell bridge is shell-origin only");
        if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
            throw new HttpError(415, "Bridge requests are JSON");
        }
    };

    // a bridge body is { args }, the one value the call or send is given
    const bridgeArgs = async (req: http.IncomingMessage): Promise<unknown> => {
        const body = await readJsonBody(req);
        if (body === undefined) return undefined;
        if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "A bridge body is an object");
        return (body as { args?: unknown }).args;
    };

    const handleInvoke = async (channel: string, req: http.IncomingMessage, res: http.ServerResponse) => {
        assertShellCaller(req);
        const call = opts.shell.calls.find((served) => served === channel);
        if (!call) throw new HttpError(404, `Channel not available in browser mode: ${channel}`);
        const args = await bridgeArgs(req);
        try {
            sendJson(res, 200, { ok: true, result: await opts.shell.call(call, args) });
        } catch (err: any) {
            // a handler failure is an answer the renderer must see as a
            // rejected invoke, same as Electron IPC
            sendJson(res, 200, { ok: false, error: err?.message || String(err) });
        }
    };

    const failPanelFile = (res: http.ServerResponse, err: any) => {
        if (res.headersSent) {
            res.destroy();
            return;
        }
        const code = typeof err?.code === "string" ? err.code : "failed";
        sendJson(res, code === "invalid-request" ? 400 : 409, { status: "failed", code, message: err?.message || String(err) });
    };

    // shell origin only, like the bridge; the bytes never pass the JSON cap
    const sendPanelFile = async (args: unknown, res: http.ServerResponse, headers: Record<string, string> = {}) => {
        if (!opts.panelFiles) throw new HttpError(404, "Panel files are not available");
        let file: { size: number; body: Readable };
        try {
            file = await opts.panelFiles.read(args);
        } catch (err) {
            logger.debug("[BrowserHost] panel file read refused:", (err as Error)?.message ?? err);
            failPanelFile(res, err);
            return;
        }
        res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            ...(Number.isFinite(file.size) ? { "Content-Length": String(file.size) } : {}),
            ...headers,
        });
        // a tab that goes away cancels the daemon side too
        await pipeline(file.body, res).catch((err) => {
            logger.debug("[BrowserHost] panel file read ended:", err?.message || err);
            res.destroy();
        });
    };

    const handlePanelFileRead = async (req: http.IncomingMessage, res: http.ServerResponse) => {
        assertShellCaller(req);
        await sendPanelFile(await readJsonBody(req), res);
    };

    // a file as the browser's own download, for one that can't choose where
    // to save: a form of the shell's page asks for it, which no other site's can
    const handlePanelFileDownload = async (req: http.IncomingMessage, res: http.ServerResponse) => {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        if (req.headers.origin !== origin) throw new HttpError(403, "Shell bridge is shell-origin only");
        const form = new URLSearchParams(await readBody(req));
        assertBridgeKey(req, form.get(BRIDGE_KEY_PARAM));
        const args = parseJson(form.get("request") ?? "null", "request field");
        const { suggestedName, path: source } = (args ?? {}) as { suggestedName?: unknown; path?: unknown };
        const name = typeof suggestedName === "string" && suggestedName ? suggestedName : String(source ?? "").split(/[\\/]/).pop() || "file";
        const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
        await sendPanelFile(args, res, { "Content-Disposition": `attachment; filename*=UTF-8''${encoded}` });
    };

    const handlePanelFileStat = async (req: http.IncomingMessage, res: http.ServerResponse) => {
        assertShellCaller(req);
        if (!opts.panelFiles) throw new HttpError(404, "Panel files are not available");
        const args = await readJsonBody(req);
        try {
            sendJson(res, 200, await opts.panelFiles.stat(args));
        } catch (err) {
            failPanelFile(res, err);
        }
    };

    const handlePanelFileWrite = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        if (req.headers.origin !== origin) throw new HttpError(403, "Shell bridge is shell-origin only");
        if (!opts.panelFiles) throw new HttpError(404, "Panel files are not available");
        const size = Number(req.headers["content-length"]);
        if (!Number.isSafeInteger(size) || size < 0) throw new HttpError(411, "A file upload needs a Content-Length");
        const args = parseJson(url.searchParams.get("request") || "null", "request parameter");
        try {
            sendJson(res, 200, await opts.panelFiles.write(args, req, size));
        } catch (err) {
            req.resume();
            failPanelFile(res, err);
        }
    };

    const handleSend = async (channel: string, req: http.IncomingMessage, res: http.ServerResponse) => {
        assertShellCaller(req);
        const send = opts.shell.sends.find((served) => served === channel);
        if (!send) throw new HttpError(404, `Channel not available in browser mode: ${channel}`);
        const args = await bridgeArgs(req);
        try {
            opts.shell.send(send, args);
        } catch (err: any) {
            throw new HttpError(400, err?.message || String(err));
        }
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
    };

    const handleEvents = (req: http.IncomingMessage, res: http.ServerResponse) => {
        // EventSource from this host's own pages is same-origin
        const site = req.headers["sec-fetch-site"];
        if (site !== undefined && site !== "same-origin") {
            throw new HttpError(403, "Shell events are shell-origin only");
        }
        if (eventClients.size >= MAX_EVENT_CLIENTS) {
            throw new HttpError(503, "Too many open Paperboard tabs");
        }
        res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
            Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        eventClients.set(res, sessionToken(req));
        const drop = () => eventClients.delete(res);
        req.on("close", drop);
        res.on("error", drop);
    };

    const endEvents = (client: http.ServerResponse) => {
        eventClients.delete(client);
        client.end();
    };

    const writeEvent = (client: http.ServerResponse, frame: string) => {
        if (!opts.sessions.isSignedIn(eventClients.get(client))) return endEvents(client);
        if (client.writableLength > MAX_EVENT_BACKLOG_BYTES) {
            eventClients.delete(client);
            client.destroy();
            return;
        }
        client.write(frame);
    };

    const serveRendererFile = async (pathname: string, res: http.ServerResponse) => {
        if (!opts.rendererDir) throw new HttpError(404, "Not found");
        const file = await readShellFile(opts.rendererDir, pathname);
        if (!file.ok) throw new HttpError(file.status, file.status === 403 ? "Forbidden" : file.status === 400 ? "Bad request" : "Not found");
        res.writeHead(200, file.headers);
        res.end(file.data);
    };

    // the request path is appended to the dev origin as text: URL
    // resolution would let "//other-host/x" or an absolute-form request
    // line pick the upstream host
    const devTarget = (req: http.IncomingMessage, devUrl: string): URL => {
        const rawPath = req.url || "/";
        if (!rawPath.startsWith("/")) throw new HttpError(400, "Malformed request path");
        return new URL(new URL(devUrl).origin + rawPath);
    };
    // the dev server checks Host; the session cookie stays here
    const devHeaders = (req: http.IncomingMessage, target: URL) => ({ ...req.headers, host: target.host, cookie: "" });

    const proxyRenderer = (req: http.IncomingMessage, res: http.ServerResponse, devUrl: string) =>
        new Promise<void>((resolve, reject) => {
            const target = devTarget(req, devUrl);
            const upstream = http.request(
                target,
                { method: "GET", headers: devHeaders(req, target) },
                (up) => {
                    res.writeHead(up.statusCode || 502, {
                        ...up.headers,
                        "content-security-policy": "frame-ancestors 'none'",
                    });
                    up.pipe(res);
                    up.on("end", resolve);
                    up.on("error", reject);
                },
            );
            upstream.on("error", reject);
            // the page went away (a reload): nothing failed, the answer has no reader
            res.on("close", () => {
                resolve();
                upstream.destroy();
            });
            upstream.end();
        });

    const handleShell = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
        if (url.pathname === SIGN_IN_PATH) return handleSignIn(req, res, url);
        // the shell's files are public; what they reach is not
        if (url.pathname.startsWith("/_shell/") || url.pathname.startsWith(PANEL_PATH_ROOT)) assertSignedIn(req);
        // a form or EventSource can't set a header: the download form sends
        // the key as a field (checked once its body is read), events as a query
        if (url.pathname.startsWith("/_shell/") && url.pathname !== "/_shell/panel-file/download" && url.pathname !== "/_shell/sign-out") {
            assertBridgeKey(req, url.pathname === "/_shell/events" ? url.searchParams.get(BRIDGE_KEY_PARAM) : req.headers[BRIDGE_KEY_HEADER]);
        }
        if (url.pathname.startsWith(PANEL_PATH_ROOT)) return handlePanel(req, res, url);
        if (url.pathname === "/_shell/sign-out") return handleSignOut(req, res);
        if (url.pathname.startsWith("/_shell/invoke/")) {
            return handleInvoke(url.pathname.slice("/_shell/invoke/".length), req, res);
        }
        if (url.pathname.startsWith("/_shell/send/")) {
            return handleSend(url.pathname.slice("/_shell/send/".length), req, res);
        }
        if (url.pathname === "/_shell/events") return handleEvents(req, res);
        if (url.pathname === "/_shell/panel-file/stat") return handlePanelFileStat(req, res);
        if (url.pathname === "/_shell/panel-file/read") return handlePanelFileRead(req, res);
        if (url.pathname === "/_shell/panel-file/download") return handlePanelFileDownload(req, res);
        if (url.pathname === "/_shell/panel-file/write") return handlePanelFileWrite(req, res, url);
        if (url.pathname.startsWith("/_shell/")) throw new HttpError(404, "Not found");
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
        // the shell document needs a session; the signed-out page needs none
        if (url.pathname === "/" || url.pathname === "/index.html") {
            if (!signedIn(req)) return redirect(res, 302, SIGNED_OUT_PAGE);
        } else if (url.pathname === SIGNED_OUT_PAGE && !url.search && signedIn(req)) {
            return redirect(res, 302, "/");
        }
        if (opts.rendererDevUrl) return proxyRenderer(req, res, opts.rendererDevUrl);
        return serveRendererFile(url.pathname, res);
    };

    const handlePanel = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
        // a service worker would keep answering for the panel's folder
        // after the browser signs out. No panel uses one.
        if (req.headers["service-worker"] === "script") throw new HttpError(403, "Panels can't register service workers in the browser");
        const scope = parsePanelPath(url.pathname);
        if (!scope) throw new HttpError(404, "Not a panel's address: /_panel/<computerId>/<panelId>/");
        const { answer, credential } = await opts.servePanel(scope.computerId, scope.panelId, scope.subpath);
        // What was served decides, not its address, which a panel host reads
        // its own way (decoded, for one). A page that holds the panel's
        // daemon token, and any page at all, goes only with the key: the
        // shell puts it in every panel address, and a frame keeps it across
        // the panel's own reloads. Nothing is written before this.
        if (credential || /^\s*text\/html\s*(;|$)/i.test(answer.headers.get("content-type") ?? "")) {
            const key = url.searchParams.get(BRIDGE_KEY_PARAM) ?? req.headers[BRIDGE_KEY_HEADER];
            assertBridgeKey(
                req,
                key,
                // a frame's own reload after this browser signed in again, or
                // a page the panel opened itself, which has no key
                key
                    ? "This panel was opened before this browser signed in to Paperboard again. Reload the page to open it."
                    : "Panel pages open only from Paperboard: this one was opened at an address Paperboard didn't give it.",
            );
        }
        const headers: Record<string, string | string[]> = {};
        answer.headers.forEach((value, key) => {
            headers[key] = value;
        });
        // panel documents live inside the shell only; a second CSP header
        // adds the restriction without touching the served policy
        const policies = [headers["content-security-policy"] as string | undefined, "frame-ancestors 'self'"];
        // anything but the panel's HTML that a browser would open as a page
        // (SVG, XML, HTML under another name) would otherwise run on the
        // shell's origin unchecked; the sandbox gives it an origin of its own
        if (!/\.html?$/i.test(scope.subpath || "index.html") && DOCUMENT_TYPE.test(String(headers["content-type"] ?? ""))) {
            policies.push("sandbox");
        }
        headers["content-security-policy"] = policies.filter((p): p is string => Boolean(p));
        headers["referrer-policy"] = "no-referrer";
        const body = Buffer.from(await answer.arrayBuffer());
        res.writeHead(answer.status, headers);
        res.end(req.method === "HEAD" ? undefined : body);
    };

    const server = http.createServer((req, res) => {
        const host = String(req.headers.host || "").toLowerCase();
        // a malformed request target (e.g. "//[") makes URL construction
        // throw; that must be a 400, never an uncaught exception that leaves
        // the socket hanging. A foreign Host is refused below (421).
        let url: URL;
        try {
            url = new URL(req.url || "/", `http://${shellHost}`);
        } catch {
            logger.debug("[BrowserHost] malformed request target:", req.url);
            sendText(res, 400, "Bad Request");
            return;
        }
        let work: Promise<void> | void;
        if (host === shellHost) {
            work = handleShell(req, res, url);
        } else if (isLoopbackAlias(host) && host.endsWith(`:${port}`)) {
            // 127.0.0.1 / [::1] is how someone reaches the port when they
            // were only told the number. Redirect to the canonical origin,
            // the one the session cookie and the bridge's Origin check
            // expect; never serve content under a foreign Host.
            redirect(res, 302, `http://${shellHost}${url.pathname}${url.search}`);
            work = Promise.resolve();
        } else {
            // not our name: a rebinding page or a stray client
            work = sendText(res, 421, "Misdirected request");
        }
        void Promise.resolve(work).catch((err: any) => {
            const status = err instanceof HttpError ? err.status : 500;
            if (status === 500) logger.error("[BrowserHost] request failed:", err?.message || err);
            if (res.headersSent) {
                res.destroy();
                return;
            }
            sendText(res, status, err?.message || "Internal error");
        });
    });

    // dev: Vite's HMR socket. The page's client opens it on this origin
    // first and waits there; unanswered, it never hears "reload", so a shell
    // loaded while Vite re-bundles its dependencies stays blank.
    server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
        socket.on("error", () => socket.destroy());
        const host = String(req.headers.host || "").toLowerCase();
        if (!opts.rendererDevUrl || host !== shellHost || !signedIn(req) || !req.url?.startsWith("/")) {
            socket.destroy();
            return;
        }
        const target = devTarget(req, opts.rendererDevUrl);
        const upstream = http.request(target, { method: "GET", headers: devHeaders(req, target) });
        upstream.on("upgrade", (answer, upSocket, upHead) => {
            const lines = [`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}`];
            for (let i = 0; i < answer.rawHeaders.length; i += 2) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
            socket.write(`${lines.join("\r\n")}\r\n\r\n`);
            if (upHead.length) socket.write(upHead);
            if (head.length) upSocket.write(head);
            upSocket.on("error", () => socket.destroy());
            upSocket.on("close", () => socket.destroy());
            socket.on("close", () => upSocket.destroy());
            upSocket.pipe(socket).pipe(upSocket);
        });
        // the dev server refused the upgrade, or is gone
        upstream.on("response", (answer) => {
            logger.warn(`[BrowserHost] the renderer dev server refused a socket for ${target.pathname}: ${answer.statusCode}`);
            answer.resume();
            socket.destroy();
        });
        upstream.on("error", (err) => {
            logger.warn("[BrowserHost] the renderer dev server's socket failed:", err.message);
            socket.destroy();
        });
        upstream.end();
    });

    const heartbeat = setInterval(() => {
        for (const client of [...eventClients.keys()]) writeEvent(client, ": ping\n\n");
    }, EVENT_HEARTBEAT_MS);
    heartbeat.unref?.();

    return new Promise((resolve, reject) => {
        const failListen = (err: Error) => {
            clearInterval(heartbeat);
            reject(err);
        };
        server.once("error", failListen);
        server.listen(opts.port, "127.0.0.1", () => {
            // once serving, a failure (an accept that runs out of files) is
            // said, never an unhandled error event that ends Paperboard
            server.off("error", failListen);
            server.on("error", (err) => logger.error("[BrowserHost] the browser host failed:", err));
            const address = server.address();
            port = typeof address === "object" && address ? address.port : opts.port;
            shellHost = `${BROWSER_HOST_NAME}:${port}`;
            origin = `http://${shellHost}`;
            resolve({
                port,
                origin,
                signInUrl: () => `${origin}${SIGN_IN_PATH}?link=${opts.sessions.issueSignInLink()}`,
                push(channel, payload) {
                    const frame = `event: ${channel}\ndata: ${JSON.stringify(payload ?? null)}\n\n`;
                    for (const client of [...eventClients.keys()]) writeEvent(client, frame);
                },
                close() {
                    if (closed) return Promise.resolve();
                    closed = true;
                    clearInterval(heartbeat);
                    for (const client of eventClients.keys()) client.end();
                    eventClients.clear();
                    return new Promise<void>((done) => {
                        server.close(() => done());
                        server.closeAllConnections();
                    });
                },
            });
        });
    });
}
