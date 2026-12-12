import type { Server } from "./server";
import * as fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { errorCode } from "./api";
import { listDirectory } from "./filesystem";
import { isLogFileName, tailChars } from "../core/logs";
import { PANEL_ID } from "./types";
import { t } from "../lang";

// the log viewer is bounded twice: a compressed archive we will not expand,
// and a character cap on what is returned over the bridge
const MAX_COMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_PLAIN_READ_BYTES = 4 * 1024 * 1024;
const MAX_LOG_CHARS = 400_000;

export interface LogFileInfo {
    name: string;
    size: number;
    mtimeMs: number;
}

export interface LogFileContent {
    name: string;
    content: string;
    truncated: boolean;
}

/** where the server's game writes its logs */
const logFolder = (ctx: Server) => ctx.game.logFolder ?? "logs";

export async function listLogFiles(
    ctx: Server,
): Promise<LogFileInfo[]> {
    const folder = logFolder(ctx);
    // the folder is made by the server's first start
    if (!(await ctx.files.exists(folder, PANEL_ID))) return [];
    const entries = await listDirectory(ctx, folder);
    const files: LogFileInfo[] = [];
    for (const entry of entries) {
        if (!isLogFileName(entry)) continue;
        let stat: fs.Stats;
        try {
            stat = fs.statSync(await ctx.files.getPath(`${folder}/${entry}`, PANEL_ID));
        } catch (err) {
            // rotated away since the listing
            if (errorCode(err) === "ENOENT") continue;
            throw err;
        }
        if (stat.isFile()) files.push({ name: entry, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files;
}

function readTail(path: string, maxBytes: number): Buffer {
    const size = fs.statSync(path).size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(path, "r");
    try {
        fs.readSync(fd, buffer, 0, length, start);
    } finally {
        fs.closeSync(fd);
    }
    return buffer;
}

export async function readLogFile(
    ctx: Server,
    name: string,
): Promise<LogFileContent> {
    // boundary: the name reaches the filesystem — validated here, not in UI
    if (!isLogFileName(name)) {
        throw new Error(`Refusing to read unsafe log file name: ${JSON.stringify(name)}`);
    }
    const relative = `${logFolder(ctx)}/${name}`;
    if (!(await ctx.files.exists(relative, PANEL_ID))) {
        throw new Error(t("service.logs.notFound", { name }));
    }
    const absolute = await ctx.files.getPath(relative, PANEL_ID);
    const size = fs.statSync(absolute).size;

    let raw: string;
    if (name.endsWith(".gz")) {
        if (size > MAX_COMPRESSED_BYTES) {
            throw new Error(
                t("service.logs.archiveTooLarge", { mb: Math.round(size / 1024 / 1024) }),
            );
        }
        // bound the DECOMPRESSED output too: a crafted archive can expand
        // far past its compressed size and exhaust the daemon
        raw = gunzipSync(fs.readFileSync(absolute), {
            maxOutputLength: MAX_DECOMPRESSED_BYTES,
        }).toString("utf8");
    } else {
        raw = readTail(absolute, MAX_PLAIN_READ_BYTES).toString("utf8");
    }

    const { text, truncated } = tailChars(raw, MAX_LOG_CHARS);
    return { name, content: text, truncated };
}
