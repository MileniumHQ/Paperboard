import { errorMessage } from "@mileniumhq/paperapi";
import * as nodeFs from "node:fs/promises";
import * as nodePath from "node:path";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
    INDEX_ENTRY,
    MAX_INDEX_BYTES,
    MAX_OVERRIDE_BYTES,
    MAX_OVERRIDE_FILE_BYTES,
    MAX_PACK_FILES,
    OVERRIDE_DIRS,
    overrideTarget,
    packPathKey,
} from "../core/modpack";
import { forEachZipEntry } from "./zipEntries";
import { t } from "../lang";

// Reads a downloaded .mrpack by its zip directory: only the index and the
// override folders are inflated, each counted as it decompresses. A pack
// that claims a small file and inflates to gigabytes is stopped at the cap.

export interface ExtractedPack {
    /** the parsed modrinth.index.json, not yet validated */
    index: unknown;
    /**
     * override files per layer (overrides/, then server-overrides/), keyed by
     * packPathKey; each is written under `<layersDir>/<layer>/<path>`
     */
    layers: Map<string, string>[];
    /** override paths the server keeps, left out */
    kept: string[];
}

function fail(reason: string): Error {
    return new Error(t("service.mrpack.cannotInstall", { reason }));
}

export async function extractMrpack(opts: {
    archive: string;
    layersDir: string;
    levelName: string;
}): Promise<ExtractedPack> {
    const layers: Map<string, string>[] = OVERRIDE_DIRS.map(() => new Map());
    const kept: string[] = [];
    let index: Buffer | null = null;
    let fileCount = 0;
    let overrideBytes = 0;
    /** passes chunks through, failing with the error `room` returns once there's none */
    const counting = (room: (bytes: number) => Error | null) => new Transform({
        transform(chunk: Buffer, _encoding, done) {
            done(room(chunk.length), chunk);
        },
    });

    try {
        await forEachZipEntry(opts.archive, t("service.mrpack.theModpack"), async (entry, open) => {
            if (entry.name === INDEX_ENTRY) {
                if (index) throw fail(t("service.mrpack.twoIndexes", { entry: INDEX_ENTRY }));
                const chunks: Buffer[] = [];
                let size = 0;
                await pipeline(open(), counting((bytes) => ((size += bytes) > MAX_INDEX_BYTES ? fail(t("service.mrpack.indexTooLarge")) : null)), async function* (source: AsyncIterable<Buffer>) {
                    for await (const chunk of source) chunks.push(chunk);
                });
                index = Buffer.concat(chunks);
                return;
            }
            const target = overrideTarget(entry.name, opts.levelName);
            if (target.kind === "unsafe") throw new Error(target.reason);
            if (target.kind === "skip") return;
            if (target.kind === "kept") {
                kept.push(target.path);
                return;
            }
            const layer = OVERRIDE_DIRS.findIndex((prefix) => entry.name.startsWith(prefix));
            const key = packPathKey(target.path);
            if (layers[layer]!.has(key)) throw fail(t("service.mrpack.carriesTwice", { path: target.path }));
            fileCount += 1;
            if (fileCount > MAX_PACK_FILES) throw fail(t("service.mrpack.tooManyOverrides", { max: String(MAX_PACK_FILES) }));
            layers[layer]!.set(key, target.path);
            if (entry.method !== 0 && entry.method !== 8) throw fail(t("service.mrpack.unsupportedCompression", { path: target.path }));
            const out = nodePath.join(opts.layersDir, String(layer), ...target.path.split("/"));
            await nodeFs.mkdir(nodePath.dirname(out), { recursive: true });
            let written = 0;
            const room = (bytes: number) => {
                written += bytes;
                overrideBytes += bytes;
                if (written > MAX_OVERRIDE_FILE_BYTES) return fail(t("service.mrpack.fileOverLimit", { path: target.path }));
                if (overrideBytes > MAX_OVERRIDE_BYTES) return fail(t("service.mrpack.overridesOverLimit"));
                return null;
            };
            // "wx": a path the archive repeats under another spelling fails here
            await pipeline(open(), counting(room), createWriteStream(out, { flags: "wx" }));
        });
    } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (typeof code === "string" && code.startsWith("Z_")) throw fail(t("service.mrpack.archiveDamaged", { error: errorMessage(err) }));
        throw err;
    }

    if (!index) throw fail(t("service.mrpack.noIndex", { entry: INDEX_ENTRY }));
    const text = new TextDecoder().decode(index);
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        throw fail(t("service.mrpack.indexNotJson", { error: errorMessage(err) }));
    }
    return { index: parsed, layers, kept };
}
