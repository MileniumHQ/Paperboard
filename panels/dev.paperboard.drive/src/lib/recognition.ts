// Recognizing what's in photos: models look at each photo on this computer
// once, and what they make of it is kept as numbers. A search finds the
// photos nearest to its words by those, the topics their photos, and people
// and pets are told apart (people.ts). It is off until someone turns it on,
// which every computer hears (`changed` says who heard last). On, a computer
// with photos downloads the models and looks at them, the last one taken
// first, and at each new one as it comes. Off, it deletes the models and all
// that was made with them.
import fs from "node:fs";
import path from "node:path";
import { errorMessage } from "@mileniumhq/paperapi";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { Seen } from "../recognizeWorker";
import type { Photo, PhotoScore, Recognition as RecognitionState, Topic } from "./contract";
import type { People } from "./people";
import { versionKey, type PhotoVersion } from "./pictures";
import { NO_PICTURE, PACKAGES, PACKAGES_BYTES, UNREAD, type RecognizeFiles, type RecognizeJob } from "./recognizeModels";
import type { Records } from "./records";
import { LEAST_SCORE } from "./relevant";
import { DIMENSIONS } from "./searchModel";
import { JobError, type Thread } from "./thread";
import { topicsOf } from "./topics";

/** the most photos one computer finds */
const MOST_FOUND = 1000;
/** how often it tells how far it is */
const TOLD_EVERY_MS = 1000;
/** how often it tells of what it found, which has every page ask for it all */
const FOUND_EVERY_MS = 15_000;

interface Saved {
    on: boolean;
    changed: number;
    /** there may be something left to delete */
    leftover: boolean;
}

export const NOT_RECOGNIZING: RecognitionState = { on: false, changed: 0, step: "ready", done: 0, total: 0, error: null };

type Kind = keyof RecognizeFiles;
const KINDS = Object.keys(PACKAGES) as Kind[];

/** The numbers a photo was described by, as they're kept. */
const numbersOf = (record: Buffer) => new Int8Array(record.buffer, record.byteOffset, record.length);

export interface RecognitionOptions {
    /** where whether it's on is kept */
    file: string;
    /** what each photo was described as; one that holds no picture has only zeros */
    descriptions: Records;
    people: Pick<People, "add" | "keep" | "clear">;
    thread: Thread<RecognizeJob, Seen | Float32Array>;
    packages: {
        isInstalled(name: string): Promise<boolean>;
        download(name: string, onProgress: (progress: { bytesLoaded?: number }) => void): Promise<string>;
        getPath(name: string): Promise<string>;
        release(name: string): Promise<void>;
    };
    /** the photos that are here now, the last one taken first */
    photos: () => Promise<readonly Photo[]>;
    /** a photo's file, and how its pixels are turned */
    open: (photo: Photo) => Promise<{ full: string; orientation: number }>;
    onChange: (state: RecognitionState) => void;
    /** photos were looked at, or what was made of them went */
    onFound: () => void;
    /** what was turned off couldn't be deleted, with why; or it was (null) */
    onLeftover: (error: Error | null) => void;
}

export class Recognition {
    private saved: Saved = { on: false, changed: 0, leftover: false };
    private saving: Promise<unknown> = Promise.resolve();
    private state = NOT_RECOGNIZING;
    private working: Promise<void> | null = null;
    private again = false;
    /** aborts when it's turned off, or Drive closes */
    private stop = new AbortController();
    private closed = false;

    constructor(private readonly options: RecognitionOptions) {}

    /** Reads whether it's on, and goes on from there. */
    async open(): Promise<void> {
        const text = await fs.promises.readFile(this.options.file, "utf8").catch((err: NodeJS.ErrnoException) => {
            if (err.code === "ENOENT") return null;
            throw err;
        });
        if (text !== null) this.saved = JSON.parse(text) as Saved;
        this.tell({ on: this.saved.on, changed: this.saved.changed });
        this.update();
    }

    /** When it was last turned on or off. */
    get changed(): number {
        return this.saved.changed;
    }

