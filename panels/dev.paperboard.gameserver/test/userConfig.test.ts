import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { minecraftServer, type McServer } from "./helpers/minecraft";
import { panelCalls, pickCall, serverCalls } from "./helpers/serverCall";
import { tempDir, writeTree } from "./helpers/tmp";
import { PANEL_ID } from "../src/servers";
import { liveResourcePackDeps } from "../src/service/resourcepackDeps";
import { setActiveWorld } from "../src/service/worlds";
import { applyRuntimeProperties } from "../src/service/runtimeProperties";
import { setGamerule } from "../src/service/gamerules";
import { startServerInstance, stopServerInstance } from "../src/service/lifecycle";
import { readServerFile, writeServerFile } from "../src/service/serverFiles";
import { recordPluginInstalls } from "../src/service/plugins";
import { loadConfigAndProperties } from "../src/games/minecraft/config";
import { minecraftCalls } from "../src/games/minecraft/calls";
import { writeGameOptions } from "../src/games/minecraft/gameOptions";
import { allowUnsignedChat } from "../src/service/crossplay";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

const ORIGINAL = "#Minecraft server properties\nmotd=\\u00A7aWelcome\nmax-players=5\nlevel-name=world\n";
const props = (mc: McServer) => fs.readFileSync(path.join(mc.dir, "server.properties"), "utf8");

/** server.properties made unreadable but still writable: a careless edit would replace it */
function unreadable(mc: McServer): void {
    fs.chmodSync(path.join(mc.dir, "server.properties"), 0o200);
}
const restore = (mc: McServer) => fs.chmodSync(path.join(mc.dir, "server.properties"), 0o644);

