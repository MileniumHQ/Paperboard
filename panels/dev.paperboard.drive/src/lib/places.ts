// The places Drive shows: its own folder, the disks plugged in, and the
// folders linked from this computer. Each is a Drive over its own root, and
// nothing is copied: a disk's files are on the disk, a folder's in the folder.
//
// Disks come and go on their own: Paperboard's devices API says when, and
// they're looked at again then. A linked folder stays linked while it's
// missing (a disk it's on unplugged) and says so: the folders are looked at
// every couple of seconds. Which folders are linked is kept in the panel's data.
// While a flow listens for files changing (watchFiles), each place that's
// here is watched (watch.ts); a disk's watch is let go before it's ejected,
// so it never holds the disk.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Device } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { COMPUTER, OWN_PLACE, type HostFolder, type Place } from "./contract";
import { Drive, within, type Space } from "./drive";
import { FolderWatch, type FileChange, type WatchTiming } from "./watch";
import { t } from "../lang";

/** How often the linked folders are looked at again. */
export const POLL_MS = 2_000;
/** How often the space left on each place is read again, beside after each change. */
export const SPACE_POLL_MS = 30_000;

interface Linked {
    id: string;
    path: string;
}

interface Saved {
    folders: Linked[];
}

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? "";
const isMissing = (err: unknown) => codeOf(err) === "ENOENT";
/** A path that leads nowhere this can go: not there, through a file, not allowed in, or round a loop. */
const isUnreachable = (err: unknown) => ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(codeOf(err));
/** What to say of a folder that can't be opened. */
const cannotOpen = (err: unknown, at: string): Error => {
    if (isMissing(err)) return new Error(t("errors.notThere", { name: at }));
    if (codeOf(err) === "ENOTDIR") return new Error(t("errors.notFolder", { name: at }));
    if (codeOf(err) === "EACCES" || codeOf(err) === "EPERM") return new Error(t("errors.notAllowedOpen", { name: at }));
    return new Error(t("errors.cannotOpen", { name: at, error: errorMessage(err) }));
};
/** A disk, as Drive keeps it: the devices API's storage device. */
type Disk = Pick<Device, "id" | "name" | "mount">;
/** A disk that came or went: its place id, its name, and where its files are (were). */
export interface DiskChange {
    id: string;
    name: string;
    mount: string;
}

/** The storage devices of the computer Drive runs on: Paperboard's devices API, or a test's own. */
export interface DiskSource {
    list(): Promise<Pick<Device, "id" | "kind" | "name" | "mount">[]>;
    eject(id: string): Promise<void>;
    /** hears that one was plugged in or pulled out; returns the unsubscribe */
    onChanged(listener: () => void): () => void;
}

/** The drive letters that hold something now (an empty card reader holds nothing), for picking a folder on Windows. */
async function windowsLetters(): Promise<string[]> {
    const present = await Promise.all(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) =>
            fs.promises.stat(`${letter}:\\`).then(
                () => letter,
                () => null, // quiet: a letter with nothing in it holds no folders to pick
            ),
        ),
    );
    return present.filter((letter) => letter !== null);
}
const folderName = (p: string) => path.basename(p) || p;
const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, undefined, { numeric: true });
/** Whether a folder is there to open; one this can't reach isn't, for now. */
const isFolder = (p: string) =>
    fs.promises.stat(p).then(
        (st) => st.isDirectory(),
        (err: unknown) => {
            if (isUnreachable(err)) return false;
            throw err;
        },
    );

export interface PlacesOptions {
    /** Drive's own folder, made when it's missing */
    root: string;
    /** Paperboard's data folder, which holds root: a linked folder that holds it shows it, and keeps it out of everything */
    paperboardDir: string;
    /** where the linked folders are kept */
    saved: string;
    /** the disks plugged in: the devices API, or a test's own */
    disks: DiskSource;
    /** hears the places whenever they change */
    onChange: (places: Place[]) => void;
    /** hears that a place's trash changed */
    onTrash?: () => void;
    /** hears a disk plugged in while Drive runs; not the ones already there when it first looked */
    onPlugged?: (disk: DiskChange) => void;
    /** hears a disk that left: ejected, or pulled out or let go by the system without it */
    onUnplugged: (disk: DiskChange, ejected: boolean) => void;
    /**
     * Hears a failure no one asked for (the disks couldn't be read), by what
     * it's about, and null once that works again: the panel shows it as a
     * problem until then.
     */
    onProblem: (key: string, title: string, error: unknown | null) => void;
    /** hears the files added, changed and removed in a place, by its id, while watchFiles is on */
    onFiles?: (place: string, changes: FileChange[]) => void;
    /** how quickly a watch reads a folder again: a test's own */
    watchTiming?: Partial<WatchTiming>;
}

