// The files and folders given a star, kept in the panel's data: where each
// is, the last one starred first. A star follows what it's on when it is
// renamed or moved within its place, and goes when that is deleted for good.
// One in the trash, or on a disk that's out, is left out of the list until
// it's back.
import fs from "node:fs";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { DriveEntry, Starred } from "./contract";
import type { Drive } from "./drive";

interface Kept {
    place: string;
    path: string;
}

const isKept = (one: unknown): one is Kept => {
    const { place, path } = (one ?? {}) as Partial<Kept>;
    return typeof place === "string" && typeof path === "string";
};

/** Whether `path` is `top` or inside it. */
const under = (path: string, top: string) => path === top || path.startsWith(`${top}/`);

export class Stars {
    private kept: Kept[] = [];
    private saving: Promise<void> = Promise.resolve();

    constructor(private readonly file: string) {}

    async open(): Promise<void> {
        let text: string;
        try {
            text = await fs.promises.readFile(this.file, "utf8");
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
            throw err;
        }
        const saved = JSON.parse(text) as unknown;
        if (!Array.isArray(saved) || !saved.every(isKept)) throw new Error(`The starred files in ${this.file} can't be read.`);
        this.kept = saved;
    }

    /** Gives files and folders a star, or takes it away. Whether anything changed. */
    set(place: string, paths: readonly string[], starred: boolean): Promise<boolean> {
        const others = this.kept.filter((one) => !(one.place === place && paths.includes(one.path)));
        return this.save(starred ? [...paths.map((path) => ({ place, path })), ...others] : others);
    }

    /** What was at `from` is at `to` now: its star, and the stars of what it holds, go along. */
    moved(from: Kept, to: Kept): Promise<boolean> {
        return this.save(this.kept.map((one) => (one.place === from.place && under(one.path, from.path) ? { place: to.place, path: to.path + one.path.slice(from.path.length) } : one)));
    }

    /** These were deleted for good, with all they held. */
    deleted(place: string, paths: readonly string[]): Promise<boolean> {
        return this.save(this.kept.filter((one) => !(one.place === place && paths.some((path) => under(one.path, path)))));
    }

    /** The ones that are there. `drive` opens a place, or answers null while it isn't here. */
    async list(drive: (place: string) => Promise<Drive | null>): Promise<Starred[]> {
        const found = await Promise.all(
            this.kept.map(async ({ place, path }): Promise<Starred | null> => {
                const on = await drive(place);
                // quiet: one in the trash, or gone some other way, isn't shown
                const entry: DriveEntry | null = on && (await on.stat(path).catch(() => null));
                return entry ? { place, entry } : null;
            }),
        );
        return found.filter((one) => one !== null);
    }

    private async save(next: Kept[]): Promise<boolean> {
        const same = next.length === this.kept.length && next.every((one, i) => one.place === this.kept[i]!.place && one.path === this.kept[i]!.path);
        if (same) return false;
        this.kept = next;
        const text = JSON.stringify(next);
        this.saving = this.saving.then(
            () => writeFileAtomic(this.file, text),
            () => writeFileAtomic(this.file, text), // quiet: the save before told its own caller
        );
        await this.saving;
        return true;
    }
}