    /** Turns it on or off, unless it was changed later than that. */
    async set(on: boolean, changed: number): Promise<void> {
        const heard = await this.save((saved) => (changed > saved.changed ? { on, changed, leftover: saved.leftover || on } : null));
        if (!heard) return;
        this.stop.abort();
        this.stop = new AbortController();
        this.tell({ ...NOT_RECOGNIZING, on, changed });
        this.update();
    }

    /** Photos may have come or changed: looks at the ones that are new. After a failure, it tries again. */
    update(): void {
        if (this.closed || (!this.saved.on && !this.saved.leftover)) return;
        this.again = true;
        this.working ??= this.work().finally(() => (this.working = null));
    }

    /** The photos of a place as they are: what was made of others goes. */
    async keep(place: string, photos: readonly PhotoVersion[]): Promise<void> {
        await this.options.descriptions.keep(place, new Set(photos.map(versionKey)));
        await this.options.people.keep(place, photos);
    }

    /** The photos nearest to some words, the nearest first; those not looked at yet aren't among them. */
    async find(words: string): Promise<PhotoScore[]> {
        const files = this.saved.on ? await this.files() : null;
        if (!files) return [];
        // before the photos still waiting to be looked at
        const asked = (await this.options.thread.ask({ files, words }, "next")) as Float32Array;
        const found: PhotoScore[] = [];
        await this.each((photo, numbers) => {
            const score = likeness(numbers, asked);
            if (score >= LEAST_SCORE) found.push({ place: photo.place, path: photo.path, score });
        });
        return found.sort((a, b) => b.score - a.score).slice(0, MOST_FOUND);
    }

    /** The photos looked at so far that show each topic. */
    async topics(): Promise<{ topic: Topic; photos: { place: string; path: string }[] }[]> {
        const found = new Map<Topic, { place: string; path: string }[]>();
        await this.each(({ place, path: file, kinds }, numbers) => {
            for (const topic of topicsOf(numbers)) {
                // a screenshot is mostly text, and has its own collection
                if (topic === "documents" && kinds.includes("screenshot")) continue;
                const of = found.get(topic) ?? [];
                of.push({ place, path: file });
                found.set(topic, of);
            }
        });
        return [...found].map(([topic, photos]) => ({ topic, photos }));
    }

    /** Goes through the photos that were described. */
    private async each(heard: (photo: Photo, numbers: Int8Array) => void): Promise<void> {
        for (const [place, photos] of await this.byPlace()) {
            const described = await this.options.descriptions.all(place);
            for (const photo of photos) {
                const [record] = described.get(versionKey(photo)) ?? [];
                if (record) heard(photo, numbersOf(record));
            }
        }
    }

    /** Changes what is kept, unless `change` has nothing to change; whether it did. */
    private save(change: (saved: Saved) => Saved | null): Promise<boolean> {
        const run = this.saving.then(async () => {
            const next = change(this.saved);
            if (!next) return false;
            await writeFileAtomic(this.options.file, JSON.stringify(next));
            this.saved = next;
            return true;
        });
        this.saving = run.catch(() => {}); // quiet: told to whoever asked
        return run;
    }

    async close(): Promise<void> {
        this.closed = true;
        this.stop.abort();
        await this.options.thread.close();
    }

    private async work(): Promise<void> {
        while (this.again && !this.closed) {
            this.again = false;
            const { signal } = this.stop;
            try {
                if (this.saved.on) await this.lookAll(signal);
                else await this.clear();
            } catch (err) {
                // turned off, or closed: that's no failure
                if (!signal.aborted) this.tell({ step: "failed", error: errorMessage(err) });
            }
        }
    }

