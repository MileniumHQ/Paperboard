// Moving Paperboard's data folder, chosen in Settings. The choice is written
// to ~/.paperboard/location.json (PaperAPI's dataDir.ts) and takes effect at
// the next start, before anything opens the folder:
//
//   { "dir": "<where the data is>", "moveTo": "<where it goes next start>" }
//   { "dir": "<where the data is>", "switchTo": "<the folder the next start uses as it is>" }
//
// One start makes the move at a time: it holds moving.lock in the home
// folder's .paperboard while it does, and a second start waits for it.
//
// The data is never in two halves. On one disk the folder is renamed in one
// step. Otherwise it is copied whole into a staging folder inside the new
// one (which may be a drive's own folder, whose parent no one may write in)
// and moved out of it into place, while location.json still names the old
// folder, which stays as it was; only once the new folder holds everything
// does location.json name it, and only then is the old one emptied. A move
// that stops part way (a crash, a full disk) leaves the staging folder, and
// the next launch empties the new folder and redoes the move.
//
// Kept free of Electron so it is tested against real folders.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { defaultDataDir, isAbsoluteDir, LOCATION_FILE, parseLocation, type DataLocation } from "@mileniumhq/paperapi/dataDir";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { writeFileAtomicSync } from "@mileniumhq/paperapi/fs";

type PendingLocation = DataLocation;

const LOCK_FILE = "moving.lock";
/** where a copy fills up inside the new folder before it moves into place */
const STAGING = ".paperboard-moving";

