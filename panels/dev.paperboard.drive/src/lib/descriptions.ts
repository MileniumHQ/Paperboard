// Search by description: a model looks at each photo on this computer once,
// and at the words of a search, and the photos nearest to the words are the
// ones found. It is off until someone turns it on, which every computer
// hears (`changed` says who heard last). On, a computer with photos downloads
// the model and describes them, the last one taken first, and each new one as
// it comes. Off, it deletes the model and all it described.
import fs from "node:fs";
import path from "node:path";
import { errorMessage } from "@mileniumhq/paperapi";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { DescriptionSearch, Photo, PhotoScore } from "./contract";
import { versionKey, type PhotoVersion } from "./pictures";
import { LEAST_SCORE } from "./relevant";
import { DIMENSIONS, MODEL_BYTES, MODEL_PACKAGES, NO_PICTURE, UNREAD, type DescribeJob, type ModelFiles } from "./searchModel";
import { JobError, type Thread } from "./thread";
import { likeness, type Vectors } from "./vectors";

/** the most photos one computer finds */
const MOST_FOUND = 1000;
/** how often it tells how far it is */
const TOLD_EVERY_MS = 1000;

interface Saved {
    on: boolean;
    changed: number;
    /** there may be something left to delete */
    leftover: boolean;
}

export const NOT_SEARCHING: DescriptionSearch = { on: false, changed: 0, step: "ready", done: 0, total: 0, error: null };

type Kind = keyof ModelFiles;
const KINDS = Object.keys(MODEL_PACKAGES) as Kind[];

export interface DescriptionsOptions {
    /** where whether it's on is kept */
    file: string;
    vectors: Vectors;
    thread: Thread<DescribeJob, Int8Array | Float32Array>;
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
    onChange: (state: DescriptionSearch) => void;
    /** what was turned off couldn't be deleted, with why; or it was (null) */
    onLeftover: (error: Error | null) => void;
}

export class Descriptions {
    private saved: Saved = { on: false, changed: 0, leftover: false };
    private saving: Promise<unknown> = Promise.resolve();
    private state = NOT_SEARCHING;
    private working: Promise<void> | null = null;
    private again = false;
    /** aborts when it's turned off, or Drive closes */
    private stop = new AbortController();
    private closed = false;

    constructor(private readonly options: DescriptionsOptions) {}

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

    /** Turns it on or off, unless it was changed later than that. */
    async set(on: boolean, changed: number): Promise<void> {
        const heard = await this.save((saved) => (changed > saved.changed ? { on, changed, leftover: saved.leftover || on } : null));
        if (!heard) return;
        this.stop.abort();
        this.stop = new AbortController();
        this.tell({ ...NOT_SEARCHING, on, changed });
        this.update();
    }

    /** Photos may have come or changed: describes the ones that are new. After a failure, it tries again. */
    update(): void {
        if (this.closed || (!this.saved.on && !this.saved.leftover)) return;
        this.again = true;
        this.working ??= this.work().finally(() => (this.working = null));
    }

    /** The photos of a place as they are: what others were described as goes. */
    keep(place: string, photos: readonly PhotoVersion[]): Promise<void> {
        return this.options.vectors.keep(place, new Set(photos.map(versionKey)));
    }

