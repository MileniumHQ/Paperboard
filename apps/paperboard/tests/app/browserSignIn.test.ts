// Paperboard in the browser hands out the local daemon's credentials and
// every panel, so nothing past the signed-out page may answer a browser
// that Paperboard didn't sign in. The host runs for real on a loopback port.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { Readable } from "node:stream";
import { sessionCookieName, startBrowserHost, type BrowserHost } from "../../src/main/browserHost";
import { BrowserSessions, SIGN_IN_LINK_TTL_MS } from "../../src/main/browserSessions";
import { BRIDGE_KEY_HEADER, BRIDGE_KEY_PARAM } from "../../src/shared/browserBridgeKey";
import { tempDir } from "../platform/app/support/temp";

const SECRET = "daemon-master-token";
const FILE_BYTES = "a panel's private file";
const CREDENTIAL = "panel-daemon-token";

let dir: string;
let rendererDir: string;
let sessions: BrowserSessions;
let host: BrowserHost;

interface Answer {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: string;
}

// raw requests, so the test picks every header a browser would send (Host included)
function request(
    method: string,
    pathname: string,
    headers: Record<string, string> = {},
    body?: string,
): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const req = http.request(
            { host: "127.0.0.1", port: host.port, method, path: pathname, headers: { host: `localhost:${host.port}`, ...headers } },
            (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (c) => chunks.push(c));
                res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
            },
        );
        req.on("error", reject);
        req.end(body);
    });
}

interface Signed {
    cookie: string;
    bridgeKey: string;
}

const invoke = (signed?: Partial<Signed>, origin = host.origin) =>
    request("POST", "/_shell/invoke/crane-credentials", {
        origin,
        "content-type": "application/json",
        ...(signed?.cookie ? { cookie: signed.cookie } : {}),
        ...(signed?.bridgeKey ? { [BRIDGE_KEY_HEADER]: signed.bridgeKey } : {}),
    }, JSON.stringify({}));

