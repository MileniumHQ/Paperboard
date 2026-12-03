// Which Linux mounts are someone's disks, read as /proc/self/mountinfo
// writes them: not the system's own filesystems, and names with spaces whole.
// And the watch over them: a device plugged in, pulled out or renamed is said
// to whoever listens, once, and nothing else is.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deviceId, devices, DeviceWatch, linuxDisks, linuxVolume, macVolumeUuid, parseMountInfo, windowsDiskName, type Disk } from "../src/system/devices";
import { startDaemon } from "testkit/inproc";

const MOUNTINFO = [
    "22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw",
    "23 22 0:21 / /proc rw,nosuid shared:5 - proc proc rw",
    "24 22 0:22 / /run rw,nosuid shared:6 - tmpfs tmpfs rw",
    "25 22 259:1 / /boot rw,relatime shared:2 - vfat /dev/nvme0n1p1 rw",
    "90 24 8:17 / /run/media/pxl/Samsung\\040T7 rw,nosuid,nodev,relatime shared:300 - exfat /dev/sdb1 rw",
    "91 22 8:33 / /media/dev/SD\\040CARD rw,nosuid shared:301 - vfat /dev/sdc1 rw",
    "92 22 8:49 / /mnt/data rw,relatime shared:302 - ext4 /dev/sdd1 rw",
    "93 22 0:50 / /mnt/ram rw shared:303 - tmpfs tmpfs rw",
    "94 22 0:51 / /media/dev/phone rw shared:304 optional:1 - fuse.gvfsd-fuse gvfsd-fuse rw",
    "95 22 8:65 / /home/pxl/stuff rw shared:305 - ext4 /dev/sde1 rw",
].join("\n");

describe("disks", () => {
    test("Linux: the mounts under /media, /run/media and /mnt that are disks, named by their folder", () => {
        expect(linuxDisks(parseMountInfo(MOUNTINFO))).toEqual([
            { mount: "/run/media/pxl/Samsung T7", name: "Samsung T7", source: "/dev/sdb1", root: "/" },
            { mount: "/media/dev/SD CARD", name: "SD CARD", source: "/dev/sdc1", root: "/" },
            { mount: "/mnt/data", name: "data", source: "/dev/sdd1", root: "/" },
        ]);
    });

    test("Linux: a path mounted twice shows once, as the mount on top", () => {
        const twice = ["90 22 8:17 / /mnt/x rw - ext4 /dev/sdb1 rw", "91 90 8:33 / /mnt/x rw - ext4 /dev/sdc1 rw"].join("\n");
        expect(linuxDisks(parseMountInfo(twice))).toEqual([{ mount: "/mnt/x", name: "x", source: "/dev/sdc1", root: "/" }]);
    });

    test("Linux: two subvolumes of one disk, or a folder bind-mounted elsewhere, are two devices", () => {
        const sub = [
            "90 22 0:40 /@storage /mnt/storage rw - btrfs /dev/sdb1 rw,subvol=/@storage",
            "91 22 0:40 /@backups /mnt/backups rw - btrfs /dev/sdb1 rw,subvol=/@backups",
            "92 22 8:17 /photos /mnt/photos rw - ext4 /dev/sdc1 rw",
        ].join("\n");
        const disks = linuxDisks(parseMountInfo(sub));
        expect(disks.map((d) => d.root)).toEqual(["/@storage", "/@backups", "/photos"]);
        const ids = disks.map((d) => deviceId({ mount: d.mount, volume: linuxVolume("uuid-b", d.root) }));
        expect(new Set(ids).size).toBe(3);
        expect(linuxVolume("uuid-b", "/")).toBe("uuid-b");
    });

    test("Windows: a disk is its label and letter, or Disk when it has no label", () => {
        expect(windowsDiskName("E", "Samsung T7")).toBe("Samsung T7 (E:)");
        expect(windowsDiskName("F", "")).toBe("Disk (F:)");
    });
});

