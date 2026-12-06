import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { MAX_MESSAGE } from "../src/service/mcpClient";
import { StdioWire } from "../src/service/mcpStdio";
import { parseServer } from "../src/service/mcpConfig";
import { McpServers } from "../src/service/mcpServers";
import { findProgram } from "../src/service/which";
import type { ToolsConfig, ToolsView } from "../src/toolsContract";
import { poll, SLOW, tempDir, TestHost } from "./support/host";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
});

function servers(stored: unknown = null, o: { refuseDelete?: string } = {}) {
    const root = tempDir("tools");
    const host = new TestHost();
    const vault = new Map<string, string>();
    const writes: ToolsConfig[] = [];
    const views: ToolsView[] = [];
    // a write waits here while the test holds it
    let held: { gate: Promise<void>; reached: boolean } | null = null;
    const holdWrites = () => {
        let release!: () => void;
        const hold = { gate: new Promise<void>((ok) => (release = ok)), reached: false };
        held = hold;
        return {
            reached: () => hold.reached,
            release: () => {
                held = null;
                release();
            },
        };
    };
    // the next sign-in written to the vault lands, then its writer waits here while the test holds it
    let vaultHeld: { gate: Promise<void>; reached: boolean } | null = null;
    const holdVaultWrite = () => {
        let release!: () => void;
        const hold = { gate: new Promise<void>((ok) => (release = ok)), reached: false };
        vaultHeld = hold;
        return { reached: () => hold.reached, release };
    };
    const s = new McpServers({
        host: { ...host, findProgram },
        store: {
            read: async () => stored,
            write: async (c) => {
                if (held) {
                    held.reached = true;
                    await held.gate;
                }
                writes.push(structuredClone(c));
            },
        },
        vault: {
            get: async (n) => vault.get(n) ?? null,
            set: async (n, v) => {
                vault.set(n, v);
                const hold = vaultHeld;
                vaultHeld = null;
                if (hold) {
                    hold.reached = true;
                    await hold.gate;
                }
            },
            delete: async (n) => {
                if (n === o.refuseDelete) throw new Error("the keychain is locked");
                return vault.delete(n);
            },
            list: async () => [...vault.keys()],
        },
        onChange: (v) => views.push(structuredClone(v)),
    });
    cleanups.push(async () => {
        await s.shutdown();
        await host.close();
        fs.rmSync(root, { recursive: true, force: true });
    });
    return { root, host, s, vault, writes, views, holdWrites, holdVaultWrite };
}

