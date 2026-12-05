// A page signs in with what its host injected, whichever computer it asks for.
import { afterEach, expect, test } from "bun:test";
import { resolveCredentials } from "../src/transport/credentials";

const inject = (crane: unknown) => Reflect.set(globalThis, "__PAPERBOARD_CRANE", crane);
afterEach(() => void Reflect.deleteProperty(globalThis, "__PAPERBOARD_CRANE"));
const page = (computerId: string) => resolveCredentials({ computerId, isNode: false, provider: null });

test("a page asking for another computer signs in to its own host, which tunnels there", async () => {
    inject({ computerId: "local", port: 45464, token: "pcp_token" });
    const own = { endpoint: "ws://127.0.0.1:45464", token: "pcp_token" };
    expect(await page("local")).toEqual(own);
    expect(await page("c-other")).toEqual(own);
});

test("a page with no injected credentials, no token or no daemon is refused", async () => {
    for (const crane of [undefined, "text", { port: 45464 }, { port: 45464, token: "" }, { port: 45464, token: 4 }, { token: "pcp_token" }]) {
        inject(crane);
        await expect(page("c-other")).rejects.toThrow("no injected crane credentials");
    }
});

test("a program on this computer finds the daemon in the data folder Settings moved", async () => {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { locationFile } = await import("../src/dataDir");
    const { tmpdir } = await import("node:os");
    const { spawnSync } = await import("node:child_process");
    const home = mkdtempSync(join(tmpdir(), "paperapi-home-"));
    const moved = mkdtempSync(join(tmpdir(), "paperapi-moved-"));
    try {
        // where that home folder's app data is, as the system says
        const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), APPDATA: join(home, "AppData", "Roaming") };
        delete env.PAPERBOARD_DIR;
        const location = locationFile(home, join, env);
        mkdirSync(dirname(location), { recursive: true });
        writeFileSync(location, JSON.stringify({ dir: moved }));
        mkdirSync(join(home, ".paperboard", "local"), { recursive: true });
        // the old place has a daemon's handshake too: it must not be the one read
        writeFileSync(join(home, ".paperboard", "local", "crane.json"), JSON.stringify({ port: 40000, token: "pcp_old" }));
        mkdirSync(join(moved, "local"));
        writeFileSync(join(moved, "local", "crane.json"), JSON.stringify({ port: 45464, token: "pcp_moved" }));
        // a program started in that home folder, as one on this computer is
        const script = `const { resolveCredentials } = await import(${JSON.stringify(join(import.meta.dir, "../src/transport/credentials.ts"))});
            const { endpoint, token } = await resolveCredentials({ computerId: "local", isNode: true, provider: null });
            console.log(JSON.stringify({ endpoint, token }));`;
        const run = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8" });
        expect(run.stderr).toBe("");
        expect(JSON.parse(run.stdout)).toEqual({ endpoint: "ws://127.0.0.1:45464", token: "pcp_moved" });
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(moved, { recursive: true, force: true });
    }
});
