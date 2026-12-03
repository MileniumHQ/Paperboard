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
import { peersAlone } from "./helpers/backups";
import { dataDir, tempDir } from "testkit/fs";

/** drives as the system would list them; change `plugged` to plug one in or pull it out */
function drives() {
    const plugged: Disk[] = [];
    const watch = new DeviceWatch({ read: async () => [...plugged] }, 60_000);
    return { plugged, watch };
}

function service(watch: DeviceWatch, peers = peersAlone()) {
    const { locations } = new BackupService(new PaperCraneEngine(dataDir()), {}, watch);
    locations.usePeers(peers);
    return { locations, peers };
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

        const added = await locations.add({ kind: "device", label: "Samsung T7", deviceId: deviceId(first) });
        expect(added).toMatchObject({ kind: "device", label: "Samsung T7", detail: "This computer's storage device", removable: true });
        const id = fs.readFileSync(path.join(first, DRIVE_FOLDER, "id"), "utf8");
        expect(peers.locations()).toEqual([expect.objectContaining({ kind: "device", device: { computer: "c-own", driveId: id } })]);
        // the same drive, under another name, is the same location
        await expect(locations.add({ kind: "device", label: "Backups", deviceId: deviceId(first) })).rejects.toThrow("is a backup location already, as Samsung T7");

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
        const added = await locations.add({ kind: "device", label: "USB", deviceId: deviceId(mount) });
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

    test("plugging a drive in or pulling it out tells what waits for one", async () => {
        const { plugged, watch } = drives();
        const mount = path.join(tempDir(), "USB");
        fs.mkdirSync(mount);
        plugged.push({ mount, name: "USB" });
        const { locations } = service(watch);
        await locations.add({ kind: "device", label: "USB", deviceId: deviceId(mount) });
        locations.start();
        try {
            let heard = 0;
            locations.onChanged((panelId) => panelId === null && heard++);
            await watch.list();
            plugged.length = 0;
            await watch.list();
            expect(heard).toBe(1);
        } finally {
            locations.stop();
        }
    });

    test("only the computer it was added on uses it; the others say whose it is", async () => {
        const { plugged, watch } = drives();
        const mount = path.join(tempDir(), "USB");
        fs.mkdirSync(mount);
        plugged.push({ mount, name: "USB" });
        const here = service(watch);
        const added = await here.locations.add({ kind: "device", label: "USB", deviceId: deviceId(mount) });

        const other = peersAlone();
        other.putLocation(here.peers.locations()[0]!);
        other.computers = () => [{ id: "c-other", name: "Laptop", isThis: true }] as ReturnType<typeof other.computers>;
        other.group = () => [{ id: "c-own", name: "Desktop" }] as ReturnType<typeof other.group>;
        const there = service(watch, other);
        expect(there.locations.list().find((l) => l.id === added.id)?.detail).toBe("Desktop's storage device");
        await expect(there.locations.shelfAt(added.id)).rejects.toThrow("USB is Desktop's, so only Desktop backs up to it");
    });

    test("a held drive isn't ejected until what holds it is done", async () => {
        const { plugged, watch } = drives();
        plugged.push({ mount: "/media/usb", name: "USB" });
        const backup = watch.hold("/media/usb", "A backup is being made");
        const restore = watch.hold("/media/usb", "A backup is being restored");
        await expect(watch.eject(deviceId("/media/usb"))).rejects.toThrow("A backup is being made. Eject it once that's done.");
        // letting go twice lets go of its own hold only
        backup();
        backup();
        await expect(watch.eject(deviceId("/media/usb"))).rejects.toThrow("A backup is being restored. Eject it once that's done.");
        restore();
    });
});
