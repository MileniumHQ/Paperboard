// The main process's first module. Before anything reads where Paperboard's
// data is (several modules keep that path from the moment they load), it
// decides what this start is: the move of the data folder chosen in Settings
// (dataDirMover.ts), or Paperboard (app.ts). Each loads only when chosen.
import { app, dialog } from "electron";
import { relaunchOnX11IfNeeded } from "./displayBackend";
import { pendingMove } from "./dataDirMove";
import { t } from "../shared/lang";

// the relaunch replaces this process, so nothing below may run first
if (relaunchOnX11IfNeeded(app, process.argv, process.env, process.platform)) process.exit(0);

// a start that can't load has no window to say so in: it says so in a box
function failed(err: unknown): void {
    console.error("[Main] Paperboard couldn't start:", err);
    void app.whenReady().then(() => {
        dialog.showErrorBox(t("mainWindow.startFailed"), err instanceof Error ? err.message : String(err));
        app.exit(1);
    });
}

// with PAPERBOARD_DIR set, the data isn't in the folder Settings moves;
// a location.json that can't be read is said like any start that can't load
function choose(): "move" | "app" {
    return !process.env.PAPERBOARD_DIR && pendingMove() !== null ? "move" : "app";
}
let start: "move" | "app" | null = null;
try {
    start = choose();
} catch (err) {
    failed(err);
}
if (start === "move") import("./dataDirMover").then(({ runDataDirMove }) => runDataDirMove()).catch(failed);
else if (start === "app") import("./app").catch(failed);
