// The drive itself: a folder on this computer, and everything done to what
// is in it. Every path that comes in is relative to the drive's top and is
// checked here before it touches the disk: no "..", no absolute paths, no
// odd names, and nothing that resolves outside the drive through a link.
//
// A drive is one folder that must be there: Drive's own folder in the
// panel's data, a folder linked from this computer, or a plugged-in disk.
//
// Uploads arrive in pieces and land under their name only once whole, beside
// any file already called that ("photo 2.jpg"), so a half-sent file is never
// in the drive. They wait as hidden parts in the folder they go to (on the
// same disk, so landing is a rename); a list never shows them, and clears
// the ones a stop left behind once nothing has written to them for a while.
// What is copied or moved in is built the same way, in a hidden folder there.
// What is deleted waits in the place's trash (trash.ts), hidden as well.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { baseOf, CHUNK_BYTES, joinPath, outermost, parentOf, type DriveEntry, type DrivePart } from "./contract";
import { CannotTrash, eachInTurn, Trash, TRASH_NAME } from "./trash";

/** A name's most bytes, as most filesystems allow. */
export const NAME_BYTES = 255;
/**
 * An upload nothing is sent to for this long is dropped: one whose page went
 * while another of Drive's pages stays open. A piece takes less than this on
 * a slow connection. With no page left, uploads end at once (endUploads).
 */
export const UPLOAD_IDLE_MS = 10 * 60_000;
const PAPERBOARD_DATA = "Paperboard's data folder can't be opened or changed in Drive.";
/** The most uploads under way at once. */
export const UPLOADS_AT_ONCE = 32;
/** The most text a block reads from a file. */
export const TEXT_READ_BYTES = 4 * 1024 * 1024;
/** What an upload's part in the folder it goes to is called before its id. */
export const PART_PREFIX = ".paperboard-upload-";
const PART_SUFFIX = ".part";
/** what was replaced waits under this in the hidden folder, until what replaced it has landed */
const REPLACED = "replaced";
/** an upload's id, in random bytes: its part is named by them in hex */
const PART_ID_BYTES = 12;

interface Upload {
    folder: string;
    name: string;
    size: number;
    written: number;
    part: string;
    /** realpath of the part file, tracked across Drive instances while live */
    at: string;
    handle: fs.promises.FileHandle;
    idle: ReturnType<typeof setTimeout>;
    /** one piece at a time: a piece that came early waits for the one before */
    busy: Promise<void>;
}

// the hidden folders and upload parts being built now, by where they are:
// two places can show one folder, and neither sweeps the other's
const building = new Set<string>();
const uploading = new Set<string>();

/** A hidden folder that what's coming into a folder is built in, until each lands under its name. */
export interface Arrival {
    /** where to build it: a thing called `name` is built at `<dir>/<name>` */
    readonly dir: string;
    /** gives what was built at `from` its name in the folder; the entry it is there */
    land(from: string, name: string, exists: "both" | "replace"): Promise<string>;
    /** removes the folder, with what was replaced and what never landed */
    end(): Promise<void>;
}

/** Why a name can't be used, or null when it can. */
export function nameProblem(name: unknown): string | null {
    if (typeof name !== "string" || name.trim() === "") return "A name can't be empty.";
    if (name === "." || name === "..") return `“${name}” can't be a name.`;
    if (name.includes("/") || name.includes("\\")) return "A name can't have “/” or “\\” in it.";
    if (name.includes("\0")) return "A name can't have a null character in it.";
    if (/[\x00-\x1f\x7f]/.test(name)) return "A name can't have control characters in it.";
    if (name === TRASH_NAME) return `“${name}” can't be a name: it's what Drive calls its trash.`;
    if (Buffer.byteLength(name, "utf8") > NAME_BYTES) return `A name can be at most ${NAME_BYTES} bytes long.`;
    return null;
}

function checkName(name: unknown): string {
    const problem = nameProblem(name);
    if (problem) throw new Error(problem);
    return name as string;
}

/** A path's parts, checked; [] for the drive's top (""). */
export function pathParts(rel: unknown): string[] {
    if (typeof rel !== "string") throw new Error("A path is text.");
    if (rel === "") return [];
    if (rel.includes("\0")) throw new Error("A path can't have a null character in it.");
    if (rel.startsWith("/") || rel.startsWith("\\") || /^[a-zA-Z]:/.test(rel)) throw new Error(`“${rel}” isn't a path in the drive.`);
    const parts = rel.split("/");
    for (const part of parts) {
        if (part === "" || part === "." || part === "..") throw new Error(`“${rel}” isn't a path in the drive.`);
        const problem = nameProblem(part);
        if (problem) throw new Error(`“${rel}” isn't a path in the drive: ${problem}`);
    }
    return parts;
}

/** There's no such file or folder in the drive. */
class NotThere extends Error {}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";
/** A file or folder this can't reach: not allowed in, or a link that loops. */
const isUnreachable = (err: unknown) => ["EACCES", "EPERM", "ELOOP"].includes((err as NodeJS.ErrnoException)?.code ?? "");

