// A backup's archive: a gzipped tar of the files no earlier backup holds,
// each under files/ and its path, cut into parts (put one after another they
// are the .tar.gz again). It is gzipped in sections, each beginning with a
// file, so one file comes back without the rest of the archive. What an archive holds, and which archives a backup
// needs, is in the backup's list (list.ts). Links are never archived.
//
// A backup from before v0.5 is one archive with all its files and a
// data.json, read by extractOldArchive.
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import * as tar from "tar";
import * as zlib from "zlib";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { LimitError } from "../core/storage";
import { makeSafeTarFilter, scanTarMembers, TAR_BUDGET } from "../packages/tarSafety";
import type { ListedFile } from "./list";
import type { FileSlice } from "./types";

/** what a backup is made of: paths, what is left out, and the panel's JSON */
export interface ArchiveContents {
    paths: string[];
    exclude: string[];
    skip: string[];
    data: unknown;
    /** what it is a backup of, for people */
    name: string | null;
}

/** the most JSON a panel may hand over with a backup */
export const BACKUP_DATA_MAX_BYTES = 16 * 1024 * 1024;
/** the most files one backup may hold */
export const MAX_FILES = 500_000;

const TAR_BLOCK = 512;
const FILES = "files";
const DATA = "data.json";
const READ_BYTES = 1024 * 1024;
/** a section ends with the file that takes it past this */
export const SECTION_BYTES = 4 * 1024 * 1024;
const NEXT_SECTION = Symbol();

export const under = (root: string, relative: string) => path.join(root, ...relative.split("/"));

// ─── What there is to back up ──────────────────────────────────────────

/** a file as the disk has it */
export interface ScannedFile {
    path: string;
    size: number;
    mtime: number;
    ctime: number;
    mode: number;
}

/** whether a path is left out by the contents' exclude or skip */
function leftOut(relative: string, contents: Pick<ArchiveContents, "exclude" | "skip">): boolean {
    if (contents.skip.includes(path.posix.basename(relative))) return true;
    return contents.exclude.some((excluded) => relative === excluded || relative.startsWith(`${excluded}/`));
}

/** every file and folder the contents name, under root */
export async function scan(root: string, contents: ArchiveContents): Promise<{ files: ScannedFile[]; folders: string[] }> {
    const files: ScannedFile[] = [];
    const folders: string[] = [];
    const stack: string[] = [];
    const children = async (folder: string) => {
        for (const name of await fs.promises.readdir(under(root, folder))) {
            const child = folder === "" ? name : `${folder}/${name}`;
            if (!leftOut(child, contents)) stack.push(child);
        }
    };
    for (const named of contents.paths) {
        if (named !== "") {
            if (!fs.existsSync(under(root, named))) throw new Error(`The panel named ${named} for the backup, but its storage has nothing there`);
            stack.push(named);
        } else if (fs.existsSync(root)) await children("");
    }
    while (stack.length) {
        const relative = stack.pop()!;
        let stat: fs.Stats;
        try {
            stat = await fs.promises.lstat(under(root, relative));
            if (stat.isDirectory()) {
                folders.push(relative);
                await children(relative);
                continue;
            }
        } catch (err) {
            // gone since its folder was read: a backup made now doesn't have it
            if (errorCode(err) === "ENOENT") continue;
            throw err;
        }
        if (!stat.isFile()) continue;
        files.push({ path: relative, size: stat.size, mtime: stat.mtimeMs, ctime: stat.ctimeMs, mode: stat.mode & 0o777 });
        if (files.length > MAX_FILES) throw new LimitError(`The backup holds more than ${MAX_FILES} files`);
    }
    return { files: files.sort((a, b) => (a.path < b.path ? -1 : 1)), folders: folders.sort() };
}

// ─── Writing an archive ────────────────────────────────────────────────

/** a tar member's header, with the extended one a long path or a big file needs */
function header(member: string, size: number, mtime: Date, mode: number): Buffer {
    const block = Buffer.alloc(TAR_BLOCK);
    const fields = { path: member, mode, size, mtime, type: "File" as const };
    return new tar.Header(fields).encode(block, 0) ? Buffer.concat([new tar.Pax({ path: member, size }).encode(), block]) : block;
}

