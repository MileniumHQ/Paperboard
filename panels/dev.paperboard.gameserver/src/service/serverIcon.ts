import { errorMessage } from "@mileniumhq/paperapi";
import { unlessMissing } from "./failures";
import * as nodeFs from "node:fs/promises";
import * as nodePath from "node:path";
import type { PNG as Png } from "pngjs";
import { loadPng } from "../core/lazy";
import { serializedFileTask } from "./fileWrites";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { SERVER_ICON_FILE, SERVER_ICON_SIZE } from "../core/serverIcon";
import { t } from "../lang";

// The server list icon: server-icon.png in the server folder. The game only
// shows a 64×64 PNG and silently ignores anything else, so the page scales
// whatever image was picked and this checks what arrives before it
// replaces the old icon. The server reads the icon at start.

/** a 64×64 RGBA PNG is a few KB; this only stops a runaway payload */
const MAX_ICON_BYTES = 256 * 1024;

export interface ServerIconDeps {
    serverDir(): Promise<string>;
}

const dataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;

/** the current icon as a data URL, or null when the server has none */
export async function readServerIcon(deps: ServerIconDeps): Promise<string | null> {
    const file = nodePath.join(await deps.serverDir(), SERVER_ICON_FILE);
    const bytes = await unlessMissing(nodeFs.readFile(file), null);
    return bytes && dataUrl(bytes);
}

/** replaces the icon with `png` (base64), once it proves to be a 64×64 PNG */
export async function setServerIcon(png: unknown, deps: ServerIconDeps): Promise<string> {
    if (typeof png !== "string" || png === "") throw new Error(t("service.serverIcon.noImage"));
    const bytes = Buffer.from(png, "base64");
    if (bytes.length > MAX_ICON_BYTES) {
        throw new Error(t("service.serverIcon.tooLarge", { kb: String(Math.ceil(bytes.length / 1024)), max: String(MAX_ICON_BYTES / 1024) }));
    }
    const { PNG } = await loadPng();
    let image: Png;
    try {
        image = PNG.sync.read(bytes);
    } catch (err) {
        throw new Error(t("service.serverIcon.notPng", { error: errorMessage(err) }));
    }
    if (image.width !== SERVER_ICON_SIZE || image.height !== SERVER_ICON_SIZE) {
        throw new Error(
            t("service.serverIcon.wrongSize", { width: String(image.width), height: String(image.height), size: String(SERVER_ICON_SIZE) }),
        );
    }
    const file = nodePath.join(await deps.serverDir(), SERVER_ICON_FILE);
    await serializedFileTask(file, () => writeFileAtomic(file, bytes));
    return dataUrl(bytes);
}

/** The widest or tallest picture an icon is made from: decoding one costs 4 bytes a pixel. */
const MAX_ICON_SOURCE_SIDE = 4096;

/**
 * A PNG up to 4096×4096 as the 64×64 PNG the game shows, for a picture that
 * didn't pass through the page's scaling (a block's). Each pixel of the
 * icon is the average of the source pixels it covers.
 */
export async function iconFromPng(bytes: Uint8Array): Promise<Buffer> {
    // a small file can say it's a huge picture: its header is read before it's decoded
    const header = Buffer.from(bytes.subarray(0, 24));
    if (header.length === 24 && header.toString("latin1", 12, 16) === "IHDR") {
        const width = header.readUInt32BE(16);
        const height = header.readUInt32BE(20);
        if (width > MAX_ICON_SOURCE_SIDE || height > MAX_ICON_SOURCE_SIDE) {
            throw new Error(t("service.serverIcon.sourceTooLarge", { width: String(width), height: String(height), max: String(MAX_ICON_SOURCE_SIDE) }));
        }
    }
    const { PNG } = await loadPng();
    let source: Png;
    try {
        source = PNG.sync.read(Buffer.from(bytes));
    } catch (err) {
        throw new Error(t("service.serverIcon.notPng", { error: errorMessage(err) }));
    }
    if (source.width === SERVER_ICON_SIZE && source.height === SERVER_ICON_SIZE) return PNG.sync.write(source);
    const icon = new PNG({ width: SERVER_ICON_SIZE, height: SERVER_ICON_SIZE });
    for (let y = 0; y < SERVER_ICON_SIZE; y++) {
        const top = Math.floor((y * source.height) / SERVER_ICON_SIZE);
        const bottom = Math.max(top + 1, Math.floor(((y + 1) * source.height) / SERVER_ICON_SIZE));
        for (let x = 0; x < SERVER_ICON_SIZE; x++) {
            const left = Math.floor((x * source.width) / SERVER_ICON_SIZE);
            const right = Math.max(left + 1, Math.floor(((x + 1) * source.width) / SERVER_ICON_SIZE));
            const sum = [0, 0, 0, 0];
            for (let sy = top; sy < bottom; sy++) {
                for (let sx = left; sx < right; sx++) {
                    const at = (sy * source.width + sx) * 4;
                    for (let c = 0; c < 4; c++) sum[c]! += source.data[at + c]!;
                }
            }
            const count = (bottom - top) * (right - left);
            const at = (y * SERVER_ICON_SIZE + x) * 4;
            for (let c = 0; c < 4; c++) icon.data[at + c] = Math.round(sum[c]! / count);
        }
    }
    return PNG.sync.write(icon);
}

/** deletes the icon; a server without one shows the game's default */
export async function removeServerIcon(deps: ServerIconDeps): Promise<void> {
    const file = nodePath.join(await deps.serverDir(), SERVER_ICON_FILE);
    await serializedFileTask(file, () => nodeFs.rm(file, { force: true }));
}
