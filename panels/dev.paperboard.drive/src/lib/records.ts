// What was made out of photos, kept on the disk of the computer that has
// them: a file for each place, of records all as long. A record begins with
// what the version of the photo is known by (versionKey), so another is only
// added at the end, and one cut short by a stop is written over.
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { placeName } from "./pictures";

const KEY_BYTES = 16;

export class Records {
    private work: Promise<unknown> = Promise.resolve();

    /** `bytes` is how long each is after its key. */
    constructor(
        private readonly dir: string,
        private readonly bytes: number,
    ) {}

    private file = (place: string) => path.join(this.dir, placeName(place));
    private get length() {
        return KEY_BYTES + this.bytes;
    }

    /** The records of a place's photos, by the version's key, in the order they were added. */
    all(place: string): Promise<Map<string, Buffer[]>> {
        return this.queue(() => this.read(place));
    }

    /** Adds what was made out of one photo, all of it at once. */
    add(place: string, key: string, records: readonly Uint8Array[]): Promise<void> {
        return this.queue(async () => {
            if (records.length === 0) return;
            const added = Buffer.concat(records.flatMap((record) => [Buffer.from(key, "hex"), record]));
            if (added.length !== records.length * this.length) throw new Error("What was made out of a photo isn't as long as it should be.");
            await fs.promises.mkdir(this.dir, { recursive: true });
            const handle = await fs.promises.open(this.file(place), fs.constants.O_RDWR | fs.constants.O_CREAT);
            try {
                const { size } = await handle.stat();
                await handle.write(added, 0, added.length, size - (size % this.length));
            } finally {
                await handle.close();
            }
        });
    }

    /** Lets go of the photos of a place that aren't among these. */
    keep(place: string, keys: ReadonlySet<string>): Promise<void> {
        return this.queue(async () => {
            const known = await this.read(place);
            const kept = [...known].filter(([key]) => keys.has(key));
            if (kept.length === known.size) return;
            if (kept.length === 0) await fs.promises.rm(this.file(place), { force: true });
            else await writeFileAtomic(this.file(place), Buffer.concat(kept.flatMap(([key, records]) => records.flatMap((record) => [Buffer.from(key, "hex"), record]))));
        });
    }

    /** Removes them all. */
    clear(): Promise<void> {
        return this.queue(() => fs.promises.rm(this.dir, { recursive: true, force: true }));
    }

    private async read(place: string): Promise<Map<string, Buffer[]>> {
        const bytes = await fs.promises.readFile(this.file(place)).catch((err: NodeJS.ErrnoException) => {
            if (err.code === "ENOENT") return Buffer.alloc(0);
            throw err;
        });
        const found = new Map<string, Buffer[]>();
        for (let at = 0; at + this.length <= bytes.length; at += this.length) {
            const key = bytes.toString("hex", at, at + KEY_BYTES);
            const record = bytes.subarray(at + KEY_BYTES, at + this.length);
            const of = found.get(key);
            if (of) of.push(record);
            else found.set(key, [record]);
        }
        return found;
    }

    private queue<T>(job: () => Promise<T>): Promise<T> {
        const run = this.work.then(job);
        this.work = run.catch(() => {}); // quiet: told to whoever asked
        return run;
    }
}
