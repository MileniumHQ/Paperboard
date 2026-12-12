// What was deleted from a place, until it's put back, emptied or 30 days
// old: a hidden folder at the place's top, so a delete is a rename on the
// same disk and takes no room anywhere else. Each item waits in a folder of
// its own, beside a note of where it was. A disk unplugged takes its trash
// along, and it's here again when the disk is.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { baseOf } from "./contract";
import { t } from "../lang";

export const TRASH_NAME = ".paperboard-trash";
export const KEPT_MS = 30 * 24 * 60 * 60_000;
const INFO = "info.json";
const ITEM = "item";
const ID = /^[0-9a-f]{16}$/;

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? "";
/** the place's top can't be written to */
const NO_TRASH = ["EACCES", "EPERM", "EROFS"];

/** This can't go to the trash; it could still be deleted for good. */
export class CannotTrash extends Error {}

/** Some of a batch was done before one of it failed: what was, in order, and that failure's message. */
export class PartlyDone extends Error {
    constructor(
        readonly done: readonly string[],
        cause: unknown,
    ) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
    }
}

/** Runs `step` on each in turn; one that fails after others were done says which were, with a PartlyDone. */
export async function eachInTurn<T>(all: readonly T[], step: (one: T) => Promise<string>): Promise<string[]> {
    const done: string[] = [];
    try {
        for (const one of all) done.push(await step(one));
    } catch (err) {
        throw done.length > 0 ? new PartlyDone(done, err) : err;
    }
    return done;
}

export interface TrashedItem {
    id: string;
    name: string;
    /** where it was in the place */
    path: string;
    kind: "file" | "folder";
    /** a file's bytes; a folder's is added up by `sizeOf` */
    size: number;
    /** ms since the epoch */
    deleted: number;
}

export class Trash {
    private readonly root: string;
    /** what each folder in it holds in bytes: nothing in the trash changes */
    private sizes = new Map<string, number>();

    /** `changed` hears that something went in or out */
    constructor(place: string, private readonly changed: () => void = () => {}) {
        this.root = path.join(place, TRASH_NAME);
    }

    /** Puts something of the place in; its id. Nothing awaits, so the caller's checks still hold. */
    put(rel: string, full: string): string {
        const id = randomBytes(8).toString("hex");
        const dir = path.join(this.root, id);
        try {
            const there = fs.lstatSync(this.root, { throwIfNoEntry: false });
            if (!there) fs.mkdirSync(this.root);
            else if (!there.isDirectory()) throw new CannotTrash(t("errors.trashNotFolder", { name: TRASH_NAME }));
            fs.mkdirSync(path.join(dir, ITEM), { recursive: true });
        } catch (err) {
            if (NO_TRASH.includes(codeOf(err))) throw new CannotTrash(t("errors.noTrash"), { cause: err });
            throw err;
        }
        try {
            fs.writeFileSync(path.join(dir, INFO), JSON.stringify({ path: rel, deleted: Date.now() }));
            fs.renameSync(full, path.join(dir, ITEM, path.basename(full)));
        } catch (err) {
            fs.rmSync(dir, { recursive: true, force: true });
            // it's on another disk, mounted inside the place
            if (codeOf(err) === "EXDEV") throw new CannotTrash(t("errors.cannotTrash", { name: baseOf(rel) }), { cause: err });
            throw err;
        }
        this.changed();
        return id;
    }

    /** Whether there's a trash: a link in its place isn't one. */
    private isHere(): boolean {
        return fs.lstatSync(this.root, { throwIfNoEntry: false })?.isDirectory() === true;
    }

    /** Takes back what `put` took, right after it. */
    undo(id: string, full: string): void {
        fs.renameSync(this.itemOf(id)!.full, full);
        fs.rmSync(path.join(this.root, id), { recursive: true, force: true });
        this.changed();
    }

