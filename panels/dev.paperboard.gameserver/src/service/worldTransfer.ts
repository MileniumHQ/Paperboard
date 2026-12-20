import { minecraftOf } from "../games/minecraft/state";
import type { Server } from "./server";
import { unlessMissing } from "./failures";
import * as nodeFs from "node:fs/promises";
import * as nodePath from "node:path";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { loadZip } from "../core/lazy";
import { errorMessage } from "./api";
import { forEachZipEntry, readZipNames } from "./zipEntries";
import {
    DIMENSION_SUFFIXES,
    MAX_WORLD_EXPORT_BYTES,
    MAX_WORLD_EXPORT_ENTRIES,
    MAX_WORLD_IMPORT_BYTES,
    MAX_WORLD_IMPORT_ENTRIES,
    WORLD_TRANSFER_DIR,
    planWorldImport,
    skipOnExport,
    storeWithoutCompression,
} from "../core/worldArchive";
import { assertShellSafeLevelName } from "../core/worlds";
import { withSavingPaused } from "../games/minecraft/saving";
import { resolveLevelName } from "./worlds";
import { t } from "../lang";

// Worlds as zip files: a download zips a world's folders into the transfer
// folder for the page to export; an upload is a zip the page imported
// there, unpacked into new world folders. One transfer runs at a time, and
// its file in the transfer folder is removed when it is done with.

const READ_CHUNK = 64 * 1024;

async function exclusive<T>(ctx: Server, work: () => Promise<T>): Promise<T> {
    if (minecraftOf(ctx).transferring) throw new Error(t("service.worldTransfer.busy"));
    minecraftOf(ctx).transferring = true;
    try {
        return await work();
    } finally {
        minecraftOf(ctx).transferring = false;
    }
}

const serverDir = (ctx: Server) => ctx.root();

/** a file the page gave or will take, by bare name, inside the transfer folder */
function transferFile(root: string, name: unknown): string {
    const clean = String(name ?? "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.zip$/.test(clean) || clean.includes("..")) {
        throw new Error(t("service.worldTransfer.notTransferFile"));
    }
    return nodePath.join(root, WORLD_TRANSFER_DIR, clean);
}

async function listFiles(root: string, folder: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (relative: string) => {
        const entries = await nodeFs.readdir(nodePath.join(root, relative), { withFileTypes: true });
        for (const entry of entries) {
            const path = `${relative}/${entry.name}`;
            if (entry.isDirectory()) await walk(path);
            // links and devices are not world data; a link could point anywhere
            else if (entry.isFile() && !skipOnExport(path)) out.push(path);
            if (out.length > MAX_WORLD_EXPORT_ENTRIES) {
                throw new Error(t("service.worldTransfer.tooManyFiles", { max: String(MAX_WORLD_EXPORT_ENTRIES) }));
            }
        }
    };
    await walk(folder);
    return out;
}

/**
 * Zips `levelName`'s folders as `<levelName>.zip` in the transfer folder
 * and returns that file's name. A running server's saving is paused for
 * the copy when it is the world being played.
 */
export function exportWorld(ctx: Server, levelName: unknown): Promise<{ file: string; bytes: number }> {
    return exclusive(ctx, async () => {
        const name = assertShellSafeLevelName(levelName);
        const root = await serverDir(ctx);
        const folders: string[] = [];
        for (const suffix of DIMENSION_SUFFIXES) {
            const stat = await unlessMissing(nodeFs.lstat(nodePath.join(root, `${name}${suffix}`)), null);
            if (stat?.isDirectory()) folders.push(`${name}${suffix}`);
        }
        if (!folders.includes(name)) throw new Error(t("service.worldTransfer.noFolder", { name }));

        await nodeFs.mkdir(nodePath.join(root, WORLD_TRANSFER_DIR), { recursive: true });
        const file = `${name.replace(/[^A-Za-z0-9_-]/g, "_")}.zip`;
        const target = transferFile(root, file);
        const active = (await resolveLevelName(ctx)).toLowerCase() === name.toLowerCase();
        const copy = () => writeZip(root, folders, target);
        try {
            const bytes = await (active ? withSavingPaused(ctx, copy) : copy());
            return { file, bytes };
        } catch (err) {
            await nodeFs.rm(target, { force: true });
            throw err;
        }
    });
}

