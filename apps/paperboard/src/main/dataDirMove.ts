// Moving Paperboard's data folder, chosen in Settings. The choice is written
// to location.json in Paperboard's folder of the system's app data (PaperAPI's
// dataDir.ts) and takes effect at the next start, before anything opens the
// folder:
//
//   { "dir": "<where the data is>", "moveTo": "<where it goes next start>" }
//   { "dir": "<where the data is>", "switchTo": "<the folder the next start uses as it is>" }
//
// The start that makes it (dataDirMover.ts) holds Electron's single-instance
// lock first, so one start makes it at a time, and reads the move only then.
//
// The data is never in two halves. On one disk the folder is renamed in one
// step. Otherwise it is copied whole into a staging folder inside the new
// one (which may be a drive's own folder, whose parent no one may write in)
// and moved out of it into place, while location.json still names the old
// folder, which stays as it was; only once the new folder holds everything
// does location.json name it, and only then is the old one removed. A move
// that stops part way (a crash, a full disk) leaves the staging folder, and
// the next start empties the new folder and redoes the move.
//
// Kept free of Electron so it is tested against real folders.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { defaultDataDir, isAbsoluteDir, locationFile, parseLocation, type DataLocation } from "@mileniumhq/paperapi/dataDir";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { writeFileAtomicSync } from "@mileniumhq/paperapi/fs";
import { t } from "../shared/lang";

/** Whose data: a home folder, and the environment that says where its app data is. */
export interface Account {
    home: string;
    env: Record<string, string | undefined>;
}
const THIS_ACCOUNT: Account = { home: os.homedir(), env: process.env };

/** where a copy fills up inside the new folder before it moves into place */
const STAGING = ".paperboard-moving";

