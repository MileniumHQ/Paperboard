// Helpers for a panel's stand-in (shots/standIn.ts beside its shots.ts): the
// panel's own service on a stage, with what it would ask the outside world
// answered from made-up data, so its pages show bots online for days or
// servers full of players without a token, a download or this computer's own
// files.
import * as fs from "node:fs";
import * as path from "node:path";

export { ago, now } from "./clock";

/** what the stage writes in a panel's folder on another computer (Shots.computers): which one it is */
export const COMPUTER_FILE = "shotkit-computer.json";

/**
 * The name of the other computer (Shots.computers) the stand-in runs on, or
 * null on the stage's own. A stand-in runs in the panel's folder on the stage.
 */
export function otherComputer(): string | null {
    const file = path.join(process.cwd(), COMPUTER_FILE);
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { name: string }).name : null;
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };

/**
 * A picture from the panel's shots/art folder, as a data: address. A stand-in
 * runs in the panel's folder on the stage, where shots/ is the panel's own.
 */
export function art(file: string): string {
    const full = path.join(process.cwd(), "shots", "art", file);
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime) throw new Error(`Shotkit can't tell what kind of picture ${file} is`);
    return `data:${mime};base64,${fs.readFileSync(full).toString("base64")}`;
}
