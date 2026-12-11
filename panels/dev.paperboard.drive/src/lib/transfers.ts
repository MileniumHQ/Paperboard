// Files on their way into a place here, from any place of any computer: each
// transfer is built whole in a hidden folder where it's going, then lands,
// so a copy that fails or is stopped leaves nothing behind. A move on one
// disk is a rename, of a link too where it still leads to the same thing; any
// other is a copy, and its originals go once all of it has landed, unless
// they changed meanwhile.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { baseOf, joinPath, outermost, parentOf, type BackupRef, type DrivePart, type DriveTransfer, type Version } from "./contract";
import { needRoom, numberedName, within, type Arrival, type Drive } from "./drive";
import { ZipWriter } from "./zip";
import { t } from "../lang";

/** Byte counts reach the windows at most this often. */
const PROGRESS_MS = 250;
/** A transfer shows once it has run this long. */
const SHOWN_AFTER_MS = 400;

/** What a transfer reads from: a place's files, here or on another computer. */
export interface Source {
    part(rel: string): Promise<DrivePart>;
    parts(folder: string): Promise<DrivePart[]>;
    /** copies one file to a path here */
    copy(rel: string, part: DrivePart, to: string, onBytes: (bytes: number) => void, signal: AbortSignal): Promise<void>;
    remove(paths: string[]): Promise<void>;
}

/** A place's Drive on another computer, as its service answers. */
export interface RemoteDrive {
    part(rel: string): Promise<DrivePart>;
    parts(folder: string): Promise<DrivePart[]>;
    read(rel: string, offset: number): Promise<{ data: string; size: number; modified: number }>;
    delete(paths: string[]): Promise<void>;
}

const sameFile = (a: Pick<DrivePart, "size" | "modified">, b: Pick<DrivePart, "size" | "modified">) => a.size === b.size && a.modified === b.modified;
const changedMeanwhile = (name: string) => new Error(t("errors.changedWhileCopied", { name }));

export function localSource(drive: Drive, changed: (folders: string[]) => void): Source {
    return {
        part: (rel) => drive.part(rel),
        parts: (folder) => drive.parts(folder),
        async copy(rel, part, to, onBytes, signal) {
            const from = await drive.locate(rel);
            const counter = new Transform({
                transform(chunk: Buffer, _encoding, done) {
                    onBytes(chunk.length);
                    done(null, chunk);
                },
            });
            const { mode } = await fs.promises.stat(from);
            await pipeline(fs.createReadStream(from), counter, fs.createWriteStream(to, { flags: "wx", mode: mode & 0o777 }), { signal });
            if (!sameFile(await drive.part(rel), part)) throw changedMeanwhile(part.name);
        },
        async remove(paths) {
            await drive.delete(paths);
            changed(paths.map(parentOf));
        },
    };
}

export function remoteSource(remote: RemoteDrive): Source {
    return {
        part: (rel) => remote.part(rel),
        parts: (folder) => remote.parts(folder),
        async copy(rel, part, to, onBytes, signal) {
            const handle = await fs.promises.open(to, "wx");
            try {
                for (let offset = 0; offset < part.size; ) {
                    signal.throwIfAborted();
                    const piece = await remote.read(rel, offset);
                    const data = Buffer.from(piece.data, "base64");
                    if (!sameFile(piece, part) || data.length === 0) throw changedMeanwhile(part.name);
                    await handle.writeFile(data);
                    offset += data.length;
                    onBytes(data.length);
                }
            } finally {
                await handle.close();
            }
        },
        remove: (paths) => remote.delete(paths),
    };
}

/** Everything under some paths of a source, folders before what is in them. */
interface Planned extends DrivePart {
    /** where it is in the source */
    from: string;
    /** where it's built, "/"-joined from the hidden folder */
    at: string;
}

/**
 * Paperboard's data folder in them is left behind by a copy, and refuses a
 * move before anything is copied: the originals couldn't all go after it.
 */