/** The problems the background work reports, by key. */
type Problem = "look" | "space" | "sweep";

/** What a problem of the background work says. */
function problemTitle(key: Problem): string {
    switch (key) {
        case "look":
            return t("problems.look");
        case "space":
            return t("problems.space");
        case "sweep":
            return t("problems.sweep");
    }
}

export class Places {
    readonly own: Drive;
    // Paperboard's data folder, by its real path: nothing in it is linked
    private realData = "";
    private linked: Linked[] = [];
    private disks: Disk[] = [];
    /** the disks were read once: what a later look finds new was plugged in while Drive ran */
    private disksRead = false;
    private space = new Map<string, Space>();
    /** the sweep open() starts; closing waits for it, so it never works in a drive being let go */
    private sweeping: Promise<void> = Promise.resolve();
    /** the linked folders that are there now */
    private present = new Set<string>();
    // a drive is kept from the moment it starts opening, so two calls at once share it
    private opened = new Map<string, Promise<Drive>>();
    /** the disks being ejected: their leaving was asked for */
    private ejecting = new Set<string>();
    private offDisks: (() => void) | null = null;
    private timers: ReturnType<typeof setInterval>[] = [];
    private last = "";
    /** the background work failing now, by problem key */
    private failing = new Set<string>();
    // one look at a time: a slow one is never overtaken by the next
    private looking: Promise<void> | null = null;
    /** the look asked for while one was under way: it starts once that one is done */
    private queued: Promise<void> | null = null;
    /** links and unlinks, one at a time: each saves the list the one before it left */
    private changing: Promise<unknown> = Promise.resolve();
    /** each place here whose files are watched, by its id */
    private watches = new Map<string, FolderWatch>();
    /** the watches whose failure the panel shows */
    private watchFailing = new Set<string>();
    private closed = false;
    /** a flow listens for files changing: the places are watched */
    private filesWanted = false;

    constructor(private readonly options: PlacesOptions) {
        this.own = new Drive(options.root, options.onTrash);
    }

    async open(): Promise<void> {
        await fs.promises.mkdir(this.options.root, { recursive: true });
        await this.own.open();
        this.realData = await fs.promises.realpath(this.options.paperboardDir);
        this.linked = await this.load();
        await this.readSpaceOf(OWN_PLACE);
        // the windows see Drive's own folder and the linked ones, as they are, before any disk is looked at
        await this.background("look", this.lookAtFolders());
        this.publish();
        // what uploads a stop cut short left is cleared while Drive is already in use: an
        // upload begun meanwhile is its own, and a big Drive never holds back the first look
        this.sweeping = this.background("sweep", this.sweepLeftovers());
        // a disk plugged in or pulled out is looked at once it's said, after any look under way; heard from before the first, so none is missed
        this.offDisks = this.options.disks.onChanged(() => void this.background("look", this.refresh()));
        // the first look fails the way every later one can: as a problem, with Drive's own folder still open
        await this.background("look", this.refresh());
        // the poll looks at the folders, and at the disks too while they can't be read; it skips a turn while a look is under way
        const look = setInterval(() => {
            if (!this.looking && !this.queued) void this.background("look", this.startLook(this.failing.has("look")));
        }, POLL_MS);
        const space = setInterval(() => this.refreshSpace(), SPACE_POLL_MS);
        for (const timer of [look, space]) timer.unref?.();
        this.timers = [look, space];
    }

    /** Ends every upload under way in every place: no page is left to send the rest. */
    async endUploads(): Promise<void> {
        const drives = await Promise.all(
            // quiet: a place that couldn't be opened told the call that opened it, and has no uploads
            [...this.opened.values()].map((opening) => opening.catch(() => null)),
        );
        await Promise.all([this.own, ...drives].map((drive) => drive?.endUploads()));
    }

    async close(): Promise<void> {
        this.closed = true;
        this.offDisks?.();
        this.offDisks = null;
        for (const timer of this.timers) clearInterval(timer);
        this.timers = [];
        await this.sweeping;
        await Promise.all([this.own.close(), ...[...this.opened.keys()].map((id) => this.forget(id)), ...[...this.watches.keys()].map((id) => this.unwatch(id))]);
    }

