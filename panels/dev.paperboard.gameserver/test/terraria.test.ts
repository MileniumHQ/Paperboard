// Terraria's blocks, run the way the Blocks panel runs them, on servers of the
// test daemon: New World's settings, a world's file in and out, the release
// to install, and the mod blocks a tModLoader server has.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { blockFile, blockFileBytes, type BlockFile } from "@mileniumhq/paperapi";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { gameServer, type GameServer } from "./helpers/game";
import { freePort } from "./helpers/palworld";
import { placeStandIn } from "./helpers/standIn";
import { terrariaWorld } from "./helpers/terrariaWorld";
import { gameBlocks } from "./helpers/blocks";
import { entrypoint, releaseFor, tmodloaderReleases } from "../src/games/terraria/catalog";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

const release = releaseFor("1.4.5.8");

async function terrariaServer(settings: Record<string, unknown> = {}): Promise<GameServer> {
    const server = gameServer("terraria", {
        settings: { configured: true, version: release.version, port: await freePort(), ...settings },
        files: { [`install/${release.directory}/manifest.json`]: JSON.stringify({ software: "vanilla", version: release.version, sha256: release.sha256, os: process.platform, arch: process.arch }) },
    });
    placeStandIn("fakeTerraria", path.join(server.dir, "install", release.directory, entrypoint(process.platform)));
    await server.server.game.initialize(false);
    // the service reads the options as it starts a server: its software decides which blocks it offers
    await server.server.game.loadOptions();
    return server;
}

const wld = (title: string) => blockFile(`${title}.wld`, "application/octet-stream", terrariaWorld(title));
const uploads = (server: GameServer) => fs.readdirSync(path.join(server.dir, ".terraria-upload"));

describe("Terraria's blocks", () => {
    test("Create World takes New World's size, difficulty and seed, and a seed left out is a random one", async () => {
        const server = await terrariaServer({ autocreate: "2", difficulty: "1", seed: "old" });
        const { run, choices } = await gameBlocks(server.server);
        expect(await choices("command.create-world", "autocreate")).toEqual([{ label: "Small", value: "1" }, { label: "Medium", value: "2" }, { label: "Large", value: "3" }]);
        await run("create-world", { world: "Big", autocreate: "3", difficulty: "2", seed: "42" });
        expect(server.server.settings).toMatchObject({ world: "Big", autocreate: "3", difficulty: "2", seed: "42" });
        // what New World last used is not what a block makes
        await run("create-world", { world: "Plain" });
        expect(server.server.settings).toMatchObject({ world: "Plain", autocreate: "1", difficulty: "0", seed: "" });
        await expect(run("create-world", { world: "Odd", autocreate: "9" })).rejects.toThrow('"World size" must be one of Small, Medium, Large');
        expect(server.server.settings.world).toBe("Plain");
    });

    test("a world comes in from a file, named as it names itself or as given, and goes out as its file; what is no world is refused and not kept", async () => {
        const server = await terrariaServer();
        const { run, read } = await gameBlocks(server.server);
        await run("import-world", { file: await wld("Shiny Place") });
        await run("import-world", { file: await wld("Other"), world: "Named" });
        const names = (await read("worlds")).map((w: { name: string }) => w.name);
        expect(names).toContain("Shiny Place");
        expect(names).toContain("Named");
        expect(uploads(server)).toEqual([]);

        const out: BlockFile = await read("world-file", { world: "Shiny Place" });
        expect(out.name).toBe("Shiny Place.wld");
        expect(Buffer.from(await blockFileBytes(out, out.size))).toEqual(fs.readFileSync(path.join(server.dir, "worlds", "Shiny Place.wld")));
        // the active world before its first start has no file
        await expect(read("world-file", { world: "World" })).rejects.toThrow("is made on the server's next start");
        await expect(read("world-file", { world: "Nowhere" })).rejects.toThrow('This server has no world named "Nowhere"');

        await expect(run("import-world", { file: await blockFile("notes.wld", "text/plain", new TextEncoder().encode("not a world")) })).rejects.toThrow();
        await expect(run("import-world", { file: await wld("Again"), world: "Named" })).rejects.toThrow('A world named "Named" already exists');
        expect(uploads(server)).toEqual([]);
    });

    test("Install Terraria offers each software's releases, and is refused as setup refuses it", async () => {
        const server = await terrariaServer();
        const { choices, run } = await gameBlocks(server.server);
        const versions = async (software?: string) => (await choices("command.install-terraria", "version", software ? { software } : {})).map((c) => c.value);
        expect(await versions("vanilla")).toEqual([release.version]);
        expect(await versions("tmodloader")).toEqual(tmodloaderReleases.map((r) => r.version));
        // nothing to list until the software is picked, as every dropdown that follows another
        expect(await versions()).toEqual([]);
        // the version is one of the software's own
        await expect(run("install-terraria", { software: "vanilla", version: tmodloaderReleases[0].version })).rejects.toThrow('"Version" must be one of');
        await expect(run("install-terraria", { software: "tmodloader", version: tmodloaderReleases[0].version })).rejects.toThrow("This server runs Vanilla. Create a new server for tModLoader.");
    });

    test("the mod blocks are offered on tModLoader alone, and a mod file reaches Mods' upload check under its own name", async () => {
        const modBlocks = ["command.add-mod-file", "command.install-mod", "command.remove-mod", "command.update-mods", "value.mods"];
        const vanilla = await gameBlocks((await terrariaServer()).server);
        expect(vanilla.ids().filter((id) => modBlocks.includes(id))).toEqual([]);

        const modded = await terrariaServer({ software: "tmodloader", version: tmodloaderReleases[0].version });
        const { ids, run, read } = await gameBlocks(modded.server);
        expect(ids().filter((id) => modBlocks.includes(id))).toEqual(modBlocks);
        expect(await read("mods")).toEqual([]);
        expect(await run("update-mods")).toEqual([]);
        await expect(run("add-mod-file", { file: await blockFile("notes.txt", "text/plain", new TextEncoder().encode("hi")) })).rejects.toThrow("Nothing was added. notes.txt: is not a .tmod file");
        expect(fs.readdirSync(path.join(modded.dir, ".paperboard-transfer"))).toEqual([]);
        // a mod is one the server has
        await expect(run("remove-mod", { mod: "Gone.tmod" })).rejects.toThrow('"Mod" must be one of');
    });
});