async function plan(source: Source, paths: readonly string[], signal: AbortSignal, moving = false): Promise<Planned[]> {
    const found: Planned[] = [];
    const walk = async (folder: string, at: string) => {
        signal.throwIfAborted();
        for (const part of await source.parts(folder)) {
            if (part.paperboardData) {
                if (moving) throw new Error(t("errors.holdsData", { name: baseOf(folder) }));
                continue;
            }
            const item = { ...part, from: joinPath(folder, part.name), at: joinPath(at, part.name) };
            found.push(item);
            if (part.kind === "folder") await walk(item.from, item.at);
        }
    };
    for (const [i, rel] of paths.entries()) {
        const part = await source.part(rel);
        // two of one name can be on their way: each is built in a folder of its own
        const item = { ...part, from: rel, at: `${i}/${baseOf(rel)}` };
        found.push(item);
        if (part.kind === "folder") await walk(item.from, item.at);
    }
    return found;
}

const samePlan = (a: readonly Planned[], b: readonly Planned[]) => {
    const said = (items: readonly Planned[]) =>
        items.map((item) => [item.from, item.kind, item.at, item.kind === "folder" ? 0 : item.size, item.kind === "folder" ? 0 : item.modified]).sort().join("\n");
    return said(a) === said(b);
};

export interface Bring {
    place: string;
    folder: string;
    effect: "copy" | "move";
    paths: string[];
    exists?: "both" | "replace";
    /** where they come from: a place here, or another computer's */
    from: { drive: Drive; place: string } | { remote: RemoteDrive };
}

/**
 * A transfer under way: its id, and where what it brought is once it's over,
 * or why it failed. One started `awaited` tells only its caller why it failed:
 * the list shows it while it runs, never as a failed row.
 */
export interface Started {
    id: string;
    landed: Promise<string[]>;
}

export interface TransfersOptions {
    drive(place: string): Promise<Drive>;
    /** hears the list whenever it changes */
    onChange(list: DriveTransfer[]): void;
    /** hears where a transfer's files landed, and how many links in them couldn't be made there */
    onArrived(transfer: DriveTransfer, paths: string[], linksLeft: number): void;
    /** hears the folders of a place that changed */
    changed(place: string, folders: string[]): void;
    /** makes a folder to pack an archive in: it's kept for a while */
    packInto(): Promise<{ dir: string; drop(): Promise<void> }>;
    /** hears where an archive is */
    onPacked(id: string, file: string): void;
    /** copies files of a backup of a protected folder into a folder here; what each is called there, in order */
    copyVersion(version: Version, paths: string[], into: string, onBytes: (done: number, total: number) => void): Promise<string[]>;
    /** hears that something was moved by its name alone, to another place or folder */
    onMoved(from: { place: string; path: string }, to: { place: string; path: string }): void;
    /** copies a backup into a folder here as one archive; what it is called there */
    copyBackup(backup: BackupRef, into: string, onBytes: (done: number, total: number) => void): Promise<string[]>;
}

interface Running {
    shown: DriveTransfer;
    stop: AbortController;
    toldAt: number;
    shows: boolean;
    /** the links in it that couldn't be made where it goes */
    linksLeft: number;
}

export class Transfers {
    private readonly running = new Map<string, Running>();

    constructor(private readonly options: TransfersOptions) {}

    list(): DriveTransfer[] {
        return [...this.running.values()].filter(({ shows }) => shows).map(({ shown }) => ({ ...shown }));
    }

    private tell(): void {
        this.options.onChange(this.list());
    }

