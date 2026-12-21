// Drive's blocks, run the way the Blocks panel runs them: through PaperAPI's
// registry in memory, which checks what they register, take and give back
// as the daemon's does, over a real drive on disk.
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { blockFileBytes, closeTransport, memoryBlocks, releaseBlockFiles, type BackupRecord, type BackupsAtLocation, type BlockFile } from "@mileniumhq/paperapi";
import os from "node:os";
import { buildCrane, startCrane } from "testkit/craneBinary";
import { driveBlocks, fileEvent } from "../src/blocks";
import { OWN_PLACE, PANEL_ID } from "../src/lib/contract";
import { Protection } from "../src/lib/protection";
import { FOUND_MAX } from "../src/lib/search";
import { following } from "../src/lib/following";
import { Stars } from "../src/lib/starred";
import { Recents } from "../src/lib/recents";
import { Transfers, type RemoteDrive } from "../src/lib/transfers";
import { Places, type DiskSource } from "../src/lib/places";
import { openDrive } from "./helpers/drive";

const allowedPorts: Set<number> = (globalThis as any)[Symbol.for("paperboard.drive.test.daemonPorts")];

// the daemon is built once for the file, before any test's clock starts: a cold Go build outlasts one test
let bin = "";
let craneBinary = "";
beforeAll(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), "drive-crane-"));
    craneBinary = buildCrane(bin);
}, 600_000);
afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

/** A real daemon over this process's throwaway data folder, which the SDK finds as a service's would. */
async function daemon() {
    const crane = await startCrane(craneBinary, process.env.PAPERBOARD_DIR!);
    allowedPorts.add(crane.port);
    onTestFinished(async () => {
        closeTransport();
        allowedPorts.delete(crane.port);
        await crane.stop();
    });
}