const locationOf = (account: Account) => locationFile(account.home, path.join, account.env);
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
/** `inner` is `outer` or below it */
const within = (outer: string, inner: string) => {
    const rel = path.relative(outer, inner);
    // "..x" is a folder inside; only ".." itself or "../…" climbs out
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

function readLocation(account: Account): DataLocation | null {
    const file = locationOf(account);
    let text: string;
    try {
        text = fs.readFileSync(file, "utf8");
    } catch (err) {
        if (errorCode(err) === "ENOENT") return null;
        throw err;
    }
    return parseLocation(text, file);
}

/** Says where the data is, and the change that waits; no file at all for the home folder's .paperboard. */
function writeLocation(account: Account, location: DataLocation): void {
    const file = locationOf(account);
    if (!location.moveTo && !location.switchTo && same(path.resolve(location.dir), defaultDataDir(account.home, path.join))) {
        fs.rmSync(file, { force: true });
        return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomicSync(file, `${JSON.stringify(location, null, 4)}\n`);
}

/** What is in a folder; nothing when there is no folder. */
function contents(dir: string): string[] {
    try {
        return fs.readdirSync(dir);
    } catch (err) {
        if (errorCode(err) === "ENOENT") return [];
        throw err;
    }
}

/** Why a file operation failed, in plain words where the reason is a common one. */
function plainly(err: unknown): string {
    const file = (err as NodeJS.ErrnoException | undefined)?.path;
    switch (errorCode(err)) {
        case "ENOSPC":
            return t("dataDirMove.diskFull");
        case "EACCES":
        case "EPERM":
            return t("dataDirMove.notWritable");
        case "EROFS":
            return t("dataDirMove.readOnly");
        case "ENOENT":
            return file ? t("dataDirMove.missing", { path: file }) : t("dataDirMove.reason", { reason: errorMessage(err) });
        default:
            return t("dataDirMove.reason", { reason: errorMessage(err) });
    }
}

/** `dir` with every link resolved, as far as it exists; the part not made yet is added back as written. */
function realPath(dir: string): string {
    const missing: string[] = [];
    for (let up = path.resolve(dir); ; up = path.dirname(up)) {
        try {
            return path.join(fs.realpathSync.native(up), ...missing);
        } catch (err) {
            const code = errorCode(err);
            if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
        }
        if (path.dirname(up) === up) return path.resolve(dir);
        missing.unshift(path.basename(up));
    }
}

/**
 * Whether `inner` is `outer` or inside it, by what the disk says rather than
 * by how the paths are written: links are resolved, and each folder above
 * `inner` is compared by identity, so another case on a disk that ignores
 * case names the same folder too.
 */
function contains(outer: string, inner: string): boolean {
    const realOuter = realPath(outer);
    const realInner = realPath(inner);
    if (within(realOuter, realInner)) return true;
    let folder: fs.BigIntStats;
    try {
        folder = fs.statSync(realOuter, { bigint: true });
    } catch (err) {
        if (errorCode(err) === "ENOENT") return false;
        throw err;
    }
    for (let up = realInner; ; up = path.dirname(up)) {
        try {
            const here = fs.statSync(up, { bigint: true });
            if (here.dev === folder.dev && here.ino === folder.ino) return true;
        } catch (err) {
            const code = errorCode(err);
            if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
        }
        if (path.dirname(up) === up) return false;
    }
}

/** Why `to` can't hold the data in `from` because one is inside the other, or null. */
function overlap(from: string, to: string): string | null {
    if (same(path.resolve(from), path.resolve(to))) return t("dataDirMove.sameFolder");
    if (contains(from, to)) return contains(to, from) ? t("dataDirMove.sameFolder") : t("dataDirMove.insideCurrent");
    if (contains(to, from)) return t("dataDirMove.currentInside");
    return null;
}

const isPaperboardFolder = (dir: string) => fs.existsSync(path.join(dir, "local")) || fs.existsSync(path.join(dir, "panels"));

/** Why the data can't go to `to`, or null when it can. */
export function refusalFor(current: string, to: string, migrate: boolean): string | null {
    if (!isAbsoluteDir(to)) return t("dataDirMove.fullPath");
    const target = path.resolve(to);
    let overlapping: string | null;
    try {
        overlapping = overlap(current, target);
    } catch { // quiet: the refusal is shown on the folder field
        return t("dataDirMove.unreadable");
    }
    if (overlapping) return overlapping;
    let stat: fs.Stats | undefined;
    try {
        stat = fs.statSync(target);
    } catch (err) {
        if (errorCode(err) !== "ENOENT") return t("dataDirMove.unreadable");
    }
    if (stat && !stat.isDirectory()) return t("dataDirMove.isFile");
    let inside: string[];
    try {
        inside = stat ? contents(target) : [];
    } catch { // quiet: the refusal is shown on the folder field
        return t("dataDirMove.unreadable");
    }
    if (migrate && inside.length > 0) return t("dataDirMove.notEmpty");
    if (!migrate && inside.length > 0 && !isPaperboardFolder(target)) return t("dataDirMove.otherFiles");
    // the nearest folder that exists is where the new one is made
    let up = target;
    while (!fs.existsSync(up)) {
        const parent = path.dirname(up);
        // a drive or share that isn't there
        if (parent === up) return t("dataDirMove.missing", { path: up });
        up = parent;
    }
    try {
        fs.accessSync(up, fs.constants.W_OK);
    } catch { // quiet: the refusal is shown on the folder field
        return t("dataDirMove.cannotWrite", { path: up });
    }
    return null;
}

/**
 * Has the next start use `to`: moving the data there when `migrate`, else
 * starting in it as it is. This start keeps the folder it has. Throws why it
 * can't, with nothing changed.
 */
export function chooseDataDir(current: string, to: string, migrate: boolean, account = THIS_ACCOUNT): void {
    const refusal = refusalFor(current, to, migrate);
    if (refusal) throw new Error(refusal);
    const target = path.resolve(to);
    writeLocation(account, migrate ? { dir: path.resolve(current), moveTo: target } : { dir: path.resolve(current), switchTo: target });
}

/** A change of data folder that waits for the next start. */
export interface PendingMove {
    from: string;
    to: string;
    /** the data goes along; otherwise the next start uses `to` as it is */
    migrate: boolean;
}

/** The change a start has to make first, if one waits. */
export function pendingMove(account = THIS_ACCOUNT): PendingMove | null {
    const location = readLocation(account);
    if (location?.moveTo) return { from: location.dir, to: location.moveTo, migrate: true };
    if (location?.switchTo) return { from: location.dir, to: location.switchTo, migrate: false };
    return null;
}

/** Whether process `pid` still runs. */
export function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        // another account's process is still alive
        return errorCode(err) === "EPERM";
    }
}

/** How far a copy is: entries (files, folders, links) copied of all of them. */
export interface MoveProgress {
    done: number;
    total: number;
}

export interface MoveOptions {
    account?: Account;
    onProgress?: (progress: MoveProgress) => void;
    /** for tests */
    copy?: typeof fs.promises.cp;
}

/**
 * Makes `move`, which the caller read while holding the single-instance
 * lock, after nothing runs from the old folder anymore. Returns why it
 * couldn't, in which case the data stays whole where it was and the next
 * start uses it from there; null when it is done; a MovedWithLeftovers when
 * it is done but the old folder couldn't be emptied.
 */
export async function makeDataDirMove(move: PendingMove, options: MoveOptions = {}): Promise<Error | null> {
    const account = options.account ?? THIS_ACCOUNT;
    return move.migrate ? moveData(move.from, move.to, account, options.onProgress ?? (() => undefined), options.copy ?? fs.promises.cp) : switchData(move.from, move.to, account);
}

/** Has the next start keep the data where it is, when a move waits: what a start does when it is cancelled. */
export function cancelDataDirMove(move: PendingMove, account = THIS_ACCOUNT): void {
    writeLocation(account, { dir: move.from });
}

