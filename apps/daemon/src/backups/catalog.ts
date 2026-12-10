// What the files at a location are to each other. A backup is a record, a
// list of its files (list.ts) and an archive of those no earlier backup of
// the same target holds, cut into parts (archive.ts):
//
//   <panel dir>/<target folder>/<id>.json       the record, written last
//   <panel dir>/<target folder>/<id>.pblist     the list
//   <panel dir>/<target folder>/<id>.pbbackup   the archive, then <id>.2.pbbackup, …
//
// A backup from before v0.5 is a record and one archive with everything.
// A backup is there once its record is, and gone once its record is. An
// archive outlives its own backup while another needs it.
import * as fs from "fs";
import * as path from "path";
import { hashFile, isRecord, panelFilesDirName } from "../core/storage";
import { logger } from "../core/logger";
import { cut, pack, scan, under, unpack, extractOldArchive, type ArchiveContents, type ArchivePart } from "./archive";
import { LIST_MAX_BYTES, makeFolders, readList, unchanged, type BackupContentsList, type BackupList, type ListedArchive } from "./list";
import { BackupListingError, backupPathsProblem, newestFirst, parseBackupRecord, targetFolder, type BackupRecord, type BackupStore, type BytesProgress, type StoredFile } from "./types";

/** an archive is cut into parts this large, so one that fails costs little, one file needs little, and every location takes it */
export const PART_BYTES = 64 * 1024 * 1024;
// the paths and excludes a record may have, each a kilobyte of text JSON writes as up to six bytes a character, and what else it says
export const RECORD_MAX_BYTES = 1024 * 1024;
const READS_AT_ONCE = 8;
/** what a backup that was cut off left behind is certainly nobody's by now */
const STRAY_MS = 7 * 24 * 60 * 60_000;

const NAME = /^([A-Za-z0-9_-][A-Za-z0-9_.-]*)\/([A-Za-z0-9_-][A-Za-z0-9_.-]*)\/(\d{8}-\d{6}-[0-9a-f]{6})(\.json|\.pblist|(?:\.\d{1,5})?\.pbbackup)$/;

interface Named extends StoredFile {
    folder: string;
    id: string;
    kind: string;
}

/** whether a name is one a backup's files have */
export const isBackupFileName = (name: string): boolean => NAME.test(name);

/** a listing's backup files; what else is kept there is nothing of ours */
function named(files: readonly StoredFile[]): Named[] {
    return files.flatMap((file) => {
        const match = NAME.exec(file.name);
        return match ? [{ ...file, folder: `${match[1]}/${match[2]}`, id: match[3]!, kind: match[4]! }] : [];
    });
}

export const folderOf = (panelId: string, target: string | null) => `${panelFilesDirName(panelId)}/${targetFolder(target)}`;
const partName = (folder: string, id: string, index: number) => `${folder}/${id}${index === 0 ? "" : `.${index + 1}`}.pbbackup`;

// records never change, so one that was read is read once
const read = new WeakMap<object, Map<string, BackupRecord>>();

/** what a location's records are remembered by: its settings, which a changed location has new ones of */
export interface Shelf {
    store: BackupStore;
    /** stands for the location: its records are remembered as long as it is */
    key: object;
    /** where files in transfer are kept */
    workDir: string;
}

async function scratch<T>(workDir: string, use: (file: string) => Promise<T>): Promise<T> {
    await fs.promises.mkdir(workDir, { recursive: true });
    const dir = await fs.promises.mkdtemp(path.join(workDir, "file-"));
    try {
        return await use(path.join(dir, "file"));
    } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
}

async function readRecord(shelf: Shelf, name: string): Promise<BackupRecord | null> {
    let known = read.get(shelf.key);
    if (!known) read.set(shelf.key, (known = new Map()));
    const before = known.get(name);
    if (before) return before;
    const text = await scratch(shelf.workDir, async (file) => {
        await shelf.store.get(name, file, RECORD_MAX_BYTES);
        return fs.promises.readFile(file, "utf8");
    });
    let record: BackupRecord | null = null;
    try {
        record = parseBackupRecord(JSON.parse(text));
    } catch (err) {
        // quiet: the listing names every record it can't read
        logger.warn(`[backups] ${name} is not a record:`, err);
    }
    if (record) known.set(name, record);
    return record;
}

/**
 * The backups under a prefix ("" for all there are), newest first, and the
 * files that make them up. A record without its files is not listed: its
 * backup never finished, or is half removed.
 */
