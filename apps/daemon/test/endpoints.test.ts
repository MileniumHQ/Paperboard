import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { TEST_TIMEOUT_MS } from "testkit/wait";
import * as fs from "node:fs";
import * as path from "node:path";
import { dataDir } from "testkit/fs";
import { startDaemon, stopDaemon } from "testkit/inproc";

setDefaultTimeout(TEST_TIMEOUT_MS);
afterEach(stopDaemon);

const PANEL = "test.endpoints";

function installPanel(dir: string): void {
    const panel = path.join(dir, "panels", PANEL);
    fs.mkdirSync(panel, { recursive: true });
    fs.writeFileSync(
        path.join(panel, "manifest.json"),
        JSON.stringify({ id: PANEL, name: "Endpoints test", endpoints: { api: { name: "API", url: "https://api.example.com/v1" } } }),
    );
}

test("a panel's endpoint follows Settings from its next ask, and goes back to the manifest's", async () => {
    const dir = dataDir();
    installPanel(dir);
    const daemon = await startDaemon({ dataDir: dir });
    const panel = await daemon.panelRpc(PANEL);
    const host = await daemon.rpc();

    expect((await panel.ok("endpoints:get", { owner: PANEL, id: "api" })).url).toBe("https://api.example.com/v1");

    expect((await host.ok("endpoints:set", { owner: PANEL, id: "api", url: "https://mirror.local:8080/v1/" })).url).toBe("https://mirror.local:8080/v1");
    expect((await panel.ok("endpoints:get", { owner: PANEL, id: "api" })).url).toBe("https://mirror.local:8080/v1");
    const { owners } = await host.ok("endpoints:list");
    expect(owners[0].owner).toBe("paperboard");
    expect(owners.find((o: { owner: string }) => o.owner === PANEL).endpoints).toEqual([
        { id: "api", name: "API", url: "https://mirror.local:8080/v1", defaultUrl: "https://api.example.com/v1" },
    ]);

    await host.ok("endpoints:set", { owner: PANEL, id: "api", url: null });
    expect((await panel.ok("endpoints:get", { owner: PANEL, id: "api" })).url).toBe("https://api.example.com/v1");
    // only what differs is kept
    expect(JSON.parse(fs.readFileSync(path.join(dir, "local", "endpoints.json"), "utf8"))).toEqual({});
});

test("only the host changes endpoints, to URLs, of endpoints that exist", async () => {
    const dir = dataDir();
    installPanel(dir);
    const daemon = await startDaemon({ dataDir: dir });
    const panel = await daemon.panelRpc(PANEL);
    const host = await daemon.rpc();

    await panel.fail("endpoints:set", { owner: PANEL, id: "api", url: "https://evil.example" });
    await panel.fail("endpoints:list");
    expect((await host.fail("endpoints:set", { owner: PANEL, id: "api", url: "file:///etc/passwd" })).error).toMatch(/must start with https:\/\//);
    expect((await host.fail("endpoints:set", { owner: PANEL, id: "nope", url: "https://example.com" })).error).toMatch(/declares no endpoint/);
    expect((await panel.fail("endpoints:get", { owner: PANEL, id: "nope" })).error).toMatch(/declares no endpoint/);
    // what every object has is no endpoint: a line for it would break every later read of the file
    for (const id of ["constructor", "__proto__"]) {
        expect((await host.fail("endpoints:set", { owner: "paperboard", id, url: "https://example.com" })).error).toMatch(/declares no endpoint/);
    }
    expect(fs.existsSync(path.join(dir, "local", "endpoints.json"))).toBe(false);
});

test("Paperboard's own endpoints can be changed", async () => {
    const daemon = await startDaemon();
    const host = await daemon.rpc();
    expect((await host.ok("endpoints:set", { owner: "paperboard", id: "registry", url: "https://registry.example" })).url).toBe("https://registry.example");
    const { owners } = await host.ok("endpoints:list");
    expect(owners[0].endpoints.find((e: { id: string }) => e.id === "registry").url).toBe("https://registry.example");
});
