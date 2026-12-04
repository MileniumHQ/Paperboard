// Where Paperboard's data is: PAPERBOARD_DIR, else where .paperboard in the
// home folder says it was moved to (location.json, written by Settings),
// else .paperboard itself. One rule for the daemon, the app and the SDK.
// Kept free of Node imports: callers hand in how to read a file.
import type * as fsType from "fs";

/** The file in the home folder's .paperboard that says where the data went. */
export const LOCATION_FILE = "location.json";

export interface DataLocation {
    /** where the data is */
    dir: string;
    /** where it goes at the next start, when a move waits (the app makes it before anything opens the folder) */
    moveTo?: string;
    /** the folder the next start uses as it is, leaving the data in `dir` */
    switchTo?: string;
}

/** A path that means the same from any working directory: /x, C:\x, \\server\share. */
export function isAbsoluteDir(dir: string): boolean {
    return /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(dir);
}

/** location.json's contents; throws why it isn't one, so data is never looked for in the wrong place. */
export function parseLocation(text: string, file: string): DataLocation {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (err) {
        throw new Error(`${file} isn't JSON (${(err as Error).message}). Fix it or delete it to use the data in the folder beside it.`);
    }
    const { dir, moveTo, switchTo } = (raw ?? {}) as Record<string, unknown>;
    if (typeof dir !== "string" || !isAbsoluteDir(dir)) throw new Error(`${file} names no full folder path in "dir". Fix it or delete it to use the data in the folder beside it.`);
    if (moveTo !== undefined && (typeof moveTo !== "string" || !isAbsoluteDir(moveTo))) throw new Error(`${file} has a "moveTo" that isn't a full folder path.`);
    if (switchTo !== undefined && (typeof switchTo !== "string" || !isAbsoluteDir(switchTo))) throw new Error(`${file} has a "switchTo" that isn't a full folder path.`);
    if (moveTo !== undefined && switchTo !== undefined) throw new Error(`${file} has both "moveTo" and "switchTo". Keep one, or delete the file to use the data in the folder beside it.`);
    if (moveTo !== undefined) return { dir, moveTo };
    if (switchTo !== undefined) return { dir, switchTo };
    return { dir };
}

/** The home folder's .paperboard, where the data is unless it was moved. */
export function defaultDataDir(home: string, join: (...parts: string[]) => string): string {
    return join(home, ".paperboard");
}

/**
 * The data folder. `read` gives a file's text, or null when there is none;
 * anything else it throws is thrown on.
 */
export function paperboardDirIn(home: string, join: (...parts: string[]) => string, read: (file: string) => string | null): string {
    const env = process.env.PAPERBOARD_DIR;
    // `process.env.X = undefined` stores the text "undefined", which would
    // put Paperboard's data in a folder of that name wherever this runs
    if (env === "undefined" || env === "null") {
        throw new Error(`PAPERBOARD_DIR is "${env}": a missing value was written into the environment as text. Set it to the data folder's path, or unset it.`);
    }
    if (env) return env;
    return locatedDataDir(home, join, read);
}

/**
 * The data folder of the account whose home folder is `home`, as its
 * .paperboard says, leaving PAPERBOARD_DIR out: it may be another account's.
 */
export function locatedDataDir(home: string, join: (...parts: string[]) => string, read: (file: string) => string | null): string {
    const folder = defaultDataDir(home, join);
    const file = join(folder, LOCATION_FILE);
    const text = read(file);
    return text === null ? folder : parseLocation(text, file).dir;
}

/** `read` for paperboardDirIn over Node's fs: a missing file is null, any other failure throws. */
export function readFileIfThere(fs: typeof fsType): (file: string) => string | null {
    return (file) => {
        try {
            return fs.readFileSync(file, "utf8");
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw err;
        }
    };
}
