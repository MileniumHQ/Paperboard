// Electron's own data (Chromium profile: cookies, local storage, caches,
// crash dumps, logs, and the app updater's downloads) lives with the rest of
// Paperboard in <data folder>/local/electron instead of the platform's
// app-data folder (~/.config/Paperboard, ~/Library/Application Support/
// Paperboard, %APPDATA%\Paperboard), which keeps only where the data folder
// is (location.json, PaperAPI's dataDir.ts). Must run before anything reads
// a path, including requestSingleInstanceLock, whose lock lives in userData.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { App } from "electron";
import { getLocalDir } from "daemon/core/paths";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { settingsFolder } from "@mileniumhq/paperapi/dataDir";

export function electronDataDir(): string {
    return path.join(getLocalDir(), "electron");
}

// Whether a Chromium profile is open. Linux and macOS: its SingletonLock is a
// symlink to "<host>-<pid>", which a crash can leave behind, so the pid
// decides. Windows: its lockfile is open for writing by no one else while the
// profile is, and goes with the last handle, even after a crash.
export function profileInUse(dir: string): boolean {
    if (process.platform === "win32") {
        let fd: number;
        try {
            fd = fs.openSync(path.join(dir, "lockfile"), "r+");
        } catch (err) {
            const code = errorCode(err);
            if (code === "ENOENT") return false;
            if (code === "EBUSY" || code === "EPERM") return true;
            throw err;
        }
        fs.closeSync(fd);
        return false;
    }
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
 * The profile a start that moves the data folder (dataDirMover.ts) opens:
 * the app's own is inside the folder that moves, and its single-instance
 * lock with it. Beside Paperboard's folder of the system's app data.
 */
export function moveProfileDir(): string {
    return path.join(path.dirname(settingsFolder(os.homedir(), path.join)), "Paperboard Move");
}

/**
 * Removes the profile a finished data folder move left. Throws why it
 * couldn't; the start that moved the data may still be closing, and then it
 * is left for the next start.
 */
export function removeMoveProfile(): void {
    const dir = moveProfileDir();
    if (!fs.existsSync(dir) || profileInUse(dir)) return;
    fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * Points Electron at electronDataDir(). Returns the error when the folder
 * couldn't be made (a full disk, a folder this account can't write); Electron
 * then keeps its own folder for this run and the caller reports it.
 */
export function relocateElectronData(app: App): Error | null {
    // an explicit --user-data-dir is the caller's choice
    if (app.commandLine.hasSwitch("user-data-dir")) return null;
    const dir = electronDataDir();
    try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (err) {
        return new Error(`Paperboard couldn't make its data folder ${dir}: ${errorMessage(err)}. Check that the disk has room and that you can write there, then start Paperboard again.`);
    }
    app.setPath("userData", dir);
    app.setPath("sessionData", dir);
    app.setPath("crashDumps", path.join(dir, "Crashpad"));
    app.setAppLogsPath(path.join(dir, "logs"));
    return null;
}
