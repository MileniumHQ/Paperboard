// Drive's blocks, run the way the Blocks panel runs them: through PaperAPI's
// registry in memory, which checks what they register, take and give back
// as the daemon's does, over a real drive on disk.
import { describe, expect, onTestFinished, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { closeTransport, memoryBlocks, releaseBlockFiles, type BackupRecord, type BlockFile } from "@mileniumhq/paperapi";
import os from "node:os";
import { buildCrane, startCrane } from "testkit/craneBinary";
import { driveBlocks } from "../src/blocks";
import { OWN_PLACE, PANEL_ID } from "../src/lib/contract";
import { Protection } from "../src/lib/protection";
import { FOUND_MAX } from "../src/lib/search";
import { following } from "../src/lib/following";
import { Stars } from "../src/lib/starred";
import { openDrive } from "./helpers/drive";

const allowedPorts: Set<number> = (globalThis as any)[Symbol.for("paperboard.drive.test.daemonPorts")];

async function blocks() {
    const t = await openDrive();
    const changes: string[][] = [];
    const backedUp: string[] = [];
    const protection = new Protection({
        saved: path.join(t.outside, "protected.json"),
        where: () => ({ root: t.root, disk: null }),
        nameOf: () => "Drive",
        onChange: () => {},
        onProblem: () => {},
        backups: { create: async (target) => (backedUp.push(target), {} as BackupRecord), list: async () => [], delete: async () => {} },
    });
    onTestFinished(() => protection.close());
    const stars = new Stars(path.join(t.outside, "starred.json"));
    // the service's own wiring, with a failure to follow told to the test
    const follows = following(stars, async (change) => void (await change));
    const registry = memoryBlocks(PANEL_ID);
    await registry.panel.register(
        driveBlocks(
            t.drive,
            protection,
            {
                protect: (...args) => protection.protect(...args),
                moved: async (from, to) => {
                    await follows.moved(from, to);
                    await protection.moved(from, to);
                },
                toTrash: (paths) => follows.toTrash(OWN_PLACE, t.drive, paths),
                putBack: (ids) => follows.putBack(OWN_PLACE, t.drive, ids),
                removeFromTrash: (ids) => follows.removeFromTrash(OWN_PLACE, t.drive.trash, ids),
                star: async (paths, starred) => void (await stars.set(OWN_PLACE, paths, starred)),
                starred: async () => (await stars.list(async () => t.drive)).map(({ entry }) => entry.path),
            },
            (folders) => changes.push(folders),
        ),
    );
    return { ...t, registry, changes, protection, backedUp };
}

describe("Drive's blocks", () => {
    test("registers its values, commands and events, and nothing of the page's", async () => {
        const { registry } = await blocks();
        expect(
            registry
                .list()
                .map((b) => b.entry)
                .sort(),
        ).toEqual([
            "command.back-up-now",
            "command.create-folder",
            "command.delete",
            "command.empty-trash",
            "command.move",
            "command.protect-folder",
            "command.put-back",
            "command.rename",
            "command.save-file",
            "command.star",
            "command.unprotect-folder",
            "command.unstar",
            "command.write-text-file",
            "event.disk-plugged-in",
            "event.disk-unplugged",
            "type.item",
            "value.backed-up-folders",
            "value.file",
            "value.files-in-folder",
            "value.find-files",
            "value.starred-items",
            "value.text-of-file",
        ]);
    });

    test("a disk coming and going fires with what the events declare", async () => {
        const { registry } = await blocks();
        await registry.panel.fire("disk-plugged-in", { name: "Samsung T7", folder: "/run/media/pxl/Samsung T7" });
        await registry.panel.fire("disk-unplugged", { name: "Samsung T7", folder: "/run/media/pxl/Samsung T7" });
        await expect(registry.panel.fire("disk-plugged-in", { name: "Samsung T7" })).rejects.toThrow();
    });

    test("a flow makes a folder, writes a file into it, reads it, and lists it", async () => {
        const { registry, root, changes } = await blocks();
        expect(await registry.run("create-folder", { name: "Notes" })).toBe("Notes");
        expect(await registry.run("write-text-file", { file: "Notes/today.md", text: "# Today" })).toBe("Notes/today.md");
        expect(await registry.read("text-of-file", { file: "Notes/today.md" })).toBe("# Today");
        expect(fs.readFileSync(path.join(root, "Notes/today.md"), "utf8")).toBe("# Today");
        expect(await registry.read("files-in-folder", { folder: "Notes" })).toEqual(["Notes/today.md"]);
        expect(await registry.read("files-in-folder", {})).toEqual(["Notes"]);
        expect(await registry.property("item", "name", "Notes/today.md")).toBe("today.md");
        expect(await registry.property("item", "folder", "Notes")).toBe(true);
        expect(await registry.property("item", "size", "Notes/today.md")).toBe(7);
        expect(await registry.property("item", "parent", "Notes/today.md")).toBe("Notes");
        // each change names the folders it touched, so open windows list them again
        expect(changes).toEqual([[""], ["Notes", ""]]);
    });

    test("a flow hands a file of the drive on, bigger than one message, and saves one it was given, leaving nothing half written", async () => {
        const { registry, root, put } = await blocks();
        // a real daemon over this process's throwaway data folder, which the SDK finds as a service's would
        const bin = fs.mkdtempSync(path.join(os.tmpdir(), "drive-crane-"));
        onTestFinished(() => fs.rmSync(bin, { recursive: true, force: true }));
        const daemon = await startCrane(buildCrane(bin), process.env.PAPERBOARD_DIR!);
        allowedPorts.add(daemon.port);
        onTestFinished(async () => {
            closeTransport();
            allowedPorts.delete(daemon.port);
            await daemon.stop();
        });
        // past the 20 MB one daemon message carries, so only HTTP moves it
        const world = randomBytes(21 * 1024 * 1024);
        fs.mkdirSync(path.join(root, "Worlds"));
        fs.writeFileSync(path.join(root, "Worlds/Survival.zip"), world);
        const file = await registry.read<BlockFile>("file", { file: "Worlds/Survival.zip" });
        expect(file).toMatchObject({ name: "Survival.zip", type: "application/zip", size: world.length });
        expect(await registry.run("save-file", { file, path: "Backups/Survival/world.zip" })).toBe("Backups/Survival/world.zip");
        expect(fs.readFileSync(path.join(root, "Backups/Survival/world.zip")).equals(world)).toBe(true);
        // left without a path, it goes to the top under its own name, and nothing but it lands
        expect(await registry.run("save-file", { file })).toBe("Survival.zip");
        expect(fs.readdirSync(root).sort()).toEqual(["Backups", "Survival.zip", "Worlds"]);
        put("Pictures/icon.png", "\x89PNG");
        expect(await registry.read("file", { file: "Pictures/icon.png" })).toMatchObject({ name: "icon.png", type: "image/png", size: Buffer.byteLength("\x89PNG") });
        await expect(registry.read("file", { file: "Pictures" })).rejects.toThrow("isn't a file");
        // one that is no longer kept saves nothing, and leaves nothing behind
        await releaseBlockFiles([file]);
        await expect(registry.run("save-file", { file, path: "Gone.zip" })).rejects.toThrow("Reading Survival.zip failed: That file is no longer kept");
        expect(fs.readdirSync(root).sort()).toEqual(["Backups", "Pictures", "Survival.zip", "Worlds"]);
    });

    test("a flow renames, moves and deletes", async () => {
        const { registry, drive, root, put, changes } = await blocks();
        put("draft.md", "draft");
        await registry.run("create-folder", { name: "Archive" });
        expect(await registry.run("rename", { item: "draft.md", name: "final.md" })).toBe("final.md");
        expect(await registry.run("move", { item: "final.md", folder: "Archive" })).toBe("Archive/final.md");
        expect(await registry.read("files-in-folder", { folder: "Archive" })).toEqual(["Archive/final.md"]);
        await registry.run("delete", { item: "Archive" });
        expect(await drive.list("")).toEqual([]);
        expect((await drive.trash.list()).map((item) => item.path)).toEqual(["Archive"]);
        await registry.run("empty-trash", {});
        expect(fs.readdirSync(root)).toEqual([]);
        expect(changes.slice(-3)).toEqual([["Archive", ""], [""], []]);
    });

    test("a flow stars files, whose stars follow them as they move, and leave while they're in the trash", async () => {
        const { registry, put } = await blocks();
        put("Photos/beach.jpg", "1");
        put("notes.md", "2");
        await registry.run("star", { item: "Photos/beach.jpg" });
        await registry.run("star", { item: "notes.md" });
        expect(await registry.read("starred-items", {})).toEqual(["notes.md", "Photos/beach.jpg"]);
        await registry.run("rename", { item: "Photos", name: "Pictures" });
        await registry.run("create-folder", { name: "Archive" });
        await registry.run("move", { item: "notes.md", folder: "Archive" });
        expect(await registry.read("starred-items", {})).toEqual(["Archive/notes.md", "Pictures/beach.jpg"]);
        await registry.run("delete", { item: "Pictures" });
        expect(await registry.read("starred-items", {})).toEqual(["Archive/notes.md"]);
        await registry.run("put-back", { item: "Pictures" });
        expect(await registry.read("starred-items", {})).toEqual(["Archive/notes.md", "Pictures/beach.jpg"]);
        await registry.run("unstar", { item: "Archive/notes.md" });
        expect(await registry.read("starred-items", {})).toEqual(["Pictures/beach.jpg"]);
        // a new file where a starred one was isn't starred; emptying the trash takes the old one's star
        await registry.run("delete", { item: "Pictures/beach.jpg" });
        put("Pictures/beach.jpg", "new");
        expect(await registry.read("starred-items", {})).toEqual([]);
        await registry.run("empty-trash", {});
        await registry.run("star", { item: "Pictures/beach.jpg" });
        expect(await registry.read("starred-items", {})).toEqual(["Pictures/beach.jpg"]);
        await expect(registry.run("star", { item: "missing.md" })).rejects.toThrow();
    });

    test("a flow puts back what it deleted, in folders that are gone too", async () => {
        const { registry, put } = await blocks();
        put("Photos/2024/beach.jpg", "1");
        await registry.run("delete", { item: "Photos/2024/beach.jpg" });
        await registry.run("delete", { item: "Photos" });
        expect(await registry.run("put-back", { item: "Photos/2024/beach.jpg" })).toBe("Photos/2024/beach.jpg");
        await expect(registry.run("put-back", { item: "Photos/2024/beach.jpg" })).rejects.toThrow("isn't in the trash");
    });

    test("a flow finds files, and backs a folder up, which keeps its backups when it's renamed", async () => {
        const { registry, put, protection, backedUp } = await blocks();
        put("Photos/beach.jpg", "1");
        expect(await registry.read("find-files", { words: "beach" })).toEqual(["Photos/beach.jpg"]);
        await registry.run("protect-folder", { folder: "Photos", hours: 24, keep: 3 });
        await registry.run("rename", { item: "Photos", name: "Pictures" });
        expect(await registry.read("backed-up-folders", {})).toEqual(["Pictures"]);
        await registry.run("back-up-now", { folder: "Pictures" });
        expect(backedUp).toEqual([protection.all()[0]!.id]);
        await registry.run("unprotect-folder", { folder: "Pictures" });
        expect(await registry.read("backed-up-folders", {})).toEqual([]);
        await expect(registry.run("back-up-now", { folder: "Pictures" })).rejects.toThrow("isn't backed up");
    });

    test("a flow that looks for files is told when there are too many, never given some of them", async () => {
        const { registry, root } = await blocks();
        for (let i = 0; i <= FOUND_MAX; i++) fs.writeFileSync(path.join(root, `n${i}`), "");
        await expect(registry.read("find-files", { words: "n" })).rejects.toThrow("More than");
        expect(await registry.read("find-files", { words: "n1000" })).toEqual(["n1000"]);
    });

    test("a flow can't reach outside the drive, and says why", async () => {
        const { registry, outside } = await blocks();
        fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
        await expect(registry.read("text-of-file", { file: "../outside/secret.txt" })).rejects.toThrow("isn't a path in the drive");
        await expect(registry.run("write-text-file", { file: "../outside/secret.txt", text: "x" })).rejects.toThrow("isn't a path in the drive");
        await expect(registry.run("delete", { item: "../outside" })).rejects.toThrow("isn't a path in the drive");
        await expect(registry.run("create-folder", { name: "../x" })).rejects.toThrow("can't have “/”");
        expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("secret");
    });
});
