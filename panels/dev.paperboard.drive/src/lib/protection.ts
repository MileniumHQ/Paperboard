// The folders that are backed up on a schedule: which ones, how often and
// how many backups of each are kept. Each is a backup target of its own,
// named by its id, so a folder that is renamed or moved keeps its backups.
// One runs at a time, from one timer; one whose disk isn't here waits for it.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BackupContents, BackupRecord } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { baseOf, BACKUP_HOURS, type Protected } from "./contract";
import { TRASH_NAME } from "./trash";

/** what tells a scheduled backup from one someone made: those are never removed for being old */
export const ROUTINE_LABEL = "Scheduled";
export const KEPT_MAX = 100;
const HOUR = 60 * 60_000;
/** one that failed tries again this soon */
const RETRY_MS = 15 * 60_000;
/** the timer wakes at least this often, so a disk that's back or a changed clock is noticed */
const SLEEP_MS = 60_000;

export interface ProtectionOptions {
    /** where they are kept */
    saved: string;
    /** the folder a place is on this computer, and the disk it's on; null while it isn't here */
    where(place: string): { root: string; disk: Protected["disk"] } | null;
    /** what a place is called */
    nameOf(place: string): string;
    onChange(list: Protected[]): void;
    /** hears why a scheduled backup failed, and null once one worked */
    onProblem(id: string, title: string, error: unknown | null): void;
    backups: {
        /** a `signal` that aborts stops it, and nothing of it is kept */
        create(target: string, label: string | null, signal?: AbortSignal): Promise<BackupRecord>;
        list(target: string): Promise<BackupRecord[]>;
        delete(target: string, id: string): Promise<void>;
    };
    now?: () => number;
}

const isProtected = (value: unknown): value is Protected => {
    const { id, place, path: rel, disk, everyHours, keep, next, last } = (value ?? {}) as Partial<Protected>;
    return typeof id === "string" && typeof place === "string" && typeof rel === "string" && (disk === null || (typeof disk?.id === "string" && typeof disk.name === "string")) && typeof everyHours === "number" && typeof keep === "number" && typeof next === "number"
        && (last === null || (typeof last === "object" && typeof last?.at === "number" && (last.error === null || typeof last.error === "string")));
};

export class Protection {
    private list: Protected[] = [];
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running: Promise<void> | null = null;
    private closed = false;
    /** saves, one at a time */
    private saving: Promise<void> = Promise.resolve();
    private readonly now: () => number;

    constructor(private readonly options: ProtectionOptions) {
        this.now = options.now ?? Date.now;
    }

    async open(): Promise<void> {
        let text: string | null = null;
        try {
            text = await fs.promises.readFile(this.options.saved, "utf8");
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
        }
        if (text !== null) {
            const saved = JSON.parse(text) as unknown;
            if (!Array.isArray(saved) || !saved.every(isProtected)) throw new Error(`The protected folders in ${this.options.saved} can't be read.`);
            this.list = saved;
        }
        this.options.onChange(this.all());
        this.arm();
    }

    close(): void {
        this.closed = true;
        if (this.timer) clearTimeout(this.timer);
    }

    all(): Protected[] {
        return this.list.map((one) => ({ ...one }));
    }

    find(id: string): Protected {
        const one = this.list.find((other) => other.id === id);
        if (!one) throw new Error("That folder isn't backed up anymore.");
        return one;
    }

    /** The folder itself, as a backup of it holds it. */
    contents(id: string): BackupContents {
        const one = this.find(id);
        const root = this.rootOf(one);
        const where = `“${this.nameOf(one)}”`;
        if (root === null) throw new Error(`${where} isn't here right now.`);
        const folder = path.join(root, ...one.path.split("/").filter(Boolean));
        if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${where} isn't there anymore.`);
        // a disk that isn't mounted can leave an empty folder: a backup of that would push the good ones out
        if (fs.readdirSync(folder).every((name) => name === TRASH_NAME)) throw new Error(`${where} is empty, so it wasn't backed up.`);
        return { paths: [""], root: folder, skip: [TRASH_NAME], name: this.nameOf(one) };
    }

    nameOf(one: Pick<Protected, "place" | "path">): string {
        return one.path === "" ? this.options.nameOf(one.place) : baseOf(one.path);
    }

    /** Backs a folder up from now on; the first one is made at once. */
    async protect(place: string, rel: string, everyHours: number, keep: number): Promise<Protected> {
        if (this.list.some((one) => one.place === place && one.path === rel)) throw new Error("That folder is backed up already.");
        check(everyHours, keep);
        const one: Protected = { id: randomBytes(8).toString("hex"), place, path: rel, disk: this.options.where(place)?.disk ?? null, everyHours, keep, next: this.now(), last: null };
        await this.save([...this.list, one]);
        this.arm();
        return one;
    }

    async change(id: string, change: { everyHours?: number; keep?: number }): Promise<void> {
        const was = this.find(id);
        const { everyHours = was.everyHours, keep = was.keep } = change;
        check(everyHours, keep);
        // counted from the last one; one that failed is tried again when it would have been
        const next = (one: Protected) => (everyHours !== one.everyHours && one.last?.error === null ? one.last.at + everyHours * HOUR : one.next);
        await this.set(id, (one) => ({ ...one, everyHours, keep, next: next(one) }));
        this.arm();
    }