async function readAll(shelf: Shelf, prefix: string): Promise<{ records: BackupRecord[]; files: Named[] }> {
    const files = named(await shelf.store.list(prefix));
    const names = new Set(files.map((file) => file.name));
    const waiting = files.filter((file) => file.kind === ".json" && (names.has(`${file.folder}/${file.id}.pblist`) || names.has(`${file.folder}/${file.id}.pbbackup`)));
    const records: BackupRecord[] = [];
    const unreadable: string[] = [];
    await Promise.all(
        Array.from({ length: READS_AT_ONCE }, async () => {
            for (let file = waiting.pop(); file; file = waiting.pop()) {
                let record: BackupRecord | null;
                try {
                    record = await readRecord(shelf, file.name);
                } catch (err) {
                    // removed since the listing
                    if (!(await shelf.store.list(file.name)).some((still) => still.name === file!.name)) continue;
                    throw err;
                }
                // a record that isn't where it says it is doesn't count
                if (!record) unreadable.push(file.id);
                else if (record.id === file.id && folderOf(record.panelId, record.target) === file.folder && names.has(`${file.folder}/${file.id}${record.format === 2 ? ".pbbackup" : ".pblist"}`)) records.push(record);
            }
        }),
    );
    if (unreadable.length) throw new BackupListingError(unreadable.sort());
    return { records: newestFirst(records), files };
}

/** one target's backups, newest first */
export async function listBackups(shelf: Shelf, panelId: string, target: string | null): Promise<BackupRecord[]> {
    return (await readAll(shelf, `${folderOf(panelId, target)}/`)).records.filter((record) => record.panelId === panelId && record.target === target);
}

/** every backup at the location, of one panel or of all of them */
export async function listAllBackups(shelf: Shelf, panelId: string | null): Promise<BackupRecord[]> {
    const { records } = await readAll(shelf, panelId === null ? "" : `${panelFilesDirName(panelId)}/`);
    return panelId === null ? records : records.filter((record) => record.panelId === panelId);
}

export async function readBackupList(shelf: Shelf, record: BackupRecord): Promise<BackupList> {
    return scratch(shelf.workDir, async (file) => {
        await shelf.store.get(`${folderOf(record.panelId, record.target)}/${record.id}.pblist`, file, LIST_MAX_BYTES);
        return readList(file, record.sha256);
    });
}

/** whether every part of an archive is at the location, whole */
function isWhole(archive: ListedArchive, folder: string, files: readonly StoredFile[]): boolean {
    const sizes = new Map(files.map((file) => [file.name, file.size]));
    return archive.parts.every((part, i) => sizes.get(partName(folder, archive.id, i)) === part.size);
}

// ─── Making one ────────────────────────────────────────────────────────

export interface Copied {
    list: BackupList;
    parts: Array<{ path: string; start: number } & ArchivePart>;
    /** bytes of all its files, and of those packed now */
    bytes: number;
    added: number;
}

/** The list of the newest backup the next one can lean on, with the archives of it that are whole at the location. */
export async function previousList(shelf: Shelf, panelId: string, target: string | null, computerId: string): Promise<{ list: BackupList; kept: Set<string> } | null> {
    const folder = folderOf(panelId, target);
    const { records, files } = await readAll(shelf, `${folder}/`);
    const newest = records.find((record) => record.format === 3 && record.computer?.id === computerId);
    if (!newest) return null;
    let list: BackupList;
    try {
        list = await readBackupList(shelf, newest);
    } catch (err) {
        // quiet: the next backup holds everything itself, so nothing is missing from it
        logger.warn(`[backups] the list of ${folder}/${newest.id} can't be read, so the next backup starts over:`, err);
        return null;
    }
    return { list, kept: new Set(list.archives.filter((archive) => isWhole(archive, folder, files)).map((archive) => archive.id)) };
}