/** Whether `inner` is `outer` or in it; `outer` may end in a separator, as "/" and "E:\\" do. */
export const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);

/** "photo.jpg", then "photo 2.jpg", "photo 3.jpg"; a folder or a dotfile counts on its whole name. */
export function numberedName(name: string, n: number): string {
    if (n < 2) return name;
    const dot = name.lastIndexOf(".");
    return dot > 0 ? `${name.slice(0, dot)} ${n}${name.slice(dot)}` : `${name} ${n}`;
}

/** A size as PaperUI's formatBytes says it, which a service can't load. */
export function sizeText(bytes: number): string {
    if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes / 1024;
    while (units.length > 1 && Math.round(value) >= 1024) {
        units.shift();
        value /= 1024;
    }
    return `${value < 10 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value)} ${units[0]}`;
}

/** Refuses what wouldn't fit on the disk `dir` is on, before any of it is written. */
export async function needRoom(dir: string, bytes: number): Promise<void> {
    const space = await fs.promises.statfs(dir);
    const room = space.bavail * space.bsize;
    if (bytes > room) throw new Error(`There isn't room: it needs ${sizeText(bytes)}, and the disk has ${sizeText(room)} free.`);
}

/** A piece of a file of this computer, up to CHUNK_BYTES from `offset`. */
export async function readPiece(full: string, offset: unknown): Promise<{ data: Buffer; size: number; modified: number }> {
    const st = await fs.promises.stat(full);
    if (!st.isFile()) throw new Error(`“${path.basename(full)}” isn't a file.`);
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > st.size) throw new Error("That's not a place in the file.");
    const handle = await fs.promises.open(full, "r");
    try {
        const data = Buffer.alloc(Math.min(CHUNK_BYTES, st.size - offset));
        const { bytesRead } = await handle.read(data, 0, data.length, offset);
        return { data: data.subarray(0, bytesRead), size: st.size, modified: st.mtimeMs };
    } finally {
        await handle.close();
    }
}

/** How much a disk holds, in bytes. */
export interface Space {
    free: number;
    total: number;
    /** what stands for the disk itself */
    volume: string;
}

// only the shape uploadBegin makes: a file of someone's own that merely starts the same way is theirs, never swept
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PART_NAME = new RegExp(`^${escape(PART_PREFIX)}[0-9a-f]{${PART_ID_BYTES * 2}}${escape(PART_SUFFIX)}$`);
const isPart = (name: string) => PART_NAME.test(name);
/** Something of Drive's own, which no one put there. */
const isHidden = (name: string) => isPart(name) || name === TRASH_NAME;

/** Why an upload's file couldn't be written, for people: never the system's code or the hidden part's name. The page says which file. */
function uploadError(err: unknown): unknown {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EACCES" || code === "EPERM") return new Error("Paperboard isn't allowed to save files in this folder.", { cause: err });
    if (code === "EROFS") return new Error("This folder can only be read.", { cause: err });
    if (code === "ENOSPC" || code === "EDQUOT") return new Error("There isn't enough free space left on this disk.", { cause: err });
    if (err instanceof Error && err.message.includes(PART_PREFIX)) return new Error("The file couldn't be written in this folder.", { cause: err });
    return err;
}

export class Drive {
    private uploads = new Map<string, Upload>();
    private realRoot = "";
    // Paperboard's data folder when it is in the drive (a linked home folder), by its real path
    private realPaperboard: string | null = null;
    readonly trash: Trash;

    /** `paperboardDir` is Paperboard's data folder, wherever it is: in the drive, it is shown and kept out of everything. */
    constructor(
        readonly root: string,
        onTrash?: () => void,
        private readonly paperboardDir?: string,
    ) {
        this.trash = new Trash(root, onTrash);
    }

    /** Opens the root, which must be a folder that's there. */
    async open(): Promise<void> {
        const st = await fs.promises.stat(this.root).catch((err: unknown) => {
            if (isMissing(err)) throw new Error(`“${this.root}” isn't there.`);
            throw err;
        });
        if (!st.isDirectory()) throw new Error(`“${this.root}” isn't a folder.`);
        this.realRoot = await fs.promises.realpath(this.root);
        const data = this.paperboardDir === undefined ? null : await fs.promises.realpath(this.paperboardDir).catch((err: unknown) => {
            // one that isn't there has nothing to keep out
            if (isMissing(err)) return null;
            throw err;
        });
        // the drive in Paperboard's data folder (Drive's own) is the data folder's to show
        this.realPaperboard = data !== null && data !== this.realRoot && within(data, this.realRoot) ? data : null;
    }

    /** Ends every upload under way, removing what they wrote. */
    async endUploads(): Promise<void> {
        await Promise.all([...this.uploads.keys()].map((id) => this.drop(id)));
    }

    async close(): Promise<void> {
        await this.endUploads();
    }

