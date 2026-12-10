// Shapes shared by the backup service and its stores. A backup is a record
// describing it, a list of its files (and the JSON the panel handed over),
// and an archive of those that no earlier backup holds. What is read back
// from a store is untrusted, and checked before anything is restored.
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import { BACKUP_LABEL_MAX } from "@mileniumhq/paperapi/protocol";
import { isBackupPath, isBackupTarget, type BackupRecord } from "@mileniumhq/paperapi/backups";

// the record and progress shapes are PaperAPI's: the daemon sends them as they are
export type { BackupContents, BackupCopied, BackupProgress, BackupProgressChange, BackupRecord, BackupStep, RestoreEnded } from "@mileniumhq/paperapi/backups";

/** the folder backups are kept in at a cloud drive */
export const CLOUD_FOLDER_NAME = "Paperboard Backups";

/** a backup's paths: at most this many, so its record stays small */
export const MAX_BACKUP_PATHS = 64;

export interface BackupUsage {
    /** bytes Paperboard backups take at this location */
    used: number;
    /** bytes still free there; null when the location reports no limit */
    available: number | null;
}

/** called with the bytes handled so far */
export type BytesProgress = (done: number) => void;

/** the folder (or key, or tag) a store files a panel target's backups under */
export function targetFolder(target: string | null): string {
    // a target id starts with a letter or digit, so this is never one
    return target ?? "_panel";
}

export interface StoredFile {
    name: string;
    size: number;
}

/** part of a file on this computer, or all of it */
export interface FileSlice {
    path: string;
    start: number;
    size: number;
}

/**
 * Somewhere backup files are kept. A file's name is its whole path there,
 * "<panel dir>/<target folder>/<file>", and it is never written twice. What
 * the files are to each other is the catalog's to know (catalog.ts).
 */