    /** Every place, in the order the sidebar shows them. */
    list(): Place[] {
        const space = (id: string) => {
            const s = this.space.get(id);
            return s ? { free: s.free, total: s.total, volume: s.volume } : {};
        };
        const diskAt = (p: string) => this.disks.find((d) => within(p, d.mount));
        return [
            { id: OWN_PLACE, kind: "own", name: "Drive", location: this.options.root, available: true, ...space(OWN_PLACE) },
            ...[...this.disks]
                .sort(byName)
                .map((d): Place => ({ id: diskId(d), kind: "disk", name: d.name, location: d.mount, available: true, ...space(diskId(d)) })),
            ...this.linked.map((f): Place => {
                const available = this.present.has(f.id);
                const onDisk = diskAt(f.path);
                return { id: f.id, kind: "folder", name: folderName(f.path), location: f.path, available, ...(onDisk ? { disk: diskId(onDisk) } : {}), ...space(f.id) };
            }),
        ];
    }

    /** the folder a place is on this computer, and the disk it's on; null while it isn't here */
    whereIs(id: string): { root: string; disk: { id: string; name: string } | null } | null {
        const list = this.list();
        const place = list.find((one) => one.id === id);
        if (!place?.available) return null;
        const disk = place.kind === "disk" ? place : list.find((one) => one.id === place.disk);
        return { root: place.location, disk: disk ? { id: disk.id, name: disk.name } : null };
    }

    /** The drive over a place's root; it must be there. */
    async drive(id: string): Promise<Drive> {
        if (id === OWN_PLACE) return this.own;
        const root = this.rootOf(id);
        if (!(await isFolder(root))) {
            this.present.delete(id);
            await this.forget(id);
            this.publish();
            throw new Error(t("errors.notThereNow", { name: this.nameOf(id) }));
        }
        let opening = this.opened.get(id);
        if (!opening) {
            const drive = new Drive(root, this.options.onTrash, this.options.paperboardDir);
            const made = drive.open().then(() => drive);
            opening = made;
            this.opened.set(id, made);
            made.catch(() => {
                // quiet: the call that opened it hears why; the next one tries again
                if (this.opened.get(id) === made) this.opened.delete(id);
            });
        }
        return opening;
    }

    /** Links a folder on this computer; the place it is now. */
    link(folder: string): Promise<Place> {
        return this.oneAtATime(() => this.linkNow(folder));
    }

    /** Stops showing a linked folder; its files stay where they are. */
    unlink(id: string): Promise<void> {
        return this.oneAtATime(() => this.unlinkNow(id));
    }

    private oneAtATime<T>(change: () => Promise<T>): Promise<T> {
        const next = this.changing.then(change, change);
        this.changing = next.then(
            () => undefined,
            () => undefined, // quiet: the caller of that change hears why it failed
        );
        return next;
    }

    private async linkNow(folder: string): Promise<Place> {
        if (!path.isAbsolute(folder)) throw new Error(t("errors.pickFolder"));
        const st = await fs.promises.stat(folder).catch((err: unknown) => {
            if (isMissing(err)) throw new Error(t("errors.notThere", { name: folder }));
            throw err;
        });
        if (!st.isDirectory()) throw new Error(t("errors.notFolder", { name: folder }));
        const real = await fs.promises.realpath(folder);
        const problem = this.cannotLink(real, folder, await this.ownRoot());
        if (problem) throw new Error(problem);
        const linked: Linked = { id: `folder-${randomBytes(6).toString("hex")}`, path: real };
        await this.save([...this.linked, linked]);
        this.linked = [...this.linked, linked];
        this.present.add(linked.id);
        await this.readSpaceOf(linked.id);
        this.publish();
        return this.list().find((p) => p.id === linked.id)!;
    }

    private async unlinkNow(id: string): Promise<void> {
        if (!this.linked.some((f) => f.id === id)) throw new Error(t("errors.notLinked"));
        const rest = this.linked.filter((f) => f.id !== id);
        await this.save(rest);
        this.linked = rest;
        this.present.delete(id);
        await this.forget(id);
        this.publish();
    }

    /** Lets a disk go so it can be pulled out. */
    async eject(id: string): Promise<void> {
        const disk = this.disks.find((d) => diskId(d) === id);
        if (!disk) throw new Error(t("errors.notPlugged"));
        // its leaving was asked for, so the next look that finds it gone says it was ejected, and nothing watches it meanwhile
        this.ejecting.add(id);
        // uploads to it and watches of it stop first: the disk can't go while they hold it
        const onIt = [id, ...this.foldersOn([disk])];
        await Promise.all(onIt.map((p) => this.forget(p)));
        try {
            await this.options.disks.eject(disk.id);
        } catch (err) {
            this.ejecting.delete(id);
            this.watchAll();
            throw err;
        }
        await this.refresh();
    }