    /**
     * Whether a folder on disk is this computer's Paperboard data folder, where
     * it is now: a copy of one (an old home folder's backup) is a folder like any other.
     */
    private async isPaperboard(full: string): Promise<boolean> {
        if (this.realPaperboard === null) return false;
        const real = await fs.promises.realpath(full).catch((err: unknown) => {
            if (isMissing(err) || isUnreachable(err)) return null;
            throw err;
        });
        return real === this.realPaperboard;
    }

    // ---------------------------------------------------------------- paths

    private inside(real: string): boolean {
        return within(real, this.realRoot);
    }

    /** Where a path in the drive is on disk, once it's checked: it must exist, and be in the drive through any links. */
    private async existing(rel: unknown): Promise<string> {
        if (!this.realRoot) throw new Error("The drive isn't open yet.");
        const parts = pathParts(rel);
        const full = path.join(this.root, ...parts);
        let real: string;
        try {
            real = await fs.promises.realpath(full);
        } catch (err) {
            // a file where a folder was has nothing in it either
            if (isMissing(err) || (err as NodeJS.ErrnoException)?.code === "ENOTDIR") throw new NotThere(`“${rel === "" ? "Drive" : rel}” isn't in the drive.`);
            throw err;
        }
        if (!this.inside(real)) throw new Error(`“${rel}” leads outside the drive.`);
        if (this.realPaperboard !== null && within(real, this.realPaperboard)) throw new Error(PAPERBOARD_DATA);
        return full;
    }

    /** A folder in the drive, checked. */
    private async folder(rel: unknown): Promise<string> {
        const full = await this.existing(rel);
        if (!(await fs.promises.stat(full)).isDirectory()) throw new NotThere(`“${rel}” isn't a folder.`);
        return full;
    }

    /** A file or folder that may be changed: in the drive, and not the drive itself. */
    private async item(rel: unknown): Promise<{ rel: string; full: string }> {
        if (rel === "") throw new Error("That's the whole drive.");
        const full = await this.existing(rel);
        return { rel: rel as string, full };
    }

    private async entry(rel: string, full: string): Promise<DriveEntry> {
        const st = await fs.promises.stat(full);
        if (st.isDirectory()) {
            // a folder this isn't allowed into (lost+found on a disk) shows, without how much it holds
            const count = await fs.promises.readdir(full).then(
                (names) => names.filter((name) => !isHidden(name)).length,
                (err: unknown) => {
                    if (isUnreachable(err)) return undefined;
                    throw err;
                },
            );
            return { name: baseOf(rel), path: rel, kind: "folder", size: 0, modified: st.mtimeMs, ...(count === undefined ? {} : { count }) };
        }
        return { name: baseOf(rel), path: rel, kind: "file", size: st.size, modified: st.mtimeMs };
    }

    /** Anything there, a broken link included: existsSync follows links, and a rename would replace one it called free. */
    private taken(folderFull: string, name: string): boolean {
        return fs.lstatSync(path.join(folderFull, name), { throwIfNoEntry: false }) !== undefined;
    }

    /** A name, or the first free one after it ("photo 2.jpg"). */
    private freeName(folderFull: string, wanted: string): string {
        let n = 1;
        while (this.taken(folderFull, numberedName(wanted, n))) n++;
        const name = numberedName(wanted, n);
        if (Buffer.byteLength(name, "utf8") > NAME_BYTES) throw new Error(`There's no free name for “${wanted}” here.`);
        return name;
    }

    // ---------------------------------------------------------------- reading

    async list(folder: unknown): Promise<DriveEntry[]> {
        const full = await this.folder(folder);
        const names = await fs.promises.readdir(full);
        const entries = await Promise.all(
            names.map(async (name): Promise<DriveEntry | null> => {
                if (isPart(name)) {
                    await this.sweepPart(full, name);
                    return null;
                }
                const rel = joinPath(folder as string, name);
                const child = path.join(full, name);
                if (await this.isPaperboard(child)) {
                    const st = await fs.promises.stat(child).catch((err: unknown) => {
                        // a link to nothing, or gone since the folder was read
                        if (isMissing(err) || isUnreachable(err)) return null;
                        throw err;
                    });
                    if (st?.isDirectory()) return { name, path: rel, kind: "folder", size: 0, modified: st.mtimeMs, paperboardData: true };
                }
                // a name no path can carry (one with a "\\" or a newline, made outside the drive) can't be opened or changed here
                if (nameProblem(name)) return null;
                try {
                    // only a link can lead out of the drive: anything else in a folder of it is in it. Resolving
                    // a folder that can't be opened fails on macOS, and that folder (lost+found) still shows
                    if ((await fs.promises.lstat(child)).isSymbolicLink()) {
                        // a link that leads out of the drive isn't part of it, so it isn't shown
                        if (!this.inside(await fs.promises.realpath(child))) return null;
                    }
                    return await this.entry(rel, child);
                } catch (err) {
                    // a link to nothing or round in a loop, a file deleted while listing, or one this
                    // isn't allowed to look at: nothing here can open it
                    if (isMissing(err) || isUnreachable(err)) return null;
                    throw err;
                }
            }),
        );
        return entries.filter((e): e is DriveEntry => e !== null);
    }

