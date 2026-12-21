// Small pictures of photos, made on the computer that has them and kept on
// its disk: a page asks for what's on its screen, and gets a few kilobytes
// instead of the whole photo. They are drawn one at a time on a thread of
// their own (pictureWorker.ts), which ends once it has had nothing to do for
// a while: a big photo takes hundreds of megabytes to draw.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { PictureAnswer, PictureJob } from "../pictureWorker";

/** A tile of the timeline: sharp at the size a phone or a desktop shows one. */
export const TILE_EDGE = 400;
/** A whole photo for a screen, for one a browser can't draw itself. */
export const SCREEN_EDGE = 2560;

const IDLE_MS = 30_000;

interface Waiting {
    job: PictureJob;
    resolve: (jpeg: Uint8Array) => void;
    reject: (error: Error) => void;
}

export class Pictures {
    private worker: Worker | null = null;
    private readonly waiting: Waiting[] = [];
    private drawing: Waiting | null = null;
    private idle: ReturnType<typeof setTimeout> | null = null;
    private nextId = 0;
    private closed = false;

    /** `script` is the built or source pictureWorker. */
    constructor(private readonly script: URL) {}

    /** Draws a photo smaller, as a JPEG. */
    draw(job: Omit<PictureJob, "id">): Promise<Uint8Array> {
        if (this.closed) return Promise.reject(new Error("Drive is closing."));
        return new Promise((resolve, reject) => {
            this.waiting.push({ job: { ...job, id: this.nextId++ }, resolve, reject });
            this.next();
        });
    }

    /** Ends the thread; what waited is refused. */
    async close(): Promise<void> {
        this.closed = true;
        const stopped = new Error("Drive is closing.");
        this.drawing?.reject(stopped);
        for (const { reject } of this.waiting.splice(0)) reject(stopped);
        this.drawing = null;
        await this.end();
    }

    private next(): void {
        if (this.drawing) return;
        if (this.idle) clearTimeout(this.idle);
        this.idle = null;
        const next = this.waiting.shift();
        if (!next) {
            this.idle = setTimeout(() => void this.end(), IDLE_MS);
            this.idle.unref?.();
            return;
        }
        this.drawing = next;
        (this.worker ??= this.start()).postMessage(next.job);
    }

    private start(): Worker {
        const worker = new Worker(this.script);
        worker.unref();
        worker.on("message", (answer: PictureAnswer) => {
            if (this.worker !== worker || answer.id !== this.drawing?.job.id) return;
            if ("jpeg" in answer) this.finish((one) => one.resolve(answer.jpeg));
            else this.failed(new Error(answer.error));
        });
        worker.on("error", (err) => {
            if (this.worker === worker) this.failed(err instanceof Error ? err : new Error(String(err)));
        });
        worker.on("exit", (code) => {
            if (this.worker === worker) this.failed(new Error(`The picture's thread ended with code ${code}.`));
        });
        return worker;
    }

    private finish(answer: (one: Waiting) => void): void {
        const done = this.drawing;
        this.drawing = null;
        if (done) answer(done);
        this.next();
    }

    /** A decoder that failed may be left broken: the next photo gets a new thread. */
    private failed(error: Error): void {
        void this.end();
        this.finish((one) => one.reject(error));
    }

    private async end(): Promise<void> {
        if (this.idle) clearTimeout(this.idle);
        this.idle = null;
        const worker = this.worker;
        this.worker = null;
        await worker?.terminate();
    }
}

const hashOf = (...parts: (string | number)[]) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 32);

/** A photo as it is now: another version of it has another tile. */
export interface TileOf {
    path: string;
    size: number;
    modified: number;
}

/** The tiles drawn so far, in a folder of the panel's data with one for each place. */
export class Tiles {
    /** the ones being drawn: two windows asking for one share it */
    private readonly drawing = new Map<string, Promise<Uint8Array>>();

    constructor(
        private readonly dir: string,
        private readonly pictures: Pictures,
    ) {}

    private folder = (place: string) => path.join(this.dir, hashOf(place));
    private name = ({ path: file, size, modified }: TileOf) => `${hashOf(file, size, modified)}.jpg`;

    /** The tile of a photo, `full` on this disk: the one kept, or a new one. */
    async get(place: string, of: TileOf, full: string, orientation: number): Promise<Uint8Array> {
        const file = path.join(this.folder(place), this.name(of));
        const drawing = this.drawing.get(file);
        if (drawing) return drawing;
        const made = this.keptOrDrawn(file, full, orientation).finally(() => this.drawing.delete(file));
        this.drawing.set(file, made);
        return made;
    }

    private async keptOrDrawn(file: string, full: string, orientation: number): Promise<Uint8Array> {
        try {
            return await fs.promises.readFile(file);
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
        }
        const jpeg = await this.pictures.draw({ file: full, shape: "square", edge: TILE_EDGE, orientation });
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await writeFileAtomic(file, jpeg);
        return jpeg;
    }

    /** Removes the tiles of a place's photos that went or changed. */
    async sweep(place: string, photos: Iterable<TileOf>): Promise<void> {
        const dir = this.folder(place);
        const kept = new Set([...photos].map(this.name));
        const names = await fs.promises.readdir(dir).catch((err: NodeJS.ErrnoException) => {
            if (err.code === "ENOENT") return [];
            throw err;
        });
        for (const name of names) if (name.endsWith(".jpg") && !kept.has(name)) await fs.promises.rm(path.join(dir, name), { force: true });
    }

    /** Removes every tile of a place. */
    forget(place: string): Promise<void> {
        return fs.promises.rm(this.folder(place), { recursive: true, force: true });
    }
}
