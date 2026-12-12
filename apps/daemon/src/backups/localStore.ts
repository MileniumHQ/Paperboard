// Backup files in a folder of this computer: its own, <data dir>/backups/panels,
// or one on a storage device (deviceStore.ts). A file lands under a temp name
// first, and is flushed to the disk before it gets its own, so a listed one
// always has its bytes, even on a drive pulled out right after.
import * as fs from "fs";
import * as path from "path";
import { pipeline } from "stream/promises";
import { Transform } from "stream";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { readSlice } from "./http";
import type { BackupStore, BytesProgress, FileSlice, StoredFile } from "./types";
import { t } from "../lang";

const PART = ".part";

async function copy(from: FileSlice, to: string, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
    let copied = 0;
    const counter = new Transform({
        transform(chunk: Buffer, _enc, done) {
            copied += chunk.length;
            onProgress?.(copied);
            done(null, chunk);
        },
    });
    try {
        await pipeline(readSlice(from), counter, fs.createWriteStream(to, { flags: "wx", mode: 0o600 }), ...(signal ? [{ signal }] : []));
    } catch (err) {
        // a stop fails with why it stopped, as the other stores' do, not the stream's AbortError
        throw signal?.aborted ? signal.reason : err;
    }
}

/** waits until the file's bytes are on its disk; opened to write, which Windows needs to flush it */
async function syncFile(file: string): Promise<void> {
    const handle = await fs.promises.open(file, "r+");
    try {
        await handle.sync();
    } finally {
        await handle.close();
    }
}

/** makes a rename in the folder last on its disk; Windows can't open a folder for that, and its renames are written through */
async function syncFolder(dir: string): Promise<void> {
    if (process.platform === "win32") return;
    const folder = await fs.promises.open(dir, "r");
    try {
        await folder.sync();
    } finally {
        await folder.close();
    }
}

export class LocalBackupStore implements BackupStore {
    constructor(private readonly root: string) {}

    private at(name: string): string {
        return path.join(this.root, ...name.split("/"));
    }

    async check(): Promise<void> {
        fs.mkdirSync(this.root, { recursive: true });
        fs.accessSync(this.root, fs.constants.W_OK);
    }

    async available(): Promise<number | null> {
        fs.mkdirSync(this.root, { recursive: true });
        const stats = await fs.promises.statfs(this.root);
        return stats.bavail * stats.bsize;
    }

    async list(prefix: string): Promise<StoredFile[]> {
        // a prefix ends at a folder, or is ""
        const dir = this.at(prefix.slice(0, prefix.lastIndexOf("/") + 1));
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true, recursive: true });
        } catch (err) {
            if (errorCode(err) === "ENOENT") return [];
            throw err;
        }
        const out: StoredFile[] = [];
        for (const entry of entries) {
            if (!entry.isFile() || entry.name.endsWith(PART)) continue;
            const file = path.join(entry.parentPath, entry.name);
            const name = path.relative(this.root, file).split(path.sep).join("/");
            try {
                if (name.startsWith(prefix)) out.push({ name, size: (await fs.promises.stat(file)).size });
            } catch (err) {
                // removed since the folder was read
                if (errorCode(err) !== "ENOENT") throw err;
            }
        }
        return out;
    }

    /** makes the folder a file goes in */
    ready(name: string): void {
        fs.mkdirSync(path.dirname(this.at(name)), { recursive: true });
    }

    async put(name: string, from: FileSlice, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
        const target = this.at(name);
        this.ready(name);
        const part = `${target}${PART}`;
        try {
            await fs.promises.rm(part, { force: true });
            await copy(from, part, onProgress, signal);
            await syncFile(part);
            await fs.promises.rename(part, target);
            await syncFolder(path.dirname(target));
        } catch (err) {
            await fs.promises.rm(part, { force: true });
            throw err;
        }
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        const file = this.at(name);
        const { size } = await fs.promises.stat(file);
        if (size > maxBytes) throw new Error(t("backups.downloadTooLarge", { max: maxBytes }));
        await copy({ path: file, start: 0, size }, destPath, onProgress);
    }

    async remove(name: string): Promise<void> {
        await fs.promises.rm(this.at(name), { force: true });
    }
}