    /** What a folder holds; null when there's no such folder. */
    async listIfThere(folder: unknown): Promise<DriveEntry[] | null> {
        try {
            return await this.list(folder);
        } catch (err) {
            if (err instanceof NotThere) return null;
            throw err;
        }
    }

    /** The names in a folder that show, and which are folders, without looking at each; none when it can't be opened. A link isn't a folder here. */
    async names(folder: string): Promise<{ name: string; path: string; folder: boolean }[]> {
        try {
            const full = await this.folder(folder);
            const found = (await fs.promises.readdir(full, { withFileTypes: true })).filter(({ name }) => !isHidden(name) && nameProblem(name) === null);
            const kept = await Promise.all(found.map(async (one) => !(one.isDirectory() && (await this.isPaperboard(path.join(full, one.name))))));
            return found.filter((_, i) => kept[i]).map((one) => ({ name: one.name, path: joinPath(folder, one.name), folder: one.isDirectory() }));
        } catch (err) {
            if (isMissing(err) || isUnreachable(err)) return [];
            throw err;
        }
    }

    /** An upload's part that no upload here owns and nothing has written to for a while was left by a stop: it goes. */
    private async sweepPart(folder: string, name: string): Promise<void> {
        await this.removePart(folder, name, true);
    }

    /** Removes an orphaned upload part or arrival folder if nothing live owns it; restores any replaced files set aside inside it. */
    private async removePart(folder: string, name: string, checkIdle: boolean): Promise<void> {
        const part = path.join(folder, name);
        if ([...this.uploads.values()].some((u) => u.part === part)) return;
        const realFolder = await fs.promises.realpath(folder).catch((err: unknown) => {
            if (isMissing(err) || isUnreachable(err)) return null;
            throw err;
        });
        if (!realFolder) return;
        const realPart = path.join(realFolder, name);
        if (uploading.has(realPart) || building.has(realPart)) return;
        const st = await fs.promises.lstat(part).catch((err: unknown) => {
            if (isMissing(err) || isUnreachable(err)) return null;
            throw err;
        });
        if (!st || (checkIdle && Date.now() - st.mtimeMs <= UPLOAD_IDLE_MS)) return;
        // what a stop left replaced by nothing goes back under its name
        const aside = path.join(part, REPLACED);
        if (st.isDirectory() && fs.existsSync(aside)) {
            for (const n of fs.readdirSync(aside)) for (const was of fs.readdirSync(path.join(aside, n))) fs.renameSync(path.join(aside, n, was), path.join(folder, this.freeName(folder, was)));
        }
        await fs.promises.rm(part, { recursive: true, force: true });
    }

    /**
     * Sweeps orphaned `.paperboard-upload-*.part` files and arrival folders
     * left by an interrupted upload or previous crash. With `checkIdle`, only
     * parts nothing has written to for UPLOAD_IDLE_MS go: a folder another
     * computer also links (a NAS) may hold its upload in progress. Skips
     * symlinks, trash, and unreadable directories, and bounds traversal to
     * `maxDirs` directories so large linked drives never stall.
     */
    async sweepAbandoned({ checkIdle, maxDirs = 10_000 }: { checkIdle: boolean; maxDirs?: number }): Promise<void> {
        if (!this.realRoot) return;
        const queue: string[] = [this.root];
        let visited = 0;
        while (queue.length > 0 && visited < maxDirs) {
            const dir = queue.shift()!;
            visited++;
            let entries: fs.Dirent[];
            try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch (err) {
                if (isMissing(err) || isUnreachable(err)) continue;
                throw err;
            }
            for (const entry of entries) {
                if (isPart(entry.name)) {
                    await this.removePart(dir, entry.name, checkIdle).catch((err) =>
                        // quiet: startup sweep is best-effort; a part still locked goes on a later list
                        console.error(`[drive] an abandoned upload part couldn't be removed:`, err),
                    );
                    continue;
                }
                if (entry.name === TRASH_NAME || !entry.isDirectory() || entry.isSymbolicLink()) continue;
                const child = path.join(dir, entry.name);
                if (await this.isPaperboard(child)) continue;
                if (visited + queue.length < maxDirs) queue.push(child);
            }
        }
    }

    async stat(rel: unknown): Promise<DriveEntry> {
        const { full } = await this.item(rel);
        return this.entry(rel as string, full);
    }

    /** A piece of a file, up to CHUNK_BYTES from `offset`. */
    async read(rel: unknown, offset: unknown): Promise<{ data: Buffer; size: number; modified: number }> {
        const { full } = await this.item(rel);
        return readPiece(full, offset);
    }

