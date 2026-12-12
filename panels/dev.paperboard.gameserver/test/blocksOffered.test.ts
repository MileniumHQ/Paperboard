// A server offers Blocks only the blocks its software can run: a Paper
// server has no modpack blocks, and they come once it runs Fabric.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { strToU8 } from "fflate";
import { blockFile, memoryBlocks } from "@mileniumhq/paperapi";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { minecraftServer } from "./helpers/minecraft";
import { PANEL_ID } from "../src/servers";
import { offerBlocks, sharedBlocks, sharedTypes, mergeBlocks } from "../src/service/blocks";
import { minecraftBlockTypes } from "../src/games/minecraft/blocks";

// the server's process registry is the daemon's
let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon.stop();
});

describe("a server's blocks follow what its software can do", () => {
    test("a block whose call the software lacks isn't offered, and comes once the software has it", async () => {
        const { server } = minecraftServer({ software: "paper" });
        const memory = memoryBlocks(PANEL_ID);
        await memory.panel.register({ types: [...sharedTypes(() => [], () => []), ...minecraftBlockTypes] });
        const project = await memory.defineProject({ id: server.id, name: server.name });
        const replaced: string[][] = [];
        const handle = { ...project, replace: async (source: Parameters<typeof project.replace>[0]) => {
            const set = typeof source === "function" ? await source() : source;
            replaced.push((set?.commands ?? []).map((c) => c.id).filter((id) => id.includes("modpack")));
            await project.replace(source);
        } };
        const offered = offerBlocks(server, handle, async () => mergeBlocks(sharedBlocks(server), await server.game.blocks!()), () => {});
        const listed = () => memory.list().map((b) => b.entry).filter((e) => e.startsWith(`${server.id}/`) && e.includes("modpack")).sort();

        await offered.refresh();
        expect(listed()).toEqual([`${server.id}/value.modpack`]);
        // nothing it can do changed: nothing is offered again
        await offered.refresh();
        expect(replaced).toEqual([[]]);

        server.setState({ serverSoftware: "fabric" });
        await offered.refresh();
        expect(listed()).toEqual([`${server.id}/command.install-modpack`, `${server.id}/command.remove-modpack`, `${server.id}/command.upload-modpack`, `${server.id}/value.modpack`]);
        expect(await memory.read("modpack", {}, { project: server.id })).toBeNull();
        // an uploaded pack reaches the install under any name, is checked there, and leaves nothing staged
        const upload = async (name: string) => memory.run("upload-modpack", { file: await blockFile(name, "application/octet-stream", strToU8("not a zip")) }, { project: server.id });
        await expect(upload("My Pack.mrpack")).rejects.toThrow("The uploaded modpack is not a zip file");
        await expect(upload("server.zip")).rejects.toThrow("Upload Modpack takes a .mrpack file, and server.zip isn't one");
        expect(fs.readdirSync(path.join(await server.root(), ".paperboard-transfer"))).toEqual([]);

        server.setState({ serverSoftware: "paper" });
        await offered.refresh();
        expect(listed()).toEqual([`${server.id}/value.modpack`]);
        await expect(memory.run("install-modpack", { modpack: "fabulously-optimized" }, { project: server.id })).rejects.toThrow("is not registered or unavailable");
    });
});