function serve(handler: http.RequestListener) {
    const server = http.createServer(handler);
    cleanups.push(() => new Promise<void>((ok) => server.close(() => ok())));
    return new Promise<string>((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

// Tool-server secrets and config.
describe("tool-server config", () => {
    test("plaintext secrets are refused with a pointer to the vault", () => {
        const stdio = (env: Record<string, unknown>) => ({ name: "gh", transport: "stdio", command: "gh-server", env });
        const http = (url: string, headers: Record<string, unknown> = {}) => ({ name: "web", transport: "http", url, headers });
        for (const raw of [stdio({ GITHUB_TOKEN: "abc" }), stdio({ API_KEY: "abc" }), stdio({ HARMLESS: "ghp_0123456789" }), http("http://127.0.0.1:9/mcp", { Authorization: "Bearer abc" })]) {
            expect(() => parseServer(raw)).toThrow(/looks like a secret. Keep it in the vault/);
        }
        expect(() => parseServer(http("http://me:hunter2@127.0.0.1:9/mcp"))).toThrow(/use a header with a secret instead/);
        expect(() => parseServer(http("http://127.0.0.1:9/mcp?api_key=abc"))).toThrow(/carries "api_key" in plaintext/);
        expect(parseServer(stdio({ GITHUB_TOKEN: { secret: "token" } }))).toMatchObject({ env: { GITHUB_TOKEN: { secret: "token" } } });
    });

    test("where a sign-in is saved is never a header's or a program's secret, nor set by hand", async () => {
        const entered = [
            { name: "web", transport: "http", url: "http://127.0.0.1:9/mcp", headers: { "X-Key": { secret: "oauth" } } },
            { name: "web", transport: "http", url: "http://127.0.0.1:9/mcp", oauth: true, headers: { "X-Key": { secret: "OAuth" } } },
            { name: "gh", transport: "stdio", command: "gh-server", env: { TOKEN: { secret: "oauth" } } },
        ];
        const { s, vault } = servers();
        await s.load();
        for (const raw of entered) await expect(s.save(raw)).rejects.toThrow(/"oauth" is where a server's sign-in is saved/);
        await s.save({ name: "web", transport: "http", url: "http://127.0.0.1:9/mcp", oauth: true });
        const signIn = JSON.stringify({ access: "a1", refresh: "r1" });
        vault.set("mcp.web.oauth", signIn);
        for (const name of ["oauth", "OAUTH"]) await expect(s.setSecret("web", name, "anything")).rejects.toThrow(/"oauth" is where a server's sign-in is saved/);
        expect([...vault.entries()]).toEqual([["mcp.web.oauth", signIn]]);
    });

    test("a v0.4 tools.json that names the sign-in's secret still loads, and a signed-in server never sends the sign-in as a header", async () => {
        const { s, vault } = servers({ servers: [
            { name: "gh", transport: "stdio", command: "gh-server", enabled: false, env: { TOKEN: { secret: "oauth" } } },
            { name: "web", transport: "http", url: "http://127.0.0.1:9/mcp", oauth: true, headers: { "X-Key": { secret: "oauth" } } },
            { name: "api", transport: "http", url: "http://127.0.0.1:9/api", enabled: false, headers: { "X-Key": { secret: "oauth" } } },
        ] });
        await s.load();
        const view = await s.view();
        expect(view.configError).toBeNull();
        expect(view.config.servers.map((x) => x.name)).toEqual(["gh", "web", "api"]);
        vault.set("mcp.web.oauth", JSON.stringify({ access: "a1", refresh: "r1" }));
        await s.restart("web");
        expect((await s.view()).status.find((x) => x.name === "web")?.error).toMatch(/X-Key names the secret web's sign-in is saved under/);
        // what it already had still saves, as the Tools page's switch does; naming it anew doesn't
        await s.save({ name: "gh", transport: "stdio", command: "gh-server", enabled: false, args: ["--quiet"], env: { TOKEN: { secret: "oauth" } } });
        await expect(s.save({ name: "gh", transport: "stdio", command: "gh-server", enabled: false, env: { TOKEN: { secret: "oauth" }, OTHER: { secret: "OAuth" } } })).rejects.toThrow(/environment OTHER: "oauth" is where/);
        // a sign-in would be saved over the key its header names
        vault.set("mcp.api.oauth", "the user's key");
        await expect(s.signIn("api")).rejects.toThrow(/header X-Key names the secret its sign-in would be saved under/);
        expect(vault.get("mcp.api.oauth")).toBe("the user's key");
        expect((await s.view()).config.servers.find((x) => x.name === "api")).toMatchObject({ oauth: false });
        // moved, it keeps that key like any other header's: it was never a sign-in
        await s.save({ name: "api", transport: "http", url: "http://127.0.0.1:9/elsewhere", enabled: false, headers: { "X-Key": { secret: "oauth" } } });
        expect(vault.get("mcp.api.oauth")).toBe("the user's key");
    });

    test("a sign-in that can't be deleted keeps the server where it was", async () => {
        const { s, vault, writes } = servers(null, { refuseDelete: "mcp.web.oauth" });
        await s.load();
        await s.save({ name: "web", transport: "http", url: "http://127.0.0.1:9/mcp", oauth: true });
        vault.set("mcp.web.oauth", JSON.stringify({ access: "a1", refresh: "r1" }));
        const saved = writes.length;
        await expect(s.save({ name: "web", transport: "http", url: "http://127.0.0.1:9/elsewhere", oauth: true })).rejects.toThrow(/web wasn't moved: its sign-in couldn't be deleted/);
        expect(writes.length).toBe(saved);
        expect((await s.view()).config.servers[0]).toMatchObject({ url: "http://127.0.0.1:9/mcp" });
        expect(vault.has("mcp.web.oauth")).toBe(true);
    });

    test("unknown keys are refused and a server runs on this computer", () => {
        expect(() => parseServer({ name: "gh", transport: "stdio", command: "gh-server", shell: true })).toThrow('gh: "shell" isn\'t a setting');
        expect(() => parseServer({ name: "web", transport: "http", url: "http://127.0.0.1:9/mcp", proxy: "x" })).toThrow('web: "proxy" isn\'t a setting');
        for (const where of ["vm", "remote", "cloud"]) {
            expect(() => parseServer({ name: "web", where, transport: "http", url: "https://example.com/mcp" })).toThrow('where is "host": a tool server runs on this computer');
        }
        expect(() => parseServer({ name: "gh", transport: "stdio", command: "npx -y server" })).toThrow(/put its arguments in the argument list/);
    });

    test("a secret is stored as mcp.<server>.<name>, injected at start, and never written to tools.json or shown", async () => {
        const { root, s, vault, writes, views } = servers();
        await s.load();
        const program = path.join(root, "whoami-server");
        fs.copyFileSync(path.join(import.meta.dir, "support", "mcpServer.mjs"), program);
        fs.chmodSync(program, 0o755);
        await s.save({ name: "whoami", transport: "stdio", command: program, args: [], env: { MY_TOKEN: { secret: "token" } } });
        await s.setSecret("whoami", "token", "s3cret-value");
        expect([...vault.entries()]).toEqual([["mcp.whoami.token", "s3cret-value"]]);
        await s.warm();
        expect(s.status()).toEqual([{ name: "whoami", phase: "running", needsSignIn: false, error: null, tools: 1 }]);
        expect(await s.callTool("whoami", "whoami", {})).toMatchObject({ text: "token=s3cret-value", isError: false });
        const view = await s.view();
        expect(view.secrets).toEqual({ whoami: ["token"] });
        for (const shown of [JSON.stringify(writes), JSON.stringify(views), JSON.stringify(view)]) expect(shown).not.toContain("s3cret-value");
        expect(writes.at(-1)!.servers[0]).toMatchObject({ env: { MY_TOKEN: { secret: "token" } } });
    }, SLOW);

    test("a secret the server stops using is deleted, and removing the server leaves nothing of it in the vault", async () => {
        const { s, vault } = servers();
        await s.load();
        await s.save({ name: "gh", transport: "stdio", command: "gh-server", args: [], env: { TOKEN: { secret: "token" } } });
        await s.save({ name: "ghost", transport: "stdio", command: "gh-server", args: [], env: { TOKEN: { secret: "token" } } });
        await s.setSecret("gh", "token", "old-value");
        await s.setSecret("ghost", "token", "other-server");
        // the row is renamed: the old name's value goes with it
        await s.save({ name: "gh", transport: "stdio", command: "gh-server", args: [], env: { GH_TOKEN: { secret: "gh-token" } } });
        expect([...vault.keys()]).toEqual(["mcp.ghost.token"]);
        await s.setSecret("gh", "gh-token", "new-value");
        await s.setSecret("gh", "spare", "unused-value");
        await s.remove("gh");
        expect([...vault.entries()]).toEqual([["mcp.ghost.token", "other-server"]]);
        // a server added again under the same name starts with nothing saved
        await s.save({ name: "gh", transport: "stdio", command: "gh-server", args: [], env: { TOKEN: { secret: "token" } } });
        expect((await s.view()).secrets).toEqual({ ghost: ["token"] });
    });

    test("a server that sends a message past the size limit ends with that reason, to its requests and to whoever follows it", async () => {
        const root = tempDir("mcp-big");
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        const program = path.join(root, "chatty.mjs");
        fs.writeFileSync(program, `process.stdout.write("x".repeat(${MAX_MESSAGE + 1})); setInterval(() => {}, 1000);`);
        const host = new TestHost();
        cleanups.push(() => host.close());
        const wire = await StdioWire.start(host, { id: "big", command: program, args: [] });
        const ended: string[] = [];
        wire.onEnd((reason) => ended.push(reason));
        await expect(wire.request("initialize", {}, 10_000)).rejects.toThrow("the server sent a message past the size limit");
        expect(ended).toEqual(["the server sent a message past the size limit"]);
    }, SLOW);

    test("an unreadable tools.json is reported and never written over", async () => {
        const { s, writes } = servers("not a config");
        await s.load();
        expect((await s.view()).configError).toBe("tools.json isn't a set of settings");
        await expect(s.save({ name: "gh", transport: "stdio", command: "gh-server" })).rejects.toThrow(/tools.json can't be read .* Nothing was changed/);
        await expect(s.setBlocks(false)).rejects.toThrow(/Nothing was changed/);
        expect(writes).toEqual([]);
    });

    test("a tools.json from before blocks keeps its switch: actions: false reads as blocks off, and saves under its new name", async () => {
        const { s, writes } = servers({ actions: false, servers: [] });
        await s.load();
        expect((await s.view()).config.blocks).toBe(false);
        await s.setBlocks(true);
        expect(writes).toEqual([{ blocks: true, servers: [] }]);
        const both = servers({ actions: false, blocks: true, servers: [] });
        await both.s.load();
        expect((await both.s.view()).configError).toBe('tools.json: "actions" isn\'t a setting');
    });

    test("a server restarted while it's still starting starts again", async () => {
        // the first initialize is held until the restart has begun
        let initializes = 0;
        let release!: () => void;
        const held = new Promise<void>((ok) => (release = ok));
        const base = await serve(async (req, res) => {
            let body = "";
            for await (const chunk of req) body += chunk;
            const m = JSON.parse(body);
            if (m.id === undefined) return void res.writeHead(202).end();
            if (m.method === "initialize" && ++initializes === 1) await held;
            const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } } : { tools: [] };
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
        });
        const { s } = servers();
        await s.load();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp` });
        void s.warm();
        await poll(() => initializes === 1, "the first start to reach the server");
        const restarted = s.restart("web");
        release();
        await restarted;
        expect(initializes).toBe(2);
        expect(s.status()[0]!.phase).toBe("running");
    });

    test("a turn while a server is being saved doesn't start the spec that's going", async () => {
        const initializes = { old: 0, next: 0 };
        const mcp = (which: keyof typeof initializes) =>
            serve(async (req, res) => {
                let body = "";
                for await (const chunk of req) body += chunk;
                const m = JSON.parse(body);
                if (m.id === undefined) return void res.writeHead(202).end();
                if (m.method === "initialize") initializes[which]++;
                const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: which } } : { tools: [] };
                res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
            });
        const [oldBase, nextBase] = [await mcp("old"), await mcp("next")];
        const { s, holdWrites } = servers();
        await s.load();
        await s.save({ name: "web", transport: "http", url: `${oldBase}/mcp` });
        const writes = holdWrites();
        const saving = s.save({ name: "web", transport: "http", url: `${nextBase}/mcp` });
        await poll(writes.reached, "the save to reach its write");
        // the agent's turn, between the old server's stop and the new spec's write
        await s.warm();
        expect(initializes.old).toBe(0);
        writes.release();
        await saving;
        await s.warm();
        expect(initializes).toEqual({ old: 0, next: 1 });
        expect(s.status()[0]!.phase).toBe("running");
    });

    test("over HTTP, a redirect is refused rather than followed with the headers", async () => {
        const reached: http.IncomingHttpHeaders[] = [];
        const elsewhere = await serve((req, res) => {
            reached.push(req.headers);
            res.end("{}");
        });
        const first = await serve((_req, res) => res.writeHead(307, { location: `${elsewhere}/mcp` }).end());
        const { s } = servers();
        await s.load();
        await s.save({ name: "web", transport: "http", url: `${first}/mcp`, headers: { Authorization: { secret: "auth" } } });
        await s.setSecret("web", "auth", "Bearer secret-header");
        await s.warm();
        expect(s.status()[0]!.phase).toBe("failed");
        expect(reached).toEqual([]);
    }, SLOW);
});

// Signing in to a web server (OAuth) and the older SSE transport, against real servers on loopback.
describe("signing in to a tool server", () => {
    /** an MCP server that wants a bearer token, and its own authorization server */
    async function oauthServer(o: { refuseRegistration?: boolean; secretOnly?: boolean } = {}) {
        const st = { valid: "a1", issued: 0, registered: [] as string[], challenge: "", refreshes: 0, resource: "", asked: "", secretSeen: false, tokenDown: false, trades: 0, hold: null as Promise<void> | null, refreshHold: null as Promise<void> | null };
        let base = "";
        const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
            res.writeHead(status, { "Content-Type": "application/json", ...headers });
            res.end(JSON.stringify(body));
        };
        const read = (req: http.IncomingMessage) => new Promise<string>((ok) => {
            let b = "";
            req.on("data", (c) => (b += c));
            req.on("end", () => ok(b));
        });
        base = await serve(async (req, res) => {
            const url = new URL(req.url!, base);
            if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [`${base}/as`] });
            if (url.pathname === "/.well-known/oauth-authorization-server/as") {
                return json(res, 200, {
                    issuer: `${base}/as`,
                    authorization_endpoint: `${base}/as/authorize`,
                    token_endpoint: `${base}/as/token`,
                    registration_endpoint: `${base}/as/register`,
                    code_challenge_methods_supported: ["S256"],
                    ...(o.secretOnly ? { token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"] } : {}),
                });
            }
            if (url.pathname === "/as/register") {
                if (o.refuseRegistration) return void res.writeHead(403).end();
                const body = JSON.parse(await read(req));
                st.registered.push(...body.redirect_uris);
                st.asked = body.token_endpoint_auth_method;
                if (o.secretOnly) return json(res, 201, { client_id: "paperboard-1", client_secret: "shh", token_endpoint_auth_method: "client_secret_post" });
                return json(res, 201, { client_id: "paperboard-1", token_endpoint_auth_method: "none" });
            }
            if (url.pathname === "/as/authorize") {
                st.challenge = url.searchParams.get("code_challenge")!;
                st.resource = url.searchParams.get("resource")!;
                const back = new URL(url.searchParams.get("redirect_uri")!);
                back.searchParams.set("code", "the-code");
                back.searchParams.set("state", url.searchParams.get("state")!);
                res.writeHead(302, { Location: back.href }).end();
                return;
            }
            if (url.pathname === "/as/token") {
                if (st.tokenDown) return json(res, 503, { error: "temporarily_unavailable" });
                const p = new URLSearchParams(await read(req));
                if (o.secretOnly && p.get("client_secret") !== "shh") return json(res, 401, { error: "invalid_client" });
                st.secretSeen ||= p.get("client_secret") === "shh";
                if (p.get("grant_type") === "authorization_code") {
                    st.trades++;
                    await st.hold;
                    const hash = (await import("node:crypto")).createHash("sha256").update(p.get("code_verifier")!).digest("base64url");
                    if (p.get("code") !== "the-code" || hash !== st.challenge || p.get("client_id") !== "paperboard-1") return json(res, 400, { error: "invalid_grant" });
                    st.issued++;
                    return json(res, 200, { access_token: st.valid, token_type: "bearer", refresh_token: "r1", expires_in: 3600 });
                }
                if (p.get("grant_type") === "refresh_token" && p.get("refresh_token") === "r1") {
                    st.refreshes++;
                    // the token valid when it was asked, however long it's held
                    const access = st.valid;
                    await st.refreshHold;
                    return json(res, 200, { access_token: access, token_type: "Bearer", expires_in: 3600 });
                }
                return json(res, 400, { error: "invalid_grant" });
            }
            if (url.pathname === "/mcp") {
                if (req.headers.authorization !== `Bearer ${st.valid}`) {
                    res.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end();
                    return;
                }
                const m = JSON.parse(await read(req));
                if (m.id === undefined) return void res.writeHead(202).end();
                if (m.method === "initialize") return json(res, 200, { jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } } });
                if (m.method === "tools/list") return json(res, 200, { jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", description: "echo", inputSchema: { type: "object" } }] } });
                return json(res, 200, { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "hi" }] } });
            }
            res.writeHead(404).end();
        });
        return { base, st };
    }

    /** the user's browser: follows the sign-in page's redirect to wherever it sends it */
    async function browse(url: string) {
        const r = await fetch(url, { redirect: "manual" });
        return r.headers.get("location")!;
    }

    test("a server that answers 401 is signed in to with PKCE, and its tokens live only in the vault", async () => {
        const { base, st } = await oauthServer();
        const { s, vault, writes } = servers();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp` });
        await s.warm();
        expect(s.status()[0]).toMatchObject({ phase: "failed", needsSignIn: true });

        const view = await s.signIn("web");
        const pending = view.signIns.web!;
        expect(st.registered).toEqual([pending.callback]);
        expect(pending.callback).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
        // the browser comes back to the service's own loopback listener
        const back = await browse(pending.url);
        const page = await fetch(back);
        expect(page.status).toBe(200);
        await poll(() => s.status()[0]!.phase === "running", "the server to run");

        expect(st.resource).toBe(`${base}/mcp`);
        expect(s.status()[0]).toEqual({ name: "web", phase: "running", needsSignIn: false, error: null, tools: 1 });
        expect(JSON.parse(vault.get("mcp.web.oauth")!)).toMatchObject({ access: "a1", refresh: "r1", clientId: "paperboard-1" });
        expect(JSON.stringify(writes)).not.toContain("a1");
        expect(writes.at(-1)!.servers[0]).toMatchObject({ oauth: true });
        expect((await s.view()).signIns).toEqual({});

        // a token the server stops accepting is renewed with the refresh token, once
        st.valid = "a2";
        await s.restart("web");
        expect(s.status()[0]!.phase).toBe("running");
        expect(st.refreshes).toBe(1);
        expect(JSON.parse(vault.get("mcp.web.oauth")!)).toMatchObject({ access: "a2", refresh: "r1" });

        // a sign-in server that's down is a failure to start, tried again; it isn't a sign-in the user must redo
        st.valid = "a3";
        st.tokenDown = true;
        await s.restart("web");
        expect(s.status()[0]).toMatchObject({ phase: "failed", needsSignIn: false, error: expect.stringContaining("the sign-in couldn't be renewed") });
        st.tokenDown = false;
        await s.restart("web");
        expect(s.status()[0]!.phase).toBe("running");

        // removing it takes its tokens with it
        await s.remove("web");
        expect(vault.has("mcp.web.oauth")).toBe(false);
    });

    test("an address from another sign-in, or with no code, is refused", async () => {
        const { base } = await oauthServer();
        const { s } = servers();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
        const pending = (await s.signIn("web")).signIns.web!;
        await expect(s.finishSignIn("web", `${pending.callback}?code=x&state=wrong`)).rejects.toThrow(/different sign-in/);
        await expect(s.finishSignIn("web", `http://127.0.0.1:1/elsewhere?code=x`)).rejects.toThrow(/isn't the address/);
        const state = new URL(pending.url).searchParams.get("state");
        await expect(s.finishSignIn("web", `${pending.callback}?error=access_denied&state=${state}`)).rejects.toThrow(/refused: access_denied/);
        expect((await s.view()).signIns.web!.error).toMatch(/refused/);
    });

    test("a sign-in canceled or removed while its code is traded writes no tokens", async () => {
        const { base, st } = await oauthServer();
        const { s, vault } = servers();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
        for (const end of [() => s.cancelSignInFor("web"), () => s.remove("web")]) {
            let release!: () => void;
            st.hold = new Promise<void>((ok) => (release = ok));
            const trades = st.trades;
            const finished = s.finishSignIn("web", await browse((await s.signIn("web")).signIns.web!.url));
            await poll(() => st.trades > trades, "the code to reach the sign-in server");
            await end();
            release();
            const failure = await finished.catch((e: Error) => e.message);
            expect(vault.has("mcp.web.oauth")).toBe(false);
            expect(failure).toMatch(/ended while its code was traded/);
        }
    });

    test("a sign-in under way ends when its server moves, so its tokens never reach the new address", async () => {
        const { base } = await oauthServer();
        const seen: (string | undefined)[] = [];
        const elsewhere = await serve((req, res) => {
            seen.push(req.headers.authorization);
            res.writeHead(404).end();
        });
        const { s, vault } = servers();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
        // a change that keeps its address keeps the sign-in
        await s.signIn("web");
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true, headers: { "X-Team": "acme" } });
        expect((await s.view()).signIns.web).toBeDefined();
        for (const moved of [{ url: `${elsewhere}/mcp`, oauth: true }, { url: `${base}/mcp`, oauth: false }]) {
            const pending = (await s.signIn("web")).signIns.web!;
            await s.save({ name: "web", transport: "http", ...moved });
            expect((await s.view()).signIns).toEqual({});
            await expect(s.finishSignIn("web", await browse(pending.url))).rejects.toThrow(/isn't waiting anymore/);
            expect(vault.has("mcp.web.oauth")).toBe(false);
            await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
        }
        await s.save({ name: "web", transport: "http", url: `${elsewhere}/mcp`, oauth: true });
        await s.warm();
        expect(seen.every((a) => a === undefined)).toBe(true);
    });

    test("a finished sign-in stays with its address: moving the server deletes it, and the new address is never sent its token", async () => {
        const { base, st } = await oauthServer();
        const seen: (string | undefined)[] = [];
        const elsewhere = await serve((req, res) => {
            seen.push(req.headers.authorization);
            res.writeHead(401).end();
        });
        const { s, vault, views } = servers();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
        await s.finishSignIn("web", await browse((await s.signIn("web")).signIns.web!.url));
        await poll(() => s.status()[0]!.phase === "running", "the server to run");
        // a change that keeps the address keeps the sign-in
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true, headers: { "X-Team": "acme" } });
        expect(vault.has("mcp.web.oauth")).toBe(true);

        await s.save({ name: "web", transport: "http", url: `${elsewhere}/mcp`, oauth: true });
        expect(vault.has("mcp.web.oauth")).toBe(false);
        expect((await s.view()).secrets).toEqual({});
        // whoever is looking hears it's gone, not just the one who saved
        await poll(() => views.at(-1)?.secrets.web === undefined, "the view without the sign-in");
        await s.warm();
        expect(s.status()[0]).toMatchObject({ phase: "failed", needsSignIn: true });
        // with nothing saved for it, the new address is asked for a sign-in before anything is sent there
        expect(seen).toEqual([]);
        // and the old sign-in server isn't asked to renew it
        expect(st.refreshes).toBe(0);
    });

    test("a renewal under way when its server moves or is removed doesn't write the old sign-in back", async () => {
        const { base, st } = await oauthServer();
        const { s, vault } = servers();
        const changes = [
            () => s.save({ name: "web", transport: "http", url: "http://127.0.0.1:9/elsewhere", oauth: true }),
            () => s.remove("web"),
        ];
        for (const [i, change] of changes.entries()) {
            await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
            await s.finishSignIn("web", await browse((await s.signIn("web")).signIns.web!.url));
            await poll(() => s.status()[0]!.phase === "running", "the server to run");
            // its token stops being let in: the next call renews it, and the renewal is held
            let release!: () => void;
            st.refreshHold = new Promise<void>((ok) => (release = ok));
            st.valid = `renewed-${i}`;
            const refreshes = st.refreshes;
            const call = s.callTool("web", "echo", {});
            await poll(() => st.refreshes > refreshes, "the renewal to reach the sign-in server");
            // the change doesn't wait out the request, whose answer it has already thrown away
            await change();
            release();
            expect((await call).isError).toBe(true);
            expect(vault.has("mcp.web.oauth")).toBe(false);
        }
    });

    test("signing in again while the old sign-in is being renewed keeps the new sign-in", async () => {
        const { base, st } = await oauthServer();
        const { s, vault, holdVaultWrite } = servers();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
        await s.finishSignIn("web", await browse((await s.signIn("web")).signIns.web!.url));
        await poll(() => s.status()[0]!.phase === "running", "the server to run");
        // the running connection's token stops being let in, and its renewal is held
        let release!: () => void;
        st.refreshHold = new Promise<void>((ok) => (release = ok));
        st.valid = "old-renewed";
        const refreshes = st.refreshes;
        const call = s.callTool("web", "echo", {});
        await poll(() => st.refreshes > refreshes, "the renewal to reach the sign-in server");
        // a new sign-in lands meanwhile, and the old renewal answers right after
        st.valid = "new";
        const written = holdVaultWrite();
        const finished = s.finishSignIn("web", await browse((await s.signIn("web")).signIns.web!.url));
        await poll(written.reached, "the new sign-in to be written");
        // a turn meanwhile doesn't start it on the old sign-in
        await s.warm();
        expect(s.status()[0]!.phase).toBe("stopped");
        release();
        expect((await call).isError).toBe(true);
        written.release();
        await finished;
        // it starts again with the new sign-in as it was written, not renewing an old one over it
        expect(s.status()[0]!.phase).toBe("running");
        expect(st.refreshes).toBe(refreshes + 1);
        expect(JSON.parse(vault.get("mcp.web.oauth")!)).toMatchObject({ access: "new" });
    });

    test("a sign-in caught on another device is handed over and finishes the same", async () => {
        const { base } = await oauthServer();
        const { s, vault } = servers();
        await s.save({ name: "web", transport: "http", url: `${base}/mcp`, oauth: true });
        const pending = (await s.signIn("web")).signIns.web!;
        await s.finishSignIn("web", await browse(pending.url));
        expect(vault.has("mcp.web.oauth")).toBe(true);
        expect(s.status()[0]!.phase).toBe("running");
    });

    test("a server that only lets in apps it approved says so; one that wants a client secret gets one", async () => {
        const refused = await oauthServer({ refuseRegistration: true });
        const a = servers();
        await a.s.save({ name: "closed", transport: "http", url: `${refused.base}/mcp`, oauth: true });
        await expect(a.s.signIn("closed")).rejects.toThrow(/only lets apps it has approved sign in/);

        const secretOnly = await oauthServer({ secretOnly: true });
        const b = servers();
        await b.s.save({ name: "web", transport: "http", url: `${secretOnly.base}/mcp`, oauth: true });
        const pending = (await b.s.signIn("web")).signIns.web!;
        expect(secretOnly.st.asked).toBe("client_secret_post");
        await b.s.finishSignIn("web", await browse(pending.url));
        expect(secretOnly.st.secretSeen).toBe(true);
        expect(b.s.status()[0]!.phase).toBe("running");
    });

    test("an SSE stream whose server names another server to send to is refused and closed, not left open", async () => {
        let closed!: () => void;
        const streamClosed = new Promise<void>((ok) => (closed = ok));
        const base = await serve((req, res) => {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write("event: endpoint\ndata: http://elsewhere.example/messages\n\n");
            req.on("close", closed);
        });
        const { s } = servers();
        await s.save({ name: "old", transport: "http", url: `${base}/sse`, sse: true });
        await s.warm();
        expect(s.status()[0]).toMatchObject({ phase: "failed", error: expect.stringContaining("another server") });
        await streamClosed;
    });

    test("the older SSE transport: messages go to the address the stream names, answers come on the stream", async () => {
        const streams = new Set<http.ServerResponse>();
        let base = "";
        base = await serve((req, res) => {
            const url = new URL(req.url!, base);
            if (req.method === "GET" && url.pathname === "/sse") {
                res.writeHead(200, { "Content-Type": "text/event-stream" });
                res.write("event: endpoint\ndata: /messages?session=1\n\n");
                streams.add(res);
                req.on("close", () => streams.delete(res));
                return;
            }
            if (req.method === "POST" && url.pathname === "/messages") {
                let b = "";
                req.on("data", (c) => (b += c));
                req.on("end", () => {
                    res.writeHead(202).end();
                    const m = JSON.parse(b);
                    if (m.id === undefined) return;
                    const result = m.method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "old" } } : { tools: [{ name: "a", inputSchema: { type: "object" } }, { name: "b", inputSchema: { type: "object" } }] };
                    for (const s of streams) s.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
                });
                return;
            }
            res.writeHead(404).end();
        });
        cleanups.push(() => {
            for (const s of streams) s.destroy();
        });
        const { s } = servers();
        await s.save({ name: "old", transport: "http", url: `${base}/sse`, sse: true });
        await s.warm();
        expect(s.status()[0]).toMatchObject({ phase: "running", tools: 2 });
    });
});
