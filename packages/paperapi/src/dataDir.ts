// Where Paperboard's data is: PAPERBOARD_DIR, else where Settings moved it
// (location.json in Paperboard's folder of the system's app data), else
// .paperboard in the home folder. One rule for the daemon, the app and the
// SDK. Kept free of Node imports: callers hand in how to read a file.
import type * as fsType from "fs";

type Join = (...parts: string[]) => string;
type Env = Record<string, string | undefined>;

/** The file that says where the data went, in settingsFolder(). */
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

/**
 * Paperboard's folder in the system's app data, where Electron would keep
 * the app's own data (Paperboard keeps that in the data folder): the one
 * thing kept there is where the data folder is. `env` is the account's own;
 * another account's is unknown, so its defaults are used.
 */
export function settingsFolder(home: string, join: Join, env: Env = process.env, platform: string = process.platform): string {
    const appData =
        platform === "win32" ? env.APPDATA || join(home, "AppData", "Roaming")
        : platform === "darwin" ? join(home, "Library", "Application Support")
        : env.XDG_CONFIG_HOME || join(home, ".config");
    return join(appData, "Paperboard");
}

/** The file that says where the data folder is, when Settings moved it. */
export function locationFile(home: string, join: Join, env: Env = process.env, platform: string = process.platform): string {
    return join(settingsFolder(home, join, env, platform), LOCATION_FILE);
}

/** location.json's contents; throws why it isn't one, so data is never looked for in the wrong place. */
export function parseLocation(text: string, file: string): DataLocation {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (err) {
        throw new Error(`${file} isn't JSON (${(err as Error).message}). Fix it or delete it to use .paperboard in the home folder.`);
    }
    const { dir, moveTo, switchTo } = (raw ?? {}) as Record<string, unknown>;
    if (typeof dir !== "string" || !isAbsoluteDir(dir)) throw new Error(`${file} names no full folder path in "dir". Fix it or delete it to use .paperboard in the home folder.`);
    if (moveTo !== undefined && (typeof moveTo !== "string" || !isAbsoluteDir(moveTo))) throw new Error(`${file} has a "moveTo" that isn't a full folder path.`);
    if (switchTo !== undefined && (typeof switchTo !== "string" || !isAbsoluteDir(switchTo))) throw new Error(`${file} has a "switchTo" that isn't a full folder path.`);
    if (moveTo !== undefined && switchTo !== undefined) throw new Error(`${file} has both "moveTo" and "switchTo". Keep one, or delete the file to use .paperboard in the home folder.`);
    if (moveTo !== undefined) return { dir, moveTo };
    if (switchTo !== undefined) return { dir, switchTo };
    return { dir };
}

/** The home folder's .paperboard, where the data is unless it was moved. */
export function defaultDataDir(home: string, join: Join): string {
    return join(home, ".paperboard");
}

/**
 * The data folder. `read` gives a file's text, or null when there is none;
 * anything else it throws is thrown on.
 */
export function paperboardDirIn(home: string, join: Join, read: (file: string) => string | null, env: Env = process.env): string {
    const dir = env.PAPERBOARD_DIR;
    // `process.env.X = undefined` stores the text "undefined", which would
    // put Paperboard's data in a folder of that name wherever this runs
    if (dir === "undefined" || dir === "null") {
        throw new Error(`PAPERBOARD_DIR is "${dir}": a missing value was written into the environment as text. Set it to the data folder's path, or unset it.`);
    }
    if (dir) return dir;
    return locatedDataDir(home, join, read, env);
}

/**
 * The data folder of the account whose home folder is `home`, as Settings
 * left it, leaving PAPERBOARD_DIR out: it may be another account's. `env` is
 * that account's environment; {} for another account.
 */
export function locatedDataDir(home: string, join: Join, read: (file: string) => string | null, env: Env = process.env): string {
    const file = locationFile(home, join, env);
    const text = read(file);
    return text === null ? defaultDataDir(home, join) : parseLocation(text, file).dir;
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
