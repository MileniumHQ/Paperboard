// A backup's list: every file it holds, which archive has it, and the JSON
// the panel handed over. Kept gzipped beside the backup's record, so what a
// backup holds is known without its archives, and the next backup can tell
// what changed.
import * as crypto from "crypto";
import * as fs from "fs";
import { promisify } from "util";
import * as zlib from "zlib";
import type { BackupEntry } from "@mileniumhq/paperapi/backups";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { hashFile, LimitError } from "../core/storage";
import { BACKUP_DATA_MAX_BYTES, MAX_FILES, under, type ArchivePart, type ScannedFile } from "./archive";
import { BACKUP_ID_RE, MAX_NEEDED } from "./types";

export interface ListedFile extends ScannedFile {
    sha256: string;
    /** which of the list's archives holds it */
    archive: string;
    /** which of the archive's sections it is in */
    section: number;
}

/** an archive a backup needs: its own, or an earlier backup's */
export interface ListedArchive {
    /** the backup that made it */
    id: string;
    /** the file bytes packed in it */
    bytes: number;
    parts: ArchivePart[];
    /** where each of its sections starts */
    sections: number[];
}

export interface BackupList {
    /** when its files were looked at, in ms */
    scannedAt: number;
    data: unknown;
    archives: ListedArchive[];
    folders: string[];
    files: ListedFile[];
}

/** gzipped, and unzipped */
export const LIST_MAX_BYTES = 64 * 1024 * 1024;
const TEXT_MAX_BYTES = 256 * 1024 * 1024;

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

type Row = [path: string, size: number, mtime: number, ctime: number, mode: number, sha256: string, archive: number, section: number];