    /** Looks at the disks plugged in and the linked folders again, in a look that starts after this is asked. */
    refresh(): Promise<void> {
        if (!this.looking) return this.startLook(true);
        // the look under way may have read the disks before what the caller changed
        this.queued ??= this.looking
            .then(
                () => undefined,
                () => undefined, // quiet: that look's failure went to whoever started it
            )
            .then(() => {
                this.queued = null;
                return this.startLook(true);
            });
        return this.queued;
    }

    private startLook(disks: boolean): Promise<void> {
        const look = (disks ? this.look() : this.lookAtFolders()).finally(() => {
            if (this.looking === look) this.looking = null;
        });
        this.looking = look;
        return look;
    }

    /** Watches each place while on, for onFiles, and lets go of every watch when off. */
    watchFiles(on: boolean): void {
        this.filesWanted = on;
        this.watchAll();
    }

    /** Waits for each place's watch to have read what's there: what changes from then on is heard. */
    async watching(): Promise<void> {
        await Promise.all([...this.watches.values()].map((watch) => watch.ready()));
    }

    /** Files changed on a place: the space left on it is read again. */
    changed(id: string): void {
        void this.background("space", this.readSpaceOf(id).then(() => this.publish()));
    }

    /** The folders in a folder on this computer, for picking one to link; "" is the home folder, COMPUTER its top. */
    async browse(folder: string): Promise<HostFolder> {
        if (folder === COMPUTER) return this.computer();
        const at = folder === "" ? os.homedir() : folder;
        if (!path.isAbsolute(at)) throw new Error(t("errors.notOnComputer"));
        const names = await fs.promises.readdir(at, { withFileTypes: true }).catch((err: unknown) => {
            throw cannotOpen(err, at);
        });
        const folders = await Promise.all(
            names
                .filter((d) => !d.name.startsWith("."))
                .map(async (d) => {
                    const full = path.join(at, d.name);
                    if (d.isDirectory()) return full;
                    if (!d.isSymbolicLink()) return null;
                    // a link to a folder is a folder to pick; a broken one, or one this can't follow, isn't
                    return (await isFolder(full)) ? full : null;
                }),
        );
        const parents: HostFolder["parents"] = [];
        for (let up = path.resolve(at); up !== path.dirname(up); ) {
            up = path.dirname(up);
            parents.unshift({ name: folderName(up), path: up });
        }
        // a Windows drive letter's top sits under the computer, beside the other letters
        if (process.platform === "win32") parents.unshift({ name: t("picker.thisComputer"), path: COMPUTER });
        const own = await this.ownRoot();
        return {
            ...(await this.pickable(at, own)),
            parents,
            folders: await Promise.all(folders.filter((f) => f !== null).map((full) => this.pickable(full, own))).then((listed) => listed.sort(byName)),
        };
    }

    // ---------------------------------------------------------------- inside

    private rootOf(id: string): string {
        const linked = this.linked.find((f) => f.id === id);
        if (linked) return linked.path;
        const disk = this.disks.find((d) => diskId(d) === id);
        if (disk) return disk.mount;
        throw new Error(t("errors.placeGone"));
    }

    private nameOf(id: string): string {
        return this.list().find((p) => p.id === id)?.name ?? id;
    }

    /** The computer's top: each drive letter on Windows, and "/" anywhere else. */
    private async computer(): Promise<HostFolder> {
        const tops = process.platform === "win32" ? (await windowsLetters()).map((letter) => `${letter}:\\`) : ["/"];
        const own = await this.ownRoot();
        return { path: COMPUTER, name: t("picker.thisComputer"), parents: [], folders: await Promise.all(tops.map((top) => this.pickable(top, own))), cannotLink: t("picker.pickOnDisk") };
    }

    /** A folder to pick, and why it can't be linked when it can't. */
    private async pickable(at: string, own: string): Promise<{ name: string; path: string; cannotLink?: string }> {
        const named = { name: folderName(at), path: at };
        let real: string;
        try {
            real = await fs.promises.realpath(at);
            await fs.promises.access(real, fs.constants.R_OK | fs.constants.X_OK);
        } catch (err) {
            // quiet: the picker says it when the folder is chosen
            return { ...named, cannotLink: cannotOpen(err, at).message };
        }
        const cannotLink = this.cannotLink(real, at, own);
        return cannotLink ? { ...named, cannotLink } : named;
    }

