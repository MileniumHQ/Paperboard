// Backup files in a folder of this computer: its own, <data dir>/backups/panels.
// A file lands under a temp name first, so a listed one always has its bytes.
import * as fs from "fs";
import * as path from "path";
import { pipeline } from "stream/promises";
import { Transform } from "stream";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { readSlice } from "./http";
import type { BackupStore, BytesProgress, FileSlice, StoredFile } from "./types";

const PART = ".part";

async function copy(from: FileSlice, to: string, onProgress?: BytesProgress): Promise<void> {
    let copied = 0;
    const counter = new Transform({
        transform(chunk: Buffer, _enc, done) {
            copied += chunk.length;
            onProgress?.(copied);
            done(null, chunk);
        },
    });
    await pipeline(readSlice(from), counter, fs.createWriteStream(to, { flags: "wx", mode: 0o600 }));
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

    async put(name: string, from: FileSlice, onProgress?: BytesProgress): Promise<void> {
        const target = this.at(name);
        this.ready(name);
        const part = `${target}${PART}`;
        try {
            await fs.promises.rm(part, { force: true });
            await copy(from, part, onProgress);
            await fs.promises.rename(part, target);
        } catch (err) {
            await fs.promises.rm(part, { force: true });
            throw err;
        }
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        const file = this.at(name);
        const { size } = await fs.promises.stat(file);
        if (size > maxBytes) throw new Error(`The download is larger than ${maxBytes} bytes`);
        await copy({ path: file, start: 0, size }, destPath, onProgress);
    }

    async remove(name: string): Promise<void> {
        await fs.promises.rm(this.at(name), { force: true });
    }
}
