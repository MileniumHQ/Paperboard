// Which backup location each panel's backups go to on this computer, in
// <data dir>/backups/destinations.json (its keys keep the name locations had
// when the file was first written), and what a location is. The locations
// themselves are every paired computer's, in the shared list (peers). What
// signs in to one (S3 secret keys, Google sign-ins) lives in each computer's
// vault under the reserved "shell-backups" owner, never in the list. A
// storage device needs no sign-in: it's used by the computer it's in.
import * as fs from "fs";
import * as path from "path";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import { isBackupTarget } from "@mileniumhq/paperapi/backups";
import { isRecord, writeFileAtomic } from "../core/storage";
import { ErrorCode } from "../core/protocol";
import { RpcError } from "../rpc/errors";
import type { S3Settings } from "./s3Store";
import type { DriveSettings } from "./driveStore";
import type { DropboxSettings } from "./dropboxStore";
import type { OneDriveSettings } from "./oneDriveStore";
import { isDriveId } from "./deviceStore";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { LOCAL_LOCATION_ID, LOCATION_LABEL_MAX, isAddedLocationId, isLocationId } from "@mileniumhq/paperapi/protocol";

/** vault owner for location secrets; shell-* ids are reserved, no panel holds it */
export const BACKUP_VAULT_OWNER = "shell-backups";
export { LOCAL_LOCATION_ID, LOCATION_LABEL_MAX, isLocationId };
export const MAX_LOCATIONS = 16;

interface Added {
    id: string;
    label: string;
    /** changes with what signs in to it, so a computer knows what it holds is old */
    rev: string;
}

/** a storage device: the computer it's used from, and the id it was given (deviceStore.ts) */
export interface DeviceSettings {
    computer: string;
    driveId: string;
}

/** a location that was added; computers are locations by being paired */
export type StoredLocation = Added & (
    | { kind: "device"; device: DeviceSettings }
    | { kind: "s3"; s3: S3Settings }
    | { kind: "gdrive"; drive: DriveSettings }
    | { kind: "onedrive"; oneDrive: OneDriveSettings }
    | { kind: "dropbox"; dropbox: DropboxSettings }
);

export interface BackupConfig {
    version: 1;
    /** TODO(remove after v0.6): locations added before v0.5, until the shared list has them */
    added: StoredLocation[];
    /** panel id to location id */
    panels: Record<string, string>;
    /** panel id to its targets' location ids, for those that have their own */
    targets: Record<string, Record<string, string>>;
    /** which rev of a location's secrets the vault holds */
    held: Record<string, string>;
}

const empty = (): BackupConfig => ({ version: 1, added: [], panels: {}, targets: {}, held: {} });

function str(v: unknown, max: number): v is string {
    return typeof v === "string" && v.length <= max;
}

/** a location as a file or another computer has it; null when it isn't one */
export function parseLocation(value: unknown): StoredLocation | null {
    if (!isRecord(value) || !isAddedLocationId(value.id)) return null;
    // TODO(remove after v0.6): one added before v0.5 has no rev
    const { label, rev = "" } = value;
    if (!str(label, LOCATION_LABEL_MAX) || !str(rev, 64)) return null;
    const added = { id: value.id, label, rev };
    if (value.kind === "device") {
        const d = value.device;
        if (!isRecord(d) || !str(d.computer, 64) || !d.computer || !isDriveId(d.driveId)) return null;
        return { ...added, kind: "device", device: { computer: d.computer, driveId: d.driveId } };
    }
    if (value.kind === "s3") {
        const s = value.s3;
        if (
            !isRecord(s) ||
            !str(s.endpoint, 512) ||
            !str(s.region, 512) ||
            !str(s.bucket, 512) ||
            !str(s.prefix, 512) ||
            !str(s.accessKeyId, 512) ||
            typeof s.pathStyle !== "boolean"
        ) {
            return null;
        }
        return { ...added, kind: "s3", s3: { endpoint: s.endpoint, region: s.region, bucket: s.bucket, prefix: s.prefix, accessKeyId: s.accessKeyId, pathStyle: s.pathStyle } };
    }
    if (value.kind === "gdrive") {
        const d = value.drive;
        if (!isRecord(d) || !str(d.clientId, 512) || !str(d.folderId, 256) || !d.folderId) return null;
        return { ...added, kind: "gdrive", drive: { clientId: d.clientId, folderId: d.folderId } };
    }
    if (value.kind === "onedrive") {
        const o = value.oneDrive;
        if (!isRecord(o) || !str(o.clientId, 512) || !str(o.driveId, 256) || !o.driveId) return null;
        return { ...added, kind: "onedrive", oneDrive: { clientId: o.clientId, driveId: o.driveId } };
    }
    if (value.kind === "dropbox") {
        const d = value.dropbox;
        if (!isRecord(d) || !str(d.clientId, 512) || !str(d.accountId, 256) || !d.accountId) return null;
        return { ...added, kind: "dropbox", dropbox: { clientId: d.clientId, accountId: d.accountId } };
    }
    return null;
}

