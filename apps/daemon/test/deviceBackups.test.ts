// A storage device as a backup location: it's known by the id Paperboard
// keeps on it, not where it's mounted; a drive that's pulled out is never
// written to, even where its mount folder stays behind on the system's disk;
// and it isn't ejected while a backup uses it.
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { PaperCraneEngine } from "../src/engine/index";
import { BackupService } from "../src/backups/service";
import { DRIVE_FOLDER } from "../src/backups/deviceStore";
import { DeviceWatch, deviceId, type Disk } from "../src/system/devices";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { peersAlone } from "./helpers/backups";
import { dataDir, tempDir } from "testkit/fs";
import { installPanelFiles } from "testkit/panels";

/** drives as the system would list them; change `plugged` to plug one in or pull it out */
function drives() {
    const plugged: Disk[] = [];
    const watch = new DeviceWatch({ read: async () => [...plugged] }, 60_000);
    return { plugged, watch };
}

function service(watch: DeviceWatch, peers = peersAlone()) {
    const backups = new BackupService(new PaperCraneEngine(dataDir()), {}, watch);
    backups.locations.usePeers(peers);
    return { backups, locations: backups.locations, peers };
}

const slice = (content: string) => {
    const file = path.join(tempDir(), "part");
    fs.writeFileSync(file, content);
    return { path: file, start: 0, size: content.length };
};