const padding = (size: number) => Buffer.alloc((TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK);

/** something to pack: a file on disk, as it is when it is read */
export interface Packing {
    /** under files/ */
    path: string;
    file: string;
}

/** what was packed: each file, with the section it is in, and where each section starts in the archive */
export interface Packed {
    files: Map<string, ScannedFile & { sha256: string; section: number }>;
    sections: number[];
}

/**
 * Packs the files into outFile and gives each as it was packed, with its
 * sha256. A file that went meanwhile is left out, and one that got shorter
 * while it was read fails the archive: half of a file is no backup of it.
 * `head` is a member of its own before them. onProgress hears the file bytes
 * read so far; a `signal` that aborts stops it.
 */
export async function pack(
    files: readonly Packing[],
    outFile: string,
    onProgress?: (done: number) => void,
    head?: { member: string; body: Buffer },
    signal?: AbortSignal,
): Promise<Packed> {
    const packed: Packed["files"] = new Map();
    let done = 0;
    let section = 0;
    let closed: Promise<unknown> = Promise.resolve();
    async function* members(): AsyncGenerator<Buffer | typeof NEXT_SECTION> {
        let sectionFrom = 0;
        if (head) {
            yield header(head.member, head.body.length, new Date(), 0o644);
            yield head.body;
            yield padding(head.body.length);
        }
        for (const { path: relative, file } of files) {
            let handle: fs.promises.FileHandle;
            try {
                handle = await fs.promises.open(file, "r");
            } catch (err) {
                if (errorCode(err) === "ENOENT") continue;
                throw err;
            }
            if (done - sectionFrom >= SECTION_BYTES) {
                section++;
                sectionFrom = done;
                yield NEXT_SECTION;
            }
            // Windows can't rename a file that is open: whoever waits for the pack waits for this
            let release!: () => void;
            closed = new Promise<void>((resolve) => { release = resolve; });
            try {
                const stat = await handle.stat();
                yield header(`${FILES}/${relative}`, stat.size, stat.mtime, stat.mode & 0o777);
                const hash = crypto.createHash("sha256");
                for (let left = stat.size; left > 0;) {
                    signal?.throwIfAborted();
                    const chunk = Buffer.allocUnsafe(Math.min(READ_BYTES, left));
                    const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
                    if (bytesRead === 0) throw new Error(`${relative} got shorter while it was copied`);
                    const read = chunk.subarray(0, bytesRead);
                    hash.update(read);
                    left -= bytesRead;
                    done += bytesRead;
                    onProgress?.(done);
                    yield read;
                }
                yield padding(stat.size);
                packed.set(relative, { path: relative, size: stat.size, mtime: stat.mtimeMs, ctime: stat.ctimeMs, mode: stat.mode & 0o777, sha256: hash.digest("hex"), section });
            } finally {
                await handle.close().finally(release);
            }
        }
        // the two empty blocks that end a tar
        yield Buffer.alloc(TAR_BLOCK * 2);
    }
    const sections: number[] = [];
    async function* gzipped(): AsyncGenerator<Buffer> {
        const source = members();
        let written = 0;
        let more = true;
        try {
            while (more) {
                sections.push(written);
                const gzip = zlib.createGzip();
                const fed = pipeline(async function* () {
                    for (let next = await source.next(); ; next = await source.next()) {
                        if (next.done) more = false;
                        if (next.done || next.value === NEXT_SECTION) return;
                        yield next.value;
                    }
                }, gzip);
                // quiet: reading it fails with the same
                fed.catch(() => undefined);
                for await (const chunk of gzip as AsyncIterable<Buffer>) {
                    written += chunk.length;
                    yield chunk;
                }
                await fed;
            }
        } finally {
            await source.return(undefined);
        }
    }
    try {
        await pipeline(gzipped, fs.createWriteStream(outFile, { flags: "wx", mode: 0o600 }));
    } finally {
        await closed;
    }
    return { files: packed, sections };
}

/** a part of an archive, as its backup's list names it */
export interface ArchivePart {
    size: number;
    sha256: string;
}

/** A file cut into slices of at most partBytes, each with its sha256. */
export async function cut(file: string, partBytes: number): Promise<Array<FileSlice & ArchivePart>> {
    const { size } = await fs.promises.stat(file);
    const parts: Array<FileSlice & ArchivePart> = [];
    for (let start = 0; start < size; start += partBytes) {
        const length = Math.min(partBytes, size - start);
        const hash = crypto.createHash("sha256");
        await pipeline(fs.createReadStream(file, { start, end: start + length - 1 }), hash);
        parts.push({ path: file, start, size: length, sha256: hash.digest("hex") });
    }
    return parts;
}

// ─── Reading one ───────────────────────────────────────────────────────

/**
 * Writes the wanted files of an archive, given its bytes in order or those
 * of whole sections of it, under filesDir. Each has to be what its list says it is; what else the archive
 * holds is passed over. A name that is already there (two that differ only
 * in case, on a disk that can't tell them apart) fails.
 */
export async function unpack(bytesOf: readonly FileSlice[], wanted: readonly ListedFile[], filesDir: string): Promise<void> {
    const left = new Map(wanted.map((file) => [`${FILES}/${file.path}`, file]));
    const open = new Set<tar.ReadEntry>();
    const writes: Promise<void>[] = [];
    let failed: unknown;
    const parser = new tar.Parser({
        onwarn: (code, message) => { failed ??= new Error(`The backup's archive is damaged: ${code}: ${message}`); },
        onReadEntry: (entry) => {
            const file = left.get(String(entry.path));
            if (!file || entry.type !== "File" || entry.size !== file.size || failed !== undefined) {
                entry.resume();
                return;
            }
            left.delete(String(entry.path));
            open.add(entry);
            writes.push(
                write(entry, file, filesDir)
                    .catch((err) => {
                        failed ??= err;
                        // the rest of the archive still passes through the parser
                        entry.resume();
                    })
                    .finally(() => open.delete(entry)),
            );
        },
    });
    async function* bytes(): AsyncGenerator<Buffer> {
        for (const { path: file, start, size } of bytesOf) if (size > 0) yield* fs.createReadStream(file, { start, end: start + size - 1 });
    }
    try {
        await pipeline(Readable.from(bytes()), zlib.createGunzip(), async (source: AsyncIterable<Buffer>) => {
            for await (const chunk of source) {
                if (!parser.write(chunk)) await new Promise<void>((resolve) => parser.once("drain", () => resolve()));
            }
            // the two empty blocks that end a tar: sections before the last come without
            // them, and the parser holds back its last bytes until a block follows
            parser.write(Buffer.alloc(TAR_BLOCK * 2));
            parser.end();
        });
    } catch (err) {
        failed ??= err;
        // an entry cut off never ends by itself, and its file stays open
        for (const entry of open) entry.destroy(new Error("The backup's archive ended early"));
    }
    await Promise.all(writes);
    if (failed !== undefined) throw failed;
    const [missing] = left.values();
    if (missing) throw new Error(`The backup's archive doesn't hold ${missing.path} as its list has it`);
}

async function write(entry: tar.ReadEntry, file: ListedFile, filesDir: string): Promise<void> {
    const to = under(filesDir, file.path);
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    const hash = crypto.createHash("sha256");
    await pipeline(
        async function* () {
            for await (const chunk of entry) {
                hash.update(chunk as Buffer);
                yield chunk as Buffer;
            }
        },
        fs.createWriteStream(to, { flags: "wx", mode: 0o600 }),
    );
    if (hash.digest("hex") !== file.sha256) throw new Error(`The backup's copy of ${file.path} is damaged`);
    await fs.promises.chmod(to, file.mode);
    await fs.promises.utimes(to, new Date(file.mtime), new Date(file.mtime));
}

/** true for a member an archive from before v0.5 may hold: data.json, or files/ and what is under it */
export function isBackupMember(member: string): boolean {
    const normalized = member.replace(/\\/g, "/").replace(/\/+$/, "");
    return normalized === DATA || normalized === FILES || normalized.startsWith(`${FILES}/`);
}

/**
 * Extracts an archive from before v0.5 into stagingDir after refusing (at the
 * first offending member) any member that is not data.json or under files/,
 * any link, and anything over the tar budget. Resolves with the staged files
 * dir (created empty when the backup had none) and the panel's JSON.
 */
export async function extractOldArchive(archive: string, stagingDir: string): Promise<{ filesDir: string; data: unknown }> {
    await scanTarMembers(archive, stagingDir, 0, ({ path: member, type }) =>
        (type !== "File" && type !== "Directory") || !isBackupMember(member) ? `The backup holds entries that are not a panel's backup: ${type} ${member}` : null,
    );
    await tar.x({ file: archive, cwd: stagingDir, maxDepth: TAR_BUDGET.maxDepth, filter: makeSafeTarFilter(stagingDir) });
    const filesDir = path.join(stagingDir, FILES);
    fs.mkdirSync(filesDir, { recursive: true });
    const dataFile = path.join(stagingDir, DATA);
    const stat = fs.statSync(dataFile, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new Error("The backup has no data.json; it was not made by this Paperboard");
    if (stat.size > BACKUP_DATA_MAX_BYTES) throw new LimitError("The backup's data is larger than a panel may hand over");
    return { filesDir, data: JSON.parse(fs.readFileSync(dataFile, "utf8")) };
}
