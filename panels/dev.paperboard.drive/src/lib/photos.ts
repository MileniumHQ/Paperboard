// The photos in the places of this computer, and when each was taken: what
// the Photos timeline shows. The places are looked through when a page opens
// Photos, and a photo is read only when it's new or changed, so a second
// look takes a moment. What was found is kept in the panel's data; it can
// always be found again, so a file that can't be read is only begun anew.
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { nearestCity } from "./cities";
import { baseOf, parentOf, wallClock, type Photo } from "./contract";
import type { Drive } from "./drive";
import { dateInName, isPhotoName, kindsOf, readPhotoInfo, type PhotoInfo } from "./photoInfo";

/** Smaller than this on its shorter side is an icon or a texture, not a photo. */
const SMALLEST = 320;
/** how many files are read at once */
const READS_AT_ONCE = 8;
/** how often a look under way tells what it has found so far */
const TOLD_EVERY_MS = 2000;
/** a place not seen for this long (a disk that never came back) is forgotten */
const FORGOTTEN_MS = 90 * 24 * 60 * 60_000;
/** folders of other programs' files, whose pictures aren't anyone's photos */
const NOT_PHOTOS = new Set(["node_modules", "__pycache__", "$RECYCLE.BIN", "System Volume Information"]);

type KnownPhoto = Omit<PhotoInfo, "at"> & Pick<Photo, "taken" | "added" | "at">;

/** What is known of a file with a photo's name; `photo` is null for one that isn't one. */
interface Known {
    size: number;
    modified: number;
    photo: KnownPhoto | null;
}
const photoOf = (place: string, file: string, size: number, modified: number, { orientation: _, ...photo }: KnownPhoto): Photo => ({ place, path: file, size, modified, ...photo });

interface PlacePhotos {
    /** when it was last looked through */
    seen: number;
    files: Map<string, Known>;
    /** its folders, once it was looked through since Drive started */
    folders: Set<string> | null;
}

/** Goes up when more is read of a photo, or the cities change: all are read again then. */
const VERSION = 1;
interface Saved {
    version: typeof VERSION;
    places: { id: string; seen: number; files: [string, Known][] }[];
}

export interface OpenPlace {
    place: string;
    drive: Drive;
}

export class Photos {
    private readonly places = new Map<string, PlacePhotos>();
    /** one look at a time: what is asked meanwhile waits */
    private work: Promise<unknown> = Promise.resolve();
    private looking: Promise<void> | null = null;

    constructor(
        private readonly options: {
            file: string;
            /** the places that are here now */
            here: () => Promise<OpenPlace[]>;
            /** photos were found, or went */
            onChange: () => void;
            /** a place was looked through: its photos as they are */
            onLooked: (place: string, photos: { path: string; size: number; modified: number }[]) => Promise<void>;
        },
    ) {}

    async open(): Promise<void> {
        try {
            const saved = JSON.parse(await fs.promises.readFile(this.options.file, "utf8")) as Saved;
            if (saved.version !== VERSION) return;
            for (const { id, seen, files } of saved.places) this.places.set(id, { seen, files: new Map(files), folders: null });
        } catch (err) {
            this.places.clear();
            // quiet: the next look finds them all again
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") console.error("[drive] the photos found before couldn't be read:", err);
        }
    }

    /** The photos of the places that are here, the last one taken first. */
    async list(): Promise<Photo[]> {
        const photos = (await this.options.here()).flatMap(({ place }) =>
            [...(this.places.get(place)?.files ?? [])].flatMap(([file, { size, modified, photo }]) => (photo ? [photoOf(place, file, size, modified, photo)] : [])),
        );
        return photos.sort((a, b) => b.taken - a.taken || (a.path < b.path ? -1 : 1));
    }

    /** One photo, as it's known; null for a file that isn't one. */
    known(place: string, file: string): (KnownPhoto & { size: number; modified: number }) | null {
        const known = this.places.get(place)?.files.get(file);
        return known?.photo ? { ...known.photo, size: known.size, modified: known.modified } : null;
    }

    /** Looks through every place that's here; asked again meanwhile, it's the same look. */
    look(): Promise<void> {
        return (this.looking ??= this.queue(async () => {
            const here = await this.options.here();
            // a place inside another is looked through once, as itself
            const tops = new Set(here.map(({ drive }) => path.resolve(drive.root)));
            const tell = this.teller();
            for (const { place, drive } of here) {
                const of = this.places.get(place) ?? { seen: 0, files: new Map(), folders: null };
                this.places.set(place, of);
                of.folders = new Set();
                if (await this.read(drive, of, [""], tops, tell, true)) tell.changed();
                of.seen = Date.now();
                await this.options.onLooked(place, [...of.files].flatMap(([file, { size, modified, photo }]) => (photo ? [{ path: file, size, modified }] : [])));
            }
            for (const [id, { seen }] of this.places) if (Date.now() - seen > FORGOTTEN_MS) await this.drop(id);
            await this.save();
            tell.now();
        }).finally(() => (this.looking = null)));
    }

    /** Files changed in these folders of a place, once it was looked through: they're read again. */
    async changed(place: string, folders: readonly string[]): Promise<void> {
        if (!this.places.get(place)?.folders) return;
        await this.queue(async () => {
            const of = this.places.get(place);
            const here = await this.options.here();
            const drive = here.find((one) => one.place === place)?.drive;
            if (!of?.folders || !drive) return;
            const tell = this.teller();
            if (await this.read(drive, of, [...new Set(folders)], new Set(here.map((one) => path.resolve(one.drive.root))), tell, false)) {
                await this.save();
                tell.changed();
                tell.now();
            }
        });
    }