async function signIn(): Promise<Signed> {
    const link = new URL(host.signInUrl());
    const answer = await request("GET", link.pathname + link.search);
    expect(answer.status).toBe(303);
    // the key rides in the fragment, which a browser never sends anywhere
    const landing = new URL(answer.headers.location!, host.origin);
    expect(landing.pathname + landing.search).toBe("/");
    const bridgeKey = new URLSearchParams(landing.hash.slice(1)).get(BRIDGE_KEY_PARAM)!;
    expect(bridgeKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const set = String(answer.headers["set-cookie"]);
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Lax");
    expect(set).not.toContain(bridgeKey);
    return { cookie: set.split(";")[0]!, bridgeKey };
}

beforeAll(async () => {
    dir = tempDir("browser-sign-in");
    rendererDir = path.join(dir, "renderer");
    fs.mkdirSync(rendererDir);
    fs.writeFileSync(path.join(rendererDir, "index.html"), "<p>shell</p>");
    fs.writeFileSync(path.join(rendererDir, "signed-out.html"), "<p>signed out</p>");
    sessions = new BrowserSessions(path.join(dir, "local", "browser-sessions.json"));
    host = await startBrowserHost({
        port: 0,
        sessions,
        rendererDir,
        shell: { calls: ["crane-credentials"], sends: [], call: async () => ({ port: 1, token: SECRET }), send: () => undefined },
        // as panelServe does: the path decoded, a credential in every .html,
        // and a page that says why one couldn't be served, which holds none
        servePanel: async (_computerId, _panelId, subpath) => {
            const name = decodeURIComponent(subpath).split("/").pop() || "index.html";
            if (name.endsWith(".html")) {
                return { answer: new Response(`<p>panel</p><script>${CREDENTIAL}</script>`, { headers: { "content-type": "text/html" } }), credential: true };
            }
            if (name === "refused") return { answer: new Response("<p>refused</p>", { status: 502, headers: { "content-type": "text/html; charset=utf-8" } }), credential: false };
            return { answer: new Response("asset", { headers: { "content-type": "image/png" } }), credential: false };
        },
        panelFiles: {
            stat: async () => ({ size: FILE_BYTES.length }),
            read: async () => ({ size: FILE_BYTES.length, body: Readable.from([Buffer.from(FILE_BYTES)]) }),
            write: async (_args, body) => {
                body.resume();
                return { status: "imported" };
            },
        },
    });
});

afterAll(async () => {
    await host?.close();
});

describe("a browser Paperboard didn't sign in", () => {
    test("gets the signed-out page, and nothing that reaches the daemon or a panel", async () => {
        expect((await request("GET", "/")).headers.location).toBe("/signed-out.html");
        expect((await request("GET", "/signed-out.html")).body).toBe("<p>signed out</p>");
        const creds = await invoke();
        expect(creds.status).toBe(401);
        expect(creds.body).not.toContain(SECRET);
        expect((await request("GET", "/_shell/events")).status).toBe(401);
        expect((await request("GET", "/_panel/local/dev.paperboard.terminal/index.html")).status).toBe(401);
        expect((await invoke({ cookie: `${sessionCookieName(host.port)}=${"a".repeat(43)}`, bridgeKey: "a".repeat(43) })).status).toBe(401);
    });

    test("can't reuse a sign-in link or use one past its five minutes", async () => {
        const link = new URL(host.signInUrl());
        expect((await request("GET", link.pathname + link.search)).status).toBe(303);
        const again = await request("GET", link.pathname + link.search);
        expect(again.headers.location).toBe("/signed-out.html?reason=link");
        expect(again.headers["set-cookie"]).toBeUndefined();

        let now = 1_000_000;
        const clocked = new BrowserSessions(path.join(dir, "clocked.json"), () => now);
        const stale = clocked.issueSignInLink();
        now += SIGN_IN_LINK_TTL_MS;
        expect(clocked.redeemSignInLink(stale)).toBeNull();
    });

    test("another site's page is refused even with the cookie, and a rebinding Host gets nothing", async () => {
        const signed = await signIn();
        const { cookie } = signed;
        expect((await invoke(signed, "http://evil.example")).status).toBe(403);
        expect((await request("GET", "/", { host: `evil.example:${host.port}`, cookie })).status).toBe(421);
    });
});

// Browsers send the cookie to every port on localhost, so a listener on
// another port gets it; replayed with a forged Origin it must reach nothing.
describe("the session cookie without its bridge key", () => {
    const shellOrigin = () => ({ origin: host.origin, "content-type": "application/json" });

    test("gets no crane credentials, events, panel documents or panel files", async () => {
        const signed = await signIn();
        const { cookie } = signed;
        const other = await signIn();
        for (const bridgeKey of [undefined, "a".repeat(43), other.bridgeKey]) {
            const creds = await invoke({ cookie, bridgeKey });
            expect(creds.status).toBe(401);
            expect(creds.body).not.toContain(SECRET);
            const key: Record<string, string> = bridgeKey ? { [BRIDGE_KEY_HEADER]: bridgeKey } : {};
            const query = bridgeKey ? `?${BRIDGE_KEY_PARAM}=${bridgeKey}` : "";
            expect((await request("GET", `/_shell/events${query}`, { cookie, "sec-fetch-site": "same-origin" })).status).toBe(401);
            for (const route of ["stat", "read"]) {
                const answer = await request("POST", `/_shell/panel-file/${route}`, { ...shellOrigin(), ...key, cookie }, JSON.stringify({}));
                expect(answer.status).toBe(401);
                expect(answer.body).not.toContain(FILE_BYTES);
            }
            const write = await request("POST", `/_shell/panel-file/write?request=${encodeURIComponent("{}")}`, {
                ...shellOrigin(), ...key, cookie, "content-type": "application/octet-stream",
            }, "x");
            expect(write.status).toBe(401);
            const download = await request("POST", "/_shell/panel-file/download", {
                origin: host.origin, "content-type": "application/x-www-form-urlencoded", cookie,
            }, new URLSearchParams({ request: "{}", ...(bridgeKey ? { [BRIDGE_KEY_PARAM]: bridgeKey } : {}) }).toString());
            expect(download.status).toBe(401);
            expect(download.body).not.toContain(FILE_BYTES);
            // a panel's page holds its daemon token, however its address is spelled
            for (const page of ["", "index.html", "widget.html", "nested/page.html", "index.ht%6Dl", "index.%68tml", "refused"]) {
                const panel = await request("GET", `/_panel/local/dev.paperboard.terminal/${page}${query}`, { cookie });
                expect(panel.status).toBe(401);
                expect(panel.body).not.toContain(CREDENTIAL);
                // a frame left with an older key says how to get it back; a page with none, why not
                expect(panel.body).toContain(bridgeKey ? "Reload the page" : "Panel pages open only from Paperboard");
            }
        }
        // the key's own session still works: nothing above signed it out
        expect(JSON.parse((await invoke(signed)).body)).toEqual({ ok: true, result: { port: 1, token: SECRET } });
    });

    test("still loads a panel's icons and scripts, which hold no credential, and can sign out", async () => {
        const signed = await signIn();
        const { cookie } = signed;
        for (const asset of ["icon.png", "assets/index.js"]) {
            expect((await request("GET", `/_panel/local/dev.paperboard.terminal/${asset}`, { cookie })).status).toBe(200);
        }
        // signing out only takes access away
        const out = await request("POST", "/_shell/sign-out", { ...shellOrigin(), cookie });
        expect(out.status).toBe(204);
        expect((await invoke(signed)).status).toBe(401);
    });

    test("with the key reaches events and panel files", async () => {
        const { cookie, bridgeKey } = await signIn();
        const read = await request("POST", "/_shell/panel-file/read", {
            origin: host.origin, "content-type": "application/json", [BRIDGE_KEY_HEADER]: bridgeKey, cookie,
        }, JSON.stringify({}));
        expect(read.body).toBe(FILE_BYTES);
        const download = await request("POST", "/_shell/panel-file/download", {
            origin: host.origin, "content-type": "application/x-www-form-urlencoded", cookie,
        }, new URLSearchParams({ request: "{}", [BRIDGE_KEY_PARAM]: bridgeKey }).toString());
        expect(download.body).toBe(FILE_BYTES);
        const events = await new Promise<number>((resolve, reject) => {
            const req = http.get({
                host: "127.0.0.1", port: host.port, path: `/_shell/events?${BRIDGE_KEY_PARAM}=${bridgeKey}`,
                headers: { host: `localhost:${host.port}`, cookie, "sec-fetch-site": "same-origin" },
            }, (res) => {
                resolve(res.statusCode!);
                req.destroy();
            });
            req.on("error", reject);
        });
        expect(events).toBe(200);
    });
});

describe("a signed-in browser", () => {
    test("reaches the shell and its panels, and loses them when it signs out", async () => {
        const signed = await signIn();
        const { cookie } = signed;
        expect((await request("GET", "/", { cookie })).body).toBe("<p>shell</p>");
        const creds = await invoke(signed);
        expect(JSON.parse(creds.body)).toEqual({ ok: true, result: { port: 1, token: SECRET } });
        const panel = await request("GET", `/_panel/local/dev.paperboard.terminal/index.html?${BRIDGE_KEY_PARAM}=${signed.bridgeKey}`, { cookie });
        expect(panel.status).toBe(200);
        expect(panel.body).toContain(CREDENTIAL);
        expect(panel.headers["content-security-policy"]).toContain("frame-ancestors 'self'");

        const out = await request("POST", "/_shell/sign-out", { origin: host.origin, "content-type": "application/json", cookie });
        expect(out.status).toBe(204);
        expect((await invoke(signed)).status).toBe(401);
    });

    // Inventory: Security — signing out in one tab ends the browser's other tabs too, not at their next call.
    test("signing out in one tab ends the events of its other tabs, and leaves another browser's open", async () => {
        const mine = await signIn();
        const other = await signIn();
        // an open events stream: what it ended with, once it ends
        const listen = (signed: Signed) =>
            new Promise<{ ended: Promise<void> }>((resolve, reject) => {
                const req = http.get({
                    host: "127.0.0.1", port: host.port, path: `/_shell/events?${BRIDGE_KEY_PARAM}=${signed.bridgeKey}`,
                    headers: { host: `localhost:${host.port}`, cookie: signed.cookie, "sec-fetch-site": "same-origin" },
                }, (res) => {
                    expect(res.statusCode).toBe(200);
                    res.resume();
                    resolve({ ended: new Promise((done) => res.on("end", () => done())) });
                });
                req.on("error", reject);
            });
        const secondTab = await listen(mine);
        const otherBrowser = await listen(other);
        let otherEnded = false;
        void otherBrowser.ended.then(() => (otherEnded = true));

        const out = await request("POST", "/_shell/sign-out", { origin: host.origin, "content-type": "application/json", cookie: mine.cookie });
        expect(out.status).toBe(204);
        await secondTab.ended;
        // the other browser still hears pushes
        host.push("computers-changed", { computers: [] });
        expect((await invoke(other)).status).toBe(200);
        expect(otherEnded).toBe(false);
    });

    test("stays signed in when Paperboard restarts, and the file keeps no usable token", async () => {
        const { cookie, bridgeKey } = await signIn();
        const token = cookie.split("=")[1]!;
        const file = path.join(dir, "local", "browser-sessions.json");
        const stored = fs.readFileSync(file, "utf8");
        expect(stored).not.toContain(token);
        expect(stored).not.toContain(bridgeKey);
        if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o077).toBe(0);
        const restarted = new BrowserSessions(file);
        expect(restarted.isSignedIn(token)).toBe(true);
        expect(restarted.canUseBridge(token, bridgeKey)).toBe(true);
    });
});