    /** Starts copying or moving; or, with no word on what to do about them, says which names are taken. */
    bring(request: Bring & { exists: NonNullable<Bring["exists"]> }, awaited?: boolean): Promise<{ taken: [] } & Started>;
    bring(request: Bring, awaited?: boolean): Promise<{ taken: string[] } | ({ taken: [] } & Started)>;
    async bring(request: Bring, awaited = false): Promise<{ taken: string[] } | ({ taken: [] } & Started)> {
        const { place, folder, effect, from } = request;
        const paths = outermost(request.paths);
        if (paths.length === 0) throw new Error(t("errors.nothingToCopy"));
        const into = await this.options.drive(place);
        // the real folders: two places can show one
        const real = await fs.promises.realpath(await whereIn(into, folder));
        // a copy beside its original is another one, never a replacement
        const beside = new Set<string>();
        for (const rel of paths) {
            if (rel === "") throw new Error(t("errors.wholePlace"));
            if (!("drive" in from) || (await fs.promises.realpath(await whereIn(from.drive, parentOf(rel)))) !== real) continue;
            if (effect === "move") throw new Error(t("errors.alreadyThere", { name: baseOf(rel) }));
            beside.add(rel);
        }
        const taken = await into.takenIn(folder, paths.filter((rel) => !beside.has(rel)).map(baseOf));
        if (taken.length > 0 && !request.exists) return { taken };
        // what was asked about is replaced, once: not what takes its name later, or what else of this one lands there
        const replaced = new Set<string>();
        const asked = new Set(taken);
        for (const rel of paths) if (request.exists === "replace" && !beside.has(rel) && asked.delete(baseOf(rel))) replaced.add(rel);
        const started = this.start(place, folder, effect, paths.map(baseOf), true, awaited, (running) => this.copy(running, into, { ...request, paths }, (rel) => (replaced.has(rel) ? "replace" : "both")));
        return { taken: [], ...started };
    }

    /** Copies backups into a folder, each as one archive, one after another. */
    async bringBackups(place: string, folder: string, backups: readonly BackupRef[]): Promise<{ id: string }> {
        if (backups.length === 0) throw new Error(t("errors.nothingToCopy"));
        const into = await this.options.drive(place);
        const total = backups.reduce((sum, { size }) => sum + size, 0);
        await needRoom(into.root, total);
        const { id } = this.start(place, folder, "copy", backups.map(({ name }) => name), false, false, async (running) => {
            const arrival = await into.receive(folder);
            try {
                let before = 0;
                const made: string[] = [];
                for (const [i, backup] of backups.entries()) {
                    const built = path.join(arrival.dir, String(i));
                    await fs.promises.mkdir(built);
                    const names = await this.options.copyBackup(backup, built, (done, of) => this.progress(running, before + (of > 0 ? (backup.size * done) / of : 0), total));
                    made.push(...names.map((name) => path.join(built, name)));
                    this.progress(running, (before += backup.size), total);
                }
                const landed: string[] = [];
                for (const file of made) landed.push(await arrival.land(file, path.basename(file), "both"));
                return landed;
            } finally {
                await arrival.end();
            }
        });
        return { id };
    }

    /** Puts files of a backup in a folder: what it replaces goes to the trash. */
    async bringVersion(place: string, folder: string, version: Version, asked: readonly string[], exists: "both" | "replace", awaited = false): Promise<Started> {
        const paths = outermost(asked);
        if (paths.length === 0) throw new Error(t("errors.nothingToRestore"));
        const into = await this.options.drive(place);
        return this.start(place, folder, "restore", paths.map(baseOf), false, awaited, async (running) => {
            // the folder may be gone since
            const arrival = await into.receive(await into.makeFolders(folder));
            try {
                const built = path.join(arrival.dir, "0");
                await fs.promises.mkdir(built);
                const made = await this.options.copyVersion(version, paths, built, (done, total) => this.progress(running, done, total));
                const landed: string[] = [];
                // two of one name were numbered as they were built
                for (const [i, name] of made.entries()) landed.push(await arrival.land(path.join(built, name), baseOf(paths[i]!), exists));
                return landed;
            } finally {
                await arrival.end();
            }
        });
    }

    /** Packs things of a place into one zip. */
    async zip(place: string, asked: readonly string[], awaited = false): Promise<Started> {
        const paths = outermost(asked);
        if (paths.length === 0) throw new Error(t("errors.nothingToDownload"));
        const drive = await this.options.drive(place);
        return this.start(place, parentOf(paths[0]!), "zip", paths.map(baseOf), true, awaited, (running) => this.pack(running, drive, paths));
    }

