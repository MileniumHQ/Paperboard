// The photos and albums of every computer. A computer looks through its own
// places, and draws its own photos small; the page puts them on one timeline,
// and an album's parts from each computer together.
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { createBlobUrlCache, newClientId } from "@mileniumhq/paperapi";
import { showError, showToast } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import type { Found } from "./FoundView";
import { t } from "./lang";
import { baseOf, PHOTOS_AT_ONCE, shortName, type AlbumInfo, type AlbumPart, type Photo } from "./lib/contract";
import { base64Blob } from "./lib/files";
import { placeKey, placeOf, type Places } from "./places";
import { createReadEverywhere } from "./trash";

export interface PhotoHere extends Photo {
    key: string;
    placeKey: string;
}

export interface Album {
    id: string;
    name: string;
    changed: number;
    /** the last one taken first */
    photos: readonly PhotoHere[];
}

export const photoKey = (place: string, path: string) => `${place}//${path}`;

export type PhotosHere = ReturnType<typeof createPhotos>;

/** Nothing is read until Photos is first `shown`; what was read stays for the next time. */
export function createPhotos(places: Places, shown: () => boolean) {
    const wanted = createMemo<boolean>((was) => was || shown(), false);

    const all = createReadEverywhere<PhotoHere>(
        places,
        async (computer) => {
            const found: PhotoHere[] = [];
            for (;;) {
                const some = await driveOn(computer).calls.photos({ from: found.length });
                for (const photo of some) {
                    const at = placeKey(computer, photo.place);
                    found.push({ ...photo, placeKey: at, key: photoKey(at, photo.path) });
                }
                if (some.length < PHOTOS_AT_ONCE) return found;
            }
        },
        (computer, changed) => {
            const { events, onChanged } = driveOn(computer);
            const off = [events.photosChanged(changed), onChanged(changed)];
            return () => off.forEach((stop) => stop());
        },
        wanted,
    );

    // each computer looks again when Photos opens, and when the window is come back to
    const [visible, setVisible] = createSignal(!document.hidden);
    const onVisible = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisible);
    onCleanup(() => document.removeEventListener("visibilitychange", onVisible));
    const [looks, setLooks] = createSignal(0);
    createEffect(
        on(
            () => (shown() && visible() ? places.reachable().join("\n") : ""),
            (ids) => {
                for (const id of ids.split("\n").filter(Boolean)) {
                    setLooks((n) => n + 1);
                    driveOn(id)
                        .calls.photosLook()
                        .catch((err: unknown) => showError(t("photos.lookFailed"), err))
                        .finally(() => setLooks((n) => n - 1));
                }
            },
        ),
    );

    // a photo in a place that has just left goes with it
    const timeline = createMemo(() => {
        const there = new Set(places.all().filter((place) => place.available && !place.away).map(({ key }) => key));
        return all.items().filter((photo) => there.has(photo.placeKey)).sort((a, b) => b.taken - a.taken || (a.key < b.key ? -1 : 1));
    });

    // ---------------------------------------------------------------- albums
    const parts = createReadEverywhere<AlbumPart & { key: string; computer: string }>(
        places,
        async (computer) => (await driveOn(computer).calls.albums()).map((part) => ({ ...part, computer, key: `${computer}/${part.id}` })),
        (computer, changed) => {
            const { events, onChanged } = driveOn(computer);
            const off = [events.albumsChanged(changed), onChanged(changed)];
            return () => off.forEach((stop) => stop());
        },
        wanted,
    );
    const albums = createMemo((): Album[] => {
        const byId = new Map<string, { info: AlbumInfo; keys: Set<string> }>();
        for (const part of parts.items()) {
            const album = byId.get(part.id) ?? { info: part, keys: new Set<string>() };
            // a computer that was off when it was renamed or deleted says what it was before
            if (part.changed > album.info.changed) album.info = part;
            for (const { place, path } of part.photos) album.keys.add(photoKey(placeKey(part.computer, place), path));
            byId.set(part.id, album);
        }
        return [...byId.values()]
            .filter(({ info }) => !info.deleted)
            .map(({ info: { id, name, changed }, keys }) => ({ id, name, changed, photos: timeline().filter(({ key }) => keys.has(key)) }))
            .filter(({ photos }) => photos.length > 0)
            .sort((a, b) => b.photos[0]!.taken - a.photos[0]!.taken);
    });

    /** Asks each photo's computer, about the photos of one place at a time. */
    async function eachPlace(photos: readonly PhotoHere[], ask: (computer: string, place: string, paths: string[]) => Promise<void>) {
        for (const at of new Set(photos.map((photo) => photo.placeKey))) {
            const { computer, place } = placeOf(at);
            await ask(computer, place, photos.filter((photo) => photo.placeKey === at).map(({ path }) => path));
        }
    }
    async function addTo(album: AlbumInfo, photos: readonly PhotoHere[]) {
        try {
            await eachPlace(photos, (computer, place, paths) => driveOn(computer).calls.albumAdd({ album, place, paths }));
            showToast({ title: t("albums.added", { count: photos.length, name: shortName(album.name) }), icon: "photo_album", variant: "success" });
        } catch (err) {
            showError(t("albums.addFailed", { name: shortName(album.name) }), err);
        }
    }
    /** Tells every computer that can be asked: one that's off learns it from them, as the last change wins. */
    const change = async (album: Album, to: { name: string; deleted: boolean }) => {
        const info: AlbumInfo = { id: album.id, ...to, changed: Math.max(Date.now(), album.changed + 1) };
        await Promise.all(places.reachable().map((computer) => driveOn(computer).calls.albumSet({ album: info })));
    };

    return {
        timeline,
        /** a look, or the first list, is under way */
        looking: () => looks() > 0 || all.loading(),
        failed: () => [...all.failed(), ...parts.failed().filter(({ key }) => !all.failed().some((one) => one.key === key))],
        albums,
        addTo: ({ id, name, changed }: Album, photos: readonly PhotoHere[]) => addTo({ id, name, changed, deleted: false }, photos),
        create: (name: string, photos: readonly PhotoHere[]) => addTo({ id: newClientId("album"), name, changed: Date.now(), deleted: false }, photos),
        async removeFrom(album: Album, photos: readonly PhotoHere[]) {
            try {
                await eachPlace(photos, (computer, place, paths) => driveOn(computer).calls.albumRemove({ album: album.id, place, paths }));
            } catch (err) {
                showError(t("albums.removeFailed", { name: shortName(album.name) }), err);
            }
        },
        async rename(album: Album, name: string) {
            try {
                await change(album, { name, deleted: false });
            } catch (err) {
                showError(t("albums.renameFailed", { name: shortName(album.name) }), err);
            }
        },
        async delete(album: Album) {
            try {
                await change(album, { name: album.name, deleted: true });
            } catch (err) {
                showError(t("albums.deleteFailed", { name: shortName(album.name) }), err);
            }
        },
        /** a photo as a file of its place; null once the place has left */
        found(photo: PhotoHere): Found | null {
            const place = places.find(photo.placeKey);
            return place ? { place, entry: { name: baseOf(photo.path), path: photo.path, kind: "file", size: photo.size, modified: photo.modified } } : null;
        },
        tiles: createTiles(),
    };
}

