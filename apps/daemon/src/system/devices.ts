// The storage devices plugged into this computer: USB drives, SD cards, a
// second disk mounted for its files. Not the disk the system runs from, and
// not the filesystems an OS mounts for itself. It says what's there; what a
// device is for belongs to panels.
//
// - Linux: the mounts in /proc/self/mountinfo under /media, /run/media or
//   /mnt, where desktops and udisks put them, named by their folder (udisks
//   names that after the disk's label).
// - macOS: the folders in /Volumes on a disk other than the system's.
// - Windows: the drive letters other than the system's that hold a local
//   disk (not a network share: that's a folder to link), named by its label.
//
// They're looked at every couple of seconds while anyone listens, and a
// change (one plugged in, pulled out, renamed) is said to each listener.
// Ejecting asks the system to let the disk go (udisksctl, diskutil, the
// Windows shell), so it's safe to pull. A device something is writing to
// (a backup) is held, and isn't ejected until that's done.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Device } from "@mileniumhq/paperapi";
import { logger } from "../core/logger";

const run = promisify(execFile);

export interface Disk {
    /** where its files are */
    mount: string;
    /** what people call it */
    name: string;
    /** the volume's own id (its filesystem UUID, or serial on Windows), when it has one */
    volume?: string;
}

// filesystems a system mounts for itself, never someone's files
const SYSTEM_TYPES = new Set([
    "autofs", "binfmt_misc", "bpf", "cgroup", "cgroup2", "configfs", "debugfs", "devpts", "devtmpfs", "efivarfs", "fusectl",
    "hugetlbfs", "mqueue", "nsfs", "overlay", "proc", "pstore", "ramfs", "rpc_pipefs", "securityfs", "squashfs", "sysfs",
    "tmpfs", "tracefs", "fuse.portal", "fuse.gvfsd-fuse",
]);
// where Linux desktops, udisks and people mount disks for their files
const LINUX_DISK_ROOTS = ["/media/", "/run/media/", "/mnt/"];

/** mountinfo writes a space, tab, newline and backslash in a path as octal */
const unescape = (field: string) => field.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));

/** A Linux mount, as /proc/self/mountinfo lists it. */
export interface LinuxMount {
    mount: string;
    /** the folder of its filesystem that's mounted: "/" for all of it, another for a btrfs subvolume or a bind mount */
    root: string;
    type: string;
    /** the device, such as /dev/sdb1 */
    source: string;
}

export function parseMountInfo(text: string): LinuxMount[] {
    const mounts: LinuxMount[] = [];
    for (const line of text.split("\n")) {
        // id parent major:minor root mountpoint options [optional...] - type source superoptions
        const dash = line.indexOf(" - ");
        if (dash < 0) continue;
        const head = line.slice(0, dash).split(" ");
        const tail = line.slice(dash + 3).split(" ");
        if (head.length < 5 || tail.length < 2) continue;
        mounts.push({ mount: unescape(head[4]), root: unescape(head[3]), type: tail[0], source: unescape(tail[1]) });
    }
    return mounts;
}

/**
 * The filesystem UUID of each volume this computer sees, by the device it's
 * on (its real path, such as /dev/sdb1), as udev links them in /dev/disk/by-uuid.
 */
async function linuxVolumes(): Promise<Map<string, string>> {
    const dir = "/dev/disk/by-uuid";
    let names: string[];
    try {
        names = await fs.promises.readdir(dir);
    } catch (err) {
        // a computer without udev (a container) names no volumes: its disks are known by where they're mounted
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Map();
        throw err;
    }
    const linked = await Promise.all(
        names.map((uuid) =>
            fs.promises.realpath(path.join(dir, uuid)).then(
                (device) => [device, uuid] as const,
                () => null, // quiet: a link to a device that left between listing and following
            ),
        ),
    );
    return new Map(linked.filter((l) => l !== null));
}

/** A Linux volume's id: its UUID, and the folder of it that's mounted, so two subvolumes or a bind-mounted folder are two devices. */
export const linuxVolume = (uuid: string, root: string) => (root === "/" ? uuid : `${uuid}:${root}`);

async function linuxRead(): Promise<Disk[]> {
    const [disks, volumes] = await Promise.all([
        fs.promises.readFile("/proc/self/mountinfo", "utf8").then((text) => linuxDisks(parseMountInfo(text))),
        linuxVolumes(),
    ]);
    return Promise.all(
        disks.map(async ({ mount, name, source, root }) => {
            const device = await fs.promises.realpath(source).catch(() => source); // quiet: a source that isn't a path (a FUSE name) is itself
            const uuid = volumes.get(device);
            if (!uuid) return { mount, name };
            return { mount, name, volume: linuxVolume(uuid, root) };
        }),
    );
}

