// Small pictures of photos, made on the computer that has them and kept on
// its disk: a page asks for what's on its screen, and gets a few kilobytes
// instead of the whole photo. They are drawn on a thread (pictureWorker.ts).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { Part, PictureJob } from "../pictureWorker";
import type { Thread } from "./thread";

/** A tile of the timeline: sharp at the size a phone or a desktop shows one. */
export const TILE_EDGE = 400;
/** Someone's face, for the circle they're shown in. */
const FACE_TILE_EDGE = 200;
/** A whole photo for a screen, for one a browser can't draw itself. */
export const SCREEN_EDGE = 2560;

export type Pictures = Thread<PictureJob, Uint8Array>;

const KEY_LENGTH = 32;
const hashOf = (...parts: (string | number)[]) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, KEY_LENGTH);

/** A photo as it is now. */
export interface PhotoVersion {
    path: string;
    size: number;
    modified: number;
}
/** What one version of a photo is known by in its place: 32 hex digits, others once it changes. */
export const versionKey = ({ path: file, size, modified }: PhotoVersion) => hashOf(file, size, modified);
/** What is made of a place's photos is kept in a folder or file of this name. */
export const placeName = (place: string) => hashOf(place);

/** The tiles drawn so far, in a folder of the panel's data with one for each place. */
export class Tiles {
    /** the ones being drawn: two windows asking for one share it */
    private readonly drawing = new Map<string, Promise<Uint8Array>>();

    constructor(
        private readonly dir: string,
        private readonly pictures: Pictures,
    ) {}

    private folder = (place: string) => path.join(this.dir, placeName(place));

    /** The tile of a photo, `full` on this disk, or of a face in it: the one kept, or a new one. */
    async get(place: string, of: PhotoVersion, full: string, orientation: number, part?: { face: number; box: Part }): Promise<Uint8Array> {
        const file = path.join(this.folder(place), `${versionKey(of)}${part ? `-${part.face}` : ""}.jpg`);
        const drawing = this.drawing.get(file);
        if (drawing) return drawing;
        const made = this.keptOrDrawn(file, { file: full, orientation, ...(part ? { shape: "part", part: part.box, edge: FACE_TILE_EDGE } : { shape: "square", edge: TILE_EDGE }) }).finally(() => this.drawing.delete(file));
        this.drawing.set(file, made);
        return made;
    }

    private async keptOrDrawn(file: string, job: PictureJob): Promise<Uint8Array> {
        try {
            return await fs.promises.readFile(file);
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
        }
        const jpeg = await this.pictures.ask(job);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await writeFileAtomic(file, jpeg);
        return jpeg;
    }

    /** Removes the tiles of a place's photos that went or changed. */
    async sweep(place: string, photos: Iterable<PhotoVersion>): Promise<void> {
        const dir = this.folder(place);
        const kept = new Set([...photos].map(versionKey));
        const names = await fs.promises.readdir(dir).catch((err: NodeJS.ErrnoException) => {
            if (err.code === "ENOENT") return [];
            throw err;
        });
        for (const name of names) if (name.endsWith(".jpg") && !kept.has(name.slice(0, KEY_LENGTH))) await fs.promises.rm(path.join(dir, name), { force: true });
    }

    /** Removes every tile of a place. */
    forget(place: string): Promise<void> {
        return fs.promises.rm(this.folder(place), { recursive: true, force: true });
    }
}