    private async lookAll(signal: AbortSignal): Promise<void> {
        const places = await this.byPlace();
        const total = [...places.values()].reduce((sum, { length }) => sum + length, 0);
        const waiting: Photo[] = [];
        for (const [place, photos] of places) {
            const described = await this.options.descriptions.all(place);
            waiting.push(...photos.filter((photo) => !described.has(versionKey(photo))));
        }
        // a computer without photos has no need of the models
        if (total === 0) return this.tell({ step: "ready", done: 0, total, error: null });
        const files = (await this.files()) ?? (await this.download(signal));
        signal.throwIfAborted();
        waiting.sort((a, b) => b.taken - a.taken);
        let done = total - waiting.length;
        let told = 0;
        let toldFound = Date.now();
        for (const photo of waiting) {
            if (Date.now() - told > TOLD_EVERY_MS) {
                this.tell({ step: "looking", done, total, error: null });
                told = Date.now();
            }
            const seen = await this.look(files, photo);
            signal.throwIfAborted();
            if (seen) {
                // its description comes last: with it, the photo counts as looked at
                await this.options.people.add(photo.place, photo, seen.faces);
                await this.options.descriptions.add(photo.place, versionKey(photo), [new Uint8Array(seen.numbers.buffer)]);
            }
            done++;
            if (Date.now() - toldFound > FOUND_EVERY_MS) {
                this.options.onFound();
                toldFound = Date.now();
            }
        }
        if (waiting.length > 0) this.options.onFound();
        this.tell({ step: "ready", done, total, error: null });
    }

    /** What a photo shows; null for one that can't be read just now, which waits for the next time. */
    private async look(files: RecognizeFiles, photo: Photo): Promise<Seen | null> {
        // quiet: it was moved, deleted or unplugged meanwhile
        const file = await this.options.open(photo).catch(() => null);
        if (!file) return null;
        try {
            const { full, orientation } = file;
            return (await this.options.thread.ask({ files, photo: full, orientation })) as Seen;
        } catch (err) {
            const about = err instanceof JobError ? err.about : null;
            if (about === UNREAD) return null;
            // it will never be found, and isn't tried again until it changes
            if (about === NO_PICTURE) return { numbers: new Int8Array(DIMENSIONS), faces: [] };
            throw err;
        }
    }

    /** Where the models are; null while they aren't all here. */
    private async files(): Promise<RecognizeFiles | null> {
        const { packages } = this.options;
        const files = await Promise.all(
            KINDS.map(async (kind) => {
                const { name, file } = PACKAGES[kind];
                return (await packages.isInstalled(name)) ? ([kind, path.join(await packages.getPath(name), "bin", file)] as const) : null;
            }),
        );
        return files.every((file) => file !== null) ? (Object.fromEntries(files) as RecognizeFiles) : null;
    }

    private async download(signal: AbortSignal): Promise<RecognizeFiles> {
        const { packages } = this.options;
        let before = 0;
        let told = 0;
        for (const { name, bytes } of KINDS.map((kind) => PACKAGES[kind])) {
            signal.throwIfAborted();
            const tell = (loaded: number) => {
                if (signal.aborted || Date.now() - told < TOLD_EVERY_MS) return;
                told = Date.now();
                this.tell({ step: "downloading", done: before + loaded, total: PACKAGES_BYTES, error: null });
            };
            tell(0);
            if (!(await packages.isInstalled(name))) await packages.download(name, ({ bytesLoaded }) => tell(Math.min(bytes, bytesLoaded ?? 0)));
            before += bytes;
        }
        const files = await this.files();
        if (!files) throw new Error("The models were downloaded, but aren't there.");
        return files;
    }

    /** Deletes what it made and what it downloaded. */
    private async clear(): Promise<void> {
        try {
            await this.options.descriptions.clear();
            await this.options.people.clear();
            for (const { name } of Object.values(PACKAGES)) await this.options.packages.release(name);
            // turned on again meanwhile, there will be something to delete another time
            await this.save((saved) => (saved.on ? null : { ...saved, leftover: false }));
            this.options.onLeftover(null);
            this.options.onFound();
        } catch (err) {
            // the next start of Drive tries again
            this.options.onLeftover(err instanceof Error ? err : new Error(String(err)));
        }
    }

    private async byPlace(): Promise<Map<string, Photo[]>> {
        const places = new Map<string, Photo[]>();
        for (const photo of await this.options.photos()) {
            const of = places.get(photo.place);
            if (of) of.push(photo);
            else places.set(photo.place, [photo]);
        }
        return places;
    }

    private tell(change: Partial<RecognitionState>): void {
        const next = { ...this.state, ...change };
        if ((Object.keys(next) as (keyof RecognitionState)[]).every((key) => next[key] === this.state[key])) return;
        this.state = next;
        this.options.onChange(next);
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
