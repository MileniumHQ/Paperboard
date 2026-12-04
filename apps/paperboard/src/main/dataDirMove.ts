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
            return "The disk is full.";
        case "EACCES":
        case "EPERM":
            return "You can't write in that folder.";
        case "EROFS":
            return "That disk is read-only.";
        case "ENOENT":
            return file ? `${file} isn't there.` : `${errorMessage(err)}.`;
        default:
            return `${errorMessage(err)}.`;
    }
}

const isPaperboardFolder = (dir: string) => fs.existsSync(path.join(dir, "local")) || fs.existsSync(path.join(dir, "panels"));

/** Why the data can't go to `to`, or null when it can. */
export function refusalFor(current: string, to: string, migrate: boolean): string | null {
    if (!isAbsoluteDir(to)) return "Choose a full folder path.";
    const from = path.resolve(current);
    const target = path.resolve(to);
    if (same(from, target)) return "That's the folder Paperboard uses now.";
    if (within(from, target)) return "That folder is inside the one Paperboard uses now.";
    if (within(target, from)) return "The folder Paperboard uses now is inside that one.";
    let stat: fs.Stats | undefined;
    try {
        stat = fs.statSync(target);
    } catch (err) {
        if (errorCode(err) !== "ENOENT") return `That folder can't be read: ${errorMessage(err)}`;
    }
    if (stat && !stat.isDirectory()) return "That's a file, not a folder.";
    const inside = stat ? contents(target) : [];
    if (migrate && inside.length > 0) return "Choose an empty folder to move into.";
    if (!migrate && inside.length > 0 && !isPaperboardFolder(target)) return "That folder holds other files. Choose an empty folder, or one Paperboard used before.";
    // the nearest folder that exists is where the new one is made
    let up = target;
    while (!fs.existsSync(up)) {
        const parent = path.dirname(up);
        // a drive or share that isn't there
        if (parent === up) return `${up} isn't there.`;
        up = parent;
    }
    try {
        fs.accessSync(up, fs.constants.W_OK);
    } catch { // quiet: the refusal is shown on the folder field
        return `You can't write in ${up}.`;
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
 * start uses it from there; null when it is done.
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
        return new Error(`${plainly(err)} Your data is still where it was.`);
    }
    if (inside.length > 0 && !isPaperboardFolder(to)) {
        writeLocation(account, { dir: from });
        return new Error(`${to} has other files in it now. Your data is still where it was.`);
    }
    writeLocation(account, { dir: to });
    return null;
}

/** Everything a copy of `names` in `dir` goes through, for its progress. */
async function countEntries(dir: string, names: string[]): Promise<number> {
    let total = 0;
    for (const name of names) {
        const full = path.join(dir, name);
        total += 1;
        if ((await fs.promises.lstat(full)).isDirectory()) total += (await fs.promises.readdir(full, { recursive: true })).length;
    }
    return total;
}

async function moveData(from: string, to: string, account: Account, onProgress: (progress: MoveProgress) => void, copy: typeof fs.promises.cp): Promise<Error | null> {
    // inside the new folder, which may be a drive's own: its parent may be no one's to write in
    const staging = path.join(to, STAGING);
    const madeTo = !fs.existsSync(to);
    let filling = false;
    const giveUp = (why: string) => {
        // `to` was empty when the move began: what is in it now, this start put there
        if (filling) {
            clearFolder(to);
            if (madeTo) fs.rmSync(to, { recursive: true, force: true });
        }
        writeLocation(account, { dir: from });
        return new Error(`${why} Your data is still where it was.`);
    };
    if (!fs.existsSync(from)) {
        // a rename that was done when the last start stopped
        if (isPaperboardFolder(to)) {
            writeLocation(account, { dir: to });
            return null;
        }
        // a drive that isn't plugged in yet: the data is somewhere, not here
        return giveUp(`${from} isn't there.`);
    }
    try {
        // a move into `to` that stopped part way left its staging folder, and
        // everything else in `to` came from it: it is redone from the start
        if (fs.existsSync(staging)) clearFolder(to);
        if (contents(to).length > 0) return giveUp(`${to} isn't empty anymore.`);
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
                filter: () => {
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
        return new Error(`Your data was moved, but ${from} couldn't be emptied. ${plainly(err)} You can delete it yourself.`);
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
