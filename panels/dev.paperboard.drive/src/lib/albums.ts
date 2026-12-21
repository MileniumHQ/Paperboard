// The albums' photos that are on this computer. An album spans computers:
// each keeps which of its own photos are in it, so they stay in it as they're
// renamed or moved (marks.ts), and a page puts the parts together. What the
// album is called, and whether it was deleted, is kept with every part; the
// last change of any wins, so a computer that was off says nothing old.
import path from "node:path";
import type { AlbumInfo, AlbumPart } from "./contract";
import { KeptList } from "./kept";
import { isMark, markKey, Marks, type Mark } from "./marks";
import { t } from "../lang";

interface AlbumPhoto extends Mark {
    album: string;
}

const isInfo = (one: unknown): one is AlbumInfo => {
    const { id, name, changed, deleted } = (one ?? {}) as Partial<AlbumInfo>;
    return typeof id === "string" && typeof name === "string" && typeof changed === "number" && typeof deleted === "boolean";
};

const words = {
    cannotRead: (file: string, error: string) => t("errors.albumsCannotRead", { file, error }),
    unreadIn: (file: string, error: string) => t("errors.albumsUnreadIn", { file, error }),
};

/** Which photos are in which album. */
class AlbumPhotos extends Marks<AlbumPhoto> {
    constructor(file: string, onUnread: (error: Error | null) => void) {
        super({ file, ...words, isKept: (one): one is AlbumPhoto => isMark(one) && typeof (one as AlbumPhoto).album === "string", key: (one) => `${one.album}\0${markKey(one)}`, onUnread });
    }

    add(album: string, place: string, paths: readonly string[]): Promise<boolean> {
        return this.kept.change((kept) => [...paths.map((path) => ({ album, place, path })), ...kept]);
    }

    remove(album: string, place: string, paths: readonly string[]): Promise<boolean> {
        const out = new Set(paths);
        return this.kept.change((kept) => kept.filter((one) => !(one.album === album && !one.trash && one.place === place && out.has(one.path))));
    }

    removeAlbum(album: string): Promise<boolean> {
        return this.kept.change((kept) => kept.filter((one) => one.album !== album));
    }

    async byAlbum(): Promise<Map<string, { place: string; path: string }[]>> {
        const found = new Map<string, { place: string; path: string }[]>();
        for (const { album, place, path, trash } of await this.kept.all()) {
            if (trash) continue;
            if (!found.has(album)) found.set(album, []);
            found.get(album)!.push({ place, path });
        }
        return found;
    }
}

export class Albums {
    readonly photos: AlbumPhotos;
    private readonly infos: KeptList<AlbumInfo>;
    private readonly unread = new Map<"photos" | "infos", Error>();

    /** Keeps two files in `dir`. `onUnread` hears that one can't be read (with why), or that both can again (null). */
    constructor(dir: string, onUnread?: (error: Error | null) => void) {
        const heard = (which: "photos" | "infos") => (error: Error | null) => {
            if (error) this.unread.set(which, error);
            else this.unread.delete(which);
            onUnread?.([...this.unread.values()][0] ?? null);
        };
        this.photos = new AlbumPhotos(path.join(dir, "album-photos.json"), heard("photos"));
        this.infos = new KeptList<AlbumInfo>({ file: path.join(dir, "albums.json"), ...words, isKept: isInfo, key: ({ id }) => id, onUnread: heard("infos") });
    }

    async open(): Promise<void> {
        const opened = await Promise.allSettled([this.infos.open(), this.photos.open()]);
        for (const one of opened) if (one.status === "rejected") throw one.reason;
    }

    get unreadable(): boolean {
        return this.unread.size > 0;
    }

    /** Every album this computer knows of, deleted ones too, and which of its photos are in each. */
    async list(): Promise<AlbumPart[]> {
        const photos = await this.photos.byAlbum();
        return (await this.infos.all()).map((info) => ({ ...info, photos: photos.get(info.id) ?? [] }));
    }

    /** Puts photos of a place in an album, which is new here when it's their first. */
    async add(info: AlbumInfo, place: string, paths: readonly string[]): Promise<boolean> {
        const known = await this.set(info);
        const deleted = (await this.infos.all()).find(({ id }) => id === info.id)?.deleted;
        if (deleted) throw new Error(t("errors.albumDeleted", { name: info.name }));
        return (await this.photos.add(info.id, place, paths)) || known;
    }

    remove(album: string, place: string, paths: readonly string[]): Promise<boolean> {
        return this.photos.remove(album, place, paths);
    }

    /** What an album is now, unless this computer knows of a later change. */
    async set(info: AlbumInfo): Promise<boolean> {
        const changed = await this.infos.change((kept) => {
            const known = kept.find(({ id }) => id === info.id);
            return known && known.changed >= info.changed ? [...kept] : [info, ...kept.filter(({ id }) => id !== info.id)];
        });
        if (changed && info.deleted) await this.photos.removeAlbum(info.id);
        return changed;
    }
}