    /** What's in it, the newest first. */
    async list(): Promise<TrashedItem[]> {
        if (!this.isHere()) return [];
        const ids = await fs.promises.readdir(this.root).catch((err: unknown) => {
            if (["ENOENT", "EACCES", "EPERM"].includes(codeOf(err))) return [];
            throw err;
        });
        return ids
            .filter((id) => ID.test(id))
            .flatMap((id) => this.read(id) ?? [])
            .sort((a, b) => b.deleted - a.deleted);
    }

    private itemOf(id: string): { name: string; full: string } | null {
        if (!ID.test(id) || !this.isHere()) return null;
        const dir = path.join(this.root, id, ITEM);
        // a link in their place would lead out of the trash
        if (![path.join(this.root, id), dir].every((one) => fs.lstatSync(one, { throwIfNoEntry: false })?.isDirectory())) return null;
        const [name] = fs.readdirSync(dir);
        return name === undefined ? null : { name, full: path.join(dir, name) };
    }

    private read(id: string): TrashedItem | null {
        const item = this.itemOf(id);
        if (!item) return null;
        const st = fs.lstatSync(item.full, { throwIfNoEntry: false });
        if (!st) return null;
        let was = { path: item.name, deleted: st.ctimeMs };
        try {
            const info = JSON.parse(fs.readFileSync(path.join(this.root, id, INFO), "utf8")) as typeof was;
            if (typeof info.path === "string" && typeof info.deleted === "number") was = info;
        } catch (err) {
            // quiet: without its note it still shows, and goes back to the place's top
            console.warn(`[drive] what was deleted as ${id} has no note:`, err);
        }
        const folder = st.isDirectory();
        return { id, name: item.name, path: was.path, kind: folder ? "folder" : "file", size: folder ? (this.sizes.get(id) ?? 0) : st.size, deleted: was.deleted };
    }

    /** One item, and where it is now. */
    find(id: string): TrashedItem & { full: string } {
        const item = this.read(id);
        if (!item) throw new Error(t("errors.notInTrashAnymore"));
        return { ...item, full: this.itemOf(id)!.full };
    }

    /** It was put back: what's left of it goes. */
    forget(id: string): void {
        this.sizes.delete(id);
        fs.rmSync(path.join(this.root, id), { recursive: true, force: true });
        this.tidy();
        this.changed();
    }

    /** Deletes items for good. A failure after some were deleted is a PartlyDone with their ids. */
    async remove(ids: readonly string[]): Promise<void> {
        if (!this.isHere()) return;
        try {
            await eachInTurn(ids, async (id) => {
                if (!ID.test(id)) throw new Error(t("errors.notInTrash"));
                await fs.promises.rm(path.join(this.root, id), { recursive: true, force: true });
                this.sizes.delete(id);
                return id;
            });
            this.tidy();
        } finally {
            this.changed();
        }
    }

    /** The ids of what is past its 30 days, to delete for good. */
    async old(now = Date.now()): Promise<string[]> {
        return (await this.list()).filter((item) => now - item.deleted > KEPT_MS).map(({ id }) => id);
    }

    /** Adds up the folders that weren't yet; whether any were. */
    async measure(): Promise<boolean> {
        let added = false;
        for (const item of await this.list()) {
            if (item.kind !== "folder" || this.sizes.has(item.id)) continue;
            this.sizes.set(item.id, await sizeOf(this.itemOf(item.id)?.full));
            added = true;
        }
        return added;
    }

    // an empty trash leaves nothing behind in the place
    private tidy(): void {
        try {
            fs.rmdirSync(this.root);
        } catch (err) {
            if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(codeOf(err))) throw err;
        }
    }
}

async function sizeOf(full: string | undefined): Promise<number> {
    if (full === undefined) return 0;
    const st = await fs.promises.lstat(full).catch(() => null); // quiet: gone, or not for this to see, adds nothing
    if (!st) return 0;
    if (!st.isDirectory()) return st.size;
    const names = await fs.promises.readdir(full).catch(() => []); // quiet: as above
    let sum = 0;
    for (const name of names) sum += await sizeOf(path.join(full, name));
    return sum;
}
