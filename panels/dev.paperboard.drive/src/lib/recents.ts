// The files that were opened or came in through Drive, the last one first:
// where each is, kept in the panel's data. Ones that are gone are left out,
// and come back with the disk they're on.
import fs from "node:fs";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { DriveEntry, Recent } from "./contract";
import type { Drive } from "./drive";

const KEPT = 100;

interface Kept {
    place: string;
    path: string;
    /** ms since the epoch */
    at: number;
}

const isKept = (one: unknown): one is Kept => {
    const { place, path, at } = (one ?? {}) as Partial<Kept>;
    return typeof place === "string" && typeof path === "string" && typeof at === "number";
};

export class Recents {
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
        if (!Array.isArray(saved) || !saved.every(isKept)) throw new Error(`The recent files in ${this.file} can't be read.`);
        this.kept = saved;
    }

    /** Files were opened, or came in. */
    async add(place: string, paths: readonly string[], at = Date.now()): Promise<void> {
        const isNew = (one: Kept) => one.place === place && paths.includes(one.path);
        this.kept = [...paths.map((path) => ({ place, path, at })), ...this.kept.filter((one) => !isNew(one))].slice(0, KEPT);
        const text = JSON.stringify(this.kept);
        this.saving = this.saving.then(
            () => writeFileAtomic(this.file, text),
            () => writeFileAtomic(this.file, text), // quiet: the save before told its own caller
        );
        await this.saving;
    }

    /** The ones that are there. `drive` opens a place, or answers null while it isn't here. */
    async list(drive: (place: string) => Promise<Drive | null>): Promise<Recent[]> {
        const found = await Promise.all(
            this.kept.map(async ({ place, path, at }): Promise<Recent | null> => {
                const on = await drive(place);
                // quiet: one that was moved or deleted isn't recent anymore
                const entry: DriveEntry | null = on && (await on.stat(path).catch(() => null));
                return entry?.kind === "file" ? { place, at, entry } : null;
            }),
        );
        return found.filter((one) => one !== null);
    }
}
