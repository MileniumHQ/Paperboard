// Pictures on pages: each one a file the owner chose, which the page copied
// into the panel's files as images/<name>. A picked one the shell copies; a
// dropped one the page sends in pieces into images/<name>.part, which becomes
// the picture once it is whole. A page reads one back in pieces. One that no
// page shows any more, and a dropped one that never finished, is deleted when
// the service starts, never while it runs: a picture just chosen isn't in a
// saved document yet.
import fs from "node:fs";
import path from "node:path";
import { files } from "@mileniumhq/paperapi";
import { t } from "../lang";
import { IMAGE_BYTES, IMAGE_PIECE_BYTES, IMAGES, isFill, isImageName, PANEL_ID, type PageDocument, type PageNode } from "../lib/contract";
import { specOf } from "../lib/components";

async function fileOf(name: string) {
    if (!isImageName(name)) throw new Error(t("service.image"));
    return path.join(await files.getPath(IMAGES, PANEL_ID), name);
}

/** The piece of picture `name` at `offset`. */
export async function readImage(name: string, offset: number): Promise<{ data: string; size: number }> {
    const full = await fileOf(name);
    const handle = await fs.promises.open(full, "r");
    try {
        const { size } = await handle.stat();
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) throw new Error(t("service.image"));
        const data = Buffer.alloc(Math.min(IMAGE_PIECE_BYTES, size - offset));
        const { bytesRead } = await handle.read(data, 0, data.length, offset);
        return { data: data.subarray(0, bytesRead).toString("base64"), size };
    } finally {
        await handle.close();
    }
}

/** Where a dropped picture's pieces gather until it is whole. */
const PART = ".part";

/**
 * Puts the piece of new picture `name` at `offset`: the first starts it over,
 * and each next one follows the last. A picture over IMAGE_BYTES is refused.
 */
export async function putImage(name: string, offset: number, data: string): Promise<void> {
    const full = await fileOf(name);
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > IMAGE_PIECE_BYTES || !Number.isSafeInteger(offset) || offset < 0) throw new Error(t("service.image"));
    if (offset + bytes.length > IMAGE_BYTES) throw new Error(t("service.imageTooBig", { size: IMAGE_BYTES / 1024 / 1024 }));
    if (offset === 0) {
        if (fs.existsSync(full)) throw new Error(t("service.image"));
        await fs.promises.mkdir(path.dirname(full), { recursive: true });
        await fs.promises.writeFile(full + PART, bytes);
        return;
    }
    const part = await fs.promises.stat(full + PART).catch((err: unknown) => {
        // no picture was started under this name: refused like any other wrong piece
        if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error(t("service.image"));
        throw err;
    });
    if (offset !== part.size) throw new Error(t("service.image"));
    await fs.promises.appendFile(full + PART, bytes);
}

/** Every piece of picture `name` is in: it becomes the picture. */
export async function finishImage(name: string): Promise<void> {
    const full = await fileOf(name);
    if (fs.existsSync(full)) throw new Error(t("service.image"));
    // pieces sent side by side can each pass putImage's check: the whole is held to it here
    if ((await fs.promises.stat(full + PART)).size > IMAGE_BYTES) {
        await fs.promises.rm(full + PART, { force: true });
        throw new Error(t("service.imageTooBig", { size: IMAGE_BYTES / 1024 / 1024 }));
    }
    await fs.promises.rename(full + PART, full);
}

/** Drops what was put of picture `name`. */
export async function cancelImage(name: string): Promise<void> {
    await fs.promises.rm((await fileOf(name)) + PART, { force: true });
}

/** The pictures these documents show. */
function shown(documents: Iterable<PageDocument>): Set<string> {
    const names = new Set<string>();
    const visit = (node: PageNode) => {
        const spec = specOf(node.type);
        for (const [key, value] of Object.entries(node.props)) {
            // a picture setting's picture, and a background's
            if (typeof value === "string" && value && spec.props.find((prop) => prop.key === key)?.control === "image") names.add(value);
            if (isFill(value) && "image" in value) names.add(value.image);
        }
        node.children?.forEach(visit);
    };
    for (const document of documents) visit(document.root);
    return names;
}

/** Deletes the pictures no document shows, and dropped ones that never finished. */
export async function sweepImages(documents: Iterable<PageDocument>): Promise<void> {
    if (!(await files.exists(IMAGES, PANEL_ID))) return;
    const keep = shown(documents);
    for (const { name } of await files.list(IMAGES, PANEL_ID)) {
        const unfinished = name.endsWith(PART) && isImageName(name.slice(0, -PART.length));
        if (unfinished || (isImageName(name) && !keep.has(name))) await files.delete(`${IMAGES}/${name}`, PANEL_ID);
    }
}