const homeFolder = (home: string) => defaultDataDir(home, path.join);
const locationFile = (home: string) => path.join(homeFolder(home), LOCATION_FILE);
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
/** `inner` is `outer` or below it */
const within = (outer: string, inner: string) => {
    const rel = path.relative(outer, inner);
    // "..x" is a folder inside; only ".." itself or "../…" climbs out
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

function readPending(home: string): PendingLocation | null {
    let text: string;
    try {
        text = fs.readFileSync(locationFile(home), "utf8");
    } catch (err) {
        if (errorCode(err) === "ENOENT") return null;
        throw err;
    }
    return parseLocation(text, locationFile(home));
}

/** Says the data is at `dir` (nothing at all for the home folder's .paperboard), with a move to `moveTo` waiting. */
function writePending(home: string, location: PendingLocation): void {
    const file = locationFile(home);
    if (!location.moveTo && !location.switchTo && same(path.resolve(location.dir), homeFolder(home))) {
        fs.rmSync(file, { force: true });
        return;
    }
    writeFileAtomicSync(file, `${JSON.stringify(location, null, 4)}\n`);
}

/** What is in a data folder, leaving out the home folder's location.json and moving.lock, which say where the data is and who moves it. */
function contents(dir: string, home: string): string[] {
    let names: string[];
    try {
        names = fs.readdirSync(dir);
    } catch (err) {
        if (errorCode(err) === "ENOENT") return [];
        throw err;
    }
    return same(path.resolve(dir), homeFolder(home)) ? names.filter((name) => name !== LOCATION_FILE && name !== LOCK_FILE) : names;
}

const isPaperboardFolder = (dir: string) => fs.existsSync(path.join(dir, "local")) || fs.existsSync(path.join(dir, "panels"));

/** Why the data can't go to `to`, or null when it can. */
export function refusalFor(current: string, to: string, migrate: boolean, home = os.homedir()): string | null {
    if (!isAbsoluteDir(to)) return "Choose a full folder path.";
    const from = path.resolve(current);
    const target = path.resolve(to);
    if (same(from, target)) return "That's the folder Paperboard uses now.";
    if (within(from, target)) return "That folder is inside the one Paperboard uses now.";
    if (within(target, from)) return "The folder Paperboard uses now is inside that one.";
    const home_ = homeFolder(home);
    if (!same(target, home_) && within(home_, target)) return `Choose a folder outside ${home_}.`;
    let stat: fs.Stats | undefined;
    try {
        stat = fs.statSync(target);
    } catch (err) {
        if (errorCode(err) !== "ENOENT") return `That folder can't be read: ${errorMessage(err)}`;
    }
    if (stat && !stat.isDirectory()) return "That's a file, not a folder.";
    const inside = stat ? contents(target, home) : [];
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
export function chooseDataDir(current: string, to: string, migrate: boolean, home = os.homedir()): void {
    const refusal = refusalFor(current, to, migrate, home);
    if (refusal) throw new Error(refusal);
    const target = path.resolve(to);
    writePending(home, migrate ? { dir: path.resolve(current), moveTo: target } : { dir: path.resolve(current), switchTo: target });
}

/** The change a start has to make first, if one waits. */
export function pendingMove(home = os.homedir()): { from: string; to: string; migrate: boolean } | null {
    const location = readPending(home);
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

/** Another start is making the move now: this one waits for it, then looks again. */
export class MoveUnderway extends Error {}

/** Takes moving.lock for this process, or says which live process holds it. */
function takeLock(home: string): number | null {
    const file = path.join(homeFolder(home), LOCK_FILE);
    for (;;) {
        try {
            fs.writeFileSync(file, String(process.pid), { flag: "wx" });
            return null;
        } catch (err) {
            if (errorCode(err) !== "EEXIST") throw err;
        }
        const holder = Number.parseInt(fs.readFileSync(file, "utf8"), 10);
        if (Number.isInteger(holder) && holder !== process.pid && alive(holder)) return holder;
        // a start that stopped part way left it
        fs.rmSync(file, { force: true });
    }
}

/**
 * Makes the change that waits, before anything opens the folder. Returns why
 * it couldn't, in which case the data stays whole where it was and is used
 * from there; null when there was none or it is done; a MoveUnderway when
 * another start is making it. `inUse` says whether something still runs from
 * the old folder; `copy` is for tests.
 */
export function finishDataDirMove(inUse: (dir: string) => string | null, home = os.homedir(), copy: typeof fs.cpSync = fs.cpSync): Error | null {
    const move = pendingMove(home);
    if (!move) return null;
    const holder = takeLock(home);
    if (holder !== null) return new MoveUnderway(`Paperboard is moving its data to ${move.to}. It opens once the move is done.`);
    try {
        return move.migrate ? moveData(move.from, move.to, inUse, home, copy) : switchData(move.from, move.to, home);
    } finally {
        fs.rmSync(path.join(homeFolder(home), LOCK_FILE), { force: true });
    }
}

/** Starts in `to` as it is, when it is still empty or a Paperboard folder. */
function switchData(from: string, to: string, home: string): Error | null {
    let inside: string[];
    try {
        inside = contents(to, home);
    } catch (err) {
        writePending(home, { dir: from });
        return new Error(`Paperboard couldn't use ${to}: ${errorMessage(err)}. It uses ${from}.`);
    }
    if (inside.length > 0 && !isPaperboardFolder(to)) {
        writePending(home, { dir: from });
        return new Error(`Paperboard couldn't use ${to}: it holds other files now. It uses ${from}.`);
    }
    writePending(home, { dir: to });
    return null;
}

function moveData(from: string, to: string, inUse: (dir: string) => string | null, home: string, copy: typeof fs.cpSync): Error | null {
    // inside the new folder, which may be a drive's own: its parent may be no one's to write in
    const staging = path.join(to, STAGING);
    const madeTo = !fs.existsSync(to);
    let filling = false;
    const giveUp = (why: string) => {
        // `to` was empty when the move began: what is in it now, this start put there
        if (filling) {
            clearFolder(to, home);
            if (madeTo) fs.rmSync(to, { recursive: true, force: true });
        }
        writePending(home, { dir: from });
        return new Error(`Paperboard couldn't move its data to ${to}: ${why} Your data is still in ${from}, and Paperboard uses it from there.`);
    };
    if (!fs.existsSync(from)) {
        // a rename that was done when the last start stopped
        if (isPaperboardFolder(to)) {
            writePending(home, { dir: to });
            return null;
        }
        // a drive that isn't plugged in yet: the data is somewhere, not here
        return giveUp(`${from} isn't there.`);
    }
    try {
        const busy = inUse(from);
        if (busy) return giveUp(busy);
        // a move into `to` that stopped part way left its staging folder, and
        // everything else in `to` came from it: it is redone from the start
        if (fs.existsSync(staging)) clearFolder(to, home);
        if (contents(to, home).length > 0) return giveUp(`${to} isn't empty anymore.`);
        // one disk, and neither is the home folder's .paperboard, which keeps location.json: one rename
        if (!same(path.resolve(from), homeFolder(home)) && !same(path.resolve(to), homeFolder(home))) {
            try {
                fs.mkdirSync(path.dirname(to), { recursive: true });
                fs.renameSync(from, to);
                writePending(home, { dir: to });
                return null;
            } catch { // quiet: another disk, a mount point or Windows: a rename moves nothing, so the data is copied below
            }
        }
        const names = contents(from, home);
        fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
        filling = true;
        // the old folder is read as it is: nothing runs from it
        for (const name of names) copy(path.join(from, name), path.join(staging, name), { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, preserveTimestamps: true });
        // whole, then into place; until the staging folder is gone, location.json names the old folder
        for (const name of fs.readdirSync(staging)) fs.renameSync(path.join(staging, name), path.join(to, name));
        fs.rmdirSync(staging);
        filling = false;
    } catch (err) {
        return giveUp(`${errorMessage(err)}.`);
    }
    // from here the new folder is the data
    writePending(home, { dir: to });
    try {
        clearFolder(from, home);
        if (!same(path.resolve(from), homeFolder(home))) fs.rmdirSync(from);
    } catch (err) {
        return new Error(`Paperboard moved its data to ${to}, but couldn't remove what was left in ${from}: ${errorMessage(err)}. You can delete it yourself.`);
    }
    return null;
}

/** Empties a data folder, keeping the home folder's location.json and moving.lock. */
function clearFolder(dir: string, home: string): void {
    for (const name of contents(dir, home)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
}