    /** A file's text, for a block: UTF-8, and at most TEXT_READ_BYTES. */
    async readText(rel: unknown): Promise<string> {
        const { full } = await this.item(rel);
        const st = await fs.promises.stat(full);
        if (!st.isFile()) throw new Error(`“${rel}” isn't a file.`);
        if (st.size > TEXT_READ_BYTES) throw new Error(`“${rel}” is over ${TEXT_READ_BYTES / 1024 / 1024} MB, more text than a block reads.`);
        const data = await fs.promises.readFile(full);
        if (data.includes(0) || !Buffer.from(data.toString("utf8"), "utf8").equals(data)) throw new Error(`“${rel}” isn't a text file.`);
        return data.toString("utf8");
    }

    /** Where a file or folder in the drive is on this computer, checked. */
    async locate(rel: unknown): Promise<string> {
        return (await this.item(rel)).full;
    }

    private async partOf(full: string, st: fs.Stats): Promise<DrivePart | null> {
        const name = path.basename(full);
        if (st.isSymbolicLink()) return { name, kind: "link", size: 0, modified: st.mtimeMs, to: await fs.promises.readlink(full) };
        if (st.isDirectory()) return { name, kind: "folder", size: 0, modified: st.mtimeMs };
        // a socket or a device isn't something to copy
        return st.isFile() ? { name, kind: "file", size: st.size, modified: st.mtimeMs } : null;
    }

    /** One thing in the drive: what it leads to, for a link. */
    async part(rel: unknown): Promise<DrivePart> {
        const { full } = await this.item(rel);
        const part = await this.partOf(full, await fs.promises.stat(full));
        if (!part) throw new Error(`“${rel}” isn't a file or a folder.`);
        return part;
    }

    /** What a folder holds, as it is: a link is a link. */
    async parts(folder: unknown): Promise<DrivePart[]> {
        const full = await this.folder(folder);
        const names = (await fs.promises.readdir(full)).filter((name) => !isHidden(name));
        const parts = await Promise.all(
            names.map(async (name) => {
                const child = path.join(full, name);
                const st = await fs.promises.lstat(child);
                const part = await this.partOf(child, st);
                // what copies, moves or zips a folder leaves it behind, or refuses (transfers.ts)
                return part && st.isDirectory() && (await this.isPaperboard(child)) ? { ...part, paperboardData: true } : part;
            }),
        );
        return parts.filter((part): part is DrivePart => part !== null);
    }

    // ---------------------------------------------------------------- changing

    /** Which of these names are taken in a folder. */
    async takenIn(folder: unknown, names: readonly string[]): Promise<string[]> {
        const full = await this.folder(folder);
        return names.filter((name) => this.taken(full, name));
    }

    /** Readies a folder for what's coming into it. */
    async receive(folder: unknown): Promise<Arrival> {
        const into = await this.folder(folder);
        const name = `${PART_PREFIX}${randomBytes(PART_ID_BYTES).toString("hex")}${PART_SUFFIX}`;
        const dir = path.join(into, name);
        const at = path.join(await fs.promises.realpath(into), name);
        building.add(at);
        try {
            await fs.promises.mkdir(dir);
        } catch (err) {
            building.delete(at);
            throw err;
        }
        let replaced = 0;
        // what came in with this arrival is never replaced by the rest of it
        const landed = new Set<string>();
        return {
            dir,
            land: async (from, wanted, exists) => {
                checkName(wanted);
                let target = path.join(into, wanted);
                let aside: string | null = null;
                const replaces = () => exists === "replace" && !landed.has(wanted.toLowerCase()) && this.taken(into, wanted);
                // what is replaced goes to the trash
                if (replaces()) await this.holdsNothingHidden(target);
                // from here to the rename nothing awaits: the name that was free still is
                if (replaces()) {
                    // only a folder can hold what comes in; a link, to something or nothing, is replaced itself
                    if (fs.lstatSync(target).isDirectory() && within(fs.realpathSync(path.dirname(from)), fs.realpathSync(target))) throw new Error(`“${wanted}” is in the folder it would replace.`);
                    aside = path.join(dir, REPLACED, String(++replaced), wanted);
                    fs.mkdirSync(path.dirname(aside), { recursive: true });
                    fs.renameSync(target, aside);
                } else {
                    target = path.join(into, this.freeName(into, wanted));
                }
                try {
                    fs.renameSync(from, target);
                } catch (err) {
                    if (aside) fs.renameSync(aside, target);
                    throw err;
                }
                landed.add(path.basename(target).toLowerCase());
                if (aside) this.discard(joinPath(folder as string, wanted), aside, into);
                return joinPath(folder as string, path.basename(target));
            },
            end: async () => {
                try {
                    await fs.promises.rm(dir, { recursive: true, force: true });
                } finally {
                    building.delete(at);
                }
            },
        };
    }

    async createFolder(folder: unknown, name: unknown): Promise<DriveEntry> {
        const parent = await this.folder(folder);
        const clean = checkName(name);
        if (this.taken(parent, clean)) throw new Error(`There's already something called “${clean}” here.`);
        const full = path.join(parent, clean);
        await fs.promises.mkdir(full);
        return this.entry(joinPath(folder as string, clean), full);
    }

