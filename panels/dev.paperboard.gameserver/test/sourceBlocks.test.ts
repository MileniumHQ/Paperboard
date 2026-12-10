// The Source games' blocks, run as Blocks runs them, on servers of the test
// daemon: Team Fortress 2's map rotation, Workshop maps and SourceMod, and
// Garry's Mod's map pictures. No Workshop is asked: what needs it is left to
// the calls' own tests.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { blockFile, blockFileBytes, type BlockFile } from "@mileniumhq/paperapi";
import { SourceMod } from "../src/games/source/sourcemod";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { gameServer } from "./helpers/game";
import { gameBlocks } from "./helpers/blocks";
import { tempDir, writeTree } from "./helpers/tmp";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

// what a compiled SourcePawn plugin starts with, little-endian
const SMX = Buffer.from([0x46, 0x46, 0x50, 0x53, 1, 2, 3]);
const ID = "[U:1:1408246345]";
const SKYLINE = { id: "3012345678", title: "Skyline", previewImageUrl: null, tags: ["Capture the Flag"], subscribers: 12, updated: 1 };

/** a TF2 server with two maps, a player it has seen, a Workshop map added, and SourceMod in its folder (not on) */
async function tf2Server() {
    const server = gameServer("team-fortress-2", {
        settings: { workshopMaps: [SKYLINE] },
        files: {
            "install/tf/maps/ctf_2fort.bsp": "bsp",
            "install/tf/maps/cp_dustbowl.bsp": "bsp",
            "install/tf/cfg/mapcycle.txt": "cp_dustbowl\nctf_2fort\n",
            "players.json": JSON.stringify([{ steamId: ID, name: "pxlkt", lastSeen: 1 }]),
        },
    });
    const packages = tempDir("gameserver-sm-packages-");
    writeTree(packages, {
        "metamod/bin/addons/metamod_x64.vdf": "64-bit loader",
        "sourcemod/bin/addons/sourcemod/bin/sourcemod.2.tf2.so": "sourcemod",
        "sourcemod/bin/addons/sourcemod/plugins/basecommands.smx": SMX,
        "sourcemod/bin/addons/sourcemod/configs/admins_simple.ini": "// admins\n",
        "sourcemod/bin/cfg/sourcemod/sourcemod.cfg": "",
    });
    await new SourceMod(server.dir).install(path.join(packages, "metamod", "bin"), path.join(packages, "sourcemod", "bin"));
    await server.server.game.initialize(false);
    return server;
}