/** Copies what changed under root into an archive, while the panel waits; a `signal` that aborts stops it. */
export async function copyChanged(
    root: string,
    id: string,
    contents: ArchiveContents,
    previous: { list: BackupList; kept: Set<string> } | null,
    archiveFile: string,
    onProgress?: (done: number, total: number) => void,
    partBytes = PART_BYTES,
    signal?: AbortSignal,
): Promise<Copied> {
    const scannedAt = Date.now();
    const { files, folders } = await scan(root, contents);
    signal?.throwIfAborted();
    const same = previous ? await unchanged(root, files, previous.list, previous.kept) : [];
    signal?.throwIfAborted();
    const held = new Set(same.map((file) => file.path));
    const fresh = files.filter((file) => !held.has(file.path));
    const total = fresh.reduce((sum, file) => sum + file.size, 0);
    onProgress?.(0, total);
    // a file that grew since the scan: never past the end
    const packed = fresh.length
        ? await pack(fresh.map((file) => ({ path: file.path, file: under(root, file.path) })), archiveFile, (done) => onProgress?.(Math.min(done, total), total), undefined, signal)
        : { files: new Map<string, never>(), sections: [] };
    const parts = packed.files.size ? await cut(archiveFile, partBytes) : [];
    const own = [...packed.files.values()].map((file) => ({ ...file, archive: id }));
    const added = own.reduce((sum, file) => sum + file.size, 0);
    const leant = new Set(same.map((file) => file.archive));
    const archives = (previous?.list.archives ?? []).filter((archive) => leant.has(archive.id));
    if (own.length) archives.push({ id, bytes: added, parts: parts.map(({ size, sha256 }) => ({ size, sha256 })), sections: packed.sections });
    const all = [...same, ...own].sort((a, b) => (a.path < b.path ? -1 : 1));
    return { list: { scannedAt, data: contents.data ?? null, archives, folders, files: all }, parts, bytes: all.reduce((sum, file) => sum + file.size, 0), added };
}

/**
 * Puts a copied backup at the location: its archive, its list, and last its
 * record. One that fails, or whose `signal` aborts, takes what it put with it.
 */
export async function putBackup(shelf: Shelf, record: BackupRecord, copied: Copied, listFile: string, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
    const { store } = shelf;
    const folder = folderOf(record.panelId, record.target);
    const put: string[] = [];
    let sent = 0;
    const text = JSON.stringify(record);
    // one that can't be read back would hide every backup beside it
    if (Buffer.byteLength(text) > RECORD_MAX_BYTES) throw new Error("The panel names more for the backup than its record can hold");
    const send = async (name: string, from: { path: string; start: number; size: number }) => {
        signal?.throwIfAborted();
        put.push(name);
        await store.put(name, from, (done) => onProgress?.(sent + done), signal);
        sent += from.size;
    };
    try {
        for (const [i, part] of copied.parts.entries()) await send(partName(folder, record.id, i), part);
        await send(`${folder}/${record.id}.pblist`, { path: listFile, start: 0, size: (await fs.promises.stat(listFile)).size });
        // An archive it leans on may be removed while it is sent. A removal takes
        // the record first and looks for lists after, and this puts its list first
        // and looks for records after: one of the two always sees the other.
        const { records, files } = await readAll(shelf, `${folder}/`);
        const held = new Set([record.id, ...records.flatMap((other) => [other.id, ...other.needs])]);
        const gone = copied.list.archives.find((archive) => !held.has(archive.id) || !isWhole(archive, folder, files));
        if (gone) throw new Error(gone.id === record.id ? "The location didn't keep the whole backup" : "A backup this one was based on was removed meanwhile. Try again");
        await scratch(shelf.workDir, async (file) => {
            await fs.promises.writeFile(file, text);
            await send(`${folder}/${record.id}.json`, { path: file, start: 0, size: Buffer.byteLength(text) });
        });
    } catch (err) {
        for (const name of put.reverse()) {
            await store.remove(name).catch((cleanupErr) => logger.error(`[backups] ${name} belongs to no backup and couldn't be removed; it goes with a later one:`, cleanupErr));
        }
        throw err;
    }
}

/** the first id a backup made after `time` can have */
const idAt = (time: number) => new Date(time).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

/**
 * Which archives backups being saved now need, here or on another computer:
 * such a backup has its list at the location, and no record yet. Null when
 * one of those lists can't be read, and any archive may be needed.
 */
async function neededSoon(shelf: Shelf, files: readonly Named[], now: number): Promise<string[] | null> {
    const names = new Set(files.map((file) => file.name));
    const saving = files.filter((file) => file.kind === ".pblist" && file.id >= idAt(now - STRAY_MS) && !names.has(`${file.folder}/${file.id}.json`));
    const needed: string[] = [];
    for (const { name, id } of saving) {
        try {
            const list = await scratch(shelf.workDir, async (file) => {
                await shelf.store.get(name, file, LIST_MAX_BYTES);
                return readList(file, null);
            });
            needed.push(id, ...list.archives.map((archive) => archive.id));
        } catch (err) {
            // it failed meanwhile, and took its list with it
            if (!(await shelf.store.list(name)).some((still) => still.name === name)) continue;
            // quiet: what it may need is kept, and goes as a stray later
            logger.warn(`[backups] ${name} is of a backup being saved and can't be read, so no archive beside it is removed:`, err);
            return null;
        }
    }
    return needed;
}