    async rename(rel: unknown, name: unknown): Promise<DriveEntry> {
        const { full } = await this.item(rel);
        const clean = checkName(name);
        if (clean === baseOf(rel as string)) return this.entry(rel as string, full);
        await this.leavesDataWhereItIs(full);
        const target = path.join(path.dirname(full), clean);
        // a disk that ignores case finds the new name already there when only
        // the case changes; that is allowed only when it is the same file
        const there = fs.lstatSync(target, { throwIfNoEntry: false });
        if (there) {
            const self = fs.lstatSync(full);
            if (there.dev !== self.dev || there.ino !== self.ino) throw new Error(`There's already something called “${clean}” here.`);
        }
        fs.renameSync(full, target);
        return this.entry(joinPath(parentOf(rel as string), clean), target);
    }

    /** Moves each into `folder`; a folder can't go into itself, and a name already there is refused before anything moves. */
    async move(paths: unknown, folder: unknown): Promise<DriveEntry[]> {
        if (!Array.isArray(paths) || paths.length === 0) throw new Error("Nothing to move.");
        const into = await this.folder(folder);
        const items = await Promise.all(paths.map((p) => this.item(p)));
        for (const item of items) await this.leavesDataWhereItIs(item.full);
        // from here to the last rename nothing awaits, so no other call can
        // put a file at a name these checks found free
        const names = new Set<string>();
        for (const item of items) {
            const name = baseOf(item.rel);
            if (folder === item.rel || (folder as string).startsWith(`${item.rel}/`)) throw new Error(`“${name}” can't go inside itself.`);
            if (parentOf(item.rel) === folder) throw new Error(`“${name}” is already there.`);
            if (names.has(name) || this.taken(into, name)) throw new Error(`There's already something called “${name}” there.`);
            names.add(name);
        }
        const targets: { rel: string; full: string; target: string }[] = [];
        try {
            for (const item of items) {
                const name = baseOf(item.rel);
                // a disk that ignores case takes two names that differ only by it as one
                if (this.taken(into, name)) throw new Error(`There's already something called “${name}” there.`);
                const target = path.join(into, name);
                fs.renameSync(item.full, target);
                targets.push({ rel: joinPath(folder as string, name), full: item.full, target });
            }
        } catch (err) {
            for (const moved of targets.reverse()) fs.renameSync(moved.target, moved.full);
            throw err;
        }
        return Promise.all(targets.map((t) => this.entry(t.rel, t.target)));
    }

    /** Puts each in the trash; their ids there, in order. All of them go, or none. */
    async toTrash(paths: unknown): Promise<string[]> {
        if (!Array.isArray(paths) || paths.length === 0) throw new Error("Nothing to delete.");
        const items = await Promise.all(outermost(paths).map((p) => this.item(p)));
        for (const { full } of items) {
            await this.leavesDataWhereItIs(full);
            await this.holdsNothingHidden(full);
        }
        const gone: { id: string; full: string }[] = [];
        try {
            for (const { rel, full } of items) gone.push({ id: this.trash.put(rel, full), full });
        } catch (err) {
            for (const { id, full } of gone.reverse()) this.trash.undo(id, full);
            throw err;
        }
        return gone.map(({ id }) => id);
    }

    /** What was replaced goes to the trash, or stays beside what replaced it when it can't: nothing is lost to a replace. */
    private discard(rel: string, full: string, into: string): void {
        try {
            this.trash.put(rel, full);
        } catch (err) {
            // quiet: it's there to see, with a number after its name
            console.warn(`[drive] what was replaced couldn't go to the trash, so it stays:`, err);
            fs.renameSync(full, path.join(into, this.freeName(into, path.basename(full))));
        }
    }

    /** Puts items of the trash back where they were, making the folders again and never replacing anything; where each is now. A failure after some were put back is a PartlyDone with where those are. */
    async putBack(ids: unknown): Promise<string[]> {
        if (!Array.isArray(ids) || ids.length === 0) throw new Error("Nothing to put back.");
        return eachInTurn(ids as string[], async (id) => {
            const item = this.trash.find(id);
            const folder = await this.makeFolders(parentOf(pathParts(item.path).join("/")));
            const into = await this.folder(folder);
            const name = this.freeName(into, item.name);
            // another call may have put it back meanwhile
            this.trash.find(id);
            fs.renameSync(item.full, path.join(into, name));
            this.trash.forget(id);
            return joinPath(folder, name);
        });
    }

    /** Makes folders that came in from elsewhere, each after the one it is in. The ones at the top take free names; where each is now. */
    async makeTree(folder: unknown, paths: unknown): Promise<string[]> {
        const into = await this.folder(folder);
        if (!Array.isArray(paths)) throw new Error("The folders to make are paths.");
        const tops = new Map<string, string>();
        const made: string[] = [];
        for (const rel of paths) {
            const [top, ...rest] = pathParts(rel);
            if (top === undefined) throw new Error("A folder needs a name.");
            let name = tops.get(top);
            if (name === undefined) {
                name = this.freeName(into, top);
                fs.mkdirSync(path.join(into, name));
                tops.set(top, name);
            }
            made.push(await this.makeFolders([...pathParts(folder), name, ...rest].join("/")));
        }
        return made;
    }

