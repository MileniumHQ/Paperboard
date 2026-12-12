// The start that moves Paperboard's data folder, chosen in Settings
// (dataDirSetting.ts). index.ts runs it instead of the app when a move waits,
// before anything reads where the data is.
//
// It takes Electron's single-instance lock in a profile of its own, outside
// the data folder, since the app's profile is inside the folder that moves.
// Every start that finds the move waiting does the same, so one makes it and
// the others hand over to its window. Only with the lock held does it read
// the move again: a start that finished it a moment ago leaves nothing to do.
//
// The window shows the move: waiting for what still runs from the old
// folder, the copy's progress, and why it failed. Once the move is made or
// cancelled, the app starts again and opens on its data; after a failure it
// does when asked. Closing the window while it waits leaves the move for the
// next start; while it copies, the window and the app stay.
import * as fs from "fs";
import * as path from "path";
import { app, BrowserWindow, ipcMain, nativeTheme, type IpcMainInvokeEvent } from "electron";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { WINDOW_BACKGROUND_COLORS } from "daemon/core/themeConstants";
import type { DataDirMoveAction, DataDirMoveState } from "../shared/dataDirMove";
import { alive, cancelDataDirMove, makeDataDirMove, MovedWithLeftovers, pendingMove, type PendingMove } from "./dataDirMove";
import { moveProfileDir, profileInUse } from "./electronData";
import { t } from "../shared/lang";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { readAppLanguage } from "./appSettings";

/** How often the old folder is looked at again while something runs from it. */
const WAIT_POLL_MS = 1000;
/** A move this quick (a rename, a switch) shows no window. */
const SHOW_AFTER_MS = 400;
/** The fewest milliseconds between two progress updates the window gets. */
const PROGRESS_EVERY_MS = 100;

/** Whether Paperboard still has a data folder a start is about to move open. */
export function dataDirInUse(dir: string): boolean {
    let pid: unknown;
    try {
        pid = JSON.parse(fs.readFileSync(path.join(dir, "papercrane.pid"), "utf8")).pid;
    } catch (err) {
        if (errorCode(err) !== "ENOENT") throw err;
    }
    // the app, or the server daemon on its own
    return (typeof pid === "number" && pid !== process.pid && alive(pid)) || profileInUse(path.join(dir, "local", "electron"));
}

const log = (message: string) => console.log(`[Move] ${message}`);

/** Starts the app again on whatever location.json says now, and ends this start. */
function startAgain(): void {
    // an AppImage's execPath is inside its mount, which goes with this process
    if (process.env.APPIMAGE) app.relaunch({ execPath: process.env.APPIMAGE });
    else app.relaunch();
    app.exit(0);
}

export function runDataDirMove(): void {
    const profile = moveProfileDir();
    app.setPath("userData", profile);
    app.setPath("sessionData", profile);
    if (!app.requestSingleInstanceLock()) {
        log("another start is making the move");
        app.exit(0);
        return;
    }
    // read under the lock: the start that held it before may have made it
    const move = pendingMove();
    if (!move) {
        log("the move was made by another start");
        startAgain();
        return;
    }

    let window: BrowserWindow | null = null;
    let state: DataDirMoveState = { stage: "waiting", open: false };
    const show = () => {
        if (!window || window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
    };
    const push = (next: DataDirMoveState) => {
        state = next;
        if (window && !window.isDestroyed()) window.webContents.send("data-dir-move:state", state);
    };

    app.on("second-instance", show);
    app.on("window-all-closed", () => app.quit());
    // a copy stopped part way is redone, but it is never stopped for nothing
    app.on("before-quit", (event) => {
        if (state.stage === "moving") event.preventDefault();
    });

    ipcMain.handle("data-dir-move:state", (event) => (fromWindow(event) ? state : null));
    ipcMain.handle("data-dir-move:act", (event, action: DataDirMoveAction) => {
        if (!fromWindow(event)) throw new Error("Only the move's window can act on it.");
        if (action === "cancel" && state.stage === "waiting") {
            cancelDataDirMove(move);
            log(`cancelled; the data stays in ${move.from}`);
            startAgain();
        } else if (action === "open" && (state.stage === "failed" || state.stage === "moved")) {
            startAgain();
        } else {
            throw new Error(`The move can't ${action} while it is ${state.stage}.`);
        }
    });
    const fromWindow = (event: IpcMainInvokeEvent) => window !== null && !window.isDestroyed() && event.sender === window.webContents;

    void app.whenReady().then(async () => {
        // its window and the words it logs, in the language chosen in Settings
        setLanguage(readAppLanguage());
        window = new BrowserWindow({
            width: 480,
            height: 300,
            resizable: false,
            maximizable: false,
            fullscreenable: false,
            show: false,
            title: "Paperboard",
            autoHideMenuBar: true,
            backgroundColor: nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUND_COLORS.dark : WINDOW_BACKGROUND_COLORS.light,
            webPreferences: {
                preload: path.join(__dirname, "../preload/dataDirMove.js"),
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                webSecurity: true,
            },
        });
        window.on("close", (event) => {
            if (state.stage === "moving") event.preventDefault();
        });
        // the page is all this window shows
        window.webContents.on("will-navigate", (event) => event.preventDefault());
        window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        const page = process.env.ELECTRON_RENDERER_URL
            ? window.loadURL(new URL("data-dir-move.html", process.env.ELECTRON_RENDERER_URL).href)
            : window.loadFile(path.join(__dirname, "../renderer/data-dir-move.html"));
        page.catch((err) => log(`the window's page didn't load: ${errorMessage(err)}`));
        // a rename or a switch is done before anyone would see a window
        const showing = setTimeout(show, SHOW_AFTER_MS);

        let error: Error | null;
        try {
            error = await waitThenMove(move, push);
        } catch (err) {
            error = new Error(errorMessage(err));
        }
        clearTimeout(showing);
        if (!error) {
            log(`made: the data is in ${move.to}`);
            startAgain();
            return;
        }
        log(error.message);
        push(error instanceof MovedWithLeftovers ? { stage: "moved", note: error.message } : { stage: "failed", error: error.message });
        show();
    });
}

/** Waits until nothing runs from the old folder, then makes the move; null once it is made. */
async function waitThenMove(move: PendingMove, push: (state: DataDirMoveState) => void): Promise<Error | null> {
    let waited = false;
    for (;;) {
        let busy: boolean;
        try {
            busy = dataDirInUse(move.from);
        } catch (err) {
            cancelDataDirMove(move);
            return new Error(t("dataDirMove.stillThere", { reason: t("dataDirMove.reason", { reason: errorMessage(err) }) }));
        }
        if (!busy) break;
        if (!waited) log("waiting for Paperboard to close");
        waited = true;
        push({ stage: "waiting", open: true });
        await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
    }
    let sent = 0;
    push({ stage: "moving", done: 0, total: null });
    return makeDataDirMove(move, {
        onProgress: ({ done, total }) => {
            const now = Date.now();
            if (done < total && now - sent < PROGRESS_EVERY_MS) return;
            sent = now;
            push({ stage: "moving", done, total });
        },
    });
}