/** Removes a backup, and the archives no other one needs. */
export async function removeBackup(shelf: Shelf, record: BackupRecord): Promise<void> {
    const { store } = shelf;
    const folder = folderOf(record.panelId, record.target);
    // the record goes first: a half-removed backup is never listed
    await store.remove(`${folder}/${record.id}.json`);
    read.get(shelf.key)?.delete(`${folder}/${record.id}.json`);
    await store.remove(`${folder}/${record.id}.pblist`);
    for (const id of [record.id, ...record.needs]) {
        // looked at again before each: another computer may be saving a backup that leans on it
        const { records, files } = await readAll(shelf, `${folder}/`);
        const soon = await neededSoon(shelf, files, Date.now());
        if (soon === null) return;
        if ([...soon, ...records.flatMap((other) => [other.id, ...other.needs])].includes(id)) continue;
        for (const file of files) if (file.kind.endsWith(".pbbackup") && file.id === id) await store.remove(file.name);
    }
}

/** Removes what backups that were cut off left behind, once it is old enough that none still runs. */
export async function removeStrays(shelf: Shelf, panelId: string, target: string | null, now = Date.now()): Promise<void> {
    const { records, files } = await readAll(shelf, `${folderOf(panelId, target)}/`);
    const before = idAt(now - STRAY_MS);
    if (!files.some((file) => file.id < before)) return;
    const soon = await neededSoon(shelf, files, now);
    if (soon === null) return;
    // an archive beside a record that isn't listed is left to whoever looks into why
    const needed = new Set([...files.filter((file) => file.kind === ".json").map((file) => file.id), ...records.flatMap((record) => record.needs), ...soon]);
    for (const file of files) if (!needed.has(file.id) && file.id < before) await shelf.store.remove(file.name);
}

// ─── Getting one back ──────────────────────────────────────────────────

async function fetchFile(shelf: Shelf, name: string, dest: string, size: number, sha256: string, onProgress?: BytesProgress): Promise<void> {
    await shelf.store.get(name, dest, size, onProgress);
    if ((await fs.promises.stat(dest)).size !== size || (await hashFile(dest, "sha256")) !== sha256) throw new Error("What was downloaded is not the backup that was saved, so nothing was restored");
}

/** an archive's parts, and where each starts in it */
function partsOf(archive: ListedArchive): Array<ArchivePart & { index: number; start: number }> {
    let start = 0;
    return archive.parts.map((part, index) => {
        const from = start;
        start += part.size;
        return { ...part, index, start: from };
    });
}

/** The stretches of an archive that these sections of it are: neighbours are one. */
function runsOf(archive: ListedArchive, sections: readonly number[]): Array<{ first: number; last: number; start: number; end: number }> {
    const size = archive.parts.reduce((sum, part) => sum + part.size, 0);
    const runs: Array<{ first: number; last: number; start: number; end: number }> = [];
    for (const section of [...new Set(sections)].sort((a, b) => a - b)) {
        const end = archive.sections[section + 1] ?? size;
        const before = runs.at(-1);
        if (before && before.last === section - 1) Object.assign(before, { last: section, end });
        else runs.push({ first: section, last: section, start: archive.sections[section]!, end });
    }
    return runs;
}

export type StageReport = (step: "downloading" | "unpacking", done?: number, total?: number) => void;

/** whether a path is one of these, or under one of them */
export const isAmong = (file: string, paths: readonly string[]) => paths.some((chosen) => chosen === "" || file === chosen || file.startsWith(`${chosen}/`));

/**
 * Downloads a backup's files into stagingDir, all of them or those at or
 * under `only`, each checked against the list. Resolves with the folder they
 * are in and the panel's JSON.
 */