async function blocks() {
    const t = await openDrive();
    // another computer's drive, as its service answers
    const other = await openDrive();
    const remote: RemoteDrive = {
        part: (rel) => other.drive.part(rel),
        parts: (folder) => other.drive.parts(folder),
        read: async (rel, offset) => {
            const piece = await other.drive.read(rel, offset);
            return { ...piece, data: piece.data.toString("base64") };
        },
        delete: (paths) => other.drive.delete(paths),
    };
    // the backup locations as the daemon answers: each backup holds its files as "<path> at <backup>"
    const everywhere: BackupsAtLocation[] = [];
    const namesIn = new Map<string, string[]>();
    // in a folder of its own, removed once the last note of what came in is written
    const keptIn = fs.mkdtempSync(path.join(os.tmpdir(), "drive-recents-"));
    const recents = new Recents(path.join(keptIn, "recents.json"));
    await recents.open();
    onTestFinished(async () => {
        await recents.list(async () => null);
        fs.rmSync(keptIn, { recursive: true, force: true });
    });
    // the transfers the page sees
    const shown: { error?: string }[][] = [];
    const transfers = new Transfers({
        drive: async () => t.drive,
        onChange: (list) => shown.push(list),
        // as the service notes what came in, without waiting for it
        onArrived: (transfer, paths) => void recents.add(transfer.place, paths),
        changed: () => {},
        packInto: async () => {
            const dir = fs.mkdtempSync(path.join(t.outside, "packed-"));
            return { dir, drop: async () => fs.rmSync(dir, { recursive: true, force: true }) };
        },
        onPacked: () => {},
        copyBackup: async () => [],
        copyVersion: async (version, paths, into) =>
            paths.map((rel) => {
                const name = path.basename(rel);
                fs.writeFileSync(path.join(into, name), `${rel} at ${version.backupId}`);
                return name;
            }),
        onMoved: () => {},
    });
    onTestFinished(() => transfers.close());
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
    const follows = following([{ marks: stars, follow: async (change) => void (await change) }]);
    // a disk the test plugs in, and the folders it links
    const plugged: { mount: string; name: string }[] = [];
    const ejected: string[] = [];
    const disks: DiskSource = {
        list: async () => plugged.map((d) => ({ id: `storage-${d.name}`, kind: "storage" as const, ...d })),
        eject: async (id) => void ejected.push(id),
        onChanged: () => () => {},
    };
    const places = new Places({
        root: path.join(t.outside, "data/Drive"),
        paperboardDir: path.join(t.outside, "data"),
        saved: path.join(t.outside, "data/places.json"),
        disks,
        onChange: () => {},
        onUnplugged: () => {},
        onProblem: () => {},
    });
    fs.mkdirSync(path.join(t.outside, "data"));
    await places.open();
    onTestFinished(() => places.close());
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
                computers: async () => [
                    { id: "c-here", name: "Desk" },
                    { id: "c-other", name: "Laptop" },
                ],
                source: async (computer) => (computer === "c-other" ? { remote } : { drive: t.drive, place: OWN_PLACE }),
                transfers,
                everywhere: async () => everywhere,
                namesIn: async (version) => namesIn.get(version.backupId)!,
                places: () => places.list(),
                link: (folder) => places.link(folder),
                unlink: (id) => places.unlink(id),
                eject: (id) => places.eject(id),
                recents: async () => (await recents.list(async () => t.drive)).map(({ entry }) => entry.path),
            },
            (folders) => changes.push(folders),
        ),
    );
    return { ...t, other, registry, changes, protection, backedUp, everywhere, namesIn, shown, places, plugged, ejected };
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
            "command.change-backup-schedule",
            "command.copy",
            "command.create-folder",
            "command.delete",
            "command.delete-immediately",
            "command.eject-disk",
            "command.empty-trash",
            "command.link-folder",
            "command.move",
            "command.protect-folder",
            "command.put-back",
            "command.rename",
            "command.restore",
            "command.save-file",
            "command.star",
            "command.unlink-folder",
            "command.unprotect-folder",
            "command.unstar",
            "command.write-text-file",
            "event.disk-plugged-in",
            "event.disk-unplugged",
            "event.file-added",
            "event.file-changed",
            "event.file-removed",
            "type.computer",
            "type.item",
            "type.place",
            "value.backed-up-folders",
            "value.file",
            "value.files-in-folder",
            "value.find-files",
            "value.recent-files",
            "value.starred-items",
            "value.text-of-file",
            "value.trash",
            "value.zip",
        ]);
    });

    test("a disk coming and going fires with what the events declare", async () => {
        const { registry } = await blocks();
        await registry.panel.fire("disk-plugged-in", { name: "Samsung T7", folder: "/run/media/pxl/Samsung T7" });
        await registry.panel.fire("disk-unplugged", { name: "Samsung T7", folder: "/run/media/pxl/Samsung T7" });
        await expect(registry.panel.fire("disk-plugged-in", { name: "Samsung T7" })).rejects.toThrow();
    });

    test("a file added, changed or removed in any place fires with what the events declare, and a place is picked by name", async () => {
        const { registry, places, put } = await blocks();
        const [own] = places.list();
        put("Photos/beach.jpg", "jpg");
        for (const kind of ["added", "changed", "removed"] as const) {
            const { event, payload } = fileEvent(own!, { kind, path: "Photos/beach.jpg" });
            await registry.panel.fire(event, payload);
        }
        const disk = { id: "disk:cam", kind: "disk" as const, name: "Camera", location: "/run/media/pxl/Camera", available: true };
        const { event, payload } = fileEvent(disk, { kind: "added", path: "DCIM/1.jpg" });
        await registry.panel.fire(event, payload);
        // a removed file is no longer a Drive Item
        await expect(registry.panel.fire("file-removed", { ...payload, item: "DCIM/1.jpg" })).rejects.toThrow();
        expect(await registry.typeChoices("place")).toEqual([{ label: "Drive", value: own!.location }]);
        expect(await registry.property("place", "name", own!.location)).toBe("Drive");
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
        await daemon();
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

    test("a flow copies a file beside itself, a folder into another, and a file from another computer's drive", async () => {
        const { registry, root, other, put, shown } = await blocks();
        put("notes.md", "mine");
        put("Photos/beach.jpg", "sand");
        fs.mkdirSync(path.join(root, "Archive"));
        fs.writeFileSync(path.join(other.root, "notes.md"), "the laptop's");
        // beside itself, the copy is numbered and the original stays
        const beside = await registry.run<string>("copy", { item: "notes.md" });
        expect(beside).not.toBe("notes.md");
        expect(fs.readFileSync(path.join(root, beside), "utf8")).toBe("mine");
        expect(await registry.run("copy", { item: "Photos", folder: "Archive" })).toBe("Archive/Photos");
        expect(fs.readFileSync(path.join(root, "Archive/Photos/beach.jpg"), "utf8")).toBe("sand");
        expect(fs.readFileSync(path.join(root, "Photos/beach.jpg"), "utf8")).toBe("sand");
        expect(await registry.run("copy", { item: "notes.md", computer: "c-other", folder: "Archive" })).toBe("Archive/notes.md");
        expect(fs.readFileSync(path.join(root, "Archive/notes.md"), "utf8")).toBe("the laptop's");
        expect(fs.readFileSync(path.join(other.root, "notes.md"), "utf8")).toBe("the laptop's");
        expect(await registry.property("computer", "name", "c-other")).toBe("Laptop");
        // the files that came in are recent, the last first; a folder isn't
        expect(await registry.read("recent-files", {})).toEqual(["Archive/notes.md", beside]);
        await expect(registry.run("copy", { item: "missing.md" })).rejects.toThrow();
        // the flow heard it failed; the page's list keeps no failed row of it
        expect(shown.at(-1)).toEqual([]);
    });

    test("a flow restores a file and a whole backed-up folder as its backup by then held them, and what was there goes to the trash", async () => {
        const { registry, root, put, protection, everywhere, namesIn, drive } = await blocks();
        put("Docs/plan.md", "now");
        put("Docs/todo.md", "now");
        await registry.run("protect-folder", { folder: "Docs", hours: 24, keep: 3 });
        const target = protection.all()[0]!.id;
        await expect(registry.run("restore", { item: "Docs/plan.md" })).rejects.toThrow("“Docs” has no backups yet.");
        const backup = (id: string, at: number) => ({ id, target, createdAt: new Date(at).toISOString() }) as BackupRecord;
        const location = (id: string, label: string) => ({ id, label }) as BackupsAtLocation["location"];
        everywhere.push({ location: location("local", "This computer"), backups: [backup("monday", Date.UTC(2026, 11, 7))], error: null });
        everywhere.push({ location: location("usb", "Backup Disk"), backups: [backup("tuesday", Date.UTC(2026, 11, 8))], error: null });
        namesIn.set("monday", ["plan.md", "todo.md"]).set("tuesday", ["plan.md", "todo.md"]);
        // the newest one, when no time is given, or the block's 0
        expect(await registry.run("restore", { item: "Docs/plan.md", time: 0 })).toBe("Docs/plan.md");
        expect(fs.readFileSync(path.join(root, "Docs/plan.md"), "utf8")).toBe("plan.md at tuesday");
        // the newest by that time
        expect(await registry.run("restore", { item: "Docs", time: Date.UTC(2026, 11, 7, 12) })).toBe("Docs");
        expect(fs.readFileSync(path.join(root, "Docs/plan.md"), "utf8")).toBe("plan.md at monday");
        expect(fs.readFileSync(path.join(root, "Docs/todo.md"), "utf8")).toBe("todo.md at monday");
        expect((await drive.trash.list()).map((item) => item.path).sort()).toEqual(["Docs/plan.md", "Docs/plan.md", "Docs/todo.md"]);
        await expect(registry.run("restore", { item: "Docs/plan.md", time: Date.UTC(2026, 11, 1) })).rejects.toThrow("“Docs” has no backup from then.");
        put("loose.md");
        await expect(registry.run("restore", { item: "loose.md" })).rejects.toThrow("isn't in a backed-up folder");
        // a location that can't be read fails it, never bringing back an older backup in its place
        everywhere[1] = { ...everywhere[1]!, backups: [], error: "it isn't plugged in" };
        await expect(registry.run("restore", { item: "Docs/plan.md" })).rejects.toThrow("Backup Disk can't be read right now: it isn't plugged in");
        expect(fs.readFileSync(path.join(root, "Docs/plan.md"), "utf8")).toBe("plan.md at monday");
    });

    test("a flow lists the trash and deletes one thing in it immediately, leaving the rest", async () => {
        const { registry, put, drive, changes } = await blocks();
        put("a.md", "1");
        put("b.md", "2");
        await registry.run("delete", { item: "a.md" });
        await registry.run("delete", { item: "b.md" });
        expect(((await registry.read("trash", {})) as string[]).sort()).toEqual(["a.md", "b.md"]);
        changes.length = 0;
        await registry.run("delete-immediately", { item: "a.md" });
        expect(await registry.read("trash", {})).toEqual(["b.md"]);
        // the space it took is free: the windows read it again
        expect(changes).toEqual([[]]);
        expect((await drive.trash.list()).map((item) => item.path)).toEqual(["b.md"]);
        await expect(registry.run("delete-immediately", { item: "a.md" })).rejects.toThrow("isn't in the trash");
        expect(await registry.run("put-back", { item: "b.md" })).toBe("b.md");
    });

    test("a flow links a folder, unlinks it by the path it was linked by or its real one, and ejects a disk by where it's mounted", async () => {
        const { registry, outside, places, plugged, ejected } = await blocks();
        const music = path.join(outside, "Music");
        fs.mkdirSync(music);
        // the path a flow gives may lead to the folder through a link
        const shortcut = path.join(outside, "Shortcut");
        fs.symlinkSync(music, shortcut);
        const linked = () => places.list().filter((place) => place.kind === "folder").map((place) => place.location);
        await registry.run("link-folder", { folder: shortcut });
        expect(linked()).toEqual([fs.realpathSync(music)]);
        await registry.run("unlink-folder", { folder: shortcut });
        expect(linked()).toEqual([]);
        await expect(registry.run("unlink-folder", { folder: music })).rejects.toThrow("isn't linked");
        // a folder gone since it was linked is unlinked by its path alone
        await registry.run("link-folder", { folder: music });
        fs.rmSync(shortcut);
        fs.renameSync(music, `${music}-gone`);
        await registry.run("unlink-folder", { folder: fs.realpathSync(outside) + "/Music" });
        expect(linked()).toEqual([]);
        const usb = path.join(outside, "usb");
        fs.mkdirSync(usb);
        plugged.push({ mount: usb, name: "USB" });
        await places.refresh();
        await expect(registry.run("eject-disk", { folder: outside })).rejects.toThrow("No disk is plugged in at");
        await registry.run("eject-disk", { folder: usb });
        expect(ejected).toEqual(["storage-USB"]);
    });

    test("a flow changes how often a folder is backed up, and how many backups are kept", async () => {
        const { registry, put, protection } = await blocks();
        put("Photos/beach.jpg", "1");
        await registry.run("protect-folder", { folder: "Photos", hours: 24, keep: 3 });
        await registry.run("change-backup-schedule", { folder: "Photos", hours: 6, keep: 10 });
        expect(protection.all()[0]).toMatchObject({ path: "Photos", everyHours: 6, keep: 10 });
        await expect(registry.run("change-backup-schedule", { folder: "Photos", hours: 5, keep: 10 })).rejects.toThrow();
        await expect(registry.run("change-backup-schedule", { folder: "Other", hours: 6, keep: 10 })).rejects.toThrow("isn't backed up");
    });

    test("a flow zips a folder, hands it on as a file, and saves it in the drive", async () => {
        const { registry, root, put } = await blocks();
        await daemon();
        put("Photos/beach.jpg", "sand");
        const zip = await registry.read<BlockFile>("zip", { item: "Photos" });
        expect(zip).toMatchObject({ name: "Photos.zip", type: "application/zip" });
        // a zip's first bytes are "PK"
        expect(Buffer.from(await blockFileBytes(zip, 1024)).subarray(0, 2).toString()).toBe("PK");
        expect(await registry.run("save-file", { file: zip, path: "Photos.zip" })).toBe("Photos.zip");
        expect(fs.statSync(path.join(root, "Photos.zip")).size).toBe(zip.size);
        await releaseBlockFiles([zip]);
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
