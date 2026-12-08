import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import { Providers, SERVER_PROCESS_ID } from "../src/service/providers";
import { brainProgram, fakeEnv, fakeLog, packageHost, plan, SLOW, tempDir, TestHost } from "./support/host";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
});

// The OpenCode provider server is private.
describe("OpenCode's provider server", () => {
    test("binds to 127.0.0.1 behind a random 48-hex password, refuses bad provider ids, and posts a key once", async () => {
        const root = tempDir("providers");
        const host = new TestHost(fakeEnv(root));
        const program = brainProgram(root, "opencode");
        let changes = 0;
        const providers = new Providers({
            host: { ...host, packages: packageHost({}) } as never,
            program: () => program,
            env: () => ({}),
            cwd: root,
            onChange: async () => void changes++,
        });
        cleanups.push(async () => {
            await providers.stop();
            await host.close();
            fs.rmSync(root, { recursive: true, force: true });
        });

        // the captured provider list, connected first
        const list = await providers.list();
        const anthropic = list.find((p) => p.id === "anthropic")!;
        expect(anthropic.methods.map((m) => m.kind)).toEqual(["key"]);
        expect(list.map((p) => p.id)).toContain("amazon-bedrock");

        const [start] = host.startedAs(SERVER_PROCESS_ID);
        expect(start!.args.slice(0, 3)).toEqual(["serve", "--hostname", "127.0.0.1"]);
        expect(start!.stdin).toBe(false);
        const password = start!.env!.OPENCODE_SERVER_PASSWORD!;
        expect(password).toMatch(/^[0-9a-f]{48}$/);
        expect(start!.env!.OPENCODE_PASSWORD).toBe(password);
        expect(start!.args.join(" ")).not.toContain(password);
        const listening = fakeLog(root).find((e) => e.event === "listening");
        expect(listening.host).toBe("127.0.0.1");

        const requestsBefore = fakeLog(root).filter((e) => e.event === "request").length;
        for (const bad of ["../credential", "anthropic/../../x", "", "a b", 7]) {
            await expect(providers.connectKey(bad, "sk-x", null)).rejects.toThrow("That isn't a provider id.");
            await expect(providers.disconnect(bad)).rejects.toThrow("That isn't a provider id.");
        }
        expect(fakeLog(root).filter((e) => e.event === "request")).toHaveLength(requestsBefore);

        await providers.connectKey("anthropic", "  sk-ant-secret  ", null);
        const requests = fakeLog(root).filter((e) => e.event === "request");
        expect(requests.every((r) => r.authorized)).toBe(true);
        const posted = requests.filter((r) => r.method === "POST");
        expect(posted.map((r) => [r.path, JSON.parse(r.body)])).toEqual([["/api/integration/anthropic/connect/key", { key: "sk-ant-secret", answer: null }]]);
        expect(changes).toBe(1);

        // the key went in the request body only: never in how the server was started
        expect(JSON.stringify(host.started)).not.toContain("sk-ant-secret");
    }, SLOW);

    // Inventory: core contracts — a password a person set for their own OpenCode doesn't lock the panel out of its provider server.
    test("starts and lists the providers when OPENCODE_PASSWORD is already set", async () => {
        const root = tempDir("providers");
        const host = new TestHost(fakeEnv(root));
        const providers = new Providers({
            host: { ...host, packages: packageHost({}) } as never,
            program: () => brainProgram(root, "opencode"),
            env: () => ({ OPENCODE_PASSWORD: "the person's own" }),
            cwd: root,
            onChange: async () => undefined,
        });
        cleanups.push(async () => {
            await providers.stop();
            await host.close();
            fs.rmSync(root, { recursive: true, force: true });
        });
        expect((await providers.list()).map((p) => p.id)).toContain("anthropic");
    }, SLOW);

    function rig() {
        const root = tempDir("providers");
        const host = new TestHost(fakeEnv(root));
        const program = brainProgram(root, "opencode");
        const providers = new Providers({
            host: { ...host, packages: packageHost({}) } as never,
            program: () => program,
            env: () => ({}),
            cwd: root,
            onChange: async () => undefined,
        });
        cleanups.push(async () => {
            await host.close();
            fs.rmSync(root, { recursive: true, force: true });
        });
        return { root, host, providers };
    }

    test("a server that ignores SIGTERM is killed, so stopping it (and listing OpenCode's models) doesn't hang", async () => {
        const { root, host, providers } = rig();
        plan(root, { serveIgnoresTerm: true });
        await providers.list();
        await providers.stop();
        expect(await host.exists(SERVER_PROCESS_ID)).toBe(false);
        expect(fakeLog(root).some((e) => e.event === "ignored SIGTERM")).toBe(true);
        expect(host.kills.map((k) => k.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    }, SLOW);

    test("a server left by the service's last run (its password gone with it) is replaced, not refused", async () => {
        const { root, host, providers } = rig();
        await providers.list();
        // the panel restarted: a new service, the old one's server still up on the host
        const again = new Providers({ host: { ...host, packages: packageHost({}) } as never, program: () => brainProgram(root, "opencode"), env: () => ({}), cwd: root, onChange: async () => undefined });
        cleanups.push(() => again.stop());
        expect((await again.list()).length).toBeGreaterThan(0);
        expect(host.startedAs(SERVER_PROCESS_ID)).toHaveLength(2);
        expect(host.kills.map((k) => k.signal)).toEqual(["SIGTERM"]);
    }, SLOW);

    test("a server that answers before its catalog loads isn't read as having no providers", async () => {
        const { root, providers } = rig();
        plan(root, { catalogMs: 1_500 });
        expect((await providers.list()).map((p) => p.id)).toContain("anthropic");
        // one that loads with none lists none, without waiting out the catalog's time
        await providers.stop();
        plan(root, { integrations: [] });
        const started = Date.now();
        expect(await providers.list()).toEqual([]);
        expect(Date.now() - started).toBeLessThan(5_000);
    }, SLOW);

    test("each start's listeners go when its server stops", async () => {
        const { host, providers } = rig();
        for (let i = 0; i < 3; i++) {
            await providers.list();
            expect(await providers.quiet()).toBe(true);
        }
        expect(host.startedAs(SERVER_PROCESS_ID)).toHaveLength(3);
        expect(host.listeners(SERVER_PROCESS_ID)).toBe(0);
    }, SLOW);
});
