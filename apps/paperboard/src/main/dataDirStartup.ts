// Imported first by index.ts: a data folder moved in Settings moves here,
// before any other module reads where the data is (several keep a path from
// the moment they load). The logger, which loads before this, is pointed at
// the folder after the move.
import * as fs from "fs";
import * as path from "path";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { followDataDir } from "daemon/core/logger";
import { finishDataDirMove } from "./dataDirMove";
import { profileInUse } from "./electronData";

/** What still runs from a data folder a start is about to move, or null. */
function dataDirInUse(dir: string): string | null {
    let pid: unknown;
    try {
        pid = JSON.parse(fs.readFileSync(path.join(dir, "papercrane.pid"), "utf8")).pid;
    } catch (err) {
        if (errorCode(err) !== "ENOENT") throw err;
    }
    if (typeof pid === "number" && pid !== process.pid && alive(pid)) return "Paperboard Server still runs from it. Stop it, then start Paperboard again.";
    if (profileInUse(path.join(dir, "local", "electron"))) return "Another Paperboard window still has it open. Quit it, then start Paperboard again.";
    return null;
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        // another account's process is still alive
        return errorCode(err) === "EPERM";
    }
}

/** Why a move that waited couldn't be made, for the window to say; null when there was none or it was made. */
export const dataDirMoveError = finishDataDirMove(dataDirInUse);
// the logger loaded with the folder named before the move
followDataDir();
