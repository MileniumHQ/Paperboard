// Electron's own data (Chromium profile: cookies, local storage, caches,
// crash dumps, logs, and the app updater's downloads) lives with the rest of
// Paperboard in <PAPERBOARD_DIR>/local/electron instead of the platform's
// app-data folder (~/.config/Paperboard, ~/Library/Application Support/
// Paperboard, %APPDATA%\Paperboard). Must run before anything reads a path,
// including requestSingleInstanceLock, whose lock lives in userData.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { App } from "electron";
import { getLocalDir } from "daemon/core/paths";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";

export function electronDataDir(): string {
    return path.join(getLocalDir(), "electron");
}

export type ElectronDataMove = "current" | "fresh" | "moved" | "in-use";

// Chromium's SingletonLock (Linux, macOS) is a symlink to "<host>-<pid>"
// while a profile is open. A crash can leave it behind, so the pid decides.
// Windows has no symlink; there the open profile makes the rename fail.
export function profileInUse(dir: string): boolean {
    let target: string;
    try {
        target = fs.readlinkSync(path.join(dir, "SingletonLock"));
    } catch (err) {
        if (errorCode(err) === "ENOENT") return false;
        throw err;
    }
    const cut = target.lastIndexOf("-");
    const host = target.slice(0, cut);
    const pid = Number(target.slice(cut + 1));
    if (cut < 0 || !Number.isInteger(pid) || pid <= 0) return false;
    // another computer sharing this home: Chromium settles that itself
    if (host !== os.hostname()) return true;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        const code = errorCode(err);
        if (code === "ESRCH") return false;
        // alive, but another account's: still somebody's open profile
        if (code === "EPERM") return true;
        throw err;
    }
}

/**
 * Moves an older install's Electron data from `from` to `to` once. "in-use"
 * means an older Paperboard still has it open: leave it there, and the
 * single-instance lock in it hands this launch to that window. Throws when
 * the move fails, leaving `from` untouched so the next launch retries.
 */
export function moveElectronData(from: string, to: string): ElectronDataMove {
    if (fs.existsSync(to)) return "current";
    if (!fs.existsSync(from)) return "fresh";
    if (profileInUse(from)) return "in-use";
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    try {
        fs.renameSync(from, to);
    } catch (err) {
        if (errorCode(err) !== "EXDEV") throw err;
        // another filesystem: copied beside it, and the original dropped only
        // once the whole copy is in place; a partial one is removed, so the
        // next launch retries. A second launch copies into its own.
        const copy = `${to}.moving-${process.pid}`;
        try {
            fs.cpSync(from, copy, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
            fs.renameSync(copy, to);
        } catch (copyErr) {
            fs.rmSync(copy, { recursive: true, force: true });
            // the other launch was first
            if (fs.existsSync(to)) return "current";
            throw copyErr;
        }
        fs.rmSync(from, { recursive: true });
    }
    return "moved";
}

/**
 * Points Electron at electronDataDir(), moving an older install's data
 * there first. Returns the error when the move failed, or the folder couldn't
 * be made (a full disk, a folder this account can't write); Electron then
 * keeps whichever folder holds the data for this run and the caller reports it.
 */
export function relocateElectronData(app: App): Error | null {
    // an explicit --user-data-dir is the caller's choice
    if (app.commandLine.hasSwitch("user-data-dir")) return null;
    const legacy = app.getPath("userData");
    const dir = electronDataDir();
    let move: ElectronDataMove;
    let error: Error | null = null;
    try {
        move = moveElectronData(legacy, dir);
    } catch (err) {
        // a whole copy whose original could not be removed is still the data
        const copied = fs.existsSync(dir);
        error = new Error(
            copied
                ? `Moved Paperboard's Electron data to ${dir}, but could not remove ${legacy}: ${errorMessage(err)}. You can delete it yourself.`
                : `Could not move Paperboard's Electron data from ${legacy} to ${dir}: ${errorMessage(err)}. ` +
                      "Paperboard is using the old folder for now and tries again on the next launch.",
        );
        if (!copied) return error;
        move = "moved";
    }
    if (move === "in-use") return null;
    try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (err) {
        return new Error(`Paperboard couldn't make its data folder ${dir}: ${errorMessage(err)}. Check that the disk has room and that you can write there, then start Paperboard again.`);
    }
    app.setPath("userData", dir);
    app.setPath("sessionData", dir);
    app.setPath("crashDumps", path.join(dir, "Crashpad"));
    app.setAppLogsPath(path.join(dir, "logs"));
    return error;
}