/** Starts in `to` as it is, when it is still empty or a Paperboard folder. */
function switchData(from: string, to: string, account: Account): Error | null {
    let inside: string[];
    try {
        inside = contents(to);
    } catch (err) {
        writeLocation(account, { dir: from });
        return new Error(t("dataDirMove.stillThere", { reason: plainly(err) }));
    }
    if (inside.length > 0 && !isPaperboardFolder(to)) {
        writeLocation(account, { dir: from });
        return new Error(t("dataDirMove.stillThere", { reason: t("dataDirMove.otherFilesNow", { path: to }) }));
    }
    writeLocation(account, { dir: to });
    return null;
}

/** Everything a copy of `names` in `dir` goes through, for its progress. */
async function countEntries(dir: string, names: string[]): Promise<number> {
    let total = 0;
    for (const name of names) {
        const full = path.join(dir, name);
        const stat = await fs.promises.lstat(full);
        if (!copied(stat)) continue;
        total += 1;
        if (stat.isDirectory()) total += (await fs.promises.readdir(full, { recursive: true, withFileTypes: true })).filter(copied).length;
    }
    return total;
}

/** A socket or a pipe is a running program's, gone with it: a copy leaves it out. */
const copied = (entry: { isSocket(): boolean; isFIFO(): boolean }) => !entry.isSocket() && !entry.isFIFO();

/** The move was made, but the old folder couldn't be emptied. */
export class MovedWithLeftovers extends Error {}

async function moveData(from: string, to: string, account: Account, onProgress: (progress: MoveProgress) => void, copy: typeof fs.promises.cp): Promise<Error | null> {
    // inside the new folder, which may be a drive's own: its parent may be no one's to write in
    const staging = path.join(to, STAGING);
    const madeTo = !fs.existsSync(to);
    let filling = false;
    const giveUp = (why: string) => {
        // first, so the next start opens on the data whatever happens below
        writeLocation(account, { dir: from });
        // `to` was empty when the move began: what is in it now, this start put there
        if (filling) {
            try {
                clearFolder(to);
                if (madeTo) fs.rmSync(to, { recursive: true, force: true });
            } catch (err) {
                return new Error(t("dataDirMove.stillThereLeft", { reason: why, path: to, cleanup: plainly(err) }));
            }
        }
        return new Error(t("dataDirMove.stillThere", { reason: why }));
    };
    if (!fs.existsSync(from)) {
        // a rename that was done when the last start stopped
        if (isPaperboardFolder(to)) {
            writeLocation(account, { dir: to });
            return null;
        }
        // a drive that isn't plugged in yet: the data is somewhere, not here
        return giveUp(t("dataDirMove.missing", { path: from }));
    }
    try {
        // checked again here: the folders may have changed since the move was chosen
        const overlapping = overlap(from, to);
        if (overlapping) return giveUp(overlapping);
        // a move into `to` that stopped part way left its staging folder, and
        // everything else in `to` came from it: it is redone from the start
        if (fs.existsSync(staging)) clearFolder(to);
        if (contents(to).length > 0) return giveUp(t("dataDirMove.notEmptyAnymore", { path: to }));
        // one disk: one rename
        try {
            fs.mkdirSync(path.dirname(to), { recursive: true });
            fs.renameSync(from, to);
            writeLocation(account, { dir: to });
            return null;
        } catch { // quiet: another disk, a mount point or Windows: a rename moves nothing, so the data is copied below
        }
        const names = contents(from);
        const progress: MoveProgress = { done: 0, total: await countEntries(from, names) };
        onProgress({ ...progress });
        fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
        filling = true;
        // the old folder is read as it is: nothing runs from it
        for (const name of names) {
            await copy(path.join(from, name), path.join(staging, name), {
                recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, preserveTimestamps: true,
                filter: async (source) => {
                    if (!copied(await fs.promises.lstat(source))) return false;
                    progress.done = Math.min(progress.done + 1, progress.total);
                    onProgress({ ...progress });
                    return true;
                },
            });
        }
        // whole, then into place; until the staging folder is gone, location.json names the old folder
        for (const name of fs.readdirSync(staging)) fs.renameSync(path.join(staging, name), path.join(to, name));
        fs.rmdirSync(staging);
        filling = false;
    } catch (err) {
        return giveUp(plainly(err));
    }
    // from here the new folder is the data
    writeLocation(account, { dir: to });
    try {
        clearFolder(from);
    } catch (err) {
        return new MovedWithLeftovers(t("dataDirMove.leftovers", { path: from, reason: plainly(err) }));
    }
    try {
        fs.rmdirSync(from);
    } catch { // quiet: an empty folder this account can't remove, such as a drive's own, stays
    }
    return null;
}

/** Empties a folder. */
function clearFolder(dir: string): void {
    for (const name of contents(dir)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
}
