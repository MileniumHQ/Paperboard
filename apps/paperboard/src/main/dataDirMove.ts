// Moving Paperboard's data folder, chosen in Settings. The choice is written
// to ~/.paperboard/location.json (PaperAPI's dataDir.ts) and takes effect at
// the next start, before anything opens the folder:
//
//   { "dir": "<where the data is>", "moveTo": "<where it goes next start>" }
//
// The data is never in two halves. On one disk the folder is renamed in one
// step. Across disks it is copied beside the new place and renamed into it
// whole, while location.json still names the old folder, which stays as it
// was; only once the new folder holds everything does location.json name it,
// and only then is the old one emptied. A move that stops part way (a crash,
// a full disk) is redone from the start on the next launch, over a copy that
// is thrown away.
//
// Kept free of Electron so it is tested against real folders.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { defaultDataDir, isAbsoluteDir, LOCATION_FILE, parseLocation, type DataLocation } from "@mileniumhq/paperapi/dataDir";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { writeFileAtomicSync } from "@mileniumhq/paperapi/fs";

type PendingLocation = DataLocation;

const homeFolder = (home: string) => defaultDataDir(home, path.join);
const locationFile = (home: string) => path.join(homeFolder(home), LOCATION_FILE);
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
/** `inner` is `outer` or below it */
const within = (outer: string, inner: string) => {
    const rel = path.relative(outer, inner);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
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
    if (!location.moveTo && same(path.resolve(location.dir), homeFolder(home))) {
        fs.rmSync(file, { force: true });
        return;
    }
    writeFileAtomicSync(file, `${JSON.stringify(location, null, 4)}\n`);
}

/** What is in a data folder, leaving out the home folder's location.json, which says where the data is. */
function contents(dir: string, home: string): string[] {
    let names: string[];
    try {
        names = fs.readdirSync(dir);
    } catch (err) {
        if (errorCode(err) === "ENOENT") return [];
        throw err;
    }
    return same(dir, homeFolder(home)) ? names.filter((name) => name !== LOCATION_FILE) : names;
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
    while (!fs.existsSync(up)) up = path.dirname(up);
    try {
        fs.accessSync(up, fs.constants.W_OK);
    } catch { // quiet: the refusal is shown on the folder field
        return `You can't write in ${up}.`;
    }
    return null;
}

/**
 * Has the next start use `to`: moving the data there when `migrate`, else
 * starting in it as it is. Throws why it can't, with nothing changed.
 */
export function chooseDataDir(current: string, to: string, migrate: boolean, home = os.homedir()): void {
    const refusal = refusalFor(current, to, migrate, home);
    if (refusal) throw new Error(refusal);
    const target = path.resolve(to);
    writePending(home, migrate ? { dir: path.resolve(current), moveTo: target } : { dir: target });
}

/** The move a start has to make first, if one waits. */
export function pendingMove(home = os.homedir()): { from: string; to: string } | null {
    const location = readPending(home);
    return location?.moveTo ? { from: location.dir, to: location.moveTo } : null;
}

/**
 * Makes the move that waits, before anything opens the folder. Returns why
 * it couldn't, in which case the data stays whole where it was and is used
 * from there; null when there was none or it is done. `inUse` says whether
 * something still runs from the old folder; `copy` is for tests.
 */
export function finishDataDirMove(inUse: (dir: string) => string | null, home = os.homedir(), copy: typeof fs.cpSync = fs.cpSync): Error | null {
    const move = pendingMove(home);
    if (!move) return null;
    const { from, to } = move;
    const staging = `${to}.moving`;
    const giveUp = (why: string) => {
        fs.rmSync(staging, { recursive: true, force: true });
        writePending(home, { dir: from });
        return new Error(`Paperboard couldn't move its data to ${to}: ${why} Your data is still in ${from}, and Paperboard uses it from there.`);
    };
    // a rename that was done when the last start stopped
    if (!fs.existsSync(from) && fs.existsSync(to)) {
        writePending(home, { dir: to });
        return null;
    }
    try {
        const busy = inUse(from);
        if (busy) return giveUp(busy);
        // one disk, and neither is the home folder's .paperboard, which keeps location.json: one rename
        if (!same(path.resolve(from), homeFolder(home)) && !same(path.resolve(to), homeFolder(home))) {
            if (fs.existsSync(to)) {
                if (contents(to, home).length > 0) return giveUp(`${to} isn't empty anymore.`);
                fs.rmdirSync(to);
            }
            try {
                fs.mkdirSync(path.dirname(to), { recursive: true });
                fs.renameSync(from, to);
                writePending(home, { dir: to });
                return null;
            } catch (err) {
                // another disk: copied below
                if (errorCode(err) !== "EXDEV") throw err;
            }
        }
        // a copy a stopped move left is redone from the start
        fs.rmSync(staging, { recursive: true, force: true });
        const names = contents(from, home);
        fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
        // the old folder is read as it is: nothing runs from it
        for (const name of names) copy(path.join(from, name), path.join(staging, name), { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, preserveTimestamps: true });
        // the new folder appears whole, in one step
        if (fs.existsSync(to)) {
            if (contents(to, home).length > 0) return giveUp(`${to} isn't empty anymore.`);
            if (same(to, homeFolder(home))) {
                for (const name of fs.readdirSync(staging)) fs.renameSync(path.join(staging, name), path.join(to, name));
                fs.rmdirSync(staging);
            } else {
                fs.rmdirSync(to);
                fs.renameSync(staging, to);
            }
        } else {
            fs.renameSync(staging, to);
        }
    } catch (err) {
        return giveUp(`${errorMessage(err)}.`);
    }
    // from here the new folder is the data
    writePending(home, { dir: to });
    try {
        for (const name of contents(from, home)) fs.rmSync(path.join(from, name), { recursive: true, force: true });
        if (!same(path.resolve(from), homeFolder(home))) fs.rmdirSync(from);
    } catch (err) {
        return new Error(`Paperboard moved its data to ${to}, but couldn't remove what was left in ${from}: ${errorMessage(err)}. You can delete it yourself.`);
    }
    return null;
}
