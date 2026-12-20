import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { strToU8, zipSync } from "fflate";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { minecraftServer, type McServer } from "./helpers/minecraft";
import { readTree } from "./helpers/tmp";
import { startServerInstance, stopServerInstance } from "../src/service/lifecycle";
import { exportWorld, importWorld } from "../src/service/worldTransfer";
import { recoverPausedSaving, withSavingPaused } from "../src/games/minecraft/saving";
import { WORLD_TRANSFER_DIR } from "../src/core/worldArchive";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

const MARKER = ".paperboard-saving-paused";
const WORLD = {
    "server.properties": "level-name=world\n",
    "world/level.dat": "level",
    "world/region/r.0.0.mca": "region \u0000\u0001 bytes",
    "world_nether/DIM-1/region/r.0.0.mca": "nether",
    "world_the_end/DIM1/region/r.0.0.mca": "end",
};

async function online(mc: McServer): Promise<void> {
    await startServerInstance(mc.server);
    await mc.server.waitFor((s) => s.serverStatus === "online", "the server to come online");
}

async function offline(mc: McServer): Promise<void> {
    const exit = mc.nextExit();
    await stopServerInstance(mc.server);
    expect(await exit).toBe(0);
}

/** a zip put in the transfer folder, as the page uploads it */
function upload(mc: McServer, name: string, entries: Record<string, string>): void {
    const dir = path.join(mc.dir, WORLD_TRANSFER_DIR);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)]))));
}

/** a zip64 archive of stored files, as tools write one for a world over 4 GB: every size and place is in the zip64 fields */
function zip64(entries: Record<string, Buffer>): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, data] of Object.entries(entries)) {
        const nameBytes = Buffer.from(name);
        const extra = Buffer.alloc(20);
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(16, 2);
        extra.writeBigUInt64LE(BigInt(data.length), 4);
        extra.writeBigUInt64LE(BigInt(data.length), 12);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(45, 4);
        local.writeUInt32LE(0xffffffff, 18);
        local.writeUInt32LE(0xffffffff, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        local.writeUInt16LE(extra.length, 28);
        locals.push(local, nameBytes, extra, data);
        const centralExtra = Buffer.alloc(28);
        centralExtra.writeUInt16LE(0x0001, 0);
        centralExtra.writeUInt16LE(24, 2);
        centralExtra.writeBigUInt64LE(BigInt(data.length), 4);
        centralExtra.writeBigUInt64LE(BigInt(data.length), 12);
        centralExtra.writeBigUInt64LE(BigInt(offset), 20);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(45, 4);
        central.writeUInt16LE(45, 6);
        central.writeUInt32LE(0xffffffff, 20);
        central.writeUInt32LE(0xffffffff, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt16LE(centralExtra.length, 30);
        central.writeUInt32LE(0xffffffff, 42);
        centrals.push(central, nameBytes, centralExtra);
        offset += local.length + nameBytes.length + extra.length + data.length;
    }
    const directory = Buffer.concat(centrals);
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(Object.keys(entries).length), 24);
    record.writeBigUInt64LE(BigInt(Object.keys(entries).length), 32);
    record.writeBigUInt64LE(BigInt(directory.length), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0xffff, 8);
    end.writeUInt16LE(0xffff, 10);
    end.writeUInt32LE(0xffffffff, 12);
    end.writeUInt32LE(0xffffffff, 16);
    return Buffer.concat([...locals, directory, record, locator, end]);
}

const saveCommands = (mc: McServer) => mc.commands().filter((c) => c.startsWith("save"));
const worldFolders = (mc: McServer) => fs.readdirSync(mc.dir).filter((f) => !f.startsWith(".")).sort();