/** The locations file exists but cannot be trusted. Reads and writes refuse
 * until recoverBackupConfig sets it aside: a fresh list written over it
 * would destroy the only record of where backups live. */
export class BackupConfigUnreadableError extends RpcError {
    constructor(file: string, reason: string) {
        super(
            ErrorCode.CONFLICT,
            `The backup locations file ${path.basename(file)} could not be read (${reason}). To start a fresh list, set it aside in Settings › Backups. The damaged file is kept`,
        );
        this.name = "BackupConfigUnreadableError";
    }
}

function parseBackupConfig(raw: unknown): BackupConfig {
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.destinations) || !isRecord(raw.panels)) {
        throw new Error("it is not a backup locations file this Paperboard understands");
    }
    const config = empty();
    for (const entry of raw.destinations) {
        // the computer's own folder, which is there anyway
        if (isRecord(entry) && entry.id === LOCAL_LOCATION_ID) continue;
        const parsed = parseLocation(entry);
        if (!parsed) throw new Error(`it has a malformed backup location: ${JSON.stringify(isRecord(entry) ? (entry.id ?? null) : null)}`);
        config.added.push(parsed);
    }
    const choices = (from: Record<string, unknown>, isName: (name: string) => boolean): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const [name, locationId] of Object.entries(from)) {
            if (!isName(name) || !isLocationId(locationId)) throw new Error(`it has a malformed entry: ${JSON.stringify(name)}`);
            out[name] = locationId;
        }
        return out;
    };
    config.panels = choices(raw.panels, isPanelId);
    for (const [panelId, targets] of Object.entries(isRecord(raw.targets) ? raw.targets : {})) {
        if (!isPanelId(panelId) || !isRecord(targets)) throw new Error(`it has a malformed panel entry: ${JSON.stringify(panelId)}`);
        config.targets[panelId] = choices(targets, isBackupTarget);
    }
    for (const [id, rev] of Object.entries(isRecord(raw.held) ? raw.held : {})) if (isAddedLocationId(id) && str(rev, 64)) config.held[id] = rev;
    return config;
}

/** reads the config. A missing file is a fresh install; a file that is
 * there but unreadable or malformed is a BackupConfigUnreadableError, never
 * an empty config */
export function readBackupConfig(file: string): BackupConfig {
    let text: string;
    try {
        text = fs.readFileSync(file, "utf8");
    } catch (err) {
        if (errorCode(err) === "ENOENT") return empty();
        throw new BackupConfigUnreadableError(file, (err as Error).message);
    }
    try {
        return parseBackupConfig(JSON.parse(text));
    } catch (err) {
        throw new BackupConfigUnreadableError(file, (err as Error).message);
    }
}

/** the explicit recovery: moves an unreadable locations file aside
 * (<file>.corrupt-<ms>, kept) so a fresh list can start. Refuses when the
 * file reads fine. Resolves with the kept file's name. */
export function recoverBackupConfig(file: string): string {
    try {
        readBackupConfig(file);
    } catch (err) {
        if (!(err instanceof BackupConfigUnreadableError)) throw err;
        const kept = `${file}.corrupt-${Date.now()}`;
        fs.renameSync(file, kept);
        return path.basename(kept);
    }
    throw new RpcError(ErrorCode.CONFLICT, "The backup locations file is readable; there is nothing to recover");
}

export async function writeBackupConfig(file: string, config: BackupConfig): Promise<void> {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const { added, ...rest } = config;
    await writeFileAtomic(file, JSON.stringify({ ...rest, destinations: added }, null, 2));
}