    private async pack(running: Running, drive: Drive, paths: string[]): Promise<string[]> {
        const { signal } = running.stop;
        const items = await plan(localSource(drive, () => {}), paths, signal);
        const total = items.reduce((sum, item) => sum + item.size, 0);
        const { dir, drop } = await this.options.packInto();
        const file = path.join(dir, paths.length === 1 ? `${baseOf(paths[0]!)}.zip` : `${t("files.archiveName")}.zip`);
        try {
            // what it packs to is at most a little more than it is
            await needRoom(dir, total);
            const zip = await ZipWriter.create(file);
            try {
                let done = 0;
                this.progress(running, 0, total);
                const names = distinct(paths);
                for (const item of items) {
                    signal.throwIfAborted();
                    const [top, ...rest] = item.at.split("/");
                    const name = [names[Number(top)], ...rest.slice(1)].join("/");
                    if (item.kind === "folder") await zip.folder(name, item.modified);
                    else if (item.kind === "link") await zip.link(name, item.modified, item.to!);
                    else {
                        const from = await drive.locate(item.from);
                        const { mode } = await fs.promises.stat(from);
                        const counted = async function* (this: Transfers) {
                            for await (const chunk of fs.createReadStream(from, { signal })) {
                                yield chunk as Buffer;
                                this.progress(running, (done += (chunk as Buffer).length), total);
                            }
                        };
                        await zip.file(name, item.modified, mode, counted.call(this), item.size);
                        if (!sameFile(await drive.part(item.from), item)) throw changedMeanwhile(item.name);
                    }
                }
                signal.throwIfAborted();
                await zip.finish();
            } catch (err) {
                await zip.abandon();
                throw err;
            }
        } catch (err) {
            await drop();
            throw err;
        }
        return [file];
    }

    /** Stops a transfer, or takes one that failed off the list. */
    stop(id: string): void {
        const transfer = this.running.get(id);
        if (!transfer) return;
        if (transfer.shown.error !== undefined) {
            this.running.delete(id);
            this.tell();
        } else if (transfer.shown.cancelable) transfer.stop.abort(new Error(t("errors.stopped")));
        else throw new Error(t("errors.cannotStop"));
    }

    /** Stops every transfer. */
    close(): void {
        for (const { stop } of this.running.values()) stop.abort(new Error(t("errors.closing")));
    }

    private start(place: string, folder: string, effect: DriveTransfer["effect"], names: string[], cancelable: boolean, awaited: boolean, run: (running: Running) => Promise<string[]>): Started {
        const id = randomBytes(8).toString("hex");
        const running: Running = { shown: { id, place, folder, effect, name: names[0]!, count: names.length, done: 0, total: 0, cancelable }, stop: new AbortController(), toldAt: Date.now(), shows: false, linksLeft: 0 };
        this.running.set(id, running);
        // one that is over in a moment never shows
        const shows = setTimeout(() => {
            running.shows = true;
            this.tell();
        }, SHOWN_AFTER_MS);
        const landed = run(running).finally(() => clearTimeout(shows));
        landed.then(
            (paths) => {
                this.running.delete(id);
                this.dropFailedMatching(running.shown);
                this.tell();
                if (effect === "zip") return this.options.onPacked(id, paths[0]!);
                this.options.changed(place, [folder]);
                this.options.onArrived(running.shown, paths, running.linksLeft);
            },
            (err: unknown) => {
                // quiet: the list says why, until it's dismissed; one awaited tells its caller
                if (running.stop.signal.aborted || awaited) this.running.delete(id);
                else {
                    // replace an earlier failure for the same transfer instead of stacking duplicates
                    this.dropFailedMatching(running.shown, id);
                    running.shown.error = errorMessage(err);
                    running.shows = true;
                }
                this.tell();
                if (effect !== "zip") this.options.changed(place, [folder]);
            },
        );
        return { id, landed };
    }

