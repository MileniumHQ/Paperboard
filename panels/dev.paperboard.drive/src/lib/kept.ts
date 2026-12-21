// Things in Drive's places kept in a file of the panel's data, such as the
// recent files, the starred ones and the albums. Changes are made one at a
// time, from what the one before left, and a change counts only once it's
// written. A file that can't be read is never saved over: changes fail with
// why until it can be read again.
import fs from "node:fs";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { DriveEntry } from "./contract";
import type { Drive } from "./drive";
import { t } from "../lang";

export interface Kept {
    place: string;
    path: string;
}

export class KeptList<T> {
    private kept: T[] = [];
    /** why the file can't be read, while it can't */
    private unread: Error | null = null;
    private queue: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly options: {
            file: string;
            /** what people read when it still can't be read: its file, and why */
            cannotRead: (file: string, error: string) => string;
            /** what people read when reading it just failed: its file, and why */
            unreadIn: (file: string, error: string) => string;
            isKept: (one: unknown) => one is T;
            /** what one is known by: of two with the same key, the later one goes */
            key: (one: T) => string;
            /** the file can't be read, with why; or it can again (null) */
            onUnread?: (error: Error | null) => void;
        },
    ) {}

    /** Reads the file; one that isn't there yet holds nothing. Throws why it can't be read. */
    async open(): Promise<void> {
        let text: string;
        try {
            text = await fs.promises.readFile(this.options.file, "utf8");
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") return this.failed(err);
            text = "[]";
        }
        let saved: unknown;
        try {
            saved = JSON.parse(text);
        } catch (err) {
            return this.failed(err);
        }
        if (!Array.isArray(saved) || !saved.every(this.options.isKept)) return this.failed(new Error(t("errors.notAList")));
        this.kept = saved;
        if (this.unread) {
            this.unread = null;
            this.options.onUnread?.(null);
        }
    }

    /** Whether the file can't be read just now. */
    get unreadable(): boolean {
        return this.unread !== null;
    }

    /** Starts over from nothing, saving over a file that couldn't be read: for what is only a convenience. */
    forgetUnread(): void {
        this.unread = null;
        this.kept = [];
    }

    /** What is kept, the newest first, once the changes asked for so far are written. */
    async all(): Promise<readonly T[]> {
        await this.queue;
        await this.readable();
        return this.kept;
    }

    /** Changes what is kept; whether anything changed. */
    change(change: (kept: readonly T[]) => T[]): Promise<boolean> {
        const run = this.queue.then(async () => {
            await this.readable();
            const seen = new Set<string>();
            const next = change(this.kept).filter((one) => {
                const key = this.options.key(one);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
            if (next.length === this.kept.length && next.every((one, i) => JSON.stringify(one) === JSON.stringify(this.kept[i]))) return false;
            await writeFileAtomic(this.options.file, JSON.stringify(next));
            this.kept = next;
            return true;
        });
        // the next change waits for this one, whether it worked or not: its caller hears how it went
        this.queue = run.catch(() => {}); // quiet: told to the caller of `change`
        return run;
    }

    /** It's read again first, in case it was mended. */
    private async readable(): Promise<void> {
        if (this.unread) await this.open().catch(() => {}); // quiet: the error is the one below
        if (this.unread) throw new Error(this.options.cannotRead(this.options.file, this.unread.message));
    }

    private failed(err: unknown): never {
        this.unread = err instanceof Error ? err : new Error(String(err));
        this.options.onUnread?.(this.unread);
        throw new Error(this.options.unreadIn(this.options.file, this.unread.message), { cause: err });
    }
}

/** The kept ones that are there, each with its entry. `drive` opens a place, or answers null while it isn't here. */
export async function present<T extends Kept>(kept: readonly T[], drive: (place: string) => Promise<Drive | null>): Promise<(T & { entry: DriveEntry })[]> {
    const found = await Promise.all(
        kept.map(async (one) => {
            const on = await drive(one.place);
            // quiet: one that was moved or deleted some other way isn't shown
            const entry: DriveEntry | null = on && (await on.stat(one.path).catch(() => null));
            return entry ? { ...one, entry } : null;
        }),
    );
    return found.filter((one) => one !== null);
}