/** writes the list to a file; resolves with its size and sha256 */
export async function writeList(list: BackupList, outFile: string): Promise<{ size: number; sha256: string }> {
    const data = JSON.stringify(list.data ?? null);
    if (Buffer.byteLength(data) > BACKUP_DATA_MAX_BYTES) throw new LimitError(`The panel handed over more than ${BACKUP_DATA_MAX_BYTES} bytes of data with the backup`);
    const at = new Map(list.archives.map((archive, i) => [archive.id, i]));
    const rows: Row[] = list.files.map((f) => [f.path, f.size, f.mtime, f.ctime, f.mode, f.sha256, at.get(f.archive)!, f.section]);
    const bytes = await gzip(JSON.stringify({ format: 3, scannedAt: list.scannedAt, data: list.data ?? null, archives: list.archives, folders: list.folders, files: rows }));
    if (bytes.length > LIST_MAX_BYTES) throw new LimitError("The backup's list of files is too large to keep");
    await fs.promises.writeFile(outFile, bytes, { flag: "wx", mode: 0o600 });
    return { size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isSha = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

/** whether an archive's sections start one after another, in it */
function areSections({ sections, parts }: ListedArchive): boolean {
    const size = parts.reduce((sum, part) => sum + part.size, 0);
    return Array.isArray(sections) && sections[0] === 0 && sections.every((start, i) => isCount(start) && start < size && (i === 0 || start > sections[i - 1]!));
}

/** a path in a list that stays under wherever it is put */
function isListedPath(value: unknown): value is string {
    if (typeof value !== "string" || value === "" || value.length > 4096 || value.includes("\0")) return false;
    // another system's file names may hold what separates folders or streams here
    if (process.platform === "win32" && /[\\:]/.test(value)) throw new Error(`${value} can't be kept on Windows`);
    return value.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}

/** reads a list file; throws when it is damaged or not what its record says (null while it has none) */
export async function readList(file: string, sha256: string | null): Promise<BackupList> {
    const bytes = await fs.promises.readFile(file);
    if (sha256 !== null && crypto.createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("The backup's list of files does not match its record");
    const damaged = (what: string) => new Error(`The backup's list of files is damaged: ${what}`);
    const raw = JSON.parse((await gunzip(bytes, { maxOutputLength: TEXT_MAX_BYTES })).toString("utf8")) as Record<string, unknown>;
    if (raw?.format !== 3 || !isTime(raw.scannedAt) || !Array.isArray(raw.archives) || !Array.isArray(raw.folders) || !Array.isArray(raw.files)) throw damaged("it isn't a list");
    const archives = raw.archives as ListedArchive[];
    if (archives.length > MAX_NEEDED + 1 || archives.some((a) => !a || !BACKUP_ID_RE.test(a.id) || !isCount(a.bytes) || !Array.isArray(a.parts) || a.parts.some((p) => !p || !isCount(p.size) || !isSha(p.sha256)) || !areSections(a))) throw damaged("its archives");
    if (raw.folders.some((folder) => !isListedPath(folder))) throw damaged("its folders");
    if (raw.files.length > MAX_FILES) throw damaged("it has too many files");
    const files = (raw.files as Row[]).map((row): ListedFile => {
        const [path, size, mtime, ctime, mode, sha, archive, section] = Array.isArray(row) ? row : ([] as unknown as Row);
        if (!isListedPath(path) || !isCount(size) || !isTime(mtime) || !isTime(ctime) || !isCount(mode) || !isSha(sha) || archives[archive]?.sections[section] === undefined) throw damaged("its files");
        return { path, size, mtime, ctime, mode: mode & 0o777, sha256: sha, archive: archives[archive].id, section };
    });
    return { scannedAt: raw.scannedAt, data: raw.data ?? null, archives, folders: raw.folders as string[], files };
}

// ─── What changed ──────────────────────────────────────────────────────

// a file written again within a disk's clock tick keeps its times: one that
// was this fresh when it was looked at is compared by its contents
const FRESH_MS = 2_500;

/**
 * Which files an earlier backup already holds, as the new backup lists them;
 * the rest has to be packed. A file whose size and both its times are as they
 * were is the same file; one whose times differ is compared by its contents.
 *
 * An archive less than half used, and the least used ones past MAX_NEEDED,
 * are leaned on no more: what the backup would have used of them is packed
 * again, so they can go once the backups that need them do.
 */
export async function unchanged(root: string, scanned: readonly ScannedFile[], previous: BackupList, kept: ReadonlySet<string>): Promise<ListedFile[]> {
    const before = new Map(previous.files.filter((file) => kept.has(file.archive)).map((file) => [file.path, file]));
    const same: ListedFile[] = [];
    for (const file of scanned) {
        const was = before.get(file.path);
        if (!was || was.size !== file.size) continue;
        const untouched = was.mtime === file.mtime && was.ctime === file.ctime && Math.max(was.mtime, was.ctime) < previous.scannedAt - FRESH_MS;
        if (untouched || (await sameContents(under(root, file.path), was.sha256))) same.push({ ...file, sha256: was.sha256, archive: was.archive, section: was.section });
    }
    const used = new Map<string, number>();
    for (const file of same) used.set(file.archive, (used.get(file.archive) ?? 0) + file.size);
    const worth = previous.archives
        .filter((archive) => used.has(archive.id) && used.get(archive.id)! * 2 >= archive.bytes)
        .sort((a, b) => used.get(b.id)! - used.get(a.id)!)
        .slice(0, MAX_NEEDED)
        .map((archive) => archive.id);
    const leant = new Set(worth);
    return same.filter((file) => leant.has(file.archive));
}

async function sameContents(file: string, sha256: string): Promise<boolean> {
    try {
        return (await hashFile(file, "sha256")) === sha256;
    } catch (err) {
        // gone since it was scanned: packing finds the same
        if (errorCode(err) === "ENOENT") return false;
        throw err;
    }
}

/** the folders of a list, made under filesDir, so one that is empty comes back too */
export async function makeFolders(list: Pick<BackupList, "folders">, filesDir: string, wants: (folder: string) => boolean): Promise<void> {
    for (const folder of list.folders) if (wants(folder)) await fs.promises.mkdir(under(filesDir, folder), { recursive: true });
}

// ─── Looking inside ────────────────────────────────────────────────────

/** what a list says to whoever looks into its backup */
export type BackupContentsList = Pick<BackupList, "folders" | "data"> & { files: ReadonlyArray<Pick<ListedFile, "path" | "size" | "mtime">> };

/** one folder of a backup, its folders first */
export function folderEntries(list: BackupContentsList, folder: string): BackupEntry[] {
    const prefix = folder === "" ? "" : `${folder}/`;
    const folders = new Set<string>();
    const files: BackupEntry[] = [];
    for (const file of list.files) {
        if (!file.path.startsWith(prefix)) continue;
        const rest = file.path.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash >= 0) folders.add(rest.slice(0, slash));
        else files.push({ name: rest, kind: "file", size: file.size, modified: file.mtime });
    }
    for (const other of list.folders) if (other.startsWith(prefix) && other !== folder) folders.add(other.slice(prefix.length).split("/")[0]!);
    return [...[...folders].sort().map((name): BackupEntry => ({ name, kind: "folder", size: null, modified: null })), ...files];
}