/** A Mac volume's UUID, as diskutil says it; undefined for one without (a disc image some tools make). */
export function macVolumeUuid(plist: string): string | undefined {
    return /<key>VolumeUUID<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
}

/** The mounts that are someone's disks. */
export function linuxDisks(mounts: LinuxMount[]): (Disk & { source: string; root: string })[] {
    const disks = mounts.filter(
        (m) => !SYSTEM_TYPES.has(m.type) && LINUX_DISK_ROOTS.some((root) => m.mount.startsWith(root) && m.mount.length > root.length),
    );
    // a disk mounted twice, or over another, shows once: the last mount at a path is the one there
    const byMount = new Map(disks.map((d) => [d.mount, d]));
    return [...byMount.values()].map((d) => ({ mount: d.mount, name: path.basename(d.mount), source: d.source, root: d.root }));
}

// Win32_LogicalDisk's DriveType: removable (a USB stick, an SD card), local (a second disk) and a disc
const WINDOWS_DISK_TYPES = new Set([2, 3, 5]);

interface WindowsVolume {
    disk: boolean;
    label: string;
    serial?: string;
}

async function windowsVolume(letter: string): Promise<WindowsVolume> {
    const query = `Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${letter}:'" | Select-Object DriveType, VolumeName, VolumeSerialNumber | ConvertTo-Json -Compress`;
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], { timeout: 10_000, windowsHide: true });
    const found = JSON.parse(stdout) as { DriveType?: number; VolumeName?: string | null; VolumeSerialNumber?: string | null } | null;
    return { disk: WINDOWS_DISK_TYPES.has(found?.DriveType ?? 0), label: found?.VolumeName ?? "", ...(found?.VolumeSerialNumber ? { serial: found.VolumeSerialNumber } : {}) };
}

/** The drive letters that hold something now, with what that is: a letter's device changes with what's put in it. */
export async function windowsLetters(): Promise<{ letter: string; dev: number }[]> {
    const present = await Promise.all(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(async (letter) => {
            try {
                return { letter, dev: (await fs.promises.stat(`${letter}:\\`)).dev };
            } catch (err) {
                // quiet: a letter with nothing in it (an empty card reader) holds no files
                void err;
                return null;
            }
        }),
    );
    return present.filter((p): p is { letter: string; dev: number } => p !== null);
}

export function windowsDiskName(letter: string, label: string): string {
    return `${label || "Disk"} (${letter}:)`;
}

/** Reads the disks plugged in now, on this system. */
export class DiskReader {
    // a volume is read once per letter and disk: PowerShell is slow to start
    private volumes = new Map<string, WindowsVolume>();
    // a Mac volume's UUID (null when it has none), once per volume: diskutil is slow too
    private uuids = new Map<string, string | null>();
    // a volume whose id couldn't be read is left out, and said once until it can be
    private unreadable = new Set<string>();

    async read(): Promise<Disk[]> {
        if (process.platform === "linux") return linuxRead();
        if (process.platform === "darwin") return this.mac();
        if (process.platform === "win32") return this.windows();
        return [];
    }

    private async mac(): Promise<Disk[]> {
        const seen = new Set<string>();
        const system = (await fs.promises.stat("/")).dev;
        const names = await fs.promises.readdir("/Volumes");
        const disks = await Promise.all(
            names.map(async (name): Promise<Disk | null> => {
                const mount = path.join("/Volumes", name);
                // the system's own volume is a link back to /
                const st = await fs.promises.lstat(mount).catch((err: unknown) => {
                    // a disk ejected between listing and looking isn't there
                    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
                    throw err;
                });
                if (!st?.isDirectory() || st.dev === system) return null;
                // the device number comes back for the next stick, so the folder's birth says which volume it is
                const key = `${mount}:${st.dev}:${st.birthtimeMs}`;
                seen.add(key);
                if (!this.uuids.has(key)) {
                    const read = await run("diskutil", ["info", "-plist", mount], { timeout: 10_000 }).then(
                        ({ stdout }) => macVolumeUuid(stdout) ?? null,
                        (err: unknown) => {
                            this.cannotRead(key, `diskutil couldn't describe ${mount}`, err);
                            return undefined;
                        },
                    );
                    // not kept when it failed: the next look asks again
                    if (read === undefined) return null;
                    this.readable(key);
                    this.uuids.set(key, read);
                }
                const volume = this.uuids.get(key);
                return volume ? { mount, name, volume } : { mount, name };
            }),
        );
        this.forgetOthers(this.uuids, seen);
        return disks.filter((d): d is Disk => d !== null);
    }

