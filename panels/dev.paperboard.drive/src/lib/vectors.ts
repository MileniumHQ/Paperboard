// What photos were described as, kept on the disk of the computer that has
// them: a file for each place, of records all as long. A record is what the
// version of the photo is known by (versionKey) and its numbers, so another
// is only added at the end, and one cut short by a stop is written over.
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { placeName } from "./pictures";
import { DIMENSIONS } from "./searchModel";

const KEY_BYTES = 16;
const RECORD_BYTES = KEY_BYTES + DIMENSIONS;

const recordOf = (key: string, numbers: Int8Array) => Buffer.concat([Buffer.from(key, "hex"), new Uint8Array(numbers.buffer, numbers.byteOffset, numbers.length)]);

export class Vectors {
    private work: Promise<unknown> = Promise.resolve();

    constructor(private readonly dir: string) {}

    private file = (place: string) => path.join(this.dir, placeName(place));

    /** Each photo described in a place, by its version's key; one that holds no picture has only zeros. */
    all(place: string): Promise<Map<string, Int8Array>> {
        return this.queue(() => this.read(place));
    }

    add(place: string, key: string, numbers: Int8Array): Promise<void> {
        return this.queue(async () => {
            const record = recordOf(key, numbers);
            if (record.length !== RECORD_BYTES) throw new Error("A photo's description isn't as long as it should be.");
            await fs.promises.mkdir(this.dir, { recursive: true });
            const handle = await fs.promises.open(this.file(place), fs.constants.O_RDWR | fs.constants.O_CREAT);
            try {
                const { size } = await handle.stat();
                await handle.write(record, 0, record.length, size - (size % RECORD_BYTES));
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
            else await writeFileAtomic(this.file(place), Buffer.concat(kept.map(([key, numbers]) => recordOf(key, numbers))));
        });
    }

    /** Removes them all. */
    clear(): Promise<void> {
        return this.queue(() => fs.promises.rm(this.dir, { recursive: true, force: true }));
    }

    private async read(place: string): Promise<Map<string, Int8Array>> {
        const bytes = await fs.promises.readFile(this.file(place)).catch((err: NodeJS.ErrnoException) => {
            if (err.code === "ENOENT") return Buffer.alloc(0);
            throw err;
        });
        const found = new Map<string, Int8Array>();
        for (let at = 0; at + RECORD_BYTES <= bytes.length; at += RECORD_BYTES) {
            found.set(bytes.toString("hex", at, at + KEY_BYTES), new Int8Array(bytes.buffer, bytes.byteOffset + at + KEY_BYTES, DIMENSIONS));
        }
        return found;
    }

    private queue<T>(job: () => Promise<T>): Promise<T> {
        const run = this.work.then(job);
        this.work = run.catch(() => {}); // quiet: told to whoever asked
        return run;
    }
}

/** How near a photo is to some words, from -1 to 1. */
export function likeness(photo: Int8Array, words: Float32Array): number {
    let both = 0;
    let ofPhoto = 0;
    let ofWords = 0;
    for (let i = 0; i < DIMENSIONS; i++) {
        both += photo[i]! * words[i]!;
        ofPhoto += photo[i]! ** 2;
        ofWords += words[i]! ** 2;
    }
    return ofPhoto === 0 ? 0 : both / Math.sqrt(ofPhoto * ofWords);
}