    /** Removes any earlier failed row for the same transfer, so retries update in place instead of stacking. */
    private dropFailedMatching(target: DriveTransfer, keepId?: string): void {
        for (const [otherId, other] of this.running) {
            if (otherId === keepId || other.shown.error === undefined) continue;
            if (
                other.shown.place === target.place &&
                other.shown.folder === target.folder &&
                other.shown.effect === target.effect &&
                other.shown.name === target.name &&
                other.shown.count === target.count
            ) {
                this.running.delete(otherId);
            }
        }
    }

    private progress(running: Running, done: number, total: number): void {
        running.shown.done = done;
        running.shown.total = total;
        const now = Date.now();
        if (now - running.toldAt < PROGRESS_MS) return;
        running.toldAt = now;
        this.tell();
    }

    private async copy(running: Running, into: Drive, request: Bring, exists: (rel: string) => "both" | "replace"): Promise<string[]> {
        const { folder, effect, paths, from } = request;
        const { signal } = running.stop;
        const real = await fs.promises.realpath(await whereIn(into, folder));
        if ("drive" in from) {
            for (const rel of paths) {
                // through the places: one can be a folder of another
                const self = await fs.promises.realpath(await from.drive.locate(rel));
                if (within(real, self)) throw new Error(t("errors.insideItself", { name: baseOf(rel) }));
            }
        }
        const arrival = await into.receive(folder);
        try {
            if (effect !== "move" || !("drive" in from)) return await this.copyWhole(running, arrival, into, request, exists, signal);
            const landed = new Map<string, string>();
            for (const rel of paths) await from.drive.movable(rel);
            for (const rel of paths) {
                const entry = await renamed(arrival, await from.drive.locate(rel), baseOf(rel), exists(rel), into, real);
                if (entry === null) continue;
                landed.set(rel, entry);
                this.options.onMoved({ place: from.place, path: rel }, { place: request.place, path: entry });
                this.options.changed(from.place, [parentOf(rel)]);
            }
            const left = paths.filter((rel) => !landed.has(rel));
            if (left.length > 0) {
                const copied = await this.copyWhole(running, arrival, into, { ...request, paths: left }, exists, signal);
                left.forEach((rel, i) => landed.set(rel, copied[i]!));
            }
            return paths.map((rel) => landed.get(rel)!);
        } finally {
            await arrival.end();
        }
    }

    private async copyWhole(running: Running, arrival: Arrival, into: Drive, request: Bring, exists: (rel: string) => "both" | "replace", signal: AbortSignal): Promise<string[]> {
        const { from, paths, effect, folder } = request;
        const source = "drive" in from ? localSource(from.drive, (folders) => this.options.changed(from.place, folders)) : remoteSource(from.remote);
        const items = await plan(source, paths, signal, effect === "move");
        const total = items.reduce((sum, item) => sum + item.size, 0);
        await needRoom(into.root, total);
        let done = 0;
        this.progress(running, 0, total);
        const folders: Planned[] = [];
        const isFolder = new Set(items.filter(({ kind }) => kind === "folder").map(({ at }) => at));
        for (const item of items) {
            signal.throwIfAborted();
            const to = path.join(arrival.dir, ...item.at.split("/"));
            // what another computer calls it has to be one name here too
            if (!within(to, arrival.dir) || path.basename(to) !== item.name) throw new Error(t("errors.badNameHere", { name: item.name }));
            await fs.promises.mkdir(path.dirname(to), { recursive: true });
            if (item.kind === "folder") {
                await fs.promises.mkdir(to);
                folders.push(item);
            } else if (item.kind === "link") {
                const link = linkWithin(item);
                if (!link || !(await makeLink(link.to, to, isFolder.has(link.at)))) running.linksLeft++;
            }
            else {
                await source.copy(item.from, item, to, (bytes) => this.progress(running, (done += bytes), total), signal);
                await fs.promises.utimes(to, item.modified / 1000, item.modified / 1000);
            }
        }
        // the innermost first: what goes into a folder changes when it changed
        for (const item of folders.reverse()) await fs.promises.utimes(path.join(arrival.dir, ...item.at.split("/")), item.modified / 1000, item.modified / 1000);
        signal.throwIfAborted();
        const landed: string[] = [];
        for (const [i, rel] of paths.entries()) landed.push(await arrival.land(path.join(arrival.dir, String(i), baseOf(rel)), baseOf(rel), exists(rel)));
        if (effect === "move") {
            this.options.changed(request.place, [folder]);
            try {
                if (running.linksLeft > 0) throw new Error(t("errors.linksInThem", { count: running.linksLeft }));
                if (!samePlan(items, await plan(source, paths, new AbortController().signal, true))) throw new Error(t("errors.theyChanged"));
                await source.remove(paths);
                if ("drive" in from) paths.forEach((rel, i) => this.options.onMoved({ place: from.place, path: rel }, { place: request.place, path: landed[i]! }));
            } catch (err) {
                const error = errorMessage(err);
                throw new Error(paths.length === 1 ? t("errors.notRemovedNamed", { name: baseOf(paths[0]!), error }) : t("errors.notRemoved", { count: paths.length, error }), { cause: err });
            }
        }
        return landed;
    }
}