    private async windows(): Promise<Disk[]> {
        const system = (process.env.SystemDrive ?? "C:").slice(0, 1).toUpperCase();
        const disks: Disk[] = [];
        const seen = new Set<string>();
        for (const { letter, dev } of await windowsLetters()) {
            if (letter === system) continue;
            const key = `${letter}:${dev}`;
            seen.add(key);
            let volume = this.volumes.get(key);
            if (!volume) {
                try {
                    volume = await windowsVolume(letter);
                } catch (err) {
                    // not kept: the next look asks again
                    this.cannotRead(key, `Windows couldn't describe ${letter}:`, err);
                    continue;
                }
                this.readable(key);
                this.volumes.set(key, volume);
            }
            if (volume.disk) disks.push({ mount: `${letter}:\\`, name: windowsDiskName(letter, volume.label), ...(volume.serial ? { volume: volume.serial } : {}) });
        }
        this.forgetOthers(this.volumes, seen);
        return disks;
    }

    /** A volume whose id can't be read isn't listed: an id that changed later would point a backup elsewhere. Said once until it can be read. */
    private cannotRead(key: string, what: string, err: unknown): void {
        if (this.unreadable.has(key)) return;
        this.unreadable.add(key);
        logger.warn(`[devices] ${what}, so it isn't listed until it can be:`, err);
    }

    private readable(key: string): void {
        this.unreadable.delete(key);
    }

    /** Lets go of what was kept of volumes that aren't there anymore. */
    private forgetOthers<V>(kept: Map<string, V>, seen: Set<string>): void {
        for (const key of kept.keys()) if (!seen.has(key)) kept.delete(key);
        for (const key of this.unreadable) if (!seen.has(key)) this.unreadable.delete(key);
    }
}

/** Asks the system to let a disk go, so it can be pulled out. */
async function ejectDisk(mount: string): Promise<void> {
    try {
        if (process.platform === "linux") {
            const disk = linuxDisks(parseMountInfo(await fs.promises.readFile("/proc/self/mountinfo", "utf8"))).find((d) => d.mount === mount);
            if (!disk) throw new Error("It isn't plugged in.");
            if (!disk.source.startsWith("/dev/")) throw new Error("It isn't a disk this computer can eject.");
            await run("udisksctl", ["unmount", "--no-user-interaction", "-b", disk.source], { timeout: 60_000 });
            // a disk with nothing mounted can be powered off; some (an SD card in a built-in reader) can't, and that's fine
            await run("udisksctl", ["power-off", "--no-user-interaction", "-b", disk.source], { timeout: 60_000 }).catch((err: unknown) => {
                // quiet: the disk is unmounted, which is what makes it safe to pull
                logger.warn(`[devices] ${disk.source} is unmounted, but couldn't be powered off:`, err);
            });
            return;
        }
        if (process.platform === "darwin") {
            await run("diskutil", ["eject", mount], { timeout: 60_000 });
            return;
        }
        if (process.platform === "win32") {
            const letter = mount.slice(0, 2);
            const script = `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}').InvokeVerb('Eject')`;
            await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 60_000, windowsHide: true });
            // the shell ejects in the background, and says nothing when it can't
            for (let waited = 0; waited < 15_000; waited += 500) {
                if (!fs.existsSync(mount)) return;
                await new Promise((r) => setTimeout(r, 500));
            }
            throw new Error("Windows didn't let it go. Close anything using its files, then try again.");
        }
        throw new Error("This system can't eject disks from Paperboard.");
    } catch (err) {
        const failure = err as { code?: string; stderr?: string; message?: string };
        if (failure.code === "ENOENT") throw new Error("This computer has no tool to eject disks with.");
        const said = failure.stderr?.trim().split("\n").at(-1);
        if (/busy/i.test(said ?? "")) throw new Error("Something is still using its files. Close it, then try again.");
        throw said ? new Error(said) : err;
    }
}

/** How often the devices plugged in are looked at again while anyone listens. */
export const DEVICES_POLL_MS = 2_000;

/**
 * A device's id: from its volume's own id, so it follows the volume wherever
 * it's mounted and two sticks in one slot are two devices. A volume without
 * one (a filesystem some tools make without a UUID) is known by where it's mounted.
 */