    /** The real path of Drive's own files. */
    private ownRoot(): Promise<string> {
        return fs.promises.realpath(this.options.root);
    }

    /** Why a folder can't be linked (by its real path, and as it was named; own is Drive's own files), or null when it can. */
    private cannotLink(real: string, named: string, own: string): string | null {
        const name = folderName(named);
        if (within(real, own)) return t("picker.inDrive", { name });
        if (within(real, this.realData)) return t("picker.inData", { name });
        const disk = this.disks.find((d) => d.mount === real || d.mount === named);
        if (disk) return t("picker.isDisk", { name: disk.name });
        if (this.linked.some((f) => f.path === real)) return t("picker.linked", { name: folderName(real) });
        return null;
    }

    /** Lets go of a place's drive and its watch: its uploads end, and the next call opens it again. */
    private async forget(id: string): Promise<void> {
        const opening = this.opened.get(id);
        this.opened.delete(id);
        this.space.delete(id);
        const unwatched = this.unwatch(id);
        const drive = await opening?.catch(() => null); // quiet: a drive that never opened has nothing to let go
        await Promise.all([drive?.close(), unwatched]);
    }

    /** Watches each place that's here and isn't yet, and lets go of the watch of each that left, or of all when no flow listens. */
    private watchAll(): void {
        if (!this.options.onFiles || this.closed) return;
        // a disk being ejected, and the folders on it, aren't watched: a watch would hold it
        const here = !this.filesWanted ? [] : this.list().filter((p) => p.available && !this.ejecting.has(p.id) && !(p.disk !== undefined && this.ejecting.has(p.disk)));
        for (const id of this.watches.keys()) if (!here.some((p) => p.id === id)) void this.unwatch(id);
        for (const place of here) if (!this.watches.has(place.id)) this.watch(place);
    }

    private watch(place: Place): void {
        const { id } = place;
        const key = `watch:${id}`;
        const title = t("problems.watch", { name: place.name });
        const watch = new FolderWatch({
            root: place.location,
            skip: this.realData,
            onChanges: (changes) => this.options.onFiles!(id, changes),
            onProblem: (error) => {
                if (error === null) this.watchFailing.delete(id);
                else this.watchFailing.add(id);
                this.options.onProblem(key, title, error);
            },
            timing: this.options.watchTiming,
        });
        this.watches.set(id, watch);
        void watch.start();
    }

    /** Stops watching a place; a failure it showed goes with it. */
    private async unwatch(id: string): Promise<void> {
        const watch = this.watches.get(id);
        if (!watch) return;
        this.watches.delete(id);
        await watch.close();
        if (this.watchFailing.delete(id)) this.options.onProblem(`watch:${id}`, "", null);
    }

    /**
     * What's there now: the linked folders, then the disks plugged in. What
     * left is let go, and what came is read. Each is looked at whole before
     * it changes anything, and a failing disk read never holds back the
     * folders, which are looked at first.
     */
    private async look(): Promise<void> {
        await this.lookAtFolders();
        await this.lookAtDisks();
    }

    private async lookAtFolders(): Promise<void> {
        const linked = this.linked;
        const there = await Promise.all(linked.map((f) => isFolder(f.path)));
        const arrived: string[] = [];
        const left: string[] = [];
        linked.forEach((f, i) => {
            // a folder unlinked while this looked is no longer this look's to change
            if (!this.linked.includes(f) || there[i] === this.present.has(f.id)) return;
            if (there[i]) this.present.add(f.id);
            else this.present.delete(f.id);
            (there[i] ? arrived : left).push(f.id);
        });
        await this.settle(arrived, left);
    }

    private async lookAtDisks(): Promise<void> {
        const now = (await this.options.disks.list()).filter((d) => d.kind === "storage").map(({ id, name, mount }) => ({ id, name, mount }));
        const gone = this.disks.filter((d) => !now.some((n) => n.id === d.id));
        const fresh = now.filter((n) => !this.disks.some((d) => d.id === n.id));
        // one mounted somewhere else (a new drive letter) is let go and opened again there; it wasn't pulled out
        const moved = now.filter((n) => this.disks.some((d) => d.id === n.id && d.mount !== n.mount));
        this.disks = now;
        const told = this.disksRead;
        this.disksRead = true;
        for (const d of gone) this.options.onUnplugged({ id: diskId(d), name: d.name, mount: d.mount }, this.ejecting.delete(diskId(d)));
        if (told) for (const d of fresh) this.options.onPlugged?.({ id: diskId(d), name: d.name, mount: d.mount });
        await this.settle([...fresh, ...moved].map(diskId), [...gone, ...moved].map(diskId));
    }