// ---------------------------------------------------------------- tiles

const TILES_AT_ONCE = 6;
const TILES_KEPT = { files: 1500, bytes: 96 * 1024 * 1024 };

/** The small squares, read a few at a time: the last ones asked for first, as they are what's on the screen now. */
function createTiles() {
    const urls = createBlobUrlCache(TILES_KEPT);
    const waiting: (() => void)[] = [];
    let running = 0;
    const next = () => {
        while (running < TILES_AT_ONCE) {
            const start = waiting.pop();
            if (!start) return;
            running++;
            start();
        }
    };
    onCleanup(() => urls.clear());

    return {
        /** A photo's tile, or that of a face in it, until `signal` aborts; it rejects when the photo can't be drawn, or its turn didn't come by then. */
        async get(photo: PhotoHere, signal: AbortSignal, face?: number): Promise<string> {
            const key = `${photo.key}|${photo.modified}|${photo.size}|${face ?? ""}`;
            const release = urls.hold(key);
            signal.addEventListener("abort", release, { once: true });
            return urls.get(key, async () => {
                await new Promise<void>((resolve, reject) => {
                    const start = () => resolve();
                    waiting.push(start);
                    signal.addEventListener("abort", () => {
                        const at = waiting.indexOf(start);
                        if (at === -1) return;
                        waiting.splice(at, 1);
                        reject(signal.reason);
                    }, { once: true });
                    next();
                });
                try {
                    const { computer, place } = placeOf(photo.placeKey);
                    const { calls } = driveOn(computer);
                    const at = { place, path: photo.path };
                    const { data } = await (face === undefined ? calls.photoTile(at) : calls.faceTile({ ...at, face }));
                    return base64Blob(data, "image/jpeg");
                } finally {
                    running--;
                    next();
                }
            });
        },
    };
}