export const deviceId = (disk: Pick<Disk, "mount" | "volume">) =>
    `storage-${createHash("sha256").update(disk.volume ? `volume:${disk.volume}` : `mount:${disk.mount}`).digest("hex").slice(0, 16)}`;

type Found = Omit<Device, "computer" | "space">;

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? "";

/** The devices plugged into this computer, and the changes to them. */
export class DeviceWatch {
    private found: Found[] = [];
    private listeners = new Set<() => void>();
    private timer: ReturnType<typeof setInterval> | null = null;
    // one read at a time: a slow one is never overtaken, and a list asked meanwhile shares it
    private reading: Promise<Found[]> | null = null;
    // what was there before the first read is no news to anyone
    private seen = false;
    /** what's being done on each mount that holds it, the first held first */
    private holds = new Map<string, string[]>();

    constructor(
        private readonly reader: { read(): Promise<Disk[]> } = new DiskReader(),
        private readonly pollMs = DEVICES_POLL_MS,
    ) {}

    /** What's plugged in now, with the space on each. */
    async list(): Promise<Omit<Device, "computer">[]> {
        const found = await this.read();
        return Promise.all(found.map(async (device) => ({ ...device, space: await spaceOn(device.mount) })));
    }

    /** What's plugged in now, without reading the space on each. */
    present(): Promise<Found[]> {
        return this.read();
    }

    /** Keeps the device at a mount from being ejected while `doing` goes on; call what it gives back once that's done. */
    hold(mount: string, doing: string): () => void {
        const held = this.holds.get(mount) ?? [];
        held.push(doing);
        this.holds.set(mount, held);
        let released = false;
        return () => {
            if (released) return;
            released = true;
            held.splice(held.indexOf(doing), 1);
            if (held.length === 0) this.holds.delete(mount);
        };
    }

    /** Lets a device go so it can be pulled out; its leaving is said as any other change. */
    async eject(id: string): Promise<void> {
        const device = (await this.read()).find((d) => d.id === id);
        if (!device) throw new Error("That device isn't plugged in.");
        const doing = this.holds.get(device.mount)?.[0];
        if (doing) throw new Error(`${doing}. Eject it once that's done.`);
        await ejectDisk(device.mount);
        await this.read();
    }

    /** whether anyone listens, and so whether it looks every couple of seconds */
    get listening(): boolean {
        return this.listeners.size > 0;
    }

    /** Hears that a device was plugged in, pulled out or renamed; looks every couple of seconds while anyone listens. */
    onChanged(listener: () => void): () => void {
        this.listeners.add(listener);
        if (!this.timer) {
            this.timer = setInterval(() => {
                // quiet: the next list, or the next look, says why
                if (!this.reading) void this.read().catch((err: unknown) => logger.warn("[devices] the devices plugged in couldn't be read:", err));
            }, this.pollMs);
            this.timer.unref?.();
        }
        return () => {
            this.listeners.delete(listener);
            if (this.listeners.size > 0 || !this.timer) return;
            clearInterval(this.timer);
            this.timer = null;
        };
    }

    private read(): Promise<Found[]> {
        this.reading ??= this.readNow().finally(() => {
            this.reading = null;
        });
        return this.reading;
    }

    private async readNow(): Promise<Found[]> {
        const sorted = (await this.reader.read())
            .map((disk): Found => ({ id: deviceId(disk), kind: "storage", name: disk.name, mount: disk.mount }))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.mount.localeCompare(b.mount));
        // a volume mounted in two places is one device, at the first of them
        const now = sorted.filter((device, i) => sorted.findIndex((d) => d.id === device.id) === i);
        const changed = JSON.stringify(now) !== JSON.stringify(this.found);
        const told = this.seen;
        this.found = now;
        this.seen = true;
        if (changed && told) for (const listener of [...this.listeners]) listener();
        return now;
    }
}

/** How big a device is and how much of it is free; null when this computer can't read it. */
async function spaceOn(mount: string): Promise<Device["space"]> {
    try {
        const st = await fs.promises.statfs(mount);
        return { total: st.blocks * st.bsize, free: st.bavail * st.bsize };
    } catch (err) {
        // one pulled out since it was read, or one this isn't allowed into
        if (["ENOENT", "EACCES", "EPERM", "EIO"].includes(codeOf(err))) return null;
        throw err;
    }
}

/** The devices of the computer this daemon runs on. */
export const devices = new DeviceWatch();