    /** Lets go of the places that left, tells the windows, then reads the space on the ones that came. */
    private async settle(arrived: string[], left: string[]): Promise<void> {
        await Promise.all(left.map((id) => this.forget(id)));
        this.publish();
        await Promise.all(arrived.map((id) => this.readSpaceOf(id)));
        this.publish();
    }

    /**
     * Drive's own folder, then each linked folder there now, cleared of a stopped upload's parts.
     * Only this computer writes to its own folder, so every part there goes at once; a linked
     * folder may be shared with another computer mid-upload, so only its idle parts go.
     */
    private async sweepLeftovers(): Promise<void> {
        await this.own.sweepAbandoned({ checkIdle: false });
        // one folder that fails doesn't keep the others from being swept; one unlinked
        // or unplugged meanwhile has nothing left to sweep
        let failed: unknown = null;
        for (const id of [...this.present]) {
            if (!this.present.has(id)) continue;
            try {
                await (await this.drive(id)).sweepAbandoned({ checkIdle: true, maxDirs: 64 });
            } catch (err) {
                if (this.present.has(id)) failed ??= err;
            }
        }
        if (failed !== null) throw failed;
    }

    /** Work no one waits on: a failure is a problem the panel shows, until the same work next succeeds. */
    private background(key: Problem, work: Promise<void>): Promise<void> {
        return work.then(
            () => {
                if (this.failing.delete(key)) this.options.onProblem(key, problemTitle(key), null);
            },
            (err: unknown) => {
                this.failing.add(key);
                this.options.onProblem(key, problemTitle(key), err);
            },
        );
    }

    /** The linked folders on these disks. */
    private foldersOn(disks: Disk[]): string[] {
        return this.linked.filter((f) => disks.some((d) => within(f.path, d.mount))).map((f) => f.id);
    }

    private async readSpace(): Promise<void> {
        await Promise.all([OWN_PLACE, ...this.disks.map(diskId), ...this.present].map((id) => this.readSpaceOf(id)));
    }

    private refreshSpace(): void {
        void this.background("space", this.readSpace().then(() => this.publish()));
    }

    /** Reads how full a place is; a place that isn't there has none. */
    private async readSpaceOf(id: string): Promise<void> {
        let root: string;
        try {
            root = id === OWN_PLACE ? this.options.root : this.rootOf(id);
        } catch (err) {
            // quiet: a place that left while this was queued has no space to read
            void err;
            return;
        }
        try {
            const [st, { dev }] = await Promise.all([fs.promises.statfs(root), fs.promises.stat(root)]);
            this.space.set(id, { free: st.bavail * st.bsize, total: st.blocks * st.bsize, volume: String(dev) });
        } catch (err) {
            // a folder gone since it was looked at, or one this isn't allowed into, has no space it can read
            if (!isUnreachable(err)) throw err;
            this.space.delete(id);
        }
    }

    /** Tells the windows, only when something they show changed, and watches what's here now. */
    private publish(): void {
        this.watchAll();
        const places = this.list();
        const json = JSON.stringify(places);
        if (json === this.last) return;
        this.last = json;
        this.options.onChange(places);
    }

    private async load(): Promise<Linked[]> {
        let text: string;
        try {
            text = await fs.promises.readFile(this.options.saved, "utf8");
        } catch (err) {
            if (isMissing(err)) return [];
            throw err;
        }
        const saved = JSON.parse(text) as Saved;
        if (!Array.isArray(saved?.folders) || !saved.folders.every((f) => typeof f?.id === "string" && typeof f?.path === "string")) {
            throw new Error(t("errors.linkedUnreadable", { file: this.options.saved }));
        }
        return saved.folders;
    }

    private save(folders: Linked[]): Promise<void> {
        const saved: Saved = { folders };
        return writeFileAtomic(this.options.saved, `${JSON.stringify(saved, null, 4)}\n`);
    }
}

/** A disk's place id: its device's, which follows its volume wherever it's mounted. */
export const diskId = (disk: Pick<Disk, "id">) => `disk:${disk.id}`;