    /** Stops backing a folder up; the backups it has stay. */
    async unprotect(id: string): Promise<void> {
        this.find(id);
        await this.save(this.list.filter((one) => one.id !== id));
        this.options.onProblem(id, "", null);
    }

    /** A place left Drive: nothing in it is backed up anymore, and the backups stay. */
    async unprotectPlace(place: string): Promise<void> {
        const gone = this.list.filter((one) => one.place === place);
        if (gone.length === 0) return;
        await this.save(this.list.filter((one) => one.place !== place));
        for (const { id } of gone) this.options.onProblem(id, "", null);
    }

    /** Files were renamed or moved: what is protected there goes along. */
    async moved(from: { place: string; path: string }, to: { place: string; path: string }): Promise<void> {
        const follows = (one: Protected) => one.place === from.place && (one.path === from.path || one.path.startsWith(`${from.path}/`));
        if (!this.list.some(follows)) return;
        await this.save(this.list.map((one) => (follows(one) ? { ...one, place: to.place, disk: this.options.where(to.place)?.disk ?? null, path: to.path + one.path.slice(from.path.length) } : one)));
    }

    /** Backs a folder up now, because someone asked; a `signal` that aborts stops it. */
    async backUp(id: string, signal?: AbortSignal): Promise<void> {
        this.find(id);
        await this.options.backups.create(id, null, signal);
        await this.set(id, (one) => ({ ...one, next: this.now() + one.everyHours * HOUR, last: { at: this.now(), error: null } }));
        this.options.onProblem(id, "", null);
    }

    /** Runs what is due now; resolves once it's over. */
    runDue(): Promise<void> {
        this.running ??= this.run().finally(() => {
            this.running = null;
        });
        return this.running;
    }

    private async run(): Promise<void> {
        for (const { id } of this.list.filter((one) => this.dueIn(one) <= 0)) {
            if (this.closed) return;
            const one = this.list.find((other) => other.id === id);
            // let go meanwhile, or on a disk that isn't here: it waits
            if (!one || this.rootOf(one) === null) continue;
            const name = this.nameOf(one);
            let error: string | null = null;
            let soon = false;
            try {
                await this.options.backups.create(id, ROUTINE_LABEL);
                error = await this.prune(id);
            } catch (err) {
                error = errorMessage(err);
                soon = true;
            }
            if (!this.list.some((other) => other.id === id)) continue;
            this.options.onProblem(id, `“${name}” couldn't be backed up`, error === null ? null : new Error(error));
            await this.set(id, (now) => ({ ...now, last: { at: this.now(), error }, next: this.now() + (soon ? Math.min(RETRY_MS, now.everyHours * HOUR) : now.everyHours * HOUR) }));
        }
    }

    /** Removes the scheduled backups beyond the newest few; why some couldn't be. */
    private async prune(id: string): Promise<string | null> {
        try {
            const keep = this.list.find((one) => one.id === id)?.keep;
            if (keep === undefined) return null;
            const old = (await this.options.backups.list(id))
                .filter((record) => record.label === ROUTINE_LABEL)
                .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
                .slice(keep);
            for (const record of old) await this.options.backups.delete(id, record.id);
            return null;
        } catch (err) {
            return `It was backed up, but older backups weren't removed: ${errorMessage(err)}`;
        }
    }

    /** the place's folder, while the disk it's on is the one that was there */
    private rootOf(one: Protected): string | null {
        const where = this.options.where(one.place);
        return where && where.disk?.id === one.disk?.id ? where.root : null;
    }

    /** One further off than its schedule was set by a clock that was wrong: it's due. */
    private dueIn(one: Protected): number {
        const wait = one.next - this.now();
        return wait > one.everyHours * HOUR ? 0 : wait;
    }

    private arm(): void {
        if (this.closed) return;
        if (this.timer) clearTimeout(this.timer);
        if (this.list.length === 0) return;
        // one whose disk isn't here is looked at again each time the timer wakes
        const due = Math.min(...this.list.filter((one) => this.rootOf(one) !== null).map((one) => this.dueIn(one)));
        this.timer = setTimeout(() => {
            this.runDue()
                // quiet: each failure is a problem the panel shows; this one is of saving how it went
                .catch((err) => console.error("[drive] how a scheduled backup went couldn't be saved:", err))
                .finally(() => this.arm());
        }, Math.max(1_000, Math.min(SLEEP_MS, due)));
        this.timer.unref?.();
    }

    private async set(id: string, change: (one: Protected) => Protected): Promise<void> {
        await this.save(this.list.map((one) => (one.id === id ? change(one) : one)));
    }

    private async save(list: Protected[]): Promise<void> {
        this.list = list;
        this.options.onChange(this.all());
        const text = `${JSON.stringify(list, null, 4)}\n`;
        const write = () => writeFileAtomic(this.options.saved, text);
        this.saving = this.saving.then(write, write);
        await this.saving;
    }
}

function check(everyHours: number, keep: number): void {
    if (!(BACKUP_HOURS as readonly number[]).includes(everyHours)) throw new Error(`Backups run every ${BACKUP_HOURS.join(", ")} hours.`);
    if (!Number.isInteger(keep) || keep < 1 || keep > KEPT_MAX) throw new Error(`Keep from 1 to ${KEPT_MAX} backups.`);
}