// World export pauses saving safely; import refuses zip slip.
describe("world transfer", () => {
    test("exporting the world being played pauses saving around the copy, and re-importing it is byte for byte", async () => {
        const mc = minecraftServer({ files: WORLD });
        await online(mc);
        const exported = await exportWorld(mc.server, "world");
        expect(exported.file).toBe("world.zip");
        await mc.received("save-on");
        expect(saveCommands(mc)).toEqual(["save-off", "save-all flush", "save-on"]);
        expect(fs.existsSync(path.join(mc.dir, MARKER))).toBe(false);
        expect(fs.statSync(path.join(mc.dir, WORLD_TRANSFER_DIR, "world.zip")).size).toBe(exported.bytes);

        expect(await importWorld(mc.server, "world.zip", "copy")).toEqual({ name: "copy", folders: ["copy", "copy_nether", "copy_the_end"] });
        const tree = readTree(mc.dir);
        for (const [file, content] of Object.entries(WORLD)) {
            if (file.includes("/")) expect([file, tree[file.replace(/^world/, "copy")]]).toEqual([file, content]);
        }
        // the uploaded archive is removed once unpacked, and no staging is left
        expect(fs.readdirSync(path.join(mc.dir, WORLD_TRANSFER_DIR))).toEqual([]);
        await offline(mc);
    });

    test("the paused marker exists for the whole copy, and a failed copy still turns saving back on and leaves no file", async () => {
        const mc = minecraftServer({ files: WORLD });
        await online(mc);
        let markerDuringCopy = false;
        await withSavingPaused(mc.server, async () => {
                markerDuringCopy = fs.existsSync(path.join(mc.dir, MARKER));
            });
        expect(markerDuringCopy).toBe(true);
        expect(fs.existsSync(path.join(mc.dir, MARKER))).toBe(false);

        // a region file the copy cannot read
        const locked = path.join(mc.dir, "world", "region", "r.0.0.mca");
        fs.chmodSync(locked, 0o000);
        try {
            await expect(exportWorld(mc.server, "world")).rejects.toThrow(/EACCES|permission denied/i);
        } finally {
            fs.chmodSync(locked, 0o644);
        }
        await mc.received("save-on", 1);
        expect(saveCommands(mc)).toEqual(["save-off", "save-all flush", "save-on", "save-off", "save-all flush", "save-on"]);
        expect(fs.existsSync(path.join(mc.dir, MARKER))).toBe(false);
        expect(fs.existsSync(path.join(mc.dir, WORLD_TRANSFER_DIR, "world.zip"))).toBe(false);
        await offline(mc);
    });

    test("a pause the last service left behind is ended at start-up, and a world that is not being played is copied without pausing", async () => {
        const mc = minecraftServer({ files: { ...WORLD, "other/level.dat": "other" } });
        expect(await recoverPausedSaving(mc.server)).toBe(false);
        await online(mc);
        fs.writeFileSync(path.join(mc.dir, MARKER), "2026-01-01T00:00:00.000Z");
        expect(await recoverPausedSaving(mc.server)).toBe(true);
        await mc.received("save-on");
        expect(fs.existsSync(path.join(mc.dir, MARKER))).toBe(false);

        await exportWorld(mc.server, "other");
        expect(saveCommands(mc)).toEqual(["save-on"]);
        await offline(mc);
    });

    test("a starting or stopping server refuses the copy, and only one transfer runs at a time", async () => {
        const mc = minecraftServer({ files: WORLD, state: { serverStatus: "starting" } });
        await expect(exportWorld(mc.server, "world")).rejects.toThrow("Wait until the server has finished starting or stopping");
        expect(fs.existsSync(path.join(mc.dir, WORLD_TRANSFER_DIR, "world.zip"))).toBe(false);

        mc.server.setState({ serverStatus: "offline" });
        const first = exportWorld(mc.server, "world");
        await expect(importWorld(mc.server, "world.zip", "second")).rejects.toThrow("Another world upload or download is running");
        await first;
        expect(worldFolders(mc)).toEqual(["eula.txt", "server.jar", "server.properties", "world", "world_nether", "world_the_end"]);
    });

    test("an import with a path out of the world, or a bad transfer file name, writes nothing and removes the upload", async () => {
        const mc = minecraftServer({ files: WORLD });
        const before = readTree(mc.dir);
        const slips: Record<string, string>[] = [
            { "level.dat": "x", "../evil.txt": "pwned" },
            { "MyWorld/level.dat": "x", "MyWorld/../../evil.txt": "pwned" },
            { "MyWorld/level.dat": "x", "MyWorld/region/..\\..\\evil.txt": "pwned" },
            { "MyWorld/level.dat": "x", "MyWorld//evil.txt": "pwned" },
        ];
        for (const entries of slips) {
            upload(mc, "slip.zip", entries);
            await expect(importWorld(mc.server, "slip.zip", "imported")).rejects.toThrow("unsafe file path");
            expect(fs.existsSync(path.join(mc.dir, WORLD_TRANSFER_DIR, "slip.zip"))).toBe(false);
        }
        for (const bad of ["../world.zip", "/etc/passwd.zip", "a/b.zip", "x.txt", ".hidden.zip", "a..b.zip"]) {
            await expect(importWorld(mc.server, bad, "imported")).rejects.toThrow("That is not a world transfer file");
        }
        expect(fs.existsSync(path.join(path.dirname(mc.dir), "evil.txt"))).toBe(false);
        const after = readTree(mc.dir);
        delete after[`${WORLD_TRANSFER_DIR}/`];
        expect(after).toEqual(before);
    });

    test("an import refuses a name already used in any case or dimension, and a zip with no world or several", async () => {
        const mc = minecraftServer({ files: { ...WORLD, "Taken_nether/level.dat": "n" } });
        const world = { "MyWorld/level.dat": "x", "MyWorld/region/r.0.0.mca": "r" };
        for (const name of ["WORLD", "taken"]) {
            upload(mc, "w.zip", world);
            await expect(importWorld(mc.server, "w.zip", name)).rejects.toThrow("already exists");
        }
        upload(mc, "w.zip", { "readme.txt": "no world here", "MyWorld/region/r.0.0.mca": "r" });
        await expect(importWorld(mc.server, "w.zip", "fresh")).rejects.toThrow("it has no level.dat, so it is not a Minecraft world");
        upload(mc, "w.zip", { "One/level.dat": "1", "Two/level.dat": "2" });
        await expect(importWorld(mc.server, "w.zip", "fresh")).rejects.toThrow("it holds more than one world");
        upload(mc, "w.zip", world);
        await expect(importWorld(mc.server, "w.zip", "bad name;rm")).rejects.toThrow("is not a usable world name");
        expect(worldFolders(mc)).toEqual(["Taken_nether", "eula.txt", "server.jar", "server.properties", "world", "world_nether", "world_the_end"]);

        // a nested world with its own dimensions comes in under the new name
        upload(mc, "w.zip", { "saves/Mine/level.dat": "m", "saves/Mine_nether/DIM-1/x": "n", "saves/Other.txt": "skip" });
        expect(await importWorld(mc.server, "w.zip", "Mine")).toEqual({ name: "Mine", folders: ["Mine", "Mine_nether"] });
        expect(readTree(path.join(mc.dir, "Mine_nether"))).toEqual({ "DIM-1/": "", "DIM-1/x": "n" });
    });
    test("a world's file whose bytes look like zip headers comes back byte for byte, as does a zip64 world, and a damaged one is refused", async () => {
        // a stored region file holding each header a zip's entries and directory begin with, as random region data can
        const signatures = [[0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x07, 0x08], [0x50, 0x4b, 0x01, 0x02]].map((bytes) => Buffer.from(bytes));
        const region = Buffer.concat([Buffer.from(crypto.getRandomValues(new Uint8Array(70_000))), ...signatures.flatMap((sig) => [sig, Buffer.alloc(40, 7)]), Buffer.from(crypto.getRandomValues(new Uint8Array(70_000)))]);
        const mc = minecraftServer({ files: { ...WORLD, "world/region/r.0.0.mca": "" } });
        fs.writeFileSync(path.join(mc.dir, "world", "region", "r.0.0.mca"), region);
        await exportWorld(mc.server, "world");
        await importWorld(mc.server, "world.zip", "copy");
        expect(fs.readFileSync(path.join(mc.dir, "copy", "region", "r.0.0.mca")).equals(region)).toBe(true);

        const dir = path.join(mc.dir, WORLD_TRANSFER_DIR);
        fs.writeFileSync(path.join(dir, "big.zip"), zip64({ "Big/level.dat": Buffer.from("level"), "Big/region/r.0.0.mca": region }));
        expect(await importWorld(mc.server, "big.zip", "Big")).toEqual({ name: "Big", folders: ["Big"] });
        expect(fs.readFileSync(path.join(mc.dir, "Big", "region", "r.0.0.mca")).equals(region)).toBe(true);

        // a deflated file whose bytes were changed fails as damaged, and nothing of it is kept
        const packed = Buffer.from(zipSync({ "Bad/level.dat": strToU8("level"), "Bad/data.dat": strToU8("x".repeat(5000)) }, { level: 9 }));
        const data = packed.indexOf(Buffer.from("Bad/data.dat")) + "Bad/data.dat".length;
        packed.fill(0xff, data, data + 6);
        fs.writeFileSync(path.join(dir, "bad.zip"), packed);
        await expect(importWorld(mc.server, "bad.zip", "Bad")).rejects.toThrow("This zip is damaged");
        expect(fs.existsSync(path.join(mc.dir, "Bad"))).toBe(false);
        expect(fs.readdirSync(dir)).toEqual([]);
    });
});
