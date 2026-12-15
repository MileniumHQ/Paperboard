// The shell's channels are declared once (src/shared/shellContract.ts) and
// every host serves exactly them: browser mode serves the ones the contract
// gives it, reading each call's args before its handler runs, and a host
// whose handlers drift from the contract doesn't start. The window's side
// is checked in the real Electron app (shellSecurity.test.ts). The browser
// host runs for real on a loopback port, with the handlers browser mode uses.
import { afterAll, beforeAll, expect, test } from "bun:test";
import * as http from "node:http";
import * as path from "node:path";
import { sessionCookieName, startBrowserHost, type BrowserHost } from "../../src/main/browserHost";
import { BrowserSessions } from "../../src/main/browserSessions";
import { createShellInvokeHandlers } from "../../src/main/communication/shellHandlers";
import { shellServer } from "../../src/main/communication/shellServer";
import { SHELL_CALLS, SHELL_SENDS } from "../../src/shared/shellContract";
import { BRIDGE_KEY_HEADER, BRIDGE_KEY_PARAM } from "../../src/shared/browserBridgeKey";
import { tempDir } from "../platform/app/support/temp";

let host: BrowserHost;
let cookie: string;
let bridgeKey: string;

const calls = () =>
    createShellInvokeHandlers({
        appVersion: () => "0.0.0-test",
        launchOptions: () => ({ mobile: false, cloud: false }),
        graphics: () => ({ gpu: true }),
        openPath: async () => "",
        appSettingsChanged: async () => null,
        sendIssue: async () => undefined,
    });

function post(pathname: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                host: "127.0.0.1",
                port: host.port,
                method: "POST",
                path: pathname,
                headers: { host: `localhost:${host.port}`, origin: host.origin, "content-type": "application/json", cookie, [BRIDGE_KEY_HEADER]: bridgeKey, ...headers },
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (c) => chunks.push(c));
                res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString("utf8") }));
                res.on("error", reject);
            },
        );
        req.on("error", reject);
        req.end(body === undefined ? undefined : JSON.stringify(body));
    });
}

beforeAll(async () => {
    const dir = tempDir("shell-channels");
    host = await startBrowserHost({
        port: 0,
        sessions: new BrowserSessions(path.join(dir, "browser-sessions.json")),
        rendererDir: dir,
        shell: shellServer("browser", calls(), { "renderer-log": () => undefined }),
        servePanel: async () => ({ answer: new Response("", { status: 404 }), credential: false }),
    });
    cookie = "";
    const link = new URL(host.signInUrl());
    const signedIn = await new Promise<http.IncomingMessage>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port: host.port, path: link.pathname + link.search, headers: { host: `localhost:${host.port}` } }, (res) => {
            res.resume();
            resolve(res);
        }).on("error", reject);
    });
    cookie = String(signedIn.headers["set-cookie"]).split(";")[0]!;
    expect(cookie.startsWith(`${sessionCookieName(host.port)}=`)).toBe(true);
    bridgeKey = new URLSearchParams(new URL(signedIn.headers.location!, host.origin).hash.slice(1)).get(BRIDGE_KEY_PARAM)!;
});

afterAll(async () => {
    await host?.close();
});

// Inventory: Core contracts — browser mode serves the browser calls and sends the contract gives it, and nothing else.
test("browser mode serves the declared browser calls and sends, and refuses window-only and unknown channels", async () => {
    for (const [channel, definition] of Object.entries(SHELL_CALLS)) {
        if ("browser" in definition) continue;
        const answer = await post(`/_shell/invoke/${channel}`, {});
        expect({ channel, status: answer.status, body: answer.body }).toEqual({ channel, status: 404, body: `Channel not available in browser mode: ${channel}` });
    }
    const version = await post("/_shell/invoke/app-version", {});
    expect(version.status).toBe(200);
    expect(JSON.parse(version.body)).toEqual({ ok: true, result: "0.0.0-test" });

    for (const [channel, definition] of Object.entries(SHELL_SENDS)) {
        const answer = await post(`/_shell/send/${channel}`, { args: { level: "info", message: "ok" } });
        expect({ channel, status: answer.status }).toEqual({ channel, status: "browser" in definition ? 204 : 404 });
    }
    expect((await post("/_shell/invoke/not-a-channel", {})).status).toBe(404);
});

// Inventory: Core contracts — a host whose handlers miss a declared channel, or add one, refuses to start and names it.
test("a host missing a declared channel, or serving one the contract doesn't give it, doesn't start", () => {
    const { "computers-list": _dropped, ...missing } = calls();
    expect(() => shellServer("browser", missing as ReturnType<typeof calls>, { "renderer-log": () => undefined })).toThrow(
        "The browser shell host doesn't serve the calls its contract declares: missing computers-list.",
    );
    const extra = { ...calls(), "update-check": async () => undefined };
    expect(() => shellServer("browser", extra, { "renderer-log": () => undefined })).toThrow(
        "The browser shell host doesn't serve the calls its contract declares: not declared for it: update-check.",
    );
    expect(() => shellServer("window", calls() as never, {} as never)).toThrow(/missing app-update-state, update-queue, /);
});