export interface BackupStore {
    /** proves the location is reachable with its credentials */
    check(): Promise<void>;
    /** bytes still free there; null when the location reports no limit */
    available(): Promise<number | null>;
    /** every whole file whose name starts with the prefix; "" for all of them */
    list(prefix: string): Promise<StoredFile[]>;
    /** onProgress hears the bytes sent so far; a `signal` that aborts stops it. A put that failed leaves no file under the name */
    put(name: string, from: FileSlice, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void>;
    /** writes the file to destPath, which must not exist; onProgress hears the bytes received so far */
    get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void>;
    /** a file that isn't there is removed already */
    remove(name: string): Promise<void>;
    /** a storage device's: keeps it from being ejected while `doing` goes on; call what it gives back once that's done */
    hold?(doing: string): () => void;
}

/** The largest file a location holds. An archive is cut into parts far smaller
 * (catalog.ts); a backup from before v0.5 is one file of up to this. */
export const BACKUP_FILE_MAX_BYTES = 5 * 1024 * 1024 * 1024;

// A transfer's whole lifetime: ten minutes plus the time its bytes take at
// 32 KiB/s, so a large archive over a slow home uplink finishes while a
// server that trickles a byte at a time is still cut off. Stalls are caught
// sooner by each request's idle timeout.
const TRANSFER_BASE_MS = 10 * 60_000;
const TRANSFER_MIN_BYTES_PER_SECOND = 32 * 1024;
export function backupTransferDeadlineMs(bytes: number): number {
    return TRANSFER_BASE_MS + Math.ceil((Math.max(0, bytes) / TRANSFER_MIN_BYTES_PER_SECOND) * 1000);
}

/** how many earlier backups' archives one backup may lean on */
export const MAX_NEEDED = 50;

export const BACKUP_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

export function newBackupId(now = new Date(), random = Math.floor(Math.random() * 0x1000000)): string {
    const iso = now.toISOString(); // 2026-10-14T12:34:56.789Z
    const stamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
    return `${stamp}-${random.toString(16).padStart(6, "0").slice(-6)}`;
}

/**
 * Why a backup's paths and excludes can't be swapped safely; null when they
 * can. A restore swaps each path whole and moves each exclude back, so: no
 * path repeats or holds another, and each exclude sits strictly under one
 * path and inside no other exclude. What a panel names and what a store's
 * record says are both checked by it.
 */
export function backupPathsProblem(paths: unknown, exclude: unknown): string | null {
    const list = (value: unknown, name: string): string | null => {
        if (!Array.isArray(value) || value.length > MAX_BACKUP_PATHS) return `${name} must list at most ${MAX_BACKUP_PATHS} paths`;
        const bad = value.find((entry) => !isBackupPath(entry));
        if (bad !== undefined) return `${JSON.stringify(bad)} in ${name} is not a path in the panel's storage`;
        if (new Set(value).size !== value.length) return `${name} lists a path twice`;
        return null;
    };
    const problem = list(paths, "paths") ?? list(exclude, "exclude");
    if (problem) return problem;
    const inside = (child: string, parent: string) => child !== parent && (parent === "" || child.startsWith(`${parent}/`));
    const named = paths as string[];
    const left = exclude as string[];
    for (const a of named) for (const b of named) if (inside(a, b)) return `${a} is inside ${b === "" ? "the whole storage" : b}, which it also names`;
    for (const e of left) if (e === "" || !named.some((p) => inside(e, p))) return `${JSON.stringify(e)} in exclude is not under one of its paths`;
    for (const a of left) for (const b of left) if (inside(a, b)) return `${a} in exclude is inside ${b}, which it also leaves out`;
    return null;
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function parseComputer(raw: unknown): BackupRecord["computer"] {
    const { id, name } = (raw ?? {}) as Record<string, unknown>;
    return typeof id === "string" && id.length <= 64 && typeof name === "string" && name.length <= 256 ? { id, name } : null;
}

/** a record read back from a store; null when it is not one of ours */
export function parseBackupRecord(raw: unknown): BackupRecord | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (r.format !== 2 && r.format !== 3) return null;
    if (typeof r.id !== "string" || !BACKUP_ID_RE.test(r.id)) return null;
    if (!isPanelId(r.panelId)) return null;
    if (r.target !== null && !isBackupTarget(r.target)) return null;
    if (typeof r.createdAt !== "string" || Number.isNaN(Date.parse(r.createdAt))) return null;
    if (!isCount(r.size)) return null;
    if (typeof r.sha256 !== "string" || !SHA256_RE.test(r.sha256)) return null;
    if (r.panelVersion !== null && (typeof r.panelVersion !== "string" || r.panelVersion.length > 64)) return null;
    if (r.label !== null && (typeof r.label !== "string" || r.label.length > BACKUP_LABEL_MAX)) return null;
    if (backupPathsProblem(r.paths, r.exclude) !== null) return null;
    const record = {
        id: r.id,
        panelId: r.panelId,
        target: r.target,
        createdAt: r.createdAt,
        size: r.size,
        sha256: r.sha256,
        panelVersion: r.panelVersion as string | null,
        label: r.label as string | null,
        paths: [...(r.paths as string[])],
        exclude: [...(r.exclude as string[])],
    };
    if (r.format === 2) {
        if (r.size > BACKUP_FILE_MAX_BYTES) return null;
        return { format: 2, ...record, root: null, added: r.size, needs: [], computer: null, name: null };
    }
    if (!isCount(r.added) || !Array.isArray(r.needs) || r.needs.length > MAX_NEEDED || r.needs.some((id) => typeof id !== "string" || !BACKUP_ID_RE.test(id))) return null;
    if (r.name !== null && (typeof r.name !== "string" || r.name.length > BACKUP_LABEL_MAX)) return null;
    // a whole path of the computer that made it, which may be of another kind
    const root = r.root ?? null;
    if (root !== null && (typeof root !== "string" || root === "" || root.length > 4096)) return null;
    const computer = parseComputer(r.computer);
    if (!computer) return null;
    return { format: 3, ...record, root, added: r.added, needs: [...(r.needs as string[])], computer, name: r.name as string | null };
}

/** A location holds records this Paperboard could not read. The listing is
 * refused rather than shortened: a damaged record must not look like a
 * backup that was never made. */
export class BackupListingError extends Error {
    constructor(readonly unreadable: string[]) {
        const shown = unreadable.slice(0, 5).join(", ");
        super(
            `${unreadable.length} backup record${unreadable.length === 1 ? "" : "s"} at this location could not be read (${shown}${unreadable.length > 5 ? ", ..." : ""}), so its backups are not listed. Check the location, or remove the damaged records there`,
        );
        this.name = "BackupListingError";
    }
}

export function newestFirst(records: BackupRecord[]): BackupRecord[] {
    // an id says the second a backup was started, and two may share one
    const order = (a: BackupRecord, b: BackupRecord) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1);
    return records.sort(order);
}