    /** A place left Drive for good. */
    forget(place: string): Promise<void> {
        return this.queue(async () => {
            if (!this.places.has(place)) return;
            await this.drop(place);
            await this.save();
            this.options.onChange();
        });
    }

    private async drop(place: string): Promise<void> {
        this.places.delete(place);
        await this.options.onLooked(place, []);
    }

    private queue(job: () => Promise<void>): Promise<void> {
        const run = this.work.then(job);
        this.work = run.catch(() => {}); // quiet: told to whoever asked
        return run;
    }

    private save(): Promise<void> {
        const saved: Saved = { version: VERSION, places: [...this.places].map(([id, { seen, files }]) => ({ id, seen, files: [...files] })) };
        return writeFileAtomic(this.options.file, JSON.stringify(saved));
    }

    /** Tells that photos changed, at most every so often. */
    private teller() {
        let changed = false;
        let at = Date.now();
        const now = () => {
            if (changed) this.options.onChange();
            changed = false;
            at = Date.now();
        };
        return {
            now,
            changed: () => {
                changed = true;
                if (Date.now() - at > TOLD_EVERY_MS) now();
            },
        };
    }

    /**
     * Reads folders again, and the ones in them that are new; `deep`, all of
     * them. Whether any photo came, went or changed.
     */
    private async read(drive: Drive, of: PlacePhotos, folders: string[], tops: ReadonlySet<string>, tell: { changed(): void }, deep: boolean): Promise<boolean> {
        const known = of.folders!;
        const there = new Set<string>();
        let any = false;
        const queue = [...folders];
        for (let folder = queue.pop(); folder !== undefined; folder = queue.pop()) {
            known.add(folder);
            const inside = await drive.names(folder);
            const names = new Set<string>();
            for (const one of inside) {
                if (!one.folder || NOT_PHOTOS.has(one.name) || tops.has(path.resolve(drive.root, one.path))) continue;
                names.add(one.path);
                if (deep || !known.has(one.path)) queue.push(one.path);
            }
            const files = inside.filter((one) => !one.folder && isPhotoName(one.name)).map((one) => one.path);
            if (deep) for (const file of files) there.add(file);
            else if (this.leave(of, folder, names, new Set(files))) any = true;
            if (await this.readFiles(drive, of, files)) {
                any = true;
                tell.changed();
            }
        }
        // after a whole look, what wasn't seen has gone
        if (deep) for (const file of [...of.files.keys()]) if (!there.has(file)) any = this.remove(of, file) || any;
        return any;
    }

    private remove(of: PlacePhotos, file: string): boolean {
        const photo = of.files.get(file)?.photo;
        of.files.delete(file);
        return !!photo;
    }

    /** Lets go of what is no longer in a folder. Whether a photo went. */
    private leave(of: PlacePhotos, folder: string, folders: ReadonlySet<string>, files: ReadonlySet<string>): boolean {
        const gone = [...of.folders!].filter((one) => one !== "" && parentOf(one) === folder && !folders.has(one));
        const wentWith = (item: string) => gone.some((one) => item === one || item.startsWith(`${one}/`));
        let any = false;
        for (const file of [...of.files.keys()]) if (parentOf(file) === folder ? !files.has(file) : wentWith(file)) any = this.remove(of, file) || any;
        for (const one of [...of.folders!]) if (wentWith(one)) of.folders!.delete(one);
        return any;
    }

    /** Reads the files that are new or changed. Whether a photo came, went or changed. */
    private async readFiles(drive: Drive, of: PlacePhotos, files: readonly string[]): Promise<boolean> {
        let any = false;
        let next = 0;
        const reader = async () => {
            while (next < files.length) {
                const file = files[next++]!;
                const full = path.join(drive.root, ...file.split("/"));
                const known = of.files.get(file);
                try {
                    // a link shows where it leads, if that's in Drive
                    const st = await fs.promises.lstat(full);
                    if (!st.isFile()) continue;
                    if (known && known.size === st.size && known.modified === st.mtimeMs) continue;
                    const info = await readPhotoInfo(full);
                    const photo = info && Math.min(info.width, info.height) >= SMALLEST ? knownPhoto(file, st, info) : null;
                    of.files.set(file, { size: st.size, modified: st.mtimeMs, photo });
                    if (photo || known?.photo) any = true;
                } catch (err) {
                    // quiet: one that went, or can't be read by this account, isn't shown; it's tried again at the next look
                    if (!["ENOENT", "EACCES", "EPERM", "EBUSY", "EIO"].includes((err as NodeJS.ErrnoException)?.code ?? "")) throw err;
                    if (this.remove(of, file)) any = true;
                }
            }
        };
        await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
        return any;
    }
}

const knownPhoto = (file: string, { mtimeMs, birthtimeMs }: fs.Stats, info: PhotoInfo): KnownPhoto => ({
    ...info,
    taken: info.taken ?? dateInName(baseOf(file)) ?? wallClock(mtimeMs),
    // some disks don't keep when a file came
    added: birthtimeMs || mtimeMs,
    at: info.at && { ...info.at, city: nearestCity(info.at.latitude, info.at.longitude) },
    kinds: kindsOf(file, info),
});