describe("the device watch", () => {
    function watch(plugged: Disk[], pollMs = 60_000) {
        let reads = 0;
        const devices = new DeviceWatch({ read: async () => (reads++, [...plugged]) }, pollMs);
        return { devices, reads: () => reads };
    }

    test("lists each device, sorted by name, by an id from where it's mounted when its volume has none, with the space on it", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-devices-"));
        try {
            const { devices } = watch([
                { mount: dir, name: "USB" },
                { mount: path.join(dir, "gone"), name: "Archive" },
            ]);
            const listed = await devices.list();
            expect(listed.map((d) => d.name)).toEqual(["Archive", "USB"]);
            expect(listed[1]).toMatchObject({ id: deviceId({ mount: dir }), kind: "storage", mount: dir });
            expect(listed[1].space!.total).toBeGreaterThan(0);
            // one pulled out between the read and the space has none it can say
            expect(listed[0].space).toBeNull();
            expect(deviceId({ mount: dir })).toMatch(/^storage-[0-9a-f]{16}$/);
            expect(deviceId({ mount: dir })).not.toBe(deviceId({ mount: `${dir}2` }));
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test("a change is said once to each listener; the first read, and a read that finds the same, say nothing", async () => {
        const plugged: Disk[] = [{ mount: "/media/a", name: "A" }];
        const { devices } = watch(plugged);
        let heard = 0;
        const off = devices.onChanged(() => heard++);
        await devices.list();
        expect(heard).toBe(0);
        await devices.list();
        expect(heard).toBe(0);
        plugged.push({ mount: "/media/b", name: "B" });
        await devices.list();
        expect(heard).toBe(1);
        plugged[0] = { mount: "/media/a", name: "Renamed" };
        await devices.list();
        expect(heard).toBe(2);
        off();
        plugged.length = 0;
        await devices.list();
        expect(heard).toBe(2);
    });

    test("lists asked at once share one read", async () => {
        const { devices, reads } = watch([]);
        await Promise.all([devices.list(), devices.list(), devices.list()]);
        expect(reads()).toBe(1);
    });

    test("it looks again on its own only while someone listens", async () => {
        const plugged: Disk[] = [];
        const { devices, reads } = watch(plugged, 5);
        await devices.list();
        const heard = new Promise<void>((resolve) => {
            const off = devices.onChanged(() => {
                off();
                resolve();
            });
        });
        plugged.push({ mount: "/media/usb", name: "USB" });
        await heard;
        const after = reads();
        await new Promise((r) => setTimeout(r, 50)); // quiet: no listener is left, so nothing should read in this time
        expect(reads()).toBe(after);
    });

    test("ejecting one that isn't plugged in is refused, and reads what's there first", async () => {
        const { devices, reads } = watch([]);
        await expect(devices.eject(deviceId({ mount: "/media/usb" }))).rejects.toThrow("That device isn't plugged in.");
        expect(reads()).toBe(1);
    });

    test("an id follows the volume: two sticks in one slot are two devices, one stick in two slots is one", async () => {
        const plugged: Disk[] = [{ mount: "E:\\", name: "Backup (E:)", volume: "1A2B-3C4D" }];
        const { devices } = watch(plugged);
        const first = (await devices.list())[0].id;
        plugged[0] = { mount: "E:\\", name: "Backup (E:)", volume: "9F8E-7D6C" };
        expect((await devices.list())[0].id).not.toBe(first);
        plugged[0] = { mount: "F:\\", name: "Backup (F:)", volume: "1A2B-3C4D" };
        expect((await devices.list())[0].id).toBe(first);
        // mounted twice, it's listed once, at the first by name
        plugged.push({ mount: "/mnt/again", name: "Backup again", volume: "1A2B-3C4D" });
        expect((await devices.list()).map((d) => d.mount)).toEqual(["F:\\"]);
    });

    test("a Mac volume's UUID is read from diskutil's plist", () => {
        const plist = "<dict>\n\t<key>VolumeName</key>\n\t<string>T7</string>\n\t<key>VolumeUUID</key>\n\t<string>4D7F1C2A-0B3E-4F5A-9C8D-1E2F3A4B5C6D</string>\n</dict>";
        expect(macVolumeUuid(plist)).toBe("4D7F1C2A-0B3E-4F5A-9C8D-1E2F3A4B5C6D");
        expect(macVolumeUuid("<dict></dict>")).toBeUndefined();
    });
});

describe("who the devices are looked at for", () => {
    test("the daemon looks at the devices only while a socket subscribed to their changes", async () => {
        const daemon = await startDaemon();
        const panel = await daemon.panelRpc("test.devices");
        try {
            expect(devices.listening).toBe(false);
            await panel.ok("events:subscribe", { events: ["devices:changed"] });
            expect(devices.listening).toBe(true);
            await panel.ok("events:subscribe", { events: ["peers:changed"] });
            expect(devices.listening).toBe(false);
            await panel.ok("events:subscribe", { events: ["devices:changed"] });
            expect(devices.listening).toBe(true);
        } finally {
            await panel.close();
            await daemon.stop();
        }
        // its socket closed: nobody listens
        expect(devices.listening).toBe(false);
    });
});
