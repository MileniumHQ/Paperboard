import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { paperboardDirIn, readFileIfThere } from "@mileniumhq/paperapi/dataDir";

// the data directory, by the one rule in PaperAPI's dataDir.ts: PAPERBOARD_DIR,
// else where Settings moved it (location.json in the app data folder), else ~/.paperboard
export function getPaperboardDir(): string {
    return paperboardDirIn(os.homedir(), path.join, readFileIfThere(fs));
}

export function getPanelsDir(): string {
    return path.join(getPaperboardDir(), "panels");
}

export function getFilesDir(): string {
    return path.join(getPaperboardDir(), "files");
}

export function getLocalDir(): string {
    return path.join(getPaperboardDir(), "local");
}

export function getLogsDir(): string {
    return path.join(getPaperboardDir(), "logs");
}

export function getSocketsDir(): string {
    return path.join(getPaperboardDir(), "sockets");
}

// sockets/ holds supervisor endpoints (a client may type into a running
// terminal) and their metadata (args, env): owner-only, so another account
// cannot list, read or connect whatever the umask was. Re-applied on every
// use so a directory made by an older build is tightened too. Like local/,
// a filesystem without modes (FAT) refuses the chmod; that is reported and
// the directory is used as it is.
export function ensurePrivateDir(dir: string): string {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32" && (fs.statSync(dir).mode & 0o077) !== 0) {
        try { fs.chmodSync(dir, 0o700); }
        catch (err) { console.warn(`[paths.ts] could not restrict ${dir} to its owner:`, err); } // quiet: a filesystem without POSIX modes (FAT, some network mounts) can't be chmodded; the folder still works
    }
    return dir;
}

// the directory, made if missing; a failure (EACCES, ENOSPC, a read-only
// volume) throws, so the caller can say why
export function ensureDir(dir: string): string {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}
