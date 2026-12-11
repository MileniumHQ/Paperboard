import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { minecraftServer, type McServer } from "./helpers/minecraft";
import { PANEL_ID } from "../src/servers";
import { portApi } from "../src/service/api";
import { sendServerCommand, startServerInstance, stopServerInstance } from "../src/service/lifecycle";
import { readGameOptions, writeGameOptions } from "../src/games/minecraft/gameOptions";
import { checkJoinPort } from "../src/service/settingsBlocks";
import { JAVA_PORT_NAME } from "../src/core/portNames";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

/** a TCP port this test holds on loopback, as another program would; the registry's probe binds every interface, so it collides */
async function holdPort(): Promise<{ port: number; release: () => Promise<void> }> {
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return {
        port: (server.address() as net.AddressInfo).port,
        release: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
    };
}

const claims = async (mc: McServer) =>
    Object.fromEntries((await portApi.list(PANEL_ID)).filter((c) => c.name.startsWith(`${mc.server.id}-`)).map((c) => [c.name.slice(mc.server.id.length + 1), c.port]));
const property = (mc: McServer, key: string) => fs.readFileSync(path.join(mc.dir, "server.properties"), "utf8").match(new RegExp(`^${key}=(.*)$`, "m"))?.[1];

// Port conflicts are moved for the run while preserving the user's chosen port.
describe("ports", () => {
    test("a taken Java port moves for that run only, though the server saves it into server.properties: Options, the stop and the next start keep the chosen one", async () => {
        const held = await holdPort();
        const original = `#Minecraft server properties\nmotd=\\u00A7aHi\nserver-port=${held.port}\nmax-players=7\n`;
        const mc = minecraftServer({ software: "paper", files: { "server.properties": original } });
        const argv = () => JSON.parse(fs.readFileSync(path.join(mc.dir, "argv.json"), "utf8")) as string[];
        const run = async (what: string) => {
            await startServerInstance(mc.server);
            await mc.server.waitFor((s) => s.serverStatus === "online", what);
            return (await claims(mc))[JAVA_PORT_NAME]!;
        };
        const stop = async () => {
            const exit = mc.nextExit();
            await stopServerInstance(mc.server);
            await exit;
        };
        try {
            const moved = await run("the server to come online");
            expect(moved).toBeGreaterThan(held.port);
            expect(moved).toBeLessThanOrEqual(held.port + 100);
            // the server opens the free port, and the page says so while it runs
            expect(argv().slice(-2)).toEqual(["--port", String(moved)]);
            expect(mc.server.state.portMoves).toEqual([{ label: "Minecraft", from: held.port, to: moved, primary: true }]);
            expect(mc.server.state.serverPort).toBe(String(held.port));
            // the server saved the run's port into the file, as Paper does; Options still says the chosen one
            expect(property(mc, "server-port")).toBe(String(moved));
            expect((await readGameOptions(mc.server))["server-port"]).toBe(held.port);
            // and saves it again with its settings mid-run
            await sendServerCommand(mc.server, "whitelist on");
            await mc.server.waitFor((s) => s.serverEntries.some((e) => String(e.content).includes("Whitelist is now turned on")), "the server to save its settings");
            expect(property(mc, "server-port")).toBe(String(moved));
            await stop();
            expect(mc.server.state.portMoves).toEqual([]);
            // the user's choice is back, beside every other key, once the stop has settled the server's files
            expect((await readGameOptions(mc.server))["server-port"]).toBe(held.port);
            expect([property(mc, "server-port"), property(mc, "motd"), property(mc, "max-players"), property(mc, "white-list")]).toEqual([String(held.port), "\\u00A7aHi", "7", "true"]);

            // still taken: the next start asks for the chosen port again, and moves again
            expect(await run("the server to come online on a moved port again")).toBeGreaterThan(held.port);
            expect(mc.server.state.portMoves).toEqual([expect.objectContaining({ from: held.port, primary: true })]);
            await stop();
        } finally {
            await held.release();
        }
        // the port is free again: the next run opens the chosen one
        expect(await run("the server to come online on its own port")).toBe(held.port);
        expect(argv()).not.toContain("--port");
        expect(mc.server.state.portMoves).toEqual([]);
        await stop();
        await mc.server.lifecycle.released;
        expect(property(mc, "server-port")).toBe(String(held.port));
    });

    test("a stopped server holds no port: another server set to the same one starts on it, unmoved", async () => {
        const free = await holdPort();
        await free.release();
        const properties = { "server.properties": `server-port=${free.port}\n` };
        const first = minecraftServer({ software: "paper", files: properties });
        const second = minecraftServer({ software: "paper", files: properties });
        const run = async (mc: McServer) => {
            await startServerInstance(mc.server);
            await mc.server.waitFor((s) => s.serverStatus === "online", "the server to come online");
            return (await claims(mc))[JAVA_PORT_NAME];
        };
        const stop = async (mc: McServer) => {
            const exit = mc.nextExit();
            await stopServerInstance(mc.server);
            await exit;
            await mc.server.lifecycle.released;
        };

        expect(await run(first)).toBe(free.port);
        await stop(first);
        expect(await claims(first)).toEqual({});

        expect(await run(second)).toBe(free.port);
        expect(second.server.state.portMoves).toEqual([]);
        await stop(second);
        expect(await claims(second)).toEqual({});
    });

    test("Options › Port refuses a number that's taken, by another program or by Paperboard itself, and saves a free one", async () => {
        const mc = minecraftServer({ software: "paper", files: { "server.properties": "server-port=25565\n" } });
        const save = async (port: number) => {
            const patch = { "server-port": port };
            await checkJoinPort(mc.server, patch);
            await writeGameOptions(mc.server, patch);
        };
        const held = await holdPort();
        try {
            await expect(save(held.port)).rejects.toThrow(`can't use port ${held.port}: another program on this computer is using it.`);
        } finally {
            await held.release();
        }
        await expect(save(daemon.port)).rejects.toThrow(`can't use port ${daemon.port}: Paperboard uses it.`);
        expect(property(mc, "server-port")).toBe("25565");
        // the port it has is no change, and a free one is saved
        await save(25565);
        await save(held.port);
        expect(property(mc, "server-port")).toBe(String(held.port));
    });
});