// User config files are never clobbered.
describe("user config files", () => {
    test("server.properties edits merge into the current file and write non-ASCII as \\uXXXX", async () => {
        const mc = minecraftServer({ files: { "server.properties": ORIGINAL } });
        const deps = liveResourcePackDeps(mc.server);
        await deps.writeProperties({ "resource-pack": "https://x.example/p.zip", motd: "§bHé ✓" });
        const written = props(mc);
        expect(written).toContain("max-players=5");
        expect(written).toContain("level-name=world");
        expect(written).toContain("motd=\\u00A7bH\\u00E9 \\u2713");
        expect(written).toMatch(/^[\x00-\x7f]*$/);

        // the Worlds tab's level-name switch is an edit of the same file
        await setActiveWorld(mc.server, "survival");
        const switched = props(mc);
        expect(switched).toContain("level-name=survival");
        expect(switched).toContain("max-players=5");
        expect(switched).toMatch(/^[\x00-\x7f]*$/);
    });

    test("server.properties edits made at once, by two windows and the service, all land", async () => {
        const mc = minecraftServer({ files: { "server.properties": ORIGINAL } });
        const write = pickCall(minecraftCalls, "writeServerProperties");
        await Promise.all([
            write(mc.server, { values: { motd: "Hello" } }),
            write(mc.server, { values: { "require-resource-pack": "true" } }),
            writeGameOptions(mc.server, { "max-players": 12 }),
            liveResourcePackDeps(mc.server).writeProperties({ "resource-pack": "https://x.example/p.zip" }),
            allowUnsignedChat({ serverDir: () => mc.server.root() }),
        ]);
        const written = props(mc);
        for (const line of ["motd=Hello", "require-resource-pack=true", "max-players=12", "enforce-secure-profile=false", "level-name=world"]) {
            expect(written.split("\n")).toContain(line);
        }
        expect(written).toContain("resource-pack=https");
    });

    test("an unreadable server.properties fails the edit and is not written", async () => {
        const mc = minecraftServer({ files: { "server.properties": ORIGINAL } });
        const deps = liveResourcePackDeps(mc.server);
        unreadable(mc);
        try {
            await expect(deps.writeProperties({ "resource-pack": "https://x.example/p.zip" })).rejects.toThrow();
            await expect(setActiveWorld(mc.server, "survival")).rejects.toThrow();
        } finally {
            restore(mc);
        }
        expect(props(mc)).toBe(ORIGINAL);
    });

    test("a saved server software Paperboard doesn't run fails loading instead of showing the server as another software", async () => {
        const mc = minecraftServer({ settings: { software: "spigot" } });
        await expect(loadConfigAndProperties(mc.server)).rejects.toThrow('"spigot", which Paperboard doesn\'t run');
        expect(mc.server.state.serverSoftware).toBe("vanilla");
    });

    test("offline property and gamerule edits are kept as pending and applied once on the next boot", async () => {
        const mc = minecraftServer({ version: "1.21.1", software: "paper" });
        await applyRuntimeProperties(mc.server, { difficulty: "3", gamemode: "creative", "force-gamemode": "true" });
        await setGamerule(mc.server, "keep_inventory", "true");
        const settings = () => mc.server.settings as Record<string, Record<string, string>>;
        await mc.server.waitFor(() => settings().pendingGamerules?.keep_inventory === "true", "the gamerule edit to be saved");
        expect(settings().pendingProperties).toEqual({ difficulty: "3", gamemode: "creative", "force-gamemode": "true" });

        await startServerInstance(mc.server);
        await mc.received("gamemode creative @a");
        await mc.received("gamerule keepInventory true");
        const commands = mc.commands();
        for (const command of ["difficulty hard", "defaultgamemode creative", "gamemode creative @a", "gamerule keepInventory true"]) {
            expect(commands.filter((c) => c === command)).toHaveLength(1);
        }
        await mc.server.waitFor(() => Object.keys(settings().pendingProperties ?? {}).length === 0 && Object.keys(settings().pendingGamerules ?? {}).length === 0, "the applied edits to be cleared", 5_000).catch((err) => { throw new Error(`${err.message}\nsettings: ${JSON.stringify({ pendingProperties: settings().pendingProperties, pendingGamerules: settings().pendingGamerules })}`); });
        const exit = mc.nextExit();
        await stopServerInstance(mc.server);
        await exit;
    });

    test("Files tab saves refuse a file changed since it was opened, never create one, and keep CRLF, BOM and permission bits", async () => {
        const root = tempDir();
        const deps = { serverDir: async () => root };
        writeTree(root, { "config/paper.yml": "\uFEFFa: 1\r\nb: 2\r\n" });
        const file = path.join(root, "config", "paper.yml");
        fs.chmodSync(file, 0o640);
        const opened = await readServerFile("config/paper.yml", deps);
        if (opened.kind !== "text") throw new Error(`expected text, got ${opened.kind}`);
        expect(opened.text).toBe("a: 1\nb: 2\n");

        const saved = await writeServerFile("config/paper.yml", "a: 1\nb: 3\n", opened.version, false, deps);
        expect(fs.readFileSync(file, "utf8")).toBe("\uFEFFa: 1\r\nb: 3\r\n");
        expect(fs.statSync(file).mode & 0o777).toBe(0o640);

        // the server rewrote it meanwhile: the stale version is refused
        fs.writeFileSync(file, "\uFEFFa: 9\r\n");
        await expect(writeServerFile("config/paper.yml", "a: 1\n", saved.version, false, deps)).rejects.toThrow("changed on disk since you opened it");
        expect(fs.readFileSync(file, "utf8")).toBe("\uFEFFa: 9\r\n");

        await expect(writeServerFile("config/new.yml", "x: 1\n", saved.version, false, deps)).rejects.toThrow("does not exist");
        expect(fs.existsSync(path.join(root, "config", "new.yml"))).toBe(false);
    });
    test("a plugin install the Plugins tab records merges into the install records, keeping every other plugin's", async () => {
        const record = (projectId: string) => ({ projectId, slug: projectId, version: "1.0.0" });
        const mc = minecraftServer({ settings: { pluginInstalls: { "Old.jar": record("old"), "Kept.jar": record("kept") } } });
        // an update replaces Old.jar with New.jar; Kept.jar is no part of it
        await recordPluginInstalls(mc.server, { set: { "New.jar": record("new") }, remove: ["Old.jar"] });
        expect(mc.server.settings.pluginInstalls).toEqual({ "Kept.jar": record("kept"), "New.jar": record("new") });
        await expect(recordPluginInstalls(mc.server, { set: { "../escape.jar": record("x") } })).rejects.toThrow();
        await expect(recordPluginInstalls(mc.server, { set: { "Bad.jar": { projectId: 1 } } })).rejects.toThrow("not one Paperboard writes");
        expect(Object.keys(mc.server.settings.pluginInstalls as object)).toEqual(["Kept.jar", "New.jar"]);
    });
});

// the service's own config holds every server's settings: one it can't read is never written over
describe("the panel config", () => {
    test("an unreadable one is kept as it is, and every change it would hold is refused", async () => {
        const file = path.join(daemon.dataDir, "configs", `${PANEL_ID}.json`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "{\"software\": \"paper\", ");
        const { gameServerService } = await import("../src/service");
        await gameServerService.ready;
        expect(gameServerService.getState().serversError).toContain("JSON Parse error");
        await expect(panelCalls().addServer({ name: "New", game: "minecraft" })).rejects.toThrow("JSON Parse error");
        await expect(serverCalls("s-any").writeGameOptions({ patch: { difficulty: "hard" } })).rejects.toThrow("JSON Parse error");
        expect(fs.readFileSync(file, "utf8")).toBe("{\"software\": \"paper\", ");
    });
});
