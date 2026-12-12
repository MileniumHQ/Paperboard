import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { minecraftServer } from "./helpers/minecraft";
import { testServer } from "./helpers/scope";
import { readTree, tempDir, writeTree } from "./helpers/tmp";
import { PANEL_ID } from "../src/servers";
import { trashRemovePathsWith, type TrashFs } from "../src/service/trash";
import { deleteActiveWorldDirs, listWorlds, setActiveWorld } from "../src/service/worlds";
import { resetWorldFiles } from "../src/service/diagnostics";
import { listPlayerStats } from "../src/service/playerStats";
import { listLogFiles } from "../src/service/logs";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

const trashed = (root: string) =>
    Object.keys(readTree(root))
        .filter((f) => f.startsWith(".trash-") && !f.endsWith("/"))
        .map((f) => f.replace(/^\.trash-[^/]+\//, ""))
        .sort();

// World deletion goes to trash and never forks a world.
describe("world deletion", () => {
    test("removal renames into one .trash folder keeping relative paths, and skips what is missing", async () => {
        const root = tempDir();
        writeTree(root, { "plugins/a.jar": "a", "mods/a.jar": "mod a", "world/level.dat": "w" });
        await trashRemovePathsWith({ getServerDir: async () => root }, ["plugins/a.jar", "mods/a.jar", "world_nether", "world"]);
        expect(trashed(root)).toEqual(["mods/a.jar", "plugins/a.jar", "world/level.dat"]);
        expect(fs.existsSync(path.join(root, "world"))).toBe(false);
    });

    test("two removals in the same millisecond each keep what they moved", async () => {
        const root = tempDir();
        const now = spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
        try {
            writeTree(root, { "plugins/a.jar": "first" });
            await trashRemovePathsWith({ getServerDir: async () => root }, ["plugins/a.jar"]);
            writeTree(root, { "plugins/a.jar": "second" });
            await trashRemovePathsWith({ getServerDir: async () => root }, ["plugins/a.jar"]);
        } finally {
            now.mockRestore();
        }
        const kept = Object.entries(readTree(root)).filter(([f]) => f.startsWith(".trash-") && f.endsWith("/plugins/a.jar")).map(([, c]) => c).sort();
        expect(kept).toEqual(["first", "second"]);
    });

    test("an in-use file stops the removal and what was already moved stays in the trash", async () => {
        const root = tempDir();
        writeTree(root, { "world/level.dat": "w", "world_nether/level.dat": "n", "world_the_end/level.dat": "e" });
        // what Windows answers for a file a running server holds open
        const busy: TrashFs = {
            mkdir: (p, o) => nodeFs.mkdir(p, o),
            lstat: (p) => nodeFs.lstat(p),
            rename: async (from, to) => {
                if (from.endsWith("world_nether")) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
                await nodeFs.rename(from, to);
            },
        };
        await expect(trashRemovePathsWith({ getServerDir: async () => root, fs: busy }, ["world", "world_nether", "world_the_end"])).rejects.toThrow(
            /"world_nether" is in use or not writable; stop the server and try again\. Already removed items are kept in "\.trash-\d+-[0-9a-f]+"/,
        );
        expect(trashed(root)).toEqual(["world/level.dat"]);
        expect(fs.readFileSync(path.join(root, "world_nether", "level.dat"), "utf8")).toBe("n");
        expect(fs.readFileSync(path.join(root, "world_the_end", "level.dat"), "utf8")).toBe("e");
    });

    test("in Spanish, an in-use file stops the removal the same way and says so in Spanish", async () => {
        setLanguage("es-419");
        try {
            const root = tempDir();
            writeTree(root, { "world/level.dat": "w", "world_nether/level.dat": "n" });
            const busy: TrashFs = {
                mkdir: (p, o) => nodeFs.mkdir(p, o),
                lstat: (p) => nodeFs.lstat(p),
                rename: async (from, to) => {
                    if (from.endsWith("world_nether")) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
                    await nodeFs.rename(from, to);
                },
            };
            await expect(trashRemovePathsWith({ getServerDir: async () => root, fs: busy }, ["world", "world_nether"])).rejects.toThrow(
                /“world_nether” está en uso o no se puede escribir; detén el servidor e inténtalo de nuevo\. Los elementos que ya se quitaron se conservan en “\.trash-\d+-[0-9a-f]+”/,
            );
            expect(trashed(root)).toEqual(["world/level.dat"]);
            expect(fs.readFileSync(path.join(root, "world_nether", "level.dat"), "utf8")).toBe("n");
        } finally {
            setLanguage("en");
        }
    });

    test("deleting the active world moves it and its Paper dimensions to the trash; a running server refuses", async () => {
        const mc = minecraftServer({
            software: "paper",
            files: { "world/level.dat": "w", "world/region/r.0.0.mca": "r", "world_nether/level.dat": "n", "world_the_end/level.dat": "e", "other/level.dat": "o" },
        });
        const listed = await listWorlds(mc.server);
        // Paper's dimension folders list under their world, not as worlds
        expect(listed.map((w) => [w.name, w.hasNether, w.hasEnd])).toEqual([
            ["world", true, true],
            ["other", false, false],
        ]);
        const running = testServer({ directory: mc.server.stored.directory }, { serverStatus: "online" });
        await expect(deleteActiveWorldDirs(running, "world")).rejects.toThrow("Stop the server before managing worlds");
        await deleteActiveWorldDirs(mc.server, "world");
        expect(trashed(mc.dir)).toEqual(["world/level.dat", "world/region/r.0.0.mca", "world_nether/level.dat", "world_the_end/level.dat"]);
        expect(fs.readFileSync(path.join(mc.dir, "other", "level.dat"), "utf8")).toBe("o");
    });

    test("a created world that never started is forgotten when deleted", async () => {
        const mc = minecraftServer({ files: { "server.properties": "level-name=world\n", "world/level.dat": "w" } });
        expect(await setActiveWorld(mc.server, "fresh", "12345")).toEqual({ activated: "fresh", created: true });
        expect((await listWorlds(mc.server)).map((w) => [w.name, w.generated])).toEqual([
            ["fresh", false],
            ["world", true],
        ]);
        await deleteActiveWorldDirs(mc.server, "fresh");
        expect((await listWorlds(mc.server)).map((w) => w.name)).toEqual(["world"]);
    });

    test("a name matching an existing folder in another case switches to it instead of forking a new world", async () => {
        const mc = minecraftServer({ files: { "server.properties": "level-name=other\n", "Survival/level.dat": "s", "other/level.dat": "o" } });
        expect(await setActiveWorld(mc.server, "survival")).toEqual({ activated: "Survival", created: false });
        expect(fs.readFileSync(path.join(mc.dir, "server.properties"), "utf8")).toContain("level-name=Survival");
        await expect(setActiveWorld(mc.server, "OTHER", "42")).rejects.toThrow("\"other\" already exists — a seed only applies to a new world");
        await expect(setActiveWorld(mc.server, "OTHER", undefined, true)).rejects.toThrow('A world named "other" already exists');
    });

    test("an unreadable server.properties refuses a reset instead of trashing the \"world\" folders", async () => {
        // a folder where the file should be: present, but no read succeeds
        const mc = minecraftServer({ files: { "server.properties/.keep": "", "world/level.dat": "w", "survival/level.dat": "s" } });
        await expect(resetWorldFiles(mc.server)).rejects.toThrow("Couldn't read server.properties to find the active world");
        await expect(listWorlds(mc.server)).rejects.toThrow("Couldn't read server.properties to find the active world");
        expect(trashed(mc.dir)).toEqual([]);
        expect(fs.readFileSync(path.join(mc.dir, "world", "level.dat"), "utf8")).toBe("w");
    });

    test("a world, player or log file that can't be read fails its listing instead of reading as missing", async () => {
        const mc = minecraftServer({ files: { "server.properties": "level-name=world\n", "world/level.dat": "w", "elsewhere/level.dat": "n", "ops.json/.keep": "", "logs/old.log": "log" } });
        fs.symlinkSync(path.join(mc.dir, "elsewhere"), path.join(mc.dir, "world_nether"));
        fs.symlinkSync(path.join(mc.dir, "logs", "old.log"), path.join(mc.dir, "logs", "latest.log"));
        await expect(listWorlds(mc.server)).rejects.toThrow("symbolic link");
        await expect(listPlayerStats(mc.server)).rejects.toThrow();
        await expect(listLogFiles(mc.server)).rejects.toThrow("symbolic link");
    });
});
