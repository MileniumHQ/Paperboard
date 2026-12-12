// Backup files on a storage device plugged into this computer, in
// .paperboard-ext/backups on it. The drive is known by the id in
// .paperboard-ext/id, never by where it's mounted or its drive letter, and it
// is checked to still be mounted where it was before each file: a drive
// pulled out can leave its mount folder behind, and a backup written there
// would land on the system's disk. Nothing on a drive is ever run.
import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { ErrorCode } from "../core/protocol";
import { RpcError } from "../rpc/errors";
import type { DeviceWatch } from "../system/devices";
import { isBackupFileName } from "./catalog";
import { LocalBackupStore } from "./localStore";
import type { BackupStore, BytesProgress, FileSlice, StoredFile } from "./types";
import { t } from "../lang";

const run = promisify(execFile);

/** Paperboard's folder on a drive */
export const DRIVE_FOLDER = ".paperboard-ext";
const ID_FILE = "id";
const DRIVE_ID_RE = /^[0-9a-f]{32}$/;

export const isDriveId = (value: unknown): value is string => typeof value === "string" && DRIVE_ID_RE.test(value);

/** a drive that isn't plugged in: not a failure, what used it waits for it */
export const driveAway = (label: string) => new RpcError(ErrorCode.UNAVAILABLE, t("backups.deviceAway", { location: label }));

/** the id the drive at `mount` was given; null when it has none, or nothing is mounted there */
export async function driveIdAt(mount: string): Promise<string | null> {
    try {
        const id = (await fs.promises.readFile(path.join(mount, DRIVE_FOLDER, ID_FILE), "utf8")).trim();
        return isDriveId(id) ? id : null;
    } catch (err) {
        // a folder left behind, a drive pulled out mid-read, or one without the file
        if (["ENOENT", "ENOTDIR", "EIO", "ENXIO", "ENODEV"].includes(errorCode(err) ?? "")) return null;
        throw err;
    }
}

/** whether the drive at `mount` holds a backup: a backup is there once its record is */
export async function holdsBackups(mount: string): Promise<boolean> {
    try {
        const files = await new LocalBackupStore(path.join(mount, DRIVE_FOLDER, "backups")).list("");
        return files.some(({ name }) => name.endsWith(".json") && isBackupFileName(name));
    } catch (err) {
        // never backed up to, or pulled out mid-read
        if (["ENOENT", "ENOTDIR", "EIO", "ENXIO", "ENODEV"].includes(errorCode(err) ?? "")) return false;
        throw err;
    }
}

/** gives the drive at `mount` an id, or gives back the one it has */
export async function markDrive(mount: string): Promise<string> {
    const had = await driveIdAt(mount);
    if (had) return had;
    const folder = path.join(mount, DRIVE_FOLDER);
    await fs.promises.mkdir(folder, { recursive: true });
    // a dot hides it everywhere but Windows, which needs the attribute
    if (process.platform === "win32") await run("attrib", ["+h", folder], { timeout: 10_000, windowsHide: true });
    const id = crypto.randomBytes(16).toString("hex");
    const file = await fs.promises.open(path.join(folder, ID_FILE), "wx");
    try {
        await file.writeFile(id);
        await file.sync();
    } finally {
        await file.close();
    }
    return id;
}

/** where the drive with this id is mounted on this computer; null when it isn't plugged in */
export async function findDrive(watch: Pick<DeviceWatch, "present">, driveId: string): Promise<string | null> {
    for (const { mount } of await watch.present()) {
        try {
            if ((await driveIdAt(mount)) === driveId) return mount;
        } catch (err) {
            // another drive this computer isn't allowed into (someone else's) isn't this one
            if (!["EACCES", "EPERM"].includes(errorCode(err) ?? "")) throw err;
        }
    }
    return null;
}

export class DeviceBackupStore implements BackupStore {
    private readonly files: LocalBackupStore;

    constructor(
        private readonly watch: Pick<DeviceWatch, "present" | "hold">,
        private readonly label: string,
        private readonly driveId: string,
        /** where it was found when this was opened */
        private readonly mount: string,
    ) {
        this.files = new LocalBackupStore(path.join(mount, DRIVE_FOLDER, "backups"));
    }

    /** the drive is still mounted where it was, or nothing is done */
    private async here(): Promise<void> {
        const mounted = (await this.watch.present()).some((device) => device.mount === this.mount);
        if (!mounted || (await driveIdAt(this.mount)) !== this.driveId) throw driveAway(this.label);
    }

    /** keeps the drive from being ejected while `doing` goes on */
    hold(doing: string): () => void {
        return this.watch.hold(this.mount, doing);
    }

    async check(): Promise<void> {
        await this.here();
        await this.files.check();
    }

    async available(): Promise<number | null> {
        await this.here();
        return this.files.available();
    }

    async list(prefix: string): Promise<StoredFile[]> {
        await this.here();
        return this.files.list(prefix);
    }

    async put(name: string, from: FileSlice, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
        await this.here();
        await this.files.put(name, from, onProgress, signal);
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        await this.here();
        await this.files.get(name, destPath, maxBytes, onProgress);
    }

    async remove(name: string): Promise<void> {
        await this.here();
        await this.files.remove(name);
    }
}
