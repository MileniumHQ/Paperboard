// Panel document serving, shared by every shell host: the Electron
// panel:// protocol handler and the browser-mode HTTP host both answer
// with servePanelAsset — one implementation of containment, credential
// injection and CSP, so the two hosts cannot drift apart.
import * as fs from "fs";
import * as path from "path";
import { STATUS_CODES } from "http";
import connectionPool, { classifyProbeError } from "./communication/papercrane/ConnectionPool";
import { logger } from "daemon/core/logger";
import { getPanelsDir } from "daemon/core/paths";
import { sanitizeId } from "daemon/core/storage";
import { lookupMime } from "daemon/core/mime";
import {
    resolveLocalPanelFile,
    buildCraneCredentialPayload,
    panelCspNonce,
    buildPanelCsp,
    remotePanelHtmlCsp,
} from "./panelAssets";
import { injectCraneBootstrap, injectCspNonce, injectFrameLook, injectUnselectable, refusedPanelDocument } from "../shared/panelDocument";
import { launchOptionsFromArgv } from "../shared/launchOptions";
import type { FrameLook } from "@mileniumhq/paperapi/frameLook";

export { parsePanelHost } from "./panelAssets";

const headerValue = (value: string | string[] | undefined): string | undefined =>
    Array.isArray(value) ? value[0] : value;

// inject computer-scoped creds; scope comes from serving URL.
// panelId travels with the credentials: identity is a granted fact,
// never parsed from a URL after the fact. The token is issued by the
// authenticated local daemon, and is the panel's own: paired computers trust
// each other, so it reaches the panel on any of them. A panel served by a
// computer paired one way, from before Unity, gets a relay-only credential
// that can tunnel to that computer and touch nothing on this one. An unavailable
// issuer refuses the document rather than substituting a master token.
async function injectCraneCreds(html: string, comp: string, panelId: string): Promise<string> {
    const client = connectionPool.getClient("local");
    const own = comp === "local" || connectionPool.getComputer(comp)?.peer;
    const { token: scoped, computerId } = await client.call("auth:panel-token", own ? { panelId } : { panelId, relayTo: comp });
    const creds = client.getLocalCredentials();
    if (!creds) throw new Error("Paperboard Server on this computer isn't connected yet");
    return injectCraneBootstrap(html, buildCraneCredentialPayload(creds, comp, panelId, scoped, computerId));
}

// the answers with a panel's daemon token in them: a host that a cookie alone
// can reach (browserHost.ts) asks for more before it sends one
const credentialed = new WeakSet<Response>();
export const carriesCredential = (answer: Response): boolean => credentialed.has(answer);

function credentialedDocument(html: string, headers: Record<string, string>): Response {
    const answer = new Response(html, { headers });
    credentialed.add(answer);
    return answer;
}

// a panel document gets its credential, how it looks and the CSP nonce, in
// that order, from whichever machine served its bytes
async function panelDocument(html: string, comp: string, panelId: string, nonce: string, look: FrameLook | null): Promise<string> {
    return injectCspNonce(
        injectFrameLook(
            injectUnselectable(await injectCraneCreds(html, comp, panelId)),
            launchOptionsFromArgv(process.argv).mobile,
            look,
        ),
        nonce,
    );
}

// the file at `file`, or null when there is none (or it went away mid-serve)
async function readLocalFile(file: string): Promise<Buffer | null> {
    try {
        if (!(await fs.promises.stat(file)).isFile()) return null;
        return await fs.promises.readFile(file);
    } catch (err: any) {
        if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
        throw err;
    }
}