    /** Makes a folder and the ones it's in, when they aren't there. */
    async makeFolders(rel: string): Promise<string> {
        let folder = "";
        for (const part of pathParts(rel)) {
            const parent = await this.folder(folder);
            folder = joinPath(folder, part);
            if (!this.taken(parent, part)) await fs.promises.mkdir(path.join(parent, part));
        }
        return folder;
    }

    /** Deletes each for good; a folder goes with all it holds, a link goes as a link. */
    async delete(paths: unknown): Promise<void> {
        if (!Array.isArray(paths) || paths.length === 0) throw new Error("Nothing to delete.");
        const items = await Promise.all(paths.map((p) => this.item(p)));
        for (const item of items) {
            await this.leavesDataWhereItIs(item.full);
            await this.holdsNothingHidden(item.full);
        }
        for (const item of items) await fs.promises.rm(item.full, { recursive: true, force: true });
    }

    /**
     * Refuses to move, rename, trash or delete what holds Paperboard's data
     * folder (a linked home folder's Documents, where Settings put it, say):
     * Paperboard would lose its data.
     */
    private async leavesDataWhereItIs(full: string): Promise<void> {
        if (this.realPaperboard === null || !(await fs.promises.lstat(full)).isDirectory()) return;
        if (within(this.realPaperboard, await fs.promises.realpath(full))) throw new Error(`“${path.basename(full)}” holds Paperboard's data folder.`);
    }

    /** Refuses to move, by name, what holds Paperboard's data folder. */
    async movable(rel: unknown): Promise<void> {
        await this.leavesDataWhereItIs((await this.item(rel)).full);
    }

    /** A folder can hold another place's trash, or something on its way into it: neither shows, so neither goes with it, for good or to the trash. */
    private async holdsNothingHidden(full: string): Promise<void> {
        if (!(await fs.promises.lstat(full)).isDirectory()) return;
        let real: string;
        let entries: fs.Dirent[];
        try {
            real = await fs.promises.realpath(full);
            entries = await fs.promises.readdir(full, { withFileTypes: true });
        } catch (err) {
            // Drive can't put anything in a folder it can't open
            if (isUnreachable(err)) return;
            throw err;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (entry.name === TRASH_NAME) throw new Error(`“${path.basename(full)}” has a trash of its own. Empty it first.`);
            if (building.has(path.join(real, entry.name))) throw new Error(`Something is still on its way into “${path.basename(full)}”.`);
            await this.holdsNothingHidden(path.join(full, entry.name));
        }
    }

    /** Where a file of the drive is on this computer, for a block to hand it on. */
    async fileAt(rel: unknown): Promise<string> {
        const { full } = await this.item(rel);
        if (!(await fs.promises.stat(full)).isFile()) throw new Error(`“${rel}” isn't a file.`);
        return full;
    }

    /** Where a file written to `rel` goes, its folders made: never a folder, or out of the drive. */
    private async writable(rel: unknown): Promise<{ parent: string; full: string }> {
        const parts = pathParts(rel);
        if (parts.length === 0) throw new Error("A file needs a name.");
        const parent = await this.folder(await this.makeFolders(parts.slice(0, -1).join("/")));
        const full = path.join(parent, parts.at(-1)!);
        if (this.taken(parent, parts.at(-1)!)) {
            const real = await fs.promises.realpath(full);
            if (!this.inside(real)) throw new Error(`“${rel}” leads outside the drive.`);
            if ((await fs.promises.stat(full)).isDirectory()) throw new Error(`“${rel}” is a folder.`);
        }
        return { parent, full };
    }

    /** Writes text or bytes to a file, replacing what it held, and makes the folders on its path. */
    async writeFile(rel: unknown, data: unknown): Promise<DriveEntry> {
        if (typeof data !== "string" && !(data instanceof Uint8Array)) throw new Error("What a file holds is text or bytes.");
        const { full } = await this.writable(rel);
        await writeFileAtomic(full, data);
        return this.entry(rel as string, full);
    }

    /**
     * Writes a file from bytes as they come, once it's clear where they go
     * (`open` starts them), which must be `size` of them,
     * replacing what it held only once all of them landed, and makes the
     * folders on its path. Until then it's a hidden part, as an upload is.
     */
    async writeStream(rel: unknown, open: () => Promise<ReadableStream<Uint8Array>>, size: number): Promise<DriveEntry> {
        const { parent, full } = await this.writable(rel);
        await needRoom(parent, size);
        const name = `${PART_PREFIX}${randomBytes(PART_ID_BYTES).toString("hex")}${PART_SUFFIX}`;
        const part = path.join(parent, name);
        const at = path.join(await fs.promises.realpath(parent), name);
        uploading.add(at);
        try {
            await pipeline(Readable.fromWeb((await open()) as unknown as NodeReadableStream<Uint8Array>), fs.createWriteStream(part, { flags: "wx" }));
            const written = (await fs.promises.stat(part)).size;
            if (written !== size) throw new Error(`“${rel}” got ${sizeText(written)} of its ${sizeText(size)}.`);
            await fs.promises.rename(part, full);
            return await this.entry(rel as string, full);
        } catch (err) {
            await fs.promises.rm(part, { force: true });
            throw uploadError(err);
        } finally {
            uploading.delete(at);
        }
    }