export async function writeZip(root: string, folders: string[], target: string): Promise<number> {
    const paths: string[] = [];
    for (const folder of folders) paths.push(...(await listFiles(root, folder)));
    if (paths.length > MAX_WORLD_EXPORT_ENTRIES) {
        throw new Error(t("service.worldTransfer.tooManyFiles", { max: String(MAX_WORLD_EXPORT_ENTRIES) }));
    }

    const { Zip, ZipDeflate, ZipPassThrough } = await loadZip();
    const out = await nodeFs.open(target, "w");
    let written = 0;
    let failure: unknown = null;
    let pending: Promise<void> = Promise.resolve();
    const zip = new Zip((err, data) => {
        if (err) failure ??= err;
        if (failure || data.byteLength === 0) return;
        written += data.byteLength;
        if (written > MAX_WORLD_EXPORT_BYTES) {
            failure ??= new Error(t("service.worldTransfer.tooLargeZipped"));
            return;
        }
        pending = pending.then(() => out.write(data).then(() => undefined));
    });
    // each chunk's output is written before the next chunk is read
    const drain = async () => {
        await pending;
        if (failure) throw failure;
    };
    try {
        for (const path of paths) {
            const entry = storeWithoutCompression(path) ? new ZipPassThrough(path) : new ZipDeflate(path, { level: 6 });
            zip.add(entry);
            const source = await nodeFs.open(nodePath.join(root, path), "r");
            try {
                const buffer = new Uint8Array(READ_CHUNK);
                for (;;) {
                    const { bytesRead } = await source.read(buffer, 0, READ_CHUNK, null);
                    entry.push(buffer.slice(0, bytesRead), bytesRead === 0);
                    await drain();
                    if (bytesRead === 0) break;
                }
            } finally {
                await source.close();
            }
        }
        zip.end();
        await drain();
    } finally {
        // a failed write was already raised by drain; this only waits it out
        await Promise.allSettled([pending]);
        await out.close();
    }
    return written;
}

/** removes a transfer file the page is done with */
export async function discardWorldTransfer(ctx: Server, file: unknown): Promise<void> {
    await nodeFs.rm(transferFile(await serverDir(ctx), file), { force: true });
}

/**
 * Unpacks an uploaded zip from the transfer folder into new world folders
 * named `name`. Nothing of an existing world is touched: a name already
 * used is refused, and the folders appear only once fully written.
 */
export function importWorld(ctx: Server, file: unknown, requestedName: unknown): Promise<{ name: string; folders: string[] }> {
    return exclusive(ctx, async () => {
        const root = await serverDir(ctx);
        const archive = transferFile(root, file);
        const name = String(requestedName ?? "").trim();
        try {
            const taken = new Set((await nodeFs.readdir(root)).map((entry) => entry.toLowerCase()));
            for (const suffix of DIMENSION_SUFFIXES) {
                if (taken.has(`${name}${suffix}`.toLowerCase())) throw new Error(t("service.worldTransfer.nameTaken", { name: `${name}${suffix}` }));
            }
            const plan = planWorldImport(await zipEntryNames(archive), name);
            const staging = nodePath.join(root, WORLD_TRANSFER_DIR, `import-${randomUUID()}`);
            try {
                await unpack(archive, staging, plan.targets);
                const moved: string[] = [];
                try {
                    for (const folder of plan.folders) {
                        // a folder that appeared meanwhile is not replaced
                        await nodeFs.mkdir(nodePath.join(root, folder));
                        await nodeFs.rmdir(nodePath.join(root, folder));
                        await nodeFs.rename(nodePath.join(staging, folder), nodePath.join(root, folder));
                        moved.push(folder);
                    }
                } catch (err) {
                    for (const folder of moved) await nodeFs.rename(nodePath.join(root, folder), nodePath.join(staging, folder));
                    throw err;
                }
            } finally {
                await nodeFs.rm(staging, { recursive: true, force: true });
            }
            return { name, folders: plan.folders };
        } finally {
            await nodeFs.rm(archive, { force: true });
        }
    });
}

/** a world's zip may list as many files as an import takes, with paths longer than a world's */
const WORLD_ZIP_LIMITS = {
    directoryBytes: MAX_WORLD_IMPORT_ENTRIES * 256,
    entries: { most: MAX_WORLD_IMPORT_ENTRIES, refusal: t("service.worldTransfer.zipTooManyFiles", { max: String(MAX_WORLD_IMPORT_ENTRIES) }) },
};

export function zipEntryNames(archive: string): Promise<string[]> {
    return readZipNames(archive, t("service.worldTransfer.thisZip"), WORLD_ZIP_LIMITS);
}

export async function unpack(archive: string, staging: string, targets: Map<string, string>): Promise<void> {
    let total = 0;
    await forEachZipEntry(archive, t("service.worldTransfer.thisZip"), async (entry, open) => {
        const target = targets.get(entry.name);
        if (!target) return;
        const out = nodePath.join(staging, ...target.split("/"));
        await nodeFs.mkdir(nodePath.dirname(out), { recursive: true });
        const counted = new Transform({
            transform(chunk: Buffer, _encoding, done) {
                total += chunk.length;
                done(total > MAX_WORLD_IMPORT_BYTES ? new Error(t("service.worldTransfer.unpacksTooLarge")) : null, chunk);
            },
        });
        try {
            // "wx": a path the zip repeats under another spelling fails here
            await pipeline(open(), counted, createWriteStream(out, { flags: "wx" }));
        } catch (err) {
            if (typeof (err as NodeJS.ErrnoException).code === "string" && (err as NodeJS.ErrnoException).code!.startsWith("Z_")) throw new Error(t("service.worldTransfer.zipDamaged", { error: errorMessage(err) }));
            throw err;
        }
    }, WORLD_ZIP_LIMITS);
}
