// Watching a place for files that are added, change or are removed, for the
// blocks that fire then.
//
// The system's watch (fs.watch, recursive: inotify on Linux, FSEvents on
// macOS, ReadDirectoryChangesW on Windows) only says where to look: it can
// drop events, merge them, or name only the folder. So each folder it points
// at is read again once things there are quiet, and compared with what was
// there before. A file saved by writing a copy and renaming it over the old
// one is one change, a folder moved in adds each file in it, and one moved
// out or to the trash removes each. What isn't finished yet (an upload's or
// a download's part, an editor's swap or lock file) is never heard, and
// neither is Drive's trash nor Paperboard's own data folder.
//
// The system's watch can start hearing a moment after it's asked to (FSEvents
// starts its stream on its own thread), so the whole place is read again once
// the watch has had a while to start: what changed in that moment is heard
// then. A watch that fails (too many folders for the system's limit, a folder
// that can't be read) says so, and starts again a while later, reading the
// whole place again: what changed meanwhile is heard then.

import fs from "node:fs";
import path from "node:path";
import { joinPath, parentOf } from "./contract";
import { PART_PREFIX, within } from "./drive";
import { TRASH_NAME } from "./trash";
import { t } from "../lang";

export type FileChangeKind = "added" | "changed" | "removed";

/** A file that was added, changed or removed, by its path from the place's top. */
export interface FileChange {
    kind: FileChangeKind;
    path: string;
}

/** How long a folder is quiet before it's read again, how long it waits at most while it isn't, and when a failed watch starts again. */
export interface WatchTiming {
    quietMs: number;
    longestMs: number;
    retryMs: number;
}

export const WATCH_TIMING: WatchTiming = { quietMs: 1_000, longestMs: 10_000, retryMs: 30_000 };

export interface FolderWatchOptions {
    root: string;
    /** a folder never watched when it's in the root, by its real path: Paperboard's data folder, in a linked home folder */
    skip: string | null;
    /** hears the files that changed, the removed ones first */
    onChanges: (changes: FileChange[]) => void;
    /** hears why the watch fails, and null once it works again */
    onProblem: (error: unknown | null) => void;
    timing?: Partial<WatchTiming>;
}

/** Names that mean a file isn't finished yet: one being downloaded, an editor's swap or lock file. */
const UNFINISHED_ENDS = [".part", ".partial", ".crdownload", ".download", ".tmp", ".temp", ".swp", ".swx", "~"];
const UNFINISHED_STARTS = ["~$", ".~lock.", ".#"];

/** A name never heard: Drive's own (its trash, an upload's or copy's part) or one not finished yet. */
export function unwatched(name: string): boolean {
    if (name === TRASH_NAME || name.startsWith(PART_PREFIX)) return true;
    const lower = name.toLowerCase();
    return UNFINISHED_ENDS.some((end) => lower.endsWith(end)) || UNFINISHED_STARTS.some((start) => lower.startsWith(start));
}

/** What a file was when last read: it changed when any of these did. */
interface Seen {
    size: number;
    modified: number;
    ino: number;
}
/** a folder's files and folders, by name */
type Listing = Map<string, Seen | "folder">;

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? "";
/** A folder that left while it was read, or one this can't look in (lost+found): it holds nothing to hear. */
const isGone = (err: unknown) => ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(codeOf(err));

export class FolderWatch {
    private readonly timing: WatchTiming;
    private watcher: fs.FSWatcher | null = null;
    private realRoot = "";
    /** the folder in the root that is never watched */
    private skip: string | null = null;
    /** every folder read so far, by its path from the top ("" is the top) */
    private folders = new Map<string, Listing>();
    /** the folders to read again, and whether the whole place is */
    private dirty = new Set<string>();
    private everything = false;
    private quiet: ReturnType<typeof setTimeout> | null = null;
    private longest: ReturnType<typeof setTimeout> | null = null;
    private retry: ReturnType<typeof setTimeout> | null = null;
    /** the read of the whole place once the system's watch has surely started */
    private settle: ReturnType<typeof setTimeout> | null = null;
    /** one read at a time: what's heard meanwhile is read after it */
    private work: Promise<void> = Promise.resolve();
    /** what was there when it started has been read whole: what is read after is heard */
    private started = false;
    private failing = false;
    private closed = false;

