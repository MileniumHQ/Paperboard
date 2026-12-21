// The page's side of a file's bytes: read from the service in pieces into a
// Blob, and kept as a blob URL for the preview and for thumbnails. Recent
// files stay, bounded by count and bytes; the oldest are let go when it's
// full, unless something still shows them (a preview holds its file).
//
// Uploads go the other way: a file from the computer, sent in pieces, with
// how far it has got, until it's whole or canceled.

import { base64ToBytes, createBlobUrlCache, readInPieces, sendInPieces, type ServiceCalls } from "@mileniumhq/paperapi";
import { previewMediaType } from "@mileniumhq/paperui";
import { CHUNK_BYTES, isHeifName, type DriveEntry, type driveContract } from "./contract";
import { t } from "../lang";

type Calls = ServiceCalls<typeof driveContract>;

/** Files over this get a symbol, not a thumbnail: making one would read the whole file. */
export const THUMBNAIL_MAX_BYTES = 25 * 1024 * 1024;
/** Files over this open as a card with Download, not read whole into the page. */
export const PREVIEW_MAX_BYTES = 500 * 1024 * 1024;

const CACHE_FILES = 48;
const CACHE_BYTES = 256 * 1024 * 1024;

/** A picture a call carried, as a Blob. */
export const base64Blob = (data: string, type: string) => new Blob([base64ToBytes(data)], { type });

/** What a file is cached by: a change to it is a different file. */
const keyOf = (entry: Pick<DriveEntry, "path" | "modified" | "size">) => `${entry.path}|${entry.modified}|${entry.size}`;

/** The files of one place: `place` is its id. */
export function createFiles(calls: Calls, place: string) {
    const urls = createBlobUrlCache({ files: CACHE_FILES, bytes: CACHE_BYTES });

    /** A file's bytes, read piece by piece; an abort stops between pieces. */
    const read = (entry: DriveEntry, signal?: AbortSignal, onProgress?: (done: number) => void): Promise<Blob> =>
        readInPieces({
            name: entry.name,
            type: previewMediaType(entry.name),
            signal,
            onProgress,
            piece: async (offset) => {
                const piece = await calls.read({ place, path: entry.path, offset });
                if (piece.modified !== entry.modified || piece.size !== entry.size) throw new Error(t("errors.changedWhileRead", { name: entry.name }));
                return piece;
            },
        });

    const drawn = async (entry: DriveEntry) => base64Blob((await calls.photoScreen({ place, path: entry.path })).data, "image/jpeg");

    return {
        read,

        /** A small square of a photo, drawn on its computer. */
        tile: async (entry: DriveEntry) => base64Blob((await calls.photoTile({ place, path: entry.path })).data, "image/jpeg"),

        /**
         * A blob URL of the file, kept until `release` is called: read once,
         * and shared with anything else that holds it. A photo a browser
         * can't draw comes as a JPEG.
         */
        hold(entry: DriveEntry, signal?: AbortSignal): { url: Promise<string>; release: () => void } {
            const key = keyOf(entry);
            const release = urls.hold(key);
            signal?.addEventListener("abort", release, { once: true });
            return { url: urls.get(key, () => (isHeifName(entry.name) ? drawn(entry) : read(entry)), entry.size), release };
        },

        /** Sends a file into a folder, in pieces; resolves with where it landed. An abort cancels it on the service too. */
        upload: (file: File, folder: string, onProgress: (sent: number) => void, signal: AbortSignal): Promise<DriveEntry> =>
            sendInPieces(file, {
                pieceBytes: CHUNK_BYTES,
                onProgress,
                signal,
                begin: async () => {
                    const { id } = await calls.uploadBegin({ place, folder, name: file.name, size: file.size });
                    return {
                        put: (offset, data) => calls.uploadPut({ place, id, offset, data }),
                        finish: () => calls.uploadFinish({ place, id }),
                        cancel: () => calls.uploadCancel({ place, id }),
                    };
                },
            }),

        /** Lets go of every file read, held ones too: for when nothing shows them anymore. */
        clear: () => urls.clear(),
    };
}

export type DriveFiles = ReturnType<typeof createFiles>;