describe("a storage device as a backup location", () => {
    test("it's given an id kept on it, and is found by that id wherever it's mounted next", async () => {
        const { plugged, watch } = drives();
        const first = path.join(tempDir(), "T7");
        fs.mkdirSync(first);
        plugged.push({ mount: first, name: "Samsung T7" });
        const { locations, peers } = service(watch);

        const added = await locations.add({ kind: "device", label: "Samsung T7", deviceId: deviceId({ mount: first }) });
        expect(added).toMatchObject({ kind: "device", label: "Samsung T7", detail: "This computer's storage device", removable: true });
        const id = fs.readFileSync(path.join(first, DRIVE_FOLDER, "id"), "utf8");
        expect(peers.locations()).toEqual([expect.objectContaining({ kind: "device", device: { computer: "c-own", driveId: id } })]);
        // the same drive, under another name, is the same location
        await expect(locations.add({ kind: "device", label: "Backups", deviceId: deviceId({ mount: first }) })).rejects.toThrow("is a backup location already, as Samsung T7");

        await (await locations.shelfAt(added.id)).store.put("p/_panel/a.json", slice("one"));
        expect(fs.readFileSync(path.join(first, DRIVE_FOLDER, "backups", "p", "_panel", "a.json"), "utf8")).toBe("one");

        // plugged in again somewhere else (another drive letter, another mount folder), beside a drive it can't read
        const second = path.join(tempDir(), "E");
        fs.renameSync(first, second);
        const locked = path.join(tempDir(), "Locked");
        fs.mkdirSync(locked, { mode: 0o000 });
        plugged.splice(0, 1, { mount: locked, name: "Locked" }, { mount: second, name: "Samsung T7 (E:)" });
        try {
            expect(await (await locations.shelfAt(added.id)).store.list("p/")).toEqual([{ name: "p/_panel/a.json", size: 3 }]);
        } finally {
            fs.chmodSync(locked, 0o700);
        }
    });

    test("a pulled drive is waited for, and nothing lands where it was mounted", async () => {
        const { plugged, watch } = drives();
        const mount = path.join(tempDir(), "USB");
        fs.mkdirSync(mount);
        plugged.push({ mount, name: "USB" });
        const { locations } = service(watch);
        const added = await locations.add({ kind: "device", label: "USB", deviceId: deviceId({ mount }) });
        const { store } = await locations.shelfAt(added.id);

        // pulled out: the system unmounts it, and its empty folder stays behind
        plugged.length = 0;
        fs.rmSync(path.join(mount, DRIVE_FOLDER), { recursive: true });
        const away = await store.put("p/_panel/b.json", slice("two")).catch((err: unknown) => err);
        expect(away).toMatchObject({ code: "UNAVAILABLE", message: "USB isn't plugged in" });
        expect(fs.readdirSync(mount)).toEqual([]);
        await expect(locations.shelfAt(added.id)).rejects.toMatchObject({ code: "UNAVAILABLE" });

        // another drive mounted at the same folder isn't it either
        fs.mkdirSync(path.join(mount, DRIVE_FOLDER));
        fs.writeFileSync(path.join(mount, DRIVE_FOLDER, "id"), "0".repeat(32));
        plugged.push({ mount, name: "USB" });
        await expect(store.put("p/_panel/b.json", slice("two"))).rejects.toMatchObject({ code: "UNAVAILABLE" });
        expect(fs.readdirSync(path.join(mount, DRIVE_FOLDER))).toEqual(["id"]);
    });

    test("only the computer it was added on uses it; the others say whose it is", async () => {
        const { plugged, watch } = drives();
        const mount = path.join(tempDir(), "USB");
        fs.mkdirSync(mount);
        plugged.push({ mount, name: "USB" });
        const here = service(watch);
        const added = await here.locations.add({ kind: "device", label: "USB", deviceId: deviceId({ mount }) });

        const other = peersAlone();
        other.putLocation(here.peers.locations()[0]!);
        other.computers = () => [{ id: "c-other", name: "Laptop", isThis: true }] as ReturnType<typeof other.computers>;
        other.group = () => [{ id: "c-own", name: "Desktop" }] as ReturnType<typeof other.group>;
        const there = service(watch, other);
        expect(here.locations.list().find((l) => l.id === added.id)?.usable).toBe(true);
        // listed there with whose it is, and not offered to back up to
        expect(there.locations.list().find((l) => l.id === added.id)).toMatchObject({ detail: "Desktop's storage device", usable: false });
        await expect(there.locations.shelfAt(added.id)).rejects.toThrow("USB is Desktop's, so only Desktop backs up to it");
        // nor is it read there for backups to restore
        expect((await there.backups.everywhere(null)).map(({ location }) => location.id)).not.toContain(added.id);
        expect((await here.backups.everywhere(null)).map(({ location }) => location.id)).toContain(added.id);
    });

    test("a backup, restore and delete through the service keep the drive from being ejected, and let it go after", async () => {
        const { plugged, watch } = drives();
        const mount = path.join(tempDir(), "USB");
        fs.mkdirSync(mount);
        plugged.push({ mount, name: "USB" });
        const dir = dataDir();
        await installPanelFiles(dir, { id: "test.saver" });
        const engine = new PaperCraneEngine(dir);
        const backups = new BackupService(engine, {}, watch);
        backups.locations.usePeers(peersAlone());
        const added = await backups.locations.add({ kind: "device", label: "USB", deviceId: deviceId({ mount }) });
        await backups.locations.setForPanel("test.saver", null, added.id);
        fs.writeFileSync(path.join(engine.resolveAppFilesDir("test.saver"), "a.txt"), "one");
        const eject = () => watch.eject(deviceId({ mount })).then(() => "ejected", (err: unknown) => errorMessage(err));

        // the panel's service, as each hook asks it: what eject says meanwhile
        const heard: string[] = [];
        engine.backupHooks = () => new Set(["before-backup", "before-restore", "after-restore"] as const);
        engine.askBackupHook = async (_panelId, hook) => {
            heard.push(`${hook}: ${await eject()}`);
            return hook === "before-backup" ? { paths: ["a.txt"] } : null;
        };
        const record = await backups.create("test.saver", null, null);
        await backups.restore("test.saver", null, record.id);
        expect(heard).toEqual([
            "before-backup: A backup is being made. Eject it once that's done.",
            "before-restore: A backup is being restored. Eject it once that's done.",
            "after-restore: A backup is being restored. Eject it once that's done.",
        ]);
        await backups.remove({ panelId: "test.saver", target: null, backupId: record.id, locationId: added.id });

        // nothing holds it now: the first hold is a new one
        const probe = watch.hold(mount, "Checking");
        expect(await eject()).toBe("Checking. Eject it once that's done.");
        probe();
    });

    test("a held drive isn't ejected until what holds it is done", async () => {
        const { plugged, watch } = drives();
        plugged.push({ mount: "/media/usb", name: "USB" });
        const backup = watch.hold("/media/usb", "A backup is being made");
        const restore = watch.hold("/media/usb", "A backup is being restored");
        await expect(watch.eject(deviceId({ mount: "/media/usb" }))).rejects.toThrow("A backup is being made. Eject it once that's done.");
        // letting go twice lets go of its own hold only
        backup();
        backup();
        await expect(watch.eject(deviceId({ mount: "/media/usb" }))).rejects.toThrow("A backup is being restored. Eject it once that's done.");
        restore();
    });
});