describe("Team Fortress 2's blocks", () => {
    test("the rotation is read, set and handed back to the game's file as the Maps tab does, and any map name is taken where the server checks it", async () => {
        const { server } = await tf2Server();
        const { ids, run, read, choices } = await gameBlocks(server);
        for (const id of ["command.set-map-rotation", "command.reset-map-rotation", "value.map-rotation", "value.map-picture", "command.add-workshop-map", "command.remove-workshop-map", "value.workshop-maps"]) expect(ids()).toContain(id);
        expect(await read("map-rotation")).toEqual(["cp_dustbowl", "ctf_2fort"]);
        await run("set-map-rotation", { maps: ["ctf_2fort", "workshop/3012345678"] });
        expect(await read("map-rotation")).toEqual(["ctf_2fort", "workshop/3012345678"]);
        expect(server.settings.mapCycle).toEqual(["ctf_2fort", "workshop/3012345678"]);
        await expect(run("set-map-rotation", { maps: ["pl_nowhere"] })).rejects.toThrow("pl_nowhere is not installed");
        await run("reset-map-rotation");
        expect(server.settings.mapCycle).toBeNull();
        expect(await read("map-rotation")).toEqual(["cp_dustbowl", "ctf_2fort"]);

        // the dropdown offers the maps it has; another name reaches the server's own check
        expect((await choices("command.change-map", "map")).map((c) => c.value)).toEqual(["cp_dustbowl", "ctf_2fort", "workshop/3012345678"]);
        await expect(run("change-map", { map: "pl_nowhere" })).rejects.toThrow("pl_nowhere is not installed");
        await run("change-map", { map: "cp_dustbowl" });
        expect(server.settings.map).toBe("cp_dustbowl");
    });

    test("Workshop maps are listed by the names the server plays them by, and one is removed unless the server needs it", async () => {
        const { server } = await tf2Server();
        const { run, read, choices } = await gameBlocks(server);
        expect(await read("workshop-maps")).toEqual(["workshop/3012345678"]);
        expect(await choices("command.remove-workshop-map", "map")).toEqual([{ label: "Skyline", value: "workshop/3012345678" }]);
        await run("change-map", { map: "workshop/3012345678" });
        await expect(run("remove-workshop-map", { map: "workshop/3012345678" })).rejects.toThrow("Skyline was not removed. The server starts on it.");
        await run("change-map", { map: "ctf_2fort" });
        await run("remove-workshop-map", { map: "workshop/3012345678" });
        expect(await read("workshop-maps")).toEqual([]);
        await expect(run("add-workshop-map", { item: "Skyline" })).rejects.toThrow('"Skyline" is no Steam Workshop id or link');
    });

    test("SourceMod is turned on, its plugins switched, added from a file and removed, and its admins made by the names the server knows", async () => {
        const { server, dir } = await tf2Server();
        const { run, read, choices } = await gameBlocks(server);
        expect(await read("sourcemod")).toBe(false);
        await expect(read("admins")).rejects.toThrow("Turn SourceMod on in Mods first");
        await expect(run("add-plugin-file", { file: await blockFile("mine.smx", "application/octet-stream", SMX) })).rejects.toThrow("Turn SourceMod on before adding plugins");

        await run("set-sourcemod", { on: true });
        expect(await read("sourcemod")).toBe(true);
        expect(await run("add-plugin-file", { file: await blockFile("mine.smx", "application/octet-stream", SMX) })).toEqual(["mine.smx"]);
        expect(fs.readdirSync(path.join(dir, ".paperboard-transfer"))).toEqual([]);
        expect((await read<string[]>("plugins")).sort()).toEqual(["basecommands.smx", "mine.smx"]);
        expect((await choices("command.set-plugin", "plugin")).map((c) => c.value).sort()).toEqual(["basecommands.smx", "mine.smx"]);
        await run("set-plugin", { plugin: "mine.smx", on: false });
        expect(fs.existsSync(path.join(dir, "addons", "sourcemod", "plugins", "disabled", "mine.smx"))).toBe(true);
        await expect(run("remove-plugin", { plugin: "basecommands.smx" })).rejects.toThrow("comes with SourceMod");
        await run("remove-plugin", { plugin: "mine.smx" });
        expect(await read("plugins")).toEqual(["basecommands.smx"]);
        await expect(run("set-plugin", { plugin: "mine.smx", on: true })).rejects.toThrow('"Plugin" must be one of');

        await run("make-admin", { player: "pxlkt" });
        expect(await read("admins")).toEqual(["pxlkt"]);
        await expect(run("make-admin", { player: "stranger" })).rejects.toThrow("There's no player named stranger on this server");
        await run("remove-admin", { player: "pxlkt" });
        expect(await read("admins")).toEqual([]);
        expect(await read("bots")).toBe(0);
    });
});

describe("Garry's Mod's blocks", () => {
    test("a map's picture is the one the game has for it, and none for a map it has none of; there's no rotation, Workshop or SourceMod", async () => {
        const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("picture")]);
        const game = gameServer("garrys-mod", { files: { "install/garrysmod/maps/gm_flatgrass.bsp": "bsp" } });
        writeTree(game.dir, { "install/garrysmod/maps/thumb/gm_flatgrass.png": png });
        await game.server.game.initialize(false);
        const { ids, read } = await gameBlocks(game.server);
        for (const id of ["value.map-rotation", "value.workshop-maps", "value.sourcemod", "command.make-admin"]) expect(ids()).not.toContain(id);
        const picture = await read<BlockFile>("map-picture", { map: "gm_flatgrass" });
        expect(picture).toMatchObject({ name: "gm_flatgrass.png", type: "image/png" });
        expect(Buffer.from(await blockFileBytes(picture, picture.size))).toEqual(png);
        expect(await read("map-picture", { map: "workshop/3012345678" })).toBeNull();
    });
});