    constructor(private readonly options: FolderWatchOptions) {
        this.timing = { ...WATCH_TIMING, ...options.timing };
    }

    /** Starts watching: what is there now is read first, and nothing in it is heard as added. */
    start(): Promise<void> {
        return this.queue(() => this.begin());
    }

    /** Waits for the reads under way: once it started, what changes from then on is heard. */
    ready(): Promise<void> {
        return this.work;
    }

    /** Stops, once a read under way is done; nothing is heard after. */
    async close(): Promise<void> {
        this.closed = true;
        this.stopTimers();
        if (this.retry) clearTimeout(this.retry);
        if (this.settle) clearTimeout(this.settle);
        this.retry = this.settle = null;
        this.watcher?.close();
        this.watcher = null;
        await this.work;
    }

    private queue(job: () => Promise<void>): Promise<void> {
        const next = this.work.then(() => (this.closed ? undefined : job()));
        // a failure is told as a problem, and the next job still runs
        this.work = next.catch((err: unknown) => this.fail(err));
        return this.work;
    }

    /** Watches the root, then reads it: the first time, as what is there; after a failure, as what changed meanwhile. */
    private async begin(): Promise<void> {
        this.realRoot = await fs.promises.realpath(this.options.root);
        const { skip } = this.options;
        this.skip = skip !== null && skip !== this.realRoot && within(skip, this.realRoot) ? skip : null;
        const watcher = fs.watch(this.options.root, { recursive: true }, (_event, name) => this.heard(name));
        watcher.on("error", (err) => {
            if (this.watcher !== watcher) return;
            this.fail(err);
        });
        this.watcher = watcher;
        if (this.settle) clearTimeout(this.settle);
        this.settle = setTimeout(() => {
            this.settle = null;
            this.dirtyAll();
        }, this.timing.longestMs);
        this.settle.unref?.();
        if (this.started) this.dirtyAll();
        else {
            // a first read a failure cut short starts over
            this.folders.clear();
            await this.read("", []);
            this.started = true;
        }
        if (this.failing) {
            this.failing = false;
            this.options.onProblem(null);
        }
    }

    private heard(name: string | Buffer | null): void {
        if (this.closed) return;
        if (name === null) {
            this.dirtyAll();
            return;
        }
        const rel = String(name).split(path.sep).join("/");
        if (rel.split("/").some(unwatched)) return;
        // the folder it's in, and itself when it's a folder whose files changed
        this.dirty.add(parentOf(rel));
        this.dirty.add(rel);
        this.schedule();
    }

    private dirtyAll(): void {
        this.everything = true;
        this.schedule();
    }

    private schedule(): void {
        if (this.quiet) clearTimeout(this.quiet);
        this.quiet = setTimeout(() => void this.flush(), this.timing.quietMs);
        this.quiet.unref?.();
        if (!this.longest) {
            this.longest = setTimeout(() => void this.flush(), this.timing.longestMs);
            this.longest.unref?.();
        }
    }

    private stopTimers(): void {
        if (this.quiet) clearTimeout(this.quiet);
        if (this.longest) clearTimeout(this.longest);
        this.quiet = this.longest = null;
    }