// Not found is a missing file; anything else (an unreadable file, a refused
// credential, a computer that can't be reached) is a 500 or 502 that says why.
// `look` is stamped on a panel document, and only read for one (main's
// appSettings servedFrameLook); null leaves it to the shell's challenge
export async function servePanelAsset(
    urlComp: string,
    panelId: string,
    pathname: string,
    look: () => FrameLook | null,
): Promise<Response> {
    const answer = await serve(urlComp, panelId, pathname, look);
    if (answer.ok || !/^\/*(index\.html)?$/.test(pathname)) return answer;
    // the page itself: the shell waiting on its frame is told why at once
    const nonce = panelCspNonce();
    return new Response(refusedPanelDocument(await answer.text(), nonce), {
        status: answer.status,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": buildPanelCsp(nonce) },
    });
}

async function serve(
    urlComp: string,
    panelId: string,
    pathname: string,
    look: () => FrameLook | null,
): Promise<Response> {
    try {
        // deliberately no fallback to another computer
        const comp = urlComp === "local" || connectionPool.getComputer(urlComp) ? urlComp : null;
        if (!comp) {
            return new Response(`Unknown computer: ${urlComp}`, {
                status: 404,
            });
        }

        // the URL's path names files percent-encoded ("my%20image.png"),
        // segment by segment: an encoded "/" never becomes a separator
        let segments: string[];
        try {
            segments = pathname.replace(/^\/+/, "").split("/").map(decodeURIComponent);
        } catch (err) {
            if (!(err instanceof URIError)) throw err;
            return new Response(`Invalid panel file path`, { status: 400 });
        }
        if (segments.join("") === "") segments = ["index.html"];
        const subpath = segments.join("/");

        const cleanPanelId = sanitizeId(panelId);
        if (!cleanPanelId) {
            return new Response(`Invalid panel id`, { status: 400 });
        }

        // no ACAO: panel content loads same-origin into its own panel frame.
        // Panels can update underneath a cached asset, so nothing is cached.
        const headers: Record<string, string> = {
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        };

        // Local machine: serve straight from the panels directory
        if (comp === "local") {
            // containment lives in panelAssets so tests prove it headless
            const resolution = resolveLocalPanelFile(getPanelsDir(), cleanPanelId, subpath);
            if (resolution.kind === "forbidden") {
                return new Response(`Forbidden`, { status: 403 });
            }
            const buffer = resolution.kind === "ok" ? await readLocalFile(resolution.file) : null;
            if (resolution.kind !== "ok" || !buffer) {
                return new Response(`Panel file not found: ${cleanPanelId}/${subpath}`, { status: 404 });
            }
            const fileExt = path.extname(resolution.file).toLowerCase();
            headers["Content-Type"] = lookupMime(fileExt);
            if (fileExt === ".html") {
                const nonce = panelCspNonce();
                headers["Content-Security-Policy"] = buildPanelCsp(nonce);
                return credentialedDocument(await panelDocument(buffer.toString("utf8"), comp, cleanPanelId, nonce, look()), headers);
            }
            return new Response(new Uint8Array(buffer), { headers });
        }

        const client = connectionPool.getClient(comp);
        // /panel/ is authenticated-only on the daemon: attach the same
        // main-token Bearer header the DAV surface uses
        const assetToken = client.getToken();
        let res: Awaited<ReturnType<typeof client.request>>;
        try {
            res = await client.request(`panel/${cleanPanelId}/${segments.map(encodeURIComponent).join("/")}`, {
                ...(assetToken ? { headers: { Authorization: `Bearer ${assetToken}` } } : {}),
            });
        } catch (err) {
            // an unreachable or mis-pinned computer is not a missing file
            const name = connectionPool.getComputer(comp)?.name ?? comp;
            logger.warn(`[PanelProtocol] ${name} did not serve ${cleanPanelId}/${subpath}:`, err);
            return new Response(`${name} could not be reached: ${classifyProbeError(err)}`, { status: 502 });
        }
        // the daemon's own reason, which the shell shows
        if (!res.ok) {
            const reason = new TextDecoder().decode(res.body).trim().slice(0, 2000) || (STATUS_CODES[res.status] ?? "Error");
            return new Response(`${connectionPool.getComputer(comp)?.name ?? comp} refused ${cleanPanelId}/${subpath}: ${reason}`, { status: res.status });
        }
        const buffer = new Uint8Array(res.body);
        const ext = path.extname(subpath).toLowerCase();
        headers["Content-Type"] = headerValue(res.headers["content-type"]) || lookupMime(ext);
        if (ext === ".html") {
            // CSP comes from the machine that serves the panel: the
            // daemon derived it from the manifest IT installed and
            // review approved. Deriving egress from the local manifest
            // would give a remote panel the wrong machine's policy.
            const served = headerValue(res.headers["content-security-policy"]) ?? null;
            const nonce = panelCspNonce();
            headers["Content-Security-Policy"] = remotePanelHtmlCsp(served, nonce);
            return credentialedDocument(await panelDocument(new TextDecoder().decode(buffer), comp, cleanPanelId, nonce, look()), headers);
        }
        return new Response(buffer, { headers });
    } catch (err: any) {
        logger.error("[PanelProtocol] error:", err?.message || err);
        return new Response(`Error: ${err?.message || err}`, { status: 500 });
    }
}