/** What each is called beside the others: two of one name are numbered. */
function distinct(paths: readonly string[]): string[] {
    const taken = new Set<string>();
    return paths.map((rel) => {
        let n = 1;
        while (taken.has(numberedName(baseOf(rel), n))) n++;
        const name = numberedName(baseOf(rel), n);
        taken.add(name);
        return name;
    });
}

/** Where a place's folder is on this computer, checked; "" is its top. */
const whereIn = async (drive: Drive, folder: string) => (folder === "" ? drive.root : drive.locate(folder));

/**
 * Where a link leads among what it's copied with: from the link, and in the
 * plan. Null when that's elsewhere, where the copy has nothing.
 */
function linkWithin(item: Planned): { to: string; at: string } | null {
    // another computer's can be of another system
    const to = item.to!.replaceAll("\\", "/");
    if (to.startsWith("/") || /^[a-z]:/i.test(to)) return null;
    const at = path.posix.normalize(joinPath(parentOf(item.at), to)).replace(/\/$/, "");
    const top = item.at.split("/").slice(0, 2).join("/");
    if (at !== top && !at.startsWith(`${top}/`)) return null;
    return { to: path.posix.relative(parentOf(item.at), at) || ".", at };
}

/** Makes a link; false on a computer or a disk that lets none be made. */
async function makeLink(to: string, at: string, folder: boolean): Promise<boolean> {
    try {
        await fs.promises.symlink(to.split("/").join(path.sep), at, folder ? "dir" : "file");
        return true;
    } catch (err) {
        if (["EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"].includes((err as NodeJS.ErrnoException).code ?? "")) return false;
        throw err;
    }
}

/** Whether a link still leads to the same thing, in that place, once it is in a folder (its real one) there. */
async function leadsThere(link: string, into: Drive, folder: string): Promise<boolean> {
    const leads = await fs.promises.realpath(link);
    const there = await fs.promises.realpath(path.resolve(folder, await fs.promises.readlink(link))).catch((err: unknown) => {
        // nothing is there, or nothing it may look at
        if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes((err as NodeJS.ErrnoException)?.code ?? "")) return null;
        throw err;
    });
    return there === leads && within(leads, await fs.promises.realpath(into.root));
}

/**
 * Moves one thing by its name alone, when it's on the disk it goes to; null
 * when it isn't, or when it's a link that would lead elsewhere from there.
 */
async function renamed(arrival: Arrival, from: string, name: string, exists: "both" | "replace", into: Drive, folder: string): Promise<string | null> {
    if ((await fs.promises.lstat(from)).isSymbolicLink() && !(await leadsThere(from, into, folder))) return null;
    try {
        return await arrival.land(from, name, exists);
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "EXDEV") return null;
        throw err;
    }
}