    private flush(): Promise<void> {
        this.stopTimers();
        const everything = this.everything;
        const dirty = [...this.dirty];
        this.everything = false;
        this.dirty.clear();
        return this.queue(async () => {
            // a place that left (a disk pulled out) lost no files: Drive lets its watch go
            if (!(await fs.promises.stat(this.options.root).then((st) => st.isDirectory(), () => false))) return; // quiet: it isn't there
            const changes: FileChange[] = [];
            // the shallowest first: a folder that went takes the ones in it along
            // a path in a folder not read yet (the system named only a file in a new folder) is read from the nearest one that was
            const folders = everything ? [...this.folders.keys()] : [...new Set(dirty.map((rel) => this.known(rel)))];
            for (const rel of folders.sort((a, b) => depth(a) - depth(b))) {
                if (this.folders.has(rel)) await this.read(rel, changes);
            }
            if (!this.closed && changes.length > 0) {
                const kinds: FileChangeKind[] = ["removed", "changed", "added"];
                this.options.onChanges(changes.sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)));
            }
        });
    }

    /** The path itself when it's a folder read already, else the nearest folder above it that was ("" is the top). */
    private known(rel: string): string {
        while (rel !== "" && !this.folders.has(rel)) rel = parentOf(rel);
        return rel;
    }

    /** Reads a folder again, noting how each file in it changed; a new folder is read whole, and one that went removes all it held. */
    private async read(rel: string, changes: FileChange[]): Promise<void> {
        const before = this.folders.get(rel) ?? new Map();
        const now = await this.list(rel);
        if (now === null) {
            // it left while it was read: the folder it's in says so when it's read
            if (rel !== "") return;
            throw new Error(t("errors.cannotRead", { name: this.options.root }));
        }
        this.folders.set(rel, now);
        for (const [name, was] of before) {
            const is = now.get(name);
            const child = joinPath(rel, name);
            if (was === "folder" && is !== "folder") this.forget(child, changes);
            else if (was !== "folder" && (is === undefined || is === "folder")) changes.push({ kind: "removed", path: child });
        }
        for (const [name, is] of now) {
            const was = before.get(name);
            const child = joinPath(rel, name);
            if (is === "folder") {
                if (was !== "folder") await this.read(child, changes);
            } else if (was === undefined || was === "folder") changes.push({ kind: "added", path: child });
            else if (was.size !== is.size || was.modified !== is.modified || was.ino !== is.ino) changes.push({ kind: "changed", path: child });
        }
    }

    /** A folder that went: every file it held is removed. */
    private forget(rel: string, changes: FileChange[]): void {
        const listing = this.folders.get(rel);
        this.folders.delete(rel);
        for (const [name, was] of listing ?? []) {
            if (was === "folder") this.forget(joinPath(rel, name), changes);
            else changes.push({ kind: "removed", path: joinPath(rel, name) });
        }
    }

    /** What a folder holds now, links left out (they lead somewhere already watched, or outside); null when it isn't there. */
    private async list(rel: string): Promise<Listing | null> {
        const full = path.join(this.options.root, ...(rel === "" ? [] : rel.split("/")));
        let names: fs.Dirent[];
        try {
            names = await fs.promises.readdir(full, { withFileTypes: true });
        } catch (err) {
            if (isGone(err)) return null;
            throw err;
        }
        const listing: Listing = new Map();
        await Promise.all(
            names
                .filter((d) => !unwatched(d.name) && (d.isFile() || d.isDirectory()))
                .map(async (d) => {
                    if (d.isDirectory()) {
                        const inner = path.join(this.realRoot, ...(rel === "" ? [] : rel.split("/")), d.name);
                        if (this.skip === null || !within(inner, this.skip)) listing.set(d.name, "folder");
                        return;
                    }
                    try {
                        const st = await fs.promises.lstat(path.join(full, d.name));
                        listing.set(d.name, { size: st.size, modified: st.mtimeMs, ino: st.ino });
                    } catch (err) {
                        // quiet: removed since the folder was read, so it isn't there
                        if (!isGone(err)) throw err;
                    }
                }),
        );
        return listing;
    }

    /** The watch failed: it says why, and starts again a while later. */
    private fail(err: unknown): void {
        if (this.closed) return;
        this.watcher?.close();
        this.watcher = null;
        this.stopTimers();
        this.failing = true;
        this.options.onProblem(err);
        if (this.retry) clearTimeout(this.retry);
        this.retry = setTimeout(() => {
            this.retry = null;
            void this.queue(() => this.begin());
        }, this.timing.retryMs);
        this.retry.unref?.();
    }
}

const depth = (rel: string) => (rel === "" ? 0 : rel.split("/").length);