export async function stageBackup(shelf: Shelf, record: BackupRecord, stagingDir: string, report: StageReport, only: readonly string[] | null = null): Promise<{ filesDir: string; data: unknown }> {
    const folder = folderOf(record.panelId, record.target);
    if (record.format === 2) {
        const archive = path.join(stagingDir, "archive");
        report("downloading", 0, record.size);
        await fetchFile(shelf, `${folder}/${record.id}.pbbackup`, archive, record.size, record.sha256, (done) => report("downloading", Math.min(done, record.size), record.size));
        report("unpacking");
        const out = path.join(stagingDir, "backup");
        await fs.promises.mkdir(out);
        const staged = await extractOldArchive(archive, out);
        await fs.promises.rm(archive);
        return staged;
    }
    const list = await readBackupList(shelf, record);
    const wanted = only === null ? list.files : list.files.filter((file) => isAmong(file.path, only));
    const filesDir = path.join(stagingDir, "files");
    await fs.promises.mkdir(filesDir);
    await makeFolders(list, filesDir, (at) => only === null || isAmong(at, only));
    const archives = list.archives.filter((archive) => wanted.some((file) => file.archive === archive.id));
    const fetched = archives.map((archive) => {
        const files = wanted.filter((file) => file.archive === archive.id);
        const runs = runsOf(archive, files.map((file) => file.section));
        return { archive, files, runs, parts: partsOf(archive).filter((part) => runs.some((run) => part.start < run.end && run.start < part.start + part.size)) };
    });
    const total = fetched.reduce((sum, { parts }) => sum + parts.reduce((bytes, part) => bytes + part.size, 0), 0);
    let received = 0;
    report("downloading", 0, total);
    for (const { archive, files, runs, parts } of fetched) {
        const at = (index: number) => path.join(stagingDir, `part-${index}`);
        for (const part of parts) {
            await fetchFile(shelf, partName(folder, archive.id, part.index), at(part.index), part.size, part.sha256, (done) => report("downloading", received + Math.min(done, part.size), total));
            received += part.size;
        }
        for (const run of runs) {
            const slices = parts
                .map((part) => ({ path: at(part.index), start: Math.max(run.start - part.start, 0), end: Math.min(run.end - part.start, part.size) }))
                .flatMap(({ path: file, start, end }) => (end > start ? [{ path: file, start, size: end - start }] : []));
            await unpack(slices, files.filter((file) => file.section >= run.first && file.section <= run.last), filesDir);
        }
        for (const part of parts) await fs.promises.rm(at(part.index));
    }
    return { filesDir, data: list.data };
}

/** what a backup from before v0.5 holds; its archive has to be downloaded to know */
export async function readOldContents(shelf: Shelf, record: BackupRecord, stagingDir: string): Promise<BackupContentsList> {
    const { filesDir, data } = await stageBackup(shelf, record, stagingDir, () => undefined);
    return { ...(await scan(filesDir, { paths: [""], exclude: [], skip: [], data: null, name: null })), data };
}

/**
 * A staged backup's files as the panel places them: `answer` is what its
 * beforeRestore said, new paths for those the backup names. Nothing said
 * leaves them where they were.
 */
export function placeStaged(filesDir: string, placedDir: string, record: Pick<BackupRecord, "paths" | "exclude">, answer: unknown): { filesDir: string; paths: string[]; exclude: string[] } {
    const { paths, exclude } = record;
    const given = isRecord(answer) ? answer.paths : undefined;
    if (given === undefined) return { filesDir, paths, exclude };
    const refuse = (why: string) => new Error(`The panel's beforeRestore answered something that is not where the backup goes: ${why}`);
    if (!isRecord(given)) throw refuse("paths must be an object");
    const to = (from: string) => (Object.hasOwn(given, from) ? (given[from] as string) : from);
    const placed = paths.map(to);
    const left = exclude.map((out) => {
        const from = paths.find((named) => named === "" || out.startsWith(`${named}/`))!;
        const rest = from === "" ? out : out.slice(from.length + 1);
        return to(from) === "" ? rest : `${to(from)}/${rest}`;
    });
    const problem = backupPathsProblem(placed, left);
    if (problem) throw refuse(problem);
    fs.mkdirSync(placedDir, { recursive: true });
    for (const [i, from] of paths.entries()) {
        const staged = from === "" ? filesDir : under(filesDir, from);
        const target = placed[i] === "" ? placedDir : under(placedDir, placed[i]!);
        if (!fs.existsSync(staged)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (placed[i] === "") fs.rmSync(target, { recursive: true });
        fs.renameSync(staged, target);
    }
    return { filesDir: placedDir, paths: placed, exclude: left };
}