    /** The photos nearest to some words, the nearest first; those not described yet aren't among them. */
    async find(words: string): Promise<PhotoScore[]> {
        const model = this.saved.on ? await this.model() : null;
        if (!model) return [];
        // before the photos still waiting to be described
        const asked = (await this.options.thread.ask({ model, words }, "next")) as Float32Array;
        const found: PhotoScore[] = [];
        for (const [place, photos] of await this.byPlace()) {
            const described = await this.options.vectors.all(place);
            for (const photo of photos) {
                const numbers = described.get(versionKey(photo));
                const score = numbers ? likeness(numbers, asked) : 0;
                if (score >= LEAST_SCORE) found.push({ place, path: photo.path, score });
            }
        }
        return found.sort((a, b) => b.score - a.score).slice(0, MOST_FOUND);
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
                if (this.saved.on) await this.describe(signal);
                else await this.clear();
            } catch (err) {
                // turned off, or closed: that's no failure
                if (!signal.aborted) this.tell({ step: "failed", error: errorMessage(err) });
            }
        }
    }

    private async describe(signal: AbortSignal): Promise<void> {
        const places = await this.byPlace();
        const total = [...places.values()].reduce((sum, { length }) => sum + length, 0);
        const waiting: Photo[] = [];
        for (const [place, photos] of places) {
            const described = await this.options.vectors.all(place);
            waiting.push(...photos.filter((photo) => !described.has(versionKey(photo))));
        }
        // a computer without photos has no need of the model
        if (total === 0) return this.tell({ step: "ready", done: 0, total, error: null });
        const model = (await this.model()) ?? (await this.download(signal));
        signal.throwIfAborted();
        waiting.sort((a, b) => b.taken - a.taken);
        let done = total - waiting.length;
        let told = 0;
        for (const photo of waiting) {
            if (Date.now() - told > TOLD_EVERY_MS) {
                this.tell({ step: "describing", done, total, error: null });
                told = Date.now();
            }
            const numbers = await this.look(model, photo);
            signal.throwIfAborted();
            if (numbers) await this.options.vectors.add(photo.place, versionKey(photo), numbers);
            done++;
        }
        this.tell({ step: "ready", done, total, error: null });
    }

    /** What a photo is described as; null for one that can't be read just now, which waits for the next time. */
    private async look(model: ModelFiles, photo: Photo): Promise<Int8Array | null> {
        // quiet: it was moved, deleted or unplugged meanwhile
        const file = await this.options.open(photo).catch(() => null);
        if (!file) return null;
        try {
            const { full, orientation } = file;
            return (await this.options.thread.ask({ model, photo: full, orientation })) as Int8Array;
        } catch (err) {
            const about = err instanceof JobError ? err.about : null;
            if (about === UNREAD) return null;
            // it will never be found, and isn't tried again until it changes
            if (about === NO_PICTURE) return new Int8Array(DIMENSIONS);
            throw err;
        }
    }

    /** Where the model is; null while it isn't all here. */
    private async model(): Promise<ModelFiles | null> {
        const { packages } = this.options;
        const files = await Promise.all(
            KINDS.map(async (kind) => {
                const { name, file } = MODEL_PACKAGES[kind];
                return (await packages.isInstalled(name)) ? ([kind, path.join(await packages.getPath(name), "bin", file)] as const) : null;
            }),
        );
        return files.every((file) => file !== null) ? (Object.fromEntries(files) as ModelFiles) : null;
    }

    private async download(signal: AbortSignal): Promise<ModelFiles> {
        const { packages } = this.options;
        let before = 0;
        let told = 0;
        for (const { name, bytes } of KINDS.map((kind) => MODEL_PACKAGES[kind])) {
            signal.throwIfAborted();
            const tell = (loaded: number) => {
                if (signal.aborted || Date.now() - told < TOLD_EVERY_MS) return;
                told = Date.now();
                this.tell({ step: "downloading", done: before + loaded, total: MODEL_BYTES, error: null });
            };
            tell(0);
            if (!(await packages.isInstalled(name))) await packages.download(name, ({ bytesLoaded }) => tell(Math.min(bytes, bytesLoaded ?? 0)));
            before += bytes;
        }
        const model = await this.model();
        if (!model) throw new Error("The search model was downloaded, but isn't there.");
        return model;
    }

    /** Deletes what it made and what it downloaded. */
    private async clear(): Promise<void> {
        try {
            await this.options.vectors.clear();
            for (const { name } of Object.values(MODEL_PACKAGES)) await this.options.packages.release(name);
            // turned on again meanwhile, there will be something to delete another time
            await this.save((saved) => (saved.on ? null : { ...saved, leftover: false }));
            this.options.onLeftover(null);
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

    private tell(change: Partial<DescriptionSearch>): void {
        const next = { ...this.state, ...change };
        if ((Object.keys(next) as (keyof DescriptionSearch)[]).every((key) => next[key] === this.state[key])) return;
        this.state = next;
        this.options.onChange(next);
    }
}