    // ---------------------------------------------------------------- uploads

    async uploadBegin(folder: unknown, name: unknown, size: unknown): Promise<{ id: string }> {
        const clean = checkName(name);
        if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new Error("That's not a file's size.");
        if (this.uploads.size >= UPLOADS_AT_ONCE) throw new Error("That's a lot of files at once: wait for these to finish.");
        const into = await this.folder(folder);
        await needRoom(into, size);
        const id = randomBytes(PART_ID_BYTES).toString("hex");
        const namePart = `${PART_PREFIX}${id}${PART_SUFFIX}`;
        const part = path.join(into, namePart);
        const at = path.join(await fs.promises.realpath(into), namePart);
        uploading.add(at);
        let handle: fs.promises.FileHandle;
        try {
            handle = await fs.promises.open(part, "wx");
        } catch (err) {
            uploading.delete(at);
            throw uploadError(err);
        }
        this.uploads.set(id, { folder: folder as string, name: clean, size, written: 0, part, at, handle, idle: this.idleTimer(id), busy: Promise.resolve() });
        return { id };
    }

    /** The next piece, at the offset the upload has reached. */
    async uploadPut(id: unknown, offset: unknown, data: Buffer): Promise<void> {
        const upload = this.upload(id);
        const write = upload.busy.then(async () => {
            if (this.uploads.get(id as string) !== upload) throw new Error("That upload was canceled.");
            if (offset !== upload.written) throw new Error(`Expected the piece at ${upload.written}, got one at ${String(offset)}.`);
            if (data.length === 0 || data.length > CHUNK_BYTES) throw new Error(`A piece is 1 to ${CHUNK_BYTES} bytes.`);
            if (upload.written + data.length > upload.size) throw new Error("That's more than the file's size.");
            // a write can stop short, as on a disk about to be full
            try {
                for (let at = 0; at < data.length; ) {
                    at += (await upload.handle.write(data, at, data.length - at, upload.written + at)).bytesWritten;
                }
            } catch (err) {
                throw uploadError(err);
            }
            upload.written += data.length;
            clearTimeout(upload.idle);
            upload.idle = this.idleTimer(id as string);
        });
        // the next piece waits for this one, whether it worked or not
        upload.busy = write.then(
            () => undefined,
            () => undefined,
        );
        await write;
    }

    /** The upload is whole: it lands in its folder under its name, or the first free one after it. */
    async uploadFinish(id: unknown): Promise<DriveEntry> {
        const upload = this.upload(id);
        await upload.busy;
        // canceled, or finished by another call, meanwhile
        if (this.upload(id) !== upload) throw new Error("That upload isn't under way.");
        if (upload.written !== upload.size) throw new Error(`“${upload.name}” has ${upload.written} of its ${upload.size} bytes.`);
        this.uploads.delete(id as string);
        clearTimeout(upload.idle);
        try {
            await upload.handle.close();
            const into = await this.folder(upload.folder);
            // the name is picked and taken in one step, so two uploads of one name never land on each other
            const name = this.freeName(into, upload.name);
            const target = path.join(into, name);
            fs.renameSync(upload.part, target);
            return await this.entry(joinPath(upload.folder, name), target);
        } catch (err) {
            await fs.promises.rm(upload.part, { force: true });
            throw uploadError(err);
        } finally {
            uploading.delete(upload.at);
        }
    }

    async uploadCancel(id: unknown): Promise<void> {
        this.upload(id);
        await this.drop(id as string);
    }

    /** The uploads under way, for tests and for the service to say how many. */
    uploading(): number {
        return this.uploads.size;
    }

    private upload(id: unknown): Upload {
        const upload = typeof id === "string" ? this.uploads.get(id) : undefined;
        if (!upload) throw new Error("That upload isn't under way.");
        return upload;
    }

    private idleTimer(id: string) {
        const timer = setTimeout(() => {
            // quiet: no one waits on an upload left idle; a part this can't remove goes with a later list of its folder
            this.drop(id).catch((err) => console.error(`[drive] an idle upload's part couldn't be removed:`, err));
        }, UPLOAD_IDLE_MS);
        timer.unref?.();
        return timer;
    }

    private async drop(id: string): Promise<void> {
        const upload = this.uploads.get(id);
        if (!upload) return;
        this.uploads.delete(id);
        clearTimeout(upload.idle);
        try {
            // a write still going finishes into the part, which goes next
            await upload.busy;
            await upload.handle.close();
            await fs.promises.rm(upload.part, { force: true });
        } finally {
            uploading.delete(upload.at);
        }
    }
}
