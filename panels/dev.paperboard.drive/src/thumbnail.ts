// Small pictures of files, for the ones near the screen.
import { paperPreviewHasThumbnail, paperPreviewThumbnail, previewKind, previewMediaType, type PaperFileViewEntry, type PaperFileViewThumbnailOptions } from "@mileniumhq/paperui";
import type { DriveEntry } from "./lib/contract";
import { THUMBNAIL_MAX_BYTES } from "./lib/files";
import type { Reads } from "./preview";

// a thumbnail this small (in CSS pixels) is a list row's
const SMALL_THUMBNAIL = 40;
// the kinds whose picture still says something at that size
const SMALL_KINDS = new Set(["image", "video", "model", "pdf"]);

/** `read` says which file an entry of the view is, and what reads it. */
export function createThumbnail(read: (entry: PaperFileViewEntry) => { entry: DriveEntry; files: Reads } | null) {
    return async (shown: PaperFileViewEntry, options: PaperFileViewThumbnailOptions): Promise<Blob | null> => {
        const kind = previewKind(shown.name);
        const of = read(shown);
        if (!paperPreviewHasThumbnail(kind) || !of || of.entry.size === 0 || of.entry.size > THUMBNAIL_MAX_BYTES) return null;
        // a page of text, shrunk to a list row's icon, is a blank square: its symbol says more.
        // A PDF's first page still reads as that document, as a picture does
        if (options.edge <= SMALL_THUMBNAIL && !SMALL_KINDS.has(kind)) return null;
        const held = of.files.hold(of.entry, options.signal);
        try {
            let src: string;
            try {
                src = await held.url;
            } catch (err) {
                if (options.signal.aborted) throw err;
                // quiet: a locked or unreadable file keeps its type icon instead of a broken-image glyph; opening it still shows why it couldn't be read
                console.debug(`[drive] thumbnail skipped for unreadable file “${shown.name}”:`, err);
                return null;
            }
            return await paperPreviewThumbnail({ src, name: shown.name, type: previewMediaType(shown.name), kind }, { size: options.size, signal: options.signal });
        } finally {
            held.release();
        }
    };
}
