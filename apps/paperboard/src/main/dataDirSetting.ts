// Settings' Paperboard folder: where the data is, whether this app may move
// it, and the restart that moves it (dataDirMove.ts makes the move itself).
import { app, BrowserWindow, dialog, type IpcMainInvokeEvent } from "electron";
import { getPaperboardDir } from "daemon/core/paths";
import type { DataDirState } from "../shared/shellContract";
import connectionPool from "./communication/papercrane/ConnectionPool";
import { chooseDataDir, refusalFor } from "./dataDirMove";
import { agreeToQuit, confirmQuit } from "./quitGate";

/** The daemon this app started itself; only its folder is this app's to move. */
const ownDaemon = () => connectionPool.getClient("local")?.getEmbeddedServer() ?? null;

export function dataDirState(): DataDirState {
    const dir = getPaperboardDir();
    if (process.env.PAPERBOARD_DIR) return { dir, movable: false, why: "Set by PAPERBOARD_DIR when Paperboard starts." };
    if (!ownDaemon()) return { dir, movable: false, why: "Paperboard Server runs on its own here and keeps its own folder." };
    return { dir, movable: true };
}

export const checkDataDir = (dir: string, migrate: boolean): string | null => refusalFor(getPaperboardDir(), dir, migrate);

/**
 * Restarts into `dir`, moving the data there at the start when `migrate`.
 * Throws why it can't, with nothing changed; false when a page with unsaved
 * work kept Paperboard open.
 */
export async function changeDataDir(dir: string, migrate: boolean): Promise<boolean> {
    const state = dataDirState();
    if (!state.movable) throw new Error(state.why);
    // a game server or terminal keeps running through a restart, from the folder it started in
    const daemon = ownDaemon()!;
    const running = daemon.engine.workloadRoots();
    if (running.length > 0) {
        const { panels } = await daemon.engine.listPanels();
        const owners = [...new Set(running.map(({ owner }) => panels.find((panel) => panel.id === owner)?.name ?? owner ?? "Paperboard"))];
        throw new Error(`Stop what runs in ${owners.join(", ")} first: it keeps running from the folder it started in.`);
    }
    const current = state.dir;
    const refusal = refusalFor(current, dir, migrate);
    if (refusal) throw new Error(refusal);
    if (!(await confirmQuit())) return false;
    chooseDataDir(current, dir, migrate);
    agreeToQuit();
    // an AppImage's execPath is inside its mount, which goes with this process
    if (process.env.APPIMAGE) app.relaunch({ execPath: process.env.APPIMAGE });
    else app.relaunch();
    app.quit();
    return true;
}

/** The system's folder dialog over the window that asked; null when it was closed. */
export async function pickFolder(event: IpcMainInvokeEvent, title: string, defaultPath?: string): Promise<string | null> {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = { title, defaultPath, properties: ["openDirectory" as const, "createDirectory" as const] };
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
}
